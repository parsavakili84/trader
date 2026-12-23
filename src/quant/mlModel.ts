/**
 * Deterministic Walk-Forward Machine Learning, Deep Learning (Residual MLP),
 * Multi-Horizon Predictor, and Self-Learning Reinforcement Learning Engine for Gold.
 *
 * Strictly Read-Only & Causal:
 * - 12 stationary causal features computed only on closed bars.
 * - Walk-forward purged OOS validation for both Logistic and Deep MLP.
 * - Online inverse-Brier Hedge meta-ensemble with cross-scan memory.
 * - Multi-horizon price & probability forecasting (+4, +8, +12 bars).
 * - Loss-averse Q-learning policy with capital preservation ("WAIT_PRESERVE").
 */

import {
  buildDeepLearningEnsembleSummary,
  computeModelExperience,
  computeMultiHorizonPredictions,
  fitCalibratedDeepMlp,
  loadRlMemory,
  predictDeepMlpSingle,
  runCausalRlPolicy,
  type PersistedRlMemory,
} from "./deepRlModel";
import type {
  BearishReversalSignal,
  DeepLearningSummary,
  HorizonPricePrediction,
  HtfMlContext,
  IndicatorSeries,
  MarketRegime,
  MlDirectionalForecast,
  MlFeatureContribution,
  OhlcBar,
  PersistedMultiYearMlModel,
  RlPolicySummary,
  StructureEvent,
  VolumeProfile,
} from "./types";

export type {
  BearishReversalSignal,
  DeepLearningSummary,
  HorizonPricePrediction,
  MlDirectionalForecast,
  MlFeatureContribution,
  RlPolicySummary,
};

export const FEATURE_NAMES = [
  "EMA 20/50 Trend Spread",
  "RSI(14) Momentum",
  "MACD Histogram / ATR",
  "ADX Directional Balance (+DI/-DI)",
  "Relative Volume (RVOL)",
  "Price vs 48-Bar VWAP (ATR Units)",
  "Bollinger Band %B",
  "Confirmed Structure Bias (BOS/CHoCH)",
  "3-Bar Return Momentum / ATR",
  "8-Bar Return Trend / ATR",
  "Candle Body Efficiency",
  "ATR Volatility Regime Ratio",
] as const;

function sigmoid(z: number): number {
  const clamped = Math.max(-20, Math.min(20, z));
  return 1 / (1 + Math.exp(-clamped));
}

function computeEmaRaw(values: number[], period: number): number[] {
  const out = new Array<number>(values.length).fill(values[0] ?? 0);
  const k = 2 / (period + 1);
  for (let i = 1; i < values.length; i++) {
    out[i] = values[i] * k + out[i - 1] * (1 - k);
  }
  return out;
}

