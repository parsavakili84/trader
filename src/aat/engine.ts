/**
 * Autonomous AI Trader (AAT) v1.0.0 — Core Orchestrator & Self-Learning Engine.
 *
 * Implements the full lifecycle inspired by PkLavc/Autotrader + HKUDS/AI-Trader:
 * - Strictly causal feature engineering & anti-leakage delayed label resolution (1h/4h/24h).
 * - Real trainable MLP [20->32->16] + Online Linear SGD baseline + LinUCB contextual bandit.
 * - Evidence-based Maturity System (never declares maturity on elapsed time alone).
 * - Champion/Challenger promotion gates + rollback support.
 * - Deduplicated notifications, Daily/Weekly/Maturity reports, idempotent cycle execution.
 */

import { buildCausalFeatureVector, createInitialScaler, updateScaler } from "./features";
import { detectAatMarketRegime } from "./intelligence";
import {
  AAT_STRATEGY_IDS,
  AatMlpNetwork,
  AatOnlineLinearSgd,
  buildBanditContext,
  createInitialLinUcb,
  directionClassToIndex,
  returnToDirectionClass,
  scoreLinUcbArms,
  updateLinUcbArm,
  type AatLabeledSample,
} from "./models";
import {
  createInitialAccount,
  executeSimulatedBuy,
  executeSimulatedSell,
  markToMarketPositions,
  reconcileAccount,
  validateProposedSpotOrder,
} from "./riskAndLedger";
import { evaluateAllStrategies } from "./strategies";
import {
  createPostTradeJournalReviewEntry,
  createPreTradeJournalEntry,
  runTradingDeskCouncil,
  type AatDeskEvaluation,
  type AatJournalEntry,
} from "./deskAgents";
import {
  buildAdvancedMarketContext,
  type AatAdvancedMarketContext,
  type AatOrderBookSnapshot,
} from "./marketContext";
import {
  computeCalibrationReport,
  computePsi,
  evaluateMetaLabelGate,
  runMonteCarloStressTest,
  type CalibrationReport,
  type MonteCarloStressResult,
} from "./quantValidation";
import {
  computePortfolioRiskSnapshot,
  estimateMarketImpactBps,
  type AatExecutionQualitySummary,
  type AatPortfolioRiskSnapshot,
} from "./riskPortfolioV2";
import {
  computeRelativeStrengthRanking,
  evaluateExtendedStrategies,
  isStrategyRegimeCompatible,
  runIndependentStrategyBacktest,
  STRATEGY_REGISTRY_V2,
  type RelativeStrengthRankItem,
  type StrategyBacktestResult,
} from "./strategiesV2";
import type { OhlcBar } from "../quant/types";
import {
  AAT_FEATURE_SCHEMA_VERSION,
  AAT_HORIZON_MS,
  assertPaperOnlyConfig,
  DEFAULT_AAT_CONFIG,
  DEFAULT_AAT_LEARNING_CALIBRATION,
  type AatAccountState,
  type AatAnalyticsMetrics,
  type AatClosedTradeRecord,
  type AatConfig,
  type AatCycleAuditRecord,
  type AatDataClassification,
  type AatDecisionRecord,
  type AatEquityPoint,
  type AatHorizon,
  type AatLearningCalibrationConfig,
  type AatLedgerEntry,
  type AatLinUcbState,
  type AatMarketHealth,
  type AatMarketRegime,
  type AatMaturityState,
  type AatModelProvenance,
  type AatModelVersionMeta,
  type AatNewsSentimentItem,
  type AatNotificationCategory,
  type AatNotificationRecord,
  type AatOrderRecord,
  type AatPersistenceSnapshot,
  type AatPositionRecord,
  type AatPredictionRecord,
  type AatPromotionAuditRecord,
  type AatRecoveryState,
  type AatRegimeAssessment,
  type AatReportRecord,
  type AatRunningScaler,
  type AatSerializedModelCheckpoint,
  type AatStatusPayload,
  type AatStrategyId,
  type AatStrategyPerformanceRecord,
  type AatTrainingRunRecord,
  type AatValidatedSeries,
} from "./types";

const MAX_ORDERS = 160;
const MAX_CLOSED = 180;
const MAX_LEDGER = 260;
const MAX_PREDICTIONS = 220;
const MAX_DECISIONS = 140;
const MAX_EQUITY = 220;
const MAX_REWARDS = 180;
const MAX_TRAINING_RUNS = 80;
const MAX_CYCLES = 80;
const MAX_REPORTS = 40;
const MAX_NOTIFICATIONS = 100;
const MAX_IDEMPOTENCY = 120;

const SAFETY_GUARANTEE =
  "SIMULATED PAPER TRADING ONLY — Zero brokerage connections, zero real orders, zero shorting, zero leverage.";

const ALL_REGIMES: AatMarketRegime[] = [
  "TRENDING_BULL",
  "TRENDING_BEAR",
  "SIDEWAYS_RANGE",
  "HIGH_VOLATILITY",
  "LOW_VOLATILITY_SQUEEZE",
];

function r2(v: number): number {
  return Math.round((Number.isFinite(v) ? v : 0) * 100) / 100;
}

function r4(v: number): number {
  return Math.round((Number.isFinite(v) ? v : 0) * 10000) / 10000;
}

function createEmptyStrategyStats(): Record<AatStrategyId, AatStrategyPerformanceRecord> {
  const out = {} as Record<AatStrategyId, AatStrategyPerformanceRecord>;
  for (const id of AAT_STRATEGY_IDS) {
    const byRegime = {} as AatStrategyPerformanceRecord["byRegime"];
    for (const reg of ALL_REGIMES) byRegime[reg] = { trades: 0, wins: 0, netPnlUsd: 0 };
    out[id] = {
      strategyId: id,
      signalsGenerated: 0,
      tradesExecuted: 0,
      wins: 0,
      losses: 0,
      totalPnlUsd: 0,
      totalTurnoverUsd: 0,
      maxDrawdownPct: 0,
      avgReward: 0,
      winRatePct: 0,
      weight: 0.2,
      byRegime,
    };
  }
  return out;
}

export function sanitizeLearningCalibration(
  input: Partial<AatLearningCalibrationConfig> | null | undefined,
  current: AatLearningCalibrationConfig = DEFAULT_AAT_LEARNING_CALIBRATION
): AatLearningCalibrationConfig {
  const num = (v: unknown, lo: number, hi: number, fallback: number) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : fallback;
  };
  const src = input ?? {};
  const psiPauseThreshold = r4(num(src.psiPauseThreshold, 0.25, 5.0, current.psiPauseThreshold));
  const psiResumeThreshold = r4(
    Math.min(psiPauseThreshold, num(src.psiResumeThreshold, 0.01, psiPauseThreshold, current.psiResumeThreshold))
  );
  const metaLabelSoftPsiThreshold = r4(
    num(src.metaLabelSoftPsiThreshold, 0.05, 3.0, current.metaLabelSoftPsiThreshold)
  );
  const metaLabelHardPsiThreshold = r4(
    Math.max(
      metaLabelSoftPsiThreshold,
      num(src.metaLabelHardPsiThreshold, metaLabelSoftPsiThreshold, 5.0, current.metaLabelHardPsiThreshold)
    )
  );

  const rawW = src.manualEnsembleWeights ?? current.manualEnsembleWeights;
  const wMlp = Math.max(0, Math.min(1, Number.isFinite(Number(rawW?.mlp)) ? Number(rawW.mlp) : current.manualEnsembleWeights.mlp));
  const wSgd = Math.max(0, Math.min(1, Number.isFinite(Number(rawW?.sgd)) ? Number(rawW.sgd) : current.manualEnsembleWeights.sgd));
  const wStrat = Math.max(0, Math.min(1, Number.isFinite(Number(rawW?.strategy)) ? Number(rawW.strategy) : current.manualEnsembleWeights.strategy));
  const wSum = wMlp + wSgd + wStrat;
  const normMlp = wSum > 1e-6 ? r4(wMlp / wSum) : 0.4;
  const normSgd = wSum > 1e-6 ? r4(wSgd / wSum) : 0.25;
  const normStrat = wSum > 1e-6 ? r4(Math.max(0, 1 - normMlp - normSgd)) : 0.35;

  return {
    learningControlMode:
      src.learningControlMode === "AUTO_DEFAULT" ||
      src.learningControlMode === "AUTO_CALIBRATED" ||
      src.learningControlMode === "MANUAL"
        ? src.learningControlMode
        : current.learningControlMode,
    manualLearningEnabled:
      typeof src.manualLearningEnabled === "boolean" ? src.manualLearningEnabled : current.manualLearningEnabled,
    autoPauseOnDriftEnabled:
      typeof src.autoPauseOnDriftEnabled === "boolean"
        ? src.autoPauseOnDriftEnabled
        : current.autoPauseOnDriftEnabled,
    psiPauseThreshold,
    psiResumeThreshold,
    psiRefWindowBars: Math.round(num(src.psiRefWindowBars, 40, 400, current.psiRefWindowBars)),
    psiCurWindowBars: Math.round(num(src.psiCurWindowBars, 8, 120, current.psiCurWindowBars)),
    psiBins: Math.round(num(src.psiBins, 4, 24, current.psiBins)),

    mlpChampionLr: r4(num(src.mlpChampionLr, 0.0001, 0.05, current.mlpChampionLr)),
    mlpChallengerLr: r4(num(src.mlpChallengerLr, 0.0001, 0.05, current.mlpChallengerLr)),
    mlpL2Reg: num(src.mlpL2Reg, 0, 0.05, current.mlpL2Reg),
    mlpMaxIterations: Math.round(num(src.mlpMaxIterations, 1, 8, current.mlpMaxIterations)),
    mlpBatchSize: Math.round(num(src.mlpBatchSize, 4, 64, current.mlpBatchSize)),
    sgdLr: r4(num(src.sgdLr, 0.0005, 0.1, current.sgdLr)),
    sgdL2Reg: num(src.sgdL2Reg, 0, 0.05, current.sgdL2Reg),
    banditAlpha: r4(num(src.banditAlpha, 0.02, 2.5, current.banditAlpha)),
    directionNeutralBand: num(src.directionNeutralBand, 0.0002, 0.02, current.directionNeutralBand),

    metaLabelAcceptThreshold: r4(num(src.metaLabelAcceptThreshold, 0.2, 0.9, current.metaLabelAcceptThreshold)),
    metaLabelMinNetEdgeBps: r2(num(src.metaLabelMinNetEdgeBps, -50, 100, current.metaLabelMinNetEdgeBps)),
    metaLabelSoftPsiThreshold,
    metaLabelHardPsiThreshold,
    metaLabelMaxEceThreshold: r4(num(src.metaLabelMaxEceThreshold, 0.03, 0.5, current.metaLabelMaxEceThreshold)),
    croDriftVetoEnabled:
      typeof src.croDriftVetoEnabled === "boolean" ? src.croDriftVetoEnabled : current.croDriftVetoEnabled,
    croDriftVetoThreshold: r4(num(src.croDriftVetoThreshold, 0.05, 5.0, current.croDriftVetoThreshold)),
    criticDriftWarningThreshold: r4(
      num(src.criticDriftWarningThreshold, 0.05, 5.0, current.criticDriftWarningThreshold)
    ),
    croMaxFomoAtr: r2(num(src.croMaxFomoAtr, 0.5, 10.0, current.croMaxFomoAtr)),
    croMaxCriticObjections: Math.round(num(src.croMaxCriticObjections, 1, 10, current.croMaxCriticObjections)),
    portfolioHeatLimitPct: r2(num(src.portfolioHeatLimitPct, 0.2, 10.0, current.portfolioHeatLimitPct)),

    ensembleWeightMode:
      src.ensembleWeightMode === "AUTO_ADAPTIVE" || src.ensembleWeightMode === "MANUAL"
        ? src.ensembleWeightMode
        : current.ensembleWeightMode,
    manualEnsembleWeights: { mlp: normMlp, sgd: normSgd, strategy: normStrat },
    buyScoreThreshold: r4(num(src.buyScoreThreshold, 0.01, 0.95, current.buyScoreThreshold)),
    sellScoreThreshold: r4(num(src.sellScoreThreshold, -0.95, -0.01, current.sellScoreThreshold)),
    reduceScoreThreshold: r4(num(src.reduceScoreThreshold, -0.95, 0.05, current.reduceScoreThreshold)),
    rewardCorrectDirBonus: r4(num(src.rewardCorrectDirBonus, 0.05, 2.0, current.rewardCorrectDirBonus)),
    rewardWrongDirPenalty: r4(num(src.rewardWrongDirPenalty, -2.0, 0, current.rewardWrongDirPenalty)),
    rewardAbsErrorMultiplier: r2(num(src.rewardAbsErrorMultiplier, 0, 50, current.rewardAbsErrorMultiplier)),
    challengerPromotionMinResolved: Math.round(
      num(src.challengerPromotionMinResolved, 5, 200, current.challengerPromotionMinResolved)
    ),
    challengerPromotionMinBrierGain: r4(
      num(src.challengerPromotionMinBrierGain, 0, 0.25, current.challengerPromotionMinBrierGain)
    ),
    challengerPromotionMaxEce: r4(
      num(src.challengerPromotionMaxEce, 0.02, 0.5, current.challengerPromotionMaxEce)
    ),
  };
}

export function sanitizeAatConfig(input: Partial<AatConfig>, current: AatConfig = DEFAULT_AAT_CONFIG): AatConfig {
  const allowedAssets = new Set(["BTCUSDT", "ETHUSDT", "SOLUSDT", "BNBUSDT", "XRPUSDT", "ADAUSDT", "DOGEUSDT", "AVAXUSDT"]);
  const rawAssets = Array.isArray(input.assets) ? input.assets : current.assets;
  const assets = Array.from(
    new Set(
      rawAssets
        .map((a) => String(a).toUpperCase().replace(/[^A-Z0-9]/g, ""))
        .filter((a) => allowedAssets.has(a))
    )
  ).slice(0, 6);

  const rawSuspended = Array.isArray(input.suspendedSymbols)
    ? input.suspendedSymbols
    : current.suspendedSymbols ?? [];
  const suspendedSymbols = Array.from(
    new Set(
      rawSuspended
        .map((a) => String(a).toUpperCase().replace(/[^A-Z0-9]/g, ""))
        .filter((a) => allowedAssets.has(a))
    )
  );

  const num = (v: unknown, lo: number, hi: number, fallback: number) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : fallback;
  };

  const sanitized: AatConfig = {
    ...DEFAULT_AAT_CONFIG,
    mode: "PAPER_TRADING",
    executionMode: "PAPER_SPOT_LONG_ONLY",
    liveTrading: false,
    allowShortPositions: false,
    allowLeverage: false,
    allowMargin: false,
    allowRealOrders: false,
    startingVirtualCapital: r2(num(input.startingVirtualCapital, 500, 1_000_000, current.startingVirtualCapital)),
    assets: assets.length > 0 ? assets : current.assets,
    decisionTimeframe:
      input.decisionTimeframe === "15m" || input.decisionTimeframe === "1h" || input.decisionTimeframe === "4h" || input.decisionTimeframe === "1d"
        ? input.decisionTimeframe
        : current.decisionTimeframe,
    maxOpenPositions: Math.round(num(input.maxOpenPositions, 1, 5, current.maxOpenPositions)),
    maxPositionAllocation: r4(num(input.maxPositionAllocation, 0.05, 0.25, current.maxPositionAllocation)),
    maxPositionNotionalUsd: r2(
      num(input.maxPositionNotionalUsd, 100, 250_000, current.maxPositionNotionalUsd ?? DEFAULT_AAT_CONFIG.maxPositionNotionalUsd ?? 5_000)
    ),
    minCashReserve: r4(num(input.minCashReserve, 0.1, 0.6, current.minCashReserve)),
    maxRiskPerTrade: r4(num(input.maxRiskPerTrade, 0.001, 0.02, current.maxRiskPerTrade)),
    maxDailyDrawdown: r4(num(input.maxDailyDrawdown, 0.01, 0.1, current.maxDailyDrawdown)),
    maxPortfolioDrawdown: r4(num(input.maxPortfolioDrawdown, 0.05, 0.35, current.maxPortfolioDrawdown)),
    maxOrderFrequencyPerDay: Math.round(
      num(input.maxOrderFrequencyPerDay, 1, 100, current.maxOrderFrequencyPerDay ?? DEFAULT_AAT_CONFIG.maxOrderFrequencyPerDay ?? 24)
    ),
    maxPermittedSlippageBps: r2(
      num(input.maxPermittedSlippageBps, 2, 100, current.maxPermittedSlippageBps ?? DEFAULT_AAT_CONFIG.maxPermittedSlippageBps ?? 35)
    ),
    suspendedSymbols,
    riskConfigVersion: Math.max(1, Math.round(num(input.riskConfigVersion, 1, 1_000_000, current.riskConfigVersion ?? 1))),
    tradingFeeBps: r2(num(input.tradingFeeBps, 0, 50, current.tradingFeeBps)),
    slippageBps: r2(num(input.slippageBps, 0, 50, current.slippageBps)),
    cycleIntervalMinutes: Math.round(num(input.cycleIntervalMinutes, 5, 120, current.cycleIntervalMinutes)),
    maxStaleMinutes: Math.round(num(input.maxStaleMinutes, 30, 1440, current.maxStaleMinutes)),
    minDecisionConfidence: r4(num(input.minDecisionConfidence, 0.35, 0.85, current.minDecisionConfidence)),
    newsEnabled: typeof input.newsEnabled === "boolean" ? input.newsEnabled : current.newsEnabled,
    learningCalibration: sanitizeLearningCalibration(
      input.learningCalibration,
      current.learningCalibration ?? DEFAULT_AAT_LEARNING_CALIBRATION
    ),
  };
  assertPaperOnlyConfig(sanitized);
  return sanitized;
}

