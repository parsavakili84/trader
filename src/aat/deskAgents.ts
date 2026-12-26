/**
 * 8-Agent Institutional Trading Desk Council & Trade Journal (AAT v2.0).
 *
 * Strictly deterministic, reproducible, zero-LLM-in-hot-loop architecture:
 * 1. Market Analyst         -> structure, regime, MTF alignment, OHLCV volume profile
 * 2. Quantitative Research  -> ML probabilities, expected return, calibration, PSI drift
 * 3. Strategy Selection     -> bandit + regime-compatible strategy shortlist
 * 4. Portfolio Manager      -> exposure, cash reserve, Risk Parity weight comparison
 * 5. Independent Critic     -> explicitly searches for counter-evidence & failure modes
 * 6. Chief Risk Officer     -> FINAL DETERMINISTIC VETO AUTHORITY (cannot be overridden!)
 * 7. Execution Agent        -> spread, slippage, square-root impact estimate
 * 8. Learning Auditor       -> evidence maturity, sample adequacy, missing data disclosure
 */

import type { AatAdvancedMarketContext } from "./marketContext";
import type { CalibrationReport, MetaLabelAssessment } from "./quantValidation";
import type { AatPortfolioRiskSnapshot } from "./riskPortfolioV2";
import type { StrategyV2Id } from "./strategiesV2";
import type { AatAction, AatClosedTradeRecord, AatMarketRegime, AatStrategyId } from "./types";

export type DeskAgentId =
  | "MARKET_ANALYST"
  | "QUANT_RESEARCH"
  | "STRATEGY_SELECTION"
  | "PORTFOLIO_MANAGER"
  | "INDEPENDENT_CRITIC"
  | "CHIEF_RISK_OFFICER"
  | "EXECUTION_AGENT"
  | "LEARNING_AUDITOR";

export interface AatAgentReport {
  agentId: DeskAgentId;
  roleTitle: string;
  verdict: "APPROVE" | "CAUTION" | "VETO" | "INFO";
  confidence: number; // 0..1
  summary: string;
  keyMetrics: string[];
}

export interface AatDeskEvaluation {
  cycleId: string;
  symbol: string;
  evaluatedAtUtc: string;
  proposedAction: AatAction;
  finalAction: AatAction;
  croVetoed: boolean;
  croVetoReason: string | null;
  croAdvisories?: string[];
  criticObjections: string[];
  missingDataDisclosures: string[];
  metaLabel: MetaLabelAssessment;
  fomoDistanceAtr: number;
  selectedStrategyId: StrategyV2Id | AatStrategyId | "ENSEMBLE";
  regimeDetailed: AatAdvancedMarketContext["detailedRegime"];
  estimatedImpactBps: number;
  agents: AatAgentReport[];
}

export type MistakeClassification =
  | "NONE"
  | "FOMO_CHASE"
  | "HIGH_DRIFT"
  | "COST_EROSION"
  | "COUNTER_TREND"
  | "REGIME_MISMATCH"
  | "VALID_LOSS_PROCESS_OK"
  | "LUCKY_WIN_LOW_EDGE";

export interface AatJournalEntry {
  id: string;
  entryKind?: "ENTRY" | "EXIT_REVIEW";
  linkedEntryId?: string | null;
  orderId: string;
  symbol: string;
  strategyId: StrategyV2Id | AatStrategyId | "ENSEMBLE" | "RISK_ENGINE";
  openedAtUtc: string;
  entryPrice: number;
  stopLossPrice: number;
  takeProfitPrice: number;
  regimeAtEntry: AatMarketRegime;
  detailedRegimeAtEntry: AatAdvancedMarketContext["detailedRegime"];
  preTradeThesis: string;
  criticObjectionsAtEntry: string[];
  metaLabelProbAtEntry: number;
  estimatedImpactBps: number;
  processQualityScore: number; // 0..100 (judged strictly on rules/evidence BEFORE outcome)
  status: "OPEN" | "CLOSED";
  // Post-trade review fields (append-only EXIT_REVIEW records keep ENTRY records immutable)
  closedAtUtc: string | null;
  exitPrice: number | null;
  netPnlUsd: number | null;
  returnPct: number | null;
  exitReason: string | null;
  mistakeClass: MistakeClassification | null;
  outcomeVsProcessNote: string | null;
}

