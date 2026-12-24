/**
 * Per-Account Versioned Persistence, Checksum Verification, Durable Cycle Locking,
 * and Non-Destructive Legacy Migration for Autonomous AI Trader (AAT).
 *
 * Security & Integrity Guarantees:
 * - Strictly isolated per account under `users/{sanitizeAatAccountId(accountId)}/aat/*`.
 * - Never defaults user operations to a shared global account (`global_aat_v1`).
 * - Computes SHA-256 snapshot checksum over critical financial & ledger invariants.
 * - Uses ordered commits (auxiliary docs first, `state_core` version pointer last) or
 *   atomic batch writes when available, and detects partial/corrupt loads fail-closed.
 * - Provides durable per-account cycle lease with monotonically increasing fencing tokens.
 */

import crypto from "node:crypto";
import type { MlPersistenceAdapter } from "../ml/mlStore";
import type { AatPersistenceSnapshot } from "../../src/aat/types";

const LEGACY_GLOBAL_OWNER_ID = "global_aat_v1";
const AAT_SUB = "aat";

const DOC_CORE = "state_core";
const DOC_LEDGER = "ledger_trades";
const DOC_LEARNING = "learning_models";
const DOC_CHECKPOINTS = "checkpoints";
const DOC_LEASE = "cycle_lease";

export class AatStorageError extends Error {
  public readonly code = "AAT_STORAGE_ERROR";
  constructor(message: string, public readonly causeErr?: unknown) {
    super(message);
    this.name = "AatStorageError";
  }
}

export class AatCorruptionError extends Error {
  public readonly code = "AAT_CORRUPTION_ERROR";
  constructor(message: string) {
    super(message);
    this.name = "AatCorruptionError";
  }
}

export class AatVersionConflictError extends Error {
  public readonly code = "AAT_VERSION_CONFLICT";
  constructor(message: string) {
    super(message);
    this.name = "AatVersionConflictError";
  }
}

export interface AatCycleLease {
  accountId: string;
  leaseOwner: string;
  cycleId: string;
  fencingToken: number;
  createdAtMs: number;
  expiresAtMs: number;
}

type BatchCapableAdapter = MlPersistenceAdapter & {
  setUserSubDocsBatch?: (
    userId: string,
    subCollection: string,
    docs: Array<{ docId: string; data: Record<string, unknown> }>
  ) => Promise<void>;
};

export function sanitizeAatAccountId(rawAccountId: string): string {
  const trimmed = String(rawAccountId || "").trim();
  if (!trimmed) {
    throw new AatStorageError("Missing AAT accountId; global fallback is strictly disabled.");
  }
  const hash = crypto.createHash("sha256").update(trimmed).digest("hex").slice(0, 32);
  return `aat_${hash}`;
}

export function computeSnapshotChecksum(snap: Partial<AatPersistenceSnapshot>): string {
  const canonical = {
    accountId: snap.accountId ?? "",
    stateVersion: snap.stateVersion ?? 0,
    initialBalanceUsd: snap.account?.initialBalanceUsd ?? 0,
    cashUsd: snap.account?.cashUsd ?? 0,
    realizedPnlUsd: snap.account?.realizedPnlUsd ?? 0,
    totalFeesUsd: snap.account?.totalFeesUsd ?? 0,
    totalSlippageUsd: snap.account?.totalSlippageUsd ?? 0,
    positionsCount: Array.isArray(snap.positions) ? snap.positions.length : 0,
    positionsCostSum: Array.isArray(snap.positions)
      ? Math.round(snap.positions.reduce((s, p) => s + (p.costBasisUsd ?? 0), 0) * 100) / 100
      : 0,
    ordersCount: Array.isArray(snap.orders) ? snap.orders.length : 0,
    closedTradesCount: Array.isArray(snap.closedTrades) ? snap.closedTrades.length : 0,
    ledgerCount: Array.isArray(snap.ledger) ? snap.ledger.length : 0,
  };
  return crypto.createHash("sha256").update(JSON.stringify(canonical)).digest("hex").slice(0, 24);
}

export class AatStore {
  constructor(private readonly store: BatchCapableAdapter) {}