export class AutonomousTraderEngine {
  public accountId = "default";
  public stateVersion = 0;
  public config: AatConfig;
  public maturityState: AatMaturityState = "INITIALIZING";
  public agentPaused = false;
  public startedAtUtc: string;
  public lastCycleAtUtc: string | null = null;
  public lastError: string | null = null;
  public activeCycleId: string | null = null;

  public account: AatAccountState;
  public positions: AatPositionRecord[] = [];
  public orders: AatOrderRecord[] = [];
  public closedTrades: AatClosedTradeRecord[] = [];
  public ledger: AatLedgerEntry[] = [];
  public predictions: AatPredictionRecord[] = [];
  public decisions: AatDecisionRecord[] = [];
  public equityCurve: AatEquityPoint[] = [];
  public rewardHistory: Array<{ tsUtc: string; reward: number; source: string; symbol: string }> = [];
  public trainingRuns: AatTrainingRunRecord[] = [];
  public modelVersions: AatModelVersionMeta[] = [];
  public promotions: AatPromotionAuditRecord[] = [];

  public champion: AatMlpNetwork;
  public challenger: AatMlpNetwork;
  public previousChampionCheckpoint: AatSerializedModelCheckpoint | null = null;
  public sgd: AatOnlineLinearSgd;
  public scaler: AatRunningScaler;
  public bandit: AatLinUcbState;
  public strategyStats: Record<AatStrategyId, AatStrategyPerformanceRecord>;

  public marketHealth: Record<string, AatMarketHealth> = {};
  public regimes: Record<string, AatRegimeAssessment> = {};
  public newsItems: AatNewsSentimentItem[] = [];
  public cycles: AatCycleAuditRecord[] = [];
  public reports: AatReportRecord[] = [];
  public notifications: AatNotificationRecord[] = [];
  public processedIdempotencyKeys: string[] = [];
  public lastProcessedClosedBarTimeBySymbol: Record<string, number> = {};
  public processedDecisionKeys: string[] = [];
  public trainedPredictionIds: string[] = [];
  public ordersTodayDateUtc = "";
  public ordersTodayCount = 0;
  public learningDegraded = false;
  public learningDegradedReason: string | null = null;

  public benchmarkStartBtcPrice: number | null = null;
  public distinctRegimesSeen: AatMarketRegime[] = [];
  public totalDecisionEvaluations = 0;
  public noTradeEvaluations = 0;
  public championEnsembleWeights = { mlp: 0.4, sgd: 0.25, strategy: 0.35 };
  public lastDailyReportDateUtc: string | null = null;
  public lastWeeklyReportKeyUtc: string | null = null;

  // AAT v2.0 Desk State
  public marketContexts: Record<string, AatAdvancedMarketContext> = {};
  public deskEvaluations: Record<string, AatDeskEvaluation> = {};
  public tradeJournal: AatJournalEntry[] = [];
  public portfolioRisk: AatPortfolioRiskSnapshot | null = null;
  public executionSummary: AatExecutionQualitySummary | null = null;
  public strategyBacktests: StrategyBacktestResult[] = [];
  public relativeStrengthRanking: RelativeStrengthRankItem[] = [];
  public calibrationReport: CalibrationReport | null = null;
  public driftPsi = 0;
  public psiPausedConsecutiveCycles = 0;
  public validationReport: MonteCarloStressResult | null = null;
  public featureReturnRef: number[] = [];
  public featureReturnCur: number[] = [];
  private latestSeriesBars: Record<string, OhlcBar[]> = {};

  private pendingNotifications: AatNotificationRecord[] = [];

  constructor(initialConfig?: Partial<AatConfig>) {
    this.config = sanitizeAatConfig(initialConfig ?? {}, DEFAULT_AAT_CONFIG);
    const now = new Date().toISOString();
    this.startedAtUtc = now;

    const { account, depositEntry } = createInitialAccount(this.config.startingVirtualCapital, now);
    this.account = account;
    this.ledger = [depositEntry];

    const cal = this.getEffectiveLearningCalibration();
    this.champion = new AatMlpNetwork("model_0001", 42);
    this.challenger = new AatMlpNetwork("model_0002_cand", 137);
    this.sgd = new AatOnlineLinearSgd("sgd_v1");
    this.scaler = createInitialScaler();
    this.bandit = createInitialLinUcb(cal.banditAlpha);
    this.strategyStats = createEmptyStrategyStats();
    this.updateEnsembleWeights();
    this.reevaluateLearningState();

    this.modelVersions = [
      {
        version: this.champion.version,
        role: "CHAMPION",
        architecture: "MLP [20 -> 32 -> 16] ReLU/AdamW/L2 (3 Heads)",
        featureSchemaVersion: "aat_feat_v1",
        trainedSamples: 0,
        resolvedPredictions: 0,
        directionalAccuracyPct: 0,
        sgdDirectionalAccuracyPct: 0,
        brierScore: 0.66,
        meanAbsError: 0,
        calibrationError: 0,
        netReturnAfterCostsPct: 0,
        maxDrawdownPct: 0,
        createdAtUtc: now,
        promotedAtUtc: now,
        statusNote: "Initialized cold — awaiting real market observations and historical bootstrap.",
      },
      {
        version: this.challenger.version,
        role: "CHALLENGER",
        architecture: "MLP [20 -> 32 -> 16] ReLU/AdamW/L2 (Experimental)",
        featureSchemaVersion: "aat_feat_v1",
        trainedSamples: 0,
        resolvedPredictions: 0,
        directionalAccuracyPct: 0,
        sgdDirectionalAccuracyPct: 0,
        brierScore: 0.66,
        meanAbsError: 0,
        calibrationError: 0,
        netReturnAfterCostsPct: 0,
        maxDrawdownPct: 0,
        createdAtUtc: now,
        promotedAtUtc: null,
        statusNote: "Isolated challenger collecting out-of-sample evidence.",
      },
    ];

    this.equityCurve.push({
      tsUtc: now,
      equityUsd: this.account.totalEquityUsd,
      cashUsd: this.account.cashUsd,
      drawdownPct: 0,
      benchmarkBtcEquityUsd: this.account.initialBalanceUsd,
    });
  }