function r2(v: number): number {
  return Math.round((Number.isFinite(v) ? v : 0) * 100) / 100;
}

export function runTradingDeskCouncil(params: {
  cycleId: string;
  symbol: string;
  proposedAction: AatAction;
  context: AatAdvancedMarketContext;
  selectedStrategyId: StrategyV2Id | AatStrategyId;
  strategyCompatible: boolean;
  ensembleScore: number;
  ensembleConf: number;
  expectedReturnFrac: number;
  roundTripCostFrac: number;
  spreadBps: number;
  estimatedImpactBps: number;
  metaLabel: MetaLabelAssessment;
  calibration: CalibrationReport;
  driftPsi: number;
  portfolioRisk: AatPortfolioRiskSnapshot;
  dataStale: boolean;
  killSwitchActive: boolean;
  dailyDdBreached: boolean;
  closedTradesCount: number;
  nowUtc: string;
  croDriftVetoEnabled?: boolean;
  croDriftVetoThreshold?: number;
  criticDriftWarningThreshold?: number;
  croMaxFomoAtr?: number;
  croMaxCriticObjections?: number;
  minNetEdgeBps?: number;
}): AatDeskEvaluation {
  const {
    cycleId,
    symbol,
    proposedAction,
    context,
    selectedStrategyId,
    strategyCompatible,
    ensembleScore,
    ensembleConf,
    expectedReturnFrac,
    roundTripCostFrac,
    spreadBps,
    estimatedImpactBps,
    metaLabel,
    calibration,
    driftPsi,
    portfolioRisk,
    dataStale,
    killSwitchActive,
    dailyDdBreached,
    closedTradesCount,
    nowUtc,
  } = params;
  const croDriftVetoEnabled = params.croDriftVetoEnabled ?? true;
  const croDriftVetoThreshold = params.croDriftVetoThreshold ?? 0.35;
  const criticDriftWarningThreshold = params.criticDriftWarningThreshold ?? 0.25;
  const croMaxFomoAtr = params.croMaxFomoAtr ?? 2.6;
  const croMaxCriticObjections = params.croMaxCriticObjections ?? 3;
  const minNetEdgeBps = params.minNetEdgeBps ?? 10;

  const missingDataDisclosures: string[] = [];
  if (!context.orderBook || !context.orderBook.available) {
    missingDataDisclosures.push("Real L2 order book depth unavailable; spread uses ticker/OHLCV estimate.");
  }
  missingDataDisclosures.push("Volume Profile (POC/VAH/VAL) is an OHLCV-derived approximation, not exchange tape.");
  if (calibration.status === "INSUFFICIENT_DATA") {
    missingDataDisclosures.push(`Calibration sample low (${calibration.sampleSize}/10 resolved predictions).`);
  }

  // FOMO / chasing filter: distance above EMA20 expressed in ATR units
  const atrUsd = Math.max(context.lastPrice * 0.005, (context.lastPrice * context.volatility.atrPct) / 100);
  const fomoDistanceAtr = r2((context.lastPrice - context.trend.ema20) / atrUsd);

  // 1. Market Analyst (Advisory only — never blocks execution)
  const maVerdict: AatAgentReport["verdict"] =
    context.detailedRegime === "ABNORMAL_MARKET_CONDITIONS" ||
    context.mtf.conflicting ||
    context.detailedRegime === "STRONG_BEAR_TREND"
      ? "CAUTION"
      : "APPROVE";
  const marketAnalyst: AatAgentReport = {
    agentId: "MARKET_ANALYST",
    roleTitle: "Market Analyst",
    verdict: maVerdict,
    confidence: context.regimeConfidence,
    summary: `${context.detailedRegime} · ${context.structure.patternLabel} · MTF score ${context.mtf.alignmentScore.toFixed(2)}.`,
    keyMetrics: [
      `ADX ${context.trend.adx14.toFixed(1)}`,
      `ATR ${context.volatility.atrPct.toFixed(2)}%`,
      `VWAP $${context.volume.vwap24h.toFixed(2)}`,
      `Approx POC $${context.volume.pocPriceApprox.toFixed(2)}`,
    ],
  };

  // 2. Quantitative Research (Advisory only — never blocks execution)
  const netEdgeBps = (expectedReturnFrac - roundTripCostFrac) * 10_000;
  const qrVerdict: AatAgentReport["verdict"] =
    (croDriftVetoEnabled && driftPsi >= croDriftVetoThreshold) ||
    metaLabel.decision === "REJECT" ||
    driftPsi >= criticDriftWarningThreshold
      ? "CAUTION"
      : "APPROVE";
  const quantResearch: AatAgentReport = {
    agentId: "QUANT_RESEARCH",
    roleTitle: "Quantitative Research",
    verdict: qrVerdict,
    confidence: metaLabel.probability,
    summary: `${metaLabel.reason} PSI drift=${driftPsi.toFixed(2)}.`,
    keyMetrics: [
      `Net Edge ${netEdgeBps.toFixed(0)} bps`,
      `Meta P=${Math.round(metaLabel.probability * 100)}%`,
      `Calib: ${calibration.status}`,
      `ECE ${calibration.ece !== null ? calibration.ece.toFixed(3) : "N/A"}`,
    ],
  };

  // 3. Strategy Selection
  const stratAgent: AatAgentReport = {
    agentId: "STRATEGY_SELECTION",
    roleTitle: "Strategy Selection",
    verdict: !strategyCompatible ? "CAUTION" : proposedAction === "BUY" ? "APPROVE" : "INFO",
    confidence: r2(Math.min(0.95, Math.max(0.25, Math.abs(ensembleScore)))),
    summary: strategyCompatible
      ? `${selectedStrategyId} is compatible with ${context.detailedRegime}.`
      : `${selectedStrategyId} flagged outside primary regime (${context.detailedRegime}).`,
    keyMetrics: [`Selected: ${selectedStrategyId}`, `Ensemble ${ensembleScore.toFixed(2)}`, `Proposed: ${proposedAction}`],
  };

  // 4. Portfolio Manager
  const rpTarget = (portfolioRisk.riskParityWeights[symbol] ?? 0.33) * 100;
  const pmVerdict: AatAgentReport["verdict"] =
    portfolioRisk.cashReservePct < 20 || portfolioRisk.portfolioHeatPct >= portfolioRisk.portfolioHeatLimitPct
      ? "CAUTION"
      : "APPROVE";
  const portfolioManager: AatAgentReport = {
    agentId: "PORTFOLIO_MANAGER",
    roleTitle: "Portfolio Manager",
    verdict: pmVerdict,
    confidence: 0.78,
    summary: `Cash ${portfolioRisk.cashReservePct.toFixed(1)}% · Heat ${portfolioRisk.portfolioHeatPct.toFixed(2)}%/${portfolioRisk.portfolioHeatLimitPct.toFixed(2)}% · RP target ~${rpTarget.toFixed(0)}%.`,
    keyMetrics: [
      `Exposure ${portfolioRisk.grossExposurePct.toFixed(1)}%`,
      `Max Asset ${portfolioRisk.concentrationMaxPct.toFixed(1)}%`,
      `VaR95 ${portfolioRisk.var95Pct !== null ? `${portfolioRisk.var95Pct.toFixed(2)}%` : "N/A"}`,
    ],
  };

  // 5. Independent Critic (adversarially looks for reasons NOT to trade!)
  const criticObjections: string[] = [];
  if (proposedAction === "BUY") {
    if (context.mtf.conflicting) criticObjections.push(`HTF conflict: 1d=${context.mtf.macro1d}, 4h=${context.mtf.trend4h}, 1h=${context.mtf.setup1h}.`);
    if (fomoDistanceAtr > 2.2) criticObjections.push(`Extended price chasing: +${fomoDistanceAtr.toFixed(2)} ATR above EMA20.`);
    if (context.structure.liquiditySweepHypothesis === "HIGH_SWEEP_REJECT") {
      criticObjections.push("Recent swing high rejection (potential bull trap hypothesis).");
    }
    if (context.structure.bosDetected === "BEAR_BOS" || context.structure.chochDetected === "BEAR_CHOCH") {
      criticObjections.push(`Bearish structure event (${context.structure.bosDetected !== "NONE" ? context.structure.bosDetected : context.structure.chochDetected}).`);
    }
    if (metaLabel.decision === "REJECT") criticObjections.push(metaLabel.reason);
    if (driftPsi >= criticDriftWarningThreshold) criticObjections.push(`Feature/return drift elevated (PSI ${driftPsi.toFixed(2)}).`);
    if (!strategyCompatible) criticObjections.push(`Strategy ${selectedStrategyId} mismatches ${context.detailedRegime}.`);
    if (portfolioRisk.psychologyState.cooldownActive) criticObjections.push(portfolioRisk.psychologyState.reason);
    if (context.momentum.rsi14 >= 72) criticObjections.push(`Overbought RSI (${context.momentum.rsi14.toFixed(1)} >= 72).`);
    if (context.orderBook?.available && context.orderBook.orderBookImbalance !== null && context.orderBook.orderBookImbalance < -0.35) {
      criticObjections.push(`Real order book skew heavy ask-side (${context.orderBook.orderBookImbalance.toFixed(2)}).`);
    }
  }
  const critic: AatAgentReport = {
    agentId: "INDEPENDENT_CRITIC",
    roleTitle: "Independent Critic",
    verdict: criticObjections.length >= 1 ? "CAUTION" : "APPROVE",
    confidence: 0.82,
    summary:
      criticObjections.length === 0
        ? "No material counter-evidence triggered against proposed action."
        : `${criticObjections.length} non-blocking risk advisory note(s) logged.`,
    keyMetrics: criticObjections.length > 0 ? criticObjections.slice(0, 3) : ["Clean checklist"],
  };

  // 6. Chief Risk Officer — NON-BLOCKING RISK ADVISORY (Veto authority removed per user directive)
  const croAdvisories: string[] = [];
  if (proposedAction === "BUY") {
    if (killSwitchActive) {
      croAdvisories.push("Risk Advisory: Manual kill switch is active.");
    }
    if (dailyDdBreached) {
      croAdvisories.push("Risk Advisory: Daily drawdown threshold reached.");
    }
    if (dataStale) {
      croAdvisories.push("Risk Advisory: Market data feed is stale.");
    }
    if (context.detailedRegime === "ABNORMAL_MARKET_CONDITIONS") {
      croAdvisories.push("Risk Advisory: Elevated volatility/volume shock detected.");
    }
    if (portfolioRisk.portfolioHeatPct >= portfolioRisk.portfolioHeatLimitPct) {
      croAdvisories.push(`Risk Advisory: Portfolio heat (${portfolioRisk.portfolioHeatPct.toFixed(2)}%) above ${portfolioRisk.portfolioHeatLimitPct.toFixed(2)}% guideline.`);
    }
    if (fomoDistanceAtr > croMaxFomoAtr) {
      croAdvisories.push(`Risk Advisory: Extended move (${fomoDistanceAtr.toFixed(2)} ATR above EMA20).`);
    }
    if (croDriftVetoEnabled && driftPsi >= croDriftVetoThreshold) {
      croAdvisories.push(`Risk Advisory: Elevated concept drift (PSI ${driftPsi.toFixed(2)} >= ${croDriftVetoThreshold.toFixed(2)}).`);
    }
    if (portfolioRisk.psychologyState.cooldownActive && ensembleConf < 0.72) {
      croAdvisories.push(`Risk Advisory: Post-loss cooldown active (conviction ${Math.round(ensembleConf * 100)}%).`);
    }
    if (criticObjections.length >= croMaxCriticObjections) {
      croAdvisories.push(`Risk Advisory: ${criticObjections.length} risk factors flagged by Critic.`);
    }
    if (metaLabel.decision === "REJECT" && netEdgeBps < minNetEdgeBps) {
      croAdvisories.push(`Risk Advisory: Thin net expected edge after costs (${netEdgeBps.toFixed(0)} bps).`);
    }
  }

  // Hard vetoes removed: CRO never blocks trades; only explicit manual kill switch / stale feed stop orders elsewhere.
  const croVetoed = false;
  const croVetoReason: string | null = croAdvisories.length > 0 ? croAdvisories[0] : null;
  const finalAction: AatAction = proposedAction;
  const cro: AatAgentReport = {
    agentId: "CHIEF_RISK_OFFICER",
    roleTitle: "Chief Risk Officer",
    verdict: croAdvisories.length > 0 ? "CAUTION" : proposedAction === "BUY" ? "APPROVE" : "INFO",
    confidence: 0.95,
    summary:
      croAdvisories.length > 0
        ? `${croAdvisories[0]} (Non-blocking advisory)`
        : `Clear ${finalAction} within normal risk guidelines.`,
    keyMetrics: [
      `Heat ${portfolioRisk.portfolioHeatPct.toFixed(2)}%/${portfolioRisk.portfolioHeatLimitPct.toFixed(2)}%`,
      `FOMO ${fomoDistanceAtr.toFixed(2)} ATR`,
      `Psych ${portfolioRisk.psychologyState.riskScaleMultiplier.toFixed(2)}x`,
    ],
  };

  // 7. Execution Agent
  const execVerdict: AatAgentReport["verdict"] =
    spreadBps + estimatedImpactBps > 35 ? "CAUTION" : "APPROVE";
  const executionAgent: AatAgentReport = {
    agentId: "EXECUTION_AGENT",
    roleTitle: "Execution Agent",
    verdict: execVerdict,
    confidence: 0.88,
    summary: `Est. spread ${spreadBps.toFixed(1)} bps + square-root impact ${estimatedImpactBps.toFixed(1)} bps (simulated spot market).`,
    keyMetrics: [
      `Spread ${spreadBps.toFixed(1)} bps`,
      `Impact ${estimatedImpactBps.toFixed(1)} bps`,
      context.orderBook?.available ? `L2 Imbal ${(context.orderBook.orderBookImbalance ?? 0).toFixed(2)}` : "L2 N/A",
    ],
  };

  // 8. Learning Auditor
  const learningAuditor: AatAgentReport = {
    agentId: "LEARNING_AUDITOR",
    roleTitle: "Learning Auditor",
    verdict: closedTradesCount < 15 ? "INFO" : calibration.status === "POOR_CALIBRATION" ? "CAUTION" : "APPROVE",
    confidence: 0.9,
    summary:
      closedTradesCount < 15
        ? `Early evidence window (${closedTradesCount} closed trades); treat conclusions cautiously.`
        : `${closedTradesCount} closed trades recorded; calibration ${calibration.status}.`,
    keyMetrics: [`Closed: ${closedTradesCount}`, `Missing disclosures: ${missingDataDisclosures.length}`],
  };

  return {
    cycleId,
    symbol,
    evaluatedAtUtc: nowUtc,
    proposedAction,
    finalAction,
    croVetoed,
    croVetoReason,
    croAdvisories,
    criticObjections,
    missingDataDisclosures,
    metaLabel,
    fomoDistanceAtr,
    selectedStrategyId,
    regimeDetailed: context.detailedRegime,
    estimatedImpactBps,
    agents: [
      marketAnalyst,
      quantResearch,
      stratAgent,
      portfolioManager,
      critic,
      cro,
      executionAgent,
      learningAuditor,
    ],
  };
}

