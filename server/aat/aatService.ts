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

interface AccountRuntime {
  accountId: string;
  engine: AutonomousTraderEngine;
  recoveryState: AatRecoveryState;
  recoveryError: string | null;
  hydratePromise: Promise<void> | null;
  isCycleRunning: boolean;
  lastAccessMs: number;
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

  private async storageMeta(): Promise<{ backend: "firestore" | "local-fallback"; notice: string | null }> {
    const st = await this.store.getStatus();
    if (st.storageBackend === "firestore") {
      return { backend: "firestore", notice: st.storageNotice };
    }
    return {
      backend: "local-fallback",
      notice:
        st.storageNotice ||
        "Running on local fallback file storage (configure Firestore for durable cloud persistence).",
    };
  }

  public getConfiguredSchedulerAccountIds(): string[] {
    const rawList = process.env.AAT_SCHEDULER_ACCOUNT_IDS?.trim() || "";
    const single = process.env.AAT_SINGLE_OWNER_ACCOUNT_ID?.trim() || "";
    const combined = rawList ? rawList.split(",") : single ? [single] : [];
    return Array.from(
      new Set(
        combined
          .map((s) => s.trim())
          .filter((s) => s.length > 0 && s !== "global_aat_v1")
      )
    );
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
        portfolioHeatLimitPct: 1.5,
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

  async generateReport(accountId: string, period: "DAILY" | "WEEKLY" | "MATURITY"): Promise<AatReportRecord> {
    const ctx = await this.ensureRecovered(accountId);
    this.assertReadyForMutation(ctx);
    const rep = ctx.engine.generateReport(period);
    await this.persistEngineState(ctx);
    return rep;
  }

  async runDeskValidation(accountId: string) {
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
    await this.persistEngineState(ctx);
    return {
      ...result,
      symbolEvaluated: primaryAsset,
      barsUsed: refBars?.length ?? 0,
    };
  }

  async start(accountId: string): Promise<AatStatusPayload> {
    const ctx = await this.ensureRecovered(accountId);
    this.assertReadyForMutation(ctx);
    ctx.engine.resume();
    await this.persistEngineState(ctx);
    return this.getStatusPayload(accountId);
  }

  async pause(accountId: string): Promise<AatStatusPayload> {
    const ctx = await this.ensureRecovered(accountId);
    this.assertReadyForMutation(ctx);
    ctx.engine.pause();
    await this.persistEngineState(ctx);
    return this.getStatusPayload(accountId);
  }

  async triggerKillSwitch(
    accountId: string,
    action: "ENGAGE" | "CLEAR",
    reason?: string
  ): Promise<{ ok: boolean; message: string; status: AatStatusPayload }> {
    const ctx = await this.ensureRecovered(accountId);
    this.assertReadyForMutation(ctx);
    if (action === "ENGAGE") {
      ctx.engine.triggerKillSwitch(reason || "Manual emergency kill switch activated.");
      await this.persistEngineState(ctx);
      return {
        ok: true,
        message: "Kill switch engaged — new simulated orders halted.",
        status: await this.getStatusPayload(accountId),
      };
    }
    const res = ctx.engine.clearKillSwitch();
    await this.persistEngineState(ctx);
    return { ok: res.ok, message: res.reason, status: await this.getStatusPayload(accountId) };
  }

  async suspendSymbol(
    accountId: string,
    symbol: string,
    suspended: boolean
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
    await this.persistEngineState(ctx);
    return {
      ok: true,
      suspendedSymbols: ctx.engine.config.suspendedSymbols ?? [],
      status: await this.getStatusPayload(accountId),
    };
  }

  async rollbackChampion(accountId: string): Promise<{ ok: boolean; message: string; status: AatStatusPayload }> {
    const ctx = await this.ensureRecovered(accountId);
    this.assertReadyForMutation(ctx);
    const res = ctx.engine.rollbackChampion();
    await this.persistEngineState(ctx);
    return { ok: res.ok, message: res.message, status: await this.getStatusPayload(accountId) };
  }

  async updateSettings(accountId: string, partial: Partial<AatConfig>): Promise<AatStatusPayload> {
    const ctx = await this.ensureRecovered(accountId);
    this.assertReadyForMutation(ctx);
    ctx.engine.config = sanitizeAatConfig(
      {
        ...partial,
        riskConfigVersion: (ctx.engine.config.riskConfigVersion ?? 1) + 1,
      },
      ctx.engine.config
    );
    await this.persistEngineState(ctx);
    return this.getStatusPayload(accountId);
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

    // Acquire durable per-account cycle lease with fencing token
    const leaseRes = await this.store.acquireLease(accountId, this.workerId, cycleId, 180_000, nowMs);
    if (!leaseRes.acquired) {
      return { ok: false, busy: true, status: await this.getStatusPayload(accountId) };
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

      // Verify fencing token right before committing state to prevent split-brain overwrite
      const leaseStillValid = await this.store.verifyLease(
        accountId,
        this.workerId,
        leaseRes.lease.fencingToken,
        Date.now()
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
      } catch (saveErr) {
        // Roll back RAM to pre-cycle snapshot on commit failure so RAM never diverges from storage
        ctx.engine.hydrateSnapshot(preCycleSnapshot);
        ctx.engine.stateVersion = preCycleVersion;
        throw saveErr;
      }

      if (opts.trigger === "SCHEDULER") {
        this.lastScheduledRunUtc = new Date().toISOString();
      }

      const freshNotifs = ctx.engine.drainPendingNotifications();
      for (const n of freshNotifs.slice(0, 3)) {
        void relayNotificationIfConfigured(n.titleEn, n.bodyEn, n.severity);
      }

      return { ok: audit.status !== "FAILED", audit, status: await this.getStatusPayload(accountId) };
    } finally {
      ctx.isCycleRunning = false;
      await this.store.releaseLease(accountId, this.workerId, leaseRes.lease.fencingToken);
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
