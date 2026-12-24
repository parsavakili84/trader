/**
 * Real Trainable Neural Network (MLP [20->32->16] ReLU + Adam + L2) & Online Baselines for AAT v1.0.0.
 *
 * Strictly CPU-only, lightweight (<1 MB memory footprint), designed for 512 MB RAM Render Free Tier:
 * - Primary Model: `AatMlpNetwork` with 3 real gradient-trained heads:
 *   1) Direction Classification Head (DOWN, NEUTRAL, UP) — Softmax Cross-Entropy
 *   2) Forward Return Regression Head — Huber/MSE
 *   3) Forward Risk / Volatility Regression Head — Softplus positive MSE
 * - Secondary Baseline: `AatOnlineLinearSgd` (incremental SGD multiclass + linear return regressor)
 * - Strategy Selector: `LinUcbBandit` (conservative contextual bandit over the 5 approved strategies)
 */

import {
  AAT_FEATURE_DIM,
  AAT_FEATURE_SCHEMA_VERSION,
  type AatDirectionClass,
  type AatLinUcbState,
  type AatMarketRegime,
  type AatModelPredictionOutput,
  type AatSerializedModelCheckpoint,
  type AatSerializedSgdCheckpoint,
  type AatStrategyId,
} from "./types";

const H1 = 32;
const H2 = 16;
const NUM_CLASSES = 3; // 0=DOWN, 1=NEUTRAL, 2=UP

export const AAT_STRATEGY_IDS: AatStrategyId[] = [
  "MOMENTUM",
  "MEAN_REVERSION",
  "TREND_FOLLOWING",
  "BREAKOUT",
  "VOLATILITY_ADAPTIVE",
];

function clamp(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return 0;
  return Math.max(lo, Math.min(hi, v));
}

function relu(x: number): number {
  return x > 0 ? x : 0;
}

function softplus(x: number): number {
  const c = clamp(x, -20, 20);
  return Math.log(1 + Math.exp(c));
}

function sigmoid(x: number): number {
  const c = clamp(x, -20, 20);
  return 1 / (1 + Math.exp(-c));
}

