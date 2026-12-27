/**
 * Autonomous Real-Market Multi-Generation Deep RL Trading Arena Engine.
 *
 * Strictly Real Market Data:
 * - Zero synthetic candles: every fill, stop-loss, trailing stop, liquidation, and reward
 *   is computed on real market OHLCV bars from Binance/Bybit/Yahoo feeds.
 * - Realistic execution: Long & Short, controlled leverage (1x-5x), taker fees, slippage,
 *   maintenance margin liquidation, Breakeven + ATR trailing, 50% partial take-profit.
 * - Human-like Survival Psychology: shaped Sortino-aligned reward, loss aversion,
 *   drawdown velocity penalty, ruin penalty (-10.0), automatic circuit breakers.
 * - Multi-Generation Evolutionary Competition (4 agents with distinct genomes):
 *   Champion protection, bankruptcy elimination, crossover + Gaussian mutation spawning,
 *   and shared Prioritized Experience Replay (PER) buffer for collective learning.
 */

import {
  ARENA_ACTION_NAMES,
  ARENA_NUM_ACTIONS,
  ARENA_SCHEMA_VERSION,
  ArenaNeuralBrain,
  BRAIN_LAYOUT,
  PrioritizedReplayBuffer,
  type ArenaActionIndex,
  type ArenaActionName,
  type CompactPerTransition,
  type PerTransition,
} from "./arenaNeuralNet";
import { AutonomousTraderEngine } from "../aat/engine";
import {
  buildArenaSequenceTensor,
  classifyMarketSession,
  prepareRealMarketSeries,
  type AccountPsychologyContext,
  type PreparedMarketSeries,
} from "./arenaFeatureEncoder";
import {
  ARENA_PROFILES,
  DEFAULT_ARENA_ALERT_CONFIG,
  DEFAULT_ARENA_CONFIG,
  type ArenaAgentState,
  type ArenaAlertConfig,
  type ArenaAlertEvent,
  type ArenaConfig,
  type ArenaCorrelationGroup,
  type ArenaEquityPoint,
  type ArenaGenerationRecord,
  type ArenaGenome,
  type ArenaLossPoint,
  type ArenaMarketSnapshot,
  type ArenaMicroContext,
  type ArenaPerfBucket,
  type ArenaPosition,
  type ArenaProfileId,
  type ArenaProfileSummary,
  type ArenaSerializedWeightsDoc,
  type ArenaSessionName,
  type ArenaSkippedMarketInfo,
  type ArenaStatePayload,
  type ArenaTradeSide,
  type ArenaTradeStatus,
} from "./arenaTypes";
import { evaluatePureFvgStrategy } from "./fvgBotStrategy";
import { DEFAULT_MIRZA_BOT_CONFIG, scanMirzaOrderBlocks } from "./mirzaBotStrategy";
import {
  MAX_MISTAKE_MEMORY_ENTRIES,
  evaluateApexFearlessStrategy,
  recordMistakeMemoryOutcome,
} from "./apexFearlessStrategy";
import type { MarketRegime, OhlcBar, Timeframe } from "./types";

export const AAT_ARENA_AGENT_ID = "agent_aat_calibrated";
export const FVG_ARENA_AGENT_ID = "agent_fvg_only";
export const MIRZA_ARENA_AGENT_ID = "agent_mirza_ob";
export const APEX_FEARLESS_AGENT_ID = "agent_apex_fearless";

function isRuleBasedArenaAgent(agentId: string): boolean {
  return agentId === AAT_ARENA_AGENT_ID || agentId === FVG_ARENA_AGENT_ID || agentId === MIRZA_ARENA_AGENT_ID;
}

function timeframeToSeconds(tf: Timeframe): number {
  if (tf === "5m") return 300;
  if (tf === "15m") return 900;
  if (tf === "4h") return 14400;
  if (tf === "1d") return 86400;
  return 3600;
}

export type ArenaAatEvaluator = (params: {
  symbol: string;
  bars: OhlcBar[];
  spreadBps?: number;
  equityUsd: number;
  hasOpenPosition: boolean;
  openUnrealizedPct?: number;
  nowMs?: number;
}) => {
  proposedAction: "BUY" | "SELL" | "HOLD" | "REDUCE_POSITION" | "NO_TRADE";
  finalAction: "BUY" | "SELL" | "HOLD" | "REDUCE_POSITION" | "NO_TRADE";
  confidence: number;
  ensembleScore: number;
  expectedReturnFrac: number;
  metaLabelProbPct: number;
  driftPsi: number;
  croVetoed: boolean;
  croVetoReason: string | null;
  selectedStrategyId: string;
  suggestedStopPct: number;
  suggestedTakeProfitPct: number;
  learningControlMode: string;
  reason: string;
};

const MAX_EQUITY_POINTS = 120;
const MAX_CLOSED_TRADES = 140;
const MAX_LOSS_HISTORY = 80;
const MAX_GEN_HISTORY = 32;
const MAX_RECENT_EVENTS = 40;
const MAINTENANCE_MARGIN_RATE = 0.005; // 0.5% realistic perp maintenance margin
const DEFAULT_CRYPTO_FUNDING_8H_PCT = 0.01; // 1 bp / 8h fallback if fapi unreachable
const DEFAULT_FX_SWAP_DAILY_BPS = 1.2; // ~4.3% annualized conservative leveraged financing
const DEFAULT_GOLD_SWAP_DAILY_BPS = 1.5; // ~5.5% annualized gold financing/storage swap

export const DEFAULT_ARENA_GENOMES: ArenaGenome[] = [
  {
    id: "agent_sniper",
    name: "Adaptive Sniper",
    nameFa: "تک‌تیرانداز تطبیقی",
    styleTag: "SNIPER",
    riskMultiplier: 1.0,
    leverageCapRatio: 0.9,
    ruinVetoThreshold: 0.58,
    entropyCoef: 0.015,
    lossAversion: 1.75,
    minActionConfidence: 0.28,
    mutationRate: 0.08,
    mutationStd: 0.05,
  },
  {
    id: "agent_trend",
    name: "Trend Rider",
    nameFa: "موج‌سوار روند",
    styleTag: "TREND",
    riskMultiplier: 1.18,
    leverageCapRatio: 1.0,
    ruinVetoThreshold: 0.66,
    entropyCoef: 0.022,
    lossAversion: 1.55,
    minActionConfidence: 0.24,
    mutationRate: 0.12,
    mutationStd: 0.07,
  },
  {
    id: "agent_meanrev",
    name: "Mean Reversion",
    nameFa: "بازگشت به تعادل",
    styleTag: "MEAN_REV",
    riskMultiplier: 0.9,
    leverageCapRatio: 0.78,
    ruinVetoThreshold: 0.54,
    entropyCoef: 0.028,
    lossAversion: 1.9,
    minActionConfidence: 0.26,
    mutationRate: 0.14,
    mutationStd: 0.08,
  },
  {
    id: "agent_guardian",
    name: "Capital Guardian",
    nameFa: "نگهبان سرمایه",
    styleTag: "GUARDIAN",
    riskMultiplier: 0.68,
    leverageCapRatio: 0.55,
    ruinVetoThreshold: 0.44,
    entropyCoef: 0.012,
    lossAversion: 2.35,
    minActionConfidence: 0.34,
    mutationRate: 0.06,
    mutationStd: 0.035,
  },
  {
    id: AAT_ARENA_AGENT_ID,
    name: "Calibrated AAT System",
    nameFa: "سیستم کالیبره‌شده ربات",
    styleTag: "AAT_SYSTEM",
    riskMultiplier: 0.85,
    leverageCapRatio: 0.0,
    ruinVetoThreshold: 0.45,
    entropyCoef: 0,
    lossAversion: 2.0,
    minActionConfidence: 0.52,
    mutationRate: 0,
    mutationStd: 0,
  },
  {
    id: FVG_ARENA_AGENT_ID,
    name: "FVG Pure Sniper",
    nameFa: "ربات اختصاصی FVG",
    styleTag: "FVG_ONLY",
    riskMultiplier: 1.0,
    leverageCapRatio: 0.67,
    ruinVetoThreshold: 0.5,
    entropyCoef: 0,
    lossAversion: 1.8,
    minActionConfidence: 0.55,
    mutationRate: 0,
    mutationStd: 0,
  },
  {
    id: MIRZA_ARENA_AGENT_ID,
    name: "Mirza OB Sniper",
    nameFa: "ربات میرزا (Order Block)",
    styleTag: "MIRZA_OB",
    riskMultiplier: 1.0,
    leverageCapRatio: 0.67,
    ruinVetoThreshold: 0.5,
    entropyCoef: 0,
    lossAversion: 1.8,
    minActionConfidence: 0.55,
    mutationRate: 0,
    mutationStd: 0,
  },
  {
    id: APEX_FEARLESS_AGENT_ID,
    name: "Apex Fearless Alpha",
    nameFa: "آلفای بی‌باک (FVG+OB+AI)",
    styleTag: "APEX_FEARLESS",
    riskMultiplier: 1.65,
    leverageCapRatio: 1.0,
    ruinVetoThreshold: 0.85,
    entropyCoef: 0.02,
    lossAversion: 2.25,
    minActionConfidence: 0.22,
    mutationRate: 0,
    mutationStd: 0,
  },
];

const ALL_SESSIONS: ArenaSessionName[] = ["ASIA", "LONDON", "NEW_YORK", "OVERLAP", "WEEKEND_CRYPTO"];
const ALL_REGIMES: MarketRegime[] = [
  "TRENDING_BULL",
  "TRENDING_BEAR",
  "RANGING",
  "SQUEEZE",
  "HIGH_VOL_SHOCK",
];

function clamp(v: number, min: number, max: number): number {
  if (!Number.isFinite(v)) return min;
  return v < min ? min : v > max ? max : v;
}

function round2(v: number): number {
  return Math.round((Number.isFinite(v) ? v : 0) * 100) / 100;
}

function roundPrice(v: number): number {
  if (!Number.isFinite(v)) return 0;
  if (v >= 1000) return Math.round(v * 100) / 100;
  if (v >= 10) return Math.round(v * 1000) / 1000;
  return Math.round(v * 100000) / 100000;
}

function createEmptySessionStats(): Record<ArenaSessionName, ArenaPerfBucket> {
  const out = {} as Record<ArenaSessionName, ArenaPerfBucket>;
  for (const s of ALL_SESSIONS) out[s] = { trades: 0, wins: 0, netPnlUsd: 0, netR: 0 };
  return out;
}

function createEmptyRegimeStats(): Record<MarketRegime, ArenaPerfBucket> {
  const out = {} as Record<MarketRegime, ArenaPerfBucket>;
  for (const r of ALL_REGIMES) out[r] = { trades: 0, wins: 0, netPnlUsd: 0, netR: 0 };
  return out;
}

export function classifyCorrelationGroup(symbol: string): ArenaCorrelationGroup {
  const s = symbol.toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (s === "XAUUSD" || s === "GOLD" || s === "PAXGUSDT" || s === "XAUTUSDT" || s === "XAGUSD") {
    return "GOLD_SAFE_HAVEN";
  }
  if (/^(EUR|GBP|AUD|NZD|USD)(USD|JPY|CHF|CAD)$/.test(s) && !s.endsWith("USDT")) {
    return "USD_FX";
  }
  if (s.endsWith("USDT") || s.endsWith("USD")) {
    return "CRYPTO_BETA";
  }
  return "OTHER";
}

/**
 * Returns +1 / -1 representing effective directional risk factor exposure within a group.
 * Example: LONG EURUSD (short USD) matches SHORT USDJPY (short USD).
 */
export function effectiveExposureSign(symbol: string, side: ArenaTradeSide): 1 | -1 {
  const s = symbol.toUpperCase();
  const baseSign: 1 | -1 = side === "LONG" ? 1 : -1;
  if (s.startsWith("USD") && classifyCorrelationGroup(s) === "USD_FX") {
    return baseSign === 1 ? -1 : 1;
  }
  return baseSign;
}

/** Rolling Pearson return correlation over overlapping real close bars (0 if insufficient overlap). */
export function computeRollingPearsonCorr(barsA: OhlcBar[], barsB: OhlcBar[], window = 30): number {
  if (barsA.length < 12 || barsB.length < 12) return 0;
  const mapB = new Map<number, number>();
  for (let i = Math.max(0, barsB.length - window - 10); i < barsB.length; i++) {
    mapB.set(barsB[i].time, barsB[i].close);
  }
  const pairs: Array<[number, number]> = [];
  for (let i = Math.max(1, barsA.length - window - 10); i < barsA.length; i++) {
    const tCurr = barsA[i].time;
    const tPrev = barsA[i - 1].time;
    const cB = mapB.get(tCurr);
    const pB = mapB.get(tPrev);
    const cA = barsA[i].close;
    const pA = barsA[i - 1].close;
    if (cB && pB && pA > 0 && pB > 0) {
      pairs.push([(cA - pA) / pA, (cB - pB) / pB]);
    }
  }
  const slice = pairs.slice(-window);
  if (slice.length < 8) return 0;
  let sumX = 0;
  let sumY = 0;
  for (const [x, y] of slice) {
    sumX += x;
    sumY += y;
  }
  const meanX = sumX / slice.length;
  const meanY = sumY / slice.length;
  let cov = 0;
  let varX = 0;
  let varY = 0;
  for (const [x, y] of slice) {
    const dx = x - meanX;
    const dy = y - meanY;
    cov += dx * dy;
    varX += dx * dx;
    varY += dy * dy;
  }
  const denom = Math.sqrt(varX * varY);
  if (denom < 1e-10) return 0;
  return Math.round(clamp(cov / denom, -1, 1) * 100) / 100;
}

/**
 * Computes realistic carry fee accrued between `lastChargedMs` and `nowMs`.
 * Positive return = fee PAID by position; Negative return = funding REBATE received.
 * - Crypto perp proxies (`*USDT` excluding Gold): every 8h UTC boundary (00:00, 08:00, 16:00).
 * - FX & Gold: every 22:00 UTC weekday rollover (Wed = 3x triple swap; skips Sat/Sun).
 */
export function computePositionCarryDeltaUsd(params: {
  symbol: string;
  executionSymbol: string;
  side: ArenaTradeSide;
  notionalUsd: number;
  lastChargedMs: number;
  nowMs: number;
  fundingRate8hPct?: number | null;
}): { deltaFeeUsd: number; periods: number; nextChargedMs: number } {
  const { symbol, executionSymbol, side, notionalUsd, lastChargedMs, nowMs, fundingRate8hPct } = params;
  if (!Number.isFinite(notionalUsd) || notionalUsd <= 0 || nowMs <= lastChargedMs) {
    return { deltaFeeUsd: 0, periods: 0, nextChargedMs: lastChargedMs };
  }

  const group = classifyCorrelationGroup(symbol);
  const isCryptoPerp = executionSymbol.endsWith("USDT") && group !== "GOLD_SAFE_HAVEN";

  if (isCryptoPerp) {
    const stepMs = 8 * 3600_000;
    const firstBucket = Math.floor(lastChargedMs / stepMs);
    const currBucket = Math.floor(nowMs / stepMs);
    const periods = Math.min(24, Math.max(0, currBucket - firstBucket));
    if (periods === 0) return { deltaFeeUsd: 0, periods: 0, nextChargedMs: lastChargedMs };
    const ratePct =
      typeof fundingRate8hPct === "number" && Number.isFinite(fundingRate8hPct)
        ? clamp(fundingRate8hPct, -0.35, 0.35)
        : DEFAULT_CRYPTO_FUNDING_8H_PCT;
    const rateFrac = ratePct / 100;
    // Long pays positive funding; Short receives positive funding
    const sign = side === "LONG" ? 1 : -1;
    const deltaFeeUsd = round2(notionalUsd * rateFrac * sign * periods);
    return { deltaFeeUsd, periods, nextChargedMs: currBucket * stepMs };
  }

  // FX / Gold overnight rollover at 22:00 UTC (triple swap on Wednesday rollover)
  const rolloverOffsetMs = 22 * 3600_000;
  const dayMs = 24 * 3600_000;
  const startDay = Math.floor((lastChargedMs - rolloverOffsetMs) / dayMs);
  const endDay = Math.floor((nowMs - rolloverOffsetMs) / dayMs);
  const rawDays = Math.min(14, Math.max(0, endDay - startDay));
  if (rawDays === 0) return { deltaFeeUsd: 0, periods: 0, nextChargedMs: lastChargedMs };

  let swapMultiplier = 0;
  for (let d = startDay + 1; d <= endDay; d++) {
    const ts = d * dayMs + rolloverOffsetMs;
    const utcDay = new Date(ts).getUTCDay(); // 0=Sun..6=Sat
    if (utcDay === 0 || utcDay === 6) continue;
    swapMultiplier += utcDay === 3 ? 3 : 1;
  }
  if (swapMultiplier === 0) {
    return { deltaFeeUsd: 0, periods: 0, nextChargedMs: endDay * dayMs + rolloverOffsetMs };
  }
  const dailyBps = group === "GOLD_SAFE_HAVEN" ? DEFAULT_GOLD_SWAP_DAILY_BPS : DEFAULT_FX_SWAP_DAILY_BPS;
  const deltaFeeUsd = round2(notionalUsd * (dailyBps / 10_000) * swapMultiplier);
  return {
    deltaFeeUsd,
    periods: swapMultiplier,
    nextChargedMs: endDay * dayMs + rolloverOffsetMs,
  };
}

function createFreshAgentState(genome: ArenaGenome, capitalUsd: number, generation: number, isChampion: boolean): ArenaAgentState {
  return {
    id: genome.id,
    generation,
    isChampion,
    status: "ACTIVE",
    genome: { ...genome },
    cashUsd: round2(capitalUsd),
    equityUsd: round2(capitalUsd),
    peakEquityUsd: round2(capitalUsd),
    marginUsedUsd: 0,
    realizedPnlUsd: 0,
    unrealizedPnlUsd: 0,
    totalFeesUsd: 0,
    totalCarryUsd: 0,
    returnPct: 0,
    drawdownPct: 0,
    maxDrawdownPct: 0,
    circuitBreaker: "NORMAL",
    totalTrades: 0,
    wins: 0,
    losses: 0,
    winRatePct: 0,
    profitFactor: 1,
    grossWinUsd: 0,
    grossLossUsd: 0,
    sharpeProxy: 0,
    sortinoProxy: 0,
    fitnessScore: 0,
    consecutiveLosses: 0,
    bankruptciesCount: 0,
    skippedLowQualityCount: 0,
    correlationBlockedCount: 0,
    openPositions: [],
    recentReturns: [],
    sessionStats: createEmptySessionStats(),
    regimeStats: createEmptyRegimeStats(),
    trainMetrics: {
      policyLoss: 0,
      criticLoss: 0,
      ruinLoss: 0,
      entropy: 1.9,
      gradNorm: 0,
      meanTdError: 0,
      stepsTotal: 0,
    },
    lastInspection: null,
    lastReward: 0,
    cumulativeReward: 0,
    equityAtGenStart: round2(capitalUsd),
    mistakeMemory: genome.id === APEX_FEARLESS_AGENT_ID ? [] : undefined,
    mistakesPreventedCount: genome.id === APEX_FEARLESS_AGENT_ID ? 0 : undefined,
  };
}

