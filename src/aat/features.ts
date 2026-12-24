/**
 * Causal Feature Engineering Service for AAT v1.0.0.
 *
 * Strictly zero look-ahead leakage:
 * - Features at bar index `idx` depend ONLY on bars `0..idx`.
 * - Normalization uses persisted Welford running mean/variance updated ONLY on training observations.
 */

import type { OhlcBar } from "../quant/types";
import {
  AAT_FEATURE_DIM,
  AAT_FEATURE_SCHEMA_VERSION,
  AAT_SEQUENCE_LOOKBACK,
  type AatFeatureVector,
  type AatMarketRegime,
  type AatRunningScaler,
} from "./types";

function clamp(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return 0;
  return Math.max(lo, Math.min(hi, v));
}

function regimeToNumeric(regime: AatMarketRegime): number {
  switch (regime) {
    case "TRENDING_BULL":
      return 1.0;
    case "TRENDING_BEAR":
      return -1.0;
    case "HIGH_VOLATILITY":
      return 0.5;
    case "LOW_VOLATILITY_SQUEEZE":
      return -0.5;
    case "SIDEWAYS_RANGE":
    default:
      return 0.0;
  }
}

export function createInitialScaler(): AatRunningScaler {
  return {
    schemaVersion: AAT_FEATURE_SCHEMA_VERSION,
    count: 0,
    mean: new Array(AAT_FEATURE_DIM).fill(0),
    m2: new Array(AAT_FEATURE_DIM).fill(0),
  };
}

/** Updates Welford running stats using ONLY confirmed training vectors (never test/future). */
export function updateScaler(scaler: AatRunningScaler, rawVec: number[]): AatRunningScaler {
  if (rawVec.length !== AAT_FEATURE_DIM) return scaler;
  const nextCount = scaler.count + 1;
  const mean = scaler.mean.slice();
  const m2 = scaler.m2.slice();
  for (let i = 0; i < AAT_FEATURE_DIM; i++) {
    const x = Number.isFinite(rawVec[i]) ? rawVec[i] : 0;
    const delta = x - mean[i];
    mean[i] += delta / nextCount;
    const delta2 = x - mean[i];
    m2[i] += delta * delta2;
  }
  return { schemaVersion: AAT_FEATURE_SCHEMA_VERSION, count: nextCount, mean, m2 };
}

export function normalizeWithScaler(rawVec: number[], scaler: AatRunningScaler): number[] {
  const out = new Array<number>(AAT_FEATURE_DIM);
  for (let i = 0; i < AAT_FEATURE_DIM; i++) {
    const x = Number.isFinite(rawVec[i]) ? rawVec[i] : 0;
    if (scaler.count < 10) {
      out[i] = clamp(x, -5, 5);
    } else {
      const variance = Math.max(1e-8, scaler.m2[i] / Math.max(1, scaler.count - 1));
      const std = Math.sqrt(variance);
      out[i] = clamp((x - scaler.mean[i]) / std, -5, 5);
    }
  }
  return out;
}

function emaSeries(values: number[], period: number): number[] {
  const out = new Array<number>(values.length);
  if (values.length === 0) return out;
  const k = 2 / (period + 1);
  out[0] = values[0];
  for (let i = 1; i < values.length; i++) {
    out[i] = values[i] * k + out[i - 1] * (1 - k);
  }
  return out;
}

function computeRsi(closes: number[], endIdx: number, period = 14): number {
  const start = Math.max(1, endIdx - period + 1);
  let gains = 0;
  let losses = 0;
  let count = 0;
  for (let i = start; i <= endIdx; i++) {
    const d = closes[i] - closes[i - 1];
    if (d >= 0) gains += d;
    else losses -= d;
    count++;
  }
  if (count === 0) return 50;
  const avgGain = gains / count;
  const avgLoss = losses / count;
  if (avgLoss <= 1e-12) return avgGain > 0 ? 100 : 50;
  const rs = avgGain / avgLoss;
  return 100 - 100 / (1 + rs);
}

/**
 * Computes strictly causal feature vector at `endIdx` using ONLY `bars[0..endIdx]`.
 * Returns null if fewer than 52 bars precede `endIdx`.
 */
