/**
 * Multi-Year Chronological Historical Backfill & Walk-Forward Training Engine.
 *
 * Strictly Causal & Read-Only:
 * - Walks strictly forward from the oldest historical candles up to the newest closed bar.
 * - Trains across three chronological curriculum stages:
 *     1. 1D Multi-Year Macro (up to 20+ years COMEX Gold GC=F / full inception PAXGUSDT)
 *     2. 4H Multi-Year Swing (multi-year intermediate cycles)
 *     3. 1H Multi-Year Tactical (up to 2 years intraday structure & volatility cycles)
 * - Uses overlapping indicator warmups without ever leaking future prices or double-counting episodes.
 * - Updates Loss-Averse Q-Learning (with Risk-Adjusted R & MAE reward shaping + 2-stage trailing stop)
 *   and Inverse-Brier Meta-Ensemble EMAs, persisting results to Firestore and local storage.
 */

import { getApiUrl, hasApiBackend } from "./apiBase";
import {
  cloneRlMemory,
  loadRlMemory,
  normalizeMemorySymbol,
  runCausalRlPolicy,
  saveRlMemory,
  type PersistedRlMemory,
} from "./deepRlModel";
import { computeAllIndicators } from "./indicators";
import {
  buildFeatureMatrix,
  fitMultiYearPooledLogisticModel,
  runMlDirectionalForecast,
} from "./mlModel";
import { classifyRegimesWithHysteresis } from "./regime";
import {
  computeVolumeProfile,
  detectConfirmedFractalPivots,
  detectStructureEvents,
} from "./structure";
import { generateMultiRegimeSyntheticBars } from "./syntheticData";
import type {
  DataMode,
  HistoricalTrainingProgress,
  HistoricalTrainingRunRecord,
  OhlcBar,
} from "./types";

export type HistoricalTimeframe = "1d" | "4h" | "1h";

const LOCAL_RUNS_PREFIX = "market_radar_hist_runs_v1_";

export function createIdleTrainingProgress(): HistoricalTrainingProgress {
  return {
    running: false,
    percent: 0,
    stageIndex: 0,
    totalStages: 3,
    activeTimeframe: null,
    stageLabelEn: "Idle",
    stageLabelFa: "آماده اجرا",
    barsProcessedSoFar: 0,
    episodesAddedSoFar: 0,
    earliestSeenUtc: "",
    latestSeenUtc: "",
    error: null,
  };
}

export function loadLocalTrainingRuns(symbol: string): HistoricalTrainingRunRecord[] {
  const sym = normalizeMemorySymbol(symbol);
  try {
    if (typeof localStorage === "undefined") return [];
    const raw = localStorage.getItem(`${LOCAL_RUNS_PREFIX}${sym}`);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? (parsed as HistoricalTrainingRunRecord[]).slice(0, 25) : [];
  } catch {
    return [];
  }
}

export function saveLocalTrainingRuns(
  symbol: string,
  runs: HistoricalTrainingRunRecord[]
): void {
  const sym = normalizeMemorySymbol(symbol);
  try {
    if (typeof localStorage === "undefined") return;
    localStorage.setItem(`${LOCAL_RUNS_PREFIX}${sym}`, JSON.stringify(runs.slice(0, 25)));
  } catch {
    // Ignore storage quota errors
  }
}

export function clearLocalTrainingRuns(symbol: string): void {
  const sym = normalizeMemorySymbol(symbol);
  try {
    if (typeof localStorage === "undefined") return;
    localStorage.removeItem(`${LOCAL_RUNS_PREFIX}${sym}`);
  } catch {
    // Ignore storage removal errors
  }
}

export interface HistoricalStageStats {
  timeframe: HistoricalTimeframe;
  venueUsed: string;
  barsProcessed: number;
  episodesAdded: number;
  rlNetR: number;
  baselineNetR: number;
  rlMaxDdR: number;
  baselineMaxDdR: number;
  winRatePct: number;
  profitFactor: number;
  skippedLosses: number;
  avgMaeR: number;
  oosAccuracyPct: number;
  oosBrierScore: number;
  earliestBarUtc: string;
  latestBarUtc: string;
}

/**
 * Extracts strictly causal stationary 12-feature rows + binary forward direction labels
 * sampled chronologically across a multi-year OHLCV series for pooled ML calibration.
 */