export function buildFeatureMatrix(
  bars: OhlcBar[],
  indicators: IndicatorSeries,
  structureEvents: StructureEvent[],
  _volumeProfile: VolumeProfile
): number[][] {
  const n = bars.length;
  const closes = bars.map((b) => b.close);
  const ema12 = computeEmaRaw(closes, 12);
  const ema26 = computeEmaRaw(closes, 26);
  const macdLine = closes.map((_, i) => ema12[i] - ema26[i]);
  const macdSignal = computeEmaRaw(macdLine, 9);

  // Strictly causal latest structure direction at each bar index
  const structBias = new Array<number>(n).fill(0);
  let evPtr = 0;
  let lastDir = 0;
  for (let i = 0; i < n; i++) {
    while (evPtr < structureEvents.length && structureEvents[evPtr].index <= i) {
      lastDir = structureEvents[evPtr].direction === "BULLISH" ? 1 : -1;
      evPtr++;
    }
    structBias[i] = lastDir;
  }

  const matrix: number[][] = [];

  for (let i = 0; i < n; i++) {
    const c = bars[i].close;
    const atr = Math.max(1e-6, indicators.atr14[i] ?? c * 0.005);
    const e20 = indicators.ema20[i] ?? c;
    const e50 = indicators.ema50[i] ?? c;
    const emaSpread = (e20 - e50) / atr;
    const rsiNorm = ((indicators.rsi14[i] ?? 50) - 50) / 25;
    const macdHistNorm = (macdLine[i] - macdSignal[i]) / atr;
    const diBalance = ((indicators.plusDi[i] ?? 20) - (indicators.minusDi[i] ?? 20)) / 30;
    const rvolCentered = Math.min(3, Math.max(-1, (indicators.rvol20[i] ?? 1) - 1));

    // Strictly causal trailing 48-bar VWAP anchor (never future-leaked full-sample POC)
    let pvSum = 0;
    let vSum = 0;
    const winStart = Math.max(0, i - 47);
    for (let k = winStart; k <= i; k++) {
      const tp = (bars[k].high + bars[k].low + bars[k].close) / 3;
      const v = Math.max(1e-3, bars[k].volume);
      pvSum += tp * v;
      vSum += v;
    }
    const causalAnchor = vSum > 0 ? pvSum / vSum : c;
    const vwapDist = Math.max(-4, Math.min(4, (c - causalAnchor) / atr));

    const bbU = indicators.bbUpper[i];
    const bbL = indicators.bbLower[i];
    let pctB = 0;
    if (bbU !== null && bbL !== null && bbU > bbL) {
      pctB = Math.max(-1.5, Math.min(1.5, ((c - bbL) / (bbU - bbL) - 0.5) * 2));
    }

    // 4 stationary extensions:
    const close3 = bars[Math.max(0, i - 3)].close;
    const mom3 = Math.max(-4, Math.min(4, (c - close3) / atr));

    const close8 = bars[Math.max(0, i - 8)].close;
    const trend8 = Math.max(-5, Math.min(5, (c - close8) / atr));

    const barRange = Math.max(1e-6, bars[i].high - bars[i].low);
    const bodyEff = Math.max(-1, Math.min(1, (c - bars[i].open) / barRange));

    let atrSum = 0;
    let atrCount = 0;
    for (let k = Math.max(0, i - 47); k <= i; k++) {
      const a = indicators.atr14[k];
      if (a !== null && a > 0) {
        atrSum += a;
        atrCount++;
      }
    }
    const atrBase = atrCount > 0 ? atrSum / atrCount : atr;
    const atrRatio = Math.max(-1.5, Math.min(2.5, atr / Math.max(1e-4, atrBase) - 1));

    matrix.push([
      emaSpread,
      rsiNorm,
      macdHistNorm,
      diBalance,
      rvolCentered,
      vwapDist,
      pctB,
      structBias[i],
      mom3,
      trend8,
      bodyEff,
      atrRatio,
    ]);
  }
  return matrix;
}

export interface FittedModel {
  weights: number[];
  bias: number;
  means: number[];
  stds: number[];
}

function fitLogisticRegression(
  X: number[][],
  y: number[],
  epochs = 160,
  lr = 0.06,
  l2 = 0.45
): FittedModel {
  const n = X.length;
  const d = X[0]?.length ?? FEATURE_NAMES.length;
  const means = new Array<number>(d).fill(0);
  const stds = new Array<number>(d).fill(1);

  if (n === 0) {
    return { weights: new Array<number>(d).fill(0), bias: 0, means, stds };
  }

  for (let j = 0; j < d; j++) {
    let s = 0;
    for (let i = 0; i < n; i++) s += X[i][j];
    means[j] = s / n;

    let v = 0;
    for (let i = 0; i < n; i++) {
      const diff = X[i][j] - means[j];
      v += diff * diff;
    }
    stds[j] = Math.max(1e-4, Math.sqrt(v / n));
  }

  const Xs = X.map((row) => row.map((val, j) => (val - means[j]) / stds[j]));
  const weights = new Array<number>(d).fill(0);
  let bias = 0;

  for (let ep = 0; ep < epochs; ep++) {
    const gradW = new Array<number>(d).fill(0);
    let gradB = 0;

    for (let i = 0; i < n; i++) {
      let z = bias;
      for (let j = 0; j < d; j++) z += weights[j] * Xs[i][j];
      const err = sigmoid(z) - y[i];
      gradB += err;
      for (let j = 0; j < d; j++) gradW[j] += err * Xs[i][j];
    }

    bias -= (lr * gradB) / n;
    for (let j = 0; j < d; j++) {
      weights[j] -= lr * (gradW[j] / n + l2 * weights[j]);
    }
  }

  return { weights, bias, means, stds };
}