export function createPreTradeJournalEntry(params: {
  orderId: string;
  symbol: string;
  strategyId: StrategyV2Id | AatStrategyId | "ENSEMBLE";
  openedAtUtc: string;
  entryPrice: number;
  stopLossPrice: number;
  takeProfitPrice: number;
  regimeAtEntry: AatMarketRegime;
  deskEval: AatDeskEvaluation;
  preTradeThesis: string;
}): AatJournalEntry {
  // Process quality score judged strictly before outcome exists
  let pq = 75;
  if (params.deskEval.metaLabel.decision === "ACCEPT") pq += 10;
  pq -= Math.min(35, params.deskEval.criticObjections.length * 12);
  if (params.deskEval.fomoDistanceAtr > 1.8) pq -= 10;
  if (params.deskEval.estimatedImpactBps > 15) pq -= 5;
  const processQualityScore = Math.max(20, Math.min(100, Math.round(pq)));

  return {
    id: `jrn-${params.orderId}`,
    entryKind: "ENTRY",
    linkedEntryId: null,
    orderId: params.orderId,
    symbol: params.symbol,
    strategyId: params.strategyId,
    openedAtUtc: params.openedAtUtc,
    entryPrice: params.entryPrice,
    stopLossPrice: params.stopLossPrice,
    takeProfitPrice: params.takeProfitPrice,
    regimeAtEntry: params.regimeAtEntry,
    detailedRegimeAtEntry: params.deskEval.regimeDetailed,
    preTradeThesis: params.preTradeThesis,
    criticObjectionsAtEntry: params.deskEval.criticObjections.slice(0, 4),
    metaLabelProbAtEntry: params.deskEval.metaLabel.probability,
    estimatedImpactBps: params.deskEval.estimatedImpactBps,
    processQualityScore,
    status: "OPEN",
    closedAtUtc: null,
    exitPrice: null,
    netPnlUsd: null,
    returnPct: null,
    exitReason: null,
    mistakeClass: null,
    outcomeVsProcessNote: null,
  };
}

