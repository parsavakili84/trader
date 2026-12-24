/**
 * Versioned REST API routes for Autonomous AI Trader (AAT) (`/api/v1/*`).
 *
 * Security & Architecture Guarantees:
 * - Strictly PAPER TRADING ONLY — zero brokerage adapters, zero real order endpoints.
 * - `/api/v1/health/live` is a pure liveness probe (zero DB I/O, zero trading side effects).
 * - `/api/v1/health/ready` verifies storage durability & readiness without mutating state.
 * - Every authenticated endpoint derives `accountId` strictly from the server-side session
 *   (`req.authSession.user.userId`) and rejects client-supplied cross-account spoofing.
 * - Strict payload schema validation rejects forbidden live-trading/leverage flags and invalid bounds.
 * - Sliding-window rate limiting on mutating control and scheduler routes.
 */

import crypto from "node:crypto";
import type { Express, Request, Response } from "express";
import type { AuthMiddlewareBundle, ServerSessionRecord } from "../authRoutes";
import type { MlPersistenceAdapter } from "../ml/mlStore";
import type { AatConfig } from "../../src/aat/types";
import { AatService, AatUnavailableError } from "./aatService";
import { AatStore } from "./aatStore";

const ALLOWED_SYMBOLS = new Set([
  "BTCUSDT",
  "ETHUSDT",
  "SOLUSDT",
  "BNBUSDT",
  "XRPUSDT",
  "ADAUSDT",
  "DOGEUSDT",
  "AVAXUSDT",
]);

const ALLOWED_TIMEFRAMES = new Set(["15m", "1h", "4h", "1d"]);

const FORBIDDEN_LIVE_KEYS = [
  "liveTrading",
  "allowRealOrders",
  "allowShortPositions",
  "allowLeverage",
  "allowMargin",
  "executionMode",
  "mode",
] as const;

const ALLOWED_SETTINGS_KEYS = new Set([
  "startingVirtualCapital",
  "assets",
  "decisionTimeframe",
  "maxOpenPositions",
  "maxPositionAllocation",
  "maxPositionNotionalUsd",
  "minCashReserve",
  "maxRiskPerTrade",
  "maxDailyDrawdown",
  "maxPortfolioDrawdown",
  "maxOrderFrequencyPerDay",
  "maxPermittedSlippageBps",
  "suspendedSymbols",
  "tradingFeeBps",
  "slippageBps",
  "cycleIntervalMinutes",
  "maxStaleMinutes",
  "minDecisionConfidence",
  "newsEnabled",
  "learningCalibration",
]);

interface RateBucket {
  count: number;
  resetAtMs: number;
}

class SlidingWindowRateLimiter {
  private readonly buckets = new Map<string, RateBucket>();

  allow(key: string, maxRequests: number, windowMs: number): { allowed: boolean; retryAfterSec: number } {
    const now = Date.now();
    const cur = this.buckets.get(key);
    if (!cur || cur.resetAtMs <= now) {
      if (this.buckets.size > 1000) {
        for (const [k, v] of this.buckets.entries()) {
          if (v.resetAtMs <= now) this.buckets.delete(k);
        }
      }
      this.buckets.set(key, { count: 1, resetAtMs: now + windowMs });
      return { allowed: true, retryAfterSec: 0 };
    }
    if (cur.count >= maxRequests) {
      return { allowed: false, retryAfterSec: Math.max(1, Math.ceil((cur.resetAtMs - now) / 1000)) };
    }
    cur.count += 1;
    return { allowed: true, retryAfterSec: 0 };
  }
}

function logAatEvent(level: "info" | "warn" | "error", event: string, meta: Record<string, unknown> = {}): void {
  const scrubbed: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(meta)) {
    const lk = k.toLowerCase();
    if (lk.includes("secret") || lk.includes("token") || lk.includes("password") || lk.includes("cookie") || lk.includes("auth")) {
      scrubbed[k] = "[REDACTED]";
    } else {
      scrubbed[k] = v;
    }
  }
  const line = JSON.stringify({ ts: new Date().toISOString(), component: "aat", level, event, ...scrubbed });
  if (level === "error") console.error(line);
  else if (level === "warn") console.warn(line);
  else console.log(line);
}