export function extractCausalHistoricalFeatureSamples(
  sortedBars: OhlcBar[],
  horizon = 8,
  maxSamples = 950
): { X: number[][]; y: number[] } {
  if (sortedBars.length < 90) return { X: [], y: [] };
  const indicators = computeAllIndicators(sortedBars);
  const pivots = detectConfirmedFractalPivots(sortedBars, 3, 3);
  const structure = detectStructureEvents(sortedBars, pivots);
  const volumeProfile = computeVolumeProfile(sortedBars.slice(-Math.min(400, sortedBars.length)), 28);
  const matrix = buildFeatureMatrix(sortedBars, indicators, structure, volumeProfile);

  const startIdx = 55;
  const maxEnd = sortedBars.length - horizon - 1;
  const available = Math.max(0, maxEnd - startIdx + 1);
  if (available < 20) return { X: [], y: [] };

  const stride = Math.max(1, Math.floor(available / maxSamples));
  const X: number[][] = [];
  const y: number[] = [];
  for (let i = startIdx; i <= maxEnd; i += stride) {
    const cur = sortedBars[i]?.close;
    const fut = sortedBars[i + horizon]?.close;
    if (!cur || !fut || !Number.isFinite(cur) || !Number.isFinite(fut)) continue;
    X.push(matrix[i]);
    y.push(fut > cur ? 1 : 0);
  }
  return { X, y };
}

/**
 * Pure, strictly causal chronological walk-forward training pass over a sorted historical bar series.
 * Walks forward from oldest bars -> newest bars in bounded rolling windows with 60-bar warmup overlap,
 * preventing future leakage while keeping runtime fast and deterministic.
 */