/**
 * Append-only post-trade review record. Never mutates the original pre-trade ENTRY record so
 * historical pre-trade theses, critic objections, and process quality scores remain immutable.
 */
export function createPostTradeJournalReviewEntry(
  openEntry: AatJournalEntry,
  trade: AatClosedTradeRecord,
  closedAtUtc: string
): AatJournalEntry {
  const review = classifyPostTradeMistake(openEntry, trade);
  return {
    ...openEntry,
    id: `jrn-exit-${trade.id}`,
    entryKind: "EXIT_REVIEW",
    linkedEntryId: openEntry.id,
    status: "CLOSED",
    closedAtUtc,
    exitPrice: trade.exitPrice,
    netPnlUsd: trade.netPnlUsd,
    returnPct: trade.returnPct,
    exitReason: trade.exitReason,
    mistakeClass: review.mistakeClass,
    outcomeVsProcessNote: review.note,
  };
}

export function classifyPostTradeMistake(
  entry: AatJournalEntry,
  trade: AatClosedTradeRecord
): { mistakeClass: MistakeClassification; note: string } {
  const won = trade.netPnlUsd > 0;
  const costRatio = Math.abs(trade.grossPnlUsd) > 0.01 ? (trade.feesUsd + trade.slippageUsd) / Math.abs(trade.grossPnlUsd) : 0;

  if (won) {
    if (entry.processQualityScore < 55 || entry.metaLabelProbAtEntry < 0.5) {
      return {
        mistakeClass: "LUCKY_WIN_LOW_EDGE",
        note: `Profitable (+$${trade.netPnlUsd.toFixed(2)}) despite low pre-trade process score (${entry.processQualityScore}/100); do not reinforce blindly.`,
      };
    }
    return {
      mistakeClass: "NONE",
      note: `Good process (${entry.processQualityScore}/100) aligned with positive net outcome (+$${trade.netPnlUsd.toFixed(2)}).`,
    };
  }

  // Loss classification
  if (entry.criticObjectionsAtEntry.some((o) => o.toLowerCase().includes("chasing") || o.toLowerCase().includes("fomo"))) {
    return {
      mistakeClass: "FOMO_CHASE",
      note: "Entered extended above EMA20; tighten FOMO ATR gate.",
    };
  }
  if (entry.criticObjectionsAtEntry.some((o) => o.toLowerCase().includes("drift"))) {
    return {
      mistakeClass: "HIGH_DRIFT",
      note: "Concept drift warning was active prior to entry.",
    };
  }
  if (entry.criticObjectionsAtEntry.some((o) => o.toLowerCase().includes("htf conflict"))) {
    return {
      mistakeClass: "COUNTER_TREND",
      note: "Higher-timeframe conflict worked against the lower-timeframe entry.",
    };
  }
  if (entry.criticObjectionsAtEntry.some((o) => o.toLowerCase().includes("mismatches"))) {
    return {
      mistakeClass: "REGIME_MISMATCH",
      note: "Strategy operated outside its primary suited regime.",
    };
  }
  if (costRatio > 0.45 && Math.abs(trade.returnPct) < 0.8) {
    return {
      mistakeClass: "COST_EROSION",
      note: "Fees and slippage materially eroded a small gross move.",
    };
  }
  return {
    mistakeClass: "VALID_LOSS_PROCESS_OK",
    note: `Disciplined loss inside defined stop-loss (process score ${entry.processQualityScore}/100).`,
  };
}
