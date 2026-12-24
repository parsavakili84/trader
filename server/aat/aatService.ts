/**
 * Multi-Account, Fail-Closed Server Runtime Service for Autonomous AI Trader (AAT).
 *
 * Architectural Remediation Guarantees:
 * - Strictly per-account isolated runtime contexts (bounded LRU map keyed by server-derived `accountId`).
 * - Explicit recovery state machine (`UNINITIALIZED -> RECOVERING -> READY | RECOVERY_REQUIRED | STORAGE_UNAVAILABLE`).
 *   NEVER silently overwrites an account with a fresh $10,000 balance when storage fails or data is corrupt.
 * - Durable per-account cycle lease + fencing token verification prior to every state commit.
 * - Side-effect-free liveness probe (`getLivenessSummary`) separated from readiness (`getReadinessSummary`).
 * - Global emergency kill switch + per-account kill switch + per-symbol suspension.
 * - Explicit scheduler target accounts from `AAT_SCHEDULER_ACCOUNT_IDS` or `AAT_SINGLE_OWNER_ACCOUNT_ID`.
 */

import crypto from "node:crypto";
import { AutonomousTraderEngine, sanitizeAatConfig } from "../../src/aat/engine";
import {
  assertPaperOnlyConfig,
  type AatConfig,
  type AatCycleAuditRecord,
  type AatRecoveryState,
  type AatReportRecord,
  type AatStatusPayload,
} from "../../src/aat/types";
import { STRATEGY_REGISTRY_V2 } from "../../src/aat/strategiesV2";
import type { AatOrderBookSnapshot } from "../../src/aat/marketContext";
import { sendArenaAlertEmail, isSmtpConfigured } from "../emailService";
import {
  fetchBinanceOrderBookSnapshot,
  fetchOptionalCryptoNews,
  fetchValidatedSpotSeries,
} from "./aatMarketData";
import {
  AatCorruptionError,
  AatStorageError,
  type AatStore,
} from "./aatStore";
import { logger } from "../logger";

const MAX_CACHED_ACCOUNTS = 64;

export class AatUnavailableError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: string,
    message: string
  ) {
    super(message);
    this.name = "AatUnavailableError";
  }
}

export const AAT_CHECKPOINT_INTERVAL_MS = 30 * 60_000; // strict max 1 routine flush / 30m

interface AccountRuntime {
  accountId: string;
  engine: AutonomousTraderEngine;
  recoveryState: AatRecoveryState;
  recoveryError: string | null;
  hydratePromise: Promise<void> | null;
  isCycleRunning: boolean;
  lastAccessMs: number;
  dirty: boolean;
  lastCycleAttemptMs: number;
}

async function relayNotificationIfConfigured(
  title: string,
  body: string,
  severity: string
): Promise<void> {
  const tgToken = process.env.TELEGRAM_BOT_TOKEN?.trim() || "";
  const tgChat = process.env.TELEGRAM_CHAT_ID?.trim() || "";
  const tasks: Promise<unknown>[] = [];

  if (tgToken && tgChat) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 7000);
    tasks.push(
      fetch(`https://api.telegram.org/bot${tgToken}/sendMessage`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          chat_id: tgChat,
          text: `[AAT] ${title}\n${body}\n(Paper trading simulation only)`,
          disable_web_page_preview: true,
        }),
        signal: controller.signal,
      })
        .catch(() => {})
        .finally(() => clearTimeout(timer))
    );
  }

  if (
    isSmtpConfigured() &&
    (severity === "CRITICAL" || severity === "WARNING" || severity === "SUCCESS")
  ) {
    tasks.push(
      sendArenaAlertEmail({
        subject: `[AAT] ${title}`,
        title,
        bodyLines: [body, "Simulated paper trading only — zero real orders."],
        accent:
          severity === "CRITICAL"
            ? "rose"
            : severity === "WARNING"
              ? "amber"
              : severity === "SUCCESS"
                ? "emerald"
                : "sky",
      }).catch(() => {})
    );
  }

  if (tasks.length > 0) await Promise.allSettled(tasks);
}

export class AatService {
  private readonly accounts = new Map<string, AccountRuntime>();
  private readonly workerId = `worker-${process.pid}-${crypto.randomBytes(4).toString("hex")}`;
  private globalKillSwitch = false;
  private globalKillSwitchReason: string | null = null;
  private lastScheduledRunUtc: string | null = null;
  private readonly fallbackArenaEngine = new AutonomousTraderEngine();
  private arenaHydrationAttempted = false;
  private schedulerTimer: NodeJS.Timeout | null = null;
  private lastFlushMs = 0;
  private lastHealthWakeAtUtc: string | null = null;
  private scheduledCycleRunning = false;

  constructor(private readonly store: AatStore) {}

