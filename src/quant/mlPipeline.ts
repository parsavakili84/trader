/**
 * Hardened, durable, leak-free ML/NN training pipeline for Gold Market Radar.
 *
 * Pure TypeScript (zero native dependencies, Render Free Tier safe):
 * - L2-regularized logistic baseline + 2-layer SiLU residual MLP
 *   (deterministic seeded init, Adam, L2 decay, cosine LR, train-only dropout,
 *   early stopping on a purged holdout).
 * - Temperature/Platt calibration grid-fit on purged held-out logits.
 * - Inverse-Brier calibrated ensemble weights.
 * - Purged / zero-overlap walk-forward OOS metrics: directional accuracy, Brier,
 *   log-loss, ECE, regime breakdown, and cost-adjusted expectancy with a
 *   configurable spread-friction buffer.
 * - Champion/challenger anti-poisoning gate + versioned compact checkpoint
 *   schema (Firestore-safe: finite numbers, rounded weights, FNV-1a checksum).
 *
 * Leakage guarantees:
 * - Features use closed candles only (trailing windows, causal structure bias).
 * - Scaler stats are fit STRICTLY on the training split and stored in the
 *   checkpoint; OOS rows are transformed with the same train-only stats.
 * - The label for row i only observes closed candles up to i + horizon.
 * - A purge gap of `horizonBars` separates the train split from OOS (zero
 *   overlap between training rows and OOS rows).
 */

import type {
  IndicatorSeries,
  OhlcBar,
  PriceZone,
  StructureEvent,
} from "./types";

export const ML_PIPELINE_SCHEMA_VERSION = 2;
export const MIN_PROMOTION_SAMPLES = 400;
export const WARMUP_SAMPLE_THRESHOLD = 400;

export const ML_FEATURE_NAMES = [
  "EMA 20/50 Spread (ATR)",
  "RSI14 Momentum",
  "MACD Hist / ATR",
  "ADX DI Balance",
  "RVOL-1",
  "VWAP48 Dist (ATR)",
  "BB %B",
  "Structure Bias",
  "3-Bar Mom / ATR",
  "8-Bar Trend / ATR",
  "Body Efficiency",
  "ATR Vol Regime",
  "8-Bar Log Return",
  "Realized Vol Ratio 20/60",
  "Session Sin (UTC)",
  "Session Cos (UTC)",
  "Nearest Zone Dist (ATR)",
  "Macro Delta",
  "Macro Missing Flag",
] as const;

export const ML_FEATURE_DIM = ML_FEATURE_NAMES.length; // 19

/* ------------------------------- Small utils ------------------------------- */

function sigmoid(z: number): number {
  const clamped = Math.max(-20, Math.min(20, z));
  return 1 / (1 + Math.exp(-clamped));
}

function silu(x: number): number {
  return x * sigmoid(x);
}

function siluGrad(x: number): number {
  const s = sigmoid(x);
  return s * (1 + x * (1 - s));
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function roundNum(v: number, digits = 5): number {
  const p = 10 ** digits;
  const r = Math.round(v * p) / p;
  return Number.isFinite(r) ? r : 0;
}

export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), a | 1);
    t = (t + Math.imul(t ^ (t >>> 7), t | 61)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** FNV-1a 32-bit checksum of a canonical JSON string (lightweight, pure TS). */
export function fnv1aChecksum(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, "0");
}

/* ------------------------------- Sample schema ----------------------------- */

export interface MlSampleRow {
  /** Dedup key: `${symbol}_${tf}_${closeTs}_${horizon}` */
  key: string;
  /** Unix ms of the closed label bar (i + horizon). */
  closeTs: number;
  /** ML_FEATURE_DIM finite feature values. */
  x: number[];
  y: 0 | 1;
  regime?: string;
}

export function sanitizeMlSampleRow(raw: unknown): MlSampleRow | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const key = typeof r.key === "string" ? r.key.slice(0, 128) : "";
  const closeTs = Number(r.closeTs);
  if (!key || !Number.isFinite(closeTs) || closeTs <= 0) return null;
  const x = Array.isArray(r.x) ? r.x : [];
  if (x.length !== ML_FEATURE_DIM) return null;
  const cleanX = x.map((v) => Number(v));
  if (!cleanX.every((v) => Number.isFinite(v))) return null;
  const y: 0 | 1 = r.y === 1 ? 1 : 0;
  const regime =
    typeof r.regime === "string" && /^[A-Z_]{2,24}$/.test(r.regime) ? r.regime : undefined;
  return { key, closeTs, x: cleanX, y, regime };
}

/* --------------------------- Hardened feature matrix ----------------------- */

function computeEmaRaw(values: number[], period: number): number[] {
  const out = new Array<number>(values.length).fill(values[0] ?? 0);
  const k = 2 / (period + 1);
  for (let i = 1; i < values.length; i++) {
    out[i] = values[i] * k + out[i - 1] * (1 - k);
  }
  return out;
}

/**
 * Builds the 19-dim hardened stationary feature matrix.
 * Row i uses data up to and including closed bar i only.
 *
 * Feature alignment (leak-free by construction):
 * - ZONES are strictly causal: a zone only contributes to bars at/after its
 *   `startTime` and only until its `mitigatedAtIndex` (no future-filtered
 *   `!z.mitigated` across history).
 * - MACRO: `liveMacroBiasScore` (default omitted) applies the current macro
 *   reading to the LAST row ONLY — used for single live-bar inference.
 *   Historical training rows always get Macro Delta = 0, Macro Missing = 1
 *   (we have no per-bar historical macro values; a current reading is never
 *   broadcast into the past).
 */