  async getStatus() {
    return this.store.getStatus();
  }

  async checkProductionDurability(): Promise<{
    ok: boolean;
    reason: string | null;
    storageBackend: "turso" | "firestore" | "local-fallback";
    storageNotice: string | null;
  }> {
    let st: { storageBackend: "turso" | "firestore" | "local-fallback"; storageNotice: string | null };
    try {
      st = await this.store.getStatus();
    } catch (err) {
      return {
        ok: false,
        reason: `Storage backend check failed: ${err instanceof Error ? err.message : String(err)}`,
        storageBackend: "local-fallback",
        storageNotice: "Storage unavailable",
      };
    }

    const isProdServer =
      process.env.NODE_ENV === "production" && process.env.MARKET_RADAR_ELECTRON !== "1";
    const allowEphemeral = process.env.AAT_ALLOW_EPHEMERAL_FALLBACK === "1";
    if (isProdServer && !allowEphemeral && st.storageBackend !== "firestore" && st.storageBackend !== "turso") {
      return {
        ok: false,
        reason:
          "Production AAT requires durable Turso or Firestore persistence. Configure TURSO_DATABASE_URL and TURSO_AUTH_TOKEN (or GOOGLE_APPLICATION_CREDENTIALS) or set AAT_ALLOW_EPHEMERAL_FALLBACK=1 for non-durable testing.",
        storageBackend: st.storageBackend,
        storageNotice: st.storageNotice,
      };
    }
    return {
      ok: true,
      reason: null,
      storageBackend: st.storageBackend,
      storageNotice: st.storageNotice,
    };
  }

  /**
   * Loads an account's 4-doc AAT snapshot with integrity and partial-commit detection.
   * Throws `AatStorageError` on backend failures and `AatCorruptionError` on integrity mismatches.
   * Returns `null` ONLY when the account genuinely has no stored state yet.
   */
  async load(accountId: string): Promise<Partial<AatPersistenceSnapshot> | null> {
    const ownerDocId = sanitizeAatAccountId(accountId);
    let coreDoc: Record<string, unknown> | null;
    let ledgerDoc: Record<string, unknown> | null;
    let learningDoc: Record<string, unknown> | null;
    let cpDoc: Record<string, unknown> | null;

    try {
      [coreDoc, ledgerDoc, learningDoc, cpDoc] = await Promise.all([
        this.store.getUserSubDoc(ownerDocId, AAT_SUB, DOC_CORE),
        this.store.getUserSubDoc(ownerDocId, AAT_SUB, DOC_LEDGER),
        this.store.getUserSubDoc(ownerDocId, AAT_SUB, DOC_LEARNING),
        this.store.getUserSubDoc(ownerDocId, AAT_SUB, DOC_CHECKPOINTS),
      ]);
    } catch (err) {
      throw new AatStorageError(
        `Failed to load AAT state for account ${accountId}: ${err instanceof Error ? err.message : String(err)}`,
        err
      );
    }

    if (!coreDoc && !ledgerDoc && !learningDoc && !cpDoc) {
      return null;
    }

    // Detect partial/torn commit: auxiliary documents exist without state_core
    if (!coreDoc && (ledgerDoc || learningDoc || cpDoc)) {
      throw new AatCorruptionError(
        `Partial AAT state detected for account ${accountId}: auxiliary documents exist without state_core.`
      );
    }

    const merged = {
      ...(coreDoc ?? {}),
      ...(ledgerDoc ?? {}),
      ...(learningDoc ?? {}),
      ...(cpDoc ?? {}),
    } as Partial<AatPersistenceSnapshot>;

    if (!merged.account || typeof merged.account.cashUsd !== "number" || !Number.isFinite(merged.account.cashUsd)) {
      throw new AatCorruptionError(`Corrupted AAT account record for account ${accountId}.`);
    }

    // Verify stored checksum if present (legacy snapshots without checksum remain readable)
    if (typeof coreDoc?.snapshotChecksum === "string" && coreDoc.snapshotChecksum.length > 0) {
      const expected = computeSnapshotChecksum(merged);
      if (expected !== coreDoc.snapshotChecksum) {
        throw new AatCorruptionError(
          `AAT snapshot checksum mismatch for account ${accountId} (stored=${coreDoc.snapshotChecksum}, computed=${expected}).`
        );
      }
    }

    return merged;
  }