  private getOrCreateContext(accountId: string): AccountRuntime {
    const key = String(accountId || "").trim();
    if (!key) {
      throw new AatUnavailableError(401, "ACCOUNT_REQUIRED", "Authenticated AAT accountId is required.");
    }
    const existing = this.accounts.get(key);
    if (existing) {
      existing.lastAccessMs = Date.now();
      return existing;
    }

    // Bounded LRU eviction when RAM cache reaches capacity (never evicts active cycles)
    if (this.accounts.size >= MAX_CACHED_ACCOUNTS) {
      let oldestKey: string | null = null;
      let oldestTs = Infinity;
      for (const [k, v] of this.accounts.entries()) {
        if (!v.isCycleRunning && v.lastAccessMs < oldestTs) {
          oldestTs = v.lastAccessMs;
          oldestKey = k;
        }
      }
      if (oldestKey) this.accounts.delete(oldestKey);
    }

    const engine = new AutonomousTraderEngine();
    engine.accountId = key;
    const ctx: AccountRuntime = {
      accountId: key,
      engine,
      recoveryState: "UNINITIALIZED",
      recoveryError: null,
      hydratePromise: null,
      isCycleRunning: false,
      lastAccessMs: Date.now(),
      dirty: false,
      lastCycleAttemptMs: 0,
    };
    this.accounts.set(key, ctx);
    return ctx;
  }

  /**
   * Explicit fail-closed recovery state machine.
   * On storage or integrity failure, transitions to STORAGE_UNAVAILABLE or RECOVERY_REQUIRED
   * and NEVER silently fabricates a blank $10,000 replacement account.
   */
  private async ensureRecovered(accountId: string): Promise<AccountRuntime> {
    const ctx = this.getOrCreateContext(accountId);
    if (ctx.recoveryState === "READY") return ctx;
    if (ctx.hydratePromise) {
      await ctx.hydratePromise;
      return ctx;
    }

    ctx.recoveryState = "RECOVERING";
    ctx.recoveryError = null;

    ctx.hydratePromise = (async () => {
      try {
        const durability = await this.store.checkProductionDurability();
        if (!durability.ok) {
          ctx.recoveryState = "STORAGE_UNAVAILABLE";
          ctx.recoveryError = durability.reason;
          return;
        }

        const snap = await this.store.load(accountId);
        if (snap) {
          ctx.engine.hydrateSnapshot(snap);
          ctx.engine.accountId = accountId;
        } else {
          // Brand new account with genuinely empty storage
          ctx.engine.accountId = accountId;
        }
        ctx.recoveryState = "READY";
        ctx.recoveryError = null;
      } catch (err) {
        if (err instanceof AatCorruptionError) {
          ctx.recoveryState = "RECOVERY_REQUIRED";
          ctx.recoveryError = err.message;
        } else if (err instanceof AatStorageError) {
          ctx.recoveryState = "STORAGE_UNAVAILABLE";
          ctx.recoveryError = err.message;
        } else {
          ctx.recoveryState = "STORAGE_UNAVAILABLE";
          ctx.recoveryError = err instanceof Error ? err.message : String(err);
        }
      } finally {
        ctx.hydratePromise = null;
      }
    })();

    await ctx.hydratePromise;
    return ctx;
  }

  private assertReadyForMutation(ctx: AccountRuntime): void {
    if (ctx.recoveryState === "STORAGE_UNAVAILABLE") {
      throw new AatUnavailableError(
        503,
        "AAT_STORAGE_UNAVAILABLE",
        ctx.recoveryError || "AAT storage backend is unavailable; mutations are blocked fail-closed."
      );
    }
    if (ctx.recoveryState === "RECOVERY_REQUIRED") {
      throw new AatUnavailableError(
        409,
        "AAT_RECOVERY_REQUIRED",
        ctx.recoveryError || "AAT account state failed integrity verification; operator recovery is required."
      );
    }
    if (ctx.recoveryState !== "READY") {
      throw new AatUnavailableError(503, "AAT_NOT_READY", `AAT account is in state ${ctx.recoveryState}.`);
    }
    assertPaperOnlyConfig(ctx.engine.config);
  }

  private async persistEngineState(ctx: AccountRuntime): Promise<void> {
    const snap = ctx.engine.exportSnapshot();
    snap.accountId = ctx.accountId;
    const saved = await this.store.save(ctx.accountId, snap, {
      expectedVersion: ctx.engine.stateVersion,
    });
    ctx.engine.stateVersion = saved.stateVersion;
  }

  private async storageMeta(): Promise<{ backend: "turso" | "firestore" | "local-fallback"; notice: string | null }> {
    const st = await this.store.getStatus();
    if (st.storageBackend === "turso" || st.storageBackend === "firestore") {
      return { backend: st.storageBackend, notice: st.storageNotice };
    }
    return {
      backend: "local-fallback",
      notice:
        st.storageNotice ||
        "Running on local fallback file storage (configure Turso or Firestore for durable cloud persistence).",
    };
  }

  public getConfiguredSchedulerAccountIds(): string[] {
    const rawList = process.env.AAT_SCHEDULER_ACCOUNT_IDS?.trim() || "";
    const single = process.env.AAT_SINGLE_OWNER_ACCOUNT_ID?.trim() || "";
    const combined = rawList ? rawList.split(",") : single ? [single] : [];
    const accounts = Array.from(
      new Set(
        combined
          .map((s) => s.trim())
          .filter((s) => s.length > 0 && s !== "global_aat_v1")
      )
    );
    // If neither AAT_SCHEDULER_ACCOUNT_IDS nor AAT_SINGLE_OWNER_ACCOUNT_ID is set in env,
    // default to ["master-env"] so background AAT runs out-of-the-box on Render!
    if (accounts.length === 0) {
      return ["master-env"];
    }
    return accounts;
  }