export function buildCausalFeatureVector(params: {
  bars: OhlcBar[];
  endIdx?: number;
  regime: AatMarketRegime;
  spreadBps?: number;
  scaler: AatRunningScaler;
}): AatFeatureVector | null {
  const { bars, regime, scaler } = params;
  const endIdx = params.endIdx ?? bars.length - 1;
  if (endIdx < 51 || endIdx >= bars.length) return null;

  // Slice strictly up to endIdx inclusive (guarantees zero future data access)
  const lookStart = Math.max(0, endIdx - 119);
  const slice = bars.slice(lookStart, endIdx + 1);
  const n = slice.length;
  const closes = slice.map((b) => b.close);
  const highs = slice.map((b) => b.high);
  const lows = slice.map((b) => b.low);
  const vols = slice.map((b) => b.volume);

  const c = closes[n - 1];
  const prev = closes[n - 2];
  const logRet1 = prev > 0 ? Math.log(c / prev) : 0;
  const ret6 = closes[Math.max(0, n - 7)] > 0 ? (c - closes[Math.max(0, n - 7)]) / closes[Math.max(0, n - 7)] : 0;
  const ret24 = closes[Math.max(0, n - 25)] > 0 ? (c - closes[Math.max(0, n - 25)]) / closes[Math.max(0, n - 25)] : 0;

  const rsi = computeRsi(closes, n - 1, 14);
  const rsiNorm = (rsi - 50) / 25;

  const ema12 = emaSeries(closes, 12);
  const ema26 = emaSeries(closes, 26);
  const macdLine = ema12.map((v, i) => v - ema26[i]);
  const macdSig = emaSeries(macdLine, 9);
  const macd = c > 0 ? (macdLine[n - 1] / c) * 100 : 0;
  const macdHist = c > 0 ? ((macdLine[n - 1] - macdSig[n - 1]) / c) * 100 : 0;

  const emaRatio = ema26[n - 1] > 0 ? (ema12[n - 1] / ema26[n - 1] - 1) * 100 : 0;
  const sma20 = closes.slice(-20).reduce((s, v) => s + v, 0) / 20;
  const sma50 = closes.slice(-50).reduce((s, v) => s + v, 0) / 50;
  const smaRatio = sma50 > 0 ? (sma20 / sma50 - 1) * 100 : 0;

  // ATR-14 %
  let trSum = 0;
  for (let i = n - 14; i < n; i++) {
    const h = highs[i];
    const l = lows[i];
    const pc = closes[i - 1];
    trSum += Math.max(h - l, Math.abs(h - pc), Math.abs(l - pc));
  }
  const atrPct = c > 0 ? (trSum / 14 / c) * 100 : 0;

  // Bollinger Band position (-1..+1)
  const bbCloses = closes.slice(-20);
  const bbMean = sma20;
  const bbStd = Math.sqrt(bbCloses.reduce((s, v) => s + (v - bbMean) ** 2, 0) / 20);
  const bbPos = bbStd > 1e-12 ? clamp((c - bbMean) / (2 * bbStd), -2, 2) : 0;

  // Realized volatility (24 bars)
  const rets24: number[] = [];
  for (let i = Math.max(1, n - 24); i < n; i++) {
    if (closes[i - 1] > 0) rets24.push(Math.log(closes[i] / closes[i - 1]));
  }
  const meanRet = rets24.reduce((s, r) => s + r, 0) / Math.max(1, rets24.length);
  const realizedVol = Math.sqrt(
    rets24.reduce((s, r) => s + (r - meanRet) ** 2, 0) / Math.max(1, rets24.length)
  );

  // Volume features
  const volPrev = vols[n - 2];
  const volChange = volPrev > 1e-9 ? clamp((vols[n - 1] - volPrev) / volPrev, -3, 5) : 0;
  const volMa20 = vols.slice(-21, -1).reduce((s, v) => s + v, 0) / 20;
  const volMaRatio = volMa20 > 1e-9 ? clamp(vols[n - 1] / volMa20 - 1, -1, 5) : 0;

  const mom10 = closes[Math.max(0, n - 11)] > 0 ? (c - closes[Math.max(0, n - 11)]) / closes[Math.max(0, n - 11)] : 0;
  const high20 = Math.max(...highs.slice(-20));
  const low20 = Math.min(...lows.slice(-20));
  const distHigh = high20 > 0 ? (c - high20) / high20 : 0;
  const distLow = low20 > 0 ? (c - low20) / low20 : 0;

  const spreadBpsNorm = clamp((params.spreadBps ?? 2) / 10, 0, 5);
  const hourUtc = new Date(slice[n - 1].time * 1000).getUTCHours();
  const hourSin = Math.sin((2 * Math.PI * hourUtc) / 24);
  const hourCos = Math.cos((2 * Math.PI * hourUtc) / 24);

  const raw: number[] = [
    logRet1 * 100,
    ret6 * 100,
    ret24 * 100,
    rsiNorm,
    macd,
    macdHist,
    emaRatio,
    smaRatio,
    atrPct,
    bbPos,
    realizedVol * 100,
    volChange,
    volMaRatio,
    mom10 * 100,
    distHigh * 100,
    distLow * 100,
    regimeToNumeric(regime),
    spreadBpsNorm,
    hourSin,
    hourCos,
  ];

  // Causal 64-bar sequence summary
  const seqCloses = closes.slice(-Math.min(AAT_SEQUENCE_LOOKBACK, n));
  const seqSlope =
    seqCloses.length >= 2 && seqCloses[0] > 0
      ? (seqCloses[seqCloses.length - 1] - seqCloses[0]) / seqCloses[0]
      : 0;

  const normalized = normalizeWithScaler(raw, scaler);

  return {
    schemaVersion: AAT_FEATURE_SCHEMA_VERSION,
    barTimeSec: slice[n - 1].time,
    closePrice: c,
    raw,
    normalized,
    windowStats: {
      lookbackBars: seqCloses.length,
      meanReturn: meanRet,
      realizedVol,
      trendSlope: seqSlope,
    },
  };
}