function sanitizeAlertConfig(raw: Partial<ArenaAlertConfig> | undefined, base: ArenaAlertConfig): ArenaAlertConfig {
  if (!raw || typeof raw !== "object") return { ...base };
  return {
    enabled: typeof raw.enabled === "boolean" ? raw.enabled : base.enabled,
    emailEnabled: typeof raw.emailEnabled === "boolean" ? raw.emailEnabled : base.emailEnabled,
    telegramEnabled: typeof raw.telegramEnabled === "boolean" ? raw.telegramEnabled : base.telegramEnabled,
    notifyOnOpen: typeof raw.notifyOnOpen === "boolean" ? raw.notifyOnOpen : base.notifyOnOpen,
    notifyOnClose: typeof raw.notifyOnClose === "boolean" ? raw.notifyOnClose : base.notifyOnClose,
    notifyOnEvolution: typeof raw.notifyOnEvolution === "boolean" ? raw.notifyOnEvolution : base.notifyOnEvolution,
    notifyOnBankruptcy: typeof raw.notifyOnBankruptcy === "boolean" ? raw.notifyOnBankruptcy : base.notifyOnBankruptcy,
    notifyChampionOnly: typeof raw.notifyChampionOnly === "boolean" ? raw.notifyChampionOnly : base.notifyChampionOnly,
  };
}

export function sanitizeArenaConfig(raw: Partial<ArenaConfig> | null | undefined, base: ArenaConfig = DEFAULT_ARENA_CONFIG): ArenaConfig {
  if (!raw || typeof raw !== "object") {
    return {
      ...base,
      symbols: [...base.symbols],
      alerts: { ...(base.alerts ?? DEFAULT_ARENA_ALERT_CONFIG) },
    };
  }
  const validTfs = new Set<Timeframe>(["5m", "15m", "1h", "4h", "1d"]);
  const rawSymbols = Array.isArray(raw.symbols)
    ? raw.symbols
        .map((s) => String(s || "").toUpperCase().replace(/[^A-Z0-9]/g, ""))
        .filter((s) => /^[A-Z0-9]{4,16}$/.test(s))
        .slice(0, 10)
    : base.symbols;
  const deduped = Array.from(new Set(rawSymbols));
  return {
    enabled: typeof raw.enabled === "boolean" ? raw.enabled : base.enabled,
    initialCapitalUsd: Math.round(clamp(Number(raw.initialCapitalUsd ?? base.initialCapitalUsd), 100, 1_000_000)),
    maxLeverage: Math.round(clamp(Number(raw.maxLeverage ?? base.maxLeverage), 1, 5) * 10) / 10,
    bankruptcyFloorPct: Math.round(clamp(Number(raw.bankruptcyFloorPct ?? base.bankruptcyFloorPct), 15, 65)),
    tickCooldownSec: Math.round(clamp(Number(raw.tickCooldownSec ?? base.tickCooldownSec), 120, 3600)),
    timeframe: validTfs.has(raw.timeframe as Timeframe) ? (raw.timeframe as Timeframe) : base.timeframe,
    symbols: deduped.length > 0 ? deduped : [...DEFAULT_ARENA_CONFIG.symbols],
    takerFeeBps: Math.round(clamp(Number(raw.takerFeeBps ?? base.takerFeeBps), 0, 25) * 10) / 10,
    slippageBps: Math.round(clamp(Number(raw.slippageBps ?? base.slippageBps), 0, 20) * 10) / 10,
    maxOpenPositionsPerAgent: Math.round(clamp(Number(raw.maxOpenPositionsPerAgent ?? base.maxOpenPositionsPerAgent), 1, 6)),
    generationMaxTrades: Math.round(clamp(Number(raw.generationMaxTrades ?? base.generationMaxTrades), 12, 120)),
    correlationGuardEnabled:
      typeof raw.correlationGuardEnabled === "boolean"
        ? raw.correlationGuardEnabled
        : base.correlationGuardEnabled ?? true,
    carryFeesEnabled:
      typeof raw.carryFeesEnabled === "boolean"
        ? raw.carryFeesEnabled
        : base.carryFeesEnabled ?? true,
    alerts: sanitizeAlertConfig(raw.alerts, base.alerts ?? DEFAULT_ARENA_ALERT_CONFIG),
  };
}

/** Realistic liquidation price calculation for isolated-margin Long/Short position. */
export function computeLiquidationPrice(side: ArenaTradeSide, entryPrice: number, leverage: number): number {
  const safeLev = Math.max(1, leverage);
  if (safeLev <= 1.01) return side === "LONG" ? 0 : entryPrice * 100;
  const movePct = Math.max(0.01, (1 / safeLev) - MAINTENANCE_MARGIN_RATE);
  return roundPrice(side === "LONG" ? entryPrice * (1 - movePct) : entryPrice * (1 + movePct));
}

/**
 * Decodes continuous network outputs [0..1]^4 into safe real-world trading parameters,
 * automatically throttled by the agent's drawdown circuit breaker.
 */
export function decodeExecutionParams(
  raw: [number, number, number, number],
  config: ArenaConfig,
  genome: ArenaGenome,
  circuitBreaker: ArenaAgentState["circuitBreaker"],
  isSmallOrder: boolean
): { leverage: number; riskPct: number; slAtrMult: number; tpRMult: number } {
  const maxLev = Math.max(1, config.maxLeverage * genome.leverageCapRatio);
  let lev = 1 + raw[0] * (maxLev - 1);
  let riskPct = (0.3 + raw[1] * 1.4) * genome.riskMultiplier;
  if (isSmallOrder) {
    riskPct *= 0.6;
    lev = Math.max(1, lev * 0.75);
  }
  if (circuitBreaker === "HALF_SIZE") {
    riskPct *= 0.5;
    lev = Math.max(1, lev * 0.65);
  } else if (circuitBreaker === "DEFENSIVE") {
    riskPct *= 0.25;
    lev = 1.0;
  }
  const slAtrMult = 1.05 + raw[2] * 1.45; // 1.05..2.50 ATR
  const tpRMult = 1.5 + raw[3] * 2.5; // 1.50..4.00 R
  return {
    leverage: Math.round(clamp(lev, 1, config.maxLeverage) * 100) / 100,
    riskPct: Math.round(clamp(riskPct, 0.15, 2.25) * 100) / 100,
    slAtrMult: Math.round(clamp(slAtrMult, 1.0, 2.6) * 100) / 100,
    tpRMult: Math.round(clamp(tpRMult, 1.4, 4.2) * 100) / 100,
  };
}

/**
 * Computes human-like survival-oriented shaped reward for an executed outcome or skip.
 */
export function computeArenaReward(params: {
  pnlR: number;
  maxAdverseR: number;
  status: ArenaTradeStatus;
  lossAversion: number;
  drawdownPct: number;
  isBankrupt: boolean;
  isTrailingWin: boolean;
}): number {
  if (params.isBankrupt) return -10.0;
  const r = clamp(params.pnlR, -4, 6);
  let reward = 0;
  if (r >= 0) {
    // Concave utility rewards steady compounded gains over reckless lottery spikes
    reward = Math.pow(r, 0.85) * 1.15;
    if (params.isTrailingWin) reward += 0.25;
    if (params.maxAdverseR <= 0.25 && r >= 0.4) reward += 0.18; // Sniper clean entry bonus
  } else {
    // Convex asymmetric loss aversion penalty
    reward = -params.lossAversion * Math.pow(Math.abs(r), 1.22);
    if (params.status === "LIQUIDATED") reward -= 2.5;
  }
  // Drawdown velocity penalty encourages protecting capital when already underwater
  if (params.drawdownPct > 12) {
    reward -= Math.min(0.8, (params.drawdownPct - 12) * 0.025);
  }
  return Math.round(clamp(reward, -10.0, 6.0) * 1000) / 1000;
}

function updatePerformanceRatios(agent: ArenaAgentState): void {
  const rets = agent.recentReturns;
  if (rets.length < 3) {
    agent.sharpeProxy = 0;
    agent.sortinoProxy = 0;
  } else {
    const mean = rets.reduce((s, v) => s + v, 0) / rets.length;
    const variance = rets.reduce((s, v) => s + (v - mean) ** 2, 0) / rets.length;
    const std = Math.sqrt(variance);
    const down = rets.filter((v) => v < 0);
    const downStd =
      down.length > 0 ? Math.sqrt(down.reduce((s, v) => s + v * v, 0) / rets.length) : 0;
    agent.sharpeProxy = std > 1e-4 ? Math.round(clamp((mean / std) * Math.sqrt(rets.length), -10, 10) * 100) / 100 : 0;
    agent.sortinoProxy = downStd > 1e-4 ? Math.round(clamp((mean / downStd) * Math.sqrt(rets.length), -12, 12) * 100) / 100 : 0;
  }
  agent.winRatePct =
    agent.totalTrades > 0 ? Math.round((agent.wins / agent.totalTrades) * 1000) / 10 : 0;
  agent.profitFactor =
    agent.grossLossUsd > 1e-4
      ? Math.round(clamp(agent.grossWinUsd / agent.grossLossUsd, 0, 25) * 100) / 100
      : agent.grossWinUsd > 0
        ? 9.99
        : 1.0;

  // Evolutionary Fitness = risk-adjusted return + survival bonus - severe drawdown/bankruptcy penalty
  const survivalBonus = agent.status === "BANKRUPT" ? -40 : agent.maxDrawdownPct < 15 ? 8 : 0;
  const tradeActivity = Math.min(6, agent.totalTrades * 0.25);
  agent.fitnessScore =
    Math.round(
      (agent.returnPct * 1.4 +
        agent.sortinoProxy * 3.5 +
        (agent.winRatePct - 45) * 0.15 +
        survivalBonus +
        tradeActivity -
        agent.maxDrawdownPct * 1.15 -
        agent.bankruptciesCount * 15) *
        100
    ) / 100;
}

export interface RealMarketFeedInput {
  symbol: string;
  executionSymbol: string;
  venueUsed: string;
  bars: OhlcBar[];
  micro?: ArenaMicroContext;
}

export interface ArenaPersistenceSnapshot {
  config: ArenaConfig;
  generation: number;
  totalTicks: number;
  lastTickAtUtc: string | null;
  lastTickDurationMs: number;
  lastHealthWakeAtUtc: string | null;
  lastTickError: string | null;
  warmStartCompleted: boolean;
  warmStartBarsCount: number;
  championId: string;
  agents: ArenaAgentState[];
  equityCurve: ArenaEquityPoint[];
  lossHistory: ArenaLossPoint[];
  recentClosedTrades: ArenaPosition[];
  recentEvents?: ArenaAlertEvent[];
  generationHistory: ArenaGenerationRecord[];
  activeMarkets: ArenaMarketSnapshot[];
  skippedMarkets: ArenaSkippedMarketInfo[];
  weightsDoc: ArenaSerializedWeightsDoc;
  compactReplay: CompactPerTransition[];
}

export class TradingArenaEngine {
  public readonly profileId: ArenaProfileId;
  public config: ArenaConfig;
  public generation: number;
  public totalTicks: number;
  public lastTickAtUtc: string | null;
  public lastTickDurationMs: number;
  public lastHealthWakeAtUtc: string | null;
  public lastTickError: string | null;
  public warmStartCompleted: boolean;
  public warmStartBarsCount: number;
  public championId: string;
  public agents: ArenaAgentState[];
  public brains: Map<string, ArenaNeuralBrain>;
  public hallOfFameChampion: ArenaNeuralBrain | null;
  public hallOfFameMeta: ArenaSerializedWeightsDoc["hallOfFameMeta"];
  public replay: PrioritizedReplayBuffer;
  public equityCurve: ArenaEquityPoint[];
  public lossHistory: ArenaLossPoint[];
  public recentClosedTrades: ArenaPosition[];
  public recentEvents: ArenaAlertEvent[];
  public generationHistory: ArenaGenerationRecord[];
  public activeMarkets: ArenaMarketSnapshot[];
  public skippedMarkets: ArenaSkippedMarketInfo[];
  private pendingEvents: ArenaAlertEvent[] = [];
  private fallbackAatEngine: AutonomousTraderEngine | null = null;
  private dirty = false;

  constructor(initialConfig?: Partial<ArenaConfig>, profileId: ArenaProfileId = "gold") {
    this.profileId = profileId;
    this.config = sanitizeArenaConfig(initialConfig, DEFAULT_ARENA_CONFIG);
    this.generation = 1;
    this.totalTicks = 0;
    this.lastTickAtUtc = null;
    this.lastTickDurationMs = 0;
    this.lastHealthWakeAtUtc = null;
    this.lastTickError = null;
    this.warmStartCompleted = false;
    this.warmStartBarsCount = 0;
    this.championId = DEFAULT_ARENA_GENOMES[0].id;
    this.brains = new Map();
    this.agents = DEFAULT_ARENA_GENOMES.map((g, idx) => {
      if (!isRuleBasedArenaAgent(g.id)) {
        this.brains.set(g.id, new ArenaNeuralBrain(20260101 + idx * 7919));
      }
      return createFreshAgentState(g, this.config.initialCapitalUsd, 1, idx === 0);
    });
    this.hallOfFameChampion = null;
    this.hallOfFameMeta = null;
    this.replay = new PrioritizedReplayBuffer(512);
    this.equityCurve = [];
    this.lossHistory = [];
    this.recentClosedTrades = [];
    this.recentEvents = [];
    this.generationHistory = [];
    this.activeMarkets = [];
    this.skippedMarkets = [];
  }

  private emitEvent(ev: Omit<ArenaAlertEvent, "id">): void {
    const full: ArenaAlertEvent = {
      ...ev,
      id: `aev_${Date.now()}_${Math.floor(Math.random() * 100000)}`,
    };
    this.recentEvents.unshift(full);
    if (this.recentEvents.length > MAX_RECENT_EVENTS) {
      this.recentEvents.length = MAX_RECENT_EVENTS;
    }
    this.pendingEvents.push(full);
  }

  public drainPendingEvents(): ArenaAlertEvent[] {
    if (this.pendingEvents.length === 0) return [];
    const copy = this.pendingEvents;
    this.pendingEvents = [];
    return copy;
  }

  public isDirty(): boolean {
    return this.dirty;
  }

  public markClean(): void {
    this.dirty = false;
  }

  public markDirty(): void {
    this.dirty = true;
  }

  private getAgent(id: string): ArenaAgentState | undefined {
    return this.agents.find((a) => a.id === id);
  }

  private buildAccountContext(agent: ArenaAgentState, symbol: string): AccountPsychologyContext {
    const eq = Math.max(1, agent.equityUsd);
    const openOnSym = agent.openPositions.find((p) => p.symbol === symbol);
    return {
      cashRatio: agent.cashUsd / eq,
      marginUtilRatio: agent.marginUsedUsd / eq,
      drawdownRatio: agent.drawdownPct / 100,
      openPosSigned: openOnSym ? (openOnSym.side === "LONG" ? 1 : -1) : 0,
      consecutiveLosses: agent.consecutiveLosses,
      unrealizedR: openOnSym ? openOnSym.unrealizedR : 0,
    };
  }

  private refreshAgentEquity(agent: ArenaAgentState): void {
    let marginUsed = 0;
    let unreal = 0;
    for (const p of agent.openPositions) {
      marginUsed += p.marginUsd;
      unreal += p.unrealizedPnlUsd;
    }
    agent.marginUsedUsd = round2(marginUsed);
    agent.unrealizedPnlUsd = round2(unreal);
    agent.equityUsd = round2(Math.max(0, agent.cashUsd + marginUsed + unreal));
    agent.peakEquityUsd = round2(Math.max(agent.peakEquityUsd, agent.equityUsd));
    agent.returnPct =
      this.config.initialCapitalUsd > 0
        ? Math.round(((agent.equityUsd - this.config.initialCapitalUsd) / this.config.initialCapitalUsd) * 10000) / 100
        : 0;
    agent.drawdownPct =
      agent.peakEquityUsd > 0
        ? Math.round(((agent.peakEquityUsd - agent.equityUsd) / agent.peakEquityUsd) * 10000) / 100
        : 0;
    agent.maxDrawdownPct = Math.max(agent.maxDrawdownPct, agent.drawdownPct);

    const floorUsd = this.config.initialCapitalUsd * (this.config.bankruptcyFloorPct / 100);
    if (agent.equityUsd <= floorUsd) {
      agent.circuitBreaker = "BANKRUPT";
      agent.status = "BANKRUPT";
    } else if (agent.drawdownPct >= 22) {
      agent.circuitBreaker = "DEFENSIVE";
      agent.status = "DEFENSIVE";
    } else if (agent.drawdownPct >= 10) {
      agent.circuitBreaker = "HALF_SIZE";
      agent.status = "ACTIVE";
    } else {
      agent.circuitBreaker = "NORMAL";
      agent.status = "ACTIVE";
    }
    updatePerformanceRatios(agent);
  }

