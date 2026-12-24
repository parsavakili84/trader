/**
 * Autonomous AI Trader (AAT) v1.0.0 — Core Domain Types & Default Configuration.
 *
 * Strictly paper-only spot trading architecture:
 * - Zero live trading, zero shorting, zero leverage, zero margin, zero brokerage access.
 * - Architectural inspiration (with attribution):
 *   - PkLavc/Autotrader: strict separation between forecasting and deterministic risk/ledger.
 *   - HKUDS/AI-Trader: modular service boundaries, cycle orchestration, anti-lookahead timestamps.
 */

import type { OhlcBar, Timeframe } from "../quant/types";
import type { AatDeskEvaluation, AatJournalEntry } from "./deskAgents";
import type { AatAdvancedMarketContext } from "./marketContext";
import type { CalibrationReport, MonteCarloStressResult } from "./quantValidation";
import type { AatExecutionQualitySummary, AatPortfolioRiskSnapshot } from "./riskPortfolioV2";
import type { RelativeStrengthRankItem, StrategyBacktestResult } from "./strategiesV2";

export type AatMaturityState =
  | "INITIALIZING"
  | "DATA_COLLECTION"
  | "LEARNING"
  | "EXPERIMENTING"
  | "EVALUATING"
  | "PROVISIONALLY_VALIDATED"
  | "MATURE_RESEARCH_AGENT"
  | "DEGRADED"
  | "PAUSED"
  | "ERROR";

export type AatMarketRegime =
  | "TRENDING_BULL"
  | "TRENDING_BEAR"
  | "SIDEWAYS_RANGE"
  | "HIGH_VOLATILITY"
  | "LOW_VOLATILITY_SQUEEZE";

export type AatDirectionClass = "DOWN" | "NEUTRAL" | "UP";

export type AatHorizon = "1h" | "4h" | "24h";

export type AatStrategyId =
  | "MOMENTUM"
  | "MEAN_REVERSION"
  | "TREND_FOLLOWING"
  | "BREAKOUT"
  | "VOLATILITY_ADAPTIVE";

export type AatAction = "BUY" | "SELL" | "HOLD" | "REDUCE_POSITION" | "NO_TRADE";

export type AatOrderType = "MARKET" | "LIMIT";

export type AatOrderState =
  | "PENDING"
  | "PARTIALLY_FILLED"
  | "FILLED"
  | "CANCELLED"
  | "REJECTED"
  | "EXPIRED";

export type AatNotificationCategory =
  | "AGENT_LIFECYCLE"
  | "TRADE_EXECUTED"
  | "SIGNIFICANT_LOSS"
  | "RISK_EVENT"
  | "TRAINING_COMPLETE"
  | "MODEL_PROMOTED"
  | "MODEL_DEGRADED"
  | "MATURITY_MILESTONE"
  | "OPPORTUNITY"
  | "REPORT_READY";

export type AatRecoveryState =
  | "UNINITIALIZED"
  | "RECOVERING"
  | "READY"
  | "DEGRADED"
  | "RECOVERY_REQUIRED"
  | "STORAGE_UNAVAILABLE";

export type AatDataClassification =
  | "LIVE"
  | "HISTORICAL"
  | "SYNTHETIC"
  | "DEMO"
  | "STALE"
  | "INCOMPLETE"
  | "INVALID"
  | "MISSING";

export interface AatInstrumentIdentity {
  provider: string;
  exchange: string;
  symbol: string;
  instrumentType: "SPOT";
  baseCurrency: string;
  quoteCurrency: string;
  sourceId: string;
}

export type AatLearningControlMode = "AUTO_DEFAULT" | "AUTO_CALIBRATED" | "MANUAL";

export type AatEnsembleWeightMode = "AUTO_ADAPTIVE" | "MANUAL";

export interface AatLearningCalibrationConfig {
  // Group 1 — Drift & Learning Gate
  learningControlMode: AatLearningControlMode;
  manualLearningEnabled: boolean;
  autoPauseOnDriftEnabled: boolean;
  psiPauseThreshold: number;
  psiResumeThreshold: number;
  psiRefWindowBars: number;
  psiCurWindowBars: number;
  psiBins: number;