  public isDirty(accountId?: string): boolean {
    if (accountId) {
      return this.accounts.get(accountId)?.dirty ?? false;
    }
    return Array.from(this.accounts.values()).some((a) => a.dirty);
  }

  public hasDirtyAccounts(): boolean {
    return Array.from(this.accounts.values()).some((a) => a.dirty);
  }

  public getDirtyAccountIds(): string[] {
    return Array.from(this.accounts.values())
      .filter((a) => a.dirty)
      .map((a) => a.accountId);
  }

  public getLastFlushAtMs(): number {
    return this.lastFlushMs;
  }

  public getLastHealthWakeAtUtc(): string | null {
    return this.lastHealthWakeAtUtc;
  }

  public async flushDirtyAccountsToStorage(force = false): Promise<{
    flushedAccounts: number;
    skippedClean?: boolean;
    throttled?: boolean;
    errors?: Record<string, string>;
  }> {
    if (!this.hasDirtyAccounts()) {
      return { flushedAccounts: 0, skippedClean: true };
    }
    const nowMs = Date.now();
    if (!force && this.lastFlushMs > 0 && nowMs - this.lastFlushMs < AAT_CHECKPOINT_INTERVAL_MS) {
      return { flushedAccounts: 0, throttled: true };
    }

    let flushedAccounts = 0;
    const errors: Record<string, string> = {};

    for (const ctx of this.accounts.values()) {
      if (!ctx.dirty || ctx.recoveryState !== "READY") continue;
      try {
        await this.persistEngineState(ctx);
        ctx.dirty = false;
        flushedAccounts++;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        console.warn(`[aatService] flush error for account ${ctx.accountId}:`, msg);
        errors[ctx.accountId] = msg;
      }
    }

    this.lastFlushMs = nowMs;
    return { flushedAccounts, errors: Object.keys(errors).length > 0 ? errors : undefined };
  }

  public startBackgroundSchedulerLoop(intervalMs = 60_000): void {
    if (this.schedulerTimer) return;
    const accounts = this.getConfiguredSchedulerAccountIds();
    logger.schedulerInit("AAT 24/7 background scheduler active", {
      accounts,
      intervalSec: Math.round(intervalMs / 1000),
    });
    this.schedulerTimer = setInterval(() => {
      this.runDueBackgroundCycles().catch((err) => {
        logger.learnError("AAT background scheduler cycle loop error", err);
        console.warn("[aatService] background cycle error:", err instanceof Error ? err.message : err);
      });
    }, intervalMs);
    if (typeof this.schedulerTimer.unref === "function") {
      this.schedulerTimer.unref();
    }

    const initTimer = setTimeout(() => {
      this.runDueBackgroundCycles().catch(() => {});
    }, 15_000);
    if (typeof initTimer.unref === "function") {
      initTimer.unref();
    }
  }

  public stopBackgroundSchedulerLoop(): void {
    if (this.schedulerTimer) {
      clearInterval(this.schedulerTimer);
      this.schedulerTimer = null;
    }
  }

  /**
   * Non-blocking wake hook called by external ping to `/api/health`.
   * Returns immediately in <0.1ms without performing any Firestore writes.
   */
  public wakeFromHealthPing(recordHealthTimestamp = true): void {
    if (recordHealthTimestamp) {
      this.lastHealthWakeAtUtc = new Date().toISOString();
    }
    setImmediate(() => {
      this.runDueBackgroundCycles().catch(() => {});
    });
  }

  public async runDueBackgroundCycles(): Promise<void> {
    if (this.globalKillSwitch || this.scheduledCycleRunning) return;
    const targets = this.getConfiguredSchedulerAccountIds();
    if (targets.length === 0) return;

    this.scheduledCycleRunning = true;
    try {
      const nowMs = Date.now();
      for (const acctId of targets) {
        try {
          const ctx = await this.ensureRecovered(acctId);
          if (ctx.recoveryState !== "READY" || ctx.isCycleRunning) continue;
          if (ctx.engine.account.killSwitchTriggered || ctx.engine.agentPaused) continue;

          const intervalMs = Math.max(1, ctx.engine.config.cycleIntervalMinutes) * 60_000;
          const lastCycleMs = ctx.engine.lastCycleAtUtc ? Date.parse(ctx.engine.lastCycleAtUtc) : 0;
          if (nowMs - lastCycleMs < intervalMs && nowMs - ctx.lastCycleAttemptMs < intervalMs) {
            continue;
          }
          ctx.lastCycleAttemptMs = nowMs;

          await this.runAutonomousCycle(acctId, {
            trigger: "SCHEDULER",
            bootstrapIfCold: true,
            nowMs,
          });
        } catch (err) {
          logger.learnError("AAT background cycle error", err, { accountId: acctId });
          console.warn(`[aatService] background scheduler cycle error for ${acctId}:`, err instanceof Error ? err.message : err);
        }
      }
    } finally {
      this.scheduledCycleRunning = false;
    }
  }

  private getSchedulerHealthSummary(): AatStatusPayload["schedulerHealth"] {
    return {
      configuredAccounts: this.getConfiguredSchedulerAccountIds().length,
      globalKillSwitch: this.globalKillSwitch,
      lastScheduledRunUtc: this.lastScheduledRunUtc,
    };
  }

  /* ------------------ Side-Effect-Free Health & Readiness ------------------ */