  private closePositionInternal(params: {
    agent: ArenaAgentState;
    posIndex: number;
    exitPriceRaw: number;
    status: ArenaTradeStatus;
    exitReason: string;
    nowIso: string;
    currentSeq: Float32Array;
    currentHidden: Float32Array;
  }): boolean {
    const { agent, posIndex, exitPriceRaw, status, exitReason, nowIso, currentSeq, currentHidden } = params;
    const pos = agent.openPositions[posIndex];
    if (!pos) return false;

    const slipFactor = this.config.slippageBps / 10_000;
    const fillPrice =
      pos.side === "LONG"
        ? exitPriceRaw * (1 - slipFactor)
        : exitPriceRaw * (1 + slipFactor);

    const exitNotional = fillPrice * pos.quantity;
    const exitFee = exitNotional * (this.config.takerFeeBps / 10_000);
    const grossPnl =
      pos.side === "LONG"
        ? (fillPrice - pos.entryPrice) * pos.quantity
        : (pos.entryPrice - fillPrice) * pos.quantity;
    const netPnl = grossPnl - exitFee;
    const totalTradePnl = pos.realizedPnlUsd + netPnl;
    const totalR = pos.riskUsd > 1e-4 ? totalTradePnl / pos.riskUsd : 0;

    agent.cashUsd = round2(Math.max(0, agent.cashUsd + pos.marginUsd + netPnl));
    agent.realizedPnlUsd = round2(agent.realizedPnlUsd + netPnl);
    agent.totalFeesUsd = round2(agent.totalFeesUsd + exitFee);
    agent.openPositions.splice(posIndex, 1);

    pos.status = status;
    pos.exitPrice = roundPrice(fillPrice);
    pos.currentPrice = roundPrice(fillPrice);
    pos.closedAtUtc = nowIso;
    pos.exitReason = exitReason;
    pos.feesPaidUsd = round2(pos.feesPaidUsd + exitFee);
    pos.unrealizedPnlUsd = 0;
    pos.unrealizedR = 0;
    pos.realizedPnlUsd = round2(totalTradePnl);
    pos.realizedR = Math.round(totalR * 100) / 100;

    agent.totalTrades += 1;
    if (totalTradePnl >= 0) {
      agent.wins += 1;
      agent.grossWinUsd = round2(agent.grossWinUsd + totalTradePnl);
      agent.consecutiveLosses = 0;
    } else {
      agent.losses += 1;
      agent.grossLossUsd = round2(agent.grossLossUsd + Math.abs(totalTradePnl));
      agent.consecutiveLosses += 1;
    }

    const retPct = this.config.initialCapitalUsd > 0 ? (totalTradePnl / this.config.initialCapitalUsd) * 100 : 0;
    agent.recentReturns.push(Math.round(retPct * 1000) / 1000);
    if (agent.recentReturns.length > 40) agent.recentReturns.shift();

    // Record session & regime breakdown
    const sBucket = agent.sessionStats[pos.sessionAtEntry];
    sBucket.trades += 1;
    if (totalTradePnl >= 0) sBucket.wins += 1;
    sBucket.netPnlUsd = round2(sBucket.netPnlUsd + totalTradePnl);
    sBucket.netR = Math.round((sBucket.netR + totalR) * 100) / 100;

    const rBucket = agent.regimeStats[pos.regimeAtEntry];
    rBucket.trades += 1;
    if (totalTradePnl >= 0) rBucket.wins += 1;
    rBucket.netPnlUsd = round2(rBucket.netPnlUsd + totalTradePnl);
    rBucket.netR = Math.round((rBucket.netR + totalR) * 100) / 100;

    this.refreshAgentEquity(agent);
    const isBankrupt = agent.status === "BANKRUPT";
    if (isBankrupt) agent.bankruptciesCount += 1;

    const reward = computeArenaReward({
      pnlR: totalR,
      maxAdverseR: pos.maxAdverseR,
      status,
      lossAversion: agent.genome.lossAversion,
      drawdownPct: agent.drawdownPct,
      isBankrupt,
      isTrailingWin: status === "CLOSED_TRAIL" && totalR > 0.1,
    });
    agent.lastReward = reward;
    agent.cumulativeReward = Math.round((agent.cumulativeReward + reward) * 100) / 100;

    // Push real-market transition into shared Prioritized Experience Replay buffer
    const seqLen = currentSeq.length;
    const expandEntrySeq = new Array<number>(seqLen).fill(0);
    const fDim = pos.entrySeqLastBar.length || 40;
    const tSteps = Math.floor(seqLen / fDim);
    for (let t = 0; t < tSteps; t++) {
      const decay = 0.72 + 0.28 * (t / Math.max(1, tSteps - 1));
      for (let f = 0; f < fDim; f++) {
        expandEntrySeq[t * fDim + f] = (pos.entrySeqLastBar[f] ?? 0) * decay;
      }
    }

    if (!isRuleBasedArenaAgent(agent.id)) {
      const isApexLoss =
        agent.id === APEX_FEARLESS_AGENT_ID && (totalR <= -0.45 || status === "LIQUIDATED");
      const basePrio = Math.min(8.0, 0.5 + Math.abs(reward) * 0.9);
      const tr: PerTransition = {
        seq: expandEntrySeq,
        hidden: pos.entryHidden,
        action: clamp(pos.entryActionIndex, 0, ARENA_NUM_ACTIONS - 1) as ArenaActionIndex,
        oldLogProb: pos.entryLogProb,
        execParams: pos.entryExecParams,
        reward,
        nextSeq: Array.from(currentSeq),
        nextHidden: Array.from(currentHidden),
        done: true,
        ruinLabel: status === "LIQUIDATED" || isBankrupt ? 1.0 : totalR <= -0.9 ? 0.75 : 0.0,
        priority: isApexLoss ? Math.min(12.0, basePrio * 3.0) : basePrio,
        tsMs: Date.now(),
      };
      this.replay.push(tr);

      // Apex Fearless: update Pattern Mistake-Memory Ledger & run immediate loss-focused PPO correction
      if (agent.id === APEX_FEARLESS_AGENT_ID) {
        agent.mistakeMemory = recordMistakeMemoryOutcome({
          ledger: agent.mistakeMemory ?? [],
          symbol: pos.symbol,
          side: pos.side,
          setupTag: pos.setupTag ?? "FVG_NEURAL",
          session: pos.sessionAtEntry,
          regime: pos.regimeAtEntry,
          realizedR: pos.realizedR,
          wasLiquidated: status === "LIQUIDATED",
          closedBarTime: pos.lastUpdateBarTime || Math.floor(Date.now() / 1000),
          barIntervalSec: timeframeToSeconds(this.config.timeframe),
          nowIso,
        });

        if (isApexLoss) {
          const apexBrain = this.brains.get(agent.id);
          if (apexBrain && this.replay.size >= 8) {
            const batchSize = Math.min(12, this.replay.size);
            const { indices, samples } = this.replay.sample(batchSize, this.totalTicks * 197 + 71);
            const res = apexBrain.trainMicroBatch(samples, {
              lr: 0.0022,
              entropyCoef: agent.genome.entropyCoef,
            });
            this.replay.updatePriorities(indices, res.updatedPriorities);
            agent.trainMetrics = res.metrics;
          }
        }
      }
    }

    this.recentClosedTrades.unshift({ ...pos, entrySeqLastBar: [], entryHidden: [] });
    if (this.recentClosedTrades.length > MAX_CLOSED_TRADES) {
      this.recentClosedTrades.length = MAX_CLOSED_TRADES;
    }

    const isLiq = status === "LIQUIDATED";
    this.emitEvent({
      tsUtc: nowIso,
      kind: isBankrupt ? "BANKRUPTCY" : isLiq ? "LIQUIDATION" : "TRADE_CLOSE",
      severity: isBankrupt || isLiq ? "BEARISH" : totalTradePnl >= 0 ? "BULLISH" : "WARNING",
      agentId: agent.id,
      agentName: agent.genome.name,
      isChampion: agent.isChampion,
      symbol: pos.symbol,
      side: pos.side,
      titleEn: isBankrupt
        ? `${agent.genome.name} hit bankruptcy floor`
        : isLiq
          ? `${agent.genome.name} liquidated ${pos.side} ${pos.symbol}`
          : `${agent.genome.name} closed ${pos.side} ${pos.symbol} (${totalTradePnl >= 0 ? "+" : ""}$${round2(totalTradePnl)})`,
      titleFa: isBankrupt
        ? `${agent.genome.nameFa} به کف ورشکستگی رسید`
        : isLiq
          ? `لیکویید شدن ${pos.side} ${pos.symbol} (${agent.genome.nameFa})`
          : `بستن ${pos.side} ${pos.symbol} (${totalTradePnl >= 0 ? "+" : ""}$${round2(totalTradePnl)})`,
      bodyEn: `${status} @ ${roundPrice(fillPrice)} (${totalR >= 0 ? "+" : ""}${Math.round(totalR * 100) / 100}R · fees $${pos.feesPaidUsd.toFixed(2)} · carry $${(pos.carryFeesUsd ?? 0).toFixed(2)}).`,
      bodyFa: `${status} در قیمت ${roundPrice(fillPrice)} (${totalR >= 0 ? "+" : ""}${Math.round(totalR * 100) / 100}R · کارمزد $${pos.feesPaidUsd.toFixed(2)} · فاندینگ/سواپ $${(pos.carryFeesUsd ?? 0).toFixed(2)}).`,
    });

    this.dirty = true;
    return true;
  }