function rawLogit(row: number[], model: FittedModel): { z: number; standardized: number[] } {
  const standardized = row.map((v, j) => (v - model.means[j]) / model.stds[j]);
  let z = model.bias;
  for (let j = 0; j < model.weights.length; j++) {
    z += model.weights[j] * standardized[j];
  }
  return { z, standardized };
}

export function fitCalibratedLogisticModel(
  X: number[][],
  y: number[],
  horizon: number,
  l2 = 0.75
): FittedModel {
  if (X.length < 45) {
    return fitLogisticRegression(X, y, 160, 0.06, Math.max(0.65, l2));
  }

  const innerSplit = Math.max(20, Math.floor(X.length * 0.68));
  const valStart = Math.min(X.length, innerSplit + horizon);
  const baseModel = fitLogisticRegression(
    X.slice(0, innerSplit),
    y.slice(0, innerSplit),
    160,
    0.06,
    l2
  );

  if (valStart >= X.length - 5) {
    return fitLogisticRegression(X, y, 160, 0.06, l2);
  }

  const valLogits: number[] = [];
  const valTargets: number[] = [];
  for (let i = valStart; i < X.length; i++) {
    valLogits.push(rawLogit(X[i], baseModel).z);
    valTargets.push(y[i]);
  }

  let plattA = 0.65;
  let plattB = 0;
  const lr = 0.05;
  const vn = valLogits.length;
  for (let ep = 0; ep < 90; ep++) {
    let gA = 0;
    let gB = 0;
    for (let i = 0; i < vn; i++) {
      const p = sigmoid(plattA * valLogits[i] + plattB);
      const err = p - valTargets[i];
      gA += err * valLogits[i];
      gB += err;
    }
    plattA = Math.max(0.15, Math.min(0.95, plattA - lr * (gA / vn + 0.22 * (plattA - 0.55))));
    plattB = Math.max(-0.9, Math.min(0.9, plattB - lr * (gB / vn + 0.14 * plattB)));
  }

  const fullModel = fitLogisticRegression(X, y, 160, 0.06, l2);
  return {
    weights: fullModel.weights.map((w) => w * plattA),
    bias: fullModel.bias * plattA + plattB,
    means: fullModel.means,
    stds: fullModel.stds,
  };
}

/**
 * Fits a strongly L2-regularized, Platt-calibrated logistic model across multi-year pooled
 * stationary feature rows with strictly chronological purged OOS validation.
 */
export function fitMultiYearPooledLogisticModel(
  X: number[][],
  y: number[],
  horizon = 8
): PersistedMultiYearMlModel | null {
  const n = Math.min(X.length, y.length);
  if (n < 60) return null;

  const split = Math.max(30, Math.floor(n * 0.7));
  const oosStart = Math.min(n, split + horizon);
  let oosHits = 0;
  let oosBrierSum = 0;
  let oosCount = 0;

  if (oosStart < n - 4) {
    const wfModel = fitCalibratedLogisticModel(X.slice(0, split), y.slice(0, split), horizon, 1.25);
    for (let i = oosStart; i < n; i++) {
      const { prob } = predictSingle(X[i], wfModel);
      const yTrue = y[i];
      if ((prob >= 0.5 ? 1 : 0) === yTrue) oosHits++;
      oosBrierSum += (prob - yTrue) ** 2;
      oosCount++;
    }
  }

  const finalModel = fitCalibratedLogisticModel(X.slice(0, n), y.slice(0, n), horizon, 1.25);
  const round4 = (v: number) => Math.round(v * 10000) / 10000;

  return {
    weights: finalModel.weights.map(round4),
    bias: round4(finalModel.bias),
    means: finalModel.means.map(round4),
    stds: finalModel.stds.map((s) => round4(Math.max(0.0001, s))),
    sampleCount: n,
    oosSamples: oosCount,
    oosAccuracyPct: oosCount > 0 ? Math.round((oosHits / oosCount) * 1000) / 10 : 50,
    oosBrierScore: oosCount > 0 ? Math.round((oosBrierSum / oosCount) * 1000) / 1000 : 0.25,
    trainedAtUtc: new Date().toISOString(),
  };
}