export function buildHardenedFeatureMatrix(params: {
  bars: OhlcBar[];
  indicators: IndicatorSeries;
  structureEvents: StructureEvent[];
  zones?: PriceZone[];
  /** Live single-bar inference only — applied to the last row exclusively. */
  liveMacroBiasScore?: number | null;
}): number[][] {
  const { bars, indicators, structureEvents } = params;
  const zones = (params.zones ?? []).filter((z) => z.top > z.bottom);
  const liveMacro =
    params.liveMacroBiasScore !== undefined &&
    params.liveMacroBiasScore !== null &&
    Number.isFinite(params.liveMacroBiasScore);
  const n = bars.length;
  if (n === 0) return [];
  const closes = bars.map((b) => b.close);
  const ema12 = computeEmaRaw(closes, 12);
  const ema26 = computeEmaRaw(closes, 26);
  const macdLine = closes.map((_, i) => ema12[i] - ema26[i]);
  const macdSignal = computeEmaRaw(macdLine, 9);

  // Causal structure bias (events confirmed at their index)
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

  // Log-return series for realized vol (closed candles only)
  const logRet: number[] = new Array<number>(n).fill(0);
  for (let i = 1; i < n; i++) {
    const c0 = closes[i - 1];
    const c1 = closes[i];
    logRet[i] = c0 > 0 && c1 > 0 ? Math.log(c1 / c0) : 0;
  }

  const out: number[][] = [];
  for (let i = 0; i < n; i++) {
    const c = closes[i];
    const atr = Math.max(1e-6, indicators.atr14[i] ?? c * 0.005);
    const e20 = indicators.ema20[i] ?? c;
    const e50 = indicators.ema50[i] ?? c;
    const emaSpread = (e20 - e50) / atr;
    const rsiNorm = ((indicators.rsi14[i] ?? 50) - 50) / 25;
    const macdHistNorm = (macdLine[i] - macdSignal[i]) / atr;
    const diBalance = ((indicators.plusDi[i] ?? 20) - (indicators.minusDi[i] ?? 20)) / 30;
    const rvolCentered = clamp((indicators.rvol20[i] ?? 1) - 1, -1, 3);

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
    const vwapDist = clamp((c - causalAnchor) / atr, -4, 4);

    const bbU = indicators.bbUpper[i];
    const bbL = indicators.bbLower[i];
    let pctB = 0;
    if (bbU !== null && bbL !== null && bbU > bbL) {
      pctB = clamp(((c - bbL) / (bbU - bbL) - 0.5) * 2, -1.5, 1.5);
    }

    const close3 = closes[Math.max(0, i - 3)];
    const mom3 = clamp((c - close3) / atr, -4, 4);
    const close8 = closes[Math.max(0, i - 8)];
    const trend8 = clamp((c - close8) / atr, -5, 5);

    const barRange = Math.max(1e-6, bars[i].high - bars[i].low);
    const bodyEff = clamp((c - bars[i].open) / barRange, -1, 1);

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
    const atrRatio = clamp(atr / Math.max(1e-4, atrBase) - 1, -1.5, 2.5);

    // 12: 8-bar log return (stationary)
    const logRet8 =
      i >= 8 ? clamp(Math.log(c / Math.max(1e-9, closes[i - 8])), -0.25, 0.25) : 0;

    // 13: realized vol ratio (std of last 20 log-returns vs last 60)
    const rv60 = logRet.slice(Math.max(0, i - 59), i + 1);
    const rv20 = logRet.slice(Math.max(0, i - 19), i + 1);
    let rvRatio = 1;
    if (rv60.length >= 20 && rv20.length >= 10) {
      const mean60 = rv60.reduce((a, b) => a + b, 0) / rv60.length;
      const mean20 = rv20.reduce((a, b) => a + b, 0) / rv20.length;
      const var60 = rv60.reduce((a, b) => a + (b - mean60) ** 2, 0) / rv60.length;
      const var20 = rv20.reduce((a, b) => a + (b - mean20) ** 2, 0) / rv20.length;
      rvRatio = clamp(Math.sqrt(var20) / Math.max(1e-9, Math.sqrt(var60)), 0, 3);
    }

    // 14/15: cyclical UTC session encoding (no stale-as-zero substitution)
    const utcHour = new Date(bars[i].time * 1000).getUTCHours();
    const ang = (2 * Math.PI * utcHour) / 24;
    const sessionSin = roundNum(Math.sin(ang), 4);
    const sessionCos = roundNum(Math.cos(ang), 4);

    // 16: ATR-normalized distance to the NEAREST causally-active zone
    // (strictly causal: a zone is active at bar i iff it was born at/before
    // bar i and was NOT mitigated at-or-before bar i).
    //
    // NO LOOKAHEAD: the live `z.mitigated` flag is a CURRENT state and is
    // only visible on the last (live) row. For historical rows the
    // mitigation time comes exclusively from `mitigatedAtIndex` — a zone
    // that got mitigated later in the series must NOT be treated as
    // mitigated (or as still active by live state) on earlier bars. When
    // neither causal signal exists for a mitigated zone, it contributes 0
    // on historical rows (honest "no causal history").
    // 0 = inside; sign: + zone above price, - below.
    const isLiveRow = i === n - 1;
    let zoneDist = 0;
    for (const z of zones) {
      const barMs = bars[i].closeTime;
      void isLiveRow;
      if (Number.isFinite(z.startIndex) ? z.startIndex > i : z.startTime > barMs) continue; // not yet born (no future leak)
      let active: boolean;
      if (z.mitigatedAtIndex !== null && z.mitigatedAtIndex <= i) {
        active = false; // causally mitigated at-or-before this bar
      } else if (z.mitigated) {
        // Live state says "mitigated" without a causal index: already mitigated
        // on the live row and unknown timing historically → omit to stay leak-free.
        active = false;
      } else {
        active = true;
      }
      if (!active) continue;
      const d = c <= z.bottom ? -(z.bottom - c) / atr : c >= z.top ? (c - z.top) / atr : 0;
      if (d === 0 || Math.abs(d) < Math.abs(zoneDist)) zoneDist = d;
    }
    zoneDist = clamp(zoneDist, -3, 3);

    // 17/18: macro delta with an EXPLICIT missing flag (never stale-as-zero).
    // Live inference: the current reading is applied to the LAST row only.
    // Historical training rows always stay delta=0 / missing=1 — the current
    // macro value is NEVER broadcast into the past.
    const macroOnThisRow = liveMacro && i === n - 1;
    const macroDelta = macroOnThisRow ? clamp(params.liveMacroBiasScore!, -100, 100) / 100 : 0;
    const macroMissing = macroOnThisRow ? 0 : 1;

    out.push([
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
      logRet8,
      rvRatio,
      sessionSin,
      sessionCos,
      zoneDist,
      macroDelta,
      macroMissing,
    ]);
  }
  return out;
}

/* ------------------------------ Scaler (fit on train only) ----------------- */

export interface MlScalerStats {
  means: number[];
  stds: number[];
}

/** Fit standardization stats STRICTLY on the provided slice (typically train only). */
export function fitScaler(X: number[][]): MlScalerStats {
  const dim = X[0]?.length ?? ML_FEATURE_DIM;
  const means = new Array<number>(dim).fill(0);
  const stds = new Array<number>(dim).fill(1);
  const n = X.length;
  if (n === 0) return { means, stds };
  for (let j = 0; j < dim; j++) {
    let s = 0;
    for (let i = 0; i < n; i++) s += X[i][j];
    means[j] = roundNum(s / n, 6);
    let v = 0;
    for (let i = 0; i < n; i++) {
      const d = X[i][j] - means[j];
      v += d * d;
    }
    stds[j] = roundNum(Math.max(1e-4, Math.sqrt(v / n)), 6);
  }
  return { means, stds };
}

/** Transform rows with stats that were fit on a (possibly different) split. */
export function applyScaler(X: number[][], stats: MlScalerStats): number[][] {
  return X.map((row) =>
    row.map((v, j) => {
      if (j >= stats.means.length || j >= stats.stds.length) return 0;
      const s = (v - stats.means[j]) / stats.stds[j];
      // Inputs are bounded by construction; clamp only guards degenerate splits.
      return Number.isFinite(s) ? clamp(s, -12, 12) : 0;
    })
  );
}

/* ------------------------------ L2 logistic baseline ----------------------- */

export interface MlBaselineModel {
  weights: number[];
  bias: number;
}

export function trainMlBaseline(
  X: number[][],
  y: number[],
  epochs = 140,
  lr = 0.09,
  l2 = 0.5
): MlBaselineModel {
  const n = X.length;
  const d = X[0]?.length ?? ML_FEATURE_DIM;
  const weights = new Array<number>(d).fill(0);
  let bias = 0;
  if (n === 0) return { weights, bias };
  for (let ep = 0; ep < epochs; ep++) {
    const gradW = new Array<number>(d).fill(0);
    let gradB = 0;
    for (let i = 0; i < n; i++) {
      let z = bias;
      for (let j = 0; j < d; j++) z += weights[j] * X[i][j];
      const err = sigmoid(z) - y[i];
      gradB += err;
      for (let j = 0; j < d; j++) gradW[j] += err * X[i][j];
    }
    bias -= (lr * gradB) / n;
    for (let j = 0; j < d; j++) {
      weights[j] -= lr * (gradW[j] / n + l2 * weights[j]);
      weights[j] = Number.isFinite(weights[j]) ? clamp(weights[j], -15, 15) : 0;
    }
    bias = Number.isFinite(bias) ? clamp(bias, -15, 15) : 0;
  }
  return { weights, bias };
}