  /**
   * Executes one real-market tick across all live/open market feeds.
   * Returns whether any significant event (trade open/close, evolution) occurred.
   */
  public processLiveTick(params: {
    feeds: RealMarketFeedInput[];
    skipped?: ArenaSkippedMarketInfo[];
    nowIso?: string;
    stochastic?: boolean;
    aatEvaluator?: ArenaAatEvaluator;
  }): { tradesOpened: number; tradesClosed: number; evolved: boolean; durationMs: number } {
    const startMs = Date.now();
    const nowIso = params.nowIso ?? new Date().toISOString();
    this.skippedMarkets = (params.skipped ?? []).slice(0, 12);

    let tradesOpened = 0;
    let tradesClosed = 0;
    let evolved = false;
    const nextMarkets: ArenaMarketSnapshot[] = [];

    // Prepare real market series once (shared across all 4 agents to save CPU on Render Free Tier)
    const preparedList: Array<{ feed: RealMarketFeedInput; prep: PreparedMarketSeries }> = [];
    for (const feed of params.feeds) {
      if (!feed.bars || feed.bars.length < 60) continue;
      const prep = prepareRealMarketSeries(feed.executionSymbol, feed.bars, feed.micro);
      const lastIdx = prep.bars.length - 1;
      const lastBar = prep.bars[lastIdx];
      const atr = prep.indicators.atr14[lastIdx] ?? lastBar.close * 0.005;
      const session = classifyMarketSession(lastBar.time, feed.executionSymbol);
      preparedList.push({ feed, prep });
      nextMarkets.push({
        symbol: feed.symbol,
        executionSymbol: feed.executionSymbol,
        venueUsed: feed.venueUsed,
        closePrice: roundPrice(lastBar.close),
        atr: roundPrice(atr),
        regime: prep.currentRegime,
        session,
        lowLiqChop: prep.lowLiqChop,
        latestBarTime: lastBar.time,
        fundingRate8hPct: feed.micro?.fundingRate8hPct ?? null,
        correlationGroup: classifyCorrelationGroup(feed.symbol),
        updatedAtUtc: nowIso,
      });
    }

    this.activeMarkets = nextMarkets;

    if (preparedList.length === 0) {
      this.lastTickDurationMs = Date.now() - startMs;
      this.lastTickError = "No open real-market feeds available during this tick.";
      return { tradesOpened: 0, tradesClosed: 0, evolved: false, durationMs: this.lastTickDurationMs };
    }

    this.lastTickError = null;
    this.totalTicks += 1;
    this.lastTickAtUtc = nowIso;

    const nowMs = Date.parse(nowIso) || Date.now();

    // Step 1: Mark-to-Market, Accrue Funding/Swap Carry & Check SL / TP / Trailing / Liquidation on real bars
    for (const { feed, prep } of preparedList) {
      const lastIdx = prep.bars.length - 1;
      const lastBar = prep.bars[lastIdx];
      const atr = Math.max(lastBar.close * 0.0008, prep.indicators.atr14[lastIdx] ?? lastBar.close * 0.005);

      for (const agent of this.agents) {
        const isRule = isRuleBasedArenaAgent(agent.id);
        const brain = this.brains.get(agent.id);
        if (!brain && !isRule) continue;

        for (let pIdx = agent.openPositions.length - 1; pIdx >= 0; pIdx--) {
          const pos = agent.openPositions[pIdx];
          if (pos.symbol !== feed.symbol) continue;

          // Update bar counter
          if (lastBar.time > pos.lastUpdateBarTime) {
            pos.barsHeld += 1;
            pos.lastUpdateBarTime = lastBar.time;
          }
          pos.currentPrice = roundPrice(lastBar.close);

          // Accrue real crypto perp funding (8h) or FX/Gold overnight swap
          if (this.config.carryFeesEnabled) {
            const lastCharged = pos.lastCarryChargedMs || Date.parse(pos.openedAtUtc) || nowMs;
            const carry = computePositionCarryDeltaUsd({
              symbol: pos.symbol,
              executionSymbol: pos.executionSymbol,
              side: pos.side,
              notionalUsd: pos.notionalUsd,
              lastChargedMs: lastCharged,
              nowMs,
              fundingRate8hPct: feed.micro?.fundingRate8hPct ?? pos.lastFundingRate8hPct,
            });
            if (carry.periods > 0 && Math.abs(carry.deltaFeeUsd) > 0) {
              pos.carryFeesUsd = round2((pos.carryFeesUsd ?? 0) + carry.deltaFeeUsd);
              pos.realizedPnlUsd = round2(pos.realizedPnlUsd - carry.deltaFeeUsd);
              pos.lastCarryChargedMs = carry.nextChargedMs;
              pos.lastFundingRate8hPct = feed.micro?.fundingRate8hPct ?? pos.lastFundingRate8hPct ?? null;
              agent.cashUsd = round2(Math.max(0, agent.cashUsd - carry.deltaFeeUsd));
              agent.realizedPnlUsd = round2(agent.realizedPnlUsd - carry.deltaFeeUsd);
              agent.totalCarryUsd = round2((agent.totalCarryUsd ?? 0) + carry.deltaFeeUsd);
              this.dirty = true;
            }
          }

          const isLong = pos.side === "LONG";
          const grossUnreal = isLong
            ? (lastBar.close - pos.entryPrice) * pos.quantity
            : (pos.entryPrice - lastBar.close) * pos.quantity;
          pos.unrealizedPnlUsd = round2(grossUnreal);
          pos.unrealizedR =
            pos.riskUsd > 1e-4 ? Math.round((grossUnreal / pos.riskUsd) * 100) / 100 : 0;

          // Excursion tracking using real high/low
          const favPrice = isLong ? lastBar.high : lastBar.low;
          const advPrice = isLong ? lastBar.low : lastBar.high;
          const favR = pos.riskUsd > 1e-4 ? ((isLong ? favPrice - pos.entryPrice : pos.entryPrice - favPrice) * pos.quantity) / pos.riskUsd : 0;
          const advR = pos.riskUsd > 1e-4 ? ((isLong ? pos.entryPrice - advPrice : advPrice - pos.entryPrice) * pos.quantity) / pos.riskUsd : 0;
          pos.maxFavorableR = Math.max(pos.maxFavorableR, Math.round(favR * 100) / 100);
          pos.maxAdverseR = Math.max(pos.maxAdverseR, Math.round(advR * 100) / 100);

          // Check Liquidation FIRST (worst-case realistic ordering)
          const hitLiq = isLong
            ? lastBar.low <= pos.liquidationPrice && pos.liquidationPrice > 0
            : lastBar.high >= pos.liquidationPrice;
          const hitSl = isLong ? lastBar.low <= pos.stopPrice : lastBar.high >= pos.stopPrice;
          const hitTp = isLong ? lastBar.high >= pos.takeProfitPrice : lastBar.low <= pos.takeProfitPrice;

          if (hitLiq || hitSl || hitTp) {
            const seqNow = buildArenaSequenceTensor(prep, lastIdx, this.buildAccountContext(agent, feed.symbol));
            const exitStatus: ArenaTradeStatus = hitLiq
              ? "LIQUIDATED"
              : hitSl
                ? pos.trailingActive
                  ? "CLOSED_TRAIL"
                  : "CLOSED_SL"
                : "CLOSED_TP";
            const exitPx = hitLiq ? pos.liquidationPrice : hitSl ? pos.stopPrice : pos.takeProfitPrice;
            const reason = hitLiq
              ? "Isolated margin liquidation triggered on real wick"
              : hitSl
                ? pos.trailingActive
                  ? `Dynamic ATR trailing stop hit (${pos.unrealizedR >= 0 ? "profit locked" : "breakeven guard"})`
                  : "Initial protective stop-loss hit on real bar"
                : "Take-profit target reached on real bar";

            if (
              this.closePositionInternal({
                agent,
                posIndex: pIdx,
                exitPriceRaw: exitPx,
                status: exitStatus,
                exitReason: reason,
                nowIso,
                currentSeq: seqNow,
                currentHidden: brain ? brain.hiddenState : new Float32Array(32),
              })
            ) {
              tradesClosed += 1;
            }
            continue;
          }

          // Automatic Breakeven Ratchet at +1.0R & ATR Trailing at +1.5R
          const initDist = Math.abs(pos.entryPrice - pos.initialStopPrice);
          if (initDist > 1e-8) {
            if (pos.maxFavorableR >= 1.0) {
              const bePx = isLong ? pos.entryPrice * 1.001 : pos.entryPrice * 0.999;
              if ((isLong && bePx > pos.stopPrice) || (!isLong && bePx < pos.stopPrice)) {
                pos.stopPrice = roundPrice(bePx);
                pos.trailingActive = true;
              }
            }
            if (pos.maxFavorableR >= 1.5) {
              const trailPx = isLong ? lastBar.high - atr * 1.25 : lastBar.low + atr * 1.25;
              if ((isLong && trailPx > pos.stopPrice) || (!isLong && trailPx < pos.stopPrice)) {
                pos.stopPrice = roundPrice(trailPx);
                pos.trailingActive = true;
              }
            }
          }
        }
        this.refreshAgentEquity(agent);
      }
    }

    const evaluateAat: ArenaAatEvaluator =
      params.aatEvaluator ??
      ((p) => {
        if (!this.fallbackAatEngine) {
          this.fallbackAatEngine = new AutonomousTraderEngine();
        }
        return this.fallbackAatEngine.evaluateSignalForArena(p);
      });

    // Step 2: Decision-Making on every active real market (4 RL Agents + Calibrated AAT + FVG + Mirza OB + Apex Fearless)
    for (const agent of this.agents) {
      if (agent.status === "BANKRUPT") continue;
      const isAat = agent.id === AAT_ARENA_AGENT_ID;
      const isFvg = agent.id === FVG_ARENA_AGENT_ID;
      const isMirza = agent.id === MIRZA_ARENA_AGENT_ID;
      const isApex = agent.id === APEX_FEARLESS_AGENT_ID;
      const brain = this.brains.get(agent.id);
      if (!brain && !isAat && !isFvg && !isMirza) continue;

      for (const { feed, prep } of preparedList) {
        const lastIdx = prep.bars.length - 1;
        const lastBar = prep.bars[lastIdx];
        const atr = Math.max(lastBar.close * 0.0008, prep.indicators.atr14[lastIdx] ?? lastBar.close * 0.005);
        const session = classifyMarketSession(lastBar.time, feed.executionSymbol);
        const existingIdx = agent.openPositions.findIndex((p) => p.symbol === feed.symbol);
        const hasOpen = existingIdx >= 0;
        const canOpenMore = !hasOpen && agent.openPositions.length < this.config.maxOpenPositionsPerAgent;

        if (isAat) {
          const openPos = hasOpen ? agent.openPositions[existingIdx] : null;
          const openUnrealPct =
            openPos && openPos.marginUsd > 0 ? (openPos.unrealizedPnlUsd / openPos.marginUsd) * 100 : 0;
          const aatEval = evaluateAat({
            symbol: feed.symbol,
            bars: feed.bars,
            spreadBps: this.config.slippageBps * 2,
            equityUsd: agent.equityUsd,
            hasOpenPosition: hasOpen,
            openUnrealizedPct: openUnrealPct,
            nowMs,
          });

          let aatActionName: ArenaActionName = "HOLD";
          let aatDecisionNote = aatEval.reason;
          const cbMult =
            agent.circuitBreaker === "DEFENSIVE" ? 0.35 : agent.circuitBreaker === "HALF_SIZE" ? 0.6 : 1.0;

          if (!hasOpen && canOpenMore && aatEval.finalAction === "BUY") {
            aatActionName = "OPEN_LONG_STD";
            const side: ArenaTradeSide = "LONG";
            const corrGroup = classifyCorrelationGroup(feed.symbol);
            const effSign = effectiveExposureSign(feed.symbol, side);
            let corrSizeMult = 1.0;
            let corrBlockedReason: string | null = null;
            if (this.config.correlationGuardEnabled) {
              let sameFactorCount = 0;
              let maxAbsCorrSame = 0;
              for (const openP of agent.openPositions) {
                const openGroup = openP.correlationGroup ?? classifyCorrelationGroup(openP.symbol);
                const openEffSign = effectiveExposureSign(openP.symbol, openP.side);
                if (openGroup === corrGroup && openEffSign === effSign && corrGroup !== "OTHER") {
                  sameFactorCount += 1;
                }
                const otherFeed = preparedList.find((x) => x.feed.symbol === openP.symbol);
                if (otherFeed) {
                  const rCorr = computeRollingPearsonCorr(prep.bars, otherFeed.prep.bars, 30);
                  const directionalCorr = rCorr * (openP.side === side ? 1 : -1);
                  if (directionalCorr > maxAbsCorrSame) maxAbsCorrSame = directionalCorr;
                }
              }
              if (sameFactorCount >= 2 || (corrGroup === "GOLD_SAFE_HAVEN" && sameFactorCount >= 1)) {
                corrBlockedReason = `Correlation guard blocked LONG ${feed.symbol} (${corrGroup} exposure cap).`;
              } else if (sameFactorCount === 1 || maxAbsCorrSame >= 0.72) {
                corrSizeMult = 0.5;
              }
            }

            if (corrBlockedReason) {
              agent.correlationBlockedCount = (agent.correlationBlockedCount ?? 0) + 1;
              agent.skippedLowQualityCount += 1;
              aatDecisionNote = corrBlockedReason;
              aatActionName = "HOLD";
            } else {
              const slipFactor = this.config.slippageBps / 10_000;
              const entryPx = lastBar.close * (1 + slipFactor);
              const slDist = Math.max(entryPx * aatEval.suggestedStopPct, atr * 1.35, entryPx * 0.003);
              const tpDist = Math.max(entryPx * aatEval.suggestedTakeProfitPct, slDist * 2.0);
              const riskUsdTarget = agent.equityUsd * ((0.85 * cbMult * corrSizeMult) / 100);
              const rawQty = riskUsdTarget / slDist;
              const maxMarginAvailable = agent.cashUsd * 0.85;
              const cappedNotional = Math.min(rawQty * entryPx, maxMarginAvailable);

              if (cappedNotional >= Math.max(25, this.config.initialCapitalUsd * 0.015)) {
                const qty = cappedNotional / entryPx;
                const marginUsd = cappedNotional;
                const entryFee = cappedNotional * (this.config.takerFeeBps / 10_000);
                const stopPrice = entryPx - slDist;
                const tpPrice = entryPx + tpDist;

                agent.cashUsd = round2(Math.max(0, agent.cashUsd - marginUsd - entryFee));
                agent.totalFeesUsd = round2(agent.totalFeesUsd + entryFee);

                const entryPos: ArenaPosition = {
                  id: `ap_${agent.id}_${feed.symbol}_${Date.now()}_${Math.floor(Math.random() * 999)}`,
                  agentId: agent.id,
                  symbol: feed.symbol,
                  executionSymbol: feed.executionSymbol,
                  venueUsed: feed.venueUsed,
                  side: "LONG",
                  status: "OPEN",
                  openedAtUtc: nowIso,
                  openedBarTime: lastBar.time,
                  closedAtUtc: null,
                  entryPrice: roundPrice(entryPx),
                  currentPrice: roundPrice(lastBar.close),
                  exitPrice: null,
                  quantity: Math.round(qty * 100000) / 100000,
                  notionalUsd: round2(cappedNotional),
                  marginUsd: round2(marginUsd),
                  leverage: 1.0,
                  initialStopPrice: roundPrice(stopPrice),
                  stopPrice: roundPrice(stopPrice),
                  takeProfitPrice: roundPrice(tpPrice),
                  liquidationPrice: 0,
                  riskUsd: round2(qty * slDist),
                  feesPaidUsd: round2(entryFee),
                  carryFeesUsd: 0,
                  lastCarryChargedMs: nowMs,
                  lastFundingRate8hPct: feed.micro?.fundingRate8hPct ?? null,
                  correlationGroup: corrGroup,
                  partialTaken: false,
                  trailingActive: false,
                  unrealizedPnlUsd: 0,
                  unrealizedR: 0,
                  realizedPnlUsd: round2(-entryFee),
                  realizedR: 0,
                  maxFavorableR: 0,
                  maxAdverseR: 0,
                  regimeAtEntry: prep.currentRegime,
                  sessionAtEntry: session,
                  entryConfidencePct: Math.round(aatEval.confidence * 100),
                  entryRuinProbPct: Math.max(0, 100 - aatEval.metaLabelProbPct),
                  entryReason: `AAT ${aatEval.selectedStrategyId} · Score ${aatEval.ensembleScore.toFixed(2)} · Meta ${aatEval.metaLabelProbPct}% · 1x Spot`,
                  exitReason: null,
                  entrySeqLastBar: [],
                  entryHidden: [],
                  entryActionIndex: 2,
                  entryLogProb: 0,
                  entryExecParams: [0, 0.5, 0.5, 0.5],
                  barsHeld: 0,
                  lastUpdateBarTime: lastBar.time,
                };
                agent.openPositions.push(entryPos);
                this.refreshAgentEquity(agent);
                tradesOpened += 1;
                this.dirty = true;
                aatDecisionNote = `AAT Opened LONG ${feed.symbol} (1x Spot · ${aatEval.selectedStrategyId} · Meta ${aatEval.metaLabelProbPct}%).`;
                this.emitEvent({
                  tsUtc: nowIso,
                  kind: "TRADE_OPEN",
                  severity: "BULLISH",
                  agentId: agent.id,
                  agentName: agent.genome.name,
                  isChampion: agent.isChampion,
                  symbol: feed.symbol,
                  side: "LONG",
                  titleEn: `${agent.isChampion ? "Champion " : ""}${agent.genome.name} opened LONG ${feed.symbol}`,
                  titleFa: `${agent.isChampion ? "قهرمان " : ""}${agent.genome.nameFa}: خرید اسپات ${feed.symbol}`,
                  bodyEn: `1x Spot Entry ${roundPrice(entryPx)} · SL ${roundPrice(stopPrice)} · TP ${roundPrice(tpPrice)} (${aatEval.selectedStrategyId}).`,
                  bodyFa: `ورود اسپات 1x در ${roundPrice(entryPx)} · حد ضرر ${roundPrice(stopPrice)} · تارگت ${roundPrice(tpPrice)}.`,
                });
              } else {
                aatActionName = "HOLD";
                aatDecisionNote = "Insufficient free capital for calibrated spot allocation.";
              }
            }
          } else if (hasOpen && aatEval.finalAction === "SELL") {
            const seqZero = buildArenaSequenceTensor(prep, lastIdx, this.buildAccountContext(agent, feed.symbol));
            const closed = this.closePositionInternal({
              agent,
              posIndex: existingIdx,
              exitPriceRaw: lastBar.close,
              status: "CLOSED_MANUAL_AI",
              exitReason: aatEval.reason,
              nowIso,
              currentSeq: seqZero,
              currentHidden: new Float32Array(32),
            });
            if (closed) {
              tradesClosed += 1;
              aatActionName = "CLOSE_POSITION";
              aatDecisionNote = `AAT exited ${feed.symbol} (${aatEval.reason}).`;
            }
          } else if (hasOpen && aatEval.finalAction === "REDUCE_POSITION" && openPos && !openPos.partialTaken) {
            aatActionName = "TRAIL_PARTIAL_TP";
            const closeQty = openPos.quantity * 0.5;
            const releaseMargin = openPos.marginUsd * 0.5;
            const exitFee = closeQty * lastBar.close * (this.config.takerFeeBps / 10_000);
            const partPnl = (lastBar.close - openPos.entryPrice) * closeQty - exitFee;
            openPos.quantity = Math.round((openPos.quantity - closeQty) * 100000) / 100000;
            openPos.marginUsd = round2(openPos.marginUsd - releaseMargin);
            openPos.notionalUsd = round2(openPos.quantity * lastBar.close);
            openPos.realizedPnlUsd = round2(openPos.realizedPnlUsd + partPnl);
            openPos.feesPaidUsd = round2(openPos.feesPaidUsd + exitFee);
            openPos.partialTaken = true;
            openPos.trailingActive = true;
            openPos.stopPrice = roundPrice(openPos.entryPrice);
            agent.cashUsd = round2(agent.cashUsd + releaseMargin + partPnl);
            agent.realizedPnlUsd = round2(agent.realizedPnlUsd + partPnl);
            agent.totalFeesUsd = round2(agent.totalFeesUsd + exitFee);
            this.dirty = true;
            this.refreshAgentEquity(agent);
            aatDecisionNote = `AAT trimmed 50% on ${feed.symbol} & moved stop to breakeven.`;
          } else if (!hasOpen && (aatEval.croVetoed || (aatEval.proposedAction === "BUY" && aatEval.finalAction === "NO_TRADE"))) {
            agent.skippedLowQualityCount += 1;
          }

          agent.lastInspection = {
            lastSymbol: feed.symbol,
            lastVenue: feed.venueUsed,
            lastBarTime: lastBar.time,
            lastAction: aatActionName,
            actionProbs: ARENA_ACTION_NAMES.map((name) => ({
              action: name,
              probPct: name === aatActionName ? Math.round(aatEval.confidence * 1000) / 10 : 0,
              qMin: name === aatActionName ? aatEval.ensembleScore : 0,
            })),
            learnedLeverage: 1.0,
            learnedRiskPct: Math.round(0.85 * cbMult * 100) / 100,
            learnedSlAtr: 1.5,
            learnedTpR: 2.0,
            stateValue: aatEval.ensembleScore,
            ruinRiskPct: Math.max(0, 100 - aatEval.metaLabelProbPct),
            entropy: 0,
            temporalAttention: new Array(8).fill(0.125),
            topFeatures: [
              {
                index: 0,
                label: `Ensemble ${aatEval.ensembleScore >= 0 ? "+" : ""}${aatEval.ensembleScore.toFixed(2)}`,
                score: aatEval.ensembleScore,
              },
              {
                index: 1,
                label: `Meta-Label ${aatEval.metaLabelProbPct}%`,
                score: aatEval.metaLabelProbPct / 100,
              },
              {
                index: 2,
                label: `Drift PSI ${aatEval.driftPsi.toFixed(2)}`,
                score: aatEval.driftPsi,
              },
            ],
            lastDecisionNote: aatDecisionNote,
            updatedAtUtc: nowIso,
            aatTelemetry: {
              learningMode: aatEval.learningControlMode,
              driftPsi: aatEval.driftPsi,
              ensembleScore: aatEval.ensembleScore,
              metaLabelProbPct: aatEval.metaLabelProbPct,
              croVetoed: aatEval.croVetoed,
              croVetoReason: aatEval.croVetoReason,
              selectedStrategyId: aatEval.selectedStrategyId,
              proposedAction: aatEval.proposedAction,
            },
          };
          continue;
        }

        if (isFvg) {
          const openPos = hasOpen ? agent.openPositions[existingIdx] : null;
          const fvgEval = evaluatePureFvgStrategy({
            bars: feed.bars,
            openPosition: openPos
              ? {
                  side: openPos.side,
                  entryPrice: openPos.entryPrice,
                  stopPrice: openPos.stopPrice,
                  unrealizedR: openPos.unrealizedR,
                  partialTaken: openPos.partialTaken,
                }
              : null,
          });

          let fvgActionName: ArenaActionName = "HOLD";
          let fvgDecisionNote = fvgEval.telemetry.reasonEn;
          const cbMult =
            agent.circuitBreaker === "DEFENSIVE" ? 0.35 : agent.circuitBreaker === "HALF_SIZE" ? 0.6 : 1.0;
          const fvgLeverage =
            agent.circuitBreaker === "DEFENSIVE"
              ? 1.0
              : Math.round(clamp(Math.min(2.0, this.config.maxLeverage * agent.genome.leverageCapRatio), 1.0, this.config.maxLeverage) * 100) / 100;
          const fvgRiskPct = Math.round(clamp(1.0 * agent.genome.riskMultiplier * cbMult, 0.25, 1.5) * 100) / 100;

          if (!hasOpen && canOpenMore && (fvgEval.action === "LONG" || fvgEval.action === "SHORT") && fvgEval.stopPrice !== null && fvgEval.takeProfitPrice !== null) {
            const side: ArenaTradeSide = fvgEval.action;
            const corrGroup = classifyCorrelationGroup(feed.symbol);
            const effSign = effectiveExposureSign(feed.symbol, side);
            let corrSizeMult = 1.0;
            let corrBlockedReason: string | null = null;
            if (this.config.correlationGuardEnabled) {
              let sameFactorCount = 0;
              let maxAbsCorrSame = 0;
              for (const openP of agent.openPositions) {
                const openGroup = openP.correlationGroup ?? classifyCorrelationGroup(openP.symbol);
                const openEffSign = effectiveExposureSign(openP.symbol, openP.side);
                if (openGroup === corrGroup && openEffSign === effSign && corrGroup !== "OTHER") {
                  sameFactorCount += 1;
                }
                const otherFeed = preparedList.find((x) => x.feed.symbol === openP.symbol);
                if (otherFeed) {
                  const rCorr = computeRollingPearsonCorr(prep.bars, otherFeed.prep.bars, 30);
                  const directionalCorr = rCorr * (openP.side === side ? 1 : -1);
                  if (directionalCorr > maxAbsCorrSame) maxAbsCorrSame = directionalCorr;
                }
              }
              if (sameFactorCount >= 2 || (corrGroup === "GOLD_SAFE_HAVEN" && sameFactorCount >= 1)) {
                corrBlockedReason = `Correlation guard blocked FVG ${side} ${feed.symbol} (${corrGroup} exposure cap).`;
              } else if (sameFactorCount === 1 || maxAbsCorrSame >= 0.72) {
                corrSizeMult = 0.5;
              }
            }

            if (corrBlockedReason) {
              agent.correlationBlockedCount = (agent.correlationBlockedCount ?? 0) + 1;
              agent.skippedLowQualityCount += 1;
              fvgDecisionNote = corrBlockedReason;
              fvgActionName = "HOLD";
            } else {
              const slipFactor = this.config.slippageBps / 10_000;
              const entryPx =
                side === "LONG"
                  ? lastBar.close * (1 + slipFactor)
                  : lastBar.close * (1 - slipFactor);
              const rawSlDist = Math.abs(entryPx - fvgEval.stopPrice);
              const slDist = Math.max(rawSlDist, entryPx * 0.0022);
              const stopPrice = side === "LONG" ? entryPx - slDist : entryPx + slDist;
              const rawTpDist = Math.abs(fvgEval.takeProfitPrice - entryPx);
              const tpDist = Math.max(rawTpDist, slDist * 1.5);
              const tpPrice = side === "LONG" ? entryPx + tpDist : entryPx - tpDist;
              const riskUsdTarget = agent.equityUsd * ((fvgRiskPct * corrSizeMult) / 100);
              const rawQty = riskUsdTarget / slDist;
              const maxMarginAvailable = agent.cashUsd * 0.85;
              const maxNotionalAllowed = maxMarginAvailable * fvgLeverage;
              const cappedNotional = Math.min(rawQty * entryPx, maxNotionalAllowed);

              if (cappedNotional >= Math.max(25, this.config.initialCapitalUsd * 0.015)) {
                const qty = cappedNotional / entryPx;
                const marginUsd = cappedNotional / fvgLeverage;
                const entryFee = cappedNotional * (this.config.takerFeeBps / 10_000);
                const liqPrice = computeLiquidationPrice(side, entryPx, fvgLeverage);
                const rr = Math.round((tpDist / slDist) * 100) / 100;

                agent.cashUsd = round2(Math.max(0, agent.cashUsd - marginUsd - entryFee));
                agent.totalFeesUsd = round2(agent.totalFeesUsd + entryFee);

                const tapped = fvgEval.telemetry.tappedZone;
                const entryPos: ArenaPosition = {
                  id: `ap_${agent.id}_${feed.symbol}_${Date.now()}_${Math.floor(Math.random() * 999)}`,
                  agentId: agent.id,
                  symbol: feed.symbol,
                  executionSymbol: feed.executionSymbol,
                  venueUsed: feed.venueUsed,
                  side,
                  status: "OPEN",
                  openedAtUtc: nowIso,
                  openedBarTime: lastBar.time,
                  closedAtUtc: null,
                  entryPrice: roundPrice(entryPx),
                  currentPrice: roundPrice(lastBar.close),
                  exitPrice: null,
                  quantity: Math.round(qty * 100000) / 100000,
                  notionalUsd: round2(cappedNotional),
                  marginUsd: round2(marginUsd),
                  leverage: fvgLeverage,
                  initialStopPrice: roundPrice(stopPrice),
                  stopPrice: roundPrice(stopPrice),
                  takeProfitPrice: roundPrice(tpPrice),
                  liquidationPrice: liqPrice,
                  riskUsd: round2(qty * slDist),
                  feesPaidUsd: round2(entryFee),
                  carryFeesUsd: 0,
                  lastCarryChargedMs: nowMs,
                  lastFundingRate8hPct: feed.micro?.fundingRate8hPct ?? null,
                  correlationGroup: corrGroup,
                  partialTaken: false,
                  trailingActive: false,
                  unrealizedPnlUsd: 0,
                  unrealizedR: 0,
                  realizedPnlUsd: round2(-entryFee),
                  realizedR: 0,
                  maxFavorableR: 0,
                  maxAdverseR: 0,
                  regimeAtEntry: prep.currentRegime,
                  sessionAtEntry: session,
                  entryConfidencePct: Math.round(fvgEval.confidence * 100),
                  entryRuinProbPct: Math.round((1 - fvgEval.confidence) * 40),
                  entryReason: tapped
                    ? `Pure FVG ${tapped.direction} [${tapped.bottom}–${tapped.top}] CE ${tapped.ce} · ${tapped.displacementRatio.toFixed(2)}x · ${rr}R`
                    : `Pure FVG ${side} · ${rr}R`,
                  exitReason: null,
                  entrySeqLastBar: [],
                  entryHidden: [],
                  entryActionIndex: side === "LONG" ? 2 : 4,
                  entryLogProb: 0,
                  entryExecParams: [0.5, 0.5, 0.5, 0.5],
                  barsHeld: 0,
                  lastUpdateBarTime: lastBar.time,
                };
                agent.openPositions.push(entryPos);
                this.refreshAgentEquity(agent);
                tradesOpened += 1;
                this.dirty = true;
                fvgActionName = side === "LONG" ? "OPEN_LONG_STD" : "OPEN_SHORT_STD";
                fvgDecisionNote = fvgEval.telemetry.reasonEn;
                this.emitEvent({
                  tsUtc: nowIso,
                  kind: "TRADE_OPEN",
                  severity: side === "LONG" ? "BULLISH" : "BEARISH",
                  agentId: agent.id,
                  agentName: agent.genome.name,
                  isChampion: agent.isChampion,
                  symbol: feed.symbol,
                  side,
                  titleEn: `${agent.isChampion ? "Champion " : ""}${agent.genome.name} opened ${side} ${feed.symbol}`,
                  titleFa: `${agent.isChampion ? "قهرمان " : ""}${agent.genome.nameFa}: ورود ${side === "LONG" ? "خرید" : "فروش"} ${feed.symbol}`,
                  bodyEn: `Pure FVG Entry ${roundPrice(entryPx)} · SL ${roundPrice(stopPrice)} · TP ${roundPrice(tpPrice)} (${rr}R, ${fvgLeverage}x).`,
                  bodyFa: `ورود اختصاصی FVG در ${roundPrice(entryPx)} · حد ضرر ${roundPrice(stopPrice)} · تارگت ${roundPrice(tpPrice)} (${rr}R).`,
                });
              } else {
                fvgActionName = "HOLD";
                fvgDecisionNote = "Insufficient free margin for FVG position allocation.";
              }
            }
          } else if (hasOpen && fvgEval.action === "CLOSE") {
            const seqZero = buildArenaSequenceTensor(prep, lastIdx, this.buildAccountContext(agent, feed.symbol));
            const closed = this.closePositionInternal({
              agent,
              posIndex: existingIdx,
              exitPriceRaw: lastBar.close,
              status: "CLOSED_MANUAL_AI",
              exitReason: fvgEval.telemetry.reasonEn,
              nowIso,
              currentSeq: seqZero,
              currentHidden: new Float32Array(32),
            });
            if (closed) {
              tradesClosed += 1;
              fvgActionName = "CLOSE_POSITION";
              fvgDecisionNote = fvgEval.telemetry.reasonEn;
            }
          } else if (hasOpen && fvgEval.action === "TRAIL_PARTIAL" && openPos && !openPos.partialTaken) {
            fvgActionName = "TRAIL_PARTIAL_TP";
            const closeQty = openPos.quantity * 0.5;
            const releaseMargin = openPos.marginUsd * 0.5;
            const exitFee = closeQty * lastBar.close * (this.config.takerFeeBps / 10_000);
            const partPnl =
              (openPos.side === "LONG"
                ? lastBar.close - openPos.entryPrice
                : openPos.entryPrice - lastBar.close) *
                closeQty -
              exitFee;
            openPos.quantity = Math.round((openPos.quantity - closeQty) * 100000) / 100000;
            openPos.marginUsd = round2(openPos.marginUsd - releaseMargin);
            openPos.notionalUsd = round2(openPos.quantity * lastBar.close);
            openPos.realizedPnlUsd = round2(openPos.realizedPnlUsd + partPnl);
            openPos.feesPaidUsd = round2(openPos.feesPaidUsd + exitFee);
            openPos.partialTaken = true;
            openPos.trailingActive = true;
            const newSl = fvgEval.stopPrice ?? openPos.entryPrice;
            if (
              (openPos.side === "LONG" && newSl > openPos.stopPrice) ||
              (openPos.side === "SHORT" && newSl < openPos.stopPrice)
            ) {
              openPos.stopPrice = roundPrice(newSl);
            }
            agent.cashUsd = round2(agent.cashUsd + releaseMargin + partPnl);
            agent.realizedPnlUsd = round2(agent.realizedPnlUsd + partPnl);
            agent.totalFeesUsd = round2(agent.totalFeesUsd + exitFee);
            this.dirty = true;
            this.refreshAgentEquity(agent);
            fvgDecisionNote = fvgEval.telemetry.reasonEn;
          }

          agent.lastInspection = {
            lastSymbol: feed.symbol,
            lastVenue: feed.venueUsed,
            lastBarTime: lastBar.time,
            lastAction: fvgActionName,
            actionProbs: ARENA_ACTION_NAMES.map((name) => ({
              action: name,
              probPct: name === fvgActionName ? Math.round(fvgEval.confidence * 1000) / 10 : 0,
              qMin: name === fvgActionName ? fvgEval.confidence : 0,
            })),
            learnedLeverage: fvgLeverage,
            learnedRiskPct: fvgRiskPct,
            learnedSlAtr: 0,
            learnedTpR: fvgEval.riskRewardRatio ?? 2.2,
            stateValue: fvgEval.confidence,
            ruinRiskPct: Math.round((1 - fvgEval.confidence) * 400) / 10,
            entropy: 0,
            temporalAttention: new Array(8).fill(0.125),
            topFeatures: [
              {
                index: 0,
                label: `Active Bull FVGs`,
                score: fvgEval.telemetry.activeBullishCount,
              },
              {
                index: 1,
                label: `Active Bear FVGs`,
                score: fvgEval.telemetry.activeBearishCount,
              },
              {
                index: 2,
                label: `Gap Displacement (x)`,
                score: fvgEval.telemetry.tappedZone?.displacementRatio ?? 0,
              },
              {
                index: 3,
                label: `FVG Gap Width (%)`,
                score: fvgEval.telemetry.tappedZone?.gapPct ?? 0,
              },
            ],
            lastDecisionNote: fvgDecisionNote,
            updatedAtUtc: nowIso,
            fvgTelemetry: fvgEval.telemetry,
          };
          continue;
        }

        if (isMirza) {
          const openPos = hasOpen ? agent.openPositions[existingIdx] : null;
          const mirzaCfg = { ...DEFAULT_MIRZA_BOT_CONFIG, accountBalanceUsd: agent.equityUsd };
          const zones = scanMirzaOrderBlocks(feed.bars, mirzaCfg);
          const readyZones = zones.filter((z) => z.lifecycle === "READY");
          const tappedZone =
            readyZones.find((z) => lastBar.low <= z.top && lastBar.high >= z.bottom) ?? null;

          let mirzaActionName: ArenaActionName = "HOLD";
          let mirzaDecisionNote =
            readyZones.length > 0
              ? `Mirza OB scanning ${readyZones.length} READY OB zone(s) on ${feed.symbol} — awaiting clean OB edge tap.`
              : `Mirza OB scanning ${zones.length} active OB(s) on ${feed.symbol} — waiting for 3rd-candle + CHoCH + IDM confirmation.`;

          const cbMult =
            agent.circuitBreaker === "DEFENSIVE" ? 0.35 : agent.circuitBreaker === "HALF_SIZE" ? 0.6 : 1.0;
          const mirzaLeverage =
            agent.circuitBreaker === "DEFENSIVE"
              ? 1.0
              : Math.round(clamp(Math.min(2.0, this.config.maxLeverage * agent.genome.leverageCapRatio), 1.0, this.config.maxLeverage) * 100) / 100;
          const mirzaRiskPct = Math.round(clamp(1.0 * agent.genome.riskMultiplier * cbMult, 0.25, 1.5) * 100) / 100;

          if (!hasOpen && canOpenMore && tappedZone) {
            const side: ArenaTradeSide = tappedZone.direction === "BULLISH" ? "LONG" : "SHORT";
            const corrGroup = classifyCorrelationGroup(feed.symbol);
            const effSign = effectiveExposureSign(feed.symbol, side);
            let corrSizeMult = 1.0;
            let corrBlockedReason: string | null = null;
            if (this.config.correlationGuardEnabled) {
              let sameFactorCount = 0;
              for (const openP of agent.openPositions) {
                const openGroup = openP.correlationGroup ?? classifyCorrelationGroup(openP.symbol);
                const openEffSign = effectiveExposureSign(openP.symbol, openP.side);
                if (openGroup === corrGroup && openEffSign === effSign && corrGroup !== "OTHER") {
                  sameFactorCount += 1;
                }
              }
              if (sameFactorCount >= 2 || (corrGroup === "GOLD_SAFE_HAVEN" && sameFactorCount >= 1)) {
                corrBlockedReason = `Correlation guard blocked Mirza ${side} ${feed.symbol} (${corrGroup} exposure cap).`;
              } else if (sameFactorCount === 1) {
                corrSizeMult = 0.5;
              }
            }

            if (corrBlockedReason) {
              agent.correlationBlockedCount = (agent.correlationBlockedCount ?? 0) + 1;
              agent.skippedLowQualityCount += 1;
              mirzaDecisionNote = corrBlockedReason;
            } else {
              const slipFactor = this.config.slippageBps / 10_000;
              const entryPx =
                side === "LONG" ? lastBar.close * (1 + slipFactor) : lastBar.close * (1 - slipFactor);
              const rawSlDist = Math.abs(entryPx - tappedZone.stopPrice);
              const slDist = Math.max(rawSlDist, entryPx * 0.0022);
              const stopPrice = side === "LONG" ? entryPx - slDist : entryPx + slDist;
              const tpDist = Math.max(Math.abs(tappedZone.tp1_5Price - entryPx), slDist * 1.5);
              const tpPrice = side === "LONG" ? entryPx + tpDist : entryPx - tpDist;
              const riskUsdTarget = agent.equityUsd * ((mirzaRiskPct * corrSizeMult) / 100);
              const rawQty = riskUsdTarget / slDist;
              const maxNotionalAllowed = agent.cashUsd * 0.85 * mirzaLeverage;
              const cappedNotional = Math.min(rawQty * entryPx, maxNotionalAllowed);

              if (cappedNotional >= Math.max(25, this.config.initialCapitalUsd * 0.015)) {
                const qty = cappedNotional / entryPx;
                const marginUsd = cappedNotional / mirzaLeverage;
                const entryFee = cappedNotional * (this.config.takerFeeBps / 10_000);
                const liqPrice = computeLiquidationPrice(side, entryPx, mirzaLeverage);
                const rr = Math.round((tpDist / slDist) * 100) / 100;

                agent.cashUsd = round2(Math.max(0, agent.cashUsd - marginUsd - entryFee));
                agent.totalFeesUsd = round2(agent.totalFeesUsd + entryFee);

                const entryPos: ArenaPosition = {
                  id: `ap_${agent.id}_${feed.symbol}_${Date.now()}_${Math.floor(Math.random() * 999)}`,
                  agentId: agent.id,
                  symbol: feed.symbol,
                  executionSymbol: feed.executionSymbol,
                  venueUsed: feed.venueUsed,
                  side,
                  status: "OPEN",
                  openedAtUtc: nowIso,
                  openedBarTime: lastBar.time,
                  closedAtUtc: null,
                  entryPrice: roundPrice(entryPx),
                  currentPrice: roundPrice(lastBar.close),
                  exitPrice: null,
                  quantity: Math.round(qty * 100000) / 100000,
                  notionalUsd: round2(cappedNotional),
                  marginUsd: round2(marginUsd),
                  leverage: mirzaLeverage,
                  initialStopPrice: roundPrice(stopPrice),
                  stopPrice: roundPrice(stopPrice),
                  takeProfitPrice: roundPrice(tpPrice),
                  liquidationPrice: liqPrice,
                  riskUsd: round2(qty * slDist),
                  feesPaidUsd: round2(entryFee),
                  carryFeesUsd: 0,
                  lastCarryChargedMs: nowMs,
                  lastFundingRate8hPct: feed.micro?.fundingRate8hPct ?? null,
                  correlationGroup: corrGroup,
                  partialTaken: false,
                  trailingActive: false,
                  unrealizedPnlUsd: 0,
                  unrealizedR: 0,
                  realizedPnlUsd: round2(-entryFee),
                  realizedR: 0,
                  maxFavorableR: 0,
                  maxAdverseR: 0,
                  regimeAtEntry: prep.currentRegime,
                  sessionAtEntry: session,
                  entryConfidencePct: Math.min(95, 55 + tappedZone.checksPassed * 10),
                  entryRuinProbPct: Math.max(10, 45 - tappedZone.checksPassed * 8),
                  entryReason: `Mirza OB ${tappedZone.direction} [${tappedZone.bottom}–${tappedZone.top}] · ${tappedZone.mode} · ${tappedZone.checksPassed}/4 · ${rr}R`,
                  exitReason: null,
                  entrySeqLastBar: [],
                  entryHidden: [],
                  entryActionIndex: side === "LONG" ? 2 : 4,
                  entryLogProb: 0,
                  entryExecParams: [0.5, 0.5, 0.5, 0.5],
                  barsHeld: 0,
                  lastUpdateBarTime: lastBar.time,
                };
                agent.openPositions.push(entryPos);
                this.refreshAgentEquity(agent);
                tradesOpened += 1;
                this.dirty = true;
                mirzaActionName = side === "LONG" ? "OPEN_LONG_STD" : "OPEN_SHORT_STD";
                mirzaDecisionNote = `Mirza OB opened ${side} ${feed.symbol} (${tappedZone.mode}, Half-Rule ${tappedZone.stopAdjustedByHalfRule ? "ON" : "Stage1"}, tp1.5).`;
                this.emitEvent({
                  tsUtc: nowIso,
                  kind: "TRADE_OPEN",
                  severity: side === "LONG" ? "BULLISH" : "BEARISH",
                  agentId: agent.id,
                  agentName: agent.genome.name,
                  isChampion: agent.isChampion,
                  symbol: feed.symbol,
                  side,
                  titleEn: `${agent.isChampion ? "Champion " : ""}${agent.genome.name} opened ${side} ${feed.symbol}`,
                  titleFa: `${agent.isChampion ? "قهرمان " : ""}${agent.genome.nameFa}: ورود ${side === "LONG" ? "خرید" : "فروش"} ${feed.symbol}`,
                  bodyEn: `Mirza OB Entry ${roundPrice(entryPx)} · SL ${roundPrice(stopPrice)} · TP ${roundPrice(tpPrice)} (${rr}R, ${mirzaLeverage}x).`,
                  bodyFa: `ورود بات میرزا در ${roundPrice(entryPx)} · حد ضرر ${roundPrice(stopPrice)} · تارگت ${roundPrice(tpPrice)} (${rr}R).`,
                });
              }
            }
          } else if (hasOpen && openPos && tappedZone) {
            const oppDir =
              (openPos.side === "LONG" && tappedZone.direction === "BEARISH") ||
              (openPos.side === "SHORT" && tappedZone.direction === "BULLISH");
            if (oppDir) {
              const seqZero = buildArenaSequenceTensor(prep, lastIdx, this.buildAccountContext(agent, feed.symbol));
              const closed = this.closePositionInternal({
                agent,
                posIndex: existingIdx,
                exitPriceRaw: lastBar.close,
                status: "CLOSED_MANUAL_AI",
                exitReason: `Opposing Mirza READY OB tapped (${tappedZone.direction}).`,
                nowIso,
                currentSeq: seqZero,
                currentHidden: new Float32Array(32),
              });
              if (closed) {
                tradesClosed += 1;
                mirzaActionName = "CLOSE_POSITION";
                mirzaDecisionNote = `Mirza exited ${feed.symbol} on opposing READY OB tap.`;
              }
            } else if (!openPos.partialTaken && openPos.unrealizedR >= 1.0) {
              // Move stop to breakeven at +1.0R
              openPos.trailingActive = true;
              openPos.stopPrice = roundPrice(openPos.entryPrice);
              mirzaActionName = "TRAIL_PARTIAL_TP";
              mirzaDecisionNote = `Mirza moved SL to breakeven at +${openPos.unrealizedR.toFixed(2)}R.`;
              this.dirty = true;
            }
          }

          const conf = tappedZone ? Math.min(0.95, 0.55 + tappedZone.checksPassed * 0.1) : readyZones.length > 0 ? 0.6 : 0.35;
          agent.lastInspection = {
            lastSymbol: feed.symbol,
            lastVenue: feed.venueUsed,
            lastBarTime: lastBar.time,
            lastAction: mirzaActionName,
            actionProbs: ARENA_ACTION_NAMES.map((name) => ({
              action: name,
              probPct: name === mirzaActionName ? Math.round(conf * 1000) / 10 : 0,
              qMin: name === mirzaActionName ? conf : 0,
            })),
            learnedLeverage: mirzaLeverage,
            learnedRiskPct: mirzaRiskPct,
            learnedSlAtr: 0,
            learnedTpR: 1.5,
            stateValue: conf,
            ruinRiskPct: Math.round((1 - conf) * 400) / 10,
            entropy: 0,
            temporalAttention: new Array(8).fill(0.125),
            topFeatures: [
              { index: 0, label: `Mirza READY OBs: ${readyZones.length}`, score: Math.min(1, readyZones.length * 0.3) },
              { index: 1, label: `Active OBs: ${zones.length}`, score: Math.min(1, zones.length * 0.15) },
              { index: 2, label: tappedZone ? `Checks ${tappedZone.checksPassed}/4 (${tappedZone.mode})` : "Awaiting OB Tap", score: conf },
            ],
            lastDecisionNote: mirzaDecisionNote,
            updatedAtUtc: nowIso,
          };
          continue;
        }

        if (isApex && brain) {
          const openPos = hasOpen ? agent.openPositions[existingIdx] : null;
          const apexValidMask: boolean[] = [
            true,
            canOpenMore,
            canOpenMore,
            canOpenMore,
            canOpenMore,
            hasOpen,
            hasOpen,
          ];
          const seqTensor = buildArenaSequenceTensor(prep, lastIdx, this.buildAccountContext(agent, feed.symbol));
          const brainOut = brain.decide({
            seqFlat: seqTensor,
            validMask: apexValidMask,
            temperature: 0.9,
            stochastic: params.stochastic !== false,
            commitHidden: true,
          });

          const apexEval = evaluateApexFearlessStrategy({
            symbol: feed.symbol,
            bars: feed.bars,
            atr,
            session,
            regime: prep.currentRegime,
            equityUsd: agent.equityUsd,
            circuitBreaker: agent.circuitBreaker,
            brainOut,
            ledger: agent.mistakeMemory ?? [],
            mistakesPreventedTotal: agent.mistakesPreventedCount ?? 0,
            openPosition: openPos
              ? {
                  side: openPos.side,
                  entryPrice: openPos.entryPrice,
                  stopPrice: openPos.stopPrice,
                  initialStopPrice: openPos.initialStopPrice,
                  unrealizedR: openPos.unrealizedR,
                  maxFavorableR: openPos.maxFavorableR,
                  partialTaken: openPos.partialTaken,
                }
              : null,
          });

          let apexActionName: ArenaActionName = "HOLD";
          let apexDecisionNote = apexEval.telemetry.reasonEn;

          if (apexEval.blockedByMistakeMemory) {
            agent.mistakesPreventedCount = (agent.mistakesPreventedCount ?? 0) + 1;
            agent.skippedLowQualityCount += 1;
            if (apexEval.blockedPatternKey && agent.mistakeMemory) {
              const pat = agent.mistakeMemory.find((m) => m.key === apexEval.blockedPatternKey);
              if (pat) pat.blockedCount += 1;
            }
            this.dirty = true;
          } else if (
            !hasOpen &&
            canOpenMore &&
            (apexEval.action === "LONG" || apexEval.action === "SHORT") &&
            apexEval.stopPrice !== null &&
            apexEval.takeProfitPrice !== null
          ) {
            const side: ArenaTradeSide = apexEval.action;
            const corrGroup = classifyCorrelationGroup(feed.symbol);
            const effSign = effectiveExposureSign(feed.symbol, side);
            let corrSizeMult = 1.0;
            let corrBlockedReason: string | null = null;

            if (this.config.correlationGuardEnabled) {
              let sameFactorCount = 0;
              for (const openP of agent.openPositions) {
                const openGroup = openP.correlationGroup ?? classifyCorrelationGroup(openP.symbol);
                const openEffSign = effectiveExposureSign(openP.symbol, openP.side);
                if (openGroup === corrGroup && openEffSign === effSign && corrGroup !== "OTHER") {
                  sameFactorCount += 1;
                }
              }
              if (sameFactorCount >= 2 || (corrGroup === "GOLD_SAFE_HAVEN" && sameFactorCount >= 1)) {
                corrBlockedReason = `Correlation guard blocked Apex ${side} ${feed.symbol} (${corrGroup} cap).`;
              } else if (sameFactorCount === 1) {
                corrSizeMult = 0.65;
              }
            }

            if (corrBlockedReason) {
              agent.correlationBlockedCount = (agent.correlationBlockedCount ?? 0) + 1;
              agent.skippedLowQualityCount += 1;
              apexDecisionNote = corrBlockedReason;
            } else {
              const slipFactor = this.config.slippageBps / 10_000;
              const entryPx =
                side === "LONG" ? lastBar.close * (1 + slipFactor) : lastBar.close * (1 - slipFactor);
              const slDist = Math.max(Math.abs(entryPx - apexEval.stopPrice), entryPx * 0.0025);
              const stopPrice = side === "LONG" ? entryPx - slDist : entryPx + slDist;
              const rr = apexEval.riskRewardRatio ?? 2.4;
              const tpPrice = side === "LONG" ? entryPx + slDist * rr : entryPx - slDist * rr;
              const riskUsdTarget = agent.equityUsd * ((apexEval.riskPct * corrSizeMult) / 100);
              const rawQty = riskUsdTarget / slDist;
              const maxNotionalAllowed = agent.cashUsd * 0.9 * apexEval.leverage;
              const cappedNotional = Math.min(rawQty * entryPx, maxNotionalAllowed);

              if (cappedNotional >= Math.max(25, this.config.initialCapitalUsd * 0.015)) {
                const qty = cappedNotional / entryPx;
                const marginUsd = cappedNotional / apexEval.leverage;
                const entryFee = cappedNotional * (this.config.takerFeeBps / 10_000);
                const liqPrice = computeLiquidationPrice(side, entryPx, apexEval.leverage);
                const actionIdx: ArenaActionIndex = side === "LONG" ? 2 : 4;

                agent.cashUsd = round2(Math.max(0, agent.cashUsd - marginUsd - entryFee));
                agent.totalFeesUsd = round2(agent.totalFeesUsd + entryFee);

                const entryPos: ArenaPosition = {
                  id: `ap_${agent.id}_${feed.symbol}_${Date.now()}_${Math.floor(Math.random() * 999)}`,
                  agentId: agent.id,
                  symbol: feed.symbol,
                  executionSymbol: feed.executionSymbol,
                  venueUsed: feed.venueUsed,
                  side,
                  status: "OPEN",
                  openedAtUtc: nowIso,
                  openedBarTime: lastBar.time,
                  closedAtUtc: null,
                  entryPrice: roundPrice(entryPx),
                  currentPrice: roundPrice(lastBar.close),
                  exitPrice: null,
                  quantity: Math.round(qty * 100000) / 100000,
                  notionalUsd: round2(cappedNotional),
                  marginUsd: round2(marginUsd),
                  leverage: apexEval.leverage,
                  initialStopPrice: roundPrice(stopPrice),
                  stopPrice: roundPrice(stopPrice),
                  takeProfitPrice: roundPrice(tpPrice),
                  liquidationPrice: liqPrice,
                  riskUsd: round2(qty * slDist),
                  feesPaidUsd: round2(entryFee),
                  carryFeesUsd: 0,
                  lastCarryChargedMs: nowMs,
                  lastFundingRate8hPct: feed.micro?.fundingRate8hPct ?? null,
                  correlationGroup: corrGroup,
                  partialTaken: false,
                  trailingActive: false,
                  unrealizedPnlUsd: 0,
                  unrealizedR: 0,
                  realizedPnlUsd: round2(-entryFee),
                  realizedR: 0,
                  maxFavorableR: 0,
                  maxAdverseR: 0,
                  regimeAtEntry: prep.currentRegime,
                  sessionAtEntry: session,
                  entryConfidencePct: Math.round(apexEval.convictionScorePct * 10) / 10,
                  entryRuinProbPct: Math.round(brainOut.ruinProb * 1000) / 10,
                  entryReason: apexEval.telemetry.reasonEn,
                  exitReason: null,
                  entrySeqLastBar: Array.from(seqTensor.slice(seqTensor.length - 40)),
                  entryHidden: Array.from(brainOut.nextHidden),
                  entryActionIndex: actionIdx,
                  entryLogProb: brainOut.actionLogProb,
                  entryExecParams: brainOut.execParamsRaw,
                  barsHeld: 0,
                  lastUpdateBarTime: lastBar.time,
                  setupTag: apexEval.setupTag !== "SCANNING" ? apexEval.setupTag : "FVG_NEURAL",
                  patternKey: apexEval.patternKey ?? undefined,
                };
                agent.openPositions.push(entryPos);
                apexActionName = side === "LONG" ? "OPEN_LONG_STD" : "OPEN_SHORT_STD";
                tradesOpened += 1;
                this.dirty = true;
                this.refreshAgentEquity(agent);

                this.emitEvent({
                  tsUtc: nowIso,
                  kind: "TRADE_OPEN",
                  severity: side === "LONG" ? "BULLISH" : "BEARISH",
                  agentId: agent.id,
                  agentName: agent.genome.name,
                  isChampion: agent.isChampion,
                  symbol: feed.symbol,
                  side,
                  titleEn: `${agent.genome.name} opened ${side} ${feed.symbol} (${apexEval.leverage}x · ${apexEval.riskPct}%)`,
                  titleFa: `${agent.genome.nameFa} معامله ${side === "LONG" ? "خرید" : "فروش"} ${feed.symbol} باز کرد (${apexEval.leverage}x · ${apexEval.riskPct}٪)`,
                  bodyEn: apexEval.telemetry.reasonEn,
                  bodyFa: apexEval.telemetry.reasonFa,
                });
              }
            }
          } else if (hasOpen && openPos && apexEval.action === "CLOSE") {
            apexActionName = "CLOSE_POSITION";
            const closed = this.closePositionInternal({
              agent,
              posIndex: existingIdx,
              exitPriceRaw: lastBar.close,
              status: "CLOSED_MANUAL_AI",
              exitReason: apexEval.telemetry.reasonEn,
              nowIso,
              currentSeq: seqTensor,
              currentHidden: brainOut.nextHidden,
            });
            if (closed) {
              tradesClosed += 1;
              this.dirty = true;
            }
          } else if (hasOpen && openPos && apexEval.action === "TRAIL_PARTIAL" && !openPos.partialTaken) {
            apexActionName = "TRAIL_PARTIAL_TP";
            const closeQty = openPos.quantity * 0.4;
            const releaseMargin = openPos.marginUsd * 0.4;
            const exitNotional = closeQty * lastBar.close;
            const exitFee = exitNotional * (this.config.takerFeeBps / 10_000);
            const partPnl =
              (openPos.side === "LONG"
                ? lastBar.close - openPos.entryPrice
                : openPos.entryPrice - lastBar.close) *
                closeQty -
              exitFee;
            openPos.quantity = Math.round((openPos.quantity - closeQty) * 100000) / 100000;
            openPos.marginUsd = round2(openPos.marginUsd - releaseMargin);
            openPos.notionalUsd = round2(openPos.quantity * lastBar.close);
            openPos.realizedPnlUsd = round2(openPos.realizedPnlUsd + partPnl);
            openPos.feesPaidUsd = round2(openPos.feesPaidUsd + exitFee);
            openPos.partialTaken = true;
            openPos.trailingActive = true;
            const newSl = apexEval.stopPrice ?? openPos.entryPrice;
            if (
              (openPos.side === "LONG" && newSl > openPos.stopPrice) ||
              (openPos.side === "SHORT" && newSl < openPos.stopPrice)
            ) {
              openPos.stopPrice = roundPrice(newSl);
            }
            agent.cashUsd = round2(agent.cashUsd + releaseMargin + partPnl);
            agent.realizedPnlUsd = round2(agent.realizedPnlUsd + partPnl);
            agent.totalFeesUsd = round2(agent.totalFeesUsd + exitFee);
            this.dirty = true;
            this.refreshAgentEquity(agent);
          } else if (hasOpen && openPos && apexEval.stopPrice !== null) {
            if (
              (openPos.side === "LONG" && apexEval.stopPrice > openPos.stopPrice) ||
              (openPos.side === "SHORT" && apexEval.stopPrice < openPos.stopPrice)
            ) {
              openPos.stopPrice = roundPrice(apexEval.stopPrice);
              openPos.trailingActive = true;
              this.dirty = true;
            }
          }

          agent.lastInspection = {
            lastSymbol: feed.symbol,
            lastVenue: feed.venueUsed,
            lastBarTime: lastBar.time,
            lastAction: apexActionName,
            actionProbs: ARENA_ACTION_NAMES.map((name, idx) => ({
              action: name,
              probPct: Math.round((brainOut.actionProbs[idx] ?? 0) * 1000) / 10,
              qMin: Math.round((brainOut.qMin[idx] ?? 0) * 1000) / 1000,
            })),
            learnedLeverage: apexEval.leverage,
            learnedRiskPct: apexEval.riskPct,
            learnedSlAtr: 1.25,
            learnedTpR: apexEval.riskRewardRatio ?? 2.4,
            stateValue: Math.round(brainOut.stateValue * 1000) / 1000,
            ruinRiskPct: Math.round(brainOut.ruinProb * 1000) / 10,
            entropy: Math.round(brainOut.entropy * 1000) / 1000,
            temporalAttention: Array.from(brainOut.temporalAttention).map((v) => Math.round(v * 1000) / 1000),
            topFeatures: [
              { index: 0, label: `Conviction (${apexEval.setupTag})`, score: apexEval.convictionScorePct / 100 },
              { index: 1, label: `FVG: ${apexEval.telemetry.fvgSignal} · OB: ${apexEval.telemetry.obGrabSignal}`, score: apexEval.telemetry.fvgSignal !== "NONE" || apexEval.telemetry.obGrabSignal !== "NONE" ? 0.9 : 0.2 },
              { index: 2, label: `Neural: ${apexEval.telemetry.neuralBias} (${apexEval.telemetry.neuralConfidencePct}%)`, score: apexEval.telemetry.neuralConfidencePct / 100 },
              { index: 3, label: `Mistakes Blocked: ${agent.mistakesPreventedCount ?? 0}`, score: Math.min(1, (agent.mistakesPreventedCount ?? 0) * 0.2) },
            ],
            lastDecisionNote: apexDecisionNote,
            updatedAtUtc: nowIso,
            apexTelemetry: {
              ...apexEval.telemetry,
              mistakesPreventedTotal: agent.mistakesPreventedCount ?? apexEval.telemetry.mistakesPreventedTotal,
            },
          };
          continue;
        }

        if (!brain) continue;
        // Action Masking enforces valid real-world transitions
        const validMask: boolean[] = [
          true, // 0: HOLD
          canOpenMore, // 1: OPEN_LONG_SMALL
          canOpenMore && agent.circuitBreaker !== "DEFENSIVE", // 2: OPEN_LONG_STD
          canOpenMore, // 3: OPEN_SHORT_SMALL
          canOpenMore && agent.circuitBreaker !== "DEFENSIVE", // 4: OPEN_SHORT_STD
          hasOpen, // 5: TRAIL_PARTIAL_TP
          hasOpen, // 6: CLOSE_POSITION
        ];

        const seqTensor = buildArenaSequenceTensor(prep, lastIdx, this.buildAccountContext(agent, feed.symbol));
        const decision = brain.decide({
          seqFlat: seqTensor,
          validMask,
          temperature: agent.status === "DEFENSIVE" ? 0.65 : 1.0,
          stochastic: params.stochastic !== false,
          commitHidden: true,
        });

        const decoded = decodeExecutionParams(
          decision.execParamsRaw,
          this.config,
          agent.genome,
          agent.circuitBreaker,
          decision.chosenAction === 1 || decision.chosenAction === 3
        );

        let decisionNote = "Observing real market structure & preserving capital.";
        const chosenName = ARENA_ACTION_NAMES[decision.chosenAction];
        const chosenProb = decision.actionProbs[decision.chosenAction] ?? 0;

        // Execute selected action (Ruin-Risk Head acts as non-blocking advisory + soft risk scaler)
        if (decision.chosenAction >= 1 && decision.chosenAction <= 4) {
          const ruinAdvisoryTriggered = decision.ruinProb > agent.genome.ruinVetoThreshold;
          const ruinRiskScale = ruinAdvisoryTriggered ? 0.7 : 1.0;
          if (ruinAdvisoryTriggered) {
            decoded.riskPct = Math.max(0.25, Math.round(decoded.riskPct * ruinRiskScale * 100) / 100);
            decisionNote = `Risk advisory: elevated ruin estimate (${Math.round(decision.ruinProb * 100)}%) — entered with scaled risk.`;
          }
          if (chosenProb < agent.genome.minActionConfidence && params.stochastic === false) {
            agent.skippedLowQualityCount += 1;
            decisionNote = `Skipped — actor confidence ${Math.round(chosenProb * 100)}% below threshold.`;
          } else if (prep.lowLiqChop && agent.genome.styleTag === "GUARDIAN") {
            agent.skippedLowQualityCount += 1;
            decisionNote = "Guardian skipped entry during low-liquidity chop.";
          } else {
            const side: ArenaTradeSide = decision.chosenAction <= 2 ? "LONG" : "SHORT";
            const corrGroup = classifyCorrelationGroup(feed.symbol);
            const effSign = effectiveExposureSign(feed.symbol, side);

            // Real-Data Portfolio Correlation Guard
            let corrSizeMult = 1.0;
            let corrBlockedReason: string | null = null;
            if (this.config.correlationGuardEnabled) {
              let sameFactorCount = 0;
              let maxAbsCorrSame = 0;
              for (const openP of agent.openPositions) {
                const openGroup = openP.correlationGroup ?? classifyCorrelationGroup(openP.symbol);
                const openEffSign = effectiveExposureSign(openP.symbol, openP.side);
                if (openGroup === corrGroup && openEffSign === effSign && corrGroup !== "OTHER") {
                  sameFactorCount += 1;
                }
                const otherFeed = preparedList.find((x) => x.feed.symbol === openP.symbol);
                if (otherFeed) {
                  const rCorr = computeRollingPearsonCorr(prep.bars, otherFeed.prep.bars, 30);
                  const directionalCorr = rCorr * (openP.side === side ? 1 : -1);
                  if (directionalCorr > maxAbsCorrSame) maxAbsCorrSame = directionalCorr;
                }
              }
              if (sameFactorCount >= 2 || (corrGroup === "GOLD_SAFE_HAVEN" && sameFactorCount >= 1)) {
                corrBlockedReason = `Correlation guard blocked ${side} ${feed.symbol} (${corrGroup} exposure cap).`;
              } else if (sameFactorCount === 1 || maxAbsCorrSame >= 0.72) {
                corrSizeMult = 0.5;
              }
            }

            if (corrBlockedReason) {
              agent.correlationBlockedCount = (agent.correlationBlockedCount ?? 0) + 1;
              agent.skippedLowQualityCount += 1;
              decisionNote = corrBlockedReason;
            } else {
              const slipFactor = this.config.slippageBps / 10_000;
              const entryPx =
                side === "LONG"
                  ? lastBar.close * (1 + slipFactor)
                  : lastBar.close * (1 - slipFactor);
              const slDist = Math.max(atr * decoded.slAtrMult, entryPx * 0.0022);
              const riskUsdTarget = agent.equityUsd * ((decoded.riskPct * corrSizeMult) / 100);
              const rawQty = riskUsdTarget / slDist;
              const maxMarginAvailable = agent.cashUsd * 0.85;
              const maxNotionalAllowed = maxMarginAvailable * decoded.leverage;
              const cappedNotional = Math.min(rawQty * entryPx, maxNotionalAllowed);

              if (cappedNotional >= Math.max(25, this.config.initialCapitalUsd * 0.015)) {
                const qty = cappedNotional / entryPx;
                const marginUsd = cappedNotional / decoded.leverage;
                const entryFee = cappedNotional * (this.config.takerFeeBps / 10_000);
                const stopPrice =
                  side === "LONG" ? entryPx - slDist : entryPx + slDist;
                const tpPrice =
                  side === "LONG"
                    ? entryPx + slDist * decoded.tpRMult
                    : entryPx - slDist * decoded.tpRMult;
                const liqPrice = computeLiquidationPrice(side, entryPx, decoded.leverage);

                agent.cashUsd = round2(Math.max(0, agent.cashUsd - marginUsd - entryFee));
                agent.totalFeesUsd = round2(agent.totalFeesUsd + entryFee);

                const lastBarFeatOffset = seqTensor.length - 40;
                const entryPos: ArenaPosition = {
                  id: `ap_${agent.id}_${feed.symbol}_${Date.now()}_${Math.floor(Math.random() * 999)}`,
                  agentId: agent.id,
                  symbol: feed.symbol,
                  executionSymbol: feed.executionSymbol,
                  venueUsed: feed.venueUsed,
                  side,
                  status: "OPEN",
                  openedAtUtc: nowIso,
                  openedBarTime: lastBar.time,
                  closedAtUtc: null,
                  entryPrice: roundPrice(entryPx),
                  currentPrice: roundPrice(lastBar.close),
                  exitPrice: null,
                  quantity: Math.round(qty * 100000) / 100000,
                  notionalUsd: round2(cappedNotional),
                  marginUsd: round2(marginUsd),
                  leverage: decoded.leverage,
                  initialStopPrice: roundPrice(stopPrice),
                  stopPrice: roundPrice(stopPrice),
                  takeProfitPrice: roundPrice(tpPrice),
                  liquidationPrice: liqPrice,
                  riskUsd: round2(qty * slDist),
                  feesPaidUsd: round2(entryFee),
                  carryFeesUsd: 0,
                  lastCarryChargedMs: nowMs,
                  lastFundingRate8hPct: feed.micro?.fundingRate8hPct ?? null,
                  correlationGroup: corrGroup,
                  partialTaken: false,
                  trailingActive: false,
                  unrealizedPnlUsd: 0,
                  unrealizedR: 0,
                  realizedPnlUsd: round2(-entryFee),
                  realizedR: 0,
                  maxFavorableR: 0,
                  maxAdverseR: 0,
                  regimeAtEntry: prep.currentRegime,
                  sessionAtEntry: session,
                  entryConfidencePct: Math.round(chosenProb * 100),
                  entryRuinProbPct: Math.round(decision.ruinProb * 100),
                  entryReason: `${chosenName} · ${prep.currentRegime} · ${session} · ${decoded.leverage}x · SL ${decoded.slAtrMult} ATR${corrSizeMult < 1 ? " · Corr 50%" : ""}`,
                  exitReason: null,
                  entrySeqLastBar: Array.from(seqTensor.slice(lastBarFeatOffset)),
                  entryHidden: Array.from(brain.hiddenState),
                  entryActionIndex: decision.chosenAction,
                  entryLogProb: decision.actionLogProb,
                  entryExecParams: decision.execParamsRaw,
                  barsHeld: 0,
                  lastUpdateBarTime: lastBar.time,
                };
                agent.openPositions.push(entryPos);
                this.refreshAgentEquity(agent);
                tradesOpened += 1;
                this.dirty = true;
                decisionNote = `Opened ${side} ${feed.symbol} (${decoded.leverage}x, ${round2(decoded.riskPct * corrSizeMult)}% risk, TP ${decoded.tpRMult}R)${corrSizeMult < 1 ? " [Corr-throttled]" : ""}.`;

                this.emitEvent({
                  tsUtc: nowIso,
                  kind: "TRADE_OPEN",
                  severity: side === "LONG" ? "BULLISH" : "BEARISH",
                  agentId: agent.id,
                  agentName: agent.genome.name,
                  isChampion: agent.isChampion,
                  symbol: feed.symbol,
                  side,
                  titleEn: `${agent.isChampion ? "Champion " : ""}${agent.genome.name} opened ${side} ${feed.symbol}`,
                  titleFa: `${agent.isChampion ? "قهرمان " : ""}${agent.genome.nameFa}: ورود ${side} روی ${feed.symbol}`,
                  bodyEn: `Entry ${roundPrice(entryPx)} · SL ${roundPrice(stopPrice)} · TP ${roundPrice(tpPrice)} · ${decoded.leverage}x (${corrGroup}${corrSizeMult < 1 ? ", 50% corr cap" : ""}).`,
                  bodyFa: `ورود ${roundPrice(entryPx)} · حد ضرر ${roundPrice(stopPrice)} · تارگت ${roundPrice(tpPrice)} · اهرم ${decoded.leverage}x.`,
                });
              } else {
                decisionNote = "Insufficient free margin after safety reserve.";
              }
            }
          }
        } else if (decision.chosenAction === 5 && hasOpen) {
          const pos = agent.openPositions[existingIdx];
          if (!pos.partialTaken && pos.unrealizedR >= 0.65) {
            // Take 50% partial profit & shift SL to breakeven
            const closeQty = pos.quantity * 0.5;
            const releaseMargin = pos.marginUsd * 0.5;
            const exitFee = closeQty * lastBar.close * (this.config.takerFeeBps / 10_000);
            const partPnl =
              (pos.side === "LONG"
                ? lastBar.close - pos.entryPrice
                : pos.entryPrice - lastBar.close) *
                closeQty -
              exitFee;
            pos.quantity = Math.round((pos.quantity - closeQty) * 100000) / 100000;
            pos.marginUsd = round2(pos.marginUsd - releaseMargin);
            pos.notionalUsd = round2(pos.quantity * lastBar.close);
            pos.realizedPnlUsd = round2(pos.realizedPnlUsd + partPnl);
            pos.feesPaidUsd = round2(pos.feesPaidUsd + exitFee);
            pos.partialTaken = true;
            pos.trailingActive = true;
            pos.stopPrice = roundPrice(pos.entryPrice);
            agent.cashUsd = round2(agent.cashUsd + releaseMargin + partPnl);
            agent.realizedPnlUsd = round2(agent.realizedPnlUsd + partPnl);
            agent.totalFeesUsd = round2(agent.totalFeesUsd + exitFee);
            this.dirty = true;
            decisionNote = `Partial 50% TP booked on ${feed.symbol} & stop moved to breakeven.`;
          } else {
            // Tighten stop modestly using ATR
            const tighten =
              pos.side === "LONG"
                ? lastBar.close - atr * 1.15
                : lastBar.close + atr * 1.15;
            if (
              (pos.side === "LONG" && tighten > pos.stopPrice) ||
              (pos.side === "SHORT" && tighten < pos.stopPrice)
            ) {
              pos.stopPrice = roundPrice(tighten);
              pos.trailingActive = true;
              this.dirty = true;
              decisionNote = `Tightened dynamic trailing stop on ${feed.symbol}.`;
            } else {
              decisionNote = `Keeping protective stop on ${feed.symbol}.`;
            }
          }
          this.refreshAgentEquity(agent);
        } else if (decision.chosenAction === 6 && hasOpen) {
          const closed = this.closePositionInternal({
            agent,
            posIndex: existingIdx,
            exitPriceRaw: lastBar.close,
            status: "CLOSED_MANUAL_AI",
            exitReason: "Neural policy exited position proactively on real bar",
            nowIso,
            currentSeq: seqTensor,
            currentHidden: brain.hiddenState,
          });
          if (closed) {
            tradesClosed += 1;
            decisionNote = `Closed ${feed.symbol} proactively (AI risk management).`;
          }
        }

        agent.lastInspection = {
          lastSymbol: feed.symbol,
          lastVenue: feed.venueUsed,
          lastBarTime: lastBar.time,
          lastAction: chosenName,
          actionProbs: ARENA_ACTION_NAMES.map((name, idx) => ({
            action: name,
            probPct: Math.round((decision.actionProbs[idx] ?? 0) * 1000) / 10,
            qMin: decision.qMin[idx] ?? 0,
          })),
          learnedLeverage: decoded.leverage,
          learnedRiskPct: decoded.riskPct,
          learnedSlAtr: decoded.slAtrMult,
          learnedTpR: decoded.tpRMult,
          stateValue: decision.stateValue,
          ruinRiskPct: Math.round(decision.ruinProb * 1000) / 10,
          entropy: decision.entropy,
          temporalAttention: decision.temporalAttention,
          topFeatures: decision.topFeatureIndices,
          lastDecisionNote: decisionNote,
          updatedAtUtc: nowIso,
        };
      }
    }

    // Step 3: Online Micro-Batch PPO-AdamW Training (4 RL agents only; AAT uses its own online MLP/SGD)
    if (this.replay.size >= 12) {
      let sumPL = 0;
      let sumCL = 0;
      let sumRL = 0;
      let sumEnt = 0;
      let sumRew = 0;
      let trainedRlCount = 0;
      for (let i = 0; i < this.agents.length; i++) {
        const agent = this.agents[i];
        if (agent.status === "BANKRUPT" || isRuleBasedArenaAgent(agent.id)) continue;
        const brain = this.brains.get(agent.id);
        if (!brain) continue;
        const { indices, samples } = this.replay.sample(
          12,
          this.totalTicks * 97 + i * 31 + this.generation * 13
        );
        const res = brain.trainMicroBatch(samples, {
          lr: 0.001,
          entropyCoef: agent.genome.entropyCoef,
          polyakTau: 0.02,
        });
        this.replay.updatePriorities(indices, res.updatedPriorities);
        agent.trainMetrics = res.metrics;
        sumPL += res.metrics.policyLoss;
        sumCL += res.metrics.criticLoss;
        sumRL += res.metrics.ruinLoss;
        sumEnt += res.metrics.entropy;
        sumRew += agent.lastReward;
        trainedRlCount += 1;
      }
      const activeCount = Math.max(1, trainedRlCount);
      this.lossHistory.push({
        step: this.totalTicks,
        policyLoss: Math.round((sumPL / activeCount) * 10000) / 10000,
        criticLoss: Math.round((sumCL / activeCount) * 10000) / 10000,
        ruinLoss: Math.round((sumRL / activeCount) * 10000) / 10000,
        entropy: Math.round((sumEnt / activeCount) * 1000) / 1000,
        avgReward: Math.round((sumRew / activeCount) * 1000) / 1000,
      });
      if (this.lossHistory.length > MAX_LOSS_HISTORY) this.lossHistory.shift();
    }

    // Step 4: Rank Champion & Record Equity Curve Point
    this.agents.forEach((a) => this.refreshAgentEquity(a));
    const ranked = [...this.agents].sort((a, b) => b.fitnessScore - a.fitnessScore);
    if (ranked[0]) {
      this.championId = ranked[0].id;
      for (const a of this.agents) a.isChampion = a.id === this.championId;
    }

    const eqMap: Record<string, number> = {};
    for (const a of this.agents) eqMap[a.id] = a.equityUsd;
    this.equityCurve.push({
      ts: nowIso,
      tick: this.totalTicks,
      generation: this.generation,
      equities: eqMap,
      championDrawdownPct: ranked[0]?.drawdownPct ?? 0,
    });
    if (this.equityCurve.length > MAX_EQUITY_POINTS) this.equityCurve.shift();

    // Step 5: Automatic Evolutionary Survival Check (Bankruptcy or Generation Cycle Complete)
    const bankruptCount = this.agents.filter((a) => a.status === "BANKRUPT").length;
    const avgTrades =
      this.agents.reduce((s, a) => s + a.totalTrades, 0) / Math.max(1, this.agents.length);
    if (bankruptCount >= 2 || avgTrades >= this.config.generationMaxTrades) {
      this.evolveGeneration(bankruptCount >= 2 ? "BANKRUPTCY" : "CYCLE_COMPLETE", nowIso);
      evolved = true;
    }

    this.lastTickDurationMs = Date.now() - startMs;
    return { tradesOpened, tradesClosed, evolved, durationMs: this.lastTickDurationMs };
  }