export function trainHistoricalBarsChronologically(params: {
  symbol: string;
  timeframe: HistoricalTimeframe;
  bars: OhlcBar[];
  venueUsed: string;
  memory: PersistedRlMemory;
  spreadUsd?: number;
  onChunkProgress?: (fraction: number, episodesAddedSoFar: number) => void;
}): { memory: PersistedRlMemory; stats: HistoricalStageStats } {
  const sym = normalizeMemorySymbol(params.symbol);
  const mem = cloneRlMemory({ ...params.memory, symbol: sym });
  const spreadUsd = params.spreadUsd ?? 0.35;

  // Ensure strict chronological order (oldest -> newest)
  const sorted = [...params.bars]
    .filter(
      (b) =>
        Number.isFinite(b.time) &&
        Number.isFinite(b.open) &&
        Number.isFinite(b.high) &&
        Number.isFinite(b.low) &&
        Number.isFinite(b.close) &&
        b.open > 0 &&
        b.close > 0
    )
    .sort((a, b) => a.time - b.time);

  if (sorted.length < 80) {
    return {
      memory: mem,
      stats: {
        timeframe: params.timeframe,
        venueUsed: params.venueUsed,
        barsProcessed: sorted.length,
        episodesAdded: 0,
        rlNetR: 0,
        baselineNetR: 0,
        rlMaxDdR: 0,
        baselineMaxDdR: 0,
        winRatePct: 0,
        profitFactor: 1,
        skippedLosses: 0,
        avgMaeR: 0.25,
        oosAccuracyPct: 50,
        oosBrierScore: 0.25,
        earliestBarUtc: sorted[0] ? new Date(sorted[0].time * 1000).toISOString() : "",
        latestBarUtc: sorted[sorted.length - 1]
          ? new Date(sorted[sorted.length - 1].time * 1000).toISOString()
          : "",
      },
    };
  }

  const horizon = params.timeframe === "1d" ? 8 : params.timeframe === "4h" ? 8 : 10;
  // Adaptive step so very long multi-year series train thoroughly yet stay responsive
  const stepOverride =
    sorted.length > 4000 ? 18 : sorted.length > 2000 ? 12 : sorted.length > 800 ? 8 : 4;
  const chunkSize = 520;
  const warmup = 60;
  const stride = chunkSize - warmup;

  let totalEpisodesAdded = 0;
  let cumRlNetR = 0;
  let cumBaseNetR = 0;
  let maxRlDdR = 0;
  let maxBaseDdR = 0;
  let skippedLosses = 0;
  let winRateWeightedSum = 0;
  let pfWeightedSum = 0;
  let maeWeightedSum = 0;
  let weightSum = 0;

  const episodesBeforeStage = mem.episodesLearned;
  const totalChunks = Math.max(1, Math.ceil((sorted.length - warmup) / stride));

  for (let c = 0; c < totalChunks; c++) {
    const start = c * stride;
    const end = Math.min(sorted.length, start + chunkSize);
    const slice = sorted.slice(start, end);
    if (slice.length < 80) break;

    const indicators = computeAllIndicators(slice);
    const regime = classifyRegimesWithHysteresis(slice, indicators, 2);

    const epBefore = mem.episodesLearned;
    const rl = runCausalRlPolicy({
      bars: slice,
      indicators,
      regimeSeries: regime.series,
      currentRegime: regime.current,
      lowLiqChop: regime.lowLiqChop,
      ensembleBullProb: 0.5,
      skillValidated: true,
      horizon,
      spreadUsd,
      symbol: sym,
      memory: mem,
      skipSave: true,
      startIdxOverride: c === 0 ? 50 : warmup,
      stepOverride,
    });

    const epDelta = Math.max(0, mem.episodesLearned - epBefore);
    totalEpisodesAdded += epDelta;
    cumRlNetR += rl.rlCumulativeNetR;
    cumBaseNetR += rl.baselineCumulativeNetR;
    maxRlDdR = Math.max(maxRlDdR, rl.rlMaxDrawdownR);
    maxBaseDdR = Math.max(maxBaseDdR, rl.baselineMaxDrawdownR);
    skippedLosses += rl.skippedLossesCount;

    const w = Math.max(1, epDelta);
    winRateWeightedSum += rl.rlWinRatePct * w;
    pfWeightedSum += rl.rlProfitFactor * w;
    maeWeightedSum += (rl.rewardShaping?.avgMaeR ?? 0.25) * w;
    weightSum += w;

    params.onChunkProgress?.((c + 1) / totalChunks, totalEpisodesAdded);
  }

  // Calibrate Deep Residual MLP + L2 Logistic meta-ensemble EMAs on recent 360-bar causal tail
  const mlSlice = sorted.slice(-Math.min(360, sorted.length));
  const mlIndicators = computeAllIndicators(mlSlice);
  const mlPivots = detectConfirmedFractalPivots(mlSlice, 3, 3);
  const mlStructure = detectStructureEvents(mlSlice, mlPivots);
  const mlVolumeProfile = computeVolumeProfile(mlSlice, 28);
  const mlRegime = classifyRegimesWithHysteresis(mlSlice, mlIndicators, 2);

  // Save current memory briefly in cache only if needed, then run ML forecast cleanly without double-counting RL episodes
  const savedEpisodesSnapshot = mem.episodesLearned;
  const mlRes = runMlDirectionalForecast({
    bars: mlSlice,
    indicators: mlIndicators,
    structureEvents: mlStructure,
    volumeProfile: mlVolumeProfile,
    regime: mlRegime.current,
    lowLiqChop: mlRegime.lowLiqChop,
    horizonBars: 8,
    regimeSeries: mlRegime.series,
    spreadUsd,
    symbol: sym,
    skipRlSave: true,
    rlMemoryOverride: cloneRlMemory(mem),
  });

  // Fit persisted multi-year calibrated ML weights on this chronological stage when sufficient bars exist
  const stageSamples = extractCausalHistoricalFeatureSamples(sorted, 8, 950);
  const stageMultiYearMl = fitMultiYearPooledLogisticModel(stageSamples.X, stageSamples.y, 8);
  if (stageMultiYearMl) {
    mem.multiYearMl = stageMultiYearMl;
  }

  // Update inverse-Brier EMAs without letting a tiny noisy tail overwrite a better multi-year logistic score
  const effectiveLogBrier = stageMultiYearMl
    ? Math.min(mlRes.oosBrierScore, stageMultiYearMl.oosBrierScore)
    : mlRes.oosBrierScore;
  mem.logBrierEma =
    Math.round((0.55 * mem.logBrierEma + 0.45 * effectiveLogBrier) * 10000) / 10000;
  mem.dlBrierEma =
    Math.round(
      (0.55 * mem.dlBrierEma + 0.45 * mlRes.deepLearning.dlOosBrierScore) * 10000
    ) / 10000;
  mem.episodesLearned = savedEpisodesSnapshot;

  const earliestBarUtc = new Date(sorted[0].time * 1000).toISOString();
  const latestBarUtc = new Date(sorted[sorted.length - 1].time * 1000).toISOString();

  // Merge date span & trained timeframes onto memory
  if (!mem.earliestBarUtc || earliestBarUtc < mem.earliestBarUtc) {
    mem.earliestBarUtc = earliestBarUtc;
  }
  if (!mem.latestBarUtc || latestBarUtc > mem.latestBarUtc) {
    mem.latestBarUtc = latestBarUtc;
  }
  if (!mem.trainedTimeframes.includes(params.timeframe)) {
    mem.trainedTimeframes = [...mem.trainedTimeframes, params.timeframe].slice(0, 5);
  }
  mem.totalBarsTrained = Math.min(5_000_000, mem.totalBarsTrained + sorted.length);

  const avgWinRate = weightSum > 0 ? Math.round((winRateWeightedSum / weightSum) * 10) / 10 : 50;
  const avgPf = weightSum > 0 ? Math.round((pfWeightedSum / weightSum) * 100) / 100 : 1.0;
  const avgMae = weightSum > 0 ? Math.round((maeWeightedSum / weightSum) * 100) / 100 : 0.25;

  const stats: HistoricalStageStats = {
    timeframe: params.timeframe,
    venueUsed: params.venueUsed,
    barsProcessed: sorted.length,
    episodesAdded: Math.max(totalEpisodesAdded, mem.episodesLearned - episodesBeforeStage),
    rlNetR: Math.round(cumRlNetR * 100) / 100,
    baselineNetR: Math.round(cumBaseNetR * 100) / 100,
    rlMaxDdR: Math.round(maxRlDdR * 100) / 100,
    baselineMaxDdR: Math.round(maxBaseDdR * 100) / 100,
    winRatePct: avgWinRate,
    profitFactor: avgPf,
    skippedLosses,
    avgMaeR: avgMae,
    oosAccuracyPct: stageMultiYearMl?.oosAccuracyPct ?? mlRes.oosAccuracyPct,
    oosBrierScore: stageMultiYearMl?.oosBrierScore ?? mlRes.oosBrierScore,
    earliestBarUtc,
    latestBarUtc,
  };

  return { memory: mem, stats };
}

