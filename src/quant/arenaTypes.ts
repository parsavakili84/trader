/**
 * Shared TypeScript types for the Autonomous Real-Market Multi-Generation Deep RL Trading Arena.
 * Zero synthetic trading — all positions, entries, exits, and rewards run strictly on live/real historical feeds.
 */

import type { ArenaActionName, NeuralTrainMetrics, SerializedBrainCheckpoint } from "./arenaNeuralNet";
import type { FvgBotTelemetry } from "./fvgBotStrategy";
import type { MarketRegime, Timeframe } from "./types";

export type ArenaSessionName = "ASIA" | "LONDON" | "NEW_YORK" | "OVERLAP" | "WEEKEND_CRYPTO";
export type ArenaAgentStatus = "ACTIVE" | "DEFENSIVE" | "BANKRUPT";
export type ArenaTradeSide = "LONG" | "SHORT";
export type ArenaTradeStatus =
  | "OPEN"
  | "CLOSED_TP"
  | "CLOSED_SL"
  | "CLOSED_TRAIL"
  | "CLOSED_MANUAL_AI"
  | "LIQUIDATED"
  | "CLOSED_EVOLUTION";

export type ArenaCorrelationGroup = "CRYPTO_BETA" | "USD_FX" | "GOLD_SAFE_HAVEN" | "OTHER";

export type ArenaProfileId = "gold" | "crypto" | "forex";

export const ARENA_PROFILE_IDS: readonly ArenaProfileId[] = ["gold", "crypto", "forex"] as const;

export interface ArenaProfileMeta {
  id: ArenaProfileId;
  labelEn: string;
  labelFa: string;
  descriptionEn: string;
  descriptionFa: string;
  defaultSymbols: string[];
  allowedSymbols: string[];
}

export const ARENA_PROFILES: Record<ArenaProfileId, ArenaProfileMeta> = {
  gold: {
    id: "gold",
    labelEn: "Gold",
    labelFa: "پروفایل طلا",
    descriptionEn: "8 isolated bots trading Gold exclusively (XAUUSD + 24/7 PAXGUSDT weekend feed).",
    descriptionFa: "۸ بات کاملاً مستقل مخصوص بازار طلا (XAUUSD و طلای ۲۴ ساعته PAXGUSDT).",
    defaultSymbols: ["XAUUSD"],
    allowedSymbols: ["XAUUSD", "PAXGUSDT", "XAGUSD"],
  },
  crypto: {
    id: "crypto",
    labelEn: "Crypto",
    labelFa: "پروفایل کریپتو",
    descriptionEn: "8 isolated bots running in parallel strictly on Crypto Spot/Perp markets.",
    descriptionFa: "۸ بات مستقل موازی مخصوص بازار رمزارز (بیت‌کوین، اتریوم و سولانا).",
    defaultSymbols: ["BTCUSDT", "ETHUSDT", "SOLUSDT"],
    allowedSymbols: ["BTCUSDT", "ETHUSDT", "SOLUSDT", "BNBUSDT", "XRPUSDT", "AVAXUSDT"],
  },
  forex: {
    id: "forex",
    labelEn: "Forex",
    labelFa: "پروفایل فارکس",
    descriptionEn: "8 isolated bots running in parallel strictly on major Forex pairs (real weekday sessions).",
    descriptionFa: "۸ بات مستقل موازی مخصوص جفت‌ارزهای فارکس (بدون داده مصنوعی در آخر هفته).",
    defaultSymbols: ["EURUSD", "GBPUSD"],
    allowedSymbols: ["EURUSD", "GBPUSD", "USDJPY", "AUDUSD", "USDCAD", "USDCHF"],
  },
};

export function normalizeArenaProfileId(raw: unknown): ArenaProfileId {
  const s = String(raw || "gold").trim().toLowerCase();
  if (s === "crypto" || s === "forex" || s === "gold") return s;
  return "gold";
}

export interface ArenaProfileSummary {
  profileId: ArenaProfileId;
  labelEn: string;
  labelFa: string;
  enabled: boolean;
  isTickRunning: boolean;
  generation: number;
  totalTicks: number;
  championId: string;
  championName: string;
  championNameFa: string;
  championReturnPct: number;
  championEquityUsd: number;
  openTradesCount: number;
  totalClosedTrades: number;
  activeMarketsCount: number;
  symbols: string[];
  lastTickAtUtc: string | null;
}

export interface ArenaAlertConfig {
  enabled: boolean;
  emailEnabled: boolean;
  telegramEnabled: boolean;
  notifyOnOpen: boolean;
  notifyOnClose: boolean;
  notifyOnEvolution: boolean;
  notifyOnBankruptcy: boolean;
  notifyChampionOnly: boolean;
}