  /**
   * Real-History Walk-Forward Warm-Start (ZERO synthetic data):
   * Walks chronologically through real historical candles from Binance/Yahoo so agents
   * experience real drawdowns, trends, chop, and fees before trading live.
   */
  public warmStartFromRealHistory(feeds: RealMarketFeedInput[], maxStepsPerFeed = 90): {
    barsProcessed: number;
    transitionsLearned: number;
  } {
    let barsProcessed = 0;
    let transitionsBefore = this.replay.size;

    for (const feed of feeds) {
      if (feed.bars.length < 100) continue;
      const prep = prepareRealMarketSeries(feed.executionSymbol, feed.bars, feed.micro);
      const n = prep.bars.length;
      const stride = Math.max(1, Math.floor((n - 70) / maxStepsPerFeed));
      const startIdx = Math.max(60, n - 1 - maxStepsPerFeed * stride - 12);

      const rlAgents = this.agents.filter((a) => !isRuleBasedArenaAgent(a.id) && this.brains.has(a.id));
      for (let idx = startIdx; idx < n - 10; idx += stride) {
        const entryBar = prep.bars[idx];
        const atr = Math.max(entryBar.close * 0.0008, prep.indicators.atr14[idx] ?? entryBar.close * 0.005);
        barsProcessed += 1;

        if (rlAgents.length === 0) continue;
        const agent = rlAgents[barsProcessed % rlAgents.length];
        const brain = this.brains.get(agent.id);
        if (!brain) continue;

        const neutralAcct: AccountPsychologyContext = {
          cashRatio: 1,
          marginUtilRatio: 0,
          drawdownRatio: 0,
          openPosSigned: 0,
          consecutiveLosses: 0,
          unrealizedR: 0,
        };
        const seq = buildArenaSequenceTensor(prep, idx, neutralAcct);
        const decision = brain.decide({
          seqFlat: seq,
          validMask: [true, true, true, true, true, false, false],
          stochastic: true,
          commitHidden: true,
        });

        let reward = 0.05; // slight preservation reward in chop
        let ruinLabel = 0;

        if (decision.chosenAction >= 1 && decision.chosenAction <= 4) {
          const isLong = decision.chosenAction <= 2;
          const decoded = decodeExecutionParams(
            decision.execParamsRaw,
            this.config,
            agent.genome,
            "NORMAL",
            decision.chosenAction === 1 || decision.chosenAction === 3
          );
          const slDist = Math.max(atr * decoded.slAtrMult, entryBar.close * 0.0022);
          const slPx = isLong ? entryBar.close - slDist : entryBar.close + slDist;
          const tpPx = isLong
            ? entryBar.close + slDist * decoded.tpRMult
            : entryBar.close - slDist * decoded.tpRMult;
          const frictionR =
            ((this.config.takerFeeBps + this.config.slippageBps) * 2 * entryBar.close) /
            (10_000 * slDist);

          let pnlR = 0;
          let maxAdvR = 0;
          let status: ArenaTradeStatus = "CLOSED_MANUAL_AI";
          for (let f = idx + 1; f <= Math.min(n - 1, idx + 8); f++) {
            const fb = prep.bars[f];
            const adv = isLong ? (entryBar.close - fb.low) / slDist : (fb.high - entryBar.close) / slDist;
            if (adv > maxAdvR) maxAdvR = adv;
            if (isLong ? fb.low <= slPx : fb.high >= slPx) {
              pnlR = -1 - frictionR;
              status = "CLOSED_SL";
              ruinLabel = 0.8;
              break;
            }
            if (isLong ? fb.high >= tpPx : fb.low <= tpPx) {
              pnlR = decoded.tpRMult - frictionR;
              status = "CLOSED_TP";
              break;
            }
            if (f === Math.min(n - 1, idx + 8)) {
              const raw = isLong ? (fb.close - entryBar.close) / slDist : (entryBar.close - fb.close) / slDist;
              pnlR = raw - frictionR;
            }
          }
          reward = computeArenaReward({
            pnlR,
            maxAdverseR: maxAdvR,
            status,
            lossAversion: agent.genome.lossAversion,
            drawdownPct: 0,
            isBankrupt: false,
            isTrailingWin: false,
          });
        } else {
          // Mild opportunity check when staying flat during strong real moves
          const futureClose = prep.bars[Math.min(n - 1, idx + 6)].close;
          const moveAtr = Math.abs(futureClose - entryBar.close) / atr;
          reward = prep.lowLiqChop ? 0.22 : moveAtr > 2.2 ? -0.14 : 0.04;
        }

        const nextSeq = buildArenaSequenceTensor(prep, Math.min(n - 1, idx + 6), neutralAcct);
        this.replay.push({
          seq: Array.from(seq),
          hidden: Array.from(brain.hiddenState),
          action: decision.chosenAction,
          oldLogProb: decision.actionLogProb,
          execParams: decision.execParamsRaw,
          reward,
          nextSeq: Array.from(nextSeq),
          nextHidden: Array.from(brain.hiddenState),
          done: true,
          ruinLabel,
          priority: Math.min(8, 0.4 + Math.abs(reward)),
          tsMs: Date.now(),
        });
      }
    }

    // Run 4 micro-batch PPO-AdamW epochs across all 4 brains
    for (let ep = 0; ep < 4; ep++) {
      if (this.replay.size < 16) break;
      for (let i = 0; i < this.agents.length; i++) {
        const agent = this.agents[i];
        const brain = this.brains.get(agent.id);
        if (!brain) continue;
        const { indices, samples } = this.replay.sample(16, 4099 + ep * 131 + i * 17);
        const res = brain.trainMicroBatch(samples, {
          lr: 0.0014,
          entropyCoef: agent.genome.entropyCoef,
        });
        this.replay.updatePriorities(indices, res.updatedPriorities);
        agent.trainMetrics = res.metrics;
      }
    }

    this.warmStartCompleted = true;
    this.warmStartBarsCount += barsProcessed;
    this.dirty = true;
    return {
      barsProcessed,
      transitionsLearned: Math.max(0, this.replay.size - transitionsBefore),
    };
  }