export function predictSingle(
  row: number[],
  model: FittedModel
): { prob: number; standardized: number[] } {
  const { z, standardized } = rawLogit(row, model);
  return { prob: sigmoid(z), standardized };
}

function logit(p: number): number {
  const clamped = Math.max(0.02, Math.min(0.98, p));
  return Math.log(clamped / (1 - clamped));
}

function regimeFamily(r: MarketRegime): "TREND_BULL" | "TREND_BEAR" | "MEAN_REV" {
  if (r === "TRENDING_BULL") return "TREND_BULL";
  if (r === "TRENDING_BEAR") return "TREND_BEAR";
  return "MEAN_REV";
}

function computeCausalRegimeLogitShift(
  trainY: number[],
  trainRegimes: MarketRegime[],
  targetRegime: MarketRegime
): { shift: number; matchedCount: number } {
  const targetFam = regimeFamily(targetRegime);
  let pos = 0;
  let count = 0;
  for (let i = 0; i < trainY.length; i++) {
    if (regimeFamily(trainRegimes[i] ?? "RANGING") === targetFam) {
      pos += trainY[i];
      count++;
    }
  }
  if (count < 12) return { shift: 0, matchedCount: count };
  // Laplace-smoothed regime win rate minus overall base rate, gently shrunk
  const globalRate = (trainY.reduce((a, b) => a + b, 0) + 4) / (trainY.length + 8);
  const famRate = (pos + 4) / (count + 8);
  const rawShift = (logit(famRate) - logit(globalRate)) * 0.45;
  const bounded = Math.max(-0.22, Math.min(0.22, rawShift));
  return { shift: bounded, matchedCount: count };
}

function computeHtfMacroLogitShift(
  htfContext?: HtfMlContext | null,
  macroBiasScore?: number | null
): { shift: number; htfApplied: boolean; macroApplied: boolean } {
  let shift = 0;
  let htfApplied = false;
  let macroApplied = false;

  if (htfContext && htfContext.trendSign !== 0) {
    htfApplied = true;
    const strength = Math.max(0.25, Math.min(1, htfContext.trendStrength));
    const alignBoost = htfContext.alignedWithStructure ? 1.15 : 0.8;
    shift += htfContext.trendSign * 0.22 * strength * alignBoost;
  }

  if (macroBiasScore !== undefined && macroBiasScore !== null && Number.isFinite(macroBiasScore) && Math.abs(macroBiasScore) >= 8) {
    macroApplied = true;
    const norm = Math.max(-1, Math.min(1, macroBiasScore / 100));
    shift += norm * 0.14;
  }

  return {
    shift: Math.max(-0.35, Math.min(0.35, shift)),
    htfApplied,
    macroApplied,
  };
}