  /**
   * Saves an account's 4-doc AAT snapshot with optimistic version increment and checksum.
   * Auxiliary docs are written before the `state_core` version pointer, or atomically batched.
   */
  async save(
    accountId: string,
    snap: AatPersistenceSnapshot,
    opts?: { expectedVersion?: number }
  ): Promise<{ stateVersion: number; snapshotChecksum: string }> {
    const ownerDocId = sanitizeAatAccountId(accountId);

    if (typeof opts?.expectedVersion === "number") {
      let existingCore: Record<string, unknown> | null = null;
      try {
        existingCore = await this.store.getUserSubDoc(ownerDocId, AAT_SUB, DOC_CORE);
      } catch (err) {
        throw new AatStorageError(
          `Version check failed before AAT commit: ${err instanceof Error ? err.message : String(err)}`,
          err
        );
      }
      const persistedVer =
        typeof existingCore?.stateVersion === "number" ? existingCore.stateVersion : 0;
      if (persistedVer !== opts.expectedVersion) {
        throw new AatVersionConflictError(
          `AAT state version conflict for ${accountId}: expected v${opts.expectedVersion}, found v${persistedVer}.`
        );
      }
    }

    const nextVersion = Math.max(1, (snap.stateVersion ?? 0) + 1);
    const boundedOrders = snap.orders.slice(0, 120);
    const boundedClosed = snap.closedTrades.slice(0, 140);
    const boundedLedger = snap.ledger.slice(0, 200);

    const checksumPayload: Partial<AatPersistenceSnapshot> = {
      ...snap,
      accountId,
      stateVersion: nextVersion,
      orders: boundedOrders,
      closedTrades: boundedClosed,
      ledger: boundedLedger,
    };
    const snapshotChecksum = computeSnapshotChecksum(checksumPayload);

    const ledgerPayload: Record<string, unknown> = {
      stateVersion: nextVersion,
      orders: boundedOrders,
      closedTrades: boundedClosed,
      ledger: boundedLedger,
      equityCurve: snap.equityCurve.slice(-180),
      decisions: snap.decisions.slice(0, 100),
      strategyStats: snap.strategyStats,
      tradeJournal: (snap.tradeJournal ?? []).slice(0, 100),
      deskEvaluations: snap.deskEvaluations ?? {},
    };

    const learningPayload: Record<string, unknown> = {
      stateVersion: nextVersion,
      predictions: snap.predictions.slice(0, 160),
      trainingRuns: snap.trainingRuns.slice(0, 60),
      modelVersions: snap.modelVersions.slice(0, 16),
      promotions: snap.promotions.slice(0, 30),
      rewardHistory: snap.rewardHistory.slice(0, 120),
      cycles: snap.cycles.slice(0, 60),
      reports: snap.reports.slice(0, 30),
      notifications: snap.notifications.slice(0, 80),
      strategyBacktests: (snap.strategyBacktests ?? []).slice(0, 16),
      calibrationReport: snap.calibrationReport ?? null,
      validationReport: snap.validationReport ?? null,
      featureReturnRef: (snap.featureReturnRef ?? []).slice(-120),
      featureReturnCur: (snap.featureReturnCur ?? []).slice(-60),
      trainedPredictionIds: (snap.trainedPredictionIds ?? []).slice(0, 400),
    };

    const cpPayload: Record<string, unknown> = {
      stateVersion: nextVersion,
      championCheckpoint: snap.championCheckpoint,
      challengerCheckpoint: snap.challengerCheckpoint,
      previousChampionCheckpoint: snap.previousChampionCheckpoint,
      sgdCheckpoint: snap.sgdCheckpoint,
      scaler: snap.scaler,
      bandit: snap.bandit,
    };

    const corePayload: Record<string, unknown> = {
      accountId,
      stateVersion: nextVersion,
      snapshotChecksum,
      config: snap.config,
      maturityState: snap.maturityState,
      agentPaused: snap.agentPaused,
      startedAtUtc: snap.startedAtUtc,
      lastCycleAtUtc: snap.lastCycleAtUtc,
      lastError: snap.lastError,
      activeCycleId: snap.activeCycleId,
      account: snap.account,
      positions: snap.positions,
      marketHealth: snap.marketHealth,
      regimes: snap.regimes,
      newsItems: snap.newsItems,
      benchmarkStartBtcPrice: snap.benchmarkStartBtcPrice,
      distinctRegimesSeen: snap.distinctRegimesSeen,
      totalDecisionEvaluations: snap.totalDecisionEvaluations,
      noTradeEvaluations: snap.noTradeEvaluations,
      championEnsembleWeights: snap.championEnsembleWeights,
      processedIdempotencyKeys: snap.processedIdempotencyKeys,
      lastProcessedClosedBarTimeBySymbol: snap.lastProcessedClosedBarTimeBySymbol ?? {},
      processedDecisionKeys: (snap.processedDecisionKeys ?? []).slice(0, 240),
      ordersTodayDateUtc: snap.ordersTodayDateUtc ?? "",
      ordersTodayCount: snap.ordersTodayCount ?? 0,
      learningDegraded: Boolean(snap.learningDegraded),
      learningDegradedReason: snap.learningDegradedReason ?? null,
      lastDailyReportDateUtc: snap.lastDailyReportDateUtc,
      lastWeeklyReportKeyUtc: snap.lastWeeklyReportKeyUtc,
      marketContexts: snap.marketContexts ?? {},
      portfolioRisk: snap.portfolioRisk ?? null,
      executionSummary: snap.executionSummary ?? null,
      relativeStrengthRanking: snap.relativeStrengthRanking ?? [],
      driftPsi: snap.driftPsi ?? 0,
    };

    try {
      if (typeof this.store.setUserSubDocsBatch === "function") {
        await this.store.setUserSubDocsBatch(ownerDocId, AAT_SUB, [
          { docId: DOC_LEDGER, data: ledgerPayload },
          { docId: DOC_LEARNING, data: learningPayload },
          { docId: DOC_CHECKPOINTS, data: cpPayload },
          { docId: DOC_CORE, data: corePayload },
        ]);
      } else {
        // Ordered write: persist auxiliary docs first, then commit state_core version + checksum pointer last
        await Promise.all([
          this.store.setUserSubDoc(ownerDocId, AAT_SUB, DOC_LEDGER, ledgerPayload),
          this.store.setUserSubDoc(ownerDocId, AAT_SUB, DOC_LEARNING, learningPayload),
          this.store.setUserSubDoc(ownerDocId, AAT_SUB, DOC_CHECKPOINTS, cpPayload),
        ]);
        await this.store.setUserSubDoc(ownerDocId, AAT_SUB, DOC_CORE, corePayload);
      }
      return { stateVersion: nextVersion, snapshotChecksum };
    } catch (err) {
      throw new AatStorageError(
        `Failed to persist AAT snapshot for account ${accountId}: ${err instanceof Error ? err.message : String(err)}`,
        err
      );
    }
  }