  /**
   * Evolutionary Population Selection:
   * - Preserves Champion in Hall of Fame
   * - Spawns offspring from Champion + Runner-Up crossover with adaptive Gaussian mutation
   * - Resets virtual portfolios cleanly for the next generation while keeping learned neural brains & PER
   */
  public evolveGeneration(
    reason: ArenaGenerationRecord["reason"],
    nowIso: string = new Date().toISOString()
  ): ArenaGenerationRecord {
    this.agents.forEach((a) => this.refreshAgentEquity(a));
    const ranked = [...this.agents].sort((a, b) => b.fitnessScore - a.fitnessScore);
    const champion = ranked[0];
    const runnerUp = ranked[1] ?? champion;
    const bankruptCount = this.agents.filter((a) => a.status === "BANKRUPT").length;
    const totalTrades = this.agents.reduce((s, a) => s + a.totalTrades, 0);
    const avgRuin =
      this.agents.reduce((s, a) => s + (a.lastInspection?.ruinRiskPct ?? 25), 0) /
      Math.max(1, this.agents.length);

    const record: ArenaGenerationRecord = {
      generation: this.generation,
      endedAtUtc: nowIso,
      reason,
      championId: champion.id,
      championName: champion.genome.name,
      championStyle: champion.genome.styleTag,
      championReturnPct: champion.returnPct,
      championMaxDdPct: champion.maxDrawdownPct,
      championWinRatePct: champion.winRatePct,
      championFitness: champion.fitnessScore,
      bankruptCount,
      totalTradesAllAgents: totalTrades,
      avgRuinProbPct: Math.round(avgRuin * 10) / 10,
    };
    this.generationHistory.unshift(record);
    if (this.generationHistory.length > MAX_GEN_HISTORY) {
      this.generationHistory.length = MAX_GEN_HISTORY;
    }

    const rankedRl = ranked.filter((a) => !isRuleBasedArenaAgent(a.id) && this.brains.has(a.id));
    const rlBest = rankedRl[0] ?? champion;
    const rlRunner = rankedRl[1] ?? rlBest;
    const champBrain = this.brains.get(rlBest.id)!;
    const runnerBrain = this.brains.get(rlRunner.id) ?? champBrain;
    if (!this.hallOfFameMeta || rlBest.fitnessScore >= this.hallOfFameMeta.fitnessScore) {
      this.hallOfFameChampion = new ArenaNeuralBrain(999, new Float32Array(champBrain.params));
      this.hallOfFameChampion.stepCount = champBrain.stepCount;
      this.hallOfFameMeta = {
        generation: this.generation,
        fitnessScore: rlBest.fitnessScore,
        returnPct: rlBest.returnPct,
        genomeName: rlBest.genome.name,
      };
    }

    this.generation += 1;
    const nextGen = this.generation;
    const prevHall = this.hallOfFameChampion ?? champBrain;

    this.agents = DEFAULT_ARENA_GENOMES.map((g, idx) => {
      const oldAgent = this.agents.find((a) => a.id === g.id);
      const isChamp = g.id === champion.id;
      if (isRuleBasedArenaAgent(g.id)) {
        const fresh = createFreshAgentState(g, this.config.initialCapitalUsd, nextGen, isChamp);
        fresh.bankruptciesCount = oldAgent?.bankruptciesCount ?? 0;
        return fresh;
      }
      if (g.id === APEX_FEARLESS_AGENT_ID) {
        // Hybrid Apex Fearless keeps its own specialized neural weights + Mistake-Memory Ledger across generations
        const apexBrain = this.brains.get(g.id) ?? new ArenaNeuralBrain(20260101 + idx * 7919);
        apexBrain.resetHidden();
        this.brains.set(g.id, apexBrain);
        const fresh = createFreshAgentState(g, this.config.initialCapitalUsd, nextGen, isChamp);
        fresh.bankruptciesCount = oldAgent?.bankruptciesCount ?? 0;
        fresh.trainMetrics = { ...(oldAgent?.trainMetrics ?? fresh.trainMetrics) };
        fresh.mistakeMemory = Array.isArray(oldAgent?.mistakeMemory)
          ? oldAgent.mistakeMemory.slice(0, MAX_MISTAKE_MEMORY_ENTRIES).map((m) => ({ ...m }))
          : [];
        fresh.mistakesPreventedCount = oldAgent?.mistakesPreventedCount ?? 0;
        return fresh;
      }
      if (isChamp || g.id === rlBest.id) {
        // Elitism: keep top RL brain intact (resetting hidden state)
        const srcBrain = this.brains.get(g.id) ?? champBrain;
        srcBrain.resetHidden();
        const fresh = createFreshAgentState(g, this.config.initialCapitalUsd, nextGen, isChamp);
        fresh.bankruptciesCount = oldAgent?.bankruptciesCount ?? 0;
        fresh.trainMetrics = { ...(oldAgent?.trainMetrics ?? fresh.trainMetrics) };
        return fresh;
      }
      // Crossover + adaptive mutation
      const isBankruptOrWeak = oldAgent?.status === "BANKRUPT" || (oldAgent?.fitnessScore ?? 0) < 0;
      const mutRate = isBankruptOrWeak ? g.mutationRate * 1.6 : g.mutationRate;
      const mutStd = isBankruptOrWeak ? g.mutationStd * 1.45 : g.mutationStd;
      const child = ArenaNeuralBrain.spawnOffspring(
        prevHall,
        runnerBrain,
        mutRate,
        mutStd,
        nextGen * 9973 + idx * 1301
      );
      this.brains.set(g.id, child);
      const fresh = createFreshAgentState(g, this.config.initialCapitalUsd, nextGen, false);
      fresh.bankruptciesCount = oldAgent?.bankruptciesCount ?? 0;
      return fresh;
    });

    this.championId = champion.id;
    this.emitEvent({
      tsUtc: nowIso,
      kind: "EVOLUTION",
      severity: "INFO",
      agentId: champion.id,
      agentName: champion.genome.name,
      isChampion: true,
      titleEn: `Generation #${record.generation} evolved -> #${this.generation}`,
      titleFa: `تکامل نسل #${record.generation} به نسل #${this.generation}`,
      bodyEn: `Champion: ${champion.genome.name} (${champion.returnPct >= 0 ? "+" : ""}${champion.returnPct.toFixed(2)}%, Max DD -${champion.maxDrawdownPct.toFixed(1)}%, ${bankruptCount} bankrupt). Reason: ${reason}.`,
      bodyFa: `قهرمان: ${champion.genome.nameFa} (${champion.returnPct >= 0 ? "+" : ""}${champion.returnPct.toFixed(2)}% · حداکثر افت -${champion.maxDrawdownPct.toFixed(1)}%).`,
    });
    this.dirty = true;
    return record;
  }