function verifySchedulerToken(req: Request): boolean {
  const expected = process.env.AAT_SCHEDULER_TOKEN?.trim() || "";
  if (expected.length < 16) return false;

  const authHeader = req.headers.authorization || "";
  const bearer = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
  const custom =
    typeof req.headers["x-aat-scheduler-token"] === "string"
      ? req.headers["x-aat-scheduler-token"].trim()
      : "";
  const provided = bearer || custom;
  if (!provided) return false;

  const a = Buffer.from(provided, "utf8");
  const b = Buffer.from(expected, "utf8");
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function getAuthenticatedAccountId(req: Request): string {
  const session = (req as Request & { authSession?: ServerSessionRecord }).authSession;
  if (!session?.user?.userId) {
    throw new AatUnavailableError(401, "AUTH_REQUIRED", "Authentication required.");
  }
  return session.user.userId;
}

function rejectCrossAccountSpoofing(req: Request, sessionAccountId: string): string | null {
  const body = (req.body && typeof req.body === "object" ? req.body : {}) as Record<string, unknown>;
  for (const field of ["accountId", "userId", "ownerId"]) {
    const queryVal = typeof req.query[field] === "string" ? req.query[field].trim() : "";
    const bodyVal = typeof body[field] === "string" ? body[field].trim() : "";
    if ((queryVal && queryVal !== sessionAccountId) || (bodyVal && bodyVal !== sessionAccountId)) {
      return `Cross-account parameter '${field}' is not permitted; account ownership is derived strictly from your authenticated session.`;
    }
  }
  return null;
}

function parsePagination(req: Request, defaultLimit: number, maxLimit: number): { limit: number; offset: number } | { error: string } {
  const rawLimit = req.query.limit !== undefined ? Number(req.query.limit) : defaultLimit;
  const rawOffset = req.query.offset !== undefined ? Number(req.query.offset) : 0;
  if (!Number.isFinite(rawLimit) || !Number.isInteger(rawLimit) || rawLimit < 1 || rawLimit > maxLimit) {
    return { error: `Invalid 'limit' query parameter (must be integer 1..${maxLimit}).` };
  }
  if (!Number.isFinite(rawOffset) || !Number.isInteger(rawOffset) || rawOffset < 0 || rawOffset > 10_000) {
    return { error: "Invalid 'offset' query parameter (must be integer 0..10000)." };
  }
  return { limit: rawLimit, offset: rawOffset };
}

function validateSettingsBody(body: unknown): { ok: true; value: Partial<AatConfig> } | { ok: false; error: string } {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { ok: false, error: "Settings payload must be a JSON object." };
  }
  const rec = body as Record<string, unknown>;

  for (const key of FORBIDDEN_LIVE_KEYS) {
    if (key in rec) {
      const val = rec[key];
      if (
        (key === "mode" && val !== "PAPER_TRADING") ||
        (key === "executionMode" && val !== "PAPER_SPOT_LONG_ONLY") ||
        (key !== "mode" && key !== "executionMode" && val !== false)
      ) {
        return {
          ok: false,
          error: `Safety violation: '${key}' is permanently locked to PAPER_SPOT_LONG_ONLY simulation mode.`,
        };
      }
    }
  }

  for (const key of Object.keys(rec)) {
    if (!ALLOWED_SETTINGS_KEYS.has(key) && !FORBIDDEN_LIVE_KEYS.includes(key as (typeof FORBIDDEN_LIVE_KEYS)[number])) {
      return { ok: false, error: `Unknown settings field '${key}'.` };
    }
  }

  if ("assets" in rec) {
    if (!Array.isArray(rec.assets) || rec.assets.length === 0 || rec.assets.length > 6) {
      return { ok: false, error: "'assets' must be a non-empty array of 1..6 supported spot symbols." };
    }
    for (const a of rec.assets) {
      if (typeof a !== "string" || !ALLOWED_SYMBOLS.has(a.toUpperCase())) {
        return { ok: false, error: `Unsupported symbol '${String(a)}' in assets.` };
      }
    }
  }

  if ("suspendedSymbols" in rec) {
    if (!Array.isArray(rec.suspendedSymbols)) {
      return { ok: false, error: "'suspendedSymbols' must be an array of symbol strings." };
    }
    for (const a of rec.suspendedSymbols) {
      if (typeof a !== "string" || !ALLOWED_SYMBOLS.has(a.toUpperCase())) {
        return { ok: false, error: `Unsupported symbol '${String(a)}' in suspendedSymbols.` };
      }
    }
  }

  if ("decisionTimeframe" in rec && (typeof rec.decisionTimeframe !== "string" || !ALLOWED_TIMEFRAMES.has(rec.decisionTimeframe))) {
    return { ok: false, error: "'decisionTimeframe' must be one of 15m, 1h, 4h, 1d." };
  }

  const numericBounds: Record<string, [number, number]> = {
    startingVirtualCapital: [500, 1_000_000],
    maxOpenPositions: [1, 5],
    maxPositionAllocation: [0.05, 0.25],
    maxPositionNotionalUsd: [100, 250_000],
    minCashReserve: [0.1, 0.6],
    maxRiskPerTrade: [0.001, 0.02],
    maxDailyDrawdown: [0.01, 0.1],
    maxPortfolioDrawdown: [0.05, 0.35],
    maxOrderFrequencyPerDay: [1, 100],
    maxPermittedSlippageBps: [2, 100],
    tradingFeeBps: [0, 50],
    slippageBps: [0, 50],
    cycleIntervalMinutes: [5, 120],
    maxStaleMinutes: [30, 1440],
    minDecisionConfidence: [0.35, 0.85],
  };

  for (const [k, [lo, hi]] of Object.entries(numericBounds)) {
    if (k in rec) {
      const n = rec[k];
      if (typeof n !== "number" || !Number.isFinite(n) || n < lo || n > hi) {
        return { ok: false, error: `'${k}' must be a finite number between ${lo} and ${hi}.` };
      }
    }
  }

  if ("newsEnabled" in rec && typeof rec.newsEnabled !== "boolean") {
    return { ok: false, error: "'newsEnabled' must be a boolean." };
  }

  if ("learningCalibration" in rec) {
    const rawCal = rec.learningCalibration;
    if (!rawCal || typeof rawCal !== "object" || Array.isArray(rawCal)) {
      return { ok: false, error: "'learningCalibration' must be a plain object." };
    }
    const cal = rawCal as Record<string, unknown>;
    const calNumericBounds: Record<string, [number, number]> = {
      psiPauseThreshold: [0.25, 5.0],
      psiResumeThreshold: [0.01, 5.0],
      psiRefWindowBars: [40, 400],
      psiCurWindowBars: [8, 120],
      psiBins: [4, 24],
      mlpChampionLr: [0.0001, 0.05],
      mlpChallengerLr: [0.0001, 0.05],
      mlpL2Reg: [0, 0.05],
      mlpMaxIterations: [1, 8],
      mlpBatchSize: [4, 64],
      sgdLr: [0.0005, 0.1],
      sgdL2Reg: [0, 0.05],
      banditAlpha: [0.02, 2.5],
      directionNeutralBand: [0.0002, 0.02],
      metaLabelAcceptThreshold: [0.2, 0.9],
      metaLabelMinNetEdgeBps: [-50, 100],
      metaLabelSoftPsiThreshold: [0.05, 3.0],
      metaLabelHardPsiThreshold: [0.05, 5.0],
      metaLabelMaxEceThreshold: [0.03, 0.5],
      croDriftVetoThreshold: [0.05, 5.0],
      criticDriftWarningThreshold: [0.05, 5.0],
      croMaxFomoAtr: [0.5, 10.0],
      croMaxCriticObjections: [1, 10],
      portfolioHeatLimitPct: [0.2, 10.0],
      buyScoreThreshold: [0.01, 0.95],
      sellScoreThreshold: [-0.95, -0.01],
      reduceScoreThreshold: [-0.95, 0.05],
      rewardCorrectDirBonus: [0.05, 2.0],
      rewardWrongDirPenalty: [-2.0, 0],
      rewardAbsErrorMultiplier: [0, 50],
      challengerPromotionMinResolved: [5, 200],
      challengerPromotionMinBrierGain: [0, 0.25],
      challengerPromotionMaxEce: [0.02, 0.5],
    };
    const allowedCalKeys = new Set([
      ...Object.keys(calNumericBounds),
      "learningControlMode",
      "manualLearningEnabled",
      "autoPauseOnDriftEnabled",
      "croDriftVetoEnabled",
      "ensembleWeightMode",
      "manualEnsembleWeights",
    ]);
    for (const ck of Object.keys(cal)) {
      if (!allowedCalKeys.has(ck)) {
        return { ok: false, error: `Unknown learningCalibration field '${ck}'.` };
      }
    }
    if (
      "learningControlMode" in cal &&
      cal.learningControlMode !== "AUTO_DEFAULT" &&
      cal.learningControlMode !== "AUTO_CALIBRATED" &&
      cal.learningControlMode !== "MANUAL"
    ) {
      return { ok: false, error: "'learningControlMode' must be AUTO_DEFAULT, AUTO_CALIBRATED, or MANUAL." };
    }
    if (
      "ensembleWeightMode" in cal &&
      cal.ensembleWeightMode !== "AUTO_ADAPTIVE" &&
      cal.ensembleWeightMode !== "MANUAL"
    ) {
      return { ok: false, error: "'ensembleWeightMode' must be AUTO_ADAPTIVE or MANUAL." };
    }
    for (const bk of ["manualLearningEnabled", "autoPauseOnDriftEnabled", "croDriftVetoEnabled"]) {
      if (bk in cal && typeof cal[bk] !== "boolean") {
        return { ok: false, error: `'learningCalibration.${bk}' must be a boolean.` };
      }
    }
    for (const [ck, [lo, hi]] of Object.entries(calNumericBounds)) {
      if (ck in cal) {
        const v = cal[ck];
        if (typeof v !== "number" || !Number.isFinite(v) || v < lo || v > hi) {
          return { ok: false, error: `'learningCalibration.${ck}' must be a finite number between ${lo} and ${hi}.` };
        }
      }
    }
    if ("manualEnsembleWeights" in cal) {
      const mw = cal.manualEnsembleWeights as Record<string, unknown> | null;
      if (!mw || typeof mw !== "object" || Array.isArray(mw)) {
        return { ok: false, error: "'manualEnsembleWeights' must be an object." };
      }
      const m = Number(mw.mlp);
      const s = Number(mw.sgd);
      const st = Number(mw.strategy);
      if (
        !Number.isFinite(m) || m < 0 || m > 1 ||
        !Number.isFinite(s) || s < 0 || s > 1 ||
        !Number.isFinite(st) || st < 0 || st > 1 ||
        m + s + st <= 0.01
      ) {
        return { ok: false, error: "'manualEnsembleWeights' must provide non-negative weights summing > 0." };
      }
    }
  }

  return { ok: true, value: rec as Partial<AatConfig> };
}