  // Group 2 — Neural Net (MLP), Online SGD & Bandit
  mlpChampionLr: number;
  mlpChallengerLr: number;
  mlpL2Reg: number;
  mlpMaxIterations: number;
  mlpBatchSize: number;
  sgdLr: number;
  sgdL2Reg: number;
  banditAlpha: number;
  directionNeutralBand: number;

  // Group 3 — Risk Council, CRO Veto & Meta-Labeling Gates
  metaLabelAcceptThreshold: number;
  metaLabelMinNetEdgeBps: number;
  metaLabelSoftPsiThreshold: number;
  metaLabelHardPsiThreshold: number;
  metaLabelMaxEceThreshold: number;
  croDriftVetoEnabled: boolean;
  croDriftVetoThreshold: number;
  criticDriftWarningThreshold: number;
  croMaxFomoAtr: number;
  croMaxCriticObjections: number;
  portfolioHeatLimitPct: number;

  // Group 4 — Ensemble, Conviction, Reward Shaping & Challenger Promotion
  ensembleWeightMode: AatEnsembleWeightMode;
  manualEnsembleWeights: { mlp: number; sgd: number; strategy: number };
  buyScoreThreshold: number;
  sellScoreThreshold: number;
  reduceScoreThreshold: number;
  rewardCorrectDirBonus: number;
  rewardWrongDirPenalty: number;
  rewardAbsErrorMultiplier: number;
  challengerPromotionMinResolved: number;
  challengerPromotionMinBrierGain: number;
  challengerPromotionMaxEce: number;
}

export const DEFAULT_AAT_LEARNING_CALIBRATION: AatLearningCalibrationConfig = {
  learningControlMode: "AUTO_DEFAULT",
  manualLearningEnabled: true,
  autoPauseOnDriftEnabled: true,
  psiPauseThreshold: 0.45,
  psiResumeThreshold: 0.35,
  psiRefWindowBars: 120,
  psiCurWindowBars: 20,
  psiBins: 8,

  mlpChampionLr: 0.0035,
  mlpChallengerLr: 0.0045,
  mlpL2Reg: 0.0001,
  mlpMaxIterations: 3,
  mlpBatchSize: 16,
  sgdLr: 0.012,
  sgdL2Reg: 0.001,
  banditAlpha: 0.35,
  directionNeutralBand: 0.0025,

  metaLabelAcceptThreshold: 0.52,
  metaLabelMinNetEdgeBps: 10,
  metaLabelSoftPsiThreshold: 0.25,
  metaLabelHardPsiThreshold: 0.35,
  metaLabelMaxEceThreshold: 0.15,
  croDriftVetoEnabled: true,
  croDriftVetoThreshold: 0.35,
  criticDriftWarningThreshold: 0.25,
  croMaxFomoAtr: 2.6,
  croMaxCriticObjections: 3,
  portfolioHeatLimitPct: 1.5,

  ensembleWeightMode: "AUTO_ADAPTIVE",
  manualEnsembleWeights: { mlp: 0.4, sgd: 0.25, strategy: 0.35 },
  buyScoreThreshold: 0.22,
  sellScoreThreshold: -0.25,
  reduceScoreThreshold: -0.14,
  rewardCorrectDirBonus: 0.5,
  rewardWrongDirPenalty: -0.4,
  rewardAbsErrorMultiplier: 10,
  challengerPromotionMinResolved: 20,
  challengerPromotionMinBrierGain: 0.015,
  challengerPromotionMaxEce: 0.14,
};