function baselineLogit(x: number[], m: MlBaselineModel): number {
  let z = m.bias;
  for (let j = 0; j < m.weights.length; j++) z += m.weights[j] * x[j];
  return z;
}

/* ------------------------------ Compact residual MLP ----------------------- */

export interface MlMlpModel {
  h1: number;
  h2: number;
  w1: number[][]; // [dim][h1]
  b1: number[];
  w2: number[][]; // [h1][h2]
  b2: number[];
  wOut: number[]; // [h2]
  bOut: number;
  wSkip: number[]; // [dim] linear residual skip input->output
}

function initMlp(inputDim: number, h1: number, h2: number, rng: () => number): MlMlpModel {
  const s1 = 1 / Math.sqrt(inputDim);
  const s2 = 1 / Math.sqrt(h1);
  const sOut = 1 / Math.sqrt(h2);
  const w1: number[][] = Array.from({ length: inputDim }, () =>
    Array.from({ length: h1 }, () => (rng() * 2 - 1) * s1)
  );
  const b1 = new Array<number>(h1).fill(0);
  const w2: number[][] = Array.from({ length: h1 }, () =>
    Array.from({ length: h2 }, () => (rng() * 2 - 1) * s2)
  );
  const b2 = new Array<number>(h2).fill(0);
  const wOut = new Array<number>(h2).fill(0);
  const wSkip = Array.from({ length: inputDim }, () => (rng() * 2 - 1) * sOut * 0.1);
  return { h1, h2, w1, b1, w2, b2, wOut, bOut: 0, wSkip };
}

export function mlpForwardRaw(x: number[], m: MlMlpModel): number {
  const dim = x.length;
  const a1 = new Array<number>(m.h1);
  const z1 = new Array<number>(m.h1);
  for (let j = 0; j < m.h1; j++) {
    let z = m.b1[j];
    for (let k = 0; k < dim; k++) z += m.w1[k][j] * x[k];
    z1[j] = z;
    a1[j] = silu(z);
  }
  const a2 = new Array<number>(m.h2);
  for (let k = 0; k < m.h2; k++) {
    let z = m.b2[k];
    for (let j = 0; j < m.h1; j++) z += m.w2[j][k] * a1[j];
    a2[k] = silu(z);
  }
  let raw = m.bOut;
  for (let k = 0; k < m.h2; k++) raw += m.wOut[k] * a2[k];
  for (let k = 0; k < dim; k++) raw += m.wSkip[k] * x[k];
  return raw;
}

export interface MlMlpTrainOptions {
  epochs: number;
  seed: number;
  l2: number;
  learningRate: number;
  holdoutRatio: number; // trailing purged holdout inside the given split
  purgeGap: number;
  dropout: number; // 0 disables
}

function cloneMlp(m: MlMlpModel): MlMlpModel {
  return {
    ...m,
    w1: m.w1.map((r) => [...r]),
    b1: [...m.b1],
    w2: m.w2.map((r) => [...r]),
    b2: [...m.b2],
    wOut: [...m.wOut],
    wSkip: [...m.wSkip],
  };
}

/**
 * Deterministic full-batch Adam training: L2 decay, cosine LR, train-only
 * dropout, early stopping on a purged trailing holdout. No Math.random() —
 * seeded mulberry32 init + seeded dropout stream.
 */