  /* ------------------ Durable Cycle Lease & Fencing Token ------------------ */

  async acquireLease(
    accountId: string,
    leaseOwner: string,
    cycleId: string,
    ttlMs = 180_000,
    nowMs = Date.now()
  ): Promise<{ acquired: boolean; lease: AatCycleLease }> {
    const ownerDocId = sanitizeAatAccountId(accountId);
    let raw: Record<string, unknown> | null;
    try {
      raw = await this.store.getUserSubDoc(ownerDocId, AAT_SUB, DOC_LEASE);
    } catch (err) {
      throw new AatStorageError(
        `Failed to read AAT cycle lease for ${accountId}: ${err instanceof Error ? err.message : String(err)}`,
        err
      );
    }

    const existing = raw && typeof raw.expiresAtMs === "number" ? (raw as unknown as AatCycleLease) : null;
    if (existing && existing.expiresAtMs > nowMs && existing.leaseOwner !== leaseOwner) {
      return { acquired: false, lease: existing };
    }

    const nextToken = (existing?.fencingToken ?? 0) + 1;
    const candidate: AatCycleLease = {
      accountId,
      leaseOwner,
      cycleId,
      fencingToken: nextToken,
      createdAtMs: nowMs,
      expiresAtMs: nowMs + Math.max(15_000, ttlMs),
    };

    try {
      await this.store.setUserSubDoc(ownerDocId, AAT_SUB, DOC_LEASE, { ...candidate });
      // Read-after-write verification to reduce race window on multi-instance contention
      const verified = await this.store.getUserSubDoc(ownerDocId, AAT_SUB, DOC_LEASE);
      if (
        !verified ||
        verified.leaseOwner !== leaseOwner ||
        verified.fencingToken !== nextToken
      ) {
        return {
          acquired: false,
          lease: (verified as unknown as AatCycleLease) ?? candidate,
        };
      }
      return { acquired: true, lease: candidate };
    } catch (err) {
      throw new AatStorageError(
        `Failed to acquire AAT cycle lease for ${accountId}: ${err instanceof Error ? err.message : String(err)}`,
        err
      );
    }
  }