  public updateConfig(nextRaw: Partial<ArenaConfig>): void {
    this.config = sanitizeArenaConfig(nextRaw, this.config);
    this.dirty = true;
  }

  public resetArena(keepBrains: boolean): void {
    this.generation = keepBrains ? this.generation + 1 : 1;
    this.totalTicks = keepBrains ? this.totalTicks : 0;
    this.equityCurve = [];
    this.recentClosedTrades = [];
    if (!keepBrains) {
      this.recentEvents = [];
      this.lossHistory = [];
      this.generationHistory = [];
      this.warmStartCompleted = false;
      this.warmStartBarsCount = 0;
      this.hallOfFameChampion = null;
      this.hallOfFameMeta = null;
      this.replay = new PrioritizedReplayBuffer(512);
    }
    const prevAgentsById = new Map(this.agents.map((a) => [a.id, a]));
    this.agents = DEFAULT_ARENA_GENOMES.map((g, idx) => {
      if (!isRuleBasedArenaAgent(g.id)) {
        if (!keepBrains) {
          this.brains.set(g.id, new ArenaNeuralBrain(20260101 + idx * 7919));
        } else {
          this.brains.get(g.id)?.resetHidden();
        }
      }
      const fresh = createFreshAgentState(g, this.config.initialCapitalUsd, this.generation, idx === 0);
      if (keepBrains && g.id === APEX_FEARLESS_AGENT_ID) {
        const old = prevAgentsById.get(g.id);
        fresh.mistakeMemory = Array.isArray(old?.mistakeMemory)
          ? old.mistakeMemory.slice(0, MAX_MISTAKE_MEMORY_ENTRIES).map((m) => ({ ...m }))
          : [];
        fresh.mistakesPreventedCount = old?.mistakesPreventedCount ?? 0;
      }
      return fresh;
    });
    this.championId = DEFAULT_ARENA_GENOMES[0].id;
    this.dirty = true;
  }