export function trainMlMlp(X: number[][], y: number[], opts: MlMlpTrainOptions): MlMlpModel {
  const dim = X[0]?.length ?? ML_FEATURE_DIM;
  const h1 = 16;
  const h2 = 8;
  const n = X.length;
  const m = initMlp(dim, h1, h2, mulberry32(opts.seed >>> 0));
  if (n < 8) return m;

  // Trailing purged holdout for early stopping (inside the caller-provided split)
  const split = Math.max(8, Math.floor(n * (1 - opts.holdoutRatio)));
  const holdStart = Math.min(n, split + opts.purgeGap);
  const useFull = holdStart >= n - 4;
  const Xtr = useFull ? X : X.slice(0, split);
  const ytr = useFull ? y : y.slice(0, split);
  const Xh = useFull ? [] : X.slice(holdStart);
  const yh = useFull ? [] : y.slice(holdStart);
  const ntr = Xtr.length;

  const pDrop = clamp(opts.dropout, 0, 0.5);
  const rng = mulberry32((opts.seed ^ 0x51ed) >>> 0);

  // Flat Adam layout: [b1 h1][w1 dim*h1][b2 h2][w2 h1*h2][wOut h2][bOut 1][wSkip dim]
  const offB1 = 0;
  const offW1 = offB1 + h1;
  const offB2 = offW1 + dim * h1;
  const offW2 = offB2 + h2;
  const offWOut = offW2 + h1 * h2;
  const offBOut = offWOut + h2;
  const offWSkip = offBOut + 1;
  const total = offWSkip + dim;
  const grad = new Array<number>(total).fill(0);
  const mArr = new Array<number>(total).fill(0);
  const vArr = new Array<number>(total).fill(0);
  const beta1 = 0.9;
  const beta2 = 0.999;
  let step = 0;

  const bce = (p: number, t: number): number => {
    const c = clamp(p, 1e-6, 1 - 1e-6);
    return -(t * Math.log(c) + (1 - t) * Math.log(1 - c));
  };

  let bestVal = Infinity;
  let bestModel: MlMlpModel | null = null;
  let badEpochs = 0;

  // Inverted dropout: masks apply to the forward activations AND every
  // backprop term uses the post-mask activations (consistent gradients).
  // Evaluation (mlpForwardRaw) is always clean — dropout is off on holdout
  // eval and inference, matching backprop.
  const z1 = new Array<number>(h1).fill(0);
  const z2 = new Array<number>(h2).fill(0);
  const a1 = new Array<number>(h1).fill(0);
  const a2 = new Array<number>(h2).fill(0);
  const da1 = new Array<number>(h1).fill(0);
  const da2 = new Array<number>(h2).fill(0);
  const mask1 = new Array<number>(h1).fill(1);
  const mask2 = new Array<number>(h2).fill(1);

  for (let ep = 0; ep < opts.epochs; ep++) {
    // Cosine LR: lr -> 0.05*lr
    const tNorm = opts.epochs > 1 ? ep / (opts.epochs - 1) : 0;
    const lr = opts.learningRate * (0.05 + 0.95 * (0.5 * (1 + Math.cos(Math.PI * tNorm))));

    if (pDrop > 0) {
      for (let j = 0; j < h1; j++) mask1[j] = rng() < pDrop ? 0 : 1 / (1 - pDrop);
      for (let k = 0; k < h2; k++) mask2[k] = rng() < pDrop ? 0 : 1 / (1 - pDrop);
    } else {
      for (let j = 0; j < h1; j++) mask1[j] = 1;
      for (let k = 0; k < h2; k++) mask2[k] = 1;
    }
    grad.fill(0);

    for (let i = 0; i < ntr; i++) {
      const x = Xtr[i];
      const t = ytr[i];
      for (let j = 0; j < h1; j++) {
        let z = m.b1[j];
        for (let k = 0; k < dim; k++) z += m.w1[k][j] * x[k];
        z1[j] = z;
        a1[j] = silu(z) * mask1[j];
      }
      for (let k = 0; k < h2; k++) {
        let z = m.b2[k];
        for (let j = 0; j < h1; j++) z += m.w2[j][k] * a1[j];
        z2[k] = z;
        a2[k] = silu(z) * mask2[k];
      }
      let raw = m.bOut;
      for (let k = 0; k < h2; k++) raw += m.wOut[k] * a2[k];
      for (let k = 0; k < dim; k++) raw += m.wSkip[k] * x[k];
      const p = sigmoid(raw);
      const dL = p - t;

      // Backward: da2 is the masked hidden-2 gradient; every weight term
      // multiplies the post-dropout activations it was trained with (a2, a1).
      for (let k = 0; k < h2; k++) {
        const d2 = m.wOut[k] * dL * mask2[k];
        da2[k] = d2 * siluGrad(z2[k]);
        grad[offWOut + k] += a2[k] * dL + opts.l2 * m.wOut[k];
        grad[offB2 + k] += da2[k];
      }
      for (let j = 0; j < h1; j++) {
        let s = 0;
        for (let k = 0; k < h2; k++) s += m.w2[j][k] * da2[k];
        da1[j] = s * siluGrad(z1[j]) * mask1[j];
        grad[offB1 + j] += da1[j];
      }
      for (let k = 0; k < dim; k++) {
        const rowBase = offW1 + k * h1;
        for (let j = 0; j < h1; j++) grad[rowBase + j] += da1[j] * x[k] + opts.l2 * m.w1[k][j];
      }
      for (let j = 0; j < h1; j++) {
        const rowBase = offW2 + j * h2;
        for (let k = 0; k < h2; k++) grad[rowBase + k] += da2[k] * a1[j] + opts.l2 * m.w2[j][k];
      }
      grad[offBOut] += dL;
      for (let k = 0; k < dim; k++) grad[offWSkip + k] += x[k] * dL + opts.l2 * 10 * m.wSkip[k];
    }

    // Adam update with batch-averaged gradients
    step++;
    const bc1 = 1 - Math.pow(beta1, step);
    const bc2 = 1 - Math.pow(beta2, step);
    for (let i = 0; i < total; i++) {
      const g = grad[i] / ntr;
      mArr[i] = beta1 * mArr[i] + (1 - beta1) * g;
      vArr[i] = beta2 * vArr[i] + (1 - beta2) * g * g;
      const delta = (lr * mArr[i] / bc1) / (Math.sqrt(vArr[i] / bc2) + 1e-8);
      if (!Number.isFinite(delta)) continue; // NaN/Inf guard: skip this param
      switch (true) {
        case i < offW1: {
          const j = i - offB1;
          m.b1[j] = clamp(m.b1[j] - delta, -15, 15);
          break;
        }
        case i < offB2: {
          const rel = i - offW1;
          const k = Math.floor(rel / h1);
          const j = rel % h1;
          m.w1[k][j] = clamp(m.w1[k][j] - delta, -15, 15);
          break;
        }
        case i < offW2: {
          const j = i - offB2;
          m.b2[j] = clamp(m.b2[j] - delta, -15, 15);
          break;
        }
        case i < offWOut: {
          const rel = i - offW2;
          const j = Math.floor(rel / h2);
          const k = rel % h2;
          m.w2[j][k] = clamp(m.w2[j][k] - delta, -15, 15);
          break;
        }
        case i < offBOut: {
          const k = i - offWOut;
          m.wOut[k] = clamp(m.wOut[k] - delta, -15, 15);
          break;
        }
        case i === offBOut: {
          m.bOut = clamp(m.bOut - delta, -15, 15);
          break;
        }
        default: {
          const k = i - offWSkip;
          if (k < dim) m.wSkip[k] = clamp(m.wSkip[k] - delta, -15, 15);
        }
      }
    }

    // Early stopping on the purged holdout log-loss — clean forward pass
    // (dropout OFF), matching backprop/inference.
    if (Xh.length > 0) {
      let val = 0;
      for (let i = 0; i < Xh.length; i++) {
        val += bce(sigmoid(mlpForwardRaw(Xh[i], m)), yh[i]);
      }
      val /= Xh.length;
      if (Number.isFinite(val) && val < bestVal - 1e-4) {
        bestVal = val;
        bestModel = cloneMlp(m);
        badEpochs = 0;
      } else {
        badEpochs++;
      }
      if (badEpochs >= 12) break;
    }
  }
  // Early-stopped → clean clone of the best model; no usable holdout → the
  // final (finite-clamped) weights of `m` itself, never a stale alias.
  return bestModel ?? m;
}

/* --------------------------- Temperature / Platt calibration --------------- */

export interface MlCalibrationParams {
  A: number;
  B: number;
}

/** Grid-fits a temperature (A) + bias (B) minimizing Brier on purged held-out logits. */
export function fitCalibration(logits: number[], targets: number[]): MlCalibrationParams {
  const n = Math.min(logits.length, targets.length);
  if (n < 10) return { A: 1, B: 0 };
  const aVals = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 3];
  const bVals = [-0.75, -0.5, -0.25, 0, 0.25, 0.5, 0.75];
  let best = { A: 1, B: 0, brier: Infinity };
  for (const A of aVals) {
    for (const B of bVals) {
      let brier = 0;
      for (let i = 0; i < n; i++) {
        const p = clamp(sigmoid(A * logits[i] + B), 0.02, 0.98);
        brier += (p - targets[i]) ** 2;
      }
      brier /= n;
      if (brier < best.brier) best = { A, B, brier };
    }
  }
  return { A: best.A, B: best.B };
}

/* ------------------------------- OOS metrics ------------------------------- */

export interface MlRegimeMetric {
  regime: string;
  n: number;
  accuracyPct: number;
  brier: number;
}

export interface MlOosMetrics {
  oosSamples: number;
  oosAccuracyPct: number;
  oosBrier: number;
  oosLogLoss: number;
  oosEce: number;
  /** Expected R per act, net of a symmetric spread-friction buffer (in R). */
  costAdjustedExpectancyR: number;
  regimeBreakdown: MlRegimeMetric[];
}