export interface AatConfig {
  mode: "PAPER_TRADING";
  executionMode: "PAPER_SPOT_LONG_ONLY";
  liveTrading: false;
  startingVirtualCapital: number; // default 10000 USD
  baseCurrency: "USD";
  defaultMarket: "CRYPTO_SPOT";
  assets: string[]; // default ["BTCUSDT", "ETHUSDT", "SOLUSDT"]
  timeframes: Timeframe[];
  decisionTimeframe: Timeframe; // default "1h"
  predictionHorizons: AatHorizon[]; // ["1h", "4h", "24h"]
  maxOpenPositions: number; // default 5
  maxPositionAllocation: number; // default 0.15 (15%)
  maxPositionNotionalUsd: number; // default 3000 USD absolute notional cap
  minCashReserve: number; // default 0.20 (20%)
  maxRiskPerTrade: number; // default 0.005 (0.5%)
  maxDailyDrawdown: number; // default 0.03 (3%)
  maxPortfolioDrawdown: number; // default 0.15 (15%)
  maxOrderFrequencyPerDay: number; // default 12 orders/day UTC
  maxPermittedSlippageBps: number; // default 45 bps
  suspendedSymbols: string[]; // per-symbol trading suspension
  riskConfigVersion: number; // monotonically incremented on risk config edits
  tradingFeeBps: number; // default 10 bps (0.10%)
  slippageBps: number; // default 5 bps (0.05%)
  allowShortPositions: false;
  allowLeverage: false;
  allowMargin: false;
  allowRealOrders: false;
  cycleIntervalMinutes: number; // default 15
  maxStaleMinutes: number; // default 180 for 1h candles
  minDecisionConfidence: number; // default 0.52
  minClosedTradesForMaturity: number; // default 100
  minEvaluationDaysForMaturity: number; // default 60
  minDistinctRegimesForMaturity: number; // default 3
  newsEnabled: boolean;
  learningCalibration?: AatLearningCalibrationConfig;
}

export const DEFAULT_AAT_CONFIG: AatConfig = {
  mode: "PAPER_TRADING",
  executionMode: "PAPER_SPOT_LONG_ONLY",
  liveTrading: false,
  startingVirtualCapital: 10_000,
  baseCurrency: "USD",
  defaultMarket: "CRYPTO_SPOT",
  assets: ["BTCUSDT", "ETHUSDT", "SOLUSDT"],
  timeframes: ["5m", "15m", "1h", "4h", "1d"],
  decisionTimeframe: "1h",
  predictionHorizons: ["1h", "4h", "24h"],
  maxOpenPositions: 5,
  maxPositionAllocation: 0.15,
  maxPositionNotionalUsd: 3_000,
  minCashReserve: 0.20,
  maxRiskPerTrade: 0.005,
  maxDailyDrawdown: 0.03,
  maxPortfolioDrawdown: 0.15,
  maxOrderFrequencyPerDay: 12,
  maxPermittedSlippageBps: 45,
  suspendedSymbols: [],
  riskConfigVersion: 1,
  tradingFeeBps: 10,
  slippageBps: 5,
  allowShortPositions: false,
  allowLeverage: false,
  allowMargin: false,
  allowRealOrders: false,
  cycleIntervalMinutes: 15,
  maxStaleMinutes: 180,
  minDecisionConfidence: 0.52,
  minClosedTradesForMaturity: 100,
  minEvaluationDaysForMaturity: 60,
  minDistinctRegimesForMaturity: 3,
  newsEnabled: true,
  learningCalibration: { ...DEFAULT_AAT_LEARNING_CALIBRATION, manualEnsembleWeights: { ...DEFAULT_AAT_LEARNING_CALIBRATION.manualEnsembleWeights } },
};

/**
 * Non-bypassable safety boundary assertion.
 * Throws immediately if any caller or persisted state attempts to enable
 * real-money trading, shorting, margin, or leverage.
 */
export function assertPaperOnlyConfig(cfg: Partial<AatConfig> | null | undefined): void {
  if (!cfg) return;
  const raw = cfg as Record<string, unknown>;
  if (
    raw.liveTrading === true ||
    raw.allowRealOrders === true ||
    raw.allowShortPositions === true ||
    raw.allowLeverage === true ||
    raw.allowMargin === true ||
    (typeof raw.mode === "string" && raw.mode !== "PAPER_TRADING") ||
    (typeof raw.executionMode === "string" && raw.executionMode !== "PAPER_SPOT_LONG_ONLY")
  ) {
    throw new Error(
      "SAFETY VIOLATION: Autonomous AI Trader is permanently restricted to PAPER_SPOT_LONG_ONLY simulation (no live orders, shorting, margin, or leverage)."
    );
  }
}