  public exportForPersistence(): ArenaPersistenceSnapshot {
    const brainsRecord: ArenaSerializedWeightsDoc["brains"] = {};
    for (const [id, brain] of this.brains.entries()) {
      brainsRecord[id] = brain.serialize();
    }
    const weightsDoc: ArenaSerializedWeightsDoc = {
      schemaVersion: ARENA_SCHEMA_VERSION,
      generation: this.generation,
      savedAtUtc: new Date().toISOString(),
      brains: brainsRecord,
      hallOfFameChampion: this.hallOfFameChampion ? this.hallOfFameChampion.serialize() : null,
      hallOfFameMeta: this.hallOfFameMeta,
    };
    return {
      config: this.config,
      generation: this.generation,
      totalTicks: this.totalTicks,
      lastTickAtUtc: this.lastTickAtUtc,
      lastTickDurationMs: this.lastTickDurationMs,
      lastHealthWakeAtUtc: this.lastHealthWakeAtUtc,
      lastTickError: this.lastTickError,
      warmStartCompleted: this.warmStartCompleted,
      warmStartBarsCount: this.warmStartBarsCount,
      championId: this.championId,
      agents: this.agents.map((a) => ({
        ...a,
        openPositions: a.openPositions.map((p) => ({ ...p })),
      })),
      equityCurve: this.equityCurve.slice(-MAX_EQUITY_POINTS),
      lossHistory: this.lossHistory.slice(-MAX_LOSS_HISTORY),
      recentClosedTrades: this.recentClosedTrades.slice(0, MAX_CLOSED_TRADES),
      recentEvents: this.recentEvents.slice(0, MAX_RECENT_EVENTS),
      generationHistory: this.generationHistory.slice(0, MAX_GEN_HISTORY),
      activeMarkets: this.activeMarkets,
      skippedMarkets: this.skippedMarkets,
      weightsDoc,
      compactReplay: this.replay.exportCompact(140),
    };
  }

  public hydrateFromPersistence(snap: Partial<ArenaPersistenceSnapshot>): void {
    if (snap.config) this.config = sanitizeArenaConfig(snap.config, this.config);
    if (typeof snap.generation === "number" && snap.generation >= 1) this.generation = snap.generation;
    if (typeof snap.totalTicks === "number" && snap.totalTicks >= 0) this.totalTicks = snap.totalTicks;
    if (typeof snap.lastTickAtUtc === "string") this.lastTickAtUtc = snap.lastTickAtUtc;
    if (typeof snap.lastTickDurationMs === "number") this.lastTickDurationMs = snap.lastTickDurationMs;
    if (typeof snap.lastHealthWakeAtUtc === "string") this.lastHealthWakeAtUtc = snap.lastHealthWakeAtUtc;
    if (typeof snap.lastTickError === "string" || snap.lastTickError === null) {
      this.lastTickError = snap.lastTickError ?? null;
    }
    if (typeof snap.warmStartCompleted === "boolean") this.warmStartCompleted = snap.warmStartCompleted;
    if (typeof snap.warmStartBarsCount === "number") this.warmStartBarsCount = snap.warmStartBarsCount;
    if (typeof snap.championId === "string") this.championId = snap.championId;

    if (Array.isArray(snap.agents) && snap.agents.length >= 1) {
      const savedById = new Map(snap.agents.map((a) => [a.id, a]));
      this.agents = DEFAULT_ARENA_GENOMES.map((g, idx) => {
        const a = savedById.get(g.id);
        const fresh = createFreshAgentState(g, this.config.initialCapitalUsd, this.generation, idx === 0);
        if (!a) return fresh;
        return {
          ...fresh,
          ...a,
          totalCarryUsd: typeof a.totalCarryUsd === "number" ? a.totalCarryUsd : 0,
          correlationBlockedCount: typeof a.correlationBlockedCount === "number" ? a.correlationBlockedCount : 0,
          genome: g,
          sessionStats: a.sessionStats ?? createEmptySessionStats(),
          regimeStats: a.regimeStats ?? createEmptyRegimeStats(),
          openPositions: Array.isArray(a.openPositions)
            ? a.openPositions.map((p) => ({
                ...p,
                carryFeesUsd: typeof p.carryFeesUsd === "number" ? p.carryFeesUsd : 0,
                lastCarryChargedMs:
                  typeof p.lastCarryChargedMs === "number"
                    ? p.lastCarryChargedMs
                    : Date.parse(p.openedAtUtc) || Date.now(),
                lastFundingRate8hPct: p.lastFundingRate8hPct ?? null,
                correlationGroup: p.correlationGroup ?? classifyCorrelationGroup(p.symbol),
              }))
            : [],
          recentReturns: Array.isArray(a.recentReturns) ? a.recentReturns : [],
          mistakeMemory:
            g.id === APEX_FEARLESS_AGENT_ID
              ? Array.isArray(a.mistakeMemory)
                ? a.mistakeMemory.slice(0, MAX_MISTAKE_MEMORY_ENTRIES)
                : []
              : undefined,
          mistakesPreventedCount:
            g.id === APEX_FEARLESS_AGENT_ID
              ? typeof a.mistakesPreventedCount === "number"
                ? a.mistakesPreventedCount
                : 0
              : undefined,
        };
      });
    }

    if (Array.isArray(snap.equityCurve)) this.equityCurve = snap.equityCurve.slice(-MAX_EQUITY_POINTS);
    if (Array.isArray(snap.lossHistory)) this.lossHistory = snap.lossHistory.slice(-MAX_LOSS_HISTORY);
    if (Array.isArray(snap.recentClosedTrades)) {
      this.recentClosedTrades = snap.recentClosedTrades.slice(0, MAX_CLOSED_TRADES).map((p) => ({
        ...p,
        carryFeesUsd: typeof p.carryFeesUsd === "number" ? p.carryFeesUsd : 0,
        lastCarryChargedMs: typeof p.lastCarryChargedMs === "number" ? p.lastCarryChargedMs : 0,
        lastFundingRate8hPct: p.lastFundingRate8hPct ?? null,
        correlationGroup: p.correlationGroup ?? classifyCorrelationGroup(p.symbol),
      }));
    }
    if (Array.isArray(snap.recentEvents)) {
      this.recentEvents = snap.recentEvents.slice(0, MAX_RECENT_EVENTS);
    }
    if (Array.isArray(snap.generationHistory)) {
      this.generationHistory = snap.generationHistory.slice(0, MAX_GEN_HISTORY);
    }
    if (Array.isArray(snap.activeMarkets)) this.activeMarkets = snap.activeMarkets;
    if (Array.isArray(snap.skippedMarkets)) this.skippedMarkets = snap.skippedMarkets;

    if (snap.weightsDoc && snap.weightsDoc.brains) {
      for (let i = 0; i < DEFAULT_ARENA_GENOMES.length; i++) {
        const g = DEFAULT_ARENA_GENOMES[i];
        if (isRuleBasedArenaAgent(g.id)) continue;
        const cp = snap.weightsDoc.brains[g.id];
        this.brains.set(g.id, ArenaNeuralBrain.deserialize(cp, 20260101 + i * 7919));
      }
      this.hallOfFameChampion = snap.weightsDoc.hallOfFameChampion
        ? ArenaNeuralBrain.deserialize(snap.weightsDoc.hallOfFameChampion, 999)
        : null;
      this.hallOfFameMeta = snap.weightsDoc.hallOfFameMeta ?? null;
    }

    if (Array.isArray(snap.compactReplay) && snap.compactReplay.length > 0) {
      this.replay.importCompact(snap.compactReplay);
    }
    this.dirty = false;
  }

  public toApiPayload(opts: {
    storageBackend: "turso" | "firestore" | "local-fallback";
    storageNotice: string | null;
    isTickRunning: boolean;
    profilesOverview?: ArenaProfileSummary[];
  }): ArenaStatePayload {
    const paramMemBytes =
      BRAIN_LAYOUT.totalParams * 4 * 4 * this.agents.length + this.replay.size * 320 * 4;
    const nextEligible = this.lastTickAtUtc
      ? new Date(new Date(this.lastTickAtUtc).getTime() + this.config.tickCooldownSec * 1000).toISOString()
      : null;

    // Rough JSON footprint estimate for UI visibility
    const approxFirestoreKb = Math.round(
      (this.agents.length * BRAIN_LAYOUT.totalParams * 2.7 + this.replay.size * 420 + this.recentClosedTrades.length * 480) /
        1024
    );
    const meta = ARENA_PROFILES[this.profileId] ?? ARENA_PROFILES.gold;

    return {
      schemaVersion: ARENA_SCHEMA_VERSION,
      profileId: this.profileId,
      profileLabelEn: meta.labelEn,
      profileLabelFa: meta.labelFa,
      profilesOverview: opts.profilesOverview,
      storageBackend: opts.storageBackend,
      storageNotice: opts.storageNotice,
      realDataOnly: true,
      config: this.config,
      generation: this.generation,
      totalTicks: this.totalTicks,
      lastTickAtUtc: this.lastTickAtUtc,
      lastTickDurationMs: this.lastTickDurationMs,
      lastHealthWakeAtUtc: this.lastHealthWakeAtUtc,
      lastTickError: this.lastTickError,
      nextEligibleTickAtUtc: nextEligible,
      isTickRunning: opts.isTickRunning,
      warmStartCompleted: this.warmStartCompleted,
      warmStartBarsCount: this.warmStartBarsCount,
      replayBufferSize: this.replay.size,
      championId: this.championId,
      agents: this.agents.map((a) => ({
        ...a,
        openPositions: a.openPositions.map((p) => ({ ...p, entrySeqLastBar: [], entryHidden: [] })),
      })),
      equityCurve: this.equityCurve,
      lossHistory: this.lossHistory,
      recentClosedTrades: this.recentClosedTrades,
      recentEvents: this.recentEvents,
      generationHistory: this.generationHistory,
      activeMarkets: this.activeMarkets,
      skippedMarkets: this.skippedMarkets,
      estimatedRamMb: Math.round((paramMemBytes / (1024 * 1024)) * 100) / 100 + 8.5,
      approxFirestoreKb,
    };
  }
}