  async verifyLease(
    accountId: string,
    leaseOwner: string,
    fencingToken: number,
    nowMs = Date.now()
  ): Promise<boolean> {
    const ownerDocId = sanitizeAatAccountId(accountId);
    try {
      const raw = await this.store.getUserSubDoc(ownerDocId, AAT_SUB, DOC_LEASE);
      if (!raw) return false;
      return (
        raw.leaseOwner === leaseOwner &&
        raw.fencingToken === fencingToken &&
        typeof raw.expiresAtMs === "number" &&
        raw.expiresAtMs > nowMs
      );
    } catch {
      return false;
    }
  }

  async releaseLease(accountId: string, leaseOwner: string, fencingToken: number): Promise<void> {
    const ownerDocId = sanitizeAatAccountId(accountId);
    try {
      const raw = await this.store.getUserSubDoc(ownerDocId, AAT_SUB, DOC_LEASE);
      if (raw && raw.leaseOwner === leaseOwner && raw.fencingToken === fencingToken) {
        await this.store.deleteUserSubDoc(ownerDocId, AAT_SUB, DOC_LEASE);
      }
    } catch {
      // Best-effort release; TTL guarantees automatic expiry
    }
  }

  /* ------------------ Non-Destructive Legacy Global Migration -------------- */

  async migrateLegacyGlobalAccount(
    targetAccountId: string
  ): Promise<{ migrated: boolean; reason: string }> {
    const existingTarget = await this.load(targetAccountId);
    if (existingTarget) {
      return {
        migrated: false,
        reason: `Target account ${targetAccountId} already contains AAT state; refusing to overwrite.`,
      };
    }

    const [coreDoc, ledgerDoc, learningDoc, cpDoc] = await Promise.all([
      this.store.getUserSubDoc(LEGACY_GLOBAL_OWNER_ID, AAT_SUB, DOC_CORE),
      this.store.getUserSubDoc(LEGACY_GLOBAL_OWNER_ID, AAT_SUB, DOC_LEDGER),
      this.store.getUserSubDoc(LEGACY_GLOBAL_OWNER_ID, AAT_SUB, DOC_LEARNING),
      this.store.getUserSubDoc(LEGACY_GLOBAL_OWNER_ID, AAT_SUB, DOC_CHECKPOINTS),
    ]);

    if (!coreDoc) {
      return { migrated: false, reason: "No legacy global_aat_v1 state found to migrate." };
    }

    const merged = {
      ...(coreDoc ?? {}),
      ...(ledgerDoc ?? {}),
      ...(learningDoc ?? {}),
      ...(cpDoc ?? {}),
      accountId: targetAccountId,
      stateVersion: 0,
    } as AatPersistenceSnapshot;

    await this.save(targetAccountId, merged);
    return {
      migrated: true,
      reason: `Non-destructively copied legacy global_aat_v1 snapshot into isolated account ${targetAccountId}.`,
    };
  }
}