export const AAT_FEATURE_SCHEMA_VERSION = "aat_feat_v1";
export const AAT_FEATURE_DIM = 20;
export const AAT_SEQUENCE_LOOKBACK = 64;

export const AAT_HORIZON_MS: Record<AatHorizon, number> = {
  "1h": 60 * 60_000,
  "4h": 4 * 60 * 60_000,
  "24h": 24 * 60 * 60_000,
};

export const AAT_HORIZON_BARS_1H: Record<AatHorizon, number> = {
  "1h": 1,
  "4h": 4,
  "24h": 24,
};

export interface AatMarketHealth {
  symbol: string;
  provider: string;
  dataClassification: AatDataClassification;
  instrumentIdentity?: AatInstrumentIdentity;
  healthy: boolean;
  lastCandleTimeSec: number;
  lastCandleCloseTimeMs: number;
  freshnessSec: number;
  isStale: boolean;
  candleCount: number;
  incompleteBarExcluded?: boolean;
  lastIncompleteBarTimeSec?: number | null;
  lastIncompletePrice?: number | null;
  missingVolumeCount?: number;
  duplicatesRemoved: number;
  futureRejected: number;
  malformedRejected: number;
  missingIntervals: number;
  spreadBpsEstimate: number;
  lastPrice: number;
  bid: number | null;
  ask: number | null;
  checkedAtUtc: string;
  error: string | null;
}

export interface AatValidatedSeries {
  symbol: string;
  timeframe: Timeframe;
  provider: string;
  dataClassification: AatDataClassification;
  instrumentIdentity: AatInstrumentIdentity;
  bars: OhlcBar[]; // Strictly closed bars only (closeTime <= nowMs)
  incompleteBar: OhlcBar | null; // Isolated live candle if present; never fed into closed-bar models/training
  health: AatMarketHealth;
}

export interface AatFeatureVector {
  schemaVersion: string;
  barTimeSec: number;
  closePrice: number;
  raw: number[]; // length AAT_FEATURE_DIM
  normalized: number[]; // length AAT_FEATURE_DIM (clamped [-5, 5])
  windowStats: {
    lookbackBars: number;
    meanReturn: number;
    realizedVol: number;
    trendSlope: number;
  };
}

export interface AatRunningScaler {
  schemaVersion: string;
  count: number;
  mean: number[];
  m2: number[];
}

export interface AatRegimeAssessment {
  symbol: string;
  regime: AatMarketRegime;
  trendStrength: number; // 0..1
  volatilityPercentile: number; // 0..1
  momentumScore: number; // -1..1
  abnormalVolumeRatio: number;
  description: string;
  descriptionFa: string;
  observedAtUtc: string;
}

export interface AatModelPredictionOutput {
  directionProbs: [number, number, number]; // [DOWN, NEUTRAL, UP]
  predictedDirection: AatDirectionClass;
  expectedReturn: number; // fractional e.g. 0.012 = +1.2%
  riskEstimate: number; // positive fractional volatility estimate
  confidence: number; // 0..1 calibrated max prob
}

export interface AatStrategySignal {
  strategyId: AatStrategyId;
  symbol: string;
  action: "BUY" | "SELL" | "HOLD" | "NO_TRADE";
  strength: number; // 0..1
  suggestedStopPct: number; // positive fraction e.g. 0.025
  suggestedTakeProfitPct: number; // positive fraction e.g. 0.05
  reason: string;
}

export interface AatStrategyPerformanceRecord {
  strategyId: AatStrategyId;
  signalsGenerated: number;
  tradesExecuted: number;
  wins: number;
  losses: number;
  totalPnlUsd: number;
  totalTurnoverUsd: number;
  maxDrawdownPct: number;
  avgReward: number;
  winRatePct: number;
  weight: number;
  byRegime: Record<AatMarketRegime, { trades: number; wins: number; netPnlUsd: number }>;
}

export interface AatNewsSentimentItem {
  id: string;
  title: string;
  source: string;
  url: string;
  publishedAtUtc: string;
  assets: string[];
  sentimentScore: number; // -1..1
  confidence: number; // 0..1
  classification: "CONFIRMED_EVENT" | "OPINION_HEADLINE";
}