export const DEFAULT_ARENA_ALERT_CONFIG: ArenaAlertConfig = {
  enabled: true,
  emailEnabled: false,
  telegramEnabled: false,
  notifyOnOpen: true,
  notifyOnClose: true,
  notifyOnEvolution: true,
  notifyOnBankruptcy: true,
  notifyChampionOnly: true,
};

export interface ArenaAlertEvent {
  id: string;
  tsUtc: string;
  kind: "TRADE_OPEN" | "TRADE_CLOSE" | "LIQUIDATION" | "EVOLUTION" | "BANKRUPTCY";
  severity: "INFO" | "BULLISH" | "BEARISH" | "WARNING";
  agentId: string;
  agentName: string;
  isChampion: boolean;
  symbol?: string;
  side?: ArenaTradeSide;
  titleEn: string;
  titleFa: string;
  bodyEn: string;
  bodyFa: string;
}

export interface ArenaAlertsRuntimeStatus {
  emailConfigured: boolean;
  telegramConfigured: boolean;
}

export interface ArenaConfig {
  enabled: boolean;
  initialCapitalUsd: number;
  maxLeverage: number; // 1..5
  bankruptcyFloorPct: number; // e.g. 35 means bankrupt when equity <= 35% of initialCapital
  tickCooldownSec: number; // min 180s (3m), default 300s (5m)
  timeframe: Timeframe; // default "15m" or "1h"
  symbols: string[]; // watchlist symbols (Gold, Crypto, Forex)
  takerFeeBps: number; // realistic taker fee in basis points per side (default 5 bps = 0.05%)
  slippageBps: number; // realistic slippage in basis points per side (default 3 bps = 0.03%)
  maxOpenPositionsPerAgent: number; // default 3
  generationMaxTrades: number; // auto-evolve after champion or avg reaches N trades (default 35)
  correlationGuardEnabled: boolean; // halve 2nd & block 3rd same-direction correlated exposure
  carryFeesEnabled: boolean; // charge/credit perp funding (8h) & FX/Gold overnight swap
  alerts: ArenaAlertConfig;
}

export const DEFAULT_ARENA_CONFIG: ArenaConfig = {
  enabled: true,
  initialCapitalUsd: 10000,
  maxLeverage: 3,
  bankruptcyFloorPct: 35,
  tickCooldownSec: 300,
  timeframe: "1h",
  symbols: ["XAUUSD", "BTCUSDT", "ETHUSDT", "SOLUSDT", "EURUSD", "GBPUSD"],
  takerFeeBps: 5,
  slippageBps: 3,
  maxOpenPositionsPerAgent: 3,
  generationMaxTrades: 35,
  correlationGuardEnabled: true,
  carryFeesEnabled: true,
  alerts: { ...DEFAULT_ARENA_ALERT_CONFIG },
};

export function getDefaultConfigForProfile(profileId: ArenaProfileId): ArenaConfig {
  const meta = ARENA_PROFILES[profileId] ?? ARENA_PROFILES.gold;
  return {
    ...DEFAULT_ARENA_CONFIG,
    symbols: [...meta.defaultSymbols],
    takerFeeBps: profileId === "crypto" ? 5 : 2,
    slippageBps: profileId === "crypto" ? 3 : 2,
    alerts: { ...DEFAULT_ARENA_ALERT_CONFIG },
  };
}

export interface ArenaGenome {
  id: string;
  name: string;
  nameFa: string;
  styleTag: "SNIPER" | "TREND" | "MEAN_REV" | "GUARDIAN" | "AAT_SYSTEM" | "FVG_ONLY" | "MIRZA_OB" | "APEX_FEARLESS";
  riskMultiplier: number; // scales learned riskPct (0.6..1.8)
  leverageCapRatio: number; // fraction of config.maxLeverage (0.5..1.0)
  ruinVetoThreshold: number; // max P(ruin) allowed before blocking new entry (0.42..0.85)
  entropyCoef: number; // exploration factor (0.01..0.035)
  lossAversion: number; // asymmetric penalty multiplier on losses (1.4..2.4)
  minActionConfidence: number; // minimum actor probability to open a trade (0.20..0.38)
  mutationRate: number;
  mutationStd: number;
}

export type ApexSetupTag =
  | "FVG_OB_SWEEP"
  | "FVG_RETEST"
  | "OB_GRAB"
  | "FVG_NEURAL"
  | "NEURAL_STRIKE";

export type MistakePatternStatus = "BLOCKED" | "CAUTION" | "NEUTRAL" | "PROVEN";