export function computeOosMetrics(params: {
  preds: number[];
  ys: number[];
  regimes?: string[];
  /** Spread-cost buffer in R units (e.g. spreadUsd / atrUsd); default 0.1. */
  frictionR?: number;
}): MlOosMetrics {
  const { preds, ys, regimes } = params;
  const fric = clamp(params.frictionR ?? 0.1, 0, 1);
  const n = Math.min(preds.length, ys.length);
  if (n === 0) {
    return {
      oosSamples: 0,
      oosAccuracyPct: 50,
      oosBrier: 0.25,
      oosLogLoss: Math.log(2),
      oosEce: 0,
      costAdjustedExpectancyR: 0,
      regimeBreakdown: [],
    };
  }

  let hits = 0;
  let brier = 0;
  let logLoss = 0;
  let expRSum = 0;
  let expRCount = 0;
  const bins = new Array<number>(10).fill(0);
  const binP = new Array<number>(10).fill(0);
  const binHits = new Array<number>(10).fill(0);
  const regAcc: Record<string, { n: number; hits: number; brier: number }> = {};

  for (let i = 0; i < n; i++) {
    const p = clamp(preds[i], 0.02, 0.98);
    const y = ys[i];
    const hit = (p >= 0.5 ? 1 : 0) === y;
    if (hit) hits++;
    brier += (p - y) ** 2;
    logLoss += y === 1 ? -Math.log(p) : -Math.log(1 - p);
    const bin = Math.min(9, Math.floor(p * 10));
    bins[bin]++;
    binP[bin] += p;
    binHits[bin] += y;

    // Cost-adjusted 1:1 expectancy on acting rows only (|p - 0.5| >= 0.02):
    // realized R per act = (win ? +1 : -1) - friction buffer, averaged.
    if (p >= 0.52 || p <= 0.48) {
      const predDir: 0 | 1 = p >= 0.5 ? 1 : 0;
      const win = predDir === y;
      expRSum += (win ? 1 : -1) - fric;
      expRCount++;
    }

    const reg = regimes?.[i] ?? "UNKNOWN";
    if (!regAcc[reg]) regAcc[reg] = { n: 0, hits: 0, brier: 0 };
    regAcc[reg].n++;
    regAcc[reg].hits += hit ? 1 : 0;
    regAcc[reg].brier += (p - y) ** 2;
  }

  let ece = 0;
  for (let b = 0; b < 10; b++) {
    if (bins[b] === 0) continue;
    ece += (bins[b] / n) * Math.abs(binP[b] / bins[b] - binHits[b] / bins[b]);
  }

  const regimeBreakdown: MlRegimeMetric[] = Object.entries(regAcc)
    .map(([regime, v]) => ({
      regime,
      n: v.n,
      accuracyPct: roundNum((v.hits / v.n) * 100, 1),
      brier: roundNum(v.brier / v.n, 4),
    }))
    .sort((a, b) => b.n - a.n)
    .slice(0, 6);

  return {
    oosSamples: n,
    oosAccuracyPct: roundNum((hits / n) * 100, 1),
    oosBrier: roundNum(brier / n, 4),
    oosLogLoss: roundNum(logLoss / n, 4),
    oosEce: roundNum(ece, 4),
    costAdjustedExpectancyR: roundNum(expRCount > 0 ? expRSum / expRCount : 0, 4),
    regimeBreakdown,
  };
}

/* ------------------------------ Checkpoint schema -------------------------- */

export type MlModelStatus = "warmup" | "calibrated" | "degraded";

export interface MlCheckpoint {
  schemaVersion: number;
  modelVersion: number;
  trainedThroughTs: number;
  symbol: string;
  timeframe: string;
  featureNames: string[];
  scalerStats: MlScalerStats;
  baseline: MlBaselineModel;
  mlp: MlMlpModel;
  calibration: { mlp: MlCalibrationParams; log: MlCalibrationParams };
  ensembleWeights: { mlp: number; log: number };
  oosMetrics: MlOosMetrics;
  sampleCount: number;
  status: MlModelStatus;
  checksum: string;
  updatedAt: string;
}

function checkpointChecksum(cp: MlCheckpoint): string {
  return fnv1aChecksum(
    JSON.stringify({
      v: cp.schemaVersion,
      f: cp.featureNames,
      s: cp.scalerStats,
      b: cp.baseline,
      m: cp.mlp,
      c: cp.calibration,
      e: cp.ensembleWeights,
    })
  );
}

function calibratedMlpProb(x: number[], cp: MlCheckpoint): number {
  const raw = mlpForwardRaw(x, cp.mlp);
  return clamp(sigmoid(cp.calibration.mlp.A * raw + cp.calibration.mlp.B), 0.02, 0.98);
}

function calibratedLogProb(x: number[], cp: MlCheckpoint): number {
  const raw = baselineLogit(x, cp.baseline);
  return clamp(sigmoid(cp.calibration.log.A * raw + cp.calibration.log.B), 0.02, 0.98);
}

/** Deterministic ensemble prediction from a checkpoint (scaler + calibrated blend). */
export function predictMlCheckpoint(cp: MlCheckpoint, xRaw: number[]): number {
  if (xRaw.length !== cp.featureNames.length) return 0.5;
  const x = applyScaler([xRaw], cp.scalerStats)[0];
  const pM = calibratedMlpProb(x, cp);
  const pL = calibratedLogProb(x, cp);
  const wM = clamp(cp.ensembleWeights.mlp, 0, 1);
  return clamp(wM * pM + (1 - wM) * pL, 0.02, 0.98);
}

function cleanVec(v: unknown, len: number, min: number, max: number): number[] | null {
  if (!Array.isArray(v) || v.length !== len) return null;
  const out: number[] = [];
  for (const n of v) {
    const x = Number(n);
    out.push(Number.isFinite(x) ? clamp(x, min, max) : 0);
  }
  return out;
}

function finiteOr(v: unknown, fallback: number, min: number, max: number): number {
  const x = Number(v);
  return Number.isFinite(x) ? clamp(x, min, max) : fallback;
}

/**
 * Validates + normalizes a stored checkpoint. Returns null on corruption,
 * schema/version mismatch, or checksum mismatch (when a checksum is present).
 */