export interface AatPredictionRecord {
  id: string;
  symbol: string;
  timeframe: Timeframe;
  horizon: AatHorizon;
  modelVersion: string;
  baselineModelVersion: string;
  createdAtUtc: string;
  originBarTimeSec: number;
  originPrice: number;
  targetTimestampMs: number;
  directionProbs: [number, number, number];
  predictedDirection: AatDirectionClass;
  expectedReturn: number;
  riskEstimate: number;
  confidence: number;
  sgdDirection: AatDirectionClass;
  sgdExpectedReturn: number;
  regimeAtOrigin: AatMarketRegime;
  featureVector: number[]; // normalized AAT_FEATURE_DIM for delayed online update
  status: "PENDING" | "RESOLVED" | "EXPIRED";
  resolvedAtUtc: string | null;
  realizedPrice: number | null;
  realizedReturn: number | null;
  actualDirection: AatDirectionClass | null;
  directionCorrect: boolean | null;
  brierScore: number | null;
  absError: number | null;
  sgdDirectionCorrect: boolean | null;
  sgdAbsError: number | null;
  rewardScore: number | null;
}

export interface AatDecisionRecord {
  id: string;
  cycleId: string;
  symbol: string;
  timeframe: Timeframe;
  action: AatAction;
  confidence: number;
  expectedReturn: number;
  riskEstimate: number;
  strategyId: AatStrategyId | "ENSEMBLE";
  modelVersion: string;
  holdingHorizon: AatHorizon;
  regime: AatMarketRegime;
  reason: string;
  evidence: string[];
  rejectedAlternatives: string[];
  riskApproved: boolean;
  riskRejectionReason: string | null;
  executedOrderId: string | null;
  timestampUtc: string;
}

export interface AatOrderRecord {
  id: string;
  cycleId: string;
  idempotencyKey: string;
  symbol: string;
  side: "BUY" | "SELL";
  type: AatOrderType;
  state: AatOrderState;
  requestedQty: number;
  filledQty: number;
  referencePrice: number;
  fillPrice: number;
  executionPriceSource?: "L2_TOP_OF_BOOK" | "NEXT_BAR_OPEN" | "CLOSED_BAR_CLOSE_DELAYED" | "STOP_GAP_ADVERSE";
  notionalUsd: number;
  feeUsd: number;
  slippageUsd: number;
  spreadUsd: number;
  stopLossPrice: number | null;
  takeProfitPrice: number | null;
  strategyId: AatStrategyId | "ENSEMBLE" | "RISK_ENGINE";
  modelVersion: string;
  reason: string;
  rejectionReason: string | null;
  createdAtUtc: string;
  filledAtUtc: string | null;
}

export interface AatPositionRecord {
  symbol: string;
  instrumentIdentity?: AatInstrumentIdentity;
  quantity: number;
  avgEntryPrice: number;
  currentPrice: number;
  marketValueUsd: number;
  costBasisUsd: number;
  unrealizedPnlUsd: number;
  unrealizedPnlPct: number;
  stopLossPrice: number;
  takeProfitPrice: number;
  trailingStopPrice: number;
  strategyId: AatStrategyId | "ENSEMBLE";
  modelVersion: string;
  openedAtUtc: string;
  peakPrice: number;
  regimeAtEntry: AatMarketRegime;
}

export interface AatClosedTradeRecord {
  id: string;
  symbol: string;
  strategyId: AatStrategyId | "ENSEMBLE" | "RISK_ENGINE";
  modelVersion: string;
  entryPrice: number;
  exitPrice: number;
  quantity: number;
  grossPnlUsd: number;
  feesUsd: number;
  slippageUsd: number;
  netPnlUsd: number;
  returnPct: number;
  openedAtUtc: string;
  closedAtUtc: string;
  regimeAtEntry: AatMarketRegime;
  exitReason: string;
  rewardScore: number;
}