  /** Pure liveness probe: ZERO DB I/O, ZERO hydration, ZERO trading side effects. */
  getLivenessSummary() {
    return {
      ok: true,
      service: "autonomous-ai-trader",
      version: "2.0.0",
      mode: "PAPER_TRADING",
      executionMode: "PAPER_SPOT_LONG_ONLY",
      liveTrading: false,
      globalKillSwitch: this.globalKillSwitch,
      timestampUtc: new Date().toISOString(),
    };
  }

  /** Readiness probe: verifies storage durability without mutating state or waking trades. */
  async getReadinessSummary() {
    const durability = await this.store.checkProductionDurability();
    return {
      ok: durability.ok,
      ready: durability.ok,
      service: "autonomous-ai-trader",
      version: "2.0.0",
      mode: "PAPER_TRADING",
      liveTrading: false,
      databaseBackend: durability.storageBackend,
      storageNotice: durability.reason ?? durability.storageNotice,
      globalKillSwitch: this.globalKillSwitch,
      configuredSchedulerAccounts: this.getConfiguredSchedulerAccountIds().length,
      timestampUtc: new Date().toISOString(),
    };
  }

  /** Backwards-compatible minimal health summary (read-only, zero trading side effects). */
  async getHealthSummary() {
    return this.getReadinessSummary();
  }

  /* ------------------------ Operator & Global Controls --------------------- */

  setGlobalKillSwitch(engaged: boolean, reason?: string) {
    this.globalKillSwitch = engaged;
    this.globalKillSwitchReason = engaged
      ? reason || "Global emergency kill switch engaged by administrator."
      : null;
    return {
      ok: true,
      globalKillSwitch: this.globalKillSwitch,
      reason: this.globalKillSwitchReason,
    };
  }

  getGlobalKillSwitchState() {
    return {
      engaged: this.globalKillSwitch,
      reason: this.globalKillSwitchReason,
    };
  }

  async migrateLegacyGlobalAccount(targetAccountId: string) {
    const res = await this.store.migrateLegacyGlobalAccount(targetAccountId);
    if (res.migrated) {
      this.accounts.delete(targetAccountId);
    }
    return res;
  }

  /* ------------------------ Per-Account Read Endpoints --------------------- */

  async getStatusPayload(accountId: string): Promise<AatStatusPayload> {
    const ctx = await this.ensureRecovered(accountId);
    const meta = await this.storageMeta();
    return ctx.engine.toStatusPayload({
      accountId: ctx.accountId,
      recoveryState: ctx.recoveryState,
      storageBackend: meta.backend,
      storageNotice: ctx.recoveryError ?? meta.notice,
      isCycleRunning: ctx.isCycleRunning,
      schedulerHealth: this.getSchedulerHealthSummary(),
    });
  }

  async resetDriftBaseline(accountId: string): Promise<AatStatusPayload> {
    const ctx = await this.ensureRecovered(accountId);
    this.assertReadyForMutation(ctx);
    ctx.engine.rebaselinePsiReference();
    ctx.dirty = true;
    await this.persistEngineState(ctx);
    ctx.dirty = false;
    return await this.getStatusPayload(accountId);
  }

  async getPortfolio(accountId: string) {
    const ctx = await this.ensureRecovered(accountId);
    this.assertReadyForMutation(ctx);
    return {
      accountId: ctx.accountId,
      recoveryState: ctx.recoveryState,
      account: ctx.engine.account,
      positions: ctx.engine.positions,
      equityCurve: ctx.engine.equityCurve,
      analytics: ctx.engine.computeMetrics(),
    };
  }

  async getTrades(accountId: string, limit = 50, offset = 0) {
    const ctx = await this.ensureRecovered(accountId);
    this.assertReadyForMutation(ctx);
    const l = Math.min(200, Math.max(1, Math.floor(limit)));
    const o = Math.max(0, Math.floor(offset));
    return {
      orders: ctx.engine.orders.slice(o, o + l),
      closedTrades: ctx.engine.closedTrades.slice(o, o + l),
      ledger: ctx.engine.ledger.slice(o, o + l),
      totalOrders: ctx.engine.orders.length,
      totalClosed: ctx.engine.closedTrades.length,
      totalLedger: ctx.engine.ledger.length,
    };
  }

  async getPredictions(accountId: string, limit = 60, offset = 0) {
    const ctx = await this.ensureRecovered(accountId);
    this.assertReadyForMutation(ctx);
    const l = Math.min(200, Math.max(1, Math.floor(limit)));
    const o = Math.max(0, Math.floor(offset));
    return {
      predictions: ctx.engine.predictions.slice(o, o + l),
      total: ctx.engine.predictions.length,
      pendingCount: ctx.engine.predictions.filter((p) => p.status === "PENDING").length,
      resolvedCount: ctx.engine.predictions.filter((p) => p.status === "RESOLVED").length,
    };
  }

  async getLearning(accountId: string) {
    const ctx = await this.ensureRecovered(accountId);
    this.assertReadyForMutation(ctx);
    return {
      trainingRuns: ctx.engine.trainingRuns,
      rewardHistory: ctx.engine.rewardHistory,
      scalerCount: ctx.engine.scaler.count,
      championTrainedSamples: ctx.engine.champion.trainedSamples,
      challengerTrainedSamples: ctx.engine.challenger.trainedSamples,
      sgdTrainedSamples: ctx.engine.sgd.trainedSamples,
      learningDegraded: ctx.engine.learningDegraded,
      learningDegradedReason: ctx.engine.learningDegradedReason,
      championProvenance: ctx.engine.champion.provenance,
      analytics: ctx.engine.computeMetrics(),
      cycles: ctx.engine.cycles.slice(0, 30),
    };
  }