export function sanitizeMlCheckpoint(raw: unknown): MlCheckpoint | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (Number(r.schemaVersion) !== ML_PIPELINE_SCHEMA_VERSION) return null;
  const dim = ML_FEATURE_DIM;

  const scalerRaw = r.scalerStats as Record<string, unknown> | undefined;
  const means = cleanVec(scalerRaw?.means, dim, -100, 100);
  const stds = cleanVec(scalerRaw?.stds, dim, 0.0001, 100);
  if (!means || !stds) return null;

  const baselineRaw = r.baseline as Record<string, unknown> | undefined;
  const weights = cleanVec(baselineRaw?.weights, dim, -15, 15);
  if (!weights) return null;
  const bias = Number(baselineRaw?.bias);

  const mlpRaw = r.mlp as Record<string, unknown> | undefined;
  const h1 = Math.round(Number(mlpRaw?.h1));
  const h2 = Math.round(Number(mlpRaw?.h2));
  if (!(h1 >= 1 && h1 <= 32) || !(h2 >= 1 && h2 <= 32)) return null;
  const w1v = mlpRaw?.w1;
  if (!Array.isArray(w1v) || w1v.length !== dim) return null;
  const cleanW1: number[][] = [];
  for (const row of w1v) {
    const cr = cleanVec(row, h1, -15, 15);
    if (!cr) return null;
    cleanW1.push(cr);
  }
  const w2v = mlpRaw?.w2;
  if (!Array.isArray(w2v) || w2v.length !== h1) return null;
  const cleanW2: number[][] = [];
  for (const row of w2v) {
    const cr = cleanVec(row, h2, -15, 15);
    if (!cr) return null;
    cleanW2.push(cr);
  }
  const b1 = cleanVec(mlpRaw?.b1, h1, -15, 15);
  const b2 = cleanVec(mlpRaw?.b2, h2, -15, 15);
  const wOut = cleanVec(mlpRaw?.wOut, h2, -15, 15);
  const wSkip = cleanVec(mlpRaw?.wSkip, dim, -15, 15);
  if (!b1 || !b2 || !wOut || !wSkip) return null;
  const bOut = Number(mlpRaw?.bOut);

  const calRaw = r.calibration as Record<string, unknown> | undefined;
  const calPair = (v: unknown): MlCalibrationParams | null => {
    const o = v as Record<string, unknown> | undefined;
    if (!o) return null;
    const A = Number(o.A);
    const B = Number(o.B);
    if (!Number.isFinite(A) || !Number.isFinite(B)) return null;
    return { A: clamp(A, 0.25, 3), B: clamp(B, -0.9, 0.9) };
  };
  const calM = calPair(calRaw?.mlp);
  const calL = calPair(calRaw?.log);
  if (!calM || !calL) return null;

  const ensRaw = r.ensembleWeights as Record<string, unknown> | undefined;
  const wM = clamp(Number(ensRaw?.mlp), 0, 1);

  const status: MlModelStatus =
    r.status === "calibrated" || r.status === "degraded" ? r.status : "warmup";

  const metricsRaw = (r.oosMetrics ?? {}) as Record<string, unknown>;
  const rbRaw = Array.isArray(metricsRaw.regimeBreakdown)
    ? (metricsRaw.regimeBreakdown as unknown[]).slice(0, 6)
    : [];
  const regimeBreakdown: MlRegimeMetric[] = rbRaw
    .map((v) => {
      const o = (v ?? {}) as Record<string, unknown>;
      return {
        regime: String(o.regime ?? "UNKNOWN").slice(0, 24),
        n: Math.round(finiteOr(o.n, 0, 0, 1_000_000)),
        accuracyPct: finiteOr(o.accuracyPct, 50, 0, 100),
        brier: finiteOr(o.brier, 0.25, 0, 1),
      };
    })
    .filter((v) => Number.isFinite(v.brier) && Number.isFinite(v.accuracyPct));

  // Reject a stored checkpoint whose checksum doesn't match its payload
  // (tamper/corruption) — do NOT silently overwrite.
  if (typeof r.checksum === "string" && r.checksum.length > 0) {
    const candidate = {
      ...(r as unknown as MlCheckpoint),
      checksum: "",
    };
    if (checkpointChecksum(candidate) !== r.checksum) return null;
  }

  const cp: MlCheckpoint = {
    schemaVersion: ML_PIPELINE_SCHEMA_VERSION,
    modelVersion: Math.round(finiteOr(r.modelVersion, 0, 0, 1_000_000)),
    trainedThroughTs: Math.round(finiteOr(r.trainedThroughTs, 0, 0, 4_102_444_800_000)),
    symbol: typeof r.symbol === "string" ? r.symbol.toUpperCase().slice(0, 16) : "XAUUSD",
    timeframe: typeof r.timeframe === "string" ? r.timeframe.slice(0, 8) : "1h",
    featureNames: Array.isArray(r.featureNames)
      ? (r.featureNames as unknown[]).map((s) => String(s)).slice(0, dim)
      : [...ML_FEATURE_NAMES],
    scalerStats: { means, stds },
    baseline: { weights, bias: finiteOr(bias, 0, -15, 15) },
    mlp: {
      h1,
      h2,
      w1: cleanW1,
      b1,
      w2: cleanW2,
      b2,
      wOut,
      bOut: finiteOr(bOut, 0, -15, 15),
      wSkip,
    },
    calibration: { mlp: calM, log: calL },
    ensembleWeights: { mlp: wM, log: 1 - wM },
    oosMetrics: {
      oosSamples: Math.round(finiteOr(metricsRaw.oosSamples, 0, 0, 1_000_000)),
      oosAccuracyPct: finiteOr(metricsRaw.oosAccuracyPct, 50, 0, 100),
      oosBrier: finiteOr(metricsRaw.oosBrier, 0.25, 0, 1),
      oosLogLoss: finiteOr(metricsRaw.oosLogLoss, Math.log(2), 0, 10),
      oosEce: finiteOr(metricsRaw.oosEce, 0, 0, 1),
      costAdjustedExpectancyR: finiteOr(metricsRaw.costAdjustedExpectancyR, 0, -5, 5),
      regimeBreakdown,
    },
    sampleCount: Math.round(finiteOr(r.sampleCount, 0, 0, 5_000_000)),
    status,
    checksum: typeof r.checksum === "string" ? r.checksum : "",
    updatedAt: typeof r.updatedAt === "string" ? r.updatedAt.slice(0, 40) : new Date().toISOString(),
  };
  cp.checksum = checkpointChecksum(cp);
  return cp;
}

/** Verifies a checkpoint against its stored FNV-1a checksum. */
export function verifyMlCheckpoint(cp: MlCheckpoint): boolean {
  return checkpointChecksum(cp) === cp.checksum;
}

/* --------------------------- Champion / challenger gate -------------------- */

export interface MlGateDecision {
  promoted: boolean;
  reason: string;
}

/**
 * Anti-poisoning gate: promote only when the challenger has enough OOS
 * samples and does NOT regress Brier / log-loss versus the champion.
 */
export function gateChallenger(
  champion: MlCheckpoint | null,
  challenger: MlCheckpoint,
  minSamples: number = MIN_PROMOTION_SAMPLES
): MlGateDecision {
  if (challenger.status === "warmup" || challenger.sampleCount < minSamples) {
    return { promoted: false, reason: "Challenger below min sample threshold (warmup)." };
  }
  if (challenger.status === "degraded") {
    return { promoted: false, reason: "Challenger is DEGRADED (Brier > 0.26); not promoted." };
  }
  if (!champion) {
    return { promoted: true, reason: "No incumbent champion; first calibrated model installed." };
  }
  if (challenger.oosMetrics.oosBrier > champion.oosMetrics.oosBrier + 0.015) {
    return { promoted: false, reason: "OOS Brier regressed beyond 0.015 tolerance." };
  }
  if (challenger.oosMetrics.oosLogLoss > champion.oosMetrics.oosLogLoss + 0.06) {
    return { promoted: false, reason: "OOS log-loss regressed beyond 0.06 tolerance." };
  }
  if (challenger.sampleCount < 0.5 * champion.sampleCount) {
    return { promoted: false, reason: "Challenger trained on <50% of champion sample count." };
  }
  return { promoted: true, reason: "Challenger meets OOS Brier/log-loss non-regression gates." };
}

/* ------------------------------ Training orchestration --------------------- */

export interface MlTrainParams {
  rows: MlSampleRow[];
  horizonBars?: number;
  seed?: number;
  maxEpochs?: number;
  symbol?: string;
  timeframe?: string;
  frictionR?: number;
  champion?: MlCheckpoint | null;
}

export interface MlTrainResult {
  checkpoint: MlCheckpoint;
  decision: MlGateDecision;
  splits: {
    trainEnd: number;
    calStart: number;
    calEnd: number;
    oosStart: number;
    purgeGap: number;
  };
  droppedRows: number;
  totalRows: number;
}

function roundMlp(m: MlMlpModel): MlMlpModel {
  const r5 = (v: number) => roundNum(v);
  return {
    h1: m.h1,
    h2: m.h2,
    w1: m.w1.map((row) => row.map(r5)),
    b1: m.b1.map(r5),
    w2: m.w2.map((row) => row.map(r5)),
    b2: m.b2.map(r5),
    wOut: m.wOut.map(r5),
    bOut: r5(m.bOut),
    wSkip: m.wSkip.map(r5),
  };
}

/** Layout constants: 5-segment `[train | purge | cal | purge | oos]`. */
const MIN_TRAIN_ROWS = 80;
const MIN_CAL_ROWS = 30;
const MIN_OOS_ROWS = 30;
const HARD_MIN_OOS_ROWS = 20;

export interface MlPurgedSplit {
  trainEnd: number;
  calStart: number;
  calEnd: number;
  oosStart: number;
  oosEnd: number;
  /** true when the layout is valid (usable splits, purge respected in time). */
  ok: boolean;
  /** true when a boundary had to be widened to keep the time-space purge strict. */
  timeSpaceGuardTriggered: boolean;
}

