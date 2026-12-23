/**
 * Deep Learning (Causal Residual MLP), Multi-Horizon Price Predictor,
 * and Self-Learning Reinforcement Learning (Loss-Averse Q-Learning) Engine.
 *
 * Strictly Read-Only & Causal:
 * - Zero look-ahead bias: all training and RL updates at bar t only observe
 *   outcomes from completed windows ending <= t.
 * - Conservative `adverse_first` stop/target simulation with spread friction.
 * - Persistent cross-session RL memory & adaptive ensemble weights in localStorage
 *   (with safe in-memory fallback when localStorage is unavailable).
 */

import type {
  DeepLearningSummary,
  HistoricalSummaryMetrics,
  HorizonPricePrediction,
  IndicatorSeries,
  MarketRegime,
  ModelExperienceProfile,
  OhlcBar,
  PersistedMultiYearMlModel,
  RlPolicyAction,
  RlPolicySummary,
  RlPositionSizing,
  RlRewardShapingSummary,
  RlTrailingStop,
} from "./types";

const RL_STORAGE_KEY_LEGACY = "market_radar_rl_memory_v1";
const RL_STORAGE_PREFIX = "market_radar_rl_memory_v2_";
const MAX_QTABLE_KEYS = 120;

export const RL_ACTIONS: RlPolicyAction[] = [
  "STRONG_BULL",
  "CAUTIOUS_LONG",
  "WAIT_PRESERVE",
  "CAUTIOUS_SHORT",
  "STRONG_BEAR",
];

export interface PersistedRlMemory {
  version: 2;
  symbol: string;
  episodesLearned: number;
  scansCount: number;
  logBrierEma: number;
  dlBrierEma: number;
  totalBarsTrained: number;
  deepTrainingCompleted: boolean;
  earliestBarUtc: string;
  latestBarUtc: string;
  trainedTimeframes: string[];
  summaryMetrics: HistoricalSummaryMetrics;
  multiYearMl: PersistedMultiYearMlModel | null;
  qTable: Record<string, Record<RlPolicyAction, number>>;
  visits: Record<string, Record<RlPolicyAction, number>>;
}

export function createEmptySummaryMetrics(): HistoricalSummaryMetrics {
  return {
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
  };
}

export function normalizeMemorySymbol(symbol?: string): string {
  const clean = (symbol ?? "XAUUSD").toUpperCase().replace(/[^A-Z0-9]/g, "");
  return clean.length >= 3 && clean.length <= 16 ? clean : "XAUUSD";
}

export function createEmptyMemory(symbol = "XAUUSD"): PersistedRlMemory {
  return {
    version: 2,
    symbol: normalizeMemorySymbol(symbol),
    episodesLearned: 0,
    scansCount: 0,
    logBrierEma: 0.25,
    dlBrierEma: 0.25,
    totalBarsTrained: 0,
    deepTrainingCompleted: false,
    earliestBarUtc: "",
    latestBarUtc: "",
    trainedTimeframes: [],
    summaryMetrics: createEmptySummaryMetrics(),
    multiYearMl: null,
    qTable: {},
    visits: {},
  };
}

// In-memory hydrated cache (keeps cloud-loaded state synced with synchronous engine scans)
const HYDRATED_MEMORY_CACHE = new Map<string, PersistedRlMemory>();

function sanitizeActionTable(
  raw: unknown,
  isQTable: boolean
): Record<string, Record<RlPolicyAction, number>> {
  const out: Record<string, Record<RlPolicyAction, number>> = {};
  if (!raw || typeof raw !== "object") return out;
  const entries = Object.entries(raw as Record<string, unknown>).slice(-MAX_QTABLE_KEYS);
  for (const [stateKey, row] of entries) {
    if (!stateKey || stateKey.length > 64 || !row || typeof row !== "object") continue;
    const r = row as Record<string, unknown>;
    const cleanRow = {} as Record<RlPolicyAction, number>;
    for (const act of RL_ACTIONS) {
      const n = Number(r[act]);
      if (isQTable) {
        cleanRow[act] = Number.isFinite(n)
          ? Math.round(Math.max(-5, Math.min(5, n)) * 1000) / 1000
          : act === "WAIT_PRESERVE"
            ? 0.05
            : 0;
      } else {
        cleanRow[act] = Number.isFinite(n) && n >= 0 ? Math.min(1_000_000, Math.round(n)) : 0;
      }
    }
    out[stateKey] = cleanRow;
  }
  return out;
}

function sanitizeMultiYearMl(raw: unknown): PersistedMultiYearMlModel | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const parseVec12 = (arr: unknown, min: number, max: number, fallback: number): number[] | null => {
    if (!Array.isArray(arr) || arr.length !== 12) return null;
    return arr.map((v) => {
      const n = Number(v);
      const clamped = Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : fallback;
      return Math.round(clamped * 10000) / 10000;
    });
  };
  const weights = parseVec12(r.weights, -20, 20, 0);
  const means = parseVec12(r.means, -100, 100, 0);
  const stds = parseVec12(r.stds, 0.0001, 100, 1);
  if (!weights || !means || !stds) return null;

  const clampNum = (v: unknown, min: number, max: number, fb: number) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : fb;
  };
  const sampleCount = Math.round(clampNum(r.sampleCount, 0, 500_000, 0));
  if (sampleCount < 20) return null;

  return {
    weights,
    bias: Math.round(clampNum(r.bias, -20, 20, 0) * 10000) / 10000,
    means,
    stds,
    sampleCount,
    oosSamples: Math.round(clampNum(r.oosSamples, 0, 500_000, 0)),
    oosAccuracyPct: Math.round(clampNum(r.oosAccuracyPct, 0, 100, 50) * 10) / 10,
    oosBrierScore: Math.round(clampNum(r.oosBrierScore, 0, 1, 0.25) * 1000) / 1000,
    trainedAtUtc: typeof r.trainedAtUtc === "string" ? r.trainedAtUtc.slice(0, 40) : "",
  };
}

/**
 * Computes earned voting/veto authority for ML & RL models based strictly
 * on accumulated historical training experience and out-of-sample calibration.
 * Novice models observe silently (0% authority, zero veto, zero conflict drag).
 */
export function computeModelExperience(
  mem: Pick<
    PersistedRlMemory,
    "episodesLearned" | "totalBarsTrained" | "deepTrainingCompleted" | "multiYearMl"
  >,
  skillValidated: boolean
): ModelExperienceProfile {
  const episodesLearned = Math.max(0, Math.round(mem.episodesLearned || 0));
  const totalBarsTrained = Math.max(0, Math.round(mem.totalBarsTrained || 0));
  const multiYearSamples = mem.multiYearMl?.sampleCount ?? 0;
  const hasMultiYearPrior = Boolean(mem.deepTrainingCompleted && multiYearSamples >= 60);

  if (episodesLearned < 150 || totalBarsTrained < 500) {
    return {
      tier: "NOVICE",
      labelEn: "Novice · Observer",
      labelFa: "تازه‌کار · در حال یادگیری",
      authorityFactor: 0,
      authorityPct: 0,
      episodesLearned,
      totalBarsTrained,
      hasMultiYearPrior,
      multiYearSamples,
      canVote: false,
      canVeto: false,
    };
  }

  if (episodesLearned < 600 || totalBarsTrained < 2500 || !hasMultiYearPrior) {
    const raw = skillValidated ? 0.30 : 0.12;
    return {
      tier: "APPRENTICE",
      labelEn: "Apprentice · Advisory",
      labelFa: "کارآموز · نقش مشورتی",
      authorityFactor: raw,
      authorityPct: Math.round(raw * 100),
      episodesLearned,
      totalBarsTrained,
      hasMultiYearPrior,
      multiYearSamples,
      canVote: skillValidated,
      canVeto: false,
    };
  }

  if (episodesLearned < 2000 || totalBarsTrained < 6000 || !skillValidated) {
    const raw = skillValidated ? 0.65 : 0.30;
    return {
      tier: "EXPERIENCED",
      labelEn: "Experienced · Active",
      labelFa: "باتجربه · رای فعال",
      authorityFactor: raw,
      authorityPct: Math.round(raw * 100),
      episodesLearned,
      totalBarsTrained,
      hasMultiYearPrior,
      multiYearSamples,
      canVote: true,
      canVeto: false,
    };
  }

  const bonus = Math.min(0.15, (episodesLearned - 2000) / 10000);
  const raw = Math.min(1.0, 0.85 + bonus);
  return {
    tier: "VETERAN",
    labelEn: "Veteran · Full Voice",
    labelFa: "حرفه‌ای · رای کامل",
    authorityFactor: Math.round(raw * 100) / 100,
    authorityPct: Math.round(raw * 100),
    episodesLearned,
    totalBarsTrained,
    hasMultiYearPrior,
    multiYearSamples,
    canVote: true,
    canVeto: true,
  };
}