export interface AatLedgerEntry {
  id: string;
  cycleId: string;
  orderId: string | null;
  type: "INITIAL_DEPOSIT" | "BUY_FILL" | "SELL_FILL" | "FEE" | "SLIPPAGE";
  symbol: string | null;
  amountUsd: number; // signed delta to cash balance
  cashAfterUsd: number;
  note: string;
  timestampUtc: string;
}

export interface AatAccountingIncident {
  id: string;
  timestampUtc: string;
  severity: "WARNING" | "CRITICAL";
  diffUsd: number;
  message: string;
}

export interface AatAccountState {
  initialBalanceUsd: number;
  cashUsd: number;
  reservedCashUsd: number;
  availableCashUsd: number;
  positionsValueUsd: number;
  totalEquityUsd: number;
  peakEquityUsd: number;
  dailyStartEquityUsd: number;
  dailyStartDateUtc: string;
  realizedPnlUsd: number;
  unrealizedPnlUsd: number;
  totalFeesUsd: number;
  totalSlippageUsd: number;
  totalTurnoverUsd: number;
  currentDrawdownPct: number;
  maxDrawdownPct: number;
  dailyDrawdownPct: number;
  killSwitchTriggered: boolean;
  killSwitchReason: string | null;
  reconciled: boolean;
  reconciliationDiffUsd: number;
  accountingIncidents?: AatAccountingIncident[];
}

export interface AatModelProvenance {
  dataSource: string;
  dataClassificationsUsed: AatDataClassification[];
  symbolsUsed: string[];
  timeframe: Timeframe;
  trainStartUtc: string | null;
  trainEndUtc: string | null;
  samplesTrained: number;
  featureSchemaVersion: string;
  hyperparams: { lr: number; l2: number; hiddenSizes: [number, number] };
  validationMetrics: {
    directionalAccuracyPct: number | null;
    brierScore: number | null;
    meanAbsError: number | null;
  };
  recordedAtUtc: string;
}

export interface AatSerializedModelCheckpoint {
  version: string;
  architecture: "MLP_32_16_RELU_ADAM_3HEAD";
  featureSchemaVersion: string;
  seed: number;
  trainedSamples: number;
  fitSteps: number;
  createdAtUtc: string;
  updatedAtUtc: string;
  checksum: string;
  provenance?: AatModelProvenance | null;
  weights: {
    w1: number[]; // 20 x 32
    b1: number[]; // 32
    w2: number[]; // 32 x 16
    b2: number[]; // 16
    wDir: number[]; // 16 x 3
    bDir: number[]; // 3
    wRet: number[]; // 16
    bRet: number;
    wRisk: number[]; // 16
    bRisk: number;
  };
}

export interface AatSerializedSgdCheckpoint {
  version: string;
  featureSchemaVersion: string;
  trainedSamples: number;
  updatedAtUtc: string;
  wDir: number[]; // 3 x 20
  bDir: number[]; // 3
  wRet: number[]; // 20
  bRet: number;
}

export interface AatLinUcbState {
  featureDim: number;
  alpha: number;
  arms: Record<
    AatStrategyId,
    {
      aDiag: number[]; // diagonal approximation for compact RAM/storage
      b: number[];
      pulls: number;
      totalReward: number;
    }
  >;
}

export interface AatModelVersionMeta {
  version: string;
  role: "CHAMPION" | "CHALLENGER" | "ARCHIVED";
  architecture: string;
  featureSchemaVersion: string;
  trainedSamples: number;
  resolvedPredictions: number;
  directionalAccuracyPct: number;
  sgdDirectionalAccuracyPct: number;
  brierScore: number;
  meanAbsError: number;
  calibrationError: number;
  netReturnAfterCostsPct: number;
  maxDrawdownPct: number;
  createdAtUtc: string;
  promotedAtUtc: string | null;
  statusNote: string;
}

export interface AatTrainingRunRecord {
  id: string;
  cycleId: string;
  modelVersion: string;
  kind: "HISTORICAL_BOOTSTRAP" | "ONLINE_INCREMENTAL" | "CHALLENGER_UPDATE";
  samplesUsed: number;
  iterations: number;
  lossBefore: number;
  lossAfter: number;
  durationMs: number;
  timestampUtc: string;
  note: string;
}