export interface MistakeMemoryEntry {
  key: string; // `${symbol}|${side}|${setupTag}|${session}|${regime}`
  symbol: string;
  side: ArenaTradeSide;
  setupTag: ApexSetupTag;
  session: ArenaSessionName;
  regime: MarketRegime;
  trades: number;
  wins: number;
  losses: number;
  consecutiveLosses: number;
  netR: number;
  status: MistakePatternStatus;
  cooldownUntilBarTime: number;
  blockedCount: number;
  lastUpdatedUtc: string;
}

export interface ApexFearlessTelemetry {
  setupTag: ApexSetupTag | "SCANNING";
  convictionScorePct: number;
  fvgSignal: "LONG" | "SHORT" | "NONE";
  obGrabSignal: "LONG" | "SHORT" | "NONE";
  liquiditySweepDetected: boolean;
  neuralBias: "LONG" | "SHORT" | "NEUTRAL";
  neuralConfidencePct: number;
  activeRiskPct: number;
  activeLeverage: number;
  memoryDecision: "ALLOWED" | "BOOSTED_PROVEN" | "CAUTION_HALF_SIZE" | "BLOCKED_MISTAKE";
  matchedPatternKey: string | null;
  blockedPatternsCount: number;
  provenPatternsCount: number;
  mistakesPreventedTotal: number;
  reasonEn: string;
  reasonFa: string;
}

export interface ArenaPosition {
  id: string;
  agentId: string;
  symbol: string;
  executionSymbol: string; // e.g. PAXGUSDT when XAUUSD switches on weekend
  venueUsed: string;
  side: ArenaTradeSide;
  status: ArenaTradeStatus;
  openedAtUtc: string;
  openedBarTime: number;
  closedAtUtc: string | null;
  entryPrice: number;
  currentPrice: number;
  exitPrice: number | null;
  quantity: number;
  notionalUsd: number;
  marginUsd: number;
  leverage: number;
  initialStopPrice: number;
  stopPrice: number;
  takeProfitPrice: number;
  liquidationPrice: number;
  riskUsd: number;
  feesPaidUsd: number;
  carryFeesUsd: number; // positive = paid funding/swap cost, negative = received rebate
  lastCarryChargedMs: number;
  lastFundingRate8hPct: number | null;
  correlationGroup: ArenaCorrelationGroup;
  partialTaken: boolean;
  trailingActive: boolean;
  unrealizedPnlUsd: number;
  unrealizedR: number;
  realizedPnlUsd: number;
  realizedR: number;
  maxFavorableR: number;
  maxAdverseR: number;
  regimeAtEntry: MarketRegime;
  sessionAtEntry: ArenaSessionName;
  entryConfidencePct: number;
  entryRuinProbPct: number;
  entryReason: string;
  exitReason: string | null;
  entrySeqLastBar: number[]; // compact 40-dim state at entry for reward attribution
  entryHidden: number[]; // 32-dim GRU hidden state at entry
  entryActionIndex: number;
  entryLogProb: number;
  entryExecParams: [number, number, number, number];
  barsHeld: number;
  lastUpdateBarTime: number;
  setupTag?: ApexSetupTag;
  patternKey?: string;
}

export interface ArenaPerfBucket {
  trades: number;
  wins: number;
  netPnlUsd: number;
  netR: number;
}

export interface ArenaBrainInspection {
  lastSymbol: string;
  lastVenue: string;
  lastBarTime: number;
  lastAction: ArenaActionName;
  actionProbs: Array<{ action: ArenaActionName; probPct: number; qMin: number }>;
  learnedLeverage: number;
  learnedRiskPct: number;
  learnedSlAtr: number;
  learnedTpR: number;
  stateValue: number;
  ruinRiskPct: number;
  entropy: number;
  temporalAttention: number[]; // 8 bars oldest -> newest
  topFeatures: Array<{ index: number; label: string; score: number }>;
  lastDecisionNote: string;
  updatedAtUtc: string;
  aatTelemetry?: {
    learningMode: string;
    driftPsi: number;
    ensembleScore: number;
    metaLabelProbPct: number;
    croVetoed: boolean;
    croVetoReason: string | null;
    selectedStrategyId: string;
    proposedAction: string;
  };
  fvgTelemetry?: FvgBotTelemetry;
  apexTelemetry?: ApexFearlessTelemetry;
}