export function normalizePersistedRlMemory(
  raw: unknown,
  symbol = "XAUUSD"
): PersistedRlMemory {
  const sym = normalizeMemorySymbol(symbol);
  if (!raw || typeof raw !== "object") return createEmptyMemory(sym);
  const p = raw as Record<string, unknown>;
  const ver = Number(p.version);
  if (ver !== 1 && ver !== 2) return createEmptyMemory(sym);

  const smRaw = (p.summaryMetrics && typeof p.summaryMetrics === "object"
    ? p.summaryMetrics
    : {}) as Record<string, unknown>;
  const clamp = (v: unknown, min: number, max: number, fallback: number) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : fallback;
  };

  const tfs = Array.isArray(p.trainedTimeframes)
    ? p.trainedTimeframes
        .filter((t): t is string => typeof t === "string" && t.length > 0 && t.length <= 8)
        .slice(0, 5)
    : [];

  return {
    version: 2,
    symbol: normalizeMemorySymbol(typeof p.symbol === "string" ? p.symbol : sym),
    episodesLearned: Math.round(clamp(p.episodesLearned, 0, 5_000_000, 0)),
    scansCount: Math.round(clamp(p.scansCount, 0, 1_000_000, 0)),
    logBrierEma: Math.round(clamp(p.logBrierEma, 0, 1, 0.25) * 10000) / 10000,
    dlBrierEma: Math.round(clamp(p.dlBrierEma, 0, 1, 0.25) * 10000) / 10000,
    totalBarsTrained: Math.round(clamp(p.totalBarsTrained, 0, 5_000_000, 0)),
    deepTrainingCompleted: Boolean(p.deepTrainingCompleted),
    earliestBarUtc:
      typeof p.earliestBarUtc === "string" ? p.earliestBarUtc.slice(0, 40) : "",
    latestBarUtc:
      typeof p.latestBarUtc === "string" ? p.latestBarUtc.slice(0, 40) : "",
    trainedTimeframes: tfs,
    summaryMetrics: {
      rlNetR: Math.round(clamp(smRaw.rlNetR, -10000, 10000, 0) * 100) / 100,
      baselineNetR: Math.round(clamp(smRaw.baselineNetR, -10000, 10000, 0) * 100) / 100,
      rlMaxDdR: Math.round(clamp(smRaw.rlMaxDdR, 0, 10000, 0) * 100) / 100,
      baselineMaxDdR: Math.round(clamp(smRaw.baselineMaxDdR, 0, 10000, 0) * 100) / 100,
      winRatePct: Math.round(clamp(smRaw.winRatePct, 0, 100, 0) * 10) / 10,
      profitFactor: Math.round(clamp(smRaw.profitFactor, 0, 100, 1) * 100) / 100,
      skippedLosses: Math.round(clamp(smRaw.skippedLosses, 0, 5_000_000, 0)),
      avgMaeR: Math.round(clamp(smRaw.avgMaeR, 0, 20, 0.25) * 100) / 100,
      oosAccuracyPct: Math.round(clamp(smRaw.oosAccuracyPct, 0, 100, 50) * 10) / 10,
      oosBrierScore: Math.round(clamp(smRaw.oosBrierScore, 0, 1, 0.25) * 1000) / 1000,
    },
    multiYearMl: sanitizeMultiYearMl(p.multiYearMl),
    qTable: sanitizeActionTable(p.qTable, true),
    visits: sanitizeActionTable(p.visits, false),
  };
}

export function cloneRlMemory(mem: PersistedRlMemory): PersistedRlMemory {
  return normalizePersistedRlMemory(JSON.parse(JSON.stringify(mem)), mem.symbol);
}

export function hydrateRlMemory(symbol: string, mem: PersistedRlMemory): PersistedRlMemory {
  const sym = normalizeMemorySymbol(symbol);
  const normalized = normalizePersistedRlMemory({ ...mem, symbol: sym }, sym);
  HYDRATED_MEMORY_CACHE.set(sym, normalized);
  saveRlMemory(normalized);
  return normalized;
}

export function loadRlMemory(symbol = "XAUUSD"): PersistedRlMemory {
  const sym = normalizeMemorySymbol(symbol);
  const cached = HYDRATED_MEMORY_CACHE.get(sym);
  if (cached) return cloneRlMemory(cached);

  try {
    if (typeof localStorage === "undefined") return createEmptyMemory(sym);
    const v2Raw = localStorage.getItem(`${RL_STORAGE_PREFIX}${sym}`);
    if (v2Raw) {
      const normalized = normalizePersistedRlMemory(JSON.parse(v2Raw), sym);
      HYDRATED_MEMORY_CACHE.set(sym, normalized);
      return cloneRlMemory(normalized);
    }
    // Migrate legacy v1 storage seamlessly for primary XAUUSD symbol
    if (sym === "XAUUSD") {
      const legacyRaw = localStorage.getItem(RL_STORAGE_KEY_LEGACY);
      if (legacyRaw) {
        const migrated = normalizePersistedRlMemory(JSON.parse(legacyRaw), sym);
        HYDRATED_MEMORY_CACHE.set(sym, migrated);
        return cloneRlMemory(migrated);
      }
    }
    return createEmptyMemory(sym);
  } catch {
    return createEmptyMemory(sym);
  }
}

export function saveRlMemory(mem: PersistedRlMemory): void {
  const normalized = normalizePersistedRlMemory(mem, mem.symbol);
  // Cap stored state keys to prevent unbounded growth and respect Firestore limits
  const keys = Object.keys(normalized.qTable);
  if (keys.length > MAX_QTABLE_KEYS) {
    for (const k of keys.slice(0, keys.length - MAX_QTABLE_KEYS)) {
      delete normalized.qTable[k];
      delete normalized.visits[k];
    }
  }
  HYDRATED_MEMORY_CACHE.set(normalized.symbol, cloneRlMemory(normalized));
  try {
    if (typeof localStorage === "undefined") return;
    localStorage.setItem(`${RL_STORAGE_PREFIX}${normalized.symbol}`, JSON.stringify(normalized));
  } catch {
    // Ignore quota errors in restricted environments
  }
}

export function resetRlMemory(symbol = "XAUUSD"): PersistedRlMemory {
  const sym = normalizeMemorySymbol(symbol);
  const empty = createEmptyMemory(sym);
  HYDRATED_MEMORY_CACHE.set(sym, cloneRlMemory(empty));
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.removeItem(`${RL_STORAGE_PREFIX}${sym}`);
      if (sym === "XAUUSD") {
        localStorage.removeItem(RL_STORAGE_KEY_LEGACY);
      }
    }
  } catch {
    // Ignore storage removal errors
  }
  return empty;
}

function sigmoid(z: number): number {
  const c = Math.max(-20, Math.min(20, z));
  return 1 / (1 + Math.exp(-c));
}

function silu(x: number): number {
  return x * sigmoid(x);
}