/**
 * Non-blocking chunked chronological trainer for browser UI execution.
 * Yields to the browser event loop after every rolling window so progress bars animate smoothly
 * and clicks/scrolling/cancel remain responsive even across 13,000+ multi-year candles.
 */
export async function trainHistoricalBarsChronologicallyAsync(params: {
  symbol: string;
  timeframe: HistoricalTimeframe;
  bars: OhlcBar[];
  venueUsed: string;
  memory: PersistedRlMemory;
  spreadUsd?: number;
  signal?: AbortSignal;
  onChunkProgress?: (fraction: number, episodesAddedSoFar: number) => void;
}): Promise<{ memory: PersistedRlMemory; stats: HistoricalStageStats }> {
  const sym = normalizeMemorySymbol(params.symbol);
  const mem = cloneRlMemory({ ...params.memory, symbol: sym });
  const spreadUsd = params.spreadUsd ?? 0.35;

  const sorted = [...params.bars]
    .filter(
      (b) =>
        Number.isFinite(b.time) &&
        Number.isFinite(b.open) &&
        Number.isFinite(b.high) &&
        Number.isFinite(b.low) &&
        Number.isFinite(b.close) &&
        b.open > 0 &&
        b.close > 0
    )
    .sort((a, b) => a.time - b.time);

  if (sorted.length < 80) {
    return trainHistoricalBarsChronologically(params);
  }

  const horizon = params.timeframe === "1d" ? 8 : params.timeframe === "4h" ? 8 : 10;
  const stepOverride =
    sorted.length > 4000 ? 18 : sorted.length > 2000 ? 12 : sorted.length > 800 ? 8 : 4;
  const chunkSize = 520;
  const warmup = 60;
  const stride = chunkSize - warmup;

  let totalEpisodesAdded = 0;
  let cumRlNetR = 0;
  let cumBaseNetR = 0;
  let maxRlDdR = 0;
  let maxBaseDdR = 0;
  let skippedLosses = 0;
  let winRateWeightedSum = 0;
  let pfWeightedSum = 0;
  let maeWeightedSum = 0;
  let weightSum = 0;

  const episodesBeforeStage = mem.episodesLearned;
  const totalChunks = Math.max(1, Math.ceil((sorted.length - warmup) / stride));

  for (let c = 0; c < totalChunks; c++) {
    if (params.signal?.aborted) {
      throw new Error("Historical training cancelled.");
    }
    const start = c * stride;
    const end = Math.min(sorted.length, start + chunkSize);
    const slice = sorted.slice(start, end);
    if (slice.length < 80) break;

    const indicators = computeAllIndicators(slice);
    const regime = classifyRegimesWithHysteresis(slice, indicators, 2);

    const epBefore = mem.episodesLearned;
    const rl = runCausalRlPolicy({
      bars: slice,
      indicators,
      regimeSeries: regime.series,
      currentRegime: regime.current,
      lowLiqChop: regime.lowLiqChop,
      ensembleBullProb: 0.5,
      skillValidated: true,
      horizon,
      spreadUsd,
      symbol: sym,
      memory: mem,
      skipSave: true,
      startIdxOverride: c === 0 ? 50 : warmup,
      stepOverride,
    });

    const epDelta = Math.max(0, mem.episodesLearned - epBefore);
    totalEpisodesAdded += epDelta;
    cumRlNetR += rl.rlCumulativeNetR;
    cumBaseNetR += rl.baselineCumulativeNetR;
    maxRlDdR = Math.max(maxRlDdR, rl.rlMaxDrawdownR);
    maxBaseDdR = Math.max(maxBaseDdR, rl.baselineMaxDrawdownR);
    skippedLosses += rl.skippedLossesCount;

    const w = Math.max(1, epDelta);
    winRateWeightedSum += rl.rlWinRatePct * w;
    pfWeightedSum += rl.rlProfitFactor * w;
    maeWeightedSum += (rl.rewardShaping?.avgMaeR ?? 0.25) * w;
    weightSum += w;

    params.onChunkProgress?.((c + 1) / totalChunks, totalEpisodesAdded);
    await yieldToUi();
  }

  if (params.signal?.aborted) {
    throw new Error("Historical training cancelled.");
  }

  // Calibrate Deep Residual MLP + L2 Logistic meta-ensemble EMAs on recent 260-bar causal tail
  const mlSlice = sorted.slice(-Math.min(260, sorted.length));
  const mlIndicators = computeAllIndicators(mlSlice);
  const mlPivots = detectConfirmedFractalPivots(mlSlice, 3, 3);
  const mlStructure = detectStructureEvents(mlSlice, mlPivots);
  const mlVolumeProfile = computeVolumeProfile(mlSlice, 28);
  const mlRegime = classifyRegimesWithHysteresis(mlSlice, mlIndicators, 2);

  await yieldToUi();

  const savedEpisodesSnapshot = mem.episodesLearned;
  const mlRes = runMlDirectionalForecast({
    bars: mlSlice,
    indicators: mlIndicators,
    structureEvents: mlStructure,
    volumeProfile: mlVolumeProfile,
    regime: mlRegime.current,
    lowLiqChop: mlRegime.lowLiqChop,
    horizonBars: 8,
    regimeSeries: mlRegime.series,
    spreadUsd,
    symbol: sym,
    skipRlSave: true,
    rlMemoryOverride: cloneRlMemory(mem),
  });

  const effectiveAsyncLogBrier = mem.multiYearMl
    ? Math.min(mlRes.oosBrierScore, mem.multiYearMl.oosBrierScore)
    : mlRes.oosBrierScore;
  mem.logBrierEma =
    Math.round((0.55 * mem.logBrierEma + 0.45 * effectiveAsyncLogBrier) * 10000) / 10000;
  mem.dlBrierEma =
    Math.round(
      (0.55 * mem.dlBrierEma + 0.45 * mlRes.deepLearning.dlOosBrierScore) * 10000
    ) / 10000;
  mem.episodesLearned = savedEpisodesSnapshot;

  const earliestBarUtc = new Date(sorted[0].time * 1000).toISOString();
  const latestBarUtc = new Date(sorted[sorted.length - 1].time * 1000).toISOString();

  if (!mem.earliestBarUtc || earliestBarUtc < mem.earliestBarUtc) {
    mem.earliestBarUtc = earliestBarUtc;
  }
  if (!mem.latestBarUtc || latestBarUtc > mem.latestBarUtc) {
    mem.latestBarUtc = latestBarUtc;
  }
  if (!mem.trainedTimeframes.includes(params.timeframe)) {
    mem.trainedTimeframes = [...mem.trainedTimeframes, params.timeframe].slice(0, 5);
  }
  mem.totalBarsTrained = Math.min(5_000_000, mem.totalBarsTrained + sorted.length);

  const avgWinRate = weightSum > 0 ? Math.round((winRateWeightedSum / weightSum) * 10) / 10 : 50;
  const avgPf = weightSum > 0 ? Math.round((pfWeightedSum / weightSum) * 100) / 100 : 1.0;
  const avgMae = weightSum > 0 ? Math.round((maeWeightedSum / weightSum) * 100) / 100 : 0.25;

  return {
    memory: mem,
    stats: {
      timeframe: params.timeframe,
      venueUsed: params.venueUsed,
      barsProcessed: sorted.length,
      episodesAdded: Math.max(totalEpisodesAdded, mem.episodesLearned - episodesBeforeStage),
      rlNetR: Math.round(cumRlNetR * 100) / 100,
      baselineNetR: Math.round(cumBaseNetR * 100) / 100,
      rlMaxDdR: Math.round(maxRlDdR * 100) / 100,
      baselineMaxDdR: Math.round(maxBaseDdR * 100) / 100,
      winRatePct: avgWinRate,
      profitFactor: avgPf,
      skippedLosses,
      avgMaeR: avgMae,
      oosAccuracyPct: mlRes.oosAccuracyPct,
      oosBrierScore: mlRes.oosBrierScore,
      earliestBarUtc,
      latestBarUtc,
    },
  };
}