export interface ArenaAgentState {
  id: string;
  generation: number;
  isChampion: boolean;
  status: ArenaAgentStatus;
  genome: ArenaGenome;
  cashUsd: number;
  equityUsd: number;
  peakEquityUsd: number;
  marginUsedUsd: number;
  realizedPnlUsd: number;
  unrealizedPnlUsd: number;
  totalFeesUsd: number;
  totalCarryUsd: number;
  returnPct: number;
  drawdownPct: number;
  maxDrawdownPct: number;
  circuitBreaker: "NORMAL" | "HALF_SIZE" | "DEFENSIVE" | "BANKRUPT";
  totalTrades: number;
  wins: number;
  losses: number;
  winRatePct: number;
  profitFactor: number;
  grossWinUsd: number;
  grossLossUsd: number;
  sharpeProxy: number;
  sortinoProxy: number;
  fitnessScore: number;
  consecutiveLosses: number;
  bankruptciesCount: number;
  skippedLowQualityCount: number;
  correlationBlockedCount: number;
  openPositions: ArenaPosition[];
  recentReturns: number[]; // capped ring of last 40 trade return %s for Sharpe/Sortino
  sessionStats: Record<ArenaSessionName, ArenaPerfBucket>;
  regimeStats: Record<MarketRegime, ArenaPerfBucket>;
  trainMetrics: NeuralTrainMetrics;
  lastInspection: ArenaBrainInspection | null;
  lastReward: number;
  cumulativeReward: number;
  equityAtGenStart: number;
  mistakeMemory?: MistakeMemoryEntry[];
  mistakesPreventedCount?: number;
}

export interface ArenaEquityPoint {
  ts: string;
  tick: number;
  generation: number;
  equities: Record<string, number>; // agentId -> equityUsd
  championDrawdownPct: number;
}

export interface ArenaGenerationRecord {
  generation: number;
  endedAtUtc: string;
  reason: "BANKRUPTCY" | "CYCLE_COMPLETE" | "MANUAL_EVOLVE";
  championId: string;
  championName: string;
  championStyle: ArenaGenome["styleTag"];
  championReturnPct: number;
  championMaxDdPct: number;
  championWinRatePct: number;
  championFitness: number;
  bankruptCount: number;
  totalTradesAllAgents: number;
  avgRuinProbPct: number;
}

export interface ArenaSkippedMarketInfo {
  symbol: string;
  reason: string;
  checkedAtUtc: string;
}

export interface ArenaMarketSnapshot {
  symbol: string;
  executionSymbol: string;
  venueUsed: string;
  closePrice: number;
  atr: number;
  regime: MarketRegime;
  session: ArenaSessionName;
  lowLiqChop: boolean;
  latestBarTime: number;
  fundingRate8hPct?: number | null;
  correlationGroup?: ArenaCorrelationGroup;
  updatedAtUtc: string;
}

export interface ArenaLossPoint {
  step: number;
  policyLoss: number;
  criticLoss: number;
  ruinLoss: number;
  entropy: number;
  avgReward: number;
}

export interface ArenaStatePayload {
  schemaVersion: number;
  profileId?: ArenaProfileId;
  profileLabelEn?: string;
  profileLabelFa?: string;
  profilesOverview?: ArenaProfileSummary[];
  storageBackend: "turso" | "firestore" | "local-fallback";
  storageNotice: string | null;
  realDataOnly: true;
  config: ArenaConfig;
  generation: number;
  totalTicks: number;
  lastTickAtUtc: string | null;
  lastTickDurationMs: number;
  lastHealthWakeAtUtc: string | null;
  lastTickError: string | null;
  nextEligibleTickAtUtc: string | null;
  isTickRunning: boolean;
  warmStartCompleted: boolean;
  warmStartBarsCount: number;
  replayBufferSize: number;
  championId: string;
  agents: ArenaAgentState[];
  equityCurve: ArenaEquityPoint[];
  lossHistory: ArenaLossPoint[];
  recentClosedTrades: ArenaPosition[];
  recentEvents: ArenaAlertEvent[];
  generationHistory: ArenaGenerationRecord[];
  activeMarkets: ArenaMarketSnapshot[];
  skippedMarkets: ArenaSkippedMarketInfo[];
  estimatedRamMb: number;
  approxFirestoreKb: number;
}

export interface ArenaSerializedWeightsDoc {
  schemaVersion: number;
  generation: number;
  savedAtUtc: string;
  brains: Record<string, SerializedBrainCheckpoint>;
  hallOfFameChampion: SerializedBrainCheckpoint | null;
  hallOfFameMeta: {
    generation: number;
    fitnessScore: number;
    returnPct: number;
    genomeName: string;
  } | null;
}

export interface ArenaMicroContext {
  fundingRate8hPct?: number | null; // real Binance Futures funding rate (crypto)
  takerBuySellRatio?: number | null; // real Binance Futures taker ratio (crypto)
  dxyChangePct?: number | null; // real Yahoo DXY daily change (gold)
  us10yChangePct?: number | null; // real Yahoo US10Y daily change (gold)
}