export interface AatPromotionAuditRecord {
  id: string;
  candidateVersion: string;
  previousChampionVersion: string | null;
  decision: "PROMOTED" | "REJECTED" | "ROLLBACK";
  reason: string;
  timestampUtc: string;
}

export interface AatCycleAuditRecord {
  cycleId: string;
  idempotencyKey: string;
  trigger: "MANUAL" | "SCHEDULER" | "HEALTH_HOOK";
  status: "COMPLETED" | "PARTIAL" | "FAILED" | "SKIPPED_LOCKED" | "SKIPPED_PAUSED" | "SKIPPED_IDEMPOTENT";
  startedAtUtc: string;
  completedAtUtc: string;
  durationMs: number;
  stepsCompleted: number;
  assetsProcessed: number;
  predictionsCreated: number;
  predictionsResolved: number;
  ordersExecuted: number;
  ordersRejected: number;
  trainingSamplesAdded: number;
  error: string | null;
}

export interface AatReportRecord {
  id: string;
  period: "DAILY" | "WEEKLY" | "MATURITY";
  titleEn: string;
  titleFa: string;
  summaryEn: string;
  summaryFa: string;
  bullishScenario: string;
  bearishScenario: string;
  riskAlerts: string[];
  maturityState: AatMaturityState;
  evidenceProgress: {
    closedTrades: number;
    closedTradesTarget: number;
    evaluationDays: number;
    evaluationDaysTarget: number;
    distinctRegimes: number;
    distinctRegimesTarget: number;
  };
  disclaimer: string;
  createdAtUtc: string;
}

export interface AatNotificationRecord {
  id: string;
  dedupeKey: string;
  category: AatNotificationCategory;
  severity: "INFO" | "SUCCESS" | "WARNING" | "CRITICAL";
  symbol: string | null;
  modelVersion: string | null;
  titleEn: string;
  titleFa: string;
  bodyEn: string;
  bodyFa: string;
  timestampUtc: string;
  simulatedLabel: boolean;
}

export interface AatEquityPoint {
  tsUtc: string;
  equityUsd: number;
  cashUsd: number;
  drawdownPct: number;
  benchmarkBtcEquityUsd: number; // buy-and-hold BTC normalized to starting capital
}

export interface AatAnalyticsMetrics {
  totalReturnPct: number;
  annualizedReturnPct: number | null;
  maxDrawdownPct: number;
  sharpeRatio: number | null;
  sortinoRatio: number | null;
  calmarRatio: number | null;
  winRatePct: number;
  profitFactor: number | null;
  avgProfitUsd: number;
  avgLossUsd: number;
  expectancyUsd: number;
  closedTrades: number;
  turnoverRatio: number;
  totalCostsUsd: number;
  directionalAccuracyPct: number;
  sgdDirectionalAccuracyPct: number;
  brierScore: number | null;
  calibrationError: number | null;
  benchmarkBtcReturnPct: number;
  evaluationDays: number;
  distinctRegimesObserved: AatMarketRegime[];
  noTradeRatePct: number;
}