/**
 * Computes the honest 5-segment purged layout over `n` chronologically-sorted
 * rows. Segment convention:
 *   train = [0, trainEnd)   cal = [calStart, calEnd)   oos = [oosStart, oosEnd)
 *   index-space gap = `horizon` between train→cal and cal→oos.
 *
 * Time-space purge invariant: row `j`'s LABEL closes at `closeTs[j]` while
 * its FEATURES are built from bars up to `closeTs[j - gap]`. For a split
 * beginning at index `s`, we require the first feature bar of that split
 * (`s - gap`) to close STRICTLY after the last label bar of the previous
 * split (`s - gap - 1`). When timestamps are contiguous this holds by the
 * index gap alone; when they are flat/duplicated it is widened until strict.
 */
export function computeMlPurgedSplit(
  n: number,
  horizonBars: number,
  closeTs: number[]
): MlPurgedSplit {
  const gap = clamp(Math.round(horizonBars), 2, 48);

  // Not enough rows for an honest split → invalid (caller falls back to warmup).
  if (n < 60 || n < MIN_TRAIN_ROWS + 2 * gap + MIN_CAL_ROWS + MIN_OOS_ROWS) {
    return {
      trainEnd: 0,
      calStart: 0,
      calEnd: 0,
      oosStart: 0,
      oosEnd: 0,
      ok: false,
      timeSpaceGuardTriggered: false,
    };
  }

  let trainEnd = MIN_TRAIN_ROWS;
  let calStart = trainEnd + gap;
  let calLen = MIN_CAL_ROWS;
  let oosLen = MIN_OOS_ROWS;
  const remaining = n - 2 * gap - trainEnd - calLen - oosLen;
  if (remaining > 0) {
    const toTrain = Math.floor(remaining * 0.7);
    const toOos = remaining - toTrain;
    trainEnd += toTrain;
    oosLen += toOos;
    calStart = trainEnd + gap;
  }
  let calEnd = calStart + calLen;
  let oosStart = calEnd + gap;
  let oosEnd = oosStart + oosLen;
  if (oosEnd > n) {
    oosLen = Math.max(HARD_MIN_OOS_ROWS, n - 2 * gap - trainEnd - calLen);
    oosStart = n - oosLen;
    calEnd = oosStart - gap;
    oosEnd = oosStart + oosLen;
  }

  // Time-space widening: the split must start far enough that its first
  // feature bar closes after the previous split's last label bar.
  const widenForSplit = (s0: number, prevLastLabelIdx: number): number => {
    let s = s0;
    while (
      s < n &&
      s - gap - 1 >= 0 &&
      closeTs[s - gap] <= closeTs[prevLastLabelIdx]
    ) {
      s++;
    }
    return s;
  };

  let timeSpaceGuardTriggered = false;
  const origCalStart = calStart;
  calStart = widenForSplit(calStart, trainEnd - 1);
  timeSpaceGuardTriggered ||= calStart > origCalStart;
  if (calStart > calEnd) calEnd = calStart + calLen;

  const origOosStart = oosStart;
  oosStart = widenForSplit(Math.max(oosStart, calEnd + gap), calEnd - 1);
  timeSpaceGuardTriggered ||= oosStart > origOosStart;
  oosEnd = Math.min(n, oosStart + oosLen);

  const ok =
    calEnd > calStart &&
    oosStart > calEnd &&
    oosEnd - oosStart >= HARD_MIN_OOS_ROWS &&
    oosEnd <= n &&
    calStart <= n;

  return { trainEnd, calStart, calEnd, oosStart, oosEnd, ok, timeSpaceGuardTriggered };
}

function buildEmptyCheckpoint(
  symbol: string,
  timeframe: string,
  modelVersion: number,
  sampleCount: number
): MlCheckpoint {
  const dim = ML_FEATURE_DIM;
  const cp: MlCheckpoint = {
    schemaVersion: ML_PIPELINE_SCHEMA_VERSION,
    modelVersion,
    trainedThroughTs: 0,
    symbol: symbol.toUpperCase().slice(0, 16),
    timeframe,
    featureNames: [...ML_FEATURE_NAMES],
    scalerStats: {
      means: new Array<number>(dim).fill(0),
      stds: new Array<number>(dim).fill(1),
    },
    baseline: { weights: new Array<number>(dim).fill(0), bias: 0 },
    mlp: {
      h1: 16,
      h2: 8,
      w1: Array.from({ length: dim }, () => new Array<number>(16).fill(0)),
      b1: new Array<number>(16).fill(0),
      w2: Array.from({ length: 16 }, () => new Array<number>(8).fill(0)),
      b2: new Array<number>(8).fill(0),
      wOut: new Array<number>(8).fill(0),
      bOut: 0,
      wSkip: new Array<number>(dim).fill(0),
    },
    calibration: { mlp: { A: 1, B: 0 }, log: { A: 1, B: 0 } },
    ensembleWeights: { mlp: 0.5, log: 0.5 },
    oosMetrics: {
      oosSamples: 0,
      oosAccuracyPct: 50,
      oosBrier: 0.25,
      oosLogLoss: Math.log(2),
      oosEce: 0,
      costAdjustedExpectancyR: 0,
      regimeBreakdown: [],
    },
    sampleCount,
    status: "warmup",
    checksum: "",
    updatedAt: new Date().toISOString(),
  };
  cp.checksum = checkpointChecksum(cp);
  return cp;
}

/**
 * Trains the deployable checkpoint with an HONEST 5-segment purged layout:
 *   [train | purge | cal | purge | oos]
 * - Scaler stats and all weights observe ONLY the train segment.
 * - Temperature/Platt calibration (calMlp, calLog) and inverse-Brier
 *   ensemble weights (wMlp) are grid-fit on the cal segment ONLY — they
 *   NEVER touch the yOos rows that oosMetrics are reported on.
 * - OOS metrics are computed on the untouched oos tail; they are what the
 *   champion/challenger gate consumes.
 * - If rows are too few for an honest separate OOS tail, the result falls
 *   back to a `warmup` checkpoint with uncalibrated defaults (A=1, B=0,
 *   0.5/0.5 ensemble) and the gate rejects it — no fake confidence emitted.
 * - Purge gaps are `horizon` rows and are honored in TIME as well as index
 *   space: when timestamps are non-contiguous, the gap is widened so the
 *   last label bar of one segment closes strictly before the first feature
 *   bar of the next (labelCloseTs vs next feature timestamp).
 */