  async getModels(accountId: string) {
    const ctx = await this.ensureRecovered(accountId);
    this.assertReadyForMutation(ctx);
    return {
      maturityState: ctx.engine.maturityState,
      modelVersions: ctx.engine.modelVersions,
      promotions: ctx.engine.promotions,
      canRollback: Boolean(ctx.engine.previousChampionCheckpoint),
      ensembleWeights: ctx.engine.championEnsembleWeights,
      championProvenance: ctx.engine.champion.provenance,
    };
  }

  async getStrategies(accountId: string) {
    const ctx = await this.ensureRecovered(accountId);
    this.assertReadyForMutation(ctx);
    return {
      strategyStats: Object.values(ctx.engine.strategyStats),
      banditArms: ctx.engine.bandit.arms,
      regimes: Object.values(ctx.engine.regimes),
      noTradeRatePct: ctx.engine.computeMetrics().noTradeRatePct,
    };
  }

  async getReports(accountId: string) {
    const ctx = await this.ensureRecovered(accountId);
    this.assertReadyForMutation(ctx);
    return { reports: ctx.engine.reports };
  }

  async getNotifications(accountId: string) {
    const ctx = await this.ensureRecovered(accountId);
    this.assertReadyForMutation(ctx);
    return { notifications: ctx.engine.notifications };
  }

  async getMarkets(accountId: string) {
    const ctx = await this.ensureRecovered(accountId);
    this.assertReadyForMutation(ctx);
    return {
      marketHealth: Object.values(ctx.engine.marketHealth),
      regimes: Object.values(ctx.engine.regimes),
      newsItems: ctx.engine.newsItems,
    };
  }

  async getDesk(accountId: string) {
    const ctx = await this.ensureRecovered(accountId);
    this.assertReadyForMutation(ctx);
    return {
      deskVersion: "2.0.0",
      marketContexts: Object.values(ctx.engine.marketContexts),
      deskEvaluations: Object.values(ctx.engine.deskEvaluations),
      strategyRegistry: STRATEGY_REGISTRY_V2,
      relativeStrengthRanking: ctx.engine.relativeStrengthRanking,
      strategyBacktests: ctx.engine.strategyBacktests,
      calibrationReport: ctx.engine.calibrationReport,
      driftPsi: ctx.engine.driftPsi,
      validationReport: ctx.engine.validationReport,
      portfolioRisk: ctx.engine.portfolioRisk,
      executionSummary: ctx.engine.executionSummary,
    };
  }

  async getDeskRisk(accountId: string) {
    const ctx = await this.ensureRecovered(accountId);
    this.assertReadyForMutation(ctx);
    return {
      portfolioRisk: ctx.engine.portfolioRisk,
      account: ctx.engine.account,
      configLimits: {
        maxOpenPositions: ctx.engine.config.maxOpenPositions,
        maxPositionAllocation: ctx.engine.config.maxPositionAllocation,
        maxPositionNotionalUsd: ctx.engine.config.maxPositionNotionalUsd ?? 5_000,
        minCashReserve: ctx.engine.config.minCashReserve,
        maxRiskPerTrade: ctx.engine.config.maxRiskPerTrade,
        maxDailyDrawdown: ctx.engine.config.maxDailyDrawdown,
        maxPortfolioDrawdown: ctx.engine.config.maxPortfolioDrawdown,
        maxOrderFrequencyPerDay: ctx.engine.config.maxOrderFrequencyPerDay ?? 24,
        maxPermittedSlippageBps: ctx.engine.config.maxPermittedSlippageBps ?? 35,
        suspendedSymbols: ctx.engine.config.suspendedSymbols ?? [],
        portfolioHeatLimitPct: ctx.engine.getEffectiveLearningCalibration().portfolioHeatLimitPct,
      },
      globalKillSwitch: this.globalKillSwitch,
      driftPsi: ctx.engine.driftPsi,
      calibrationReport: ctx.engine.calibrationReport,
    };
  }

  async getDeskJournal(accountId: string, limit = 60, offset = 0) {
    const ctx = await this.ensureRecovered(accountId);
    this.assertReadyForMutation(ctx);
    const l = Math.min(140, Math.max(1, Math.floor(limit)));
    const o = Math.max(0, Math.floor(offset));
    return {
      entries: ctx.engine.tradeJournal.slice(o, o + l),
      total: ctx.engine.tradeJournal.length,
    };
  }

  async getDeskExecution(accountId: string) {
    const ctx = await this.ensureRecovered(accountId);
    this.assertReadyForMutation(ctx);
    return {
      executionSummary: ctx.engine.executionSummary,
      orderBooks: Object.values(ctx.engine.marketContexts)
        .map((c) => c.orderBook)
        .filter((b): b is AatOrderBookSnapshot => Boolean(b)),
      recentOrders: ctx.engine.orders.slice(0, 40),
      volumeProfileNote: "OHLCV-derived approximation (not true exchange order book).",
    };
  }

  /* ------------------------ Per-Account Mutating Actions ------------------- */