export function runMlDirectionalForecast(params: {
  bars: OhlcBar[];
  indicators: IndicatorSeries;
  structureEvents: StructureEvent[];
  volumeProfile: VolumeProfile;
  regime: MarketRegime;
  lowLiqChop: boolean;
  horizonBars?: number;
  regimeSeries?: MarketRegime[];
  spreadUsd?: number;
  symbol?: string;
  skipRlSave?: boolean;
  rlMemoryOverride?: PersistedRlMemory;
  htfContext?: HtfMlContext | null;
  macroBiasScore?: number | null;
}): MlDirectionalForecast {
  const { bars, indicators, structureEvents, volumeProfile, regime, lowLiqChop } = params;
  const horizon = params.horizonBars ?? 8;
  const n = bars.length;

  const matrix = buildFeatureMatrix(bars, indicators, structureEvents, volumeProfile);
  const startIdx = Math.min(50, Math.max(15, Math.floor(n * 0.2)));
  const maxTrainEnd = n - horizon - 1;

  const allX: number[][] = [];
  const allY: number[] = [];
  const allRegimes: MarketRegime[] = [];
  const regimeSeq = params.regimeSeries ?? bars.map(() => regime);

  for (let i = startIdx; i <= maxTrainEnd; i++) {
    const futureClose = bars[i + horizon]?.close;
    const currClose = bars[i]?.close;
    if (!futureClose || !currClose) continue;
    allX.push(matrix[i]);
    allY.push(futureClose > currClose ? 1 : 0);
    allRegimes.push(regimeSeq[i] ?? regime);
  }

  // Purged walk-forward split: train on first 70%, evaluate strictly OOS on final 30%
  const split = Math.max(20, Math.floor(allX.length * 0.7));
  const oosStart = Math.min(allX.length, split + horizon);

  let oosHits = 0;
  let oosBrierSum = 0;
  let oosCount = 0;
  let dlOosHits = 0;
  let dlOosBrierSum = 0;
  let logOosBrierSum = 0;

  const mem = params.rlMemoryOverride ?? loadRlMemory(params.symbol);
  const multiYearModel =
    mem.multiYearMl && mem.multiYearMl.sampleCount >= 60 ? mem.multiYearMl : null;
  let myWeight = 0;

  if (split >= 20 && oosStart < allX.length) {
    const wfLogistic = fitCalibratedLogisticModel(
      allX.slice(0, split),
      allY.slice(0, split),
      horizon
    );
    const wfDeepMlp = fitCalibratedDeepMlp(
      allX.slice(0, split),
      allY.slice(0, split),
      horizon,
      75
    );

    // Initial inverse-Brier weights from prior scans memory (high sensitivity to penalize overfit models)
    const expL = Math.exp(-24 * mem.logBrierEma);
    const expD = Math.exp(-24 * mem.dlBrierEma);
    const initWLog = Math.max(0.05, Math.min(0.95, expL / Math.max(1e-12, expL + expD)));

    if (multiYearModel) {
      const shortPriorBrier = Math.min(mem.logBrierEma, mem.dlBrierEma);
      const expMy = Math.exp(-24 * multiYearModel.oosBrierScore);
      const expShort = Math.exp(-24 * shortPriorBrier);
      myWeight = Math.max(0.4, Math.min(0.85, expMy / Math.max(1e-12, expMy + expShort)));
    }

    const trainYSlice = allY.slice(0, split);
    const trainRegimeSlice = allRegimes.slice(0, split);

    for (let i = oosStart; i < allX.length; i++) {
      const { prob: logProb } = predictSingle(allX[i], wfLogistic);
      const dlProb = predictDeepMlpSingle(allX[i], wfDeepMlp);
      const shortEnsProb = initWLog * logProb + (1 - initWLog) * dlProb;
      const baseEnsProb = multiYearModel
        ? (1 - myWeight) * shortEnsProb + myWeight * predictSingle(allX[i], multiYearModel).prob
        : shortEnsProb;
      // Causal regime-conditioned prior shift computed ONLY on training prefix
      const regShift = computeCausalRegimeLogitShift(
        trainYSlice,
        trainRegimeSlice,
        allRegimes[i] ?? regime
      ).shift;
      const ensProb = sigmoid(logit(baseEnsProb) + regShift);

      const yTrue = allY[i];
      if ((ensProb >= 0.5 ? 1 : 0) === yTrue) oosHits++;
      if ((dlProb >= 0.5 ? 1 : 0) === yTrue) dlOosHits++;

      oosBrierSum += (ensProb - yTrue) ** 2;
      dlOosBrierSum += (dlProb - yTrue) ** 2;
      logOosBrierSum += (logProb - yTrue) ** 2;
      oosCount++;
    }
  } else if (multiYearModel) {
    myWeight = 0.5;
  }

  const liveOosAcc = oosCount > 0 ? (oosHits / oosCount) * 100 : 50;
  const liveOosBrier = oosCount > 0 ? oosBrierSum / oosCount : 0.25;
  const dlOosAcc = oosCount > 0 ? (dlOosHits / oosCount) * 100 : 50;
  const dlOosBrier = oosCount > 0 ? dlOosBrierSum / oosCount : 0.25;
  const logOosBrier = oosCount > 0 ? logOosBrierSum / oosCount : 0.25;

  // Combine purged multi-year OOS evidence (bounded weight so recent regime still governs) with live OOS
  const myEvidenceWeight = multiYearModel ? Math.min(240, multiYearModel.oosSamples) : 0;
  const totalEvidenceN = oosCount + myEvidenceWeight;
  const combinedOosAcc =
    multiYearModel && totalEvidenceN > 0
      ? (liveOosAcc * oosCount + multiYearModel.oosAccuracyPct * myEvidenceWeight) / totalEvidenceN
      : liveOosAcc;
  const combinedOosBrier =
    multiYearModel && totalEvidenceN > 0
      ? (liveOosBrier * oosCount + multiYearModel.oosBrierScore * myEvidenceWeight) / totalEvidenceN
      : liveOosBrier;

  const oosAccuracyPct = Math.round(combinedOosAcc * 10) / 10;
  const oosBrierScore = Math.round(combinedOosBrier * 1000) / 1000;

  const skillValidated = totalEvidenceN >= 12 && oosBrierScore < 0.25 && oosAccuracyPct > 50;
  const marginalEdge =
    !skillValidated &&
    totalEvidenceN >= 24 &&
    oosAccuracyPct >= 51.0 &&
    oosBrierScore <= 0.256;
  const validationTier: "VALIDATED" | "MARGINAL_EDGE" | "UNVALIDATED" = skillValidated
    ? "VALIDATED"
    : marginalEdge
      ? "MARGINAL_EDGE"
      : "UNVALIDATED";

  const guardrailReason = skillValidated
    ? undefined
    : marginalEdge
      ? `Marginal OOS edge (Acc ${oosAccuracyPct.toFixed(1)}% / Brier ${oosBrierScore.toFixed(3)}, N=${totalEvidenceN}) — running in soft advisory mode (40% of earned authority).`
      : totalEvidenceN < 12
        ? `Insufficient OOS validation samples (N=${totalEvidenceN} < 12) — ML directional vote muted.`
        : `OOS Brier ${oosBrierScore.toFixed(3)} / Acc ${oosAccuracyPct.toFixed(1)}% fails coin-flip skill gate (Brier < 0.25 & Acc > 50%) — ML vote muted to NEUTRAL.`;

  // Train final causal models up to maxTrainEnd (strictly closed historical data)
  const finalLogistic = fitCalibratedLogisticModel(allX, allY, horizon);
  const finalDeepMlp = fitCalibratedDeepMlp(allX, allY, horizon, 95);

  const latestRow = matrix[n - 1] ?? new Array<number>(FEATURE_NAMES.length).fill(0);
  const { prob: rawLogProb, standardized } = predictSingle(latestRow, finalLogistic);
  const rawDlProb = predictDeepMlpSingle(latestRow, finalDeepMlp);
  const multiYearProb = multiYearModel ? predictSingle(latestRow, multiYearModel).prob : null;

  // Blend Logistic + Deep MLP via adaptive meta-ensemble
  const { summary: deepLearning, ensembleBullProb: shortEnsembleBullProb } =
    buildDeepLearningEnsembleSummary({
      dlBullProb: rawDlProb,
      logisticBullProb: rawLogProb,
      dlOosAcc,
      dlOosBrier,
      logOosBrier,
      epochsTrained: 95,
      memory: mem,
    });

  // Blend persisted multi-year calibrated model into final ensemble probability when available
  const baseEnsembleBullProb =
    multiYearProb !== null
      ? (1 - myWeight) * shortEnsembleBullProb + myWeight * multiYearProb
      : shortEnsembleBullProb;

  // Apply causal regime-conditioned prior shrinkage + bounded 4H HTF & macro Bayes logit shift
  const regimePrior = computeCausalRegimeLogitShift(allY, allRegimes, regime);
  const htfMacro = computeHtfMacroLogitShift(params.htfContext, params.macroBiasScore);
  const adjustedLogit = logit(baseEnsembleBullProb) + regimePrior.shift + htfMacro.shift;
  const rawEnsembleBullProb = sigmoid(adjustedLogit);
  const regimePriorShiftPct =
    Math.round((sigmoid(logit(baseEnsembleBullProb) + regimePrior.shift) - baseEnsembleBullProb) * 1000) / 10;
  const htfContextShiftPct =
    Math.round((sigmoid(logit(baseEnsembleBullProb) + regimePrior.shift + htfMacro.shift) - sigmoid(logit(baseEnsembleBullProb) + regimePrior.shift)) * 1000) / 10;

  // Calibrated shrinkage toward 0.50 when sample count is small, marginal/unvalidated, or LOW_LIQ_CHOP is active
  const shrink = skillValidated
    ? lowLiqChop
      ? 0.65
      : 0.85
    : marginalEdge
      ? 0.55
      : 0.45;
  const bullProb = 0.5 + (rawEnsembleBullProb - 0.5) * shrink;
  const bullishProbPct = Math.round(Math.max(15, Math.min(85, bullProb * 100)));
  const bearishProbPct = 100 - bullishProbPct;

  // Exact mathematical attribution: impact = calibratedWeight * standardizedFeature
  const topDrivers: MlFeatureContribution[] = FEATURE_NAMES.map((name, idx) => ({
    name,
    value: Math.round((latestRow[idx] ?? 0) * 100) / 100,
    weight: Math.round((finalLogistic.weights[idx] ?? 0) * 1000) / 1000,
    impact: Math.round((standardized[idx] ?? 0) * (finalLogistic.weights[idx] ?? 0) * 1000) / 1000,
  }))
    .sort((a, b) => Math.abs(b.impact) - Math.abs(a.impact))
    .slice(0, 5);

  // Dedicated Bearish Reversal / Downturn Detector
  const last = n - 1;
  const lastBar = bars[last];
  const price = lastBar?.close ?? 0;
  const atr = indicators.atr14[last] ?? Math.max(price * 0.005, 1);
  const e20 = indicators.ema20[last] ?? price;
  const e50 = indicators.ema50[last] ?? price;
  const rsi = indicators.rsi14[last] ?? 50;
  const latestStruct = structureEvents[structureEvents.length - 1] ?? null;
  const recentBearDiv = [...indicators.divergences]
    .reverse()
    .find((d) => d.direction === "BEARISH" && last - d.index <= 16);

  let bearScore = skillValidated ? Math.max(0, bearishProbPct - 35) * 1.15 : 0;
  const bearTriggers: string[] = [];

  if (skillValidated && bearishProbPct >= 58) {
    bearTriggers.push(
      `Validated ML bearish probability elevated at ${bearishProbPct}% over the next ${horizon} bars.`
    );
  }
  if (latestStruct && latestStruct.direction === "BEARISH" && last - latestStruct.index <= 24) {
    bearScore += latestStruct.type === "CHoCH" ? 26 : 20;
    bearTriggers.push(
      `Confirmed bearish ${latestStruct.type} broke below $${latestStruct.breakLevel.toFixed(2)}.`
    );
  }
  if (e20 < e50) {
    bearScore += 16;
    bearTriggers.push(`Short-term EMA 20 ($${e20.toFixed(2)}) sits below EMA 50 ($${e50.toFixed(2)}).`);
  }
  if (recentBearDiv) {
    bearScore += 18;
    bearTriggers.push(
      `Causal bearish RSI divergence detected (RSI ${recentBearDiv.rsiStart.toFixed(1)} -> ${recentBearDiv.rsiEnd.toFixed(1)}).`
    );
  }
  if (regime === "TRENDING_BEAR" || regime === "HIGH_VOL_SHOCK") {
    bearScore += 16;
    bearTriggers.push(`Active hysteresis regime is ${regime}, elevating downside risk.`);
  }
  if (rsi >= 70) {
    bearScore += 10;
    bearTriggers.push(`RSI(14) is stretched overbought (${rsi.toFixed(1)}), increasing pullback vulnerability.`);
  }

  const clampedBearScore = Math.max(0, Math.min(100, Math.round(bearScore)));
  const riskLevel: BearishReversalSignal["riskLevel"] =
    clampedBearScore >= 65 ? "HIGH_WARNING" : clampedBearScore >= 40 ? "ELEVATED" : "LOW";

  if (bearTriggers.length === 0) {
    bearTriggers.push("No confirmed bearish structural breakdown or momentum divergence at latest close.");
  }

  let signal: MlDirectionalForecast["signal"] = "NEUTRAL_WAIT";
  if (skillValidated) {
    if (riskLevel === "HIGH_WARNING" || bearishProbPct >= 60) {
      signal = "BEARISH_REVERSAL_ALERT";
    } else if (bullishProbPct >= 56 && riskLevel === "LOW") {
      signal = "BULLISH_ENTRY_WATCH";
    }
  } else if (riskLevel === "HIGH_WARNING") {
    signal = "BEARISH_REVERSAL_ALERT";
  }

  const entryCenter =
    signal === "BULLISH_ENTRY_WATCH"
      ? Math.min(price, (price + e20) / 2)
      : signal === "BEARISH_REVERSAL_ALERT"
        ? Math.max(price, (price + e20) / 2)
        : price;
  const halfBand = atr * 0.35;

  // Multi-Horizon Price Predictions (+4, +8, +12 bars)
  const predictions: HorizonPricePrediction[] = computeMultiHorizonPredictions({
    bars,
    matrix,
    indicators,
    baseHorizonBullProb: bullProb,
    skillValidated,
    lowLiqChop,
    fitLogisticAtHorizon: (h: number) => {
      const hX: number[][] = [];
      const hY: number[] = [];
      for (let k = startIdx; k <= n - h - 1; k++) {
        const futureC = bars[k + h]?.close;
        const curC = bars[k]?.close;
        if (futureC && curC) {
          hX.push(matrix[k]);
          hY.push(futureC > curC ? 1 : 0);
        }
      }
      if (hX.length < 24) return { prob: 0.5 };
      const m = fitCalibratedLogisticModel(hX, hY, h);
      const res = predictSingle(latestRow, m);
      return { prob: res.prob };
    },
  });

  // Self-Learning Reinforcement Learning Loss-Averse Q-Policy
  const reinforcementLearning: RlPolicySummary = runCausalRlPolicy({
    bars,
    indicators,
    regimeSeries: params.regimeSeries ?? bars.map(() => regime),
    currentRegime: regime,
    lowLiqChop,
    ensembleBullProb: bullProb,
    skillValidated,
    horizon,
    spreadUsd: params.spreadUsd ?? 0.35,
    symbol: params.symbol,
    memory: mem,
    skipSave: params.skipRlSave,
  });

  const experience = computeModelExperience(mem, skillValidated);
  const effectiveVoteWeightPct =
    experience.tier === "NOVICE"
      ? 0
      : skillValidated
        ? experience.authorityPct
        : marginalEdge
          ? Math.round(experience.authorityPct * 0.4)
          : 0;

  return {
    modelName: multiYearModel
      ? "Multi-Year Prior + Residual MLP + Calibrated Logistic Ensemble"
      : "Ensemble (Calibrated L2 Logistic + 2-Layer Residual MLP)",
    horizonBars: horizon,
    trainingSamples: allX.length + (multiYearModel?.sampleCount ?? 0),
    oosSamples: totalEvidenceN,
    oosAccuracyPct,
    oosBrierScore,
    bullishProbPct,
    bearishProbPct,
    signal,
    entryZoneLow: Math.round((entryCenter - halfBand) * 100) / 100,
    entryZoneHigh: Math.round((entryCenter + halfBand) * 100) / 100,
    bearishReversal: {
      riskLevel,
      scorePct: clampedBearScore,
      triggers: bearTriggers,
    },
    topDrivers,
    skillValidated,
    validationTier,
    effectiveVoteWeightPct,
    guardrailReason,
    deepLearning,
    predictions,
    reinforcementLearning,
    experience,
    multiYearActive: Boolean(multiYearModel),
    multiYearSamples: multiYearModel?.sampleCount ?? 0,
    multiYearOosSamples: multiYearModel?.oosSamples ?? 0,
    multiYearOosAccuracyPct: multiYearModel?.oosAccuracyPct,
    multiYearOosBrierScore: multiYearModel?.oosBrierScore,
    multiYearBullishProbPct:
      multiYearProb !== null ? Math.round(multiYearProb * 100) : undefined,
    multiYearWeightPct: multiYearModel ? Math.round(myWeight * 100) : 0,
    regimeConditioned: regimePrior.matchedCount >= 12,
    regimePriorShiftPct,
    htfContextApplied: htfMacro.htfApplied,
    htfContextShiftPct,
    macroContextApplied: htfMacro.macroApplied,
  };
}