function handleAatError(res: Response, err: unknown, fallbackMessage: string): void {
  if (err instanceof AatUnavailableError) {
    res.status(err.statusCode).json({ ok: false, code: err.code, error: err.message });
    return;
  }
  const msg = err instanceof Error ? err.message : fallbackMessage;
  logAatEvent("error", "aat_route_error", { error: msg });
  res.status(500).json({ ok: false, error: msg });
}

export function registerAatRoutes(
  app: Express,
  authGate: AuthMiddlewareBundle,
  sharedStore: MlPersistenceAdapter
): AatService {
  const store = new AatStore(sharedStore);
  const service = new AatService(store);
  service.startBackgroundSchedulerLoop();
  const limiter = new SlidingWindowRateLimiter();

  const checkRateLimit = (req: Request, res: Response, scope: string, maxReq: number, windowMs: number): boolean => {
    const session = (req as Request & { authSession?: ServerSessionRecord }).authSession;
    const key = `${scope}:${session?.user?.userId || req.ip || "anon"}`;
    const check = limiter.allow(key, maxReq, windowMs);
    if (!check.allowed) {
      res.setHeader("Retry-After", String(check.retryAfterSec));
      res.status(429).json({
        ok: false,
        code: "RATE_LIMITED",
        retryAfterSec: check.retryAfterSec,
        error: `Too many requests. Retry in ${check.retryAfterSec}s.`,
      });
      return false;
    }
    return true;
  };

  const resolveAccountOrReject = (req: Request, res: Response): string | null => {
    try {
      const accountId = getAuthenticatedAccountId(req);
      const spoofErr = rejectCrossAccountSpoofing(req, accountId);
      if (spoofErr) {
        res.status(403).json({ ok: false, code: "FORBIDDEN_ACCOUNT_SCOPE", error: spoofErr });
        return null;
      }
      return accountId;
    } catch (err) {
      handleAatError(res, err, "Authentication required.");
      return null;
    }
  };

  // Pure liveness probe (zero DB/hydration/trading side effects — use for Render healthCheckPath)
  app.get("/api/v1/health/live", (_req: Request, res: Response) => {
    res.json(service.getLivenessSummary());
  });

  // Readiness probe (checks storage durability without triggering trades)
  app.get("/api/v1/health/ready", async (_req: Request, res: Response) => {
    try {
      const summary = await service.getReadinessSummary();
      res.status(summary.ready ? 200 : 503).json(summary);
    } catch {
      res.status(503).json({ ok: false, ready: false, service: "autonomous-ai-trader", error: "Service unavailable" });
    }
  });

  // Backwards-compatible public minimal health endpoint (read-only, zero trading side effects)
  app.get("/api/v1/health", async (_req: Request, res: Response) => {
    try {
      const summary = await service.getHealthSummary();
      res.status(summary.ready ? 200 : 503).json(summary);
    } catch {
      res.status(503).json({ ok: false, service: "autonomous-ai-trader", error: "Service unavailable" });
    }
  });

  app.get("/api/v1/agent/status", authGate.requireFullAuth, async (req: Request, res: Response) => {
    const accountId = resolveAccountOrReject(req, res);
    if (!accountId) return;
    try {
      res.json({ ok: true, status: await service.getStatusPayload(accountId) });
    } catch (err) {
      handleAatError(res, err, "Failed to load AAT status.");
    }
  });

  app.post("/api/v1/agent/start", authGate.requireCsrfOrigin, authGate.requireFullAuth, async (req: Request, res: Response) => {
    const accountId = resolveAccountOrReject(req, res);
    if (!accountId || !checkRateLimit(req, res, "aat-control", 20, 60_000)) return;
    try {
      res.json({ ok: true, status: await service.start(accountId) });
    } catch (err) {
      handleAatError(res, err, "Failed to start AAT.");
    }
  });

  app.post("/api/v1/agent/pause", authGate.requireCsrfOrigin, authGate.requireFullAuth, async (req: Request, res: Response) => {
    const accountId = resolveAccountOrReject(req, res);
    if (!accountId || !checkRateLimit(req, res, "aat-control", 20, 60_000)) return;
    try {
      res.json({ ok: true, status: await service.pause(accountId) });
    } catch (err) {
      handleAatError(res, err, "Failed to pause AAT.");
    }
  });

  app.post("/api/v1/agent/reset-drift", authGate.requireCsrfOrigin, authGate.requireFullAuth, async (req: Request, res: Response) => {
    const accountId = resolveAccountOrReject(req, res);
    if (!accountId || !checkRateLimit(req, res, "aat-control", 20, 60_000)) return;
    try {
      res.json({ ok: true, status: await service.resetDriftBaseline(accountId) });
    } catch (err) {
      handleAatError(res, err, "Failed to reset drift baseline.");
    }
  });

  app.post("/api/v1/agent/resume", authGate.requireCsrfOrigin, authGate.requireFullAuth, async (req: Request, res: Response) => {
    const accountId = resolveAccountOrReject(req, res);
    if (!accountId || !checkRateLimit(req, res, "aat-control", 20, 60_000)) return;
    try {
      res.json({ ok: true, status: await service.start(accountId) });
    } catch (err) {
      handleAatError(res, err, "Failed to resume AAT.");
    }
  });

  app.post("/api/v1/agent/kill-switch", authGate.requireCsrfOrigin, authGate.requireFullAuth, async (req: Request, res: Response) => {
    const accountId = resolveAccountOrReject(req, res);
    if (!accountId || !checkRateLimit(req, res, "aat-control", 20, 60_000)) return;
    const rawAction = req.body?.action;
    if (rawAction !== undefined && rawAction !== "ENGAGE" && rawAction !== "CLEAR") {
      res.status(400).json({ ok: false, error: "Invalid 'action' (must be 'ENGAGE' or 'CLEAR')." });
      return;
    }
    const action = rawAction === "CLEAR" ? "CLEAR" : "ENGAGE";
    const reason = typeof req.body?.reason === "string" ? req.body.reason.slice(0, 200) : undefined;
    try {
      res.json(await service.triggerKillSwitch(accountId, action, reason));
    } catch (err) {
      handleAatError(res, err, "Kill switch update failed.");
    }
  });

  app.post("/api/v1/agent/suspend-symbol", authGate.requireCsrfOrigin, authGate.requireFullAuth, async (req: Request, res: Response) => {
    const accountId = resolveAccountOrReject(req, res);
    if (!accountId || !checkRateLimit(req, res, "aat-control", 20, 60_000)) return;
    const symbol = typeof req.body?.symbol === "string" ? req.body.symbol.toUpperCase().trim() : "";
    const suspended = req.body?.suspended;
    if (!ALLOWED_SYMBOLS.has(symbol) || typeof suspended !== "boolean") {
      res.status(400).json({ ok: false, error: "Expected valid supported 'symbol' and boolean 'suspended'." });
      return;
    }
    try {
      res.json(await service.suspendSymbol(accountId, symbol, suspended));
    } catch (err) {
      handleAatError(res, err, "Failed to update symbol suspension.");
    }
  });

  app.get("/api/v1/portfolio", authGate.requireFullAuth, async (req: Request, res: Response) => {
    const accountId = resolveAccountOrReject(req, res);
    if (!accountId) return;
    try {
      res.json({ ok: true, ...(await service.getPortfolio(accountId)) });
    } catch (err) {
      handleAatError(res, err, "Failed to load portfolio.");
    }
  });

  app.get("/api/v1/trades", authGate.requireFullAuth, async (req: Request, res: Response) => {
    const accountId = resolveAccountOrReject(req, res);
    if (!accountId) return;
    const page = parsePagination(req, 50, 200);
    if ("error" in page) {
      res.status(400).json({ ok: false, error: page.error });
      return;
    }
    try {
      res.json({ ok: true, ...(await service.getTrades(accountId, page.limit, page.offset)) });
    } catch (err) {
      handleAatError(res, err, "Failed to load trades.");
    }
  });

  app.get("/api/v1/predictions", authGate.requireFullAuth, async (req: Request, res: Response) => {
    const accountId = resolveAccountOrReject(req, res);
    if (!accountId) return;
    const page = parsePagination(req, 60, 200);
    if ("error" in page) {
      res.status(400).json({ ok: false, error: page.error });
      return;
    }
    try {
      res.json({ ok: true, ...(await service.getPredictions(accountId, page.limit, page.offset)) });
    } catch (err) {
      handleAatError(res, err, "Failed to load predictions.");
    }
  });

  app.get("/api/v1/learning", authGate.requireFullAuth, async (req: Request, res: Response) => {
    const accountId = resolveAccountOrReject(req, res);
    if (!accountId) return;
    try {
      res.json({ ok: true, ...(await service.getLearning(accountId)) });
    } catch (err) {
      handleAatError(res, err, "Failed to load learning metrics.");
    }
  });

  app.get("/api/v1/models", authGate.requireFullAuth, async (req: Request, res: Response) => {
    const accountId = resolveAccountOrReject(req, res);
    if (!accountId) return;
    try {
      res.json({ ok: true, ...(await service.getModels(accountId)) });
    } catch (err) {
      handleAatError(res, err, "Failed to load models.");
    }
  });

  app.post("/api/v1/models/rollback", authGate.requireCsrfOrigin, authGate.requireFullAuth, async (req: Request, res: Response) => {
    const accountId = resolveAccountOrReject(req, res);
    if (!accountId || !checkRateLimit(req, res, "aat-control", 10, 60_000)) return;
    try {
      res.json(await service.rollbackChampion(accountId));
    } catch (err) {
      handleAatError(res, err, "Rollback failed.");
    }
  });

  app.post("/api/v1/models/promote", authGate.requireCsrfOrigin, authGate.requireFullAuth, async (req: Request, res: Response) => {
    const accountId = resolveAccountOrReject(req, res);
    if (!accountId || !checkRateLimit(req, res, "aat-control", 10, 60_000)) return;
    const forceManual = req.body?.forceManual === undefined ? true : Boolean(req.body.forceManual);
    try {
      res.json(await service.promoteChallenger(accountId, { forceManual }));
    } catch (err) {
      handleAatError(res, err, "Challenger promotion failed.");
    }
  });

  app.get("/api/v1/strategies", authGate.requireFullAuth, async (req: Request, res: Response) => {
    const accountId = resolveAccountOrReject(req, res);
    if (!accountId) return;
    try {
      res.json({ ok: true, ...(await service.getStrategies(accountId)) });
    } catch (err) {
      handleAatError(res, err, "Failed to load strategies.");
    }
  });

  app.get("/api/v1/reports", authGate.requireFullAuth, async (req: Request, res: Response) => {
    const accountId = resolveAccountOrReject(req, res);
    if (!accountId) return;
    try {
      res.json({ ok: true, ...(await service.getReports(accountId)) });
    } catch (err) {
      handleAatError(res, err, "Failed to load reports.");
    }
  });

  app.post("/api/v1/reports/generate", authGate.requireCsrfOrigin, authGate.requireFullAuth, async (req: Request, res: Response) => {
    const accountId = resolveAccountOrReject(req, res);
    if (!accountId || !checkRateLimit(req, res, "aat-control", 12, 60_000)) return;
    const p = req.body?.period;
    if (p !== undefined && p !== "DAILY" && p !== "WEEKLY" && p !== "MATURITY") {
      res.status(400).json({ ok: false, error: "Invalid 'period' (must be DAILY, WEEKLY, or MATURITY)." });
      return;
    }
    const period = p === "WEEKLY" || p === "MATURITY" ? p : "DAILY";
    try {
      const report = await service.generateReport(accountId, period);
      res.json({ ok: true, report });
    } catch (err) {
      handleAatError(res, err, "Failed to generate report.");
    }
  });

  app.get("/api/v1/notifications", authGate.requireFullAuth, async (req: Request, res: Response) => {
    const accountId = resolveAccountOrReject(req, res);
    if (!accountId) return;
    try {
      res.json({ ok: true, ...(await service.getNotifications(accountId)) });
    } catch (err) {
      handleAatError(res, err, "Failed to load notifications.");
    }
  });

  app.get("/api/v1/market", authGate.requireFullAuth, async (req: Request, res: Response) => {
    const accountId = resolveAccountOrReject(req, res);
    if (!accountId) return;
    try {
      res.json({ ok: true, ...(await service.getMarkets(accountId)) });
    } catch (err) {
      handleAatError(res, err, "Failed to load market status.");
    }
  });

  app.post("/api/v1/settings", authGate.requireCsrfOrigin, authGate.requireFullAuth, async (req: Request, res: Response) => {
    const accountId = resolveAccountOrReject(req, res);
    if (!accountId || !checkRateLimit(req, res, "aat-control", 20, 60_000)) return;
    const validated = validateSettingsBody(req.body);
    if (!validated.ok) {
      res.status(400).json({ ok: false, error: validated.error });
      return;
    }
    try {
      res.json({ ok: true, status: await service.updateSettings(accountId, validated.value) });
    } catch (err) {
      handleAatError(res, err, "Invalid settings payload.");
    }
  });

  // AAT v2.0 Institutional Quantitative Trading Desk Endpoints
  app.get("/api/v1/desk", authGate.requireFullAuth, async (req: Request, res: Response) => {
    const accountId = resolveAccountOrReject(req, res);
    if (!accountId) return;
    try {
      res.json({ ok: true, ...(await service.getDesk(accountId)) });
    } catch (err) {
      handleAatError(res, err, "Failed to load desk state.");
    }
  });

  app.get("/api/v1/desk/risk", authGate.requireFullAuth, async (req: Request, res: Response) => {
    const accountId = resolveAccountOrReject(req, res);
    if (!accountId) return;
    try {
      res.json({ ok: true, ...(await service.getDeskRisk(accountId)) });
    } catch (err) {
      handleAatError(res, err, "Failed to load desk risk.");
    }
  });

  app.get("/api/v1/desk/journal", authGate.requireFullAuth, async (req: Request, res: Response) => {
    const accountId = resolveAccountOrReject(req, res);
    if (!accountId) return;
    const page = parsePagination(req, 60, 140);
    if ("error" in page) {
      res.status(400).json({ ok: false, error: page.error });
      return;
    }
    try {
      res.json({ ok: true, ...(await service.getDeskJournal(accountId, page.limit, page.offset)) });
    } catch (err) {
      handleAatError(res, err, "Failed to load trade journal.");
    }
  });

  app.get("/api/v1/desk/execution", authGate.requireFullAuth, async (req: Request, res: Response) => {
    const accountId = resolveAccountOrReject(req, res);
    if (!accountId) return;
    try {
      res.json({ ok: true, ...(await service.getDeskExecution(accountId)) });
    } catch (err) {
      handleAatError(res, err, "Failed to load execution analytics.");
    }
  });

  app.post("/api/v1/desk/validate", authGate.requireCsrfOrigin, authGate.requireFullAuth, async (req: Request, res: Response) => {
    const accountId = resolveAccountOrReject(req, res);
    if (!accountId || !checkRateLimit(req, res, "aat-validate", 8, 60_000)) return;
    try {
      res.json({ ok: true, ...(await service.runDeskValidation(accountId)) });
    } catch (err) {
      handleAatError(res, err, "Validation lab run failed.");
    }
  });

  // Admin-only Global Kill Switch & Non-Destructive Legacy Migration
  app.post("/api/v1/admin/global-kill-switch", authGate.requireCsrfOrigin, authGate.requireAdmin, async (req: Request, res: Response) => {
    if (!checkRateLimit(req, res, "aat-admin", 15, 60_000)) return;
    const engaged = req.body?.engaged;
    if (typeof engaged !== "boolean") {
      res.status(400).json({ ok: false, error: "Expected boolean 'engaged'." });
      return;
    }
    const reason = typeof req.body?.reason === "string" ? req.body.reason.slice(0, 200) : undefined;
    const result = service.setGlobalKillSwitch(engaged, reason);
    logAatEvent("warn", "global_kill_switch_updated", { engaged });
    res.json(result);
  });

  app.post("/api/v1/admin/migrate-legacy", authGate.requireCsrfOrigin, authGate.requireAdmin, async (req: Request, res: Response) => {
    if (!checkRateLimit(req, res, "aat-admin", 5, 60_000)) return;
    const session = (req as Request & { authSession?: ServerSessionRecord }).authSession!;
    const targetAccountId =
      typeof req.body?.targetAccountId === "string" && req.body.targetAccountId.trim().length > 0
        ? req.body.targetAccountId.trim().slice(0, 128)
        : session.user.userId;
    try {
      const result = await service.migrateLegacyGlobalAccount(targetAccountId);
      res.json({ ok: result.migrated, ...result });
    } catch (err) {
      handleAatError(res, err, "Legacy migration failed.");
    }
  });

  // Protected scheduled / manual autonomous cycle endpoint
  app.post("/api/v1/jobs/run-cycle", async (req: Request, res: Response) => {
    const isScheduler = verifySchedulerToken(req);

    if (isScheduler) {
      if (!checkRateLimit(req, res, "aat-scheduler", 20, 60_000)) return;
      const idemKey =
        typeof req.headers["x-idempotency-key"] === "string"
          ? req.headers["x-idempotency-key"].trim().slice(0, 100)
          : typeof req.body?.idempotencyKey === "string"
            ? req.body.idempotencyKey.trim().slice(0, 100)
            : undefined;
      try {
        const result = await service.runScheduledCyclesForConfiguredAccounts({ idempotencyKey: idemKey });
        logAatEvent("info", "scheduler_cycle_complete", {
          ok: result.ok,
          accountsProcessed: result.accountsProcessed,
        });
        res.status(result.ok ? 200 : 500).json(result);
      } catch (err) {
        handleAatError(res, err, "Scheduled cycle execution failed.");
      }
      return;
    }

    // If caller sent an invalid Authorization / X-AAT-Scheduler-Token header, fail cleanly with 401
    if (req.headers.authorization || req.headers["x-aat-scheduler-token"]) {
      res.status(401).json({ ok: false, code: "INVALID_SCHEDULER_TOKEN", error: "Invalid scheduler token." });
      return;
    }

    // Otherwise fall through to CSRF + full authenticated user session for manual cycle
    authGate.requireCsrfOrigin(req, res, () => {
      authGate.requireFullAuth(req, res, () => {
        void (async () => {
          const accountId = resolveAccountOrReject(req, res);
          if (!accountId || !checkRateLimit(req, res, "aat-manual-cycle", 6, 60_000)) return;
          const idemKey =
            typeof req.headers["x-idempotency-key"] === "string"
              ? req.headers["x-idempotency-key"].trim().slice(0, 100)
              : typeof req.body?.idempotencyKey === "string"
                ? req.body.idempotencyKey.trim().slice(0, 100)
                : undefined;
          try {
            const result = await service.runAutonomousCycle(accountId, {
              trigger: "MANUAL",
              idempotencyKey: idemKey,
              bootstrapIfCold: true,
            });
            if (result.busy) {
              res.status(409).json({ ok: false, error: "An AAT cycle is already running.", status: result.status });
              return;
            }
            res.json(result);
          } catch (err) {
            handleAatError(res, err, "Cycle execution failed.");
          }
        })();
      });
    });
  });

  return service;
}