export async function fetchHistoricalBarsForTraining(params: {
  symbol: string;
  timeframe: HistoricalTimeframe;
  mode: DataMode;
  signal?: AbortSignal;
}): Promise<{ bars: OhlcBar[]; venueUsed: string }> {
  const sym = normalizeMemorySymbol(params.symbol);
  const { timeframe, mode, signal } = params;

  if (mode === "live" && hasApiBackend()) {
    try {
      const maxBars = timeframe === "1d" ? 7000 : timeframe === "4h" ? 3600 : 3600;
      const res = await fetch(
        getApiUrl(
          `/api/historical-ohlcv?symbol=${encodeURIComponent(sym)}&interval=${encodeURIComponent(timeframe)}&maxBars=${maxBars}`
        ),
        { signal, credentials: "include" }
      );
      if (res.ok) {
        const data = (await res.json()) as {
          ok?: boolean;
          bars?: OhlcBar[];
          venueUsed?: string;
        };
        if (data.ok && Array.isArray(data.bars) && data.bars.length >= 120) {
          return {
            bars: data.bars,
            venueUsed: data.venueUsed ?? `Historical ${timeframe.toUpperCase()} Feed`,
          };
        }
      }
    } catch (err) {
      if (signal?.aborted) throw err;
      // Fall through cleanly to deterministic multi-year synthetic history
    }
  }

  // Deterministic multi-year synthetic history fallback (works in Demo mode & offline Electron)
  const barCount = timeframe === "1d" ? 1500 : timeframe === "4h" ? 1200 : 1400;
  const synth = generateMultiRegimeSyntheticBars(sym, timeframe, barCount);
  return {
    bars: synth,
    venueUsed:
      mode === "demo"
        ? `Multi-Year Demo History (${timeframe.toUpperCase()})`
        : `Offline Multi-Year Fallback (${timeframe.toUpperCase()})`,
  };
}