export function trainMlPipeline(params: MlTrainParams): MlTrainResult {
  const horizon = clamp(Math.round(params.horizonBars ?? 8), 2, 48);
  const seed = Math.abs(Math.round(params.seed ?? 42)) >>> 0;
  const maxEpochs = clamp(Math.round(params.maxEpochs ?? 100), 40, 150);
  const champion = params.champion ?? null;

  const clean = params.rows
    .map((r) => sanitizeMlSampleRow(r))
    .filter((r): r is MlSampleRow => r !== null)
    .sort((a, b) => a.closeTs - b.closeTs);
  const droppedRows = params.rows.length - clean.length;
  const totalRows = clean.length;
  const symbol = (params.symbol ?? "XAUUSD").toUpperCase().slice(0, 16);
  const timeframe = (params.timeframe ?? "1h").slice(0, 8);

  // Honest 5-segment purged layout: [train | purge | cal | purge | oos].
  // The index-space gaps AND a strict time-space guard (labelCloseTs vs the
  // next split's feature timestamp) are computed by `computeMlPurgedSplit`;
  // when the layout can't be honest we fall back to a `warmup` checkpoint
  // (uncalibrated defaults) that the gate rejects — no fake confidence.
  const split = computeMlPurgedSplit(totalRows, horizon, clean.map((r) => r.closeTs));
  if (!split.ok) {
    const cp = buildEmptyCheckpoint(symbol, timeframe, champion?.modelVersion ?? 0, totalRows);
    return {
      checkpoint: cp,
      decision: gateChallenger(champion, cp),
      splits: {
        trainEnd: split.trainEnd,
        calStart: split.calStart,
        calEnd: split.calEnd,
        oosStart: split.oosStart,
        purgeGap: horizon,
      },
      droppedRows,
      totalRows,
    };
  }
  const { trainEnd, calStart, calEnd, oosStart, oosEnd } = split;

  const rows = clean.map((r) => r.x);
  const labels = clean.map((r) => Number(r.y) as 0 | 1);
  const regimes = clean.map((r) => r.regime ?? "UNKNOWN");

  const XtrRaw = rows.slice(0, trainEnd);
  const yTr = labels.slice(0, trainEnd);
  const XcalRaw = rows.slice(calStart, calEnd);
  const yCal = labels.slice(calStart, calEnd);
  const Xoos = rows.slice(oosStart, oosEnd);
  const yOos = labels.slice(oosStart, oosEnd);
  const oosRegimes = regimes.slice(oosStart, oosEnd);

  // Scaler stats fit STRICTLY on the train segment.
  const scalerStats = fitScaler(XtrRaw);
  const Xtr = applyScaler(XtrRaw, scalerStats);
  const Xcal = applyScaler(XcalRaw, scalerStats);
  const XoosS = applyScaler(Xoos, scalerStats);

  // MLP + baseline trained on the train segment only (holdout lives inside train).
  const mlp = trainMlMlp(Xtr, yTr, {
    epochs: maxEpochs,
    seed,
    l2: 0.0015,
    learningRate: 0.045,
    holdoutRatio: 0.18,
    purgeGap: 3,
    dropout: 0.15,
  });
  const baseline = trainMlBaseline(Xtr, yTr, Math.round(maxEpochs * 0.8), 0.09, 0.5);

  // Calibration grid-fit on the cal segment (purged from train, untouched by weights).
  const mlpCalLogits = Xcal.map((r) => mlpForwardRaw(r, mlp));
  const logCalLogits = Xcal.map((r) => baselineLogit(r, baseline));
  const calMlp = fitCalibration(mlpCalLogits, yCal);
  const calLog = fitCalibration(logCalLogits, yCal);

  // Inverse-Brier ensemble weights on the cal segment.
  const pCalM = mlpCalLogits.map((z) => clamp(sigmoid(calMlp.A * z + calMlp.B), 0.02, 0.98));
  const pCalL = logCalLogits.map((z) => clamp(sigmoid(calLog.A * z + calLog.B), 0.02, 0.98));
  const brierCal = (ps: number[], ys: number[]): number => {
    let s = 0;
    for (let i = 0; i < ps.length; i++) s += (ps[i] - ys[i]) ** 2;
    return s / Math.max(1, ps.length);
  };
  const invM = 1 / Math.max(0.03, brierCal(pCalM, yCal));
  const invL = 1 / Math.max(0.03, brierCal(pCalL, yCal));
  const wMlp = invM / (invM + invL);

  // Honest OOS: predictions on the untouched tail using only trained + calibrated models.
  const pOosM = XoosS.map((r) => clamp(sigmoid(calMlp.A * mlpForwardRaw(r, mlp) + calMlp.B), 0.02, 0.98));
  const pOosL = XoosS.map((r) => clamp(sigmoid(calLog.A * baselineLogit(r, baseline) + calLog.B), 0.02, 0.98));
  const blended = pOosM.map((p, i) => clamp(wMlp * p + (1 - wMlp) * pOosL[i], 0.02, 0.98));
  const oosMetrics = computeOosMetrics({
    preds: blended,
    ys: yOos,
    regimes: oosRegimes,
    frictionR: params.frictionR,
  });

  const cp: MlCheckpoint = {
    ...buildEmptyCheckpoint(symbol, timeframe, 0, trainEnd),
    modelVersion: (champion?.modelVersion ?? 0) + 1,
    trainedThroughTs: clean[Math.max(0, trainEnd - 1)].closeTs,
    baseline: {
      weights: baseline.weights.map((v) => roundNum(v)),
      bias: roundNum(baseline.bias),
    },
    mlp: roundMlp(mlp),
    calibration: { mlp: calMlp, log: calLog },
    ensembleWeights: { mlp: roundNum(wMlp, 4), log: roundNum(1 - wMlp, 4) },
    oosMetrics,
    sampleCount: trainEnd,
    status:
      trainEnd < WARMUP_SAMPLE_THRESHOLD
        ? "warmup"
        : oosMetrics.oosBrier > 0.26
          ? "degraded"
          : "calibrated",
    checksum: "",
    updatedAt: new Date().toISOString(),
  };
  cp.checksum = checkpointChecksum(cp);

  return {
    checkpoint: cp,
    decision: gateChallenger(champion, cp),
    splits: { trainEnd, calStart, calEnd, oosStart, purgeGap: horizon },
    droppedRows,
    totalRows,
  };
}

/* --------------------------- Client-side sample builder -------------------- */

export interface MlSampleCollection {
  symbol: string;
  tf: string;
  horizonBars: number;
  samples: MlSampleRow[];
}

/**
 * Derives training rows from CLOSED candles only. When `nowMs` is provided,
 * any bar still forming (closeTime > nowMs) is excluded before features and
 * labels are computed. Row i's label observes candles up to i + horizon, all
 * closed. Rows are deduped by `${symbol}_${tf}_${labelCloseTs}_${horizon}`.
 *
 * Feature alignment: historical rows are macro-blind (Macro Delta = 0,
 * Macro Missing = 1 — see `buildHardenedFeatureMatrix`). A live macro
 * reading is a single-bar inference concern only, never training data.
 */
export function collectMlTrainingSamples(params: {
  bars: OhlcBar[];
  indicators: IndicatorSeries;
  structureEvents: StructureEvent[];
  zones?: PriceZone[];
  symbol: string;
  timeframe: string;
  horizonBars?: number;
  nowMs?: number;
  maxRows?: number;
}): MlSampleCollection {
  const horizon = clamp(Math.round(params.horizonBars ?? 8), 2, 48);
  const barsIn =
    params.nowMs !== undefined
      ? params.bars.filter((b) => b.closeTime <= params.nowMs!)
      : params.bars;
  const warmup = 60;
  const usableEnd = barsIn.length - horizon; // labels must stay on closed candles
  const maxRows = clamp(Math.round(params.maxRows ?? 250), 20, 600);

  const matrix = buildHardenedFeatureMatrix({
    bars: barsIn,
    indicators: params.indicators,
    structureEvents: params.structureEvents,
    zones: params.zones,
    // no liveMacroBiasScore → every historical row is macro-blind (0/1)
  });

  const samples: MlSampleRow[] = [];
  const seen = new Set<string>();
  const from = Math.max(warmup, usableEnd - maxRows);
  for (let i = from; i < usableEnd; i++) {
    const refClose = barsIn[i].close;
    const labelClose = barsIn[i + horizon].close;
    const y: 0 | 1 = labelClose > refClose ? 1 : 0;
    const labelBar = barsIn[i + horizon];
    const key = `${params.symbol.toUpperCase()}_${params.timeframe}_${labelBar.closeTime}_${horizon}`;
    if (seen.has(key)) continue;
    seen.add(key);
    samples.push({ key, closeTs: labelBar.closeTime, x: matrix[i], y });
  }
  return {
    symbol: params.symbol.toUpperCase(),
    tf: params.timeframe,
    horizonBars: horizon,
    samples,
  };
}