export interface AatPersistenceSnapshot {
  config: AatConfig;
  maturityState: AatMaturityState;
  agentPaused: boolean;
  startedAtUtc: string;
  lastCycleAtUtc: string | null;
  lastError: string | null;
  activeCycleId: string | null;
  account: AatAccountState;
  positions: AatPositionRecord[];
  orders: AatOrderRecord[];
  closedTrades: AatClosedTradeRecord[];
  ledger: AatLedgerEntry[];
  predictions: AatPredictionRecord[];
  decisions: AatDecisionRecord[];
  equityCurve: AatEquityPoint[];
  rewardHistory: Array<{ tsUtc: string; reward: number; source: string; symbol: string }>;
  trainingRuns: AatTrainingRunRecord[];
  modelVersions: AatModelVersionMeta[];
  promotions: AatPromotionAuditRecord[];
  championCheckpoint: AatSerializedModelCheckpoint;
  challengerCheckpoint: AatSerializedModelCheckpoint;
  previousChampionCheckpoint: AatSerializedModelCheckpoint | null;
  sgdCheckpoint: AatSerializedSgdCheckpoint;
  scaler: AatRunningScaler;
  bandit: AatLinUcbState;
  strategyStats: Record<AatStrategyId, AatStrategyPerformanceRecord>;
  marketHealth: Record<string, AatMarketHealth>;
  regimes: Record<string, AatRegimeAssessment>;
  newsItems: AatNewsSentimentItem[];
  cycles: AatCycleAuditRecord[];
  reports: AatReportRecord[];
  notifications: AatNotificationRecord[];
  processedIdempotencyKeys: string[];
  benchmarkStartBtcPrice: number | null;
  distinctRegimesSeen: AatMarketRegime[];
  totalDecisionEvaluations: number;
  noTradeEvaluations: number;
  championEnsembleWeights: { mlp: number; sgd: number; strategy: number };
  lastDailyReportDateUtc: string | null;
  lastWeeklyReportKeyUtc: string | null;
  // AAT v2.0 optional fields (strictly backwards-compatible with v1.0 snapshots)
  marketContexts?: Record<string, AatAdvancedMarketContext>;
  deskEvaluations?: Record<string, AatDeskEvaluation>;
  tradeJournal?: AatJournalEntry[];
  portfolioRisk?: AatPortfolioRiskSnapshot | null;
  executionSummary?: AatExecutionQualitySummary | null;
  strategyBacktests?: StrategyBacktestResult[];
  relativeStrengthRanking?: RelativeStrengthRankItem[];
  calibrationReport?: CalibrationReport | null;
  driftPsi?: number;
  validationReport?: MonteCarloStressResult | null;
  featureReturnRef?: number[];
  featureReturnCur?: number[];
  // Remediation: explicit account isolation, versioned recovery, closed-candle idempotency, learning governance
  accountId?: string;
  stateVersion?: number;
  snapshotChecksum?: string;
  lastProcessedClosedBarTimeBySymbol?: Record<string, number>;
  processedDecisionKeys?: string[];
  trainedPredictionIds?: string[];
  ordersTodayDateUtc?: string;
  ordersTodayCount?: number;
  learningDegraded?: boolean;
  learningDegradedReason?: string | null;
}

export interface AatStatusPayload {
  accountId?: string;
  recoveryState?: AatRecoveryState;
  stateVersion?: number;
  storageBackend: "turso" | "firestore" | "local-fallback";
  storageNotice: string | null;
  isCycleRunning: boolean;
  config: AatConfig;
  maturityState: AatMaturityState;
  agentPaused: boolean;
  startedAtUtc: string;
  lastCycleAtUtc: string | null;
  lastError: string | null;
  account: AatAccountState;
  analytics: AatAnalyticsMetrics;
  activeChampion: AatModelVersionMeta | null;
  activeChallenger: AatModelVersionMeta | null;
  ensembleWeights: { mlp: number; sgd: number; strategy: number };
  positions: AatPositionRecord[];
  latestDecisions: AatDecisionRecord[];
  latestCycle: AatCycleAuditRecord | null;
  marketHealth: AatMarketHealth[];
  regimes: AatRegimeAssessment[];
  newsItems: AatNewsSentimentItem[];
  equityCurve: AatEquityPoint[];
  rewardHistory: Array<{ tsUtc: string; reward: number; source: string; symbol: string }>;
  strategyStats: AatStrategyPerformanceRecord[];
  banditSummary: Array<{ strategyId: AatStrategyId; pulls: number; avgReward: number }>;
  cycles: AatCycleAuditRecord[];
  notifications: AatNotificationRecord[];
  reports: AatReportRecord[];
  advisorEligible: boolean;
  strictSafetyGuarantee: string;
  deskVersion?: "2.0.0";
  portfolioRisk?: AatPortfolioRiskSnapshot | null;
  driftPsi?: number;
  calibrationStatus?: CalibrationReport["status"];
  croVetoCount?: number;
  lastProcessedClosedBarTimeBySymbol?: Record<string, number>;
  learningDegraded?: boolean;
  learningDegradedReason?: string | null;
  schedulerHealth?: {
    configuredAccounts: number;
    globalKillSwitch: boolean;
    lastScheduledRunUtc: string | null;
  };
}