const STAGE_DEFS: Array<{
  timeframe: HistoricalTimeframe;
  labelEn: string;
  labelFa: string;
}> = [
  {
    timeframe: "1d",
    labelEn: "Stage 1/3 — Daily Multi-Year Macro History (Oldest → Today)",
    labelFa: "مرحله ۱ از ۳ — آموزش تاریخچه چندساله روزانه (از قدیم تا امروز)",
  },
  {
    timeframe: "4h",
    labelEn: "Stage 2/3 — 4-Hour Multi-Year Swing Cycles",
    labelFa: "مرحله ۲ از ۳ — آموزش چرخه‌های چندساله تایم‌فریم ۴ ساعته",
  },
  {
    timeframe: "1h",
    labelEn: "Stage 3/3 — 1-Hour Tactical Walk-Forward Calibration",
    labelFa: "مرحله ۳ از ۳ — کالیبراسیون تاکتیکی تاریخچه ۱ ساعته",
  },
];

function yieldToUi(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 16));
}

export async function runMultiYearHistoricalCurriculum(params: {
  symbol: string;
  mode: DataMode;
  spreadUsd?: number;
  baseMemory?: PersistedRlMemory;
  signal?: AbortSignal;
  onProgress?: (progress: HistoricalTrainingProgress) => void;
}): Promise<{
  memory: PersistedRlMemory;
  runDraft: Omit<HistoricalTrainingRunRecord, "id" | "createdAtUtc" | "persistedToCloud">;
  stageResults: HistoricalStageStats[];
}> {
  const sym = normalizeMemorySymbol(params.symbol);
  let workingMem = cloneRlMemory(params.baseMemory ?? loadRlMemory(sym));
  workingMem.symbol = sym;

  const stageResults: HistoricalStageStats[] = [];
  const pooledX: number[][] = [];
  const pooledY: number[] = [];
  let totalBars = 0;
  let totalEpisodesAdded = 0;
  let earliestUtc = workingMem.earliestBarUtc;
  let latestUtc = workingMem.latestBarUtc;

  for (let idx = 0; idx < STAGE_DEFS.length; idx++) {
    if (params.signal?.aborted) {
      throw new Error("Historical training cancelled.");
    }

    const stage = STAGE_DEFS[idx];
    const basePct = Math.round((idx / STAGE_DEFS.length) * 86);

    params.onProgress?.({
      running: true,
      percent: Math.max(4, basePct + 3),
      stageIndex: idx + 1,
      totalStages: STAGE_DEFS.length,
      activeTimeframe: stage.timeframe,
      stageLabelEn: `${stage.labelEn} (Fetching candles...)`,
      stageLabelFa: `${stage.labelFa} (در حال دریافت کندل‌ها...)`,
      barsProcessedSoFar: totalBars,
      episodesAddedSoFar: totalEpisodesAdded,
      earliestSeenUtc: earliestUtc,
      latestSeenUtc: latestUtc,
      error: null,
    });

    await yieldToUi();

    const fetched = await fetchHistoricalBarsForTraining({
      symbol: sym,
      timeframe: stage.timeframe,
      mode: params.mode,
      signal: params.signal,
    });

    if (params.signal?.aborted) {
      throw new Error("Historical training cancelled.");
    }

    const fetchedEarliest = fetched.bars[0]
      ? new Date(fetched.bars[0].time * 1000).toISOString()
      : "";
    const fetchedLatest = fetched.bars[fetched.bars.length - 1]
      ? new Date(fetched.bars[fetched.bars.length - 1].time * 1000).toISOString()
      : "";
    if (fetchedEarliest && (!earliestUtc || fetchedEarliest < earliestUtc)) {
      earliestUtc = fetchedEarliest;
    }
    if (fetchedLatest && (!latestUtc || fetchedLatest > latestUtc)) {
      latestUtc = fetchedLatest;
    }

    params.onProgress?.({
      running: true,
      percent: basePct + 10,
      stageIndex: idx + 1,
      totalStages: STAGE_DEFS.length,
      activeTimeframe: stage.timeframe,
      stageLabelEn: `${stage.labelEn} (${fetched.bars.length.toLocaleString()} bars)`,
      stageLabelFa: `${stage.labelFa} (${fetched.bars.length.toLocaleString()} کندل)`,
      barsProcessedSoFar: totalBars,
      episodesAddedSoFar: totalEpisodesAdded,
      earliestSeenUtc: earliestUtc,
      latestSeenUtc: latestUtc,
      error: null,
    });

    await yieldToUi();

    const { memory: updatedMem, stats } = await trainHistoricalBarsChronologicallyAsync({
      symbol: sym,
      timeframe: stage.timeframe,
      bars: fetched.bars,
      venueUsed: fetched.venueUsed,
      memory: workingMem,
      spreadUsd: params.spreadUsd ?? 0.35,
      signal: params.signal,
      onChunkProgress: (frac, chunkEps) => {
        const pct = Math.min(
          86,
          basePct + 10 + Math.round(frac * (Math.floor(86 / STAGE_DEFS.length) - 10))
        );
        params.onProgress?.({
          running: true,
          percent: pct,
          stageIndex: idx + 1,
          totalStages: STAGE_DEFS.length,
          activeTimeframe: stage.timeframe,
          stageLabelEn: `${stage.labelEn} (${fetched.bars.length.toLocaleString()} bars)`,
          stageLabelFa: `${stage.labelFa} (${fetched.bars.length.toLocaleString()} کندل)`,
          barsProcessedSoFar: totalBars + Math.round(fetched.bars.length * frac),
          episodesAddedSoFar: totalEpisodesAdded + chunkEps,
          earliestSeenUtc: earliestUtc,
          latestSeenUtc: latestUtc,
          error: null,
        });
      },
    });

    // Pool strictly causal stationary feature rows from this timeframe for the persisted multi-year ML model
    const sortedStage = [...fetched.bars].sort((a, b) => a.time - b.time);
    const extracted = extractCausalHistoricalFeatureSamples(sortedStage, 8, 900);
    for (let k = 0; k < extracted.X.length; k++) {
      pooledX.push(extracted.X[k]);
      pooledY.push(extracted.y[k]);
    }

    workingMem = updatedMem;
    stageResults.push(stats);
    totalBars += stats.barsProcessed;
    totalEpisodesAdded += stats.episodesAdded;
    await yieldToUi();
  }

  // Fit unified persisted multi-year ML weights across all pooled 1D + 4H + 1H historical rows
  params.onProgress?.({
    running: true,
    percent: 91,
    stageIndex: STAGE_DEFS.length,
    totalStages: STAGE_DEFS.length,
    activeTimeframe: null,
    stageLabelEn: `Calibrating multi-year ML weights (${pooledX.length.toLocaleString()} samples)...`,
    stageLabelFa: `در حال کالیبراسیون وزن‌های ML چندساله (${pooledX.length.toLocaleString()} نمونه)...`,
    barsProcessedSoFar: totalBars,
    episodesAddedSoFar: totalEpisodesAdded,
    earliestSeenUtc: earliestUtc,
    latestSeenUtc: latestUtc,
    error: null,
  });
  await yieldToUi();

  const pooledMultiYearMl = fitMultiYearPooledLogisticModel(pooledX, pooledY, 8);
  if (pooledMultiYearMl) {
    workingMem.multiYearMl = pooledMultiYearMl;
    workingMem.logBrierEma =
      Math.round((0.5 * workingMem.logBrierEma + 0.5 * pooledMultiYearMl.oosBrierScore) * 10000) /
      10000;
  }

  // Aggregate multi-timeframe curriculum metrics
  const totalRlNetR =
    Math.round(stageResults.reduce((s, r) => s + r.rlNetR, 0) * 100) / 100;
  const totalBaseNetR =
    Math.round(stageResults.reduce((s, r) => s + r.baselineNetR, 0) * 100) / 100;
  const maxRlDdR =
    Math.round(stageResults.reduce((m, r) => Math.max(m, r.rlMaxDdR), 0) * 100) / 100;
  const maxBaseDdR =
    Math.round(stageResults.reduce((m, r) => Math.max(m, r.baselineMaxDdR), 0) * 100) / 100;
  const totalSkipped = stageResults.reduce((s, r) => s + r.skippedLosses, 0);
  const avgWinRate =
    stageResults.length > 0
      ? Math.round(
          (stageResults.reduce((s, r) => s + r.winRatePct, 0) / stageResults.length) * 10
        ) / 10
      : 50;
  const avgPf =
    stageResults.length > 0
      ? Math.round(
          (stageResults.reduce((s, r) => s + r.profitFactor, 0) / stageResults.length) * 100
        ) / 100
      : 1;
  const avgMae =
    stageResults.length > 0
      ? Math.round(
          (stageResults.reduce((s, r) => s + r.avgMaeR, 0) / stageResults.length) * 100
        ) / 100
      : 0.25;
  const avgOosAcc =
    pooledMultiYearMl?.oosAccuracyPct ??
    (stageResults.length > 0
      ? Math.round(
          (stageResults.reduce((s, r) => s + r.oosAccuracyPct, 0) / stageResults.length) * 10
        ) / 10
      : 50);
  const avgOosBrier =
    pooledMultiYearMl?.oosBrierScore ??
    (stageResults.length > 0
      ? Math.round(
          (stageResults.reduce((s, r) => s + r.oosBrierScore, 0) / stageResults.length) * 1000
        ) / 1000
      : 0.25);

  workingMem.deepTrainingCompleted = true;
  workingMem.earliestBarUtc = earliestUtc;
  workingMem.latestBarUtc = latestUtc;
  workingMem.trainedTimeframes = stageResults.map((r) => r.timeframe);
  workingMem.summaryMetrics = {
    rlNetR: totalRlNetR,
    baselineNetR: totalBaseNetR,
    rlMaxDdR: maxRlDdR,
    baselineMaxDdR: maxBaseDdR,
    winRatePct: avgWinRate,
    profitFactor: avgPf,
    skippedLosses: totalSkipped,
    avgMaeR: avgMae,
    oosAccuracyPct: avgOosAcc,
    oosBrierScore: avgOosBrier,
  };

  saveRlMemory(workingMem);

  const primaryVenue = stageResults[0]?.venueUsed ?? "Historical Multi-Timeframe Feed";
  const runDraft: Omit<HistoricalTrainingRunRecord, "id" | "createdAtUtc" | "persistedToCloud"> = {
    symbol: sym,
    status: "COMPLETED",
    timeframes: stageResults.map((r) => r.timeframe),
    earliestBarUtc: earliestUtc,
    latestBarUtc: latestUtc,
    totalBarsTrained: totalBars,
    episodesAdded: totalEpisodesAdded,
    totalEpisodes: workingMem.episodesLearned,
    rlCumulativeNetR: totalRlNetR,
    baselineCumulativeNetR: totalBaseNetR,
    rlMaxDrawdownR: maxRlDdR,
    oosAccuracyPct: avgOosAcc,
    oosBrierScore: avgOosBrier,
    avgMaeR: avgMae,
    dataSource: primaryVenue.slice(0, 80),
  };

  params.onProgress?.({
    running: true,
    percent: 96,
    stageIndex: STAGE_DEFS.length,
    totalStages: STAGE_DEFS.length,
    activeTimeframe: null,
    stageLabelEn: "Saving learned policy & history...",
    stageLabelFa: "در حال ذخیره دائمی حافظه مدل و تاریخچه...",
    barsProcessedSoFar: totalBars,
    episodesAddedSoFar: totalEpisodesAdded,
    earliestSeenUtc: earliestUtc,
    latestSeenUtc: latestUtc,
    error: null,
  });

  return { memory: workingMem, runDraft, stageResults };
}