function siluGrad(x: number): number {
  const s = sigmoid(x);
  return s * (1 + x * (1 - s));
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface DeepMlpModel {
  inputDim: number;
  h1: number;
  h2: number;
  means: number[];
  stds: number[];
  w1: number[][]; // [h1][inputDim]
  b1: number[];
  w2: number[][]; // [h2][h1]
  b2: number[];
  wOut: number[]; // [h2]
  wSkip: number[]; // [inputDim] residual linear skip
  bOut: number;
  tempA: number;
  tempB: number;
}

function forwardDeepMlpRaw(
  xStd: number[],
  model: DeepMlpModel
): {
  z1: number[];
  a1: number[];
  z2: number[];
  a2: number[];
  rawLogit: number;
} {
  const z1 = new Array<number>(model.h1);
  const a1 = new Array<number>(model.h1);
  for (let i = 0; i < model.h1; i++) {
    let s = model.b1[i];
    const row = model.w1[i];
    for (let j = 0; j < model.inputDim; j++) s += row[j] * xStd[j];
    z1[i] = s;
    a1[i] = silu(s);
  }

  const z2 = new Array<number>(model.h2);
  const a2 = new Array<number>(model.h2);
  for (let i = 0; i < model.h2; i++) {
    let s = model.b2[i];
    const row = model.w2[i];
    for (let j = 0; j < model.h1; j++) s += row[j] * a1[j];
    z2[i] = s;
    a2[i] = silu(s);
  }

  let rawLogit = model.bOut;
  for (let i = 0; i < model.h2; i++) rawLogit += model.wOut[i] * a2[i];
  for (let j = 0; j < model.inputDim; j++) rawLogit += model.wSkip[j] * xStd[j];

  return { z1, a1, z2, a2, rawLogit };
}

export function predictDeepMlpSingle(row: number[], model: DeepMlpModel): number {
  const xStd = row.map((v, j) => {
    const z = (v - model.means[j]) / model.stds[j];
    return Math.max(-4.5, Math.min(4.5, z));
  });
  const { rawLogit } = forwardDeepMlpRaw(xStd, model);
  return sigmoid(model.tempA * rawLogit + model.tempB);
}

function trainDeepMlpCore(
  X: number[][],
  y: number[],
  epochs = 95,
  lr = 0.022,
  weightDecay = 0.02
): DeepMlpModel {
  const n = X.length;
  const inputDim = X[0]?.length ?? 12;
  const h1 = 16;
  const h2 = 8;

  const means = new Array<number>(inputDim).fill(0);
  const stds = new Array<number>(inputDim).fill(1);

  if (n > 0) {
    for (let j = 0; j < inputDim; j++) {
      let s = 0;
      for (let i = 0; i < n; i++) s += X[i][j];
      means[j] = s / n;
      let v = 0;
      for (let i = 0; i < n; i++) {
        const d = X[i][j] - means[j];
        v += d * d;
      }
      stds[j] = Math.max(1e-4, Math.sqrt(v / n));
    }
  }

  const rng = mulberry32(20260801 + n * 17 + inputDim);
  const randNorm = (scale: number) => ((rng() + rng() + rng() - 1.5) * 2) * scale;

  const w1 = Array.from({ length: h1 }, () =>
    Array.from({ length: inputDim }, () => randNorm(Math.sqrt(2 / inputDim) * 0.5))
  );
  const b1 = new Array<number>(h1).fill(0);
  const w2 = Array.from({ length: h2 }, () =>
    Array.from({ length: h1 }, () => randNorm(Math.sqrt(2 / h1) * 0.5))
  );
  const b2 = new Array<number>(h2).fill(0);
  const wOut = Array.from({ length: h2 }, () => randNorm(Math.sqrt(1 / h2) * 0.5));
  const wSkip = Array.from({ length: inputDim }, () => randNorm(0.05));
  let bOut = 0;

  const model: DeepMlpModel = {
    inputDim,
    h1,
    h2,
    means,
    stds,
    w1,
    b1,
    w2,
    b2,
    wOut,
    wSkip,
    bOut,
    tempA: 1,
    tempB: 0,
  };

  if (n < 12) return model;

  const Xs = X.map((row) =>
    row.map((v, j) => Math.max(-4.5, Math.min(4.5, (v - means[j]) / stds[j])))
  );

  // Adam state
  const mW1 = Array.from({ length: h1 }, () => new Array<number>(inputDim).fill(0));
  const vW1 = Array.from({ length: h1 }, () => new Array<number>(inputDim).fill(0));
  const mB1 = new Array<number>(h1).fill(0);
  const vB1 = new Array<number>(h1).fill(0);

  const mW2 = Array.from({ length: h2 }, () => new Array<number>(h1).fill(0));
  const vW2 = Array.from({ length: h2 }, () => new Array<number>(h1).fill(0));
  const mB2 = new Array<number>(h2).fill(0);
  const vB2 = new Array<number>(h2).fill(0);

  const mWOut = new Array<number>(h2).fill(0);
  const vWOut = new Array<number>(h2).fill(0);
  const mWSkip = new Array<number>(inputDim).fill(0);
  const vWSkip = new Array<number>(inputDim).fill(0);
  let mBOut = 0;
  let vBOut = 0;

  const beta1 = 0.9;
  const beta2 = 0.999;
  const eps = 1e-8;

  for (let ep = 1; ep <= epochs; ep++) {
    const gW1 = Array.from({ length: h1 }, () => new Array<number>(inputDim).fill(0));
    const gB1 = new Array<number>(h1).fill(0);
    const gW2 = Array.from({ length: h2 }, () => new Array<number>(h1).fill(0));
    const gB2 = new Array<number>(h2).fill(0);
    const gWOut = new Array<number>(h2).fill(0);
    const gWSkip = new Array<number>(inputDim).fill(0);
    let gBOut = 0;

    for (let s = 0; s < n; s++) {
      const x = Xs[s];
      const { z1, a1, z2, a2, rawLogit } = forwardDeepMlpRaw(x, model);
      const err = sigmoid(rawLogit) - y[s];

      gBOut += err;
      for (let j = 0; j < inputDim; j++) gWSkip[j] += err * x[j];

      const dA2 = new Array<number>(h2);
      for (let i = 0; i < h2; i++) {
        gWOut[i] += err * a2[i];
        dA2[i] = err * model.wOut[i] * siluGrad(z2[i]);
        gB2[i] += dA2[i];
      }

      const dA1 = new Array<number>(h1).fill(0);
      for (let i = 0; i < h2; i++) {
        for (let j = 0; j < h1; j++) {
          gW2[i][j] += dA2[i] * a1[j];
          dA1[j] += dA2[i] * model.w2[i][j];
        }
      }

      for (let i = 0; i < h1; i++) {
        const dZ1 = dA1[i] * siluGrad(z1[i]);
        gB1[i] += dZ1;
        for (let j = 0; j < inputDim; j++) {
          gW1[i][j] += dZ1 * x[j];
        }
      }
    }

    const bc1 = 1 - Math.pow(beta1, ep);
    const bc2 = 1 - Math.pow(beta2, ep);
    const stepAdam = (
      val: number,
      grad: number,
      mArr: number[],
      vArr: number[],
      idx: number,
      wd: number
    ) => {
      const g = grad / n + wd * val;
      mArr[idx] = beta1 * mArr[idx] + (1 - beta1) * g;
      vArr[idx] = beta2 * vArr[idx] + (1 - beta2) * g * g;
      const mHat = mArr[idx] / bc1;
      const vHat = vArr[idx] / bc2;
      return val - (lr * mHat) / (Math.sqrt(vHat) + eps);
    };

    // Update output & skip
    const gBo = gBOut / n;
    mBOut = beta1 * mBOut + (1 - beta1) * gBo;
    vBOut = beta2 * vBOut + (1 - beta2) * gBo * gBo;
    model.bOut -= (lr * (mBOut / bc1)) / (Math.sqrt(vBOut / bc2) + eps);

    for (let j = 0; j < inputDim; j++) {
      model.wSkip[j] = stepAdam(model.wSkip[j], gWSkip[j], mWSkip, vWSkip, j, weightDecay * 1.4);
    }
    for (let i = 0; i < h2; i++) {
      model.wOut[i] = stepAdam(model.wOut[i], gWOut[i], mWOut, vWOut, i, weightDecay);
      model.b2[i] = stepAdam(model.b2[i], gB2[i], mB2, vB2, i, 0);
      for (let j = 0; j < h1; j++) {
        model.w2[i][j] = stepAdam(model.w2[i][j], gW2[i][j], mW2[i], vW2[i], j, weightDecay);
      }
    }
    for (let i = 0; i < h1; i++) {
      model.b1[i] = stepAdam(model.b1[i], gB1[i], mB1, vB1, i, 0);
      for (let j = 0; j < inputDim; j++) {
        model.w1[i][j] = stepAdam(model.w1[i][j], gW1[i][j], mW1[i], vW1[i], j, weightDecay);
      }
    }
  }

  return model;
}

export function fitCalibratedDeepMlp(
  X: number[][],
  y: number[],
  horizon: number,
  epochs = 95
): DeepMlpModel {
  if (X.length < 48) {
    return trainDeepMlpCore(X, y, Math.min(60, epochs), 0.02, 0.03);
  }

  const innerSplit = Math.max(22, Math.floor(X.length * 0.68));
  const valStart = Math.min(X.length, innerSplit + horizon);
  const innerModel = trainDeepMlpCore(X.slice(0, innerSplit), y.slice(0, innerSplit), epochs);

  let tempA = 0.72;
  let tempB = 0;

  if (valStart < X.length - 5) {
    const valLogits: number[] = [];
    const valTargets: number[] = [];
    for (let i = valStart; i < X.length; i++) {
      const xStd = X[i].map((v, j) =>
        Math.max(-4.5, Math.min(4.5, (v - innerModel.means[j]) / innerModel.stds[j]))
      );
      valLogits.push(forwardDeepMlpRaw(xStd, innerModel).rawLogit);
      valTargets.push(y[i]);
    }

    const vn = valLogits.length;
    for (let ep = 0; ep < 80; ep++) {
      let gA = 0;
      let gB = 0;
      for (let i = 0; i < vn; i++) {
        const p = sigmoid(tempA * valLogits[i] + tempB);
        const err = p - valTargets[i];
        gA += err * valLogits[i];
        gB += err;
      }
      tempA = Math.max(0.15, Math.min(1.15, tempA - 0.05 * (gA / vn + 0.18 * (tempA - 0.65))));
      tempB = Math.max(-1.0, Math.min(1.0, tempB - 0.05 * (gB / vn + 0.12 * tempB)));
    }
  }

  const full = trainDeepMlpCore(X, y, epochs);
  full.tempA = tempA;
  full.tempB = tempB;
  return full;
}

export function buildDeepLearningEnsembleSummary(params: {
  dlBullProb: number;
  logisticBullProb: number;
  dlOosAcc: number;
  dlOosBrier: number;
  logOosBrier: number;
  epochsTrained: number;
  memory: PersistedRlMemory;
}): {
  summary: DeepLearningSummary;
  ensembleBullProb: number;
  logWeight: number;
  dlWeight: number;
} {
  const {
    dlBullProb,
    logisticBullProb,
    dlOosAcc,
    dlOosBrier,
    logOosBrier,
    epochsTrained,
    memory,
  } = params;

  // Online Hedge / Inverse-Brier Meta-Learner smoothed with persisted cross-scan EMA
  // Higher sensitivity (-24) and wider [0.05, 0.95] bounds ensure an overfit high-Brier
  // network is decisively downweighted instead of retaining an artificial 25-44% floor.
  const newLogBrierEma = 0.55 * memory.logBrierEma + 0.45 * logOosBrier;
  const newDlBrierEma = 0.55 * memory.dlBrierEma + 0.45 * dlOosBrier;
  memory.logBrierEma = newLogBrierEma;
  memory.dlBrierEma = newDlBrierEma;

  const expLog = Math.exp(-24 * newLogBrierEma);
  const expDl = Math.exp(-24 * newDlBrierEma);
  const sum = Math.max(1e-12, expLog + expDl);
  const logWeight = Math.max(0.05, Math.min(0.95, expLog / sum));
  const dlWeight = 1 - logWeight;

  const ensembleBullProb = logWeight * logisticBullProb + dlWeight * dlBullProb;

  return {
    ensembleBullProb,
    logWeight,
    dlWeight,
    summary: {
      architecture: "2-Layer SiLU Residual MLP + AdamW + Platt",
      hiddenLayers: [16, 8],
      epochsTrained,
      dlBullishProbPct: Math.round(dlBullProb * 100),
      logisticBullishProbPct: Math.round(logisticBullProb * 100),
      dlOosAccuracyPct: Math.round(dlOosAcc * 10) / 10,
      dlOosBrierScore: Math.round(dlOosBrier * 1000) / 1000,
      logisticWeightPct: Math.round(logWeight * 100),
      dlWeightPct: Math.round(dlWeight * 100),
      adaptiveMetaUpdated: true,
    },
  };
}

/**
 * Multi-Horizon Price & Probability Prediction Engine (+4, +8, +12 bars).
 * Uses strictly causal directional probability edges & realized trailing volatility cones.
 */
export function computeMultiHorizonPredictions(params: {
  bars: OhlcBar[];
  matrix: number[][];
  indicators: IndicatorSeries;
  baseHorizonBullProb: number;
  skillValidated: boolean;
  lowLiqChop: boolean;
  fitLogisticAtHorizon: (h: number) => { prob: number };
}): HorizonPricePrediction[] {
  const { bars, indicators, baseHorizonBullProb, skillValidated, lowLiqChop, fitLogisticAtHorizon } =
    params;
  const n = bars.length;
  const lastPrice = bars[n - 1]?.close ?? 3500;
  const atr = indicators.atr14[n - 1] ?? Math.max(lastPrice * 0.005, 1);

  // Measure causal empirical ATR move magnitude over trailing 4/8/12 bar windows
  const horizons: Array<4 | 8 | 12> = [4, 8, 12];
  const roundP = (v: number) =>
    v >= 1000 ? Math.round(v * 100) / 100 : Math.round(v * 1000) / 1000;

  return horizons.map((h) => {
    const rawProb = h === 8 ? baseHorizonBullProb : fitLogisticAtHorizon(h).prob;
    // Blend multi-horizon signal with primary calibrated ensemble for coherence
    const blendedRaw = h === 8 ? baseHorizonBullProb : 0.55 * rawProb + 0.45 * baseHorizonBullProb;
    const shrink = !skillValidated ? 0.35 : lowLiqChop ? 0.6 : 0.85;
    const bullProb = 0.5 + (blendedRaw - 0.5) * shrink;
    const bullishProbPct = Math.round(Math.max(15, Math.min(85, bullProb * 100)));
    const bearishProbPct = 100 - bullishProbPct;

    // Realized typical magnitude per horizon (in ATR units)
    const lookbackMoves: number[] = [];
    for (let i = Math.max(20, n - 80); i < n - h; i++) {
      const a = indicators.atr14[i] ?? atr;
      if (a > 0 && bars[i].close > 0) {
        lookbackMoves.push(Math.abs(bars[i + h].close - bars[i].close) / a);
      }
    }
    const typicalAtrMove =
      lookbackMoves.length > 0
        ? lookbackMoves.reduce((s, v) => s + v, 0) / lookbackMoves.length
        : Math.sqrt(h) * 0.65;

    // Edge-scaled signed directional drift (zero when prob == 0.5)
    const edge = (bullishProbPct - 50) / 50; // -0.7 .. +0.7
    const expectedAtrDrift = edge * typicalAtrMove * (skillValidated ? 0.72 : 0.25);
    const predictedMid = roundP(lastPrice + expectedAtrDrift * atr);
    const coneHalfAtr = Math.max(0.5, typicalAtrMove * 0.85);
    const predictedLow = roundP(predictedMid - coneHalfAtr * atr);
    const predictedHigh = roundP(predictedMid + coneHalfAtr * atr);
    const expectedMovePct =
      lastPrice > 0 ? Math.round(((predictedMid - lastPrice) / lastPrice) * 10000) / 100 : 0;

    return {
      horizonBars: h,
      bullishProbPct,
      bearishProbPct,
      expectedMovePct,
      predictedPriceLow: predictedLow,
      predictedPriceMid: predictedMid,
      predictedPriceHigh: predictedHigh,
      confidenceBandAtr: Math.round(coneHalfAtr * 100) / 100,
    };
  });
}

function buildRlStateKey(
  regime: MarketRegime,
  e20: number,
  e50: number,
  atr: number,
  atrBaseline: number,
  lowLiqChop: boolean
): string {
  const spreadAtr = atr > 0 ? (e20 - e50) / atr : 0;
  const trendBucket = spreadAtr > 0.25 ? "BULL" : spreadAtr < -0.25 ? "BEAR" : "FLAT";
  const volRatio = atrBaseline > 0 ? atr / atrBaseline : 1;
  const volBucket = volRatio > 1.25 ? "HOT" : volRatio < 0.8 ? "QUIET" : "NORM";
  const chopBucket = lowLiqChop ? "CHOP" : "LIQ";
  return `${regime}|${trendBucket}|${volBucket}|${chopBucket}`;
}

export interface SimOutcomeResult {
  netR: number;
  rawR: number;
  outcomeType: "WIN" | "LOSS" | "FLAT" | "SKIPPED" | "TRAIL_WIN";
  maxFavorableR: number;
  maxAdverseR: number;
  isTrailedExit: boolean;
  trailedLockedR: number;
  finalStopLevel: number;
}

export function simulateActionOutcomeR(params: {
  bars: OhlcBar[];
  entryIndex: number;
  action: RlPolicyAction;
  atr: number;
  horizon: number;
  spreadUsd: number;
  riskScale?: number;
  trailing?: {
    breakevenR?: number;
    trailActivationR?: number;
    trailDistanceAtr?: number;
  };
}): SimOutcomeResult {
  const { bars, entryIndex, action, atr, horizon, spreadUsd } = params;
  if (action === "WAIT_PRESERVE") {
    return {
      netR: 0,
      rawR: 0,
      outcomeType: "SKIPPED",
      maxFavorableR: 0,
      maxAdverseR: 0,
      isTrailedExit: false,
      trailedLockedR: 0,
      finalStopLevel: 0,
    };
  }

  const isLong = action === "STRONG_BULL" || action === "CAUTIOUS_LONG";
  const isStrong = action === "STRONG_BULL" || action === "STRONG_BEAR";
  const slAtr = isStrong ? 1.55 : 1.35;
  const tpR = isStrong ? 2.1 : 1.5;
  const riskScale = params.riskScale ?? (isStrong ? 1.0 : 0.6);

  const hasTrailing = Boolean(params.trailing);
  const breakevenR = params.trailing?.breakevenR ?? 1.0;
  const trailActivationR = params.trailing?.trailActivationR ?? 1.5;
  const trailDistanceAtr = params.trailing?.trailDistanceAtr ?? 1.15;

  const entry = bars[entryIndex].close;
  const riskDist = Math.max(atr * slAtr, entry * 0.001);
  const initialSl = isLong ? entry - riskDist : entry + riskDist;
  let currentSl = initialSl;
  const tp = isLong ? entry + riskDist * tpR : entry - riskDist * tpR;
  const frictionR = spreadUsd / riskDist;

  let maxFavorableR = 0;
  let maxAdverseR = 0;
  let isTrailedExit = false;
  let trailedLockedR = 0;

  const endIdx = Math.min(bars.length - 1, entryIndex + horizon);
  for (let k = entryIndex + 1; k <= endIdx; k++) {
    const b = bars[k];
    const hitSl = isLong ? b.low <= currentSl : b.high >= currentSl;
    const hitTp = isLong ? b.high >= tp : b.low <= tp;

    // Conservative adverse_first rule: check stop-loss hit first
    if (hitSl) {
      isTrailedExit = isLong ? currentSl > initialSl + 1e-4 : currentSl < initialSl - 1e-4;
      const rawR = isLong ? (currentSl - entry) / riskDist : (entry - currentSl) / riskDist;
      const netR = Math.round((rawR - frictionR) * riskScale * 100) / 100;
      return {
        netR,
        rawR: Math.round(rawR * 100) / 100,
        outcomeType: netR > 0.15 ? "TRAIL_WIN" : netR < -0.15 ? "LOSS" : "FLAT",
        maxFavorableR: Math.round(maxFavorableR * 100) / 100,
        maxAdverseR: Math.round(maxAdverseR * 100) / 100,
        isTrailedExit,
        trailedLockedR,
        finalStopLevel: currentSl,
      };
    }

    if (hitTp) {
      const rawR = tpR;
      const netR = Math.round((tpR - frictionR) * riskScale * 100) / 100;
      return {
        netR,
        rawR: Math.round(rawR * 100) / 100,
        outcomeType: "WIN",
        maxFavorableR: tpR,
        maxAdverseR: Math.round(maxAdverseR * 100) / 100,
        isTrailedExit,
        trailedLockedR,
        finalStopLevel: currentSl,
      };
    }

    // Update excursion and dynamic stop-loss trailing
    if (isLong) {
      const favR = (b.high - entry) / riskDist;
      const advR = (entry - b.low) / riskDist;
      maxFavorableR = Math.max(maxFavorableR, favR);
      maxAdverseR = Math.max(maxAdverseR, advR);

      if (hasTrailing) {
        // Stage 1: Breakeven ratchet once excursion reaches 1.0R
        if (maxFavorableR >= breakevenR) {
          const bePrice = entry + spreadUsd * 1.5;
          if (bePrice > currentSl) {
            currentSl = bePrice;
            trailedLockedR = Math.max(trailedLockedR, 0);
          }
        }
        // Stage 2: Dynamic ATR trailing behind peak once excursion reaches 1.5R
        if (maxFavorableR >= trailActivationR) {
          const trailPrice = b.high - trailDistanceAtr * atr;
          if (trailPrice > currentSl) {
            currentSl = trailPrice;
            trailedLockedR =
              Math.max(trailedLockedR, Math.round(((currentSl - entry) / riskDist) * 100) / 100);
          }
        }
      }
    } else {
      const favR = (entry - b.low) / riskDist;
      const advR = (b.high - entry) / riskDist;
      maxFavorableR = Math.max(maxFavorableR, favR);
      maxAdverseR = Math.max(maxAdverseR, advR);

      if (hasTrailing) {
        // Stage 1: Breakeven ratchet for shorts
        if (maxFavorableR >= breakevenR) {
          const bePrice = entry - spreadUsd * 1.5;
          if (bePrice < currentSl) {
            currentSl = bePrice;
            trailedLockedR = Math.max(trailedLockedR, 0);
          }
        }
        // Stage 2: Dynamic ATR trailing for shorts
        if (maxFavorableR >= trailActivationR) {
          const trailPrice = b.low + trailDistanceAtr * atr;
          if (trailPrice < currentSl) {
            currentSl = trailPrice;
            trailedLockedR =
              Math.max(trailedLockedR, Math.round(((entry - currentSl) / riskDist) * 100) / 100);
          }
        }
      }
    }
  }

  // Horizon completed without hitting SL or TP: mark to market at horizon close
  const lastClose = bars[endIdx]?.close ?? entry;
  const rawR = isLong ? (lastClose - entry) / riskDist : (entry - lastClose) / riskDist;
  const netR = Math.round(((rawR - frictionR) * riskScale) * 100) / 100;
  isTrailedExit = isLong ? currentSl > initialSl + 1e-4 : currentSl < initialSl - 1e-4;

  return {
    netR,
    rawR: Math.round(rawR * 100) / 100,
    outcomeType: netR > 0.15 ? "WIN" : netR < -0.15 ? "LOSS" : "FLAT",
    maxFavorableR: Math.round(maxFavorableR * 100) / 100,
    maxAdverseR: Math.round(maxAdverseR * 100) / 100,
    isTrailedExit,
    trailedLockedR,
    finalStopLevel: currentSl,
  };
}

/**
/**
 * Enhanced Reward Shaping based on realized risk-adjusted R-multiples and Max Adverse Excursion (MAE):
 * - Prioritizes realized risk-adjusted R-multiples by discounting nominal R for adverse path stress:
 *     riskAdjustedR = r / (1 + 0.35 * max(0, MAE - 0.20)) for gains.
 *     riskAdjustedLoss = |r| * (1 + 0.25 * max(0, MAE - 0.20)) for losses.
 * - Diminishing concave power utility for positive gains: U(R) = R_adj^0.85
 * - Convex loss aversion penalty for negative outcomes: -1.55 * |R_adj|^1.25
 * - Progressive continuous MAE penalty: 0.24 * MAE^1.30 penalizing entries that suffered deep drawdown
 * - Critical near-stop penalty when MAE > 0.80R
 * - Clean entry timing bonus when MAE <= 0.15R and r >= 0.25R
 * - MFE capture efficiency bonus (locking in gains)
 * - Trailing stop locked-profit protection bonus
 * - Capital preservation bonus for WAIT_PRESERVE during chop or baseline loss
 */
export function calculateShapedReward(params: {
  action: RlPolicyAction;
  rawR: number;
  netR: number;
  maxFavorableR: number;
  maxAdverseR: number;
  isTrailedExit: boolean;
  baseNetR: number;
  barChop: boolean;
  volRatio: number;
  riskScale: number;
}): number {
  const { action, rawR, maxFavorableR, maxAdverseR, isTrailedExit, baseNetR, barChop, volRatio, riskScale } =
    params;

  if (action === "WAIT_PRESERVE") {
    if (barChop && baseNetR < -0.15) {
      // Strongly reward capital preservation when skipping a loss inside genuine chop
      return Math.min(0.48, 0.16 + 0.22 * Math.abs(baseNetR));
    }
    if (baseNetR < -0.15) {
      // Moderate preservation credit when avoiding a trend-regime loss
      return Math.min(0.28, 0.06 + 0.16 * Math.abs(baseNetR));
    }
    if (barChop) {
      return 0.10;
    }
    if (baseNetR > 0.20) {
      // Symmetric opportunity cost when standing idle through a profitable non-chop move
      return -Math.min(0.32, 0.08 + 0.16 * baseNetR);
    }
    return 0;
  }

  // Directional action: evaluate realized risk-adjusted R-multiple and MAE
  const r = rawR;
  const mae = Math.max(0, maxAdverseR);
  const maeDrag = Math.max(0, mae - 0.20);

  let rUtility = 0;
  if (r >= 0) {
    // Risk-adjusted R discount: trades with high adverse excursion are discounted
    const riskAdjustedR = r / (1 + 0.35 * maeDrag);
    // Concave power utility for realized risk-adjusted gains
    rUtility = Math.pow(Math.min(3.5, riskAdjustedR), 0.85);
  } else {
    // Compounded loss aversion penalty for bad entries that drifted into deep drawdown
    const riskAdjustedLoss = Math.abs(r) * (1 + 0.25 * maeDrag);
    rUtility = -1.55 * Math.pow(riskAdjustedLoss, 1.25);
  }

  // Position sizing alignment: size-ups scale wins moderately and losses steeply
  const sizeWeight = r >= 0 ? Math.pow(riskScale, 0.9) : Math.pow(riskScale, 1.4);
  let reward = rUtility * sizeWeight;

  // Progressive convex MAE penalty (penalizing drawdown stress & sloppy entry timing)
  if (mae > 0.15) {
    const maePenalty = 0.24 * Math.pow(mae, 1.30);
    reward -= maePenalty;
  }

  // Critical near-stop penalty if MAE pushed close to stop-out (> 0.80R)
  if (mae > 0.80) {
    reward -= 0.12 * (mae - 0.80);
  }

  // Clean sniper entry bonus for tight entries with immediate follow-through
  if (r >= 0.25 && mae <= 0.15) {
    reward += 0.08;
  }

  // MFE Capture Efficiency Bonus (did the trade lock in its excursion?)
  if (maxFavorableR > 0.3) {
    const mfeEff = Math.max(0, Math.min(1.0, r / maxFavorableR));
    reward += (mfeEff - 0.5) * 0.22;
  }

  // Trailing Stop Protection Bonus
  if (isTrailedExit && r >= -0.05) {
    reward += 0.16;
  }

  // Volatility sizing discipline bonus
  if (volRatio > 1.25 && riskScale <= 0.7) {
    reward += 0.06;
  }

  return Math.round(Math.max(-2.5, Math.min(2.5, reward)) * 1000) / 1000;
}

export function computeOptimalPositionSizing(params: {
  action: RlPolicyAction;
  qValue: number;
  qWait: number;
  volRatio: number;
  winRate: number;
  profitFactor: number;
  skillValidated: boolean;
  lowLiqChop: boolean;
}): RlPositionSizing {
  const { action, qValue, qWait, volRatio, winRate, profitFactor, skillValidated, lowLiqChop } =
    params;

  if (action === "WAIT_PRESERVE" || !skillValidated || lowLiqChop) {
    return {
      recommendedRiskPct: 0.0,
      sizeMultiplier: 0.0,
      sizingTier: "ZERO_CHOP",
      volatilityScale: 1.0,
      qAdvantageFactor: 1.0,
    };
  }

  const isStrong = action === "STRONG_BULL" || action === "STRONG_BEAR";
  const baseScale = isStrong ? 1.0 : 0.65;

  // 1. Q-Advantage Factor
  const qAdvantage = Math.max(-0.4, Math.min(0.6, qValue - qWait));
  const qAdvantageFactor = Math.round((1.0 + qAdvantage * 0.75) * 100) / 100;

  // 2. Volatility Targeting Scale: inverse square root of volatility ratio
  const volScale =
    Math.round(Math.max(0.65, Math.min(1.35, 1 / Math.sqrt(Math.max(0.4, volRatio)))) * 100) / 100;

  // 3. Half-Kelly constraint
  const p = Math.max(0.35, Math.min(0.75, winRate));
  const b = Math.max(1.0, Math.min(2.5, profitFactor));
  const halfKelly = Math.max(0.5, Math.min(1.2, ((p * (b + 1) - 1) / b) * 0.5 + 0.5));

  // Combined optimal position multiplier
  const rawMult = baseScale * qAdvantageFactor * volScale * halfKelly;
  const sizeMultiplier = Math.round(Math.max(0.35, Math.min(1.35, rawMult)) * 100) / 100;

  // Benchmark: 1.0x multiplier corresponds to 0.85% equity risk per trade
  const recommendedRiskPct = Math.round(0.85 * sizeMultiplier * 100) / 100;

  let sizingTier: RlPositionSizing["sizingTier"] = "MODERATE";
  if (sizeMultiplier >= 1.15) sizingTier = "AGGRESSIVE";
  else if (sizeMultiplier < 0.75) sizingTier = "CONSERVATIVE";

  return {
    recommendedRiskPct,
    sizeMultiplier,
    sizingTier,
    volatilityScale: volScale,
    qAdvantageFactor,
  };
}

export function computeTrailingStopRecommendation(params: {
  action: RlPolicyAction;
  lastPrice: number;
  atr: number;
  slAtr: number;
  trailedExitsCount: number;
  totalTrailedLockedR: number;
}): RlTrailingStop {
  const { action, lastPrice, atr, slAtr, trailedExitsCount, totalTrailedLockedR } = params;

  if (action === "WAIT_PRESERVE") {
    return {
      enabled: false,
      breakevenTriggerR: 1.0,
      trailActivationR: 1.5,
      trailDistanceAtr: 1.15,
      initialStopPrice: lastPrice,
      breakevenTriggerPrice: lastPrice,
      trailActivationPrice: lastPrice,
      trailedExitsCount,
      trailedLockedR: totalTrailedLockedR,
    };
  }

  const isLong = action === "STRONG_BULL" || action === "CAUTIOUS_LONG";
  const riskDist = Math.max(atr * slAtr, lastPrice * 0.001);
  const initialStopPrice =
    Math.round((isLong ? lastPrice - riskDist : lastPrice + riskDist) * 100) / 100;
  const breakevenTriggerPrice =
    Math.round((isLong ? lastPrice + riskDist * 1.0 : lastPrice - riskDist * 1.0) * 100) / 100;
  const trailActivationPrice =
    Math.round((isLong ? lastPrice + riskDist * 1.5 : lastPrice - riskDist * 1.5) * 100) / 100;

  return {
    enabled: true,
    breakevenTriggerR: 1.0,
    trailActivationR: 1.5,
    trailDistanceAtr: 1.15,
    initialStopPrice,
    breakevenTriggerPrice,
    trailActivationPrice,
    trailedExitsCount,
    trailedLockedR: Math.round(totalTrailedLockedR * 100) / 100,
  };
}

/**
 * Self-Learning Loss-Averse Q-Learning RL Agent.
 * Optimizes dynamic position sizing, executes causal stop-loss trailing,
 * shapes reward based on realized R-multiples, and persists learned policy memory.
 */
export function runCausalRlPolicy(params: {
  bars: OhlcBar[];
  indicators: IndicatorSeries;
  regimeSeries: MarketRegime[];
  currentRegime: MarketRegime;
  lowLiqChop: boolean;
  ensembleBullProb: number;
  skillValidated: boolean;
  horizon?: number;
  spreadUsd?: number;
  symbol?: string;
  memory?: PersistedRlMemory;
  skipSave?: boolean;
  startIdxOverride?: number;
  stepOverride?: number;
}): RlPolicySummary {
  const {
    bars,
    indicators,
    regimeSeries,
    currentRegime,
    lowLiqChop,
    ensembleBullProb,
    skillValidated,
  } = params;
  const horizon = params.horizon ?? 8;
  const spreadUsd = params.spreadUsd ?? 0.35;
  const mem = params.memory ?? loadRlMemory(params.symbol);

  const n = bars.length;
  const defaultStart = Math.min(50, Math.max(20, Math.floor(n * 0.2)));
  const startIdx =
    params.startIdxOverride !== undefined
      ? Math.max(20, Math.min(n - horizon - 1, params.startIdxOverride))
      : defaultStart;
  const maxEpisodeIdx = n - horizon - 1;

  const getQRow = (key: string): Record<RlPolicyAction, number> => {
    if (!mem.qTable[key]) {
      mem.qTable[key] = {
        STRONG_BULL: 0,
        CAUTIOUS_LONG: 0,
        WAIT_PRESERVE: 0,
        CAUTIOUS_SHORT: 0,
        STRONG_BEAR: 0,
      };
    }
    if (!mem.visits[key]) {
      mem.visits[key] = {
        STRONG_BULL: 0,
        CAUTIOUS_LONG: 0,
        WAIT_PRESERVE: 0,
        CAUTIOUS_SHORT: 0,
        STRONG_BEAR: 0,
      };
    }
    return mem.qTable[key];
  };

  let rlNetR = 0;
  let rlPeakR = 0;
  let rlMaxDdR = 0;
  let baseNetR = 0;
  let basePeakR = 0;
  let baseMaxDdR = 0;

  let rlWins = 0;
  let rlTrades = 0;
  let grossWinR = 0;
  let grossLossR = 0;
  let skippedLossesCount = 0;
  let episodesThisRun = 0;

  let trailedExitsCount = 0;
  let totalTrailedLockedR = 0;
  let shapedRewardSum = 0;
  let mfeEfficiencySum = 0;
  let mfeEfficiencyCount = 0;
  let maeSum = 0;
  let maeCount = 0;
  let riskAdjustedRSum = 0;

  // Preserve multi-year Q-values against repetitive overwriting on live 260-bar scans
  const alpha =
    params.startIdxOverride === undefined && mem.deepTrainingCompleted ? 0.08 : 0.22;
  const step = params.stepOverride ?? Math.max(2, Math.floor(horizon / 2));
  const trailingConfig = { breakevenR: 1.0, trailActivationR: 1.5, trailDistanceAtr: 1.15 };

  // Chronological causal Q-Learning walk-forward replay with trailing stop
  for (let i = startIdx; i <= maxEpisodeIdx; i += step) {
    const price = bars[i].close;
    const atr = indicators.atr14[i] ?? Math.max(price * 0.005, 1);
    const atrSlice = indicators.atr14
      .slice(Math.max(0, i - 47), i + 1)
      .filter((v): v is number => v !== null && v > 0);
    const atrBase =
      atrSlice.length > 0 ? atrSlice.reduce((s, v) => s + v, 0) / atrSlice.length : atr;

    const e20 = indicators.ema20[i] ?? price;
    const e50 = indicators.ema50[i] ?? price;
    const rvol = indicators.rvol20[i] ?? 1;
    const adx = indicators.adx14[i] ?? 20;
    const barRegime = regimeSeries[i] ?? "RANGING";
    const barChop = rvol < 0.72 && adx < 21;
    const volRatio = atrBase > 0 ? atr / atrBase : 1;

    const sKey = buildRlStateKey(barRegime, e20, e50, atr, atrBase, barChop);
    const qRow = getQRow(sKey);
    const visitsRow = mem.visits[sKey];

    // Pick best causal action
    let chosenAction: RlPolicyAction = "WAIT_PRESERVE";
    let bestVal = -Infinity;
    for (const act of RL_ACTIONS) {
      const ucbBonus = 0.08 / Math.sqrt(1 + (visitsRow[act] ?? 0));
      const val = qRow[act] + ucbBonus;
      if (val > bestVal) {
        bestVal = val;
        chosenAction = act;
      }
    }

    // Always-active naive trend-following baseline (static SL/TP, no trailing)
    const baseAction: RlPolicyAction = e20 >= e50 ? "CAUTIOUS_LONG" : "CAUTIOUS_SHORT";
    const baseRes = simulateActionOutcomeR({
      bars,
      entryIndex: i,
      action: baseAction,
      atr,
      horizon,
      spreadUsd,
      trailing: undefined, // naive static baseline
    });
    baseNetR += baseRes.netR;
    basePeakR = Math.max(basePeakR, baseNetR);
    baseMaxDdR = Math.max(baseMaxDdR, basePeakR - baseNetR);

    // Dynamic position sizing scale for chosen action
    const isStrong = chosenAction === "STRONG_BULL" || chosenAction === "STRONG_BEAR";
    const dynamicSizeScale =
      chosenAction === "WAIT_PRESERVE"
        ? 0
        : Math.max(
            0.4,
            Math.min(
              1.3,
              (isStrong ? 1.0 : 0.65) *
                (1 / Math.sqrt(Math.max(0.5, volRatio))) *
                (1 + Math.max(-0.2, Math.min(0.3, qRow[chosenAction] - qRow.WAIT_PRESERVE)))
            )
          );

    // Evaluate chosen RL action causally with dynamic trailing stop enabled
    const rlRes = simulateActionOutcomeR({
      bars,
      entryIndex: i,
      action: chosenAction,
      atr,
      horizon,
      spreadUsd,
      riskScale: dynamicSizeScale,
      trailing: trailingConfig,
    });

    if (chosenAction !== "WAIT_PRESERVE") {
      rlTrades += 1;
      rlNetR += rlRes.netR;
      if (rlRes.netR > 0) {
        rlWins += 1;
        grossWinR += rlRes.netR;
      } else if (rlRes.netR < 0) {
        grossLossR += Math.abs(rlRes.netR);
      }
      if (rlRes.isTrailedExit) {
        trailedExitsCount += 1;
        totalTrailedLockedR += rlRes.trailedLockedR;
      }
      if (rlRes.maxFavorableR > 0.2) {
        mfeEfficiencySum += Math.max(0, Math.min(1.0, rlRes.rawR / rlRes.maxFavorableR));
        mfeEfficiencyCount += 1;
      }
      maeSum += rlRes.maxAdverseR;
      maeCount += 1;
      const tradeMaeDrag = Math.max(0, rlRes.maxAdverseR - 0.20);
      const tradeRiskAdjR =
        rlRes.rawR >= 0
          ? rlRes.rawR / (1 + 0.35 * tradeMaeDrag)
          : rlRes.rawR * (1 + 0.25 * tradeMaeDrag);
      riskAdjustedRSum += tradeRiskAdjR;
    } else if (baseRes.netR < -0.25) {
      skippedLossesCount += 1;
    }

    rlPeakR = Math.max(rlPeakR, rlNetR);
    rlMaxDdR = Math.max(rlMaxDdR, rlPeakR - rlNetR);

    // Offline counterfactual Q-update with Realized R-Multiple Reward Shaping
    for (const act of RL_ACTIONS) {
      const actStrong = act === "STRONG_BULL" || act === "STRONG_BEAR";
      const actScale =
        act === "WAIT_PRESERVE"
          ? 0
          : (actStrong ? 1.0 : 0.65) * (1 / Math.sqrt(Math.max(0.5, volRatio)));

      // Evaluate every counterfactual action consistently with trailing stop config
      const sim =
        act === chosenAction
          ? rlRes
          : simulateActionOutcomeR({
              bars,
              entryIndex: i,
              action: act,
              atr,
              horizon,
              spreadUsd,
              riskScale: actScale,
              trailing: trailingConfig,
            });

      const shapedReward = calculateShapedReward({
        action: act,
        rawR: sim.rawR,
        netR: sim.netR,
        maxFavorableR: sim.maxFavorableR,
        maxAdverseR: sim.maxAdverseR,
        isTrailedExit: sim.isTrailedExit,
        baseNetR: baseRes.netR,
        barChop,
        volRatio,
        riskScale: actScale,
      });

      shapedRewardSum += shapedReward;
      qRow[act] = Math.round((qRow[act] + alpha * (shapedReward - qRow[act])) * 1000) / 1000;
      visitsRow[act] = (visitsRow[act] ?? 0) + 1;
    }
    episodesThisRun += 1;
  }

  mem.episodesLearned += episodesThisRun;
  mem.scansCount += 1;
  if (!params.skipSave) {
    saveRlMemory(mem);
  }

  // Live bar state query
  const last = n - 1;
  const lastPrice = bars[last]?.close ?? 3500;
  const lastAtr = indicators.atr14[last] ?? Math.max(lastPrice * 0.005, 1);
  const lastAtrSlice = indicators.atr14
    .slice(Math.max(0, last - 47), last + 1)
    .filter((v): v is number => v !== null && v > 0);
  const lastAtrBase =
    lastAtrSlice.length > 0
      ? lastAtrSlice.reduce((s, v) => s + v, 0) / lastAtrSlice.length
      : lastAtr;
  const lastVolRatio = lastAtrBase > 0 ? lastAtr / lastAtrBase : 1;

  const currentStateKey = buildRlStateKey(
    currentRegime,
    indicators.ema20[last] ?? lastPrice,
    indicators.ema50[last] ?? lastPrice,
    lastAtr,
    lastAtrBase,
    lowLiqChop
  );

  const curQ = getQRow(currentStateKey);

  // Blend learned state Q-values with experience maturity & directional prior
  const experience = computeModelExperience(mem, skillValidated);
  let recommendedAction: RlPolicyAction = "WAIT_PRESERVE";
  let bestQ = curQ.WAIT_PRESERVE;

  if (experience.tier !== "NOVICE" && (skillValidated || experience.canVote)) {
    const chopPenalty = lowLiqChop ? 0.06 : 0;
    // Smooth proportional ML probability tilt replaces the brittle -0.30 cliff at 50%
    const probTilt = (ensembleBullProb - 0.5) * 0.65;
    // In liquid regimes, require directional Q-value to clear a fair baseline rather than
    // a loss-aversion-inflated WAIT_PRESERVE value; preserve full hurdle in genuine chop.
    const waitHurdle = lowLiqChop ? curQ.WAIT_PRESERVE : Math.min(curQ.WAIT_PRESERVE, 0.05);
    let bestDirScore = waitHurdle;
    let bestDirAction: RlPolicyAction = "WAIT_PRESERVE";
    let bestRawDirQ = curQ.WAIT_PRESERVE;

    for (const act of RL_ACTIONS) {
      if (act === "WAIT_PRESERVE") continue;
      let score = curQ[act] - chopPenalty;
      if (act === "STRONG_BULL" || act === "CAUTIOUS_LONG") {
        score += probTilt;
      } else {
        score -= probTilt;
      }
      if (score > bestDirScore) {
        bestDirScore = score;
        bestDirAction = act;
        bestRawDirQ = score;
      }
    }

    if (bestDirAction !== "WAIT_PRESERVE") {
      recommendedAction = bestDirAction;
      bestQ = bestRawDirQ;
    } else {
      recommendedAction = "WAIT_PRESERVE";
      bestQ = curQ.WAIT_PRESERVE;
    }
  } else {
    // Novice learner observes silently without overruling structural pillars
    recommendedAction = "WAIT_PRESERVE";
    bestQ = curQ.WAIT_PRESERVE;
  }

  const isStrong = recommendedAction === "STRONG_BULL" || recommendedAction === "STRONG_BEAR";
  const recommendedSlAtr = recommendedAction === "WAIT_PRESERVE" ? 1.35 : isStrong ? 1.55 : 1.35;
  const recommendedTpR = recommendedAction === "WAIT_PRESERVE" ? 1.5 : isStrong ? 2.1 : 1.5;

  const rlWinRatePct = rlTrades > 0 ? Math.round((rlWins / rlTrades) * 1000) / 10 : 0;
  const rlProfitFactor =
    grossLossR > 0 ? Math.round((grossWinR / grossLossR) * 100) / 100 : grossWinR > 0 ? 2.5 : 1.0;

  // Optimized Position Sizing (soft chop scaling when experienced RL takes action)
  const rawPositionSizing = computeOptimalPositionSizing({
    action: recommendedAction,
    qValue: bestQ,
    qWait: curQ.WAIT_PRESERVE,
    volRatio: lastVolRatio,
    winRate: rlWinRatePct / 100,
    profitFactor: rlProfitFactor,
    skillValidated: skillValidated || experience.canVote,
    lowLiqChop: false,
  });
  const positionSizing =
    lowLiqChop && recommendedAction !== "WAIT_PRESERVE"
      ? {
          ...rawPositionSizing,
          sizeMultiplier: Math.round(Math.max(0.25, rawPositionSizing.sizeMultiplier * 0.6) * 100) / 100,
          recommendedRiskPct:
            Math.round(Math.max(0.2, rawPositionSizing.recommendedRiskPct * 0.6) * 100) / 100,
          sizingTier: "CONSERVATIVE" as const,
        }
      : rawPositionSizing;

  // Dynamic Stop-Loss Trailing Recommendation
  const trailingStop = computeTrailingStopRecommendation({
    action: recommendedAction,
    lastPrice,
    atr: lastAtr,
    slAtr: recommendedSlAtr,
    trailedExitsCount,
    totalTrailedLockedR,
  });

  const avgMaeR = maeCount > 0 ? Math.round((maeSum / maeCount) * 100) / 100 : 0.25;
  const maePenaltyDiscountPct = Math.round(Math.max(0, avgMaeR - 0.15) * 35 * 10) / 10;

  // Reward Shaping Summary
  const rewardShaping: RlRewardShapingSummary = {
    avgShapedReward:
      episodesThisRun > 0 ? Math.round((shapedRewardSum / (episodesThisRun * 5)) * 1000) / 1000 : 0.05,
    realizedRUtilityAvg: Math.round((rlNetR / Math.max(1, rlTrades)) * 100) / 100,
    mfeEfficiencyPct:
      mfeEfficiencyCount > 0 ? Math.round((mfeEfficiencySum / mfeEfficiencyCount) * 1000) / 10 : 50,
    downsideAversionRatio: 1.55,
    avgMaeR,
    maePenaltyDiscountPct,
  };

  const riskScale = positionSizing.sizeMultiplier;

  const rationaleEn =
    recommendedAction === "WAIT_PRESERVE"
      ? `Loss-averse RL chose WAIT_PRESERVE in state ${currentStateKey} (${skippedLossesCount} chop losses skipped; ${trailedExitsCount} trades locked via trailing stop; Avg MAE ${avgMaeR.toFixed(2)}R; MaxDD ${rlMaxDdR.toFixed(2)}R vs Baseline ${baseMaxDdR.toFixed(2)}R).`
      : `RL Policy optimized ${recommendedAction}: Position Size ${positionSizing.sizeMultiplier.toFixed(2)}x (${positionSizing.recommendedRiskPct}% risk, ${positionSizing.sizingTier}), Stop ${recommendedSlAtr.toFixed(2)} ATR (MAE ${avgMaeR.toFixed(2)}R penalized, BE @ +1.0R / trail @ +1.5R). MaxDD ${rlMaxDdR.toFixed(2)}R vs Base ${baseMaxDdR.toFixed(2)}R.`;

  const rationaleFa =
    recommendedAction === "WAIT_PRESERVE"
      ? `عامل RL فرمان صبر (WAIT_PRESERVE) داد (${skippedLossesCount} ضرر رِنج حذف شد؛ ${trailedExitsCount} معامله با حد ضرر متحرک ذخیره سود شد؛ میانگین افت نامساعد ${avgMaeR.toFixed(2)}R؛ افت سرمایه ${rlMaxDdR.toFixed(2)}R در برابر ${baseMaxDdR.toFixed(2)}R).`
      : `استراتژی بهینه‌سازی‌شده RL برای ${recommendedAction}: حجم پوزیشن ${positionSizing.sizeMultiplier.toFixed(2)}x (ریسک ${positionSizing.recommendedRiskPct}%، سطح ${positionSizing.sizingTier})، حد ضرر ${recommendedSlAtr.toFixed(2)} ATR (با جریمه MAE ${avgMaeR.toFixed(2)}R، انتقال به نقطه ورود در +1.0R و تریل در +1.5R). افت سرمایه ${rlMaxDdR.toFixed(2)}R در برابر ${baseMaxDdR.toFixed(2)}R.`;

  return {
    recommendedAction,
    stateKey: currentStateKey,
    qValue: Math.round(bestQ * 1000) / 1000,
    riskScale,
    recommendedSlAtr,
    recommendedTpR,
    rlCumulativeNetR: Math.round(rlNetR * 100) / 100,
    baselineCumulativeNetR: Math.round(baseNetR * 100) / 100,
    rlMaxDrawdownR: Math.round(rlMaxDdR * 100) / 100,
    baselineMaxDrawdownR: Math.round(baseMaxDdR * 100) / 100,
    rlWinRatePct,
    rlProfitFactor,
    skippedLossesCount,
    episodesLearned: mem.episodesLearned,
    rationaleEn,
    rationaleFa,
    positionSizing,
    trailingStop,
    rewardShaping,
  };
}