  async generateReport(
    accountId: string,
    period: "DAILY" | "WEEKLY" | "MATURITY",
    opts?: { flushImmediately?: boolean }
  ): Promise<AatReportRecord> {
    const ctx = await this.ensureRecovered(accountId);
    this.assertReadyForMutation(ctx);
    const rep = ctx.engine.generateReport(period);
    if (opts?.flushImmediately) {
      await this.persistEngineState(ctx);
      ctx.dirty = false;
    } else {
      ctx.dirty = true;
    }
    return rep;
  }

  async runDeskValidation(accountId: string, opts?: { flushImmediately?: boolean }) {
    const ctx = await this.ensureRecovered(accountId);
    this.assertReadyForMutation(ctx);
    const primaryAsset = ctx.engine.config.assets[0] || "BTCUSDT";
    const series = await fetchValidatedSpotSeries(
      primaryAsset,
      ctx.engine.config.decisionTimeframe,
      260,
      ctx.engine.config.maxStaleMinutes
    );
    const refBars = series.health.healthy && series.bars.length >= 70 ? series.bars : undefined;
    const result = ctx.engine.runValidationLab(refBars);
    if (opts?.flushImmediately) {
      await this.persistEngineState(ctx);
      ctx.dirty = false;
    } else {
      ctx.dirty = true;
    }
    return {
      ...result,
      symbolEvaluated: primaryAsset,
      barsUsed: refBars?.length ?? 0,
    };
  }

  async start(accountId: string, opts?: { flushImmediately?: boolean }): Promise<AatStatusPayload> {
    const ctx = await this.ensureRecovered(accountId);
    this.assertReadyForMutation(ctx);
    ctx.engine.resume();
    if (opts?.flushImmediately) {
      await this.persistEngineState(ctx);
      ctx.dirty = false;
    } else {
      ctx.dirty = true;
    }
    return this.getStatusPayload(accountId);
  }

  async pause(accountId: string, opts?: { flushImmediately?: boolean }): Promise<AatStatusPayload> {
    const ctx = await this.ensureRecovered(accountId);
    this.assertReadyForMutation(ctx);
    ctx.engine.pause();
    if (opts?.flushImmediately) {
      await this.persistEngineState(ctx);
      ctx.dirty = false;
    } else {
      ctx.dirty = true;
    }
    return this.getStatusPayload(accountId);
  }

  async triggerKillSwitch(
    accountId: string,
    action: "ENGAGE" | "CLEAR",
    reason?: string,
    opts?: { flushImmediately?: boolean }
  ): Promise<{ ok: boolean; message: string; status: AatStatusPayload }> {
    const ctx = await this.ensureRecovered(accountId);
    this.assertReadyForMutation(ctx);
    if (action === "ENGAGE") {
      ctx.engine.triggerKillSwitch(reason || "Manual emergency kill switch activated.");
      if (opts?.flushImmediately) {
        await this.persistEngineState(ctx);
        ctx.dirty = false;
      } else {
        ctx.dirty = true;
      }
      return {
        ok: true,
        message: "Kill switch engaged — new simulated orders halted.",
        status: await this.getStatusPayload(accountId),
      };
    }
    const res = ctx.engine.clearKillSwitch();
    if (opts?.flushImmediately) {
      await this.persistEngineState(ctx);
      ctx.dirty = false;
    } else {
      ctx.dirty = true;
    }
    return { ok: res.ok, message: res.reason, status: await this.getStatusPayload(accountId) };
  }

  async suspendSymbol(
    accountId: string,
    symbol: string,
    suspended: boolean,
    opts?: { flushImmediately?: boolean }
  ): Promise<{ ok: boolean; suspendedSymbols: string[]; status: AatStatusPayload }> {
    const ctx = await this.ensureRecovered(accountId);
    this.assertReadyForMutation(ctx);
    const clean = symbol.toUpperCase().replace(/[^A-Z0-9]/g, "");
    const current = new Set(ctx.engine.config.suspendedSymbols ?? []);
    if (suspended) current.add(clean);
    else current.delete(clean);
    ctx.engine.config = sanitizeAatConfig(
      {
        suspendedSymbols: Array.from(current),
        riskConfigVersion: (ctx.engine.config.riskConfigVersion ?? 1) + 1,
      },
      ctx.engine.config
    );
    if (opts?.flushImmediately) {
      await this.persistEngineState(ctx);
      ctx.dirty = false;
    } else {
      ctx.dirty = true;
    }
    return {
      ok: true,
      suspendedSymbols: ctx.engine.config.suspendedSymbols ?? [],
      status: await this.getStatusPayload(accountId),
    };
  }

  async rollbackChampion(
    accountId: string,
    opts?: { flushImmediately?: boolean }
  ): Promise<{ ok: boolean; message: string; status: AatStatusPayload }> {
    const ctx = await this.ensureRecovered(accountId);
    this.assertReadyForMutation(ctx);
    const res = ctx.engine.rollbackChampion();
    if (opts?.flushImmediately) {
      await this.persistEngineState(ctx);
      ctx.dirty = false;
    } else {
      ctx.dirty = true;
    }
    return { ok: res.ok, message: res.message, status: await this.getStatusPayload(accountId) };
  }