function softmax3(logits: [number, number, number]): [number, number, number] {
  const m = Math.max(logits[0], logits[1], logits[2]);
  const e0 = Math.exp(clamp(logits[0] - m, -30, 30));
  const e1 = Math.exp(clamp(logits[1] - m, -30, 30));
  const e2 = Math.exp(clamp(logits[2] - m, -30, 30));
  const s = e0 + e1 + e2 || 1;
  return [e0 / s, e1 / s, e2 / s];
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

function gaussianRand(rng: () => number): number {
  const u1 = Math.max(1e-7, rng());
  const u2 = rng();
  return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
}

function simpleChecksum(payload: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < payload.length; i++) {
    hash ^= payload.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

function classIndexToLabel(idx: number): AatDirectionClass {
  if (idx === 0) return "DOWN";
  if (idx === 2) return "UP";
  return "NEUTRAL";
}

export function returnToDirectionClass(ret: number, neutralBand = 0.0025): AatDirectionClass {
  if (ret <= -neutralBand) return "DOWN";
  if (ret >= neutralBand) return "UP";
  return "NEUTRAL";
}

export function directionClassToIndex(label: AatDirectionClass): 0 | 1 | 2 {
  if (label === "DOWN") return 0;
  if (label === "UP") return 2;
  return 1;
}

export interface AatLabeledSample {
  x: number[]; // normalized AAT_FEATURE_DIM
  directionClass: 0 | 1 | 2;
  forwardReturn: number; // fractional e.g. 0.012
  forwardRisk: number; // positive abs return or vol proxy
}

interface MlpParams {
  w1: number[];
  b1: number[];
  w2: number[];
  b2: number[];
  wDir: number[];
  bDir: number[];
  wRet: number[];
  bRet: number;
  wRisk: number[];
  bRisk: number;
}

export class AatMlpNetwork {
  public version: string;
  public readonly seed: number;
  public trainedSamples = 0;
  public fitSteps = 0;
  public createdAtUtc: string;
  public updatedAtUtc: string;
  public provenance?: import("./types").AatModelProvenance;

  private p: MlpParams;
  private m: MlpParams;
  private v: MlpParams;

  constructor(version = "model_0001", seed = 42, initialParams?: MlpParams) {
    this.version = version;
    this.seed = seed;
    const now = new Date().toISOString();
    this.createdAtUtc = now;
    this.updatedAtUtc = now;

    if (initialParams) {
      this.p = cloneParams(initialParams);
    } else {
      const rng = mulberry32(seed);
      const s1 = Math.sqrt(2 / AAT_FEATURE_DIM);
      const s2 = Math.sqrt(2 / H1);
      const sOut = Math.sqrt(1 / H2);
      this.p = {
        w1: Array.from({ length: AAT_FEATURE_DIM * H1 }, () => gaussianRand(rng) * s1),
        b1: new Array(H1).fill(0),
        w2: Array.from({ length: H1 * H2 }, () => gaussianRand(rng) * s2),
        b2: new Array(H2).fill(0),
        wDir: Array.from({ length: H2 * NUM_CLASSES }, () => gaussianRand(rng) * sOut),
        bDir: new Array(NUM_CLASSES).fill(0),
        wRet: Array.from({ length: H2 }, () => gaussianRand(rng) * sOut * 0.1),
        bRet: 0,
        wRisk: Array.from({ length: H2 }, () => gaussianRand(rng) * sOut * 0.1),
        bRisk: -4.2, // softplus(-4.2) ~ 0.015 initial expected vol
      };
    }

    this.m = zeroParamsLike(this.p);
    this.v = zeroParamsLike(this.p);
  }

  public setProvenance(prov: import("./types").AatModelProvenance): void {
    this.provenance = { ...prov };
  }

  private forward(x: number[]) {
    const z1 = new Array<number>(H1);
    const a1 = new Array<number>(H1);
    for (let j = 0; j < H1; j++) {
      let sum = this.p.b1[j];
      for (let i = 0; i < AAT_FEATURE_DIM; i++) {
        sum += (x[i] ?? 0) * this.p.w1[i * H1 + j];
      }
      z1[j] = sum;
      a1[j] = relu(sum);
    }

    const z2 = new Array<number>(H2);
    const a2 = new Array<number>(H2);
    for (let j = 0; j < H2; j++) {
      let sum = this.p.b2[j];
      for (let i = 0; i < H1; i++) {
        sum += a1[i] * this.p.w2[i * H2 + j];
      }
      z2[j] = sum;
      a2[j] = relu(sum);
    }

    const dirLogits: [number, number, number] = [this.p.bDir[0], this.p.bDir[1], this.p.bDir[2]];
    let retPred = this.p.bRet;
    let riskLogit = this.p.bRisk;
    for (let i = 0; i < H2; i++) {
      dirLogits[0] += a2[i] * this.p.wDir[i * NUM_CLASSES + 0];
      dirLogits[1] += a2[i] * this.p.wDir[i * NUM_CLASSES + 1];
      dirLogits[2] += a2[i] * this.p.wDir[i * NUM_CLASSES + 2];
      retPred += a2[i] * this.p.wRet[i];
      riskLogit += a2[i] * this.p.wRisk[i];
    }

    const probs = softmax3(dirLogits);
    const riskPred = clamp(softplus(riskLogit), 0.0005, 0.25);
    return { z1, a1, z2, a2, dirLogits, probs, retPred: clamp(retPred, -0.25, 0.25), riskLogit, riskPred };
  }

  predict(x: number[]): AatModelPredictionOutput {
    const f = this.forward(x);
    let bestIdx = 0;
    if (f.probs[1] > f.probs[bestIdx]) bestIdx = 1;
    if (f.probs[2] > f.probs[bestIdx]) bestIdx = 2;

    return {
      directionProbs: [
        Math.round(f.probs[0] * 10000) / 10000,
        Math.round(f.probs[1] * 10000) / 10000,
        Math.round(f.probs[2] * 10000) / 10000,
      ],
      predictedDirection: classIndexToLabel(bestIdx),
      expectedReturn: Math.round(f.retPred * 100000) / 100000,
      riskEstimate: Math.round(f.riskPred * 100000) / 100000,
      confidence: Math.round(f.probs[bestIdx] * 10000) / 10000,
    };
  }

  computeLoss(samples: AatLabeledSample[]): number {
    if (samples.length === 0) return 0;
    let total = 0;
    for (const s of samples) {
      const f = this.forward(s.x);
      const ce = -Math.log(Math.max(1e-7, f.probs[s.directionClass]));
      const retErr = f.retPred - clamp(s.forwardReturn, -0.2, 0.2);
      const riskErr = f.riskPred - clamp(s.forwardRisk, 0.0005, 0.2);
      total += ce + 12 * retErr * retErr + 6 * riskErr * riskErr;
    }
    return total / samples.length;
  }

  /**
   * Bounded incremental AdamW / L2 mini-batch training.
   * Safe for Render Free Tier CPU/memory limits (default maxIterations=5, batchSize=32).
   */
  trainBatch(
    samples: AatLabeledSample[],
    opts?: { lr?: number; l2?: number; maxIterations?: number; batchSize?: number }
  ): { lossBefore: number; lossAfter: number; iterations: number } {
    if (samples.length === 0) return { lossBefore: 0, lossAfter: 0, iterations: 0 };

    const lr = opts?.lr ?? 0.0035;
    const l2 = opts?.l2 ?? 1e-4;
    const maxIter = Math.min(8, Math.max(1, opts?.maxIterations ?? 5));
    const batchSize = Math.min(64, Math.max(1, opts?.batchSize ?? 32));
    const beta1 = 0.9;
    const beta2 = 0.999;
    const eps = 1e-8;

    const lossBefore = this.computeLoss(samples);
    const rng = mulberry32(this.seed + this.fitSteps * 97 + samples.length);

    for (let iter = 0; iter < maxIter; iter++) {
      // Build deterministic shuffled slice bounded by batchSize
      const chosen: AatLabeledSample[] = [];
      const count = Math.min(batchSize, samples.length);
      for (let k = 0; k < count; k++) {
        const idx = samples.length <= batchSize ? k : Math.floor(rng() * samples.length);
        chosen.push(samples[idx]);
      }

      const g = zeroParamsLike(this.p);
      const invN = 1 / chosen.length;

      for (const s of chosen) {
        const f = this.forward(s.x);
        const targetRet = clamp(s.forwardReturn, -0.2, 0.2);
        const targetRisk = clamp(s.forwardRisk, 0.0005, 0.2);

        const dDir: [number, number, number] = [f.probs[0], f.probs[1], f.probs[2]];
        dDir[s.directionClass] -= 1;

        const dRet = clamp(24 * (f.retPred - targetRet), -2, 2);
        const dRisk = clamp(12 * (f.riskPred - targetRisk) * sigmoid(f.riskLogit), -2, 2);

        const da2 = new Array<number>(H2).fill(0);
        for (let i = 0; i < H2; i++) {
          for (let c = 0; c < NUM_CLASSES; c++) {
            g.wDir[i * NUM_CLASSES + c] += f.a2[i] * dDir[c] * invN;
            da2[i] += this.p.wDir[i * NUM_CLASSES + c] * dDir[c];
          }
          g.wRet[i] += f.a2[i] * dRet * invN;
          da2[i] += this.p.wRet[i] * dRet;
          g.wRisk[i] += f.a2[i] * dRisk * invN;
          da2[i] += this.p.wRisk[i] * dRisk;
        }
        for (let c = 0; c < NUM_CLASSES; c++) g.bDir[c] += dDir[c] * invN;
        g.bRet += dRet * invN;
        g.bRisk += dRisk * invN;

        const dz2 = da2.map((val, idx) => (f.z2[idx] > 0 ? val : 0));
        const da1 = new Array<number>(H1).fill(0);
        for (let i = 0; i < H1; i++) {
          for (let j = 0; j < H2; j++) {
            g.w2[i * H2 + j] += f.a1[i] * dz2[j] * invN;
            da1[i] += this.p.w2[i * H2 + j] * dz2[j];
          }
        }
        for (let j = 0; j < H2; j++) g.b2[j] += dz2[j] * invN;

        const dz1 = da1.map((val, idx) => (f.z1[idx] > 0 ? val : 0));
        for (let i = 0; i < AAT_FEATURE_DIM; i++) {
          const xi = clamp(s.x[i] ?? 0, -5, 5);
          for (let j = 0; j < H1; j++) {
            g.w1[i * H1 + j] += xi * dz1[j] * invN;
          }
        }
        for (let j = 0; j < H1; j++) g.b1[j] += dz1[j] * invN;
      }

      this.fitSteps += 1;
      const bc1 = 1 - Math.pow(beta1, this.fitSteps);
      const bc2 = 1 - Math.pow(beta2, this.fitSteps);

      const updateArr = (param: number[], mArr: number[], vArr: number[], gArr: number[], decay: boolean) => {
        for (let i = 0; i < param.length; i++) {
          const grad = clamp(gArr[i] + (decay ? l2 * param[i] : 0), -3, 3);
          mArr[i] = beta1 * mArr[i] + (1 - beta1) * grad;
          vArr[i] = beta2 * vArr[i] + (1 - beta2) * grad * grad;
          const mHat = mArr[i] / bc1;
          const vHat = vArr[i] / bc2;
          param[i] -= (lr * mHat) / (Math.sqrt(vHat) + eps);
        }
      };

      updateArr(this.p.w1, this.m.w1, this.v.w1, g.w1, true);
      updateArr(this.p.b1, this.m.b1, this.v.b1, g.b1, false);
      updateArr(this.p.w2, this.m.w2, this.v.w2, g.w2, true);
      updateArr(this.p.b2, this.m.b2, this.v.b2, g.b2, false);
      updateArr(this.p.wDir, this.m.wDir, this.v.wDir, g.wDir, true);
      updateArr(this.p.bDir, this.m.bDir, this.v.bDir, g.bDir, false);
      updateArr(this.p.wRet, this.m.wRet, this.v.wRet, g.wRet, true);
      updateArr(this.p.wRisk, this.m.wRisk, this.v.wRisk, g.wRisk, true);

      // Scalar biases
      const updateScalar = (val: number, mVal: number, vVal: number, gVal: number) => {
        const grad = clamp(gVal, -3, 3);
        const nm = beta1 * mVal + (1 - beta1) * grad;
        const nv = beta2 * vVal + (1 - beta2) * grad * grad;
        const step = (lr * (nm / bc1)) / (Math.sqrt(nv / bc2) + eps);
        return { val: val - step, nm, nv };
      };

      const r1 = updateScalar(this.p.bRet, this.m.bRet, this.v.bRet, g.bRet);
      this.p.bRet = r1.val;
      this.m.bRet = r1.nm;
      this.v.bRet = r1.nv;

      const r2 = updateScalar(this.p.bRisk, this.m.bRisk, this.v.bRisk, g.bRisk);
      this.p.bRisk = r2.val;
      this.m.bRisk = r2.nm;
      this.v.bRisk = r2.nv;
    }

    this.trainedSamples += samples.length;
    this.updatedAtUtc = new Date().toISOString();
    const lossAfter = this.computeLoss(samples);
    return {
      lossBefore: Math.round(lossBefore * 10000) / 10000,
      lossAfter: Math.round(lossAfter * 10000) / 10000,
      iterations: maxIter,
    };
  }

  cloneAs(newVersion: string, noiseStd = 0): AatMlpNetwork {
    const cloned = new AatMlpNetwork(newVersion, this.seed + 17, this.p);
    cloned.trainedSamples = this.trainedSamples;
    cloned.fitSteps = this.fitSteps;
    if (noiseStd > 0) {
      const rng = mulberry32(Date.now() & 0xfffffff);
      const jitter = (arr: number[]) => arr.map((w) => w + gaussianRand(rng) * noiseStd);
      cloned.p.w1 = jitter(cloned.p.w1);
      cloned.p.w2 = jitter(cloned.p.w2);
      cloned.p.wDir = jitter(cloned.p.wDir);
      cloned.p.wRet = jitter(cloned.p.wRet);
    }
    return cloned;
  }

  serialize(): AatSerializedModelCheckpoint {
    const round = (x: number) => Math.round(x * 1_000_000) / 1_000_000;
    const weights = {
      w1: this.p.w1.map(round),
      b1: this.p.b1.map(round),
      w2: this.p.w2.map(round),
      b2: this.p.b2.map(round),
      wDir: this.p.wDir.map(round),
      bDir: this.p.bDir.map(round),
      wRet: this.p.wRet.map(round),
      bRet: round(this.p.bRet),
      wRisk: this.p.wRisk.map(round),
      bRisk: round(this.p.bRisk),
    };
    const checksum = simpleChecksum(JSON.stringify(weights) + AAT_FEATURE_SCHEMA_VERSION);
    return {
      version: this.version,
      architecture: "MLP_32_16_RELU_ADAM_3HEAD",
      featureSchemaVersion: AAT_FEATURE_SCHEMA_VERSION,
      seed: this.seed,
      trainedSamples: this.trainedSamples,
      fitSteps: this.fitSteps,
      createdAtUtc: this.createdAtUtc,
      updatedAtUtc: this.updatedAtUtc,
      checksum,
      provenance: this.provenance,
      weights,
    };
  }

  static deserialize(
    cp: AatSerializedModelCheckpoint | null | undefined,
    fallbackVersion = "model_0001",
    fallbackSeed = 42
  ): { model: AatMlpNetwork; recoveredFromFallback: boolean } {
    if (!cp || cp.featureSchemaVersion !== AAT_FEATURE_SCHEMA_VERSION || !cp.weights) {
      return { model: new AatMlpNetwork(fallbackVersion, fallbackSeed), recoveredFromFallback: true };
    }
    const expected = simpleChecksum(JSON.stringify(cp.weights) + AAT_FEATURE_SCHEMA_VERSION);
    const w = cp.weights;
    const shapeOk =
      expected === cp.checksum &&
      Array.isArray(w.w1) && w.w1.length === AAT_FEATURE_DIM * H1 &&
      Array.isArray(w.b1) && w.b1.length === H1 &&
      Array.isArray(w.w2) && w.w2.length === H1 * H2 &&
      Array.isArray(w.b2) && w.b2.length === H2 &&
      Array.isArray(w.wDir) && w.wDir.length === H2 * NUM_CLASSES &&
      Array.isArray(w.bDir) && w.bDir.length === NUM_CLASSES &&
      Array.isArray(w.wRet) && w.wRet.length === H2 &&
      Array.isArray(w.wRisk) && w.wRisk.length === H2;

    if (!shapeOk) {
      return { model: new AatMlpNetwork(fallbackVersion, fallbackSeed), recoveredFromFallback: true };
    }
    const model = new AatMlpNetwork(cp.version, cp.seed, w);
    model.trainedSamples = Math.max(0, cp.trainedSamples || 0);
    model.fitSteps = Math.max(0, cp.fitSteps || 0);
    model.createdAtUtc = cp.createdAtUtc || model.createdAtUtc;
    model.updatedAtUtc = cp.updatedAtUtc || model.updatedAtUtc;
    model.provenance = cp.provenance ?? undefined;
    return { model, recoveredFromFallback: false };
  }
}

function zeroParamsLike(p: MlpParams): MlpParams {
  return {
    w1: new Array(p.w1.length).fill(0),
    b1: new Array(p.b1.length).fill(0),
    w2: new Array(p.w2.length).fill(0),
    b2: new Array(p.b2.length).fill(0),
    wDir: new Array(p.wDir.length).fill(0),
    bDir: new Array(p.bDir.length).fill(0),
    wRet: new Array(p.wRet.length).fill(0),
    bRet: 0,
    wRisk: new Array(p.wRisk.length).fill(0),
    bRisk: 0,
  };
}

function cloneParams(p: MlpParams): MlpParams {
  return {
    w1: p.w1.slice(),
    b1: p.b1.slice(),
    w2: p.w2.slice(),
    b2: p.b2.slice(),
    wDir: p.wDir.slice(),
    bDir: p.bDir.slice(),
    wRet: p.wRet.slice(),
    bRet: p.bRet,
    wRisk: p.wRisk.slice(),
    bRisk: p.bRisk,
  };
}

/**
 * Secondary Model: Lightweight Online SGD Baseline (`SGDClassifier` + `SGDRegressor` equivalent).
 */
export class AatOnlineLinearSgd {
  public version: string;
  public trainedSamples = 0;
  public updatedAtUtc: string;
  private wDir: number[];
  private bDir: number[];
  private wRet: number[];
  private bRet: number;

  constructor(version = "sgd_v1", cp?: AatSerializedSgdCheckpoint | null) {
    this.version = cp?.version || version;
    this.updatedAtUtc = cp?.updatedAtUtc || new Date().toISOString();
    if (
      cp &&
      cp.featureSchemaVersion === AAT_FEATURE_SCHEMA_VERSION &&
      cp.wDir.length === NUM_CLASSES * AAT_FEATURE_DIM &&
      cp.wRet.length === AAT_FEATURE_DIM
    ) {
      this.wDir = cp.wDir.slice();
      this.bDir = cp.bDir.slice();
      this.wRet = cp.wRet.slice();
      this.bRet = cp.bRet;
      this.trainedSamples = cp.trainedSamples || 0;
    } else {
      this.wDir = new Array(NUM_CLASSES * AAT_FEATURE_DIM).fill(0);
      this.bDir = [0, 0, 0];
      this.wRet = new Array(AAT_FEATURE_DIM).fill(0);
      this.bRet = 0;
    }
  }

  predict(x: number[]): { directionProbs: [number, number, number]; predictedDirection: AatDirectionClass; expectedReturn: number } {
    const logits: [number, number, number] = [this.bDir[0], this.bDir[1], this.bDir[2]];
    let ret = this.bRet;
    for (let i = 0; i < AAT_FEATURE_DIM; i++) {
      const xi = clamp(x[i] ?? 0, -5, 5);
      logits[0] += xi * this.wDir[0 * AAT_FEATURE_DIM + i];
      logits[1] += xi * this.wDir[1 * AAT_FEATURE_DIM + i];
      logits[2] += xi * this.wDir[2 * AAT_FEATURE_DIM + i];
      ret += xi * this.wRet[i];
    }
    const probs = softmax3(logits);
    let best = 0;
    if (probs[1] > probs[best]) best = 1;
    if (probs[2] > probs[best]) best = 2;
    return {
      directionProbs: probs,
      predictedDirection: classIndexToLabel(best),
      expectedReturn: clamp(ret, -0.2, 0.2),
    };
  }

  partialFit(sample: AatLabeledSample, lr = 0.015, l2 = 1e-3): void {
    const pred = this.predict(sample.x);
    const dDir: [number, number, number] = [...pred.directionProbs];
    dDir[sample.directionClass] -= 1;
    const dRet = clamp(pred.expectedReturn - clamp(sample.forwardReturn, -0.2, 0.2), -0.5, 0.5);

    for (let c = 0; c < NUM_CLASSES; c++) {
      for (let i = 0; i < AAT_FEATURE_DIM; i++) {
        const idx = c * AAT_FEATURE_DIM + i;
        const xi = clamp(sample.x[i] ?? 0, -5, 5);
        this.wDir[idx] -= lr * (dDir[c] * xi + l2 * this.wDir[idx]);
      }
      this.bDir[c] -= lr * dDir[c];
    }

    for (let i = 0; i < AAT_FEATURE_DIM; i++) {
      const xi = clamp(sample.x[i] ?? 0, -5, 5);
      this.wRet[i] -= lr * 0.5 * (dRet * xi + l2 * this.wRet[i]);
    }
    this.bRet -= lr * 0.5 * dRet;
    this.trainedSamples += 1;
    this.updatedAtUtc = new Date().toISOString();
  }

  serialize(): AatSerializedSgdCheckpoint {
    const r = (x: number) => Math.round(x * 1_000_000) / 1_000_000;
    return {
      version: this.version,
      featureSchemaVersion: AAT_FEATURE_SCHEMA_VERSION,
      trainedSamples: this.trainedSamples,
      updatedAtUtc: this.updatedAtUtc,
      wDir: this.wDir.map(r),
      bDir: this.bDir.map(r),
      wRet: this.wRet.map(r),
      bRet: r(this.bRet),
    };
  }
}

/**
 * Conservative LinUCB Contextual Bandit (diagonal covariance for O(d) RAM/CPU).
 * Selects among the 5 approved strategies conditioned on market regime context.
 */
export const BANDIT_CONTEXT_DIM = 5;

export function buildBanditContext(
  regime: AatMarketRegime,
  trendStrength: number,
  volPct: number,
  momentum: number
): number[] {
  return [
    1.0,
    regime === "TRENDING_BULL" || regime === "TRENDING_BEAR" ? 1 : 0,
    regime === "SIDEWAYS_RANGE" ? 1 : 0,
    clamp(trendStrength, 0, 1),
    clamp(volPct * 0.6 + (momentum + 1) * 0.2, 0, 1),
  ];
}

export function createInitialLinUcb(alpha = 0.35): AatLinUcbState {
  const arms = {} as AatLinUcbState["arms"];
  for (const id of AAT_STRATEGY_IDS) {
    arms[id] = {
      aDiag: new Array(BANDIT_CONTEXT_DIM).fill(1.0),
      b: new Array(BANDIT_CONTEXT_DIM).fill(0),
      pulls: 0,
      totalReward: 0,
    };
  }
  return { featureDim: BANDIT_CONTEXT_DIM, alpha, arms };
}

export function scoreLinUcbArms(state: AatLinUcbState, context: number[]): Record<AatStrategyId, number> {
  const out = {} as Record<AatStrategyId, number>;
  for (const id of AAT_STRATEGY_IDS) {
    const arm = state.arms[id];
    let mean = 0;
    let bonus = 0;
    for (let i = 0; i < state.featureDim; i++) {
      const a = Math.max(0.5, arm.aDiag[i] ?? 1);
      const theta = (arm.b[i] ?? 0) / a;
      const xi = context[i] ?? 0;
      mean += theta * xi;
      bonus += (xi * xi) / a;
    }
    out[id] = mean + state.alpha * Math.sqrt(Math.max(0, bonus));
  }
  return out;
}

export function updateLinUcbArm(
  state: AatLinUcbState,
  strategyId: AatStrategyId,
  context: number[],
  reward: number
): void {
  const arm = state.arms[strategyId];
  if (!arm) return;
  const r = clamp(reward, -3, 3);
  for (let i = 0; i < state.featureDim; i++) {
    const xi = context[i] ?? 0;
    arm.aDiag[i] = Math.min(500, (arm.aDiag[i] ?? 1) + xi * xi);
    arm.b[i] = (arm.b[i] ?? 0) + r * xi;
  }
  arm.pulls += 1;
  arm.totalReward = Math.round((arm.totalReward + r) * 10000) / 10000;
}