  public emitNotification(params: {
    dedupeKey: string;
    category: AatNotificationCategory;
    severity: AatNotificationRecord["severity"];
    symbol?: string | null;
    modelVersion?: string | null;
    titleEn: string;
    titleFa: string;
    bodyEn: string;
    bodyFa: string;
    simulatedLabel?: boolean;
  }): void {
    if (this.notifications.some((n) => n.dedupeKey === params.dedupeKey)) return;
    const item: AatNotificationRecord = {
      id: `notif-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      dedupeKey: params.dedupeKey,
      category: params.category,
      severity: params.severity,
      symbol: params.symbol ?? null,
      modelVersion: params.modelVersion ?? this.champion.version,
      titleEn: params.titleEn,
      titleFa: params.titleFa,
      bodyEn: params.bodyEn,
      bodyFa: params.bodyFa,
      timestampUtc: new Date().toISOString(),
      simulatedLabel: params.simulatedLabel ?? true,
    };
    this.notifications.unshift(item);
    if (this.notifications.length > MAX_NOTIFICATIONS) {
      this.notifications.length = MAX_NOTIFICATIONS;
    }
    this.pendingNotifications.push(item);
  }

  public drainPendingNotifications(): AatNotificationRecord[] {
    if (this.pendingNotifications.length === 0) return [];
    const copy = this.pendingNotifications.slice();
    this.pendingNotifications = [];
    return copy;
  }

  public getEffectiveLearningCalibration(): AatLearningCalibrationConfig {
    const raw = this.config.learningCalibration ?? DEFAULT_AAT_LEARNING_CALIBRATION;
    if (raw.learningControlMode === "AUTO_DEFAULT") {
      return {
        ...DEFAULT_AAT_LEARNING_CALIBRATION,
        manualEnsembleWeights: { ...DEFAULT_AAT_LEARNING_CALIBRATION.manualEnsembleWeights },
        learningControlMode: "AUTO_DEFAULT",
      };
    }
    return raw;
  }

  public rebaselinePsiReference(): void {
    if (this.featureReturnCur.length >= 8) {
      this.featureReturnRef = [...this.featureReturnCur];
    } else if (this.featureReturnRef.length === 0 && this.featureReturnCur.length > 0) {
      this.featureReturnRef = [...this.featureReturnCur];
    }
    this.driftPsi = 0;
    this.psiPausedConsecutiveCycles = 0;
    this.learningDegraded = false;
    this.learningDegradedReason = null;
    const curLr = this.config.learningCalibration?.mlpChampionLr ?? 0.0035;
    if (this.config.learningCalibration) {
      this.config.learningCalibration.mlpChampionLr = Math.max(0.0005, r4(curLr * 0.9));
    }
    this.emitNotification({
      dedupeKey: `psi-rebaseline-${Date.now()}`,
      category: "MODEL_DEGRADED",
      severity: "INFO",
      titleEn: "PSI Drift Baseline Reset & Learning Resumed",
      titleFa: "بازنشانی مبنای انحراف و ادامه یادگیری",
      bodyEn: "Market feature baseline was re-calibrated. Online MLP learning is active again.",
      bodyFa: "مبنای انحراف ویژگی‌های بازار کالیبره مجدد شد. یادگیری آنلاین MLP از سر گرفته شد.",
    });
  }

  public reevaluateLearningState(): void {
    const cal = this.getEffectiveLearningCalibration();
    if (cal.learningControlMode === "MANUAL") {
      if (cal.manualLearningEnabled) {
        this.learningDegraded = false;
        this.learningDegradedReason = null;
      } else {
        this.learningDegraded = true;
        this.learningDegradedReason =
          "Online learning manually paused by operator override (MANUAL mode OFF).";
      }
      return;
    }

    if (!cal.autoPauseOnDriftEnabled) {
      this.learningDegraded = false;
      this.psiPausedConsecutiveCycles = 0;
      this.learningDegradedReason = null;
      return;
    }

    if (this.driftPsi >= cal.psiPauseThreshold) {
      this.learningDegraded = true;
      this.psiPausedConsecutiveCycles++;
      if (this.psiPausedConsecutiveCycles >= 24) {
        this.rebaselinePsiReference();
        return;
      }
      this.learningDegradedReason = `Severe distribution shift detected (PSI=${this.driftPsi.toFixed(2)} >= ${cal.psiPauseThreshold.toFixed(2)}); online MLP updates paused.`;
    } else if (this.learningDegraded && this.driftPsi < cal.psiResumeThreshold) {
      this.learningDegraded = false;
      this.psiPausedConsecutiveCycles = 0;
      this.learningDegradedReason = null;
    } else if (!this.learningDegraded) {
      this.psiPausedConsecutiveCycles = 0;
      this.learningDegradedReason = null;
    }
  }

  public applyConfigUpdate(patch: Partial<AatConfig>): AatConfig {
    const nextPatch: Partial<AatConfig> = { ...patch };
    if (patch.learningCalibration) {
      nextPatch.learningCalibration = sanitizeLearningCalibration(
        patch.learningCalibration,
        this.config.learningCalibration ?? DEFAULT_AAT_LEARNING_CALIBRATION
      );
    }
    this.config = sanitizeAatConfig(
      { ...nextPatch, riskConfigVersion: (this.config.riskConfigVersion ?? 1) + 1 },
      this.config
    );
    const cal = this.getEffectiveLearningCalibration();
    this.bandit.alpha = cal.banditAlpha;
    this.updateEnsembleWeights();
    this.reevaluateLearningState();
    return this.config;
  }

  private recordRegimeSeen(regime: AatMarketRegime): void {
    if (!this.distinctRegimesSeen.includes(regime)) {
      this.distinctRegimesSeen.push(regime);
    }
  }

  /**
   * Stage 1: Historical chronological bootstrap strictly on REAL OHLCV candles.
   * Zero future leakage: scaler and models fit oldest-to-newest with completed horizons only.
   * Rejects synthetic/demo/invalid/incomplete data from training.
   */
  public bootstrapFromHistoricalSeries(seriesList: AatValidatedSeries[], nowMs = Date.now()): {
    samplesTrained: number;
    lossBefore: number;
    lossAfter: number;
  } {
    const trainSamples: AatLabeledSample[] = [];
    const horizonBars = 4; // 4h horizon for 1h candles during initial bootstrap
    const symbolsUsed: string[] = [];
    const classesUsed = new Set<AatDataClassification>();
    let minBarSec = Infinity;
    let maxBarSec = 0;
    let providerName = "binance-spot";

    for (const series of seriesList) {
      const cls = series.dataClassification ?? series.health.dataClassification ?? "LIVE";
      if (cls === "SYNTHETIC" || cls === "DEMO" || cls === "INVALID" || cls === "MISSING" || cls === "INCOMPLETE") {
        continue;
      }
      const bars = series.bars;
      if (bars.length < 100) continue;
      symbolsUsed.push(series.symbol);
      classesUsed.add(cls);
      if (series.provider) providerName = series.provider;
      const step = Math.max(1, Math.floor((bars.length - 60) / 160));
      // Reserve last 24 bars purely out-of-sample (never leak recent horizon into bootstrap)
      const trainEnd = bars.length - Math.max(horizonBars + 2, 24);
      for (let i = 55; i < trainEnd; i += step) {
        const futureIdx = i + horizonBars;
        if (futureIdx >= trainEnd) break;
        if (bars[i].time < minBarSec) minBarSec = bars[i].time;
        if (bars[i].time > maxBarSec) maxBarSec = bars[i].time;
        const reg = detectAatMarketRegime(series.symbol, bars.slice(0, i + 1), bars[i].time * 1000);
        const feat = buildCausalFeatureVector({
          bars,
          endIdx: i,
          regime: reg.regime,
          spreadBps: series.health.spreadBpsEstimate,
          scaler: this.scaler,
        });
        if (!feat) continue;
        this.scaler = updateScaler(this.scaler, feat.raw);
        const fwdRet = (bars[futureIdx].close - bars[i].close) / bars[i].close;
        const fwdVol = Math.max(0.001, Math.abs(fwdRet));
        const labelStr = returnToDirectionClass(fwdRet, 0.003);
        const sample: AatLabeledSample = {
          x: feat.normalized,
          directionClass: directionClassToIndex(labelStr),
          forwardReturn: fwdRet,
          forwardRisk: fwdVol,
        };
        trainSamples.push(sample);
        this.sgd.partialFit(sample, 0.01);
        this.recordRegimeSeen(reg.regime);
      }
    }

    if (trainSamples.length === 0) {
      return { samplesTrained: 0, lossBefore: 0, lossAfter: 0 };
    }

    const t0 = Date.now();
    const res = this.champion.trainBatch(trainSamples, { maxIterations: 5, batchSize: 32, lr: 0.0035 });
    this.challenger.trainBatch(trainSamples, { maxIterations: 5, batchSize: 32, lr: 0.005 });

    const provenance: AatModelProvenance = {
      dataSource: providerName,
      dataClassificationsUsed: Array.from(classesUsed),
      symbolsUsed,
      timeframe: this.config.decisionTimeframe,
      trainStartUtc: Number.isFinite(minBarSec) ? new Date(minBarSec * 1000).toISOString() : null,
      trainEndUtc: maxBarSec > 0 ? new Date(maxBarSec * 1000).toISOString() : null,
      samplesTrained: trainSamples.length,
      featureSchemaVersion: AAT_FEATURE_SCHEMA_VERSION,
      hyperparams: { lr: 0.0035, l2: 1e-4, hiddenSizes: [32, 16] },
      validationMetrics: { directionalAccuracyPct: null, brierScore: null, meanAbsError: null },
      recordedAtUtc: new Date(nowMs).toISOString(),
    };
    this.champion.setProvenance(provenance);
    this.challenger.setProvenance({ ...provenance, hyperparams: { lr: 0.005, l2: 1e-4, hiddenSizes: [32, 16] } });

    this.trainingRuns.unshift({
      id: `trn-boot-${Date.now()}`,
      cycleId: "bootstrap",
      modelVersion: this.champion.version,
      kind: "HISTORICAL_BOOTSTRAP",
      samplesUsed: trainSamples.length,
      iterations: res.iterations,
      lossBefore: res.lossBefore,
      lossAfter: res.lossAfter,
      durationMs: Math.max(1, Date.now() - t0),
      timestampUtc: new Date(nowMs).toISOString(),
      note: `Chronological real-market bootstrap across ${symbolsUsed.length} symbol(s) (last 24 bars held OOS).`,
    });
    if (this.trainingRuns.length > MAX_TRAINING_RUNS) this.trainingRuns.length = MAX_TRAINING_RUNS;

    this.syncModelMetadata();
    this.recomputeMaturityState();
    this.emitNotification({
      dedupeKey: `boot-${this.champion.version}`,
      category: "TRAINING_COMPLETE",
      severity: "INFO",
      titleEn: `Bootstrap training completed (${trainSamples.length} samples)`,
      titleFa: `آموزش اولیه تکمیل شد (${trainSamples.length} نمونه واقعی)`,
      bodyEn: `MLP loss ${res.lossBefore.toFixed(3)} → ${res.lossAfter.toFixed(3)}. Status: ${this.maturityState}.`,
      bodyFa: `خطای شبکه عصبی از ${res.lossBefore.toFixed(3)} به ${res.lossAfter.toFixed(3)} رسید.`,
      simulatedLabel: false,
    });

    return { samplesTrained: trainSamples.length, lossBefore: res.lossBefore, lossAfter: res.lossAfter };
  }

  /**
   * Executes one complete, idempotent, resumable autonomous cycle (23-step architecture).
   */
  public runCycle(params: {
    cycleId: string;
    idempotencyKey: string;
    trigger: AatCycleAuditRecord["trigger"];
    seriesList: AatValidatedSeries[];
    newsItems?: AatNewsSentimentItem[];
    orderBooks?: Record<string, AatOrderBookSnapshot>;
    nowMs?: number;
    globalKillSwitchActive?: boolean;
  }): AatCycleAuditRecord {
    assertPaperOnlyConfig(this.config);
    const nowMs = params.nowMs ?? Date.now();
    const startedAtUtc = new Date(nowMs).toISOString();
    const t0 = Date.now();

    if (this.agentPaused) {
      return {
        cycleId: params.cycleId,
        idempotencyKey: params.idempotencyKey,
        trigger: params.trigger,
        status: "SKIPPED_PAUSED",
        startedAtUtc,
        completedAtUtc: startedAtUtc,
        durationMs: 0,
        stepsCompleted: 0,
        assetsProcessed: 0,
        predictionsCreated: 0,
        predictionsResolved: 0,
        ordersExecuted: 0,
        ordersRejected: 0,
        trainingSamplesAdded: 0,
        error: "Agent is paused.",
      };
    }

    // Idempotency guard: replay of the exact same key NEVER duplicates orders
    if (this.processedIdempotencyKeys.includes(params.idempotencyKey)) {
      return {
        cycleId: params.cycleId,
        idempotencyKey: params.idempotencyKey,
        trigger: params.trigger,
        status: "SKIPPED_IDEMPOTENT",
        startedAtUtc,
        completedAtUtc: startedAtUtc,
        durationMs: 0,
        stepsCompleted: 0,
        assetsProcessed: 0,
        predictionsCreated: 0,
        predictionsResolved: 0,
        ordersExecuted: 0,
        ordersRejected: 0,
        trainingSamplesAdded: 0,
        error: null,
      };
    }

    this.activeCycleId = params.cycleId;
    let stepsCompleted = 0;
    let predictionsCreated = 0;
    let predictionsResolved = 0;
    let ordersExecuted = 0;
    let ordersRejected = 0;
    let trainingSamplesAdded = 0;
    let assetsProcessed = 0;

    try {
      // Update optional news (strict anti-lookahead: ignore anything published in the future)
      if (params.newsItems && this.config.newsEnabled) {
        const cleanNews = params.newsItems.filter((n) => Date.parse(n.publishedAtUtc) <= nowMs + 60_000);
        const existingIds = new Set(this.newsItems.map((n) => n.id));
        for (const item of cleanNews) {
          if (!existingIds.has(item.id)) {
            this.newsItems.unshift(item);
            existingIds.add(item.id);
          }
        }
        if (this.newsItems.length > 40) this.newsItems.length = 40;
      }
      stepsCompleted += 4;

      const todayUtc = startedAtUtc.slice(0, 10);
      if (this.ordersTodayDateUtc !== todayUtc) {
        this.ordersTodayDateUtc = todayUtc;
        this.ordersTodayCount = 0;
      }

      // Pre-cycle accounting reconciliation check
      reconcileAccount(this.account, this.positions, startedAtUtc);

      // Update market health & price map
      const latestPrices: Record<string, number> = {};
      const seriesBySym = new Map<string, AatValidatedSeries>();
      for (const s of params.seriesList) {
        this.marketHealth[s.symbol] = s.health;
        seriesBySym.set(s.symbol, s);
        const liveMark = s.incompleteBar?.close && s.incompleteBar.close > 0 ? s.incompleteBar.close : s.health.lastPrice;
        if (liveMark > 0) latestPrices[s.symbol] = liveMark;
      }
      if (this.benchmarkStartBtcPrice === null && latestPrices.BTCUSDT && latestPrices.BTCUSDT > 0) {
        this.benchmarkStartBtcPrice = latestPrices.BTCUSDT;
      }
      const cal = this.getEffectiveLearningCalibration();
      this.bandit.alpha = cal.banditAlpha;

      const barMap: Record<string, OhlcBar[]> = {};
      for (const s of params.seriesList) {
        if (s.bars.length > 0) barMap[s.symbol] = s.bars;
      }
      this.latestSeriesBars = barMap;
      // Populate reference/current 1-bar return samples from BTC or first valid series for PSI drift monitoring
      const minPsiBars = Math.max(40, cal.psiCurWindowBars + 24);
      const refSeries =
        params.seriesList.find((s) => s.symbol === "BTCUSDT" && s.bars.length >= minPsiBars) ??
        params.seriesList.find((s) => s.bars.length >= minPsiBars);
      if (refSeries) {
        const rets: number[] = [];
        for (let i = 1; i < refSeries.bars.length; i++) {
          const prev = refSeries.bars[i - 1].close;
          if (prev > 0) rets.push((refSeries.bars[i].close - prev) / prev);
        }
        if (rets.length >= cal.psiCurWindowBars + 16) {
          this.featureReturnRef = rets.slice(0, -cal.psiCurWindowBars).slice(-cal.psiRefWindowBars);
          this.featureReturnCur = rets.slice(-cal.psiCurWindowBars);
          this.driftPsi = computePsi(this.featureReturnRef, this.featureReturnCur, cal.psiBins);
        }
      }
      this.reevaluateLearningState();
      this.relativeStrengthRanking = computeRelativeStrengthRanking(barMap);
      stepsCompleted += 3;

      // Step A: Chronological missed-candle + live position SL / trailing stop / TP monitoring
      // Runs on EVERY cycle regardless of whether a new closed decision bar arrived, with adverse-first gap-through SL fills.
      for (const pos of this.positions.slice()) {
        const s = seriesBySym.get(pos.symbol);
        if (!s || s.health.isStale || s.health.lastPrice <= 0) continue;

        const ob = params.orderBooks?.[pos.symbol];
        const prevBarSec = this.lastProcessedClosedBarTimeBySymbol[pos.symbol] ?? 0;
        const missedBars =
          prevBarSec > 0
            ? s.bars.filter((b) => b.time > prevBarSec).slice(-6)
            : [];

        let exitedViaMissedBar = false;
        for (const bar of missedBars) {
          const activeStop = Math.max(pos.stopLossPrice, pos.trailingStopPrice);
          // Adverse-first: check stop-loss before take-profit on any bar touching both
          if (bar.low <= activeStop) {
            const gapStopPx = Math.min(bar.open > 0 ? bar.open : activeStop, activeStop);
            const exitRes = executeSimulatedSell({
              cycleId: params.cycleId,
              idempotencyKey: `${params.idempotencyKey}-missed-sl-${pos.symbol}-${bar.time}`,
              symbol: pos.symbol,
              referencePrice: gapStopPx,
              executionPriceSource: "STOP_GAP_ADVERSE",
              spreadBps: s.health.spreadBpsEstimate,
              qty: pos.quantity,
              strategyId: "RISK_ENGINE",
              modelVersion: this.champion.version,
              reason: `Missed-bar stop-loss triggered on ${new Date(bar.time * 1000).toISOString()} (low $${bar.low.toFixed(2)} <= stop $${activeStop.toFixed(2)}, filled @ $${gapStopPx.toFixed(2)}).`,
              account: this.account,
              positions: this.positions,
              orders: this.orders,
              closedTrades: this.closedTrades,
              ledger: this.ledger,
              config: this.config,
              nowUtc: startedAtUtc,
            });
            if (exitRes) {
              ordersExecuted++;
              this.ordersTodayCount++;
              this.recordClosedTradeOutcome(exitRes.closedTrade, startedAtUtc);
              exitedViaMissedBar = true;
            }
            break;
          } else if (bar.high >= pos.takeProfitPrice) {
            const exitRes = executeSimulatedSell({
              cycleId: params.cycleId,
              idempotencyKey: `${params.idempotencyKey}-missed-tp-${pos.symbol}-${bar.time}`,
              symbol: pos.symbol,
              referencePrice: pos.takeProfitPrice,
              executionPriceSource: "CLOSED_BAR_CLOSE_DELAYED",
              spreadBps: s.health.spreadBpsEstimate,
              qty: pos.quantity,
              strategyId: "RISK_ENGINE",
              modelVersion: this.champion.version,
              reason: `Missed-bar take-profit reached on ${new Date(bar.time * 1000).toISOString()} (high $${bar.high.toFixed(2)} >= TP $${pos.takeProfitPrice.toFixed(2)}).`,
              account: this.account,
              positions: this.positions,
              orders: this.orders,
              closedTrades: this.closedTrades,
              ledger: this.ledger,
              config: this.config,
              nowUtc: startedAtUtc,
            });
            if (exitRes) {
              ordersExecuted++;
              this.ordersTodayCount++;
              this.recordClosedTradeOutcome(exitRes.closedTrade, startedAtUtc);
              exitedViaMissedBar = true;
            }
            break;
          }
        }
        if (exitedViaMissedBar) continue;

        const hasLiveBid = Boolean(ob?.available && ob.bestBid && ob.bestBid > 0);
        const px = hasLiveBid
          ? (ob!.bestBid as number)
          : s.incompleteBar?.close && s.incompleteBar.close > 0
            ? s.incompleteBar.close
            : s.health.lastPrice;
        const activeStop = Math.max(pos.stopLossPrice, pos.trailingStopPrice);
        if (px <= activeStop || px >= pos.takeProfitPrice) {
          const hitTp = px >= pos.takeProfitPrice;
          const execPx = hitTp ? px : Math.min(activeStop, px);
          const exitRes = executeSimulatedSell({
            cycleId: params.cycleId,
            idempotencyKey: `${params.idempotencyKey}-exit-${pos.symbol}`,
            symbol: pos.symbol,
            referencePrice: execPx,
            executionPriceSource: hitTp ? (hasLiveBid ? "L2_TOP_OF_BOOK" : "CLOSED_BAR_CLOSE_DELAYED") : "STOP_GAP_ADVERSE",
            spreadBps: ob?.available && ob.spreadBps !== null ? ob.spreadBps : s.health.spreadBpsEstimate,
            qty: pos.quantity,
            strategyId: "RISK_ENGINE",
            modelVersion: this.champion.version,
            reason: hitTp
              ? `Take-profit target reached ($${px.toFixed(2)} >= $${pos.takeProfitPrice.toFixed(2)}).`
              : `Stop-loss / trailing stop triggered ($${px.toFixed(2)} <= $${activeStop.toFixed(2)}, filled @ $${execPx.toFixed(2)}).`,
            account: this.account,
            positions: this.positions,
            orders: this.orders,
            closedTrades: this.closedTrades,
            ledger: this.ledger,
            config: this.config,
            nowUtc: startedAtUtc,
          });
          if (exitRes) {
            ordersExecuted++;
            this.ordersTodayCount++;
            this.recordClosedTradeOutcome(exitRes.closedTrade, startedAtUtc);
          }
        }
      }

      // Mark-to-market & drawdown breakers
      const ddStatus = markToMarketPositions(this.account, this.positions, latestPrices, this.config, startedAtUtc);
      if (ddStatus.breachedPortfolioDd) {
        this.emitNotification({
          dedupeKey: `killswitch-${startedAtUtc.slice(0, 10)}`,
          category: "RISK_EVENT",
          severity: "CRITICAL",
          titleEn: "Kill Switch Triggered — Max Portfolio Drawdown",
          titleFa: "توقف اضطراری — سقف افت سرمایه کل",
          bodyEn: this.account.killSwitchReason || "New simulated orders are halted.",
          bodyFa: "ثبت سفارش‌های شبیه‌سازی‌شده جدید متوقف شد.",
        });
      } else if (ddStatus.breachedDailyDd) {
        this.emitNotification({
          dedupeKey: `daily-dd-${startedAtUtc.slice(0, 10)}`,
          category: "RISK_EVENT",
          severity: "WARNING",
          titleEn: "Daily Drawdown Limit Reached",
          titleFa: "حد افت سرمایه روزانه فعال شد",
          bodyEn: `Daily drawdown ${this.account.dailyDrawdownPct.toFixed(2)}% halted new buys for today (UTC).`,
          bodyFa: `افت روزانه ${this.account.dailyDrawdownPct.toFixed(2)}٪؛ خرید جدید امروز متوقف است.`,
        });
      }
      // Update v2.0 calibration report & portfolio risk snapshot prior to entry council
      const resolvedPredPairs = this.predictions
        .filter((p) => p.status === "RESOLVED" && typeof p.directionCorrect === "boolean")
        .map((p) => ({ confidence: p.confidence, correct: Boolean(p.directionCorrect), brier: p.brierScore }));
      this.calibrationReport = computeCalibrationReport(resolvedPredPairs);
      this.portfolioRisk = computePortfolioRiskSnapshot({
        account: this.account,
        positions: this.positions,
        closedTrades: this.closedTrades,
        equityCurve: this.equityCurve,
        seriesBarsBySymbol: barMap,
        heatLimitPct: cal.portfolioHeatLimitPct,
        nowMs,
      });
      stepsCompleted += 2;

      // Resolve expired prediction horizons strictly AFTER horizon timestamp passes (deduplicated per prediction ID)
      const newOnlineSamples: AatLabeledSample[] = [];
      const trainedIdSet = new Set(this.trainedPredictionIds);
      for (const pred of this.predictions) {
        if (pred.status !== "PENDING") continue;
        if (nowMs < pred.targetTimestampMs) continue; // strict anti-leakage gate!
        const s = seriesBySym.get(pred.symbol);
        const cls = s?.dataClassification ?? s?.health.dataClassification ?? "LIVE";
        if (!s || s.health.isStale || s.health.lastPrice <= 0) continue;
        if (cls === "SYNTHETIC" || cls === "DEMO" || cls === "INVALID" || cls === "MISSING") continue;

        const realizedPrice = s.health.lastPrice;
        const realizedReturn = (realizedPrice - pred.originPrice) / pred.originPrice;
        const actualDir = returnToDirectionClass(realizedReturn, cal.directionNeutralBand);
        const actualIdx = directionClassToIndex(actualDir);

        const oneHot: [number, number, number] = [0, 0, 0];
        oneHot[actualIdx] = 1;
        const brier =
          ((pred.directionProbs[0] - oneHot[0]) ** 2 +
            (pred.directionProbs[1] - oneHot[1]) ** 2 +
            (pred.directionProbs[2] - oneHot[2]) ** 2) /
          3;

        const dirCorrect = pred.predictedDirection === actualDir;
        const sgdCorrect = pred.sgdDirection === actualDir;
        const absError = Math.abs(realizedReturn - pred.expectedReturn);
        const sgdAbsError = Math.abs(realizedReturn - pred.sgdExpectedReturn);

        const rewardScore = r4(
          (dirCorrect ? cal.rewardCorrectDirBonus : cal.rewardWrongDirPenalty) -
            Math.min(0.5, absError * cal.rewardAbsErrorMultiplier) +
            (0.33 - brier)
        );

        pred.status = "RESOLVED";
        pred.resolvedAtUtc = startedAtUtc;
        pred.realizedPrice = realizedPrice;
        pred.realizedReturn = r4(realizedReturn);
        pred.actualDirection = actualDir;
        pred.directionCorrect = dirCorrect;
        pred.brierScore = r4(brier);
        pred.absError = r4(absError);
        pred.sgdDirectionCorrect = sgdCorrect;
        pred.sgdAbsError = r4(sgdAbsError);
        pred.rewardScore = rewardScore;
        predictionsResolved++;

        this.rewardHistory.unshift({
          tsUtc: startedAtUtc,
          reward: rewardScore,
          source: `PRED_${pred.horizon}`,
          symbol: pred.symbol,
        });

        // Deduplicate online training: never train twice on the same prediction outcome
        if (!trainedIdSet.has(pred.id)) {
          trainedIdSet.add(pred.id);
          this.trainedPredictionIds.unshift(pred.id);
          if (this.trainedPredictionIds.length > 400) {
            this.trainedPredictionIds.length = 400;
          }
          const sample: AatLabeledSample = {
            x: pred.featureVector,
            directionClass: actualIdx,
            forwardReturn: realizedReturn,
            forwardRisk: Math.max(0.001, Math.abs(realizedReturn)),
          };
          newOnlineSamples.push(sample);
          if (!this.learningDegraded) {
            this.sgd.partialFit(sample, cal.sgdLr, cal.sgdL2Reg);
          }
        }
      }

      if (newOnlineSamples.length > 0 && !this.learningDegraded) {
        const tTrain = Date.now();
        const res = this.champion.trainBatch(newOnlineSamples, {
          lr: cal.mlpChampionLr,
          l2: cal.mlpL2Reg,
          maxIterations: cal.mlpMaxIterations,
          batchSize: cal.mlpBatchSize,
        });
        this.challenger.trainBatch(newOnlineSamples, {
          lr: cal.mlpChallengerLr,
          l2: cal.mlpL2Reg,
          maxIterations: Math.min(8, cal.mlpMaxIterations + 1),
          batchSize: cal.mlpBatchSize,
        });
        trainingSamplesAdded += newOnlineSamples.length;
        this.trainingRuns.unshift({
          id: `trn-onl-${Date.now()}`,
          cycleId: params.cycleId,
          modelVersion: this.champion.version,
          kind: "ONLINE_INCREMENTAL",
          samplesUsed: newOnlineSamples.length,
          iterations: res.iterations,
          lossBefore: res.lossBefore,
          lossAfter: res.lossAfter,
          durationMs: Math.max(1, Date.now() - tTrain),
          timestampUtc: startedAtUtc,
          note: `Incremental update on ${newOnlineSamples.length} matured real prediction outcome(s).`,
        });
        if (this.trainingRuns.length > MAX_TRAINING_RUNS) this.trainingRuns.length = MAX_TRAINING_RUNS;
        this.updateEnsembleWeights();
        this.evaluateAndPromoteChallenger({ forceManual: false });
      }
      stepsCompleted += 3;

      // Per-asset intelligence, predictions, strategies, ensemble decision & risk-gated spot execution
      // Strictly gated by closed-candle ledger so repeated intra-bar cycles never duplicate decisions.
      for (const s of params.seriesList) {
        if (!s.health.healthy || s.bars.length < 55) continue;
        const lastClosedBarSec = s.bars[s.bars.length - 1]?.time ?? 0;
        const decisionKey = `${s.symbol}:${this.config.decisionTimeframe}:${lastClosedBarSec}`;
        const prevProcessedSec = this.lastProcessedClosedBarTimeBySymbol[s.symbol] ?? -1;
        if (lastClosedBarSec <= prevProcessedSec || this.processedDecisionKeys.includes(decisionKey)) {
          continue; // Already evaluated this exact closed candle
        }
        assetsProcessed++;

        const regimeAssess = detectAatMarketRegime(s.symbol, s.bars, nowMs);
        this.regimes[s.symbol] = regimeAssess;
        this.recordRegimeSeen(regimeAssess.regime);

        const advContext = buildAdvancedMarketContext({
          symbol: s.symbol,
          bars1h: s.bars,
          orderBook: params.orderBooks?.[s.symbol] ?? null,
          nowMs,
        });
        this.marketContexts[s.symbol] = advContext;
        const rsRankItem = this.relativeStrengthRanking.find((r) => r.symbol === s.symbol) ?? null;
        const extSignals = evaluateExtendedStrategies({ symbol: s.symbol, context: advContext, rsRankItem });

        const feat = buildCausalFeatureVector({
          bars: s.bars,
          regime: regimeAssess.regime,
          spreadBps: advContext.orderBook?.available && advContext.orderBook.spreadBps !== null ? advContext.orderBook.spreadBps : s.health.spreadBpsEstimate,
          scaler: this.scaler,
        });
        if (!feat) continue;

        const mlpOut = this.champion.predict(feat.normalized);
        const sgdOut = this.sgd.predict(feat.normalized);
        const stratSignals = evaluateAllStrategies(s.symbol, s.bars, regimeAssess.regime);
        for (const sig of stratSignals) {
          this.strategyStats[sig.strategyId].signalsGenerated += 1;
        }

        // Bandit-weighted strategy selection
        const banditCtx = buildBanditContext(
          regimeAssess.regime,
          regimeAssess.trendStrength,
          regimeAssess.volatilityPercentile,
          regimeAssess.momentumScore
        );
        const banditScores = scoreLinUcbArms(this.bandit, banditCtx);
        let bestStrat = stratSignals[0];
        let bestScore = -Infinity;
        for (const sig of stratSignals) {
          const actBoost = sig.action === "BUY" || sig.action === "SELL" ? sig.strength * 0.45 : 0;
          const sc = (banditScores[sig.strategyId] ?? 0) + actBoost;
          if (sc > bestScore) {
            bestScore = sc;
            bestStrat = sig;
          }
        }

        // News sentiment nudge (mild, never overrides risk)
        const relevantNews = this.newsItems.filter(
          (n) =>
            Date.parse(n.publishedAtUtc) <= nowMs &&
            (n.assets.includes(s.symbol) || n.assets.includes("CRYPTO"))
        );
        const newsTilt =
          relevantNews.length > 0
            ? relevantNews.slice(0, 4).reduce((acc, n) => acc + n.sentimentScore * n.confidence, 0) /
              Math.min(4, relevantNews.length)
            : 0;

        // Store pending predictions for 1h, 4h, 24h (deduped per symbol+horizon+bar)
        const lastBarSec = feat.barTimeSec;
        for (const horizon of this.config.predictionHorizons) {
          const dup = this.predictions.some(
            (p) => p.symbol === s.symbol && p.horizon === horizon && p.originBarTimeSec === lastBarSec
          );
          if (!dup) {
            this.predictions.unshift({
              id: `pred-${s.symbol}-${horizon}-${lastBarSec}`,
              symbol: s.symbol,
              timeframe: this.config.decisionTimeframe,
              horizon,
              modelVersion: this.champion.version,
              baselineModelVersion: this.sgd.version,
              createdAtUtc: startedAtUtc,
              originBarTimeSec: lastBarSec,
              originPrice: feat.closePrice,
              targetTimestampMs: nowMs + AAT_HORIZON_MS[horizon],
              directionProbs: mlpOut.directionProbs,
              predictedDirection: mlpOut.predictedDirection,
              expectedReturn: mlpOut.expectedReturn,
              riskEstimate: mlpOut.riskEstimate,
              confidence: mlpOut.confidence,
              sgdDirection: sgdOut.predictedDirection,
              sgdExpectedReturn: sgdOut.expectedReturn,
              regimeAtOrigin: regimeAssess.regime,
              featureVector: feat.normalized.slice(),
              status: "PENDING",
              resolvedAtUtc: null,
              realizedPrice: null,
              realizedReturn: null,
              actualDirection: null,
              directionCorrect: null,
              brierScore: null,
              absError: null,
              sgdDirectionCorrect: null,
              sgdAbsError: null,
              rewardScore: null,
            });
            predictionsCreated++;
          }
        }
        if (this.predictions.length > MAX_PREDICTIONS) this.predictions.length = MAX_PREDICTIONS;

        // Performance-weighted ensemble score (-1..+1)
        const mlpScore = mlpOut.directionProbs[2] - mlpOut.directionProbs[0];
        const sgdScore = sgdOut.directionProbs[2] - sgdOut.directionProbs[0];
        const stratDir = bestStrat.action === "BUY" ? bestStrat.strength : bestStrat.action === "SELL" ? -bestStrat.strength : 0;
        const w = this.championEnsembleWeights;
        const ensembleScore = w.mlp * mlpScore + w.sgd * sgdScore + w.strategy * stratDir + newsTilt * 0.08;
        const ensembleConf = Math.min(0.95, Math.max(mlpOut.confidence, Math.abs(ensembleScore) * 0.75 + 0.25));

        const existingPos = this.positions.find((p) => p.symbol === s.symbol);
        let action: AatDecisionRecord["action"] = "NO_TRADE";
        let reason = "";
        const rejectedAlternatives: string[] = [];
        const evidence: string[] = [
          `Regime: ${regimeAssess.regime} (trend ${Math.round(regimeAssess.trendStrength * 100)}%, vol pct ${Math.round(regimeAssess.volatilityPercentile * 100)}%)`,
          `MLP ${this.champion.version}: ${mlpOut.predictedDirection} (${Math.round(mlpOut.confidence * 100)}% conf, E[r]=${(mlpOut.expectedReturn * 100).toFixed(2)}%, risk=${(mlpOut.riskEstimate * 100).toFixed(2)}%)`,
          `SGD baseline: ${sgdOut.predictedDirection} (E[r]=${(sgdOut.expectedReturn * 100).toFixed(2)}%)`,
          `Bandit-selected strategy: ${bestStrat.strategyId} → ${bestStrat.action} (${bestStrat.reason})`,
        ];

        this.totalDecisionEvaluations += 1;

        if (!existingPos) {
          if (
            ensembleScore >= cal.buyScoreThreshold &&
            ensembleConf >= this.config.minDecisionConfidence &&
            bestStrat.action === "BUY"
          ) {
            action = "BUY";
            reason = `Ensemble bullish (+${ensembleScore.toFixed(2)}) confirmed by ${bestStrat.strategyId} with ${Math.round(ensembleConf * 100)}% confidence.`;
            rejectedAlternatives.push("SELL rejected (spot-only, no shorting).");
            rejectedAlternatives.push("NO_TRADE rejected (confluence crossed threshold).");
          } else {
            action = "NO_TRADE";
            this.noTradeEvaluations += 1;
            reason =
              ensembleConf < this.config.minDecisionConfidence
                ? `Low confidence (${Math.round(ensembleConf * 100)}% < ${Math.round(this.config.minDecisionConfidence * 100)}% minimum); staying out.`
                : `Insufficient ensemble conviction (${ensembleScore.toFixed(2)}); no forced trades.`;
            rejectedAlternatives.push("BUY rejected (conviction/strategy threshold not met).");
            rejectedAlternatives.push("SELL rejected (no open spot position).");
          }
        } else {
          if (ensembleScore <= cal.sellScoreThreshold && bestStrat.action === "SELL") {
            action = "SELL";
            reason = `Ensemble & ${bestStrat.strategyId} turned bearish (${ensembleScore.toFixed(2)}); closing spot position.`;
            rejectedAlternatives.push("HOLD rejected (exit consensus exceeded threshold).");
          } else if (ensembleScore <= cal.reduceScoreThreshold && existingPos.unrealizedPnlPct > 0.8) {
            action = "REDUCE_POSITION";
            reason = `Softening momentum (${ensembleScore.toFixed(2)}); trimming 50% to lock partial profit.`;
            rejectedAlternatives.push("Full SELL rejected (mild signal only).");
          } else {
            action = "HOLD";
            reason = `Holding ${s.symbol} spot position (ensemble ${ensembleScore.toFixed(2)}, SL $${existingPos.stopLossPrice.toFixed(2)}, TP $${existingPos.takeProfitPrice.toFixed(2)}).`;
            rejectedAlternatives.push("SELL rejected (exit threshold not triggered).");
          }
        }

        let riskApproved = true;
        let riskRejectionReason: string | null = null;
        let executedOrderId: string | null = null;

        // v2.0 8-Agent Institutional Desk Council & Meta-Labeling Gate
        const effectiveSpreadBps =
          advContext.orderBook?.available && advContext.orderBook.spreadBps !== null
            ? advContext.orderBook.spreadBps
            : s.health.spreadBpsEstimate;
        const roundTripCostFrac = ((this.config.tradingFeeBps + this.config.slippageBps) * 2 + effectiveSpreadBps) / 10_000;
        const lastBarVolUsd = (s.bars[s.bars.length - 1]?.volume ?? 0) * s.health.lastPrice;
        const estNotionalUsd = this.account.totalEquityUsd * this.config.maxPositionAllocation;
        const estimatedImpactBps = estimateMarketImpactBps(
          estNotionalUsd,
          Math.max(100_000, lastBarVolUsd),
          advContext.volatility.atrPct / 100
        );
        const metaLabel = evaluateMetaLabelGate({
          primaryConfidence: ensembleConf,
          expectedReturnFrac: mlpOut.expectedReturn,
          roundTripCostFrac,
          regimeRiskFactor: advContext.regimeRiskFactor,
          mtfConflicting: advContext.mtf.conflicting,
          driftPsi: this.driftPsi,
          calibrationEce: this.calibrationReport?.ece ?? null,
          acceptThreshold: cal.metaLabelAcceptThreshold,
          minNetEdgeBps: cal.metaLabelMinNetEdgeBps,
          softPsiThreshold: cal.metaLabelSoftPsiThreshold,
          hardPsiThreshold: cal.metaLabelHardPsiThreshold,
          maxEceThreshold: cal.metaLabelMaxEceThreshold,
        });
        const strategyCompatible = isStrategyRegimeCompatible(bestStrat.strategyId, advContext.detailedRegime);
        const deskEval = runTradingDeskCouncil({
          cycleId: params.cycleId,
          symbol: s.symbol,
          proposedAction: action,
          context: advContext,
          selectedStrategyId: bestStrat.strategyId,
          strategyCompatible,
          ensembleScore,
          ensembleConf,
          expectedReturnFrac: mlpOut.expectedReturn,
          roundTripCostFrac,
          spreadBps: effectiveSpreadBps,
          estimatedImpactBps,
          metaLabel,
          calibration: this.calibrationReport ?? { sampleSize: 0, brierScore: null, ece: null, bins: [], status: "INSUFFICIENT_DATA" },
          driftPsi: this.driftPsi,
          portfolioRisk: this.portfolioRisk!,
          dataStale: s.health.isStale,
          killSwitchActive: this.account.killSwitchTriggered,
          dailyDdBreached: ddStatus.breachedDailyDd,
          closedTradesCount: this.closedTrades.length,
          nowUtc: startedAtUtc,
          croDriftVetoEnabled: cal.croDriftVetoEnabled,
          croDriftVetoThreshold: cal.croDriftVetoThreshold,
          criticDriftWarningThreshold: cal.criticDriftWarningThreshold,
          croMaxFomoAtr: cal.croMaxFomoAtr,
          croMaxCriticObjections: cal.croMaxCriticObjections,
          minNetEdgeBps: cal.metaLabelMinNetEdgeBps,
        });
        this.deskEvaluations[s.symbol] = deskEval;
        // Include extended v2 signals summary in decision evidence for transparency
        const bullishExt = extSignals.filter((es) => es.action === "BUY").map((es) => es.strategyId);
        if (bullishExt.length > 0) {
          evidence.push(`v2.0 extended confirms: ${bullishExt.join(", ")}`);
        }
        evidence.push(`Meta-label: ${metaLabel.decision} (${Math.round(metaLabel.probability * 100)}%) · PSI ${this.driftPsi.toFixed(2)}`);

        if (deskEval.croVetoed && action === "BUY") {
          action = "NO_TRADE";
          riskApproved = false;
          riskRejectionReason = deskEval.croVetoReason;
          reason = deskEval.croVetoReason || "Vetoed by Chief Risk Officer.";
          this.noTradeEvaluations += 1;
          ordersRejected++;
          rejectedAlternatives.push(...deskEval.criticObjections.slice(0, 3));
        }

        if (action === "BUY" || action === "SELL" || action === "REDUCE_POSITION") {
          const orderSide = action === "BUY" ? "BUY" : "SELL";
          const ob = params.orderBooks?.[s.symbol];
          const hasLiveAsk = Boolean(ob?.available && ob.bestAsk && ob.bestAsk > 0);
          const hasLiveBid = Boolean(ob?.available && ob.bestBid && ob.bestBid > 0);
          const execRefPrice =
            orderSide === "BUY"
              ? hasLiveAsk
                ? (ob!.bestAsk as number)
                : s.health.lastPrice
              : hasLiveBid
                ? (ob!.bestBid as number)
                : s.health.lastPrice;
          const execPriceSource: AatOrderRecord["executionPriceSource"] =
            (orderSide === "BUY" && hasLiveAsk) || (orderSide === "SELL" && hasLiveBid)
              ? "L2_TOP_OF_BOOK"
              : "CLOSED_BAR_CLOSE_DELAYED";
          // Add 2 bps conservative latency buffer whenever L2 top-of-book is unavailable
          const delayBufferBps = execPriceSource === "L2_TOP_OF_BOOK" ? 0 : 2;
          const totalEstSlipBps = this.config.slippageBps + delayBufferBps + effectiveSpreadBps * 0.5;

          const riskCheck = validateProposedSpotOrder({
            side: orderSide,
            symbol: s.symbol,
            referencePrice: execRefPrice,
            dataStale: s.health.isStale,
            dataClassification: s.dataClassification ?? s.health.dataClassification,
            instrumentIdentity: s.instrumentIdentity ?? s.health.instrumentIdentity,
            stopPct: bestStrat.suggestedStopPct,
            takeProfitPct: bestStrat.suggestedTakeProfitPct,
            reduceFraction: action === "REDUCE_POSITION" ? 0.5 : 1.0,
            account: this.account,
            positions: this.positions,
            config: this.config,
            globalKillSwitchActive: Boolean(params.globalKillSwitchActive),
            ordersTodayCount: this.ordersTodayCount,
            estimatedSlippageBps: totalEstSlipBps,
          });
          riskApproved = riskCheck.approved;
          riskRejectionReason = riskCheck.rejectionReason;

          if (!riskCheck.approved) {
            ordersRejected++;
          } else if (orderSide === "BUY" && riskCheck.stopLossPrice && riskCheck.takeProfitPrice) {
            // Apply disciplined regime & psychology scaling (only ever scales DOWN, never above risk cap!)
            const scale = Math.min(1, advContext.regimeRiskFactor * (this.portfolioRisk?.psychologyState.riskScaleMultiplier ?? 1));
            const scaledQty = riskCheck.approvedQty * Math.max(0.35, scale);
            const ord = executeSimulatedBuy({
              cycleId: params.cycleId,
              idempotencyKey: `${params.idempotencyKey}-buy-${s.symbol}-${lastClosedBarSec}`,
              symbol: s.symbol,
              instrumentIdentity: s.instrumentIdentity ?? s.health.instrumentIdentity,
              referencePrice: execRefPrice,
              executionPriceSource: execPriceSource,
              spreadBps: effectiveSpreadBps,
              extraSlippageBps: delayBufferBps,
              qty: scaledQty,
              stopLossPrice: riskCheck.stopLossPrice,
              takeProfitPrice: riskCheck.takeProfitPrice,
              strategyId: bestStrat.strategyId,
              modelVersion: this.champion.version,
              regime: regimeAssess.regime,
              reason,
              account: this.account,
              positions: this.positions,
              orders: this.orders,
              ledger: this.ledger,
              config: this.config,
              nowUtc: startedAtUtc,
            });
            if (ord.state === "FILLED") {
              executedOrderId = ord.id;
              ordersExecuted++;
              this.ordersTodayCount++;
              this.strategyStats[bestStrat.strategyId].tradesExecuted += 1;
              this.strategyStats[bestStrat.strategyId].totalTurnoverUsd = r2(
                this.strategyStats[bestStrat.strategyId].totalTurnoverUsd + ord.notionalUsd
              );
              this.tradeJournal.unshift(
                createPreTradeJournalEntry({
                  orderId: ord.id,
                  symbol: s.symbol,
                  strategyId: bestStrat.strategyId,
                  openedAtUtc: startedAtUtc,
                  entryPrice: ord.fillPrice,
                  stopLossPrice: riskCheck.stopLossPrice,
                  takeProfitPrice: riskCheck.takeProfitPrice,
                  regimeAtEntry: regimeAssess.regime,
                  deskEval,
                  preTradeThesis: reason,
                })
              );
              if (this.tradeJournal.length > 140) this.tradeJournal.length = 140;
              this.emitNotification({
                dedupeKey: `ord-${ord.id}`,
                category: "TRADE_EXECUTED",
                severity: "INFO",
                symbol: s.symbol,
                titleEn: `[SIM] BUY ${s.symbol} @ $${ord.fillPrice.toFixed(2)}`,
                titleFa: `[شبیه‌سازی] خرید ${s.symbol} در $${ord.fillPrice.toFixed(2)}`,
                bodyEn: `Strategy: ${bestStrat.strategyId}. Fee: $${ord.feeUsd.toFixed(2)}. SL: $${riskCheck.stopLossPrice.toFixed(2)}.`,
                bodyFa: `استراتژی: ${bestStrat.strategyId}. کارمزد: $${ord.feeUsd.toFixed(2)}.`,
              });
            } else {
              ordersRejected++;
            }
          } else if (orderSide === "SELL") {
            const exitRes = executeSimulatedSell({
              cycleId: params.cycleId,
              idempotencyKey: `${params.idempotencyKey}-sell-${s.symbol}-${lastClosedBarSec}`,
              symbol: s.symbol,
              referencePrice: execRefPrice,
              executionPriceSource: execPriceSource,
              spreadBps: effectiveSpreadBps,
              extraSlippageBps: delayBufferBps,
              qty: riskCheck.approvedQty,
              strategyId: bestStrat.strategyId,
              modelVersion: this.champion.version,
              reason,
              account: this.account,
              positions: this.positions,
              orders: this.orders,
              closedTrades: this.closedTrades,
              ledger: this.ledger,
              config: this.config,
              nowUtc: startedAtUtc,
            });
            if (exitRes) {
              executedOrderId = exitRes.order.id;
              ordersExecuted++;
              this.ordersTodayCount++;
              this.recordClosedTradeOutcome(exitRes.closedTrade, startedAtUtc, banditCtx);
            }
          }
        }

        this.lastProcessedClosedBarTimeBySymbol[s.symbol] = lastClosedBarSec;
        this.processedDecisionKeys.unshift(decisionKey);
        if (this.processedDecisionKeys.length > 240) {
          this.processedDecisionKeys.length = 240;
        }

        this.decisions.unshift({
          id: `dec-${params.cycleId}-${s.symbol}`,
          cycleId: params.cycleId,
          symbol: s.symbol,
          timeframe: this.config.decisionTimeframe,
          action,
          confidence: r4(ensembleConf),
          expectedReturn: r4(mlpOut.expectedReturn),
          riskEstimate: r4(mlpOut.riskEstimate),
          strategyId: bestStrat.strategyId,
          modelVersion: this.champion.version,
          holdingHorizon: "4h",
          regime: regimeAssess.regime,
          reason,
          evidence,
          rejectedAlternatives,
          riskApproved,
          riskRejectionReason,
          executedOrderId,
          timestampUtc: startedAtUtc,
        });
      }
      stepsCompleted += 6;

      // Trim rolling caps (Render Free Tier safe)
      if (this.decisions.length > MAX_DECISIONS) this.decisions.length = MAX_DECISIONS;
      if (this.orders.length > MAX_ORDERS) this.orders.length = MAX_ORDERS;
      if (this.closedTrades.length > MAX_CLOSED) this.closedTrades.length = MAX_CLOSED;
      if (this.ledger.length > MAX_LEDGER) this.ledger.length = MAX_LEDGER;
      if (this.rewardHistory.length > MAX_REWARDS) this.rewardHistory.length = MAX_REWARDS;

      // Final reconciliation & equity curve append
      markToMarketPositions(this.account, this.positions, latestPrices, this.config, startedAtUtc);
      const btcPx = latestPrices.BTCUSDT;
      const benchEquity =
        this.benchmarkStartBtcPrice && btcPx
          ? r2(this.account.initialBalanceUsd * (btcPx / this.benchmarkStartBtcPrice))
          : this.account.initialBalanceUsd;
      this.equityCurve.push({
        tsUtc: startedAtUtc,
        equityUsd: this.account.totalEquityUsd,
        cashUsd: this.account.cashUsd,
        drawdownPct: this.account.currentDrawdownPct,
        benchmarkBtcEquityUsd: benchEquity,
      });
      if (this.equityCurve.length > MAX_EQUITY) {
        this.equityCurve = this.equityCurve.slice(-MAX_EQUITY);
      }

      // Refresh v2.0 execution quality & portfolio risk summary
      const filledOrders = this.orders.filter((o) => o.state === "FILLED");
      const rejectedOrders = this.orders.filter((o) => o.state === "REJECTED");
      const totalEvalOrders = filledOrders.length + rejectedOrders.length;
      const avgSlipBps =
        filledOrders.length > 0
          ? r2(filledOrders.reduce((s, o) => s + (o.notionalUsd > 0 ? (o.slippageUsd / o.notionalUsd) * 10_000 : 0), 0) / filledOrders.length)
          : this.config.slippageBps;
      const avgSprBps =
        filledOrders.length > 0
          ? r2(filledOrders.reduce((s, o) => s + (o.notionalUsd > 0 ? (o.spreadUsd / o.notionalUsd) * 10_000 : 0), 0) / filledOrders.length)
          : 2.0;
      const lastImpact = Object.values(this.deskEvaluations)[0]?.estimatedImpactBps ?? 1.5;
      this.executionSummary = {
        ordersEvaluated: totalEvalOrders,
        avgSlippageBps: avgSlipBps,
        avgSpreadBps: avgSprBps,
        avgShortfallBps: r2(avgSlipBps + avgSprBps),
        totalFrictionUsd: r2(this.account.totalFeesUsd + this.account.totalSlippageUsd),
        fillRatePct: totalEvalOrders > 0 ? r2((filledOrders.length / totalEvalOrders) * 100) : 100,
        rejectionRatePct: totalEvalOrders > 0 ? r2((rejectedOrders.length / totalEvalOrders) * 100) : 0,
        lastImpactEstimateBps: lastImpact,
      };
      this.portfolioRisk = computePortfolioRiskSnapshot({
        account: this.account,
        positions: this.positions,
        closedTrades: this.closedTrades,
        equityCurve: this.equityCurve,
        seriesBarsBySymbol: barMap,
        heatLimitPct: cal.portfolioHeatLimitPct,
        nowMs,
      });

      // Sync model stats, maturity gate, periodic reports
      this.syncModelMetadata();
      this.recomputeMaturityState();
      this.maybeGeneratePeriodicReports(startedAtUtc);

      this.processedIdempotencyKeys.unshift(params.idempotencyKey);
      if (this.processedIdempotencyKeys.length > MAX_IDEMPOTENCY) {
        this.processedIdempotencyKeys.length = MAX_IDEMPOTENCY;
      }

      this.lastCycleAtUtc = startedAtUtc;
      this.lastError = null;
      stepsCompleted += 5;

      const audit: AatCycleAuditRecord = {
        cycleId: params.cycleId,
        idempotencyKey: params.idempotencyKey,
        trigger: params.trigger,
        status: "COMPLETED",
        startedAtUtc,
        completedAtUtc: new Date().toISOString(),
        durationMs: Math.max(1, Date.now() - t0),
        stepsCompleted: Math.min(23, stepsCompleted),
        assetsProcessed,
        predictionsCreated,
        predictionsResolved,
        ordersExecuted,
        ordersRejected,
        trainingSamplesAdded,
        error: null,
      };
      this.cycles.unshift(audit);
      if (this.cycles.length > MAX_CYCLES) this.cycles.length = MAX_CYCLES;
      return audit;
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Unknown cycle error";
      this.lastError = msg;
      this.maturityState = "ERROR";
      const audit: AatCycleAuditRecord = {
        cycleId: params.cycleId,
        idempotencyKey: params.idempotencyKey,
        trigger: params.trigger,
        status: "FAILED",
        startedAtUtc,
        completedAtUtc: new Date().toISOString(),
        durationMs: Math.max(1, Date.now() - t0),
        stepsCompleted,
        assetsProcessed,
        predictionsCreated,
        predictionsResolved,
        ordersExecuted,
        ordersRejected,
        trainingSamplesAdded,
        error: msg,
      };
      this.cycles.unshift(audit);
      if (this.cycles.length > MAX_CYCLES) this.cycles.length = MAX_CYCLES;
      return audit;
    } finally {
      this.activeCycleId = null;
    }
  }

  private recordClosedTradeOutcome(trade: AatClosedTradeRecord, nowUtc: string, banditCtx?: number[]): void {
    const stratId = trade.strategyId === "ENSEMBLE" || trade.strategyId === "RISK_ENGINE" ? null : trade.strategyId;
    if (stratId && this.strategyStats[stratId]) {
      const st = this.strategyStats[stratId];
      if (trade.netPnlUsd >= 0) st.wins += 1;
      else st.losses += 1;
      st.totalPnlUsd = r2(st.totalPnlUsd + trade.netPnlUsd);
      const total = st.wins + st.losses;
      st.winRatePct = total > 0 ? r2((st.wins / total) * 100) : 0;
      st.avgReward = r4((st.avgReward * Math.max(0, total - 1) + trade.rewardScore) / Math.max(1, total));
      const regBucket = st.byRegime[trade.regimeAtEntry];
      if (regBucket) {
        regBucket.trades += 1;
        if (trade.netPnlUsd >= 0) regBucket.wins += 1;
        regBucket.netPnlUsd = r2(regBucket.netPnlUsd + trade.netPnlUsd);
      }
      if (banditCtx) {
        updateLinUcbArm(this.bandit, stratId, banditCtx, trade.rewardScore);
      }
    }

    this.rewardHistory.unshift({
      tsUtc: nowUtc,
      reward: trade.rewardScore,
      source: `TRADE_${trade.symbol}`,
      symbol: trade.symbol,
    });

    // Append-only trade journal: preserve original pre-trade ENTRY record immutably and append a new EXIT_REVIEW record
    const linkedExitIds = new Set(
      this.tradeJournal
        .filter((j) => j.entryKind === "EXIT_REVIEW" && j.linkedEntryId)
        .map((j) => j.linkedEntryId as string)
    );
    const openEntry = this.tradeJournal.find(
      (j) =>
        j.symbol === trade.symbol &&
        (j.entryKind === "ENTRY" || j.entryKind === undefined) &&
        j.status === "OPEN" &&
        !linkedExitIds.has(j.id)
    );
    if (openEntry) {
      this.tradeJournal.unshift(createPostTradeJournalReviewEntry(openEntry, trade, nowUtc));
      if (this.tradeJournal.length > 140) this.tradeJournal.length = 140;
    }

    if (trade.netPnlUsd < -this.account.initialBalanceUsd * 0.01) {
      this.emitNotification({
        dedupeKey: `loss-${trade.id}`,
        category: "SIGNIFICANT_LOSS",
        severity: "WARNING",
        symbol: trade.symbol,
        titleEn: `[SIM] Significant Loss: ${trade.symbol} (${trade.netPnlUsd.toFixed(2)} USD)`,
        titleFa: `[شبیه‌سازی] زیان قابل‌توجه در ${trade.symbol} (${trade.netPnlUsd.toFixed(2)} دلار)`,
        bodyEn: trade.exitReason,
        bodyFa: trade.exitReason,
      });
    } else {
      this.emitNotification({
        dedupeKey: `close-${trade.id}`,
        category: "TRADE_EXECUTED",
        severity: trade.netPnlUsd >= 0 ? "SUCCESS" : "INFO",
        symbol: trade.symbol,
        titleEn: `[SIM] Closed ${trade.symbol} (${trade.netPnlUsd >= 0 ? "+" : ""}${trade.netPnlUsd.toFixed(2)} USD)`,
        titleFa: `[شبیه‌سازی] بستن ${trade.symbol} (${trade.netPnlUsd >= 0 ? "+" : ""}${trade.netPnlUsd.toFixed(2)} دلار)`,
        bodyEn: trade.exitReason,
        bodyFa: trade.exitReason,
      });
    }
  }

  private updateEnsembleWeights(): void {
    const cal = this.getEffectiveLearningCalibration();
    if (cal.ensembleWeightMode === "MANUAL") {
      const mw = cal.manualEnsembleWeights;
      const sum = mw.mlp + mw.sgd + mw.strategy || 1;
      const mlp = r2(mw.mlp / sum);
      const sgd = r2(mw.sgd / sum);
      this.championEnsembleWeights = {
        mlp,
        sgd,
        strategy: r2(Math.max(0, 1 - mlp - sgd)),
      };
      return;
    }
    const m = this.computeMetrics();
    const mlpEdge = Math.max(0.15, (m.directionalAccuracyPct - 30) / 70);
    const sgdEdge = Math.max(0.15, (m.sgdDirectionalAccuracyPct - 30) / 70);
    const stratEdge = Math.max(0.25, m.winRatePct / 100);
    const sum = mlpEdge + sgdEdge + stratEdge || 1;
    this.championEnsembleWeights = {
      mlp: r2(mlpEdge / sum),
      sgd: r2(sgdEdge / sum),
      strategy: r2(Math.max(0, 1 - r2(mlpEdge / sum) - r2(sgdEdge / sum))),
    };
  }

  public evaluateAndPromoteChallenger(opts?: { forceManual?: boolean }): {
    promoted: boolean;
    reason: string;
    championVersion: string;
    challengerVersion: string;
  } {
    const forceManual = Boolean(opts?.forceManual);
    const cal = this.getEffectiveLearningCalibration();
    const resolved = this.predictions.filter(
      (p) => p.status === "RESOLVED" && typeof p.brierScore === "number" && p.featureVector.length > 0 && p.actualDirection
    );

    if (!forceManual && resolved.length < cal.challengerPromotionMinResolved) {
      return {
        promoted: false,
        reason: `Insufficient resolved OOS predictions (${resolved.length}/${cal.challengerPromotionMinResolved}).`,
        championVersion: this.champion.version,
        challengerVersion: this.challenger.version,
      };
    }

    let brierGain = 0;
    const ece = this.calibrationReport?.ece ?? 0;
    if (resolved.length > 0) {
      let champBrierSum = 0;
      let challBrierSum = 0;
      for (const pred of resolved) {
        champBrierSum += pred.brierScore ?? 0.33;
        const cOut = this.challenger.predict(pred.featureVector);
        const idx = directionClassToIndex(pred.actualDirection!);
        const oh: [number, number, number] = [0, 0, 0];
        oh[idx] = 1;
        challBrierSum +=
          ((cOut.directionProbs[0] - oh[0]) ** 2 +
            (cOut.directionProbs[1] - oh[1]) ** 2 +
            (cOut.directionProbs[2] - oh[2]) ** 2) /
          3;
      }
      brierGain = r4(champBrierSum / resolved.length - challBrierSum / resolved.length);
    }

    if (!forceManual) {
      if (ece > cal.challengerPromotionMaxEce) {
        return {
          promoted: false,
          reason: `Calibration ECE (${ece.toFixed(3)}) exceeds promotion limit (${cal.challengerPromotionMaxEce.toFixed(3)}).`,
          championVersion: this.champion.version,
          challengerVersion: this.challenger.version,
        };
      }
      if (brierGain < cal.challengerPromotionMinBrierGain) {
        return {
          promoted: false,
          reason: `Challenger Brier gain (${brierGain.toFixed(4)}) below minimum (${cal.challengerPromotionMinBrierGain.toFixed(4)}).`,
          championVersion: this.champion.version,
          challengerVersion: this.challenger.version,
        };
      }
    }

    const nowUtc = new Date().toISOString();
    const oldChampionVersion = this.champion.version;
    const oldChallengerVersion = this.challenger.version;
    this.previousChampionCheckpoint = this.champion.serialize();

    const seqNum = Math.max(2, this.modelVersions.length + 1);
    const newChampionVersion = `model_${String(seqNum).padStart(4, "0")}`;
    const newChallengerVersion = `model_${String(seqNum + 1).padStart(4, "0")}_cand`;

    const promotedModel = this.challenger.cloneAs(newChampionVersion, 0);
    this.champion = promotedModel;
    this.challenger = promotedModel.cloneAs(newChallengerVersion, 0.015);

    for (const meta of this.modelVersions) {
      if (meta.role === "CHAMPION" || meta.role === "CHALLENGER") {
        meta.role = "ARCHIVED";
        meta.statusNote =
          meta.version === oldChampionVersion
            ? `Superseded by ${newChampionVersion} (${forceManual ? "manual promotion" : `Brier gain +${brierGain.toFixed(4)}`}).`
            : `Promoted as ${newChampionVersion}.`;
      }
    }
    const m = this.computeMetrics();
    this.modelVersions.unshift(
      {
        version: newChallengerVersion,
        role: "CHALLENGER",
        architecture: "MLP [20 -> 32 -> 16] ReLU/AdamW/L2 (Experimental)",
        featureSchemaVersion: AAT_FEATURE_SCHEMA_VERSION,
        trainedSamples: this.challenger.trainedSamples,
        resolvedPredictions: 0,
        directionalAccuracyPct: m.directionalAccuracyPct,
        sgdDirectionalAccuracyPct: m.sgdDirectionalAccuracyPct,
        brierScore: m.brierScore ?? 0.33,
        meanAbsError: 0,
        calibrationError: ece,
        netReturnAfterCostsPct: m.totalReturnPct,
        maxDrawdownPct: m.maxDrawdownPct,
        createdAtUtc: nowUtc,
        promotedAtUtc: null,
        statusNote: "Fresh challenger forked after promotion.",
      },
      {
        version: newChampionVersion,
        role: "CHAMPION",
        architecture: "MLP [20 -> 32 -> 16] ReLU/AdamW/L2 (3 Heads)",
        featureSchemaVersion: AAT_FEATURE_SCHEMA_VERSION,
        trainedSamples: this.champion.trainedSamples,
        resolvedPredictions: resolved.length,
        directionalAccuracyPct: m.directionalAccuracyPct,
        sgdDirectionalAccuracyPct: m.sgdDirectionalAccuracyPct,
        brierScore: m.brierScore ?? 0.33,
        meanAbsError: 0,
        calibrationError: ece,
        netReturnAfterCostsPct: m.totalReturnPct,
        maxDrawdownPct: m.maxDrawdownPct,
        createdAtUtc: nowUtc,
        promotedAtUtc: nowUtc,
        statusNote: forceManual
          ? `Manually promoted from ${oldChallengerVersion}.`
          : `Auto-promoted over ${oldChampionVersion} (Brier gain +${brierGain.toFixed(4)}).`,
      }
    );
    if (this.modelVersions.length > 20) this.modelVersions.length = 20;

    const promReason = forceManual
      ? `Operator manually promoted challenger ${oldChallengerVersion} -> ${newChampionVersion}.`
      : `Challenger ${oldChallengerVersion} promoted -> ${newChampionVersion} (OOS Brier gain +${brierGain.toFixed(4)}, ECE ${ece.toFixed(3)}).`;
    this.promotions.unshift({
      id: `prom-${Date.now()}`,
      candidateVersion: newChampionVersion,
      previousChampionVersion: oldChampionVersion,
      decision: "PROMOTED",
      reason: promReason,
      timestampUtc: nowUtc,
    });
    if (this.promotions.length > 40) this.promotions.length = 40;

    this.emitNotification({
      dedupeKey: `promote-${newChampionVersion}`,
      category: "MODEL_PROMOTED",
      severity: "SUCCESS",
      modelVersion: newChampionVersion,
      titleEn: `Challenger Promoted → ${newChampionVersion}`,
      titleFa: `مدل رقیب ارتقا یافت ← ${newChampionVersion}`,
      bodyEn: promReason,
      bodyFa: promReason,
      simulatedLabel: false,
    });

    this.syncModelMetadata();
    return {
      promoted: true,
      reason: promReason,
      championVersion: newChampionVersion,
      challengerVersion: newChallengerVersion,
    };
  }

  /**
   * Read-only calibrated AAT decision evaluator for AI Trading Arena competition.
   * Zero side effects on AAT live paper ledger or training buffers.
   */
  public evaluateSignalForArena(params: {
    symbol: string;
    bars: OhlcBar[];
    spreadBps?: number;
    equityUsd: number;
    hasOpenPosition: boolean;
    openUnrealizedPct?: number;
    nowMs?: number;
  }): {
    proposedAction: AatDecisionRecord["action"];
    finalAction: AatDecisionRecord["action"];
    confidence: number;
    ensembleScore: number;
    expectedReturnFrac: number;
    metaLabelProbPct: number;
    driftPsi: number;
    croVetoed: boolean;
    croVetoReason: string | null;
    selectedStrategyId: AatStrategyId;
    suggestedStopPct: number;
    suggestedTakeProfitPct: number;
    learningControlMode: string;
    reason: string;
  } {
    const nowMs = params.nowMs ?? Date.now();
    const cal = this.getEffectiveLearningCalibration();
    if (!params.bars || params.bars.length < 55) {
      return {
        proposedAction: "NO_TRADE",
        finalAction: "NO_TRADE",
        confidence: 0,
        ensembleScore: 0,
        expectedReturnFrac: 0,
        metaLabelProbPct: 0,
        driftPsi: this.driftPsi,
        croVetoed: false,
        croVetoReason: null,
        selectedStrategyId: "MOMENTUM",
        suggestedStopPct: 0.025,
        suggestedTakeProfitPct: 0.05,
        learningControlMode: cal.learningControlMode,
        reason: "Insufficient bars for calibrated AAT feature window.",
      };
    }

    const regimeAssess = detectAatMarketRegime(params.symbol, params.bars, nowMs);
    const advContext = buildAdvancedMarketContext({
      symbol: params.symbol,
      bars1h: params.bars,
      orderBook: null,
      nowMs,
    });
    const feat = buildCausalFeatureVector({
      bars: params.bars,
      regime: regimeAssess.regime,
      spreadBps: params.spreadBps ?? 6,
      scaler: this.scaler,
    });
    if (!feat) {
      return {
        proposedAction: "NO_TRADE",
        finalAction: "NO_TRADE",
        confidence: 0,
        ensembleScore: 0,
        expectedReturnFrac: 0,
        metaLabelProbPct: 0,
        driftPsi: this.driftPsi,
        croVetoed: false,
        croVetoReason: null,
        selectedStrategyId: "MOMENTUM",
        suggestedStopPct: 0.025,
        suggestedTakeProfitPct: 0.05,
        learningControlMode: cal.learningControlMode,
        reason: "Causal feature builder returned empty.",
      };
    }

    const mlpOut = this.champion.predict(feat.normalized);
    const sgdOut = this.sgd.predict(feat.normalized);
    const stratSignals = evaluateAllStrategies(params.symbol, params.bars, regimeAssess.regime);

    const banditCtx = buildBanditContext(
      regimeAssess.regime,
      regimeAssess.trendStrength,
      regimeAssess.volatilityPercentile,
      regimeAssess.momentumScore
    );
    const scores = scoreLinUcbArms(
      { ...this.bandit, alpha: cal.banditAlpha },
      banditCtx
    );
    let bestStrat = stratSignals[0];
    let bestScore = -Infinity;
    for (const sig of stratSignals) {
      const actBoost = sig.action === "BUY" || sig.action === "SELL" ? sig.strength * 0.45 : 0;
      const sc = (scores[sig.strategyId] ?? 0) + actBoost;
      if (sc > bestScore) {
        bestScore = sc;
        bestStrat = sig;
      }
    }

    const mlpScore = mlpOut.directionProbs[2] - mlpOut.directionProbs[0];
    const sgdScore = sgdOut.directionProbs[2] - sgdOut.directionProbs[0];
    const stratDir = bestStrat.action === "BUY" ? bestStrat.strength : bestStrat.action === "SELL" ? -bestStrat.strength : 0;
    const w =
      cal.ensembleWeightMode === "MANUAL"
        ? cal.manualEnsembleWeights
        : this.championEnsembleWeights;
    const wSum = w.mlp + w.sgd + w.strategy || 1;
    const ensembleScore = r4(
      (w.mlp / wSum) * mlpScore + (w.sgd / wSum) * sgdScore + (w.strategy / wSum) * stratDir
    );
    const ensembleConf = r4(
      Math.min(0.95, Math.max(mlpOut.confidence, Math.abs(ensembleScore) * 0.75 + 0.25))
    );

    let proposedAction: AatDecisionRecord["action"] = "NO_TRADE";
    let reason = `Ensemble ${ensembleScore.toFixed(2)} below conviction gates.`;
    if (!params.hasOpenPosition) {
      if (
        ensembleScore >= cal.buyScoreThreshold &&
        ensembleConf >= this.config.minDecisionConfidence &&
        bestStrat.action === "BUY"
      ) {
        proposedAction = "BUY";
        reason = `Calibrated BUY (${ensembleScore.toFixed(2)} >= ${cal.buyScoreThreshold}, ${bestStrat.strategyId}).`;
      }
    } else {
      const unPnl = params.openUnrealizedPct ?? 0;
      if (ensembleScore <= cal.sellScoreThreshold && bestStrat.action === "SELL") {
        proposedAction = "SELL";
        reason = `Calibrated SELL (${ensembleScore.toFixed(2)} <= ${cal.sellScoreThreshold}, ${bestStrat.strategyId}).`;
      } else if (ensembleScore <= cal.reduceScoreThreshold && unPnl > 0.8) {
        proposedAction = "REDUCE_POSITION";
        reason = `Calibrated REDUCE (${ensembleScore.toFixed(2)} <= ${cal.reduceScoreThreshold}).`;
      } else {
        proposedAction = "HOLD";
        reason = `Holding spot position (${ensembleScore.toFixed(2)}).`;
      }
    }

    const spreadBps = params.spreadBps ?? 6;
    const roundTripCostFrac = ((this.config.tradingFeeBps + this.config.slippageBps) * 2 + spreadBps) / 10_000;
    const metaLabel = evaluateMetaLabelGate({
      primaryConfidence: ensembleConf,
      expectedReturnFrac: mlpOut.expectedReturn,
      roundTripCostFrac,
      regimeRiskFactor: advContext.regimeRiskFactor,
      mtfConflicting: advContext.mtf.conflicting,
      driftPsi: this.driftPsi,
      calibrationEce: this.calibrationReport?.ece ?? null,
      acceptThreshold: cal.metaLabelAcceptThreshold,
      minNetEdgeBps: cal.metaLabelMinNetEdgeBps,
      softPsiThreshold: cal.metaLabelSoftPsiThreshold,
      hardPsiThreshold: cal.metaLabelHardPsiThreshold,
      maxEceThreshold: cal.metaLabelMaxEceThreshold,
    });

    const mockPortfolioRisk: AatPortfolioRiskSnapshot = this.portfolioRisk
      ? { ...this.portfolioRisk, portfolioHeatLimitPct: cal.portfolioHeatLimitPct }
      : {
          computedAtUtc: new Date(nowMs).toISOString(),
          grossExposureUsd: 0,
          grossExposurePct: 0,
          cashReservePct: 100,
          portfolioHeatUsd: 0,
          portfolioHeatPct: 0,
          portfolioHeatLimitPct: cal.portfolioHeatLimitPct,
          portfolioVolAnnualizedPct: null,
          sampleReturnCount: 0,
          correlationMatrix: {},
          concentrationMaxPct: 0,
          var95Pct: null,
          cvar95Pct: null,
          riskParityWeights: {},
          psychologyState: {
            consecutiveLosses: 0,
            cooldownActive: false,
            riskScaleMultiplier: 1,
            reason: "Neutral equity state.",
          },
        };

    const deskEval = runTradingDeskCouncil({
      cycleId: "arena-eval",
      symbol: params.symbol,
      proposedAction,
      context: advContext,
      selectedStrategyId: bestStrat.strategyId,
      strategyCompatible: isStrategyRegimeCompatible(bestStrat.strategyId, advContext.detailedRegime),
      ensembleScore,
      ensembleConf,
      expectedReturnFrac: mlpOut.expectedReturn,
      roundTripCostFrac,
      spreadBps,
      estimatedImpactBps: 1.5,
      metaLabel,
      calibration: this.calibrationReport ?? {
        sampleSize: 0,
        brierScore: null,
        ece: null,
        bins: [],
        status: "INSUFFICIENT_DATA",
      },
      driftPsi: this.driftPsi,
      portfolioRisk: mockPortfolioRisk,
      dataStale: false,
      killSwitchActive: false,
      dailyDdBreached: false,
      closedTradesCount: this.closedTrades.length,
      nowUtc: new Date(nowMs).toISOString(),
      croDriftVetoEnabled: cal.croDriftVetoEnabled,
      croDriftVetoThreshold: cal.croDriftVetoThreshold,
      criticDriftWarningThreshold: cal.criticDriftWarningThreshold,
      croMaxFomoAtr: cal.croMaxFomoAtr,
      croMaxCriticObjections: cal.croMaxCriticObjections,
      minNetEdgeBps: cal.metaLabelMinNetEdgeBps,
    });

    return {
      proposedAction,
      finalAction: deskEval.finalAction,
      confidence: ensembleConf,
      ensembleScore,
      expectedReturnFrac: mlpOut.expectedReturn,
      metaLabelProbPct: Math.round(metaLabel.probability * 100),
      driftPsi: this.driftPsi,
      croVetoed: deskEval.croVetoed,
      croVetoReason: deskEval.croVetoReason,
      selectedStrategyId: bestStrat.strategyId,
      suggestedStopPct: bestStrat.suggestedStopPct,
      suggestedTakeProfitPct: bestStrat.suggestedTakeProfitPct,
      learningControlMode: cal.learningControlMode,
      reason: deskEval.croVetoed && deskEval.croVetoReason ? deskEval.croVetoReason : reason,
    };
  }

  private syncModelMetadata(): void {
    const m = this.computeMetrics();
    const champ = this.modelVersions.find((v) => v.version === this.champion.version);
    if (champ) {
      champ.trainedSamples = this.champion.trainedSamples;
      champ.resolvedPredictions = this.predictions.filter((p) => p.status === "RESOLVED").length;
      champ.directionalAccuracyPct = m.directionalAccuracyPct;
      champ.sgdDirectionalAccuracyPct = m.sgdDirectionalAccuracyPct;
      champ.brierScore = m.brierScore ?? 0.66;
      champ.calibrationError = m.calibrationError ?? 0;
      champ.netReturnAfterCostsPct = m.totalReturnPct;
      champ.maxDrawdownPct = m.maxDrawdownPct;
      champ.statusNote =
        champ.resolvedPredictions < 20
          ? `Early evidence (${champ.resolvedPredictions} resolved predictions).`
          : `Active champion — ${m.directionalAccuracyPct.toFixed(1)}% dir accuracy vs ${m.sgdDirectionalAccuracyPct.toFixed(1)}% SGD baseline.`;
    }
    const chall = this.modelVersions.find((v) => v.version === this.challenger.version);
    if (chall) {
      chall.trainedSamples = this.challenger.trainedSamples;
      chall.statusNote = `Experimental challenger (${this.challenger.trainedSamples} samples). Awaiting OOS promotion gate.`;
    }
  }

  public computeMetrics(): AatAnalyticsMetrics {
    const init = Math.max(1, this.account.initialBalanceUsd);
    const totalReturnPct = r2(((this.account.totalEquityUsd - init) / init) * 100);
    const evalDays = Math.max(
      0,
      Math.round(((Date.now() - Date.parse(this.startedAtUtc)) / 86_400_000) * 10) / 10
    );
    const annualized =
      evalDays >= 14 ? r2((Math.pow(Math.max(0.01, this.account.totalEquityUsd / init), 365 / evalDays) - 1) * 100) : null;

    const wins = this.closedTrades.filter((t) => t.netPnlUsd > 0);
    const losses = this.closedTrades.filter((t) => t.netPnlUsd <= 0);
    const winRatePct = this.closedTrades.length > 0 ? r2((wins.length / this.closedTrades.length) * 100) : 0;
    const grossWin = wins.reduce((s, t) => s + t.netPnlUsd, 0);
    const grossLoss = Math.abs(losses.reduce((s, t) => s + t.netPnlUsd, 0));
    const profitFactor = grossLoss > 0.01 ? r2(grossWin / grossLoss) : grossWin > 0 ? 99 : null;
    const avgProfitUsd = wins.length > 0 ? r2(grossWin / wins.length) : 0;
    const avgLossUsd = losses.length > 0 ? r2(-grossLoss / losses.length) : 0;
    const expectancyUsd =
      this.closedTrades.length > 0
        ? r2(this.closedTrades.reduce((s, t) => s + t.netPnlUsd, 0) / this.closedTrades.length)
        : 0;

    // Curve-based Sharpe / Sortino
    const rets: number[] = [];
    for (let i = 1; i < this.equityCurve.length; i++) {
      const prev = this.equityCurve[i - 1].equityUsd;
      const cur = this.equityCurve[i].equityUsd;
      if (prev > 0) rets.push((cur - prev) / prev);
    }
    let sharpe: number | null = null;
    let sortino: number | null = null;
    if (rets.length >= 10) {
      const mean = rets.reduce((s, r) => s + r, 0) / rets.length;
      const std = Math.sqrt(rets.reduce((s, r) => s + (r - mean) ** 2, 0) / rets.length);
      const downRets = rets.filter((r) => r < 0);
      const downStd = downRets.length > 1 ? Math.sqrt(downRets.reduce((s, r) => s + r * r, 0) / downRets.length) : 0;
      if (std > 1e-8) sharpe = r2((mean / std) * Math.sqrt(365));
      if (downStd > 1e-8) sortino = r2((mean / downStd) * Math.sqrt(365));
    }
    const calmar = annualized !== null && this.account.maxDrawdownPct > 0.5 ? r2(annualized / this.account.maxDrawdownPct) : null;

    const resolved = this.predictions.filter((p) => p.status === "RESOLVED");
    const dirCorrect = resolved.filter((p) => p.directionCorrect).length;
    const sgdCorrect = resolved.filter((p) => p.sgdDirectionCorrect).length;
    const directionalAccuracyPct = resolved.length > 0 ? r2((dirCorrect / resolved.length) * 100) : 0;
    const sgdDirectionalAccuracyPct = resolved.length > 0 ? r2((sgdCorrect / resolved.length) * 100) : 0;
    const brierScore =
      resolved.length > 0 ? r4(resolved.reduce((s, p) => s + (p.brierScore ?? 0), 0) / resolved.length) : null;
    const calibrationError =
      resolved.length > 0
        ? r4(
            Math.abs(
              resolved.reduce((s, p) => s + p.confidence, 0) / resolved.length -
                dirCorrect / resolved.length
            )
          )
        : null;

    const lastEq = this.equityCurve[this.equityCurve.length - 1];
    const benchmarkBtcReturnPct =
      lastEq ? r2(((lastEq.benchmarkBtcEquityUsd - init) / init) * 100) : 0;

    return {
      totalReturnPct,
      annualizedReturnPct: annualized,
      maxDrawdownPct: this.account.maxDrawdownPct,
      sharpeRatio: sharpe,
      sortinoRatio: sortino,
      calmarRatio: calmar,
      winRatePct,
      profitFactor,
      avgProfitUsd,
      avgLossUsd,
      expectancyUsd,
      closedTrades: this.closedTrades.length,
      turnoverRatio: r2(this.account.totalTurnoverUsd / init),
      totalCostsUsd: r2(this.account.totalFeesUsd + this.account.totalSlippageUsd),
      directionalAccuracyPct,
      sgdDirectionalAccuracyPct,
      brierScore,
      calibrationError,
      benchmarkBtcReturnPct,
      evaluationDays: evalDays,
      distinctRegimesObserved: this.distinctRegimesSeen.slice(),
      noTradeRatePct:
        this.totalDecisionEvaluations > 0
          ? r2((this.noTradeEvaluations / this.totalDecisionEvaluations) * 100)
          : 0,
    };
  }

  /** Evidence-based Maturity Gate (never promotes based on time alone). */
  public recomputeMaturityState(): AatMaturityState {
    if (this.agentPaused) {
      this.maturityState = "PAUSED";
      return this.maturityState;
    }
    if (this.account.killSwitchTriggered) {
      this.maturityState = "DEGRADED";
      return this.maturityState;
    }

    const m = this.computeMetrics();
    const prev = this.maturityState;
    let next: AatMaturityState;

    const resolvedCount = this.predictions.filter((p) => p.status === "RESOLVED").length;

    if (this.champion.trainedSamples === 0 && Object.keys(this.marketHealth).length === 0) {
      next = "INITIALIZING";
    } else if (this.champion.trainedSamples === 0) {
      next = "DATA_COLLECTION";
    } else if (m.closedTrades < 15 && resolvedCount < 25) {
      next = "LEARNING";
    } else if (m.closedTrades < 40) {
      next = "EXPERIMENTING";
    } else if (
      m.closedTrades >= this.config.minClosedTradesForMaturity &&
      m.evaluationDays >= this.config.minEvaluationDaysForMaturity &&
      m.distinctRegimesObserved.length >= this.config.minDistinctRegimesForMaturity
    ) {
      if (m.totalReturnPct > 0 && m.maxDrawdownPct <= this.config.maxPortfolioDrawdown * 100 && (m.brierScore ?? 1) <= 0.30) {
        next = "MATURE_RESEARCH_AGENT";
      } else {
        next = "DEGRADED";
      }
    } else if (
      m.closedTrades >= 50 &&
      m.totalReturnPct > 0 &&
      m.maxDrawdownPct < this.config.maxPortfolioDrawdown * 90 &&
      m.directionalAccuracyPct >= 45
    ) {
      next = "PROVISIONALLY_VALIDATED";
    } else {
      next = "EVALUATING";
    }

    if (next !== prev && (next === "PROVISIONALLY_VALIDATED" || next === "MATURE_RESEARCH_AGENT" || next === "DEGRADED")) {
      this.emitNotification({
        dedupeKey: `maturity-${next}-${new Date().toISOString().slice(0, 10)}`,
        category: next === "DEGRADED" ? "MODEL_DEGRADED" : "MATURITY_MILESTONE",
        severity: next === "DEGRADED" ? "WARNING" : "SUCCESS",
        titleEn: `AAT Maturity State → ${next}`,
        titleFa: `وضعیت بلوغ AAT → ${next}`,
        bodyEn: `Evidence: ${m.closedTrades} closed trades, ${m.evaluationDays}d eval, ${m.distinctRegimesObserved.length} regimes.`,
        bodyFa: `شواهد: ${m.closedTrades} معامله بسته، ${m.evaluationDays} روز ارزیابی، ${m.distinctRegimesObserved.length} رژیم بازار.`,
        simulatedLabel: false,
      });
    }

    this.maturityState = next;
    return next;
  }

  public generateReport(period: "DAILY" | "WEEKLY" | "MATURITY", nowUtc = new Date().toISOString()): AatReportRecord {
    const m = this.computeMetrics();
    const regimesSummary = Object.values(this.regimes)
      .map((r) => `${r.symbol}: ${r.regime}`)
      .join(" | ");
    const bull = Object.values(this.regimes).filter((r) => r.regime === "TRENDING_BULL").map((r) => r.symbol);
    const bear = Object.values(this.regimes).filter((r) => r.regime === "TRENDING_BEAR").map((r) => r.symbol);
    const riskAlerts: string[] = [];
    if (this.account.killSwitchTriggered) riskAlerts.push(this.account.killSwitchReason || "Kill switch active.");
    if (this.account.currentDrawdownPct > 5) riskAlerts.push(`Elevated drawdown: ${this.account.currentDrawdownPct.toFixed(2)}%.`);
    if (m.closedTrades < this.config.minClosedTradesForMaturity) {
      riskAlerts.push(`Insufficient trade evidence (${m.closedTrades}/${this.config.minClosedTradesForMaturity} closed trades).`);
    }
    if (!this.account.reconciled) {
      riskAlerts.push(`Accounting reconciliation warning (diff $${this.account.reconciliationDiffUsd.toFixed(2)}).`);
    }

    const report: AatReportRecord = {
      id: `rep-${period.toLowerCase()}-${Date.now()}`,
      period,
      titleEn: `AAT ${period} Research Report — ${nowUtc.slice(0, 10)}`,
      titleFa: `گزارش تحلیلی ${period} ایجنت AAT — ${nowUtc.slice(0, 10)}`,
      summaryEn: `Equity $${this.account.totalEquityUsd.toFixed(2)} (${m.totalReturnPct >= 0 ? "+" : ""}${m.totalReturnPct.toFixed(2)}% vs BTC ${m.benchmarkBtcReturnPct.toFixed(2)}%). Maturity: ${this.maturityState}. Regimes: ${regimesSummary || "Pending data"}.`,
      summaryFa: `سرمایه $${this.account.totalEquityUsd.toFixed(2)} (${m.totalReturnPct >= 0 ? "+" : ""}${m.totalReturnPct.toFixed(2)}٪). وضعیت بلوغ: ${this.maturityState}.`,
      bullishScenario:
        bull.length > 0
          ? `Trend continuation watch on ${bull.join(", ")} if momentum and volume hold above moving averages.`
          : "No asset currently holds a confirmed TRENDING_BULL regime; awaiting breakout confirmation.",
      bearishScenario:
        bear.length > 0
          ? `Defensive cash stance favored against ${bear.join(", ")} while EMA12 remains below EMA26.`
          : "Monitor volatility expansion and failed range breakouts for downside risk.",
      riskAlerts,
      maturityState: this.maturityState,
      evidenceProgress: {
        closedTrades: m.closedTrades,
        closedTradesTarget: this.config.minClosedTradesForMaturity,
        evaluationDays: m.evaluationDays,
        evaluationDaysTarget: this.config.minEvaluationDaysForMaturity,
        distinctRegimes: m.distinctRegimesObserved.length,
        distinctRegimesTarget: this.config.minDistinctRegimesForMaturity,
      },
      disclaimer: "Paper trading research simulation only. Past simulated results do not guarantee future returns.",
      createdAtUtc: nowUtc,
    };

    this.reports.unshift(report);
    if (this.reports.length > MAX_REPORTS) this.reports.length = MAX_REPORTS;
    return report;
  }

  private maybeGeneratePeriodicReports(nowUtc: string): void {
    const dayKey = nowUtc.slice(0, 10);
    if (this.lastDailyReportDateUtc !== dayKey && this.cycles.length > 0) {
      this.lastDailyReportDateUtc = dayKey;
      this.generateReport("DAILY", nowUtc);
    }
    const d = new Date(nowUtc);
    const weekKey = `${d.getUTCFullYear()}-W${String(Math.ceil((d.getUTCDate() + 6 - d.getUTCDay()) / 7)).padStart(2, "0")}`;
    if (this.lastWeeklyReportKeyUtc !== weekKey && this.cycles.length >= 5) {
      this.lastWeeklyReportKeyUtc = weekKey;
      this.generateReport("WEEKLY", nowUtc);
    }
  }

  public rollbackChampion(): { ok: boolean; message: string } {
    if (!this.previousChampionCheckpoint) {
      return { ok: false, message: "No previous champion checkpoint is stored for rollback." };
    }
    const restored = AatMlpNetwork.deserialize(this.previousChampionCheckpoint, "model_rollback", 42);
    if (restored.recoveredFromFallback) {
      return { ok: false, message: "Stored rollback checkpoint failed checksum verification." };
    }
    const oldVersion = this.champion.version;
    this.champion = restored.model;
    this.promotions.unshift({
      id: `prom-rb-${Date.now()}`,
      candidateVersion: this.champion.version,
      previousChampionVersion: oldVersion,
      decision: "ROLLBACK",
      reason: "Manual operator rollback to previous verified champion checkpoint.",
      timestampUtc: new Date().toISOString(),
    });
    this.syncModelMetadata();
    return { ok: true, message: `Rolled back champion from ${oldVersion} to ${this.champion.version}.` };
  }

  public pause(): void {
    this.agentPaused = true;
    this.maturityState = "PAUSED";
    this.emitNotification({
      dedupeKey: `pause-${Date.now()}`,
      category: "AGENT_LIFECYCLE",
      severity: "INFO",
      titleEn: "AAT Agent Paused",
      titleFa: "ایجنت AAT متوقف شد",
      bodyEn: "Autonomous paper cycles paused safely. Existing positions and history preserved.",
      bodyFa: "چرخه‌های خودکار با ایمنی متوقف شدند و تمام تاریخچه حفظ شد.",
      simulatedLabel: false,
    });
  }

  public resume(): void {
    this.agentPaused = false;
    this.recomputeMaturityState();
    this.emitNotification({
      dedupeKey: `resume-${Date.now()}`,
      category: "AGENT_LIFECYCLE",
      severity: "INFO",
      titleEn: "AAT Agent Resumed",
      titleFa: "ایجنت AAT فعال شد",
      bodyEn: `Autonomous paper cycles resumed (${this.maturityState}).`,
      bodyFa: `چرخه‌های خودکار ادامه یافتند (${this.maturityState}).`,
      simulatedLabel: false,
    });
  }

  public triggerKillSwitch(reason = "Manual emergency kill switch activated by operator."): void {
    this.account.killSwitchTriggered = true;
    this.account.killSwitchReason = reason;
    this.maturityState = "DEGRADED";
    this.emitNotification({
      dedupeKey: `kill-manual-${Date.now()}`,
      category: "RISK_EVENT",
      severity: "CRITICAL",
      titleEn: "Emergency Kill Switch Triggered",
      titleFa: "کلید توقف اضطراری فعال شد",
      bodyEn: reason,
      bodyFa: reason,
      simulatedLabel: false,
    });
  }

  public clearKillSwitch(): { ok: boolean; reason: string } {
    if (this.account.currentDrawdownPct >= this.config.maxPortfolioDrawdown * 100) {
      return {
        ok: false,
        reason: `Cannot auto-clear kill switch while portfolio drawdown (${this.account.currentDrawdownPct.toFixed(2)}%) remains at or above ${(this.config.maxPortfolioDrawdown * 100).toFixed(1)}%.`,
      };
    }
    this.account.killSwitchTriggered = false;
    this.account.killSwitchReason = null;
    this.recomputeMaturityState();
    return { ok: true, reason: "Kill switch cleared safely." };
  }

  public exportSnapshot(): AatPersistenceSnapshot {
    reconcileAccount(this.account, this.positions);
    return {
      config: this.config,
      maturityState: this.maturityState,
      agentPaused: this.agentPaused,
      startedAtUtc: this.startedAtUtc,
      lastCycleAtUtc: this.lastCycleAtUtc,
      lastError: this.lastError,
      activeCycleId: this.activeCycleId,
      account: this.account,
      positions: this.positions,
      orders: this.orders.slice(0, MAX_ORDERS),
      closedTrades: this.closedTrades.slice(0, MAX_CLOSED),
      ledger: this.ledger.slice(0, MAX_LEDGER),
      predictions: this.predictions.slice(0, MAX_PREDICTIONS),
      decisions: this.decisions.slice(0, MAX_DECISIONS),
      equityCurve: this.equityCurve.slice(-MAX_EQUITY),
      rewardHistory: this.rewardHistory.slice(0, MAX_REWARDS),
      trainingRuns: this.trainingRuns.slice(0, MAX_TRAINING_RUNS),
      modelVersions: this.modelVersions.slice(0, 20),
      promotions: this.promotions.slice(0, 40),
      championCheckpoint: this.champion.serialize(),
      challengerCheckpoint: this.challenger.serialize(),
      previousChampionCheckpoint: this.previousChampionCheckpoint,
      sgdCheckpoint: this.sgd.serialize(),
      scaler: this.scaler,
      bandit: this.bandit,
      strategyStats: this.strategyStats,
      marketHealth: this.marketHealth,
      regimes: this.regimes,
      newsItems: this.newsItems.slice(0, 30),
      cycles: this.cycles.slice(0, MAX_CYCLES),
      reports: this.reports.slice(0, MAX_REPORTS),
      notifications: this.notifications.slice(0, MAX_NOTIFICATIONS),
      processedIdempotencyKeys: this.processedIdempotencyKeys.slice(0, MAX_IDEMPOTENCY),
      benchmarkStartBtcPrice: this.benchmarkStartBtcPrice,
      distinctRegimesSeen: this.distinctRegimesSeen,
      totalDecisionEvaluations: this.totalDecisionEvaluations,
      noTradeEvaluations: this.noTradeEvaluations,
      championEnsembleWeights: this.championEnsembleWeights,
      lastDailyReportDateUtc: this.lastDailyReportDateUtc,
      lastWeeklyReportKeyUtc: this.lastWeeklyReportKeyUtc,
      marketContexts: this.marketContexts,
      deskEvaluations: this.deskEvaluations,
      tradeJournal: this.tradeJournal.slice(0, 120),
      portfolioRisk: this.portfolioRisk,
      executionSummary: this.executionSummary,
      strategyBacktests: this.strategyBacktests.slice(0, 16),
      relativeStrengthRanking: this.relativeStrengthRanking.slice(0, 12),
      calibrationReport: this.calibrationReport,
      driftPsi: this.driftPsi,
      validationReport: this.validationReport,
      featureReturnRef: this.featureReturnRef.slice(-120),
      featureReturnCur: this.featureReturnCur.slice(-60),
      accountId: this.accountId,
      stateVersion: this.stateVersion,
      lastProcessedClosedBarTimeBySymbol: { ...this.lastProcessedClosedBarTimeBySymbol },
      processedDecisionKeys: this.processedDecisionKeys.slice(0, 240),
      trainedPredictionIds: this.trainedPredictionIds.slice(0, 400),
      ordersTodayDateUtc: this.ordersTodayDateUtc,
      ordersTodayCount: this.ordersTodayCount,
      learningDegraded: this.learningDegraded,
      learningDegradedReason: this.learningDegradedReason,
    };
  }

  /**
   * Runs AAT v2.0 Research Lab validation on demand:
   * - Monte Carlo bootstrap stress test + Deflated Sharpe haircut on closed trades
   * - Independent strictly causal net-of-cost backtest across all 8 registered strategies
   */
  public runValidationLab(barsOverride?: import("../quant/types").OhlcBar[]): {
    validationReport: MonteCarloStressResult;
    strategyBacktests: StrategyBacktestResult[];
    calibrationReport: CalibrationReport;
    driftPsi: number;
  } {
    const tradeReturns = this.closedTrades.map((t) => t.returnPct);
    this.validationReport = runMonteCarloStressTest(tradeReturns, 250, 2026);
    const refBars =
      barsOverride ??
      this.latestSeriesBars.BTCUSDT ??
      Object.values(this.latestSeriesBars)[0] ??
      [];
    if (refBars.length >= 70) {
      this.strategyBacktests = STRATEGY_REGISTRY_V2.map((entry) =>
        runIndependentStrategyBacktest({
          strategyId: entry.id,
          bars: refBars,
          feeBps: this.config.tradingFeeBps,
          slippageBps: this.config.slippageBps,
        })
      );
    }
    const resolvedPairs = this.predictions
      .filter((p) => p.status === "RESOLVED" && typeof p.directionCorrect === "boolean")
      .map((p) => ({ confidence: p.confidence, correct: Boolean(p.directionCorrect), brier: p.brierScore }));
    this.calibrationReport = computeCalibrationReport(resolvedPairs);
    return {
      validationReport: this.validationReport,
      strategyBacktests: this.strategyBacktests,
      calibrationReport: this.calibrationReport,
      driftPsi: this.driftPsi,
    };
  }

  public hydrateSnapshot(snap: Partial<AatPersistenceSnapshot>): void {
    if (typeof snap.accountId === "string" && snap.accountId.trim()) this.accountId = snap.accountId.trim();
    if (typeof snap.stateVersion === "number" && Number.isFinite(snap.stateVersion)) {
      this.stateVersion = Math.max(0, Math.floor(snap.stateVersion));
    }
    if (snap.config) this.config = sanitizeAatConfig(snap.config, DEFAULT_AAT_CONFIG);
    if (snap.maturityState) this.maturityState = snap.maturityState;
    if (typeof snap.agentPaused === "boolean") this.agentPaused = snap.agentPaused;
    if (snap.startedAtUtc) this.startedAtUtc = snap.startedAtUtc;
    if (snap.lastCycleAtUtc !== undefined) this.lastCycleAtUtc = snap.lastCycleAtUtc;
    if (snap.lastError !== undefined) this.lastError = snap.lastError;
    if (snap.account) this.account = { ...this.account, ...snap.account };
    if (Array.isArray(snap.positions)) this.positions = snap.positions;
    if (Array.isArray(snap.orders)) this.orders = snap.orders;
    if (Array.isArray(snap.closedTrades)) this.closedTrades = snap.closedTrades;
    if (Array.isArray(snap.ledger)) this.ledger = snap.ledger;
    if (Array.isArray(snap.predictions)) this.predictions = snap.predictions;
    if (Array.isArray(snap.decisions)) this.decisions = snap.decisions;
    if (Array.isArray(snap.equityCurve) && snap.equityCurve.length > 0) this.equityCurve = snap.equityCurve;
    if (Array.isArray(snap.rewardHistory)) this.rewardHistory = snap.rewardHistory;
    if (Array.isArray(snap.trainingRuns)) this.trainingRuns = snap.trainingRuns;
    if (Array.isArray(snap.modelVersions) && snap.modelVersions.length > 0) this.modelVersions = snap.modelVersions;
    if (Array.isArray(snap.promotions)) this.promotions = snap.promotions;
    if (snap.championCheckpoint) {
      const r = AatMlpNetwork.deserialize(snap.championCheckpoint, "model_0001", 42);
      this.champion = r.model;
    }
    if (snap.challengerCheckpoint) {
      const r = AatMlpNetwork.deserialize(snap.challengerCheckpoint, "model_0002_cand", 137);
      this.challenger = r.model;
    }
    if (snap.previousChampionCheckpoint !== undefined) {
      this.previousChampionCheckpoint = snap.previousChampionCheckpoint;
    }
    if (snap.sgdCheckpoint) this.sgd = new AatOnlineLinearSgd("sgd_v1", snap.sgdCheckpoint);
    if (snap.scaler) this.scaler = snap.scaler;
    if (snap.bandit) this.bandit = snap.bandit;
    if (snap.strategyStats) this.strategyStats = { ...createEmptyStrategyStats(), ...snap.strategyStats };
    if (snap.marketHealth) this.marketHealth = snap.marketHealth;
    if (snap.regimes) this.regimes = snap.regimes;
    if (Array.isArray(snap.newsItems)) this.newsItems = snap.newsItems;
    if (Array.isArray(snap.cycles)) this.cycles = snap.cycles;
    if (Array.isArray(snap.reports)) this.reports = snap.reports;
    if (Array.isArray(snap.notifications)) this.notifications = snap.notifications;
    if (Array.isArray(snap.processedIdempotencyKeys)) this.processedIdempotencyKeys = snap.processedIdempotencyKeys;
    if (snap.lastProcessedClosedBarTimeBySymbol && typeof snap.lastProcessedClosedBarTimeBySymbol === "object") {
      this.lastProcessedClosedBarTimeBySymbol = { ...snap.lastProcessedClosedBarTimeBySymbol };
    }
    if (Array.isArray(snap.processedDecisionKeys)) this.processedDecisionKeys = snap.processedDecisionKeys;
    if (Array.isArray(snap.trainedPredictionIds)) this.trainedPredictionIds = snap.trainedPredictionIds;
    if (typeof snap.ordersTodayDateUtc === "string") this.ordersTodayDateUtc = snap.ordersTodayDateUtc;
    if (typeof snap.ordersTodayCount === "number" && Number.isFinite(snap.ordersTodayCount)) {
      this.ordersTodayCount = Math.max(0, Math.floor(snap.ordersTodayCount));
    }
    if (typeof snap.learningDegraded === "boolean") this.learningDegraded = snap.learningDegraded;
    if (snap.learningDegradedReason !== undefined) this.learningDegradedReason = snap.learningDegradedReason;
    if (snap.benchmarkStartBtcPrice !== undefined) this.benchmarkStartBtcPrice = snap.benchmarkStartBtcPrice;
    if (Array.isArray(snap.distinctRegimesSeen)) this.distinctRegimesSeen = snap.distinctRegimesSeen;
    if (typeof snap.totalDecisionEvaluations === "number") this.totalDecisionEvaluations = snap.totalDecisionEvaluations;
    if (typeof snap.noTradeEvaluations === "number") this.noTradeEvaluations = snap.noTradeEvaluations;
    if (snap.championEnsembleWeights) this.championEnsembleWeights = snap.championEnsembleWeights;
    if (snap.lastDailyReportDateUtc !== undefined) this.lastDailyReportDateUtc = snap.lastDailyReportDateUtc;
    if (snap.lastWeeklyReportKeyUtc !== undefined) this.lastWeeklyReportKeyUtc = snap.lastWeeklyReportKeyUtc;
    if (snap.marketContexts) this.marketContexts = snap.marketContexts;
    if (snap.deskEvaluations) this.deskEvaluations = snap.deskEvaluations;
    if (Array.isArray(snap.tradeJournal)) this.tradeJournal = snap.tradeJournal;
    if (snap.portfolioRisk !== undefined) this.portfolioRisk = snap.portfolioRisk;
    if (snap.executionSummary !== undefined) this.executionSummary = snap.executionSummary;
    if (Array.isArray(snap.strategyBacktests)) this.strategyBacktests = snap.strategyBacktests;
    if (Array.isArray(snap.relativeStrengthRanking)) this.relativeStrengthRanking = snap.relativeStrengthRanking;
    if (snap.calibrationReport !== undefined) this.calibrationReport = snap.calibrationReport;
    if (typeof snap.driftPsi === "number") this.driftPsi = snap.driftPsi;
    if (snap.validationReport !== undefined) this.validationReport = snap.validationReport;
    if (Array.isArray(snap.featureReturnRef)) this.featureReturnRef = snap.featureReturnRef;
    if (Array.isArray(snap.featureReturnCur)) this.featureReturnCur = snap.featureReturnCur;
    const cal = this.getEffectiveLearningCalibration();
    this.bandit.alpha = cal.banditAlpha;
    this.updateEnsembleWeights();
    this.reevaluateLearningState();
    reconcileAccount(this.account, this.positions);
  }

  public toStatusPayload(opts: {
    accountId?: string;
    recoveryState?: AatRecoveryState;
    storageBackend: "turso" | "firestore" | "local-fallback";
    storageNotice: string | null;
    isCycleRunning: boolean;
    schedulerHealth?: AatStatusPayload["schedulerHealth"];
  }): AatStatusPayload {
    const analytics = this.computeMetrics();
    const activeChampion = this.modelVersions.find((v) => v.version === this.champion.version) ?? null;
    const activeChallenger = this.modelVersions.find((v) => v.version === this.challenger.version) ?? null;
    const banditSummary = AAT_STRATEGY_IDS.map((id) => {
      const arm = this.bandit.arms[id];
      return {
        strategyId: id,
        pulls: arm?.pulls ?? 0,
        avgReward: arm && arm.pulls > 0 ? r4(arm.totalReward / arm.pulls) : 0,
      };
    });

    return {
      accountId: opts.accountId ?? this.accountId,
      recoveryState: opts.recoveryState ?? "READY",
      stateVersion: this.stateVersion,
      storageBackend: opts.storageBackend,
      storageNotice: opts.storageNotice,
      isCycleRunning: opts.isCycleRunning,
      config: this.config,
      maturityState: this.maturityState,
      agentPaused: this.agentPaused,
      startedAtUtc: this.startedAtUtc,
      lastCycleAtUtc: this.lastCycleAtUtc,
      lastError: this.lastError,
      account: this.account,
      analytics,
      activeChampion,
      activeChallenger,
      ensembleWeights: this.championEnsembleWeights,
      positions: this.positions,
      latestDecisions: this.decisions.slice(0, 20),
      latestCycle: this.cycles[0] ?? null,
      marketHealth: Object.values(this.marketHealth),
      regimes: Object.values(this.regimes),
      newsItems: this.newsItems.slice(0, 20),
      equityCurve: this.equityCurve,
      rewardHistory: this.rewardHistory.slice(0, 60),
      strategyStats: AAT_STRATEGY_IDS.map((id) => this.strategyStats[id]),
      banditSummary,
      cycles: this.cycles.slice(0, 25),
      notifications: this.notifications.slice(0, 40),
      reports: this.reports.slice(0, 20),
      advisorEligible:
        this.maturityState === "PROVISIONALLY_VALIDATED" ||
        this.maturityState === "MATURE_RESEARCH_AGENT",
      strictSafetyGuarantee: SAFETY_GUARANTEE,
      deskVersion: "2.0.0",
      portfolioRisk: this.portfolioRisk,
      driftPsi: this.driftPsi,
      calibrationStatus: this.calibrationReport?.status ?? "INSUFFICIENT_DATA",
      croVetoCount: Object.values(this.deskEvaluations).filter((d) => d.croVetoed).length,
      lastProcessedClosedBarTimeBySymbol: { ...this.lastProcessedClosedBarTimeBySymbol },
      learningDegraded: this.learningDegraded,
      learningDegradedReason: this.learningDegradedReason,
      schedulerHealth: opts.schedulerHealth,
    };
  }
}