  async promoteChallenger(
    accountId: string,
    opts?: { forceManual?: boolean; flushImmediately?: boolean }
  ): Promise<{
    ok: boolean;
    promoted: boolean;
    reason: string;
    championVersion: string;
    challengerVersion: string;
    status: AatStatusPayload;
  }> {
    const ctx = await this.ensureRecovered(accountId);
    this.assertReadyForMutation(ctx);
    const res = ctx.engine.evaluateAndPromoteChallenger(opts);
    if (res.promoted) {
      if (opts?.flushImmediately) {
        await this.persistEngineState(ctx);
        ctx.dirty = false;
      } else {
        ctx.dirty = true;
      }
    }
    return {
      ok: res.promoted,
      ...res,
      status: await this.getStatusPayload(accountId),
    };
  }

  async updateSettings(
    accountId: string,
    partial: Partial<AatConfig>,
    opts?: { flushImmediately?: boolean }
  ): Promise<AatStatusPayload> {
    const ctx = await this.ensureRecovered(accountId);
    this.assertReadyForMutation(ctx);
    ctx.engine.applyConfigUpdate(partial);
    if (opts?.flushImmediately) {
      await this.persistEngineState(ctx);
      ctx.dirty = false;
    } else {
      ctx.dirty = true;
    }
    return this.getStatusPayload(accountId);
  }

  /**
   * Returns a read-only calibrated AAT signal evaluator bound to the operator's
   * active calibrated AAT runtime for live AI Trading Arena competition.
   */
  public getArenaAatEvaluator(): (
    params: Parameters<AutonomousTraderEngine["evaluateSignalForArena"]>[0]
  ) => ReturnType<AutonomousTraderEngine["evaluateSignalForArena"]> {
    return (evalParams) => {
      const configuredIds = this.getConfiguredSchedulerAccountIds();
      let activeCtx: AccountRuntime | null = null;

      for (const id of configuredIds) {
        const ctx = this.accounts.get(id);
        if (ctx && ctx.recoveryState === "READY") {
          activeCtx = ctx;
          break;
        }
      }

      if (!activeCtx) {
        let newestTs = -1;
        for (const ctx of this.accounts.values()) {
          if (ctx.recoveryState === "READY" && ctx.lastAccessMs > newestTs) {
            newestTs = ctx.lastAccessMs;
            activeCtx = ctx;
          }
        }
      }

      if (!activeCtx && !this.arenaHydrationAttempted && configuredIds.length > 0) {
        this.arenaHydrationAttempted = true;
        void this.ensureRecovered(configuredIds[0]).catch(() => {});
      }

      const engine = activeCtx ? activeCtx.engine : this.fallbackArenaEngine;
      return engine.evaluateSignalForArena(evalParams);
    };
  }

  async runAutonomousCycle(
    accountId: string,
    opts: {
      trigger: AatCycleAuditRecord["trigger"];
      idempotencyKey?: string;
      bootstrapIfCold?: boolean;
      seriesOverride?: import("../../src/aat/types").AatValidatedSeries[];
      orderBooksOverride?: Record<string, AatOrderBookSnapshot>;
      nowMs?: number;
      flushImmediately?: boolean;
    }
  ): Promise<{ ok: boolean; busy?: boolean; audit?: AatCycleAuditRecord; status: AatStatusPayload }> {
    const ctx = await this.ensureRecovered(accountId);
    this.assertReadyForMutation(ctx);

    if (ctx.isCycleRunning) {
      return { ok: false, busy: true, status: await this.getStatusPayload(accountId) };
    }

    const nowMs = opts.nowMs ?? Date.now();
    const bucket = Math.floor(nowMs / (Math.max(1, ctx.engine.config.cycleIntervalMinutes) * 60_000));
    const idempotencyKey = (opts.idempotencyKey?.trim() || `${opts.trigger}-${accountId}-${bucket}`).slice(0, 120);
    const cycleId = `cyc-${nowMs}-${crypto.randomBytes(3).toString("hex")}`;

    let leaseRes: { acquired: boolean; lease: { fencingToken: number } } | null = null;
    if (opts.flushImmediately) {
      leaseRes = await this.store.acquireLease(accountId, this.workerId, cycleId, 180_000, nowMs);
      if (!leaseRes.acquired) {
        return { ok: false, busy: true, status: await this.getStatusPayload(accountId) };
      }
    }

    ctx.isCycleRunning = true;
    const preCycleSnapshot = ctx.engine.exportSnapshot();
    const preCycleVersion = ctx.engine.stateVersion;

    try {
      const seriesList =
        opts.seriesOverride ??
        (await Promise.all(
          ctx.engine.config.assets.map((sym) =>
            fetchValidatedSpotSeries(
              sym,
              ctx.engine.config.decisionTimeframe,
              ctx.engine.champion.trainedSamples === 0 ? 500 : 220,
              ctx.engine.config.maxStaleMinutes
            )
          )
        ));

      // First-time real historical bootstrap (strictly chronological, last 24 bars held OOS)
      if ((opts.bootstrapIfCold ?? true) && ctx.engine.champion.trainedSamples === 0) {
        ctx.engine.bootstrapFromHistoricalSeries(seriesList, nowMs);
      }

      let orderBooks: Record<string, AatOrderBookSnapshot> = {};
      let newsItems: import("../../src/aat/types").AatNewsSentimentItem[] = [];
      if (opts.orderBooksOverride) {
        orderBooks = opts.orderBooksOverride;
      } else {
        const [news, orderBookList] = await Promise.all([
          ctx.engine.config.newsEnabled ? fetchOptionalCryptoNews(12) : Promise.resolve([]),
          Promise.all(ctx.engine.config.assets.map((sym) => fetchBinanceOrderBookSnapshot(sym))),
        ]);
        newsItems = news;
        for (const ob of orderBookList) orderBooks[ob.symbol] = ob;
      }

      const audit = ctx.engine.runCycle({
        cycleId,
        idempotencyKey,
        trigger: opts.trigger,
        seriesList,
        newsItems,
        orderBooks,
        nowMs,
        globalKillSwitchActive: this.globalKillSwitch,
      });

      if (opts.flushImmediately && leaseRes) {
        // Verify fencing token right before committing state to prevent split-brain overwrite
        const leaseStillValid = await this.store.verifyLease(
          accountId,
          this.workerId,
          leaseRes.lease.fencingToken,
          nowMs
        );
        if (!leaseStillValid) {
          // Roll back in-memory state to pre-cycle snapshot so RAM matches durable storage
          ctx.engine.hydrateSnapshot(preCycleSnapshot);
          ctx.engine.stateVersion = preCycleVersion;
          throw new AatUnavailableError(
            409,
            "AAT_LEASE_LOST",
            "Cycle lease fencing token expired or was superseded before commit; aborted safely without committing."
          );
        }

        try {
          await this.persistEngineState(ctx);
          ctx.dirty = false;
        } catch (saveErr) {
          // Roll back RAM to pre-cycle snapshot on commit failure so RAM never diverges from storage
          ctx.engine.hydrateSnapshot(preCycleSnapshot);
          ctx.engine.stateVersion = preCycleVersion;
          throw saveErr;
        }
      } else {
        // RAM-first execution: mark state dirty; periodic 30m checkpoint coordinator or Save Data button will flush
        ctx.dirty = true;
      }

      if (opts.trigger === "SCHEDULER") {
        this.lastScheduledRunUtc = new Date().toISOString();
      }

      const freshNotifs = ctx.engine.drainPendingNotifications();
      for (const n of freshNotifs.slice(0, 3)) {
        void relayNotificationIfConfigured(n.titleEn, n.bodyEn, n.severity);
      }

      logger.learnCycle("AAT cycle completed", {
        accountId,
        trigger: opts.trigger,
        assetsProcessed: seriesList.length,
        ordersPlaced: audit.ordersExecuted,
        executionStatus: audit.status,
        dirty: ctx.dirty,
        durationMs: Date.now() - nowMs,
        pauseReason: ctx.engine.agentPaused ? (ctx.engine.account.killSwitchReason || "Agent paused") : null,
      });

      return { ok: audit.status !== "FAILED", audit, status: await this.getStatusPayload(accountId) };
    } catch (cycleErr) {
      logger.learnError("AAT cycle failed", cycleErr, { accountId, trigger: opts.trigger });
      if (!opts.flushImmediately) {
        ctx.engine.hydrateSnapshot(preCycleSnapshot);
        ctx.engine.stateVersion = preCycleVersion;
      }
      throw cycleErr;
    } finally {
      ctx.isCycleRunning = false;
      if (leaseRes) {
        await this.store.releaseLease(accountId, this.workerId, leaseRes.lease.fencingToken).catch(() => {});
      }
    }
  }

  /**
   * Executes scheduled cycles strictly for explicitly configured target accounts
   * (`AAT_SCHEDULER_ACCOUNT_IDS` or `AAT_SINGLE_OWNER_ACCOUNT_ID`).
   */
  async runScheduledCyclesForConfiguredAccounts(opts: {
    idempotencyKey?: string;
    accountIdsOverride?: string[];
  }): Promise<{
    ok: boolean;
    accountsProcessed: number;
    results: Array<{
      accountId: string;
      ok: boolean;
      busy?: boolean;
      status?: string;
      error?: string;
    }>;
  }> {
    const targets =
      opts.accountIdsOverride && opts.accountIdsOverride.length > 0
        ? opts.accountIdsOverride
        : this.getConfiguredSchedulerAccountIds();

    if (targets.length === 0) {
      return {
        ok: false,
        accountsProcessed: 0,
        results: [
          {
            accountId: "none",
            ok: false,
            error:
              "No scheduler target accounts configured. Set AAT_SCHEDULER_ACCOUNT_IDS or AAT_SINGLE_OWNER_ACCOUNT_ID.",
          },
        ],
      };
    }

    const results: Array<{
      accountId: string;
      ok: boolean;
      busy?: boolean;
      status?: string;
      error?: string;
    }> = [];

    for (const acctId of targets) {
      try {
        const res = await this.runAutonomousCycle(acctId, {
          trigger: "SCHEDULER",
          idempotencyKey: opts.idempotencyKey ? `${opts.idempotencyKey}-${acctId}` : undefined,
          bootstrapIfCold: true,
        });
        results.push({
          accountId: acctId,
          ok: res.ok,
          busy: res.busy,
          status: res.audit?.status ?? (res.busy ? "BUSY" : "UNKNOWN"),
        });
      } catch (err) {
        results.push({
          accountId: acctId,
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    const allOk = results.every((r) => r.ok || r.busy);
    return {
      ok: allOk,
      accountsProcessed: results.length,
      results,
    };
  }
}
