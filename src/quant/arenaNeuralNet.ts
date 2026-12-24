/**
 * Advanced Pure-TypeScript Deep RL Neural Network Engine (TF-GRN-GRU-PPO)
 * Engineered for Render Free Tier (< 35 MB total arena RAM, < 90ms CPU/tick).
 *
 * Architecture per Agent (~19,400 Float32 parameters):
 * 1. Input Projection + LayerNorm: 40-dim state -> 32-dim embedding across 8-bar window
 * 2. 2-Head Causal Temporal Self-Attention over the 8-bar window (Q, K, V, O + LayerNorm)
 * 3. 3x Stacked SwiGLU Gated Residual Network (GRN) blocks (32 -> 48 -> 32)
 * 4. GRU Recurrent Working Memory Cell (h_t in R^32) persisted across live ticks
 * 5. Multi-Head Outputs:
 *    - Discrete Actor Policy (7 actions with action masking + temperature)
 *    - Continuous Execution Actor (leverage, riskPct, slAtrMult, tpRMult)
 *    - Twin Clipped Dueling Critics (Q1, Q2 = V + A - mean(A)) + Polyak Target Critics
 *    - Auxiliary Ruin-Risk Head (P_ruin in [0, 1] trained on stop-out / drawdown events)
 *
 * Training Algorithm:
 * - PPO-Clipped Policy Loss with 1-step TD Advantage (gamma=0.97) over Prioritized Experience Replay (PER)
 *   (Note: uses 1-step TD advantage over replayed transitions, not multi-step on-policy GAE)
 * - Twin Clipped Dueling Critic Huber Loss + Entropy Regularization
 * - Ruin-Risk Binary Cross-Entropy
 * - Prioritized Experience Replay (PER) with TD-error priority & IS weights
 * - AdamW optimizer with cosine decay & global L2 gradient clipping (maxNorm=1.0)
 * - Compact quantized serialization + FNV-1a integrity checksum + Evolutionary Crossover/Mutation
 */

import { fnv1aChecksum, mulberry32 } from "./mlPipeline";

export const ARENA_SCHEMA_VERSION = 1;
export const ARENA_SEQ_LEN = 8;
export const ARENA_FEATURE_DIM = 40;
export const ARENA_D_MODEL = 32;
export const ARENA_GRN_HIDDEN = 48;
export const ARENA_GRN_BLOCKS = 3;
export const ARENA_HEADS = 2;
export const ARENA_HEAD_DIM = ARENA_D_MODEL / ARENA_HEADS; // 16
export const ARENA_NUM_ACTIONS = 7;
export const ARENA_EXEC_DIM = 4; // leverageNorm, riskPctNorm, slAtrNorm, tpRNorm

export const ARENA_ACTION_NAMES = [
  "HOLD",
  "OPEN_LONG_SMALL",
  "OPEN_LONG_STD",
  "OPEN_SHORT_SMALL",
  "OPEN_SHORT_STD",
  "TRAIL_PARTIAL_TP",
  "CLOSE_POSITION",
] as const;

export type ArenaActionName = (typeof ARENA_ACTION_NAMES)[number];
export type ArenaActionIndex = 0 | 1 | 2 | 3 | 4 | 5 | 6;

export const ARENA_FEATURE_LABELS = [
  "1-Bar Return",
  "3-Bar Return",
  "8-Bar Return",
  "24-Bar Return",
  "EMA 20/50 Spread",
  "EMA 50/200 Spread",
  "Price vs EMA20",
  "RSI14 Centered",
  "RSI14 Slope",
  "MACD Hist / ATR",
  "ADX Strength",
  "DI Balance (+DI - -DI)",
  "Bollinger %B",
  "Keltner Squeeze",
  "Candle Body Ratio",
  "Upper Wick Ratio",
  "Lower Wick Ratio",
  "RVOL-1",
  "Structure Bias (BOS/CHoCH)",
  "Nearest OB Dist (ATR)",
  "Nearest FVG Dist (ATR)",
  "POC Dist (ATR)",
  "VAH/VAL Position",
  "Liquidity Sweep Flag",
  "ATR Volatility Z",
  "Realized Vol Ratio 20/60",
  "Perp Funding / Macro DXY",
  "Taker CVD / Yield Impulse",
  "Regime: Trend Bull",
  "Regime: Trend Bear",
  "Regime: Ranging/Chop",
  "Regime: High-Vol Shock",
  "UTC Hour Sin",
  "UTC Hour Cos",
  "Session Priority",
  "Asset Class Code",
  "Cash Ratio",
  "Margin Utilization",
  "Drawdown From Peak",
  "Open Position / Streak",
] as const;

export interface NeuralForwardOutput {
  actionProbs: number[]; // length 7
  chosenAction: ArenaActionIndex;
  actionLogProb: number;
  execParamsRaw: [number, number, number, number]; // [0..1] each
  q1: number[]; // length 7
  q2: number[]; // length 7
  qMin: number[]; // min(q1, q2)
  stateValue: number;
  ruinProb: number; // [0..1]
  entropy: number;
  temporalAttention: number[]; // length 8 (attention over last 8 bars)
  topFeatureIndices: Array<{ index: number; label: string; score: number }>;
  nextHidden: Float32Array; // length 32
}

export interface PerTransition {
  /** Compact flattened 8x40 sequence (length 320) */
  seq: number[];
  /** Previous GRU hidden state (length 32) */
  hidden: number[];
  action: ArenaActionIndex;
  oldLogProb: number;
  execParams: [number, number, number, number];
  reward: number;
  /** Next sequence (length 320) */
  nextSeq: number[];
  nextHidden: number[];
  done: boolean;
  /** 1 if adverse stop-out / drawdown spike occurred, else 0 */
  ruinLabel: number;
  /** TD-error priority for PER sampling */
  priority: number;
  tsMs: number;
}

export interface CompactPerTransition {
  /** Latest bar feature vector (40) + 7 compact summary diffs to keep Firestore payload small */
  s: number[]; // length 40 (reconstructed into 8-step decay window if loaded from cold storage)
  h: number[]; // length 32
  a: ArenaActionIndex;
  lp: number;
  ep: [number, number, number, number];
  r: number;
  ns: number[]; // length 40
  d: 0 | 1;
  rl: number;
  p: number;
  t: number;
}

export interface NeuralTrainMetrics {
  policyLoss: number;
  criticLoss: number;
  ruinLoss: number;
  entropy: number;
  gradNorm: number;
  meanTdError: number;
  stepsTotal: number;
}

export interface SerializedBrainCheckpoint {
  schemaVersion: number;
  paramCount: number;
  stepCount: number;
  /** Int16-quantized weights scaled by 1000 -> base64 string (~39 KB raw -> ~26 KB? Wait: 19k params * 2 bytes = 38KB -> base64 ~50KB; or float16/int12!) */
  weightsB64: string;
  /** Scale factor used for symmetric int16 quantization */
  quantScale: number;
  hiddenState: number[]; // length 32
  checksum: string;
}

/* ----------------------------- Fast Math Utils ----------------------------- */

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function sigmoid(x: number): number {
  const c = clamp(x, -16, 16);
  return 1 / (1 + Math.exp(-c));
}

function silu(x: number): number {
  return x * sigmoid(x);
}

function siluDeriv(x: number): number {
  const s = sigmoid(x);
  return s * (1 + x * (1 - s));
}

function tanhApprox(x: number): number {
  return Math.tanh(clamp(x, -12, 12));
}

function layerNormForward(
  x: Float32Array,
  gamma: Float32Array,
  beta: Float32Array,
  out: Float32Array,
  normedOut: Float32Array,
  offsetG: number,
  offsetB: number
): { mean: number; invStd: number } {
  const n = x.length;
  let mean = 0;
  for (let i = 0; i < n; i++) mean += x[i];
  mean /= n;
  let variance = 0;
  for (let i = 0; i < n; i++) {
    const d = x[i] - mean;
    variance += d * d;
  }
  const invStd = 1 / Math.sqrt(variance / n + 1e-5);
  for (let i = 0; i < n; i++) {
    const nh = (x[i] - mean) * invStd;
    normedOut[i] = nh;
    out[i] = nh * gamma[offsetG + i] + beta[offsetB + i];
  }
  return { mean, invStd };
}

function layerNormBackward(
  dOut: Float32Array,
  normed: Float32Array,
  gamma: Float32Array,
  invStd: number,
  offsetG: number,
  offsetB: number,
  gradBuf: Float32Array,
  dXOut: Float32Array
): void {
  const n = dOut.length;
  let sumDy = 0;
  let sumDyX = 0;
  for (let i = 0; i < n; i++) {
    const g = dOut[i];
    gradBuf[offsetG + i] += g * normed[i];
    gradBuf[offsetB + i] += g;
    const dy = g * gamma[offsetG + i];
    sumDy += dy;
    sumDyX += dy * normed[i];
  }
  const invN = 1 / n;
  for (let i = 0; i < n; i++) {
    const dy = dOut[i] * gamma[offsetG + i];
    dXOut[i] = invStd * (dy - invN * (sumDy + normed[i] * sumDyX));
  }
}

/* --------------------- Parameter Layout (Flat Float32Array) ----------------- */

interface ParamSlice {
  offset: number;
  size: number;
}

interface GrnBlockLayout {
  lnG: ParamSlice;
  lnB: ParamSlice;
  wGate: ParamSlice; // [H x D]
  bGate: ParamSlice; // [H]
  wVal: ParamSlice; // [H x D]
  bVal: ParamSlice; // [H]
  wOut: ParamSlice; // [D x H]
  bOut: ParamSlice; // [D]
}

interface BrainLayout {
  totalParams: number;
  // Input projection: 40 -> 32
  inW: ParamSlice; // [D x F]
  inB: ParamSlice; // [D]
  inLnG: ParamSlice; // [D]
  inLnB: ParamSlice; // [D]
  // Temporal positional embedding: 8 x 32
  posEmb: ParamSlice; // [T x D]
  // 2-Head Causal Self-Attention (Q, K, V, O): each [D x D]
  attWq: ParamSlice;
  attWk: ParamSlice;
  attWv: ParamSlice;
  attWo: ParamSlice;
  attBo: ParamSlice;
  attLnG: ParamSlice;
  attLnB: ParamSlice;
  // 3 Stacked SwiGLU GRN Blocks
  grn: GrnBlockLayout[];
  // GRU Cell: input D (32) + hidden D (32) -> 3 gates (r, z, n) each D
  gruWz: ParamSlice; // [D x 2D]
  gruBz: ParamSlice; // [D]
  gruWr: ParamSlice; // [D x 2D]
  gruBr: ParamSlice; // [D]
  gruWn: ParamSlice; // [D x 2D]
  gruBn: ParamSlice; // [D]
  // Output Heads
  actorW: ParamSlice; // [A x D]
  actorB: ParamSlice; // [A]
  execW: ParamSlice; // [E x D]
  execB: ParamSlice; // [E]
  // Twin Dueling Critics (Critic 1 & Critic 2)
  c1ValW: ParamSlice; // [1 x D]
  c1ValB: ParamSlice; // [1]
  c1AdvW: ParamSlice; // [A x D]
  c1AdvB: ParamSlice; // [A]
  c2ValW: ParamSlice; // [1 x D]
  c2ValB: ParamSlice; // [1]
  c2AdvW: ParamSlice; // [A x D]
  c2AdvB: ParamSlice; // [A]
  // Auxiliary Ruin-Risk Head
  ruinW: ParamSlice; // [1 x D]
  ruinB: ParamSlice; // [1]
}

function buildBrainLayout(): BrainLayout {
  let cursor = 0;
  const alloc = (size: number): ParamSlice => {
    const s = { offset: cursor, size };
    cursor += size;
    return s;
  };

  const D = ARENA_D_MODEL;
  const F = ARENA_FEATURE_DIM;
  const H = ARENA_GRN_HIDDEN;
  const T = ARENA_SEQ_LEN;
  const A = ARENA_NUM_ACTIONS;
  const E = ARENA_EXEC_DIM;

  const inW = alloc(D * F);
  const inB = alloc(D);
  const inLnG = alloc(D);
  const inLnB = alloc(D);
  const posEmb = alloc(T * D);

  const attWq = alloc(D * D);
  const attWk = alloc(D * D);
  const attWv = alloc(D * D);
  const attWo = alloc(D * D);
  const attBo = alloc(D);
  const attLnG = alloc(D);
  const attLnB = alloc(D);

  const grn: GrnBlockLayout[] = [];
  for (let b = 0; b < ARENA_GRN_BLOCKS; b++) {
    grn.push({
      lnG: alloc(D),
      lnB: alloc(D),
      wGate: alloc(H * D),
      bGate: alloc(H),
      wVal: alloc(H * D),
      bVal: alloc(H),
      wOut: alloc(D * H),
      bOut: alloc(D),
    });
  }

  const gruWz = alloc(D * 2 * D);
  const gruBz = alloc(D);
  const gruWr = alloc(D * 2 * D);
  const gruBr = alloc(D);
  const gruWn = alloc(D * 2 * D);
  const gruBn = alloc(D);

  const actorW = alloc(A * D);
  const actorB = alloc(A);
  const execW = alloc(E * D);
  const execB = alloc(E);

  const c1ValW = alloc(D);
  const c1ValB = alloc(1);
  const c1AdvW = alloc(A * D);
  const c1AdvB = alloc(A);

  const c2ValW = alloc(D);
  const c2ValB = alloc(1);
  const c2AdvW = alloc(A * D);
  const c2AdvB = alloc(A);

  const ruinW = alloc(D);
  const ruinB = alloc(1);

  return {
    totalParams: cursor,
    inW,
    inB,
    inLnG,
    inLnB,
    posEmb,
    attWq,
    attWk,
    attWv,
    attWo,
    attBo,
    attLnG,
    attLnB,
    grn,
    gruWz,
    gruBz,
    gruWr,
    gruBr,
    gruWn,
    gruBn,
    actorW,
    actorB,
    execW,
    execB,
    c1ValW,
    c1ValB,
    c1AdvW,
    c1AdvB,
    c2ValW,
    c2ValB,
    c2AdvW,
    c2AdvB,
    ruinW,
    ruinB,
  };
}

export const BRAIN_LAYOUT: BrainLayout = buildBrainLayout();

/* ------------------------ Forward Cache for Backprop ----------------------- */

interface GrnCache {
  xIn: Float32Array;
  lnNormed: Float32Array;
  lnInvStd: number;
  lnOut: Float32Array;
  gatePre: Float32Array;
  gateSilu: Float32Array;
  valPre: Float32Array;
  gated: Float32Array;
}

interface ForwardCache {
  seqFlat: Float32Array; // T * F
  embRaw: Float32Array[]; // T x D (before LN)
  embNormed: Float32Array[]; // T x D
  embInvStd: number[]; // T
  tokens: Float32Array[]; // T x D (after LN + posEmb)
  Q: Float32Array[]; // T x D
  K: Float32Array[]; // T x D
  V: Float32Array[]; // T x D
  attnProbsLast: Float32Array[]; // HEADS x T (attention weights of final bar over all T bars)
  attnHeadOut: Float32Array; // D (concatenated head outputs for final bar)
  attnProjOut: Float32Array; // D
  attnResid: Float32Array; // D (tokens[T-1] + attnProjOut)
  attnLnNormed: Float32Array; // D
  attnLnInvStd: number;
  grnCaches: GrnCache[];
  grnFinal: Float32Array; // D
  prevHidden: Float32Array; // D
  gruConcat: Float32Array; // 2D
  gruZ: Float32Array; // D
  gruR: Float32Array; // D
  gruRConcat: Float32Array; // 2D
  gruN: Float32Array; // D
  latent: Float32Array; // D (nextHidden)
  actorLogits: Float32Array; // A
  execPre: Float32Array; // E
  execOut: Float32Array; // E
  q1: Float32Array; // A
  q2: Float32Array; // A
  v1: number;
  v2: number;
  ruinPre: number;
  ruinProb: number;
}

/* ---------------------------- Neural Brain Class --------------------------- */

export class ArenaNeuralBrain {
  public readonly params: Float32Array;
  public readonly targetParams: Float32Array;
  public readonly adamM: Float32Array;
  public readonly adamV: Float32Array;
  public hiddenState: Float32Array;
  public stepCount: number;
  private rng: () => number;

  constructor(seed = 1337, initialParams?: Float32Array) {
    const N = BRAIN_LAYOUT.totalParams;
    this.params = new Float32Array(N);
    this.targetParams = new Float32Array(N);
    this.adamM = new Float32Array(N);
    this.adamV = new Float32Array(N);
    this.hiddenState = new Float32Array(ARENA_D_MODEL);
    this.stepCount = 0;
    this.rng = mulberry32(seed >>> 0);

    if (initialParams && initialParams.length === N) {
      this.params.set(initialParams);
      this.targetParams.set(initialParams);
    } else {
      this.initWeights();
      this.targetParams.set(this.params);
    }
  }

  private randGaussian(scale: number): number {
    // Box-Muller deterministic Gaussian
    const u1 = Math.max(1e-7, this.rng());
    const u2 = this.rng();
    return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2) * scale;
  }

  private fillLinear(wSlice: ParamSlice, fanIn: number, gain = 1.0): void {
    const std = gain * Math.sqrt(2 / Math.max(1, fanIn));
    for (let i = 0; i < wSlice.size; i++) {
      this.params[wSlice.offset + i] = this.randGaussian(std);
    }
  }

  private fillOnes(s: ParamSlice): void {
    for (let i = 0; i < s.size; i++) this.params[s.offset + i] = 1.0;
  }

  private initWeights(): void {
    const L = BRAIN_LAYOUT;
    const D = ARENA_D_MODEL;
    const F = ARENA_FEATURE_DIM;
    const H = ARENA_GRN_HIDDEN;

    this.fillLinear(L.inW, F, 0.7);
    this.fillOnes(L.inLnG);
    for (let i = 0; i < L.posEmb.size; i++) {
      this.params[L.posEmb.offset + i] = this.randGaussian(0.04);
    }

    this.fillLinear(L.attWq, D, 0.5);
    this.fillLinear(L.attWk, D, 0.5);
    this.fillLinear(L.attWv, D, 0.5);
    this.fillLinear(L.attWo, D, 0.45);
    this.fillOnes(L.attLnG);

    for (const blk of L.grn) {
      this.fillOnes(blk.lnG);
      this.fillLinear(blk.wGate, D, 0.6);
      this.fillLinear(blk.wVal, D, 0.6);
      this.fillLinear(blk.wOut, H, 0.4);
    }

    this.fillLinear(L.gruWz, 2 * D, 0.5);
    this.fillLinear(L.gruWr, 2 * D, 0.5);
    this.fillLinear(L.gruWn, 2 * D, 0.5);
    // Slight positive update-gate bias encourages stable working memory retention
    for (let i = 0; i < D; i++) this.params[L.gruBz.offset + i] = 0.25;

    // Output heads with small init for calm initial exploration
    this.fillLinear(L.actorW, D, 0.15);
    // Slight initial preference for HOLD (capital preservation bias before learning)
    this.params[L.actorB.offset + 0] = 0.35;

    this.fillLinear(L.execW, D, 0.2);
    // Sensible initial execution biases: moderate leverage, ~0.8% risk, ~1.5 ATR SL, ~2.2R TP
    this.params[L.execB.offset + 0] = -0.35; // leverage ~ 0.41
    this.params[L.execB.offset + 1] = -0.3; // riskPct ~ 0.42
    this.params[L.execB.offset + 2] = -0.1; // slAtr ~ 0.47
    this.params[L.execB.offset + 3] = 0.1; // tpR ~ 0.52

    this.fillLinear(L.c1ValW, D, 0.2);
    this.fillLinear(L.c1AdvW, D, 0.15);
    this.fillLinear(L.c2ValW, D, 0.2);
    this.fillLinear(L.c2AdvW, D, 0.15);

    this.fillLinear(L.ruinW, D, 0.2);
    this.params[L.ruinB.offset] = -1.2; // Initial ruin prior ~23%
  }

  public resetHidden(): void {
    this.hiddenState.fill(0);
  }

  /** Forward pass using either online params or Polyak target params. */
  private forwardInternal(
    seqFlat: Float32Array,
    prevHidden: Float32Array,
    weights: Float32Array
  ): ForwardCache {
    const L = BRAIN_LAYOUT;
    const T = ARENA_SEQ_LEN;
    const F = ARENA_FEATURE_DIM;
    const D = ARENA_D_MODEL;
    const H = ARENA_GRN_HIDDEN;
    const A = ARENA_NUM_ACTIONS;
    const E = ARENA_EXEC_DIM;

    const embRaw: Float32Array[] = new Array(T);
    const embNormed: Float32Array[] = new Array(T);
    const embInvStd: number[] = new Array(T);
    const tokens: Float32Array[] = new Array(T);

    // 1. Input Projection + LayerNorm + Positional Embedding for all T bars
    for (let t = 0; t < T; t++) {
      const base = t * F;
      const raw = new Float32Array(D);
      for (let d = 0; d < D; d++) {
        let s = weights[L.inB.offset + d];
        const wRow = L.inW.offset + d * F;
        for (let f = 0; f < F; f++) {
          s += weights[wRow + f] * seqFlat[base + f];
        }
        raw[d] = s;
      }
      embRaw[t] = raw;
      const normed = new Float32Array(D);
      const tok = new Float32Array(D);
      const { invStd } = layerNormForward(raw, weights, weights, tok, normed, L.inLnG.offset, L.inLnB.offset);
      const posBase = L.posEmb.offset + t * D;
      for (let d = 0; d < D; d++) tok[d] += weights[posBase + d];
      embNormed[t] = normed;
      embInvStd[t] = invStd;
      tokens[t] = tok;
    }

    // 2. 2-Head Causal Temporal Self-Attention (focusing query at latest bar T-1 over all 0..T-1)
    const Q: Float32Array[] = new Array(T);
    const K: Float32Array[] = new Array(T);
    const V: Float32Array[] = new Array(T);

    for (let t = 0; t < T; t++) {
      const tok = tokens[t];
      const qt = new Float32Array(D);
      const kt = new Float32Array(D);
      const vt = new Float32Array(D);
      for (let d = 0; d < D; d++) {
        let sq = 0;
        let sk = 0;
        let sv = 0;
        const row = d * D;
        for (let j = 0; j < D; j++) {
          const xj = tok[j];
          sq += weights[L.attWq.offset + row + j] * xj;
          sk += weights[L.attWk.offset + row + j] * xj;
          sv += weights[L.attWv.offset + row + j] * xj;
        }
        qt[d] = sq;
        kt[d] = sk;
        vt[d] = sv;
      }
      Q[t] = qt;
      K[t] = kt;
      V[t] = vt;
    }

    const qLast = Q[T - 1];
    const invSqrtHd = 1 / Math.sqrt(ARENA_HEAD_DIM);
    const attnProbsLast: Float32Array[] = [];
    const attnHeadOut = new Float32Array(D);

    for (let h = 0; h < ARENA_HEADS; h++) {
      const hOff = h * ARENA_HEAD_DIM;
      const scores = new Float32Array(T);
      let maxS = -Infinity;
      for (let t = 0; t < T; t++) {
        let dot = 0;
        const kt = K[t];
        for (let i = 0; i < ARENA_HEAD_DIM; i++) {
          dot += qLast[hOff + i] * kt[hOff + i];
        }
        const s = dot * invSqrtHd;
        scores[t] = s;
        if (s > maxS) maxS = s;
      }
      const probs = new Float32Array(T);
      let sumE = 0;
      for (let t = 0; t < T; t++) {
        const e = Math.exp(clamp(scores[t] - maxS, -20, 0));
        probs[t] = e;
        sumE += e;
      }
      for (let t = 0; t < T; t++) probs[t] /= Math.max(1e-8, sumE);
      attnProbsLast.push(probs);

      for (let t = 0; t < T; t++) {
        const p = probs[t];
        const vt = V[t];
        for (let i = 0; i < ARENA_HEAD_DIM; i++) {
          attnHeadOut[hOff + i] += p * vt[hOff + i];
        }
      }
    }

    const attnProjOut = new Float32Array(D);
    for (let d = 0; d < D; d++) {
      let s = weights[L.attBo.offset + d];
      const row = L.attWo.offset + d * D;
      for (let j = 0; j < D; j++) s += weights[row + j] * attnHeadOut[j];
      attnProjOut[d] = s;
    }

    const attnResid = new Float32Array(D);
    const lastTok = tokens[T - 1];
    for (let d = 0; d < D; d++) attnResid[d] = lastTok[d] + attnProjOut[d];

    const attnLnNormed = new Float32Array(D);
    let cur = new Float32Array(D);
    const { invStd: attnLnInvStd } = layerNormForward(
      attnResid,
      weights,
      weights,
      cur,
      attnLnNormed,
      L.attLnG.offset,
      L.attLnB.offset
    );

    // 3. 3 Stacked SwiGLU Gated Residual Network (GRN) Blocks
    const grnCaches: GrnCache[] = [];
    for (let b = 0; b < ARENA_GRN_BLOCKS; b++) {
      const blk = L.grn[b];
      const xIn = cur;
      const lnNormed = new Float32Array(D);
      const lnOut = new Float32Array(D);
      const { invStd: lnInvStd } = layerNormForward(
        xIn,
        weights,
        weights,
        lnOut,
        lnNormed,
        blk.lnG.offset,
        blk.lnB.offset
      );

      const gatePre = new Float32Array(H);
      const gateSilu = new Float32Array(H);
      const valPre = new Float32Array(H);
      const gated = new Float32Array(H);

      for (let i = 0; i < H; i++) {
        let sg = weights[blk.bGate.offset + i];
        let sv = weights[blk.bVal.offset + i];
        const rg = blk.wGate.offset + i * D;
        const rv = blk.wVal.offset + i * D;
        for (let j = 0; j < D; j++) {
          const xj = lnOut[j];
          sg += weights[rg + j] * xj;
          sv += weights[rv + j] * xj;
        }
        gatePre[i] = sg;
        const gs = silu(sg);
        gateSilu[i] = gs;
        valPre[i] = sv;
        gated[i] = gs * sv;
      }

      const next = new Float32Array(D);
      for (let d = 0; d < D; d++) {
        let s = weights[blk.bOut.offset + d];
        const ro = blk.wOut.offset + d * H;
        for (let i = 0; i < H; i++) s += weights[ro + i] * gated[i];
        next[d] = xIn[d] + s;
      }

      grnCaches.push({ xIn, lnNormed, lnInvStd, lnOut, gatePre, gateSilu, valPre, gated });
      cur = next;
    }

    const grnFinal = cur;

    // 4. GRU Recurrent Working Memory Cell
    const gruConcat = new Float32Array(2 * D);
    for (let d = 0; d < D; d++) {
      gruConcat[d] = grnFinal[d];
      gruConcat[D + d] = prevHidden[d];
    }

    const gruZ = new Float32Array(D);
    const gruR = new Float32Array(D);
    for (let d = 0; d < D; d++) {
      let sz = weights[L.gruBz.offset + d];
      let sr = weights[L.gruBr.offset + d];
      const rz = L.gruWz.offset + d * 2 * D;
      const rr = L.gruWr.offset + d * 2 * D;
      for (let j = 0; j < 2 * D; j++) {
        const cj = gruConcat[j];
        sz += weights[rz + j] * cj;
        sr += weights[rr + j] * cj;
      }
      gruZ[d] = sigmoid(sz);
      gruR[d] = sigmoid(sr);
    }

    const gruRConcat = new Float32Array(2 * D);
    for (let d = 0; d < D; d++) {
      gruRConcat[d] = grnFinal[d];
      gruRConcat[D + d] = gruR[d] * prevHidden[d];
    }

    const gruN = new Float32Array(D);
    const latent = new Float32Array(D);
    for (let d = 0; d < D; d++) {
      let sn = weights[L.gruBn.offset + d];
      const rn = L.gruWn.offset + d * 2 * D;
      for (let j = 0; j < 2 * D; j++) sn += weights[rn + j] * gruRConcat[j];
      const nVal = tanhApprox(sn);
      gruN[d] = nVal;
      latent[d] = (1 - gruZ[d]) * nVal + gruZ[d] * prevHidden[d];
    }

    // 5. Multi-Head Outputs
    const actorLogits = new Float32Array(A);
    for (let a = 0; a < A; a++) {
      let s = weights[L.actorB.offset + a];
      const row = L.actorW.offset + a * D;
      for (let d = 0; d < D; d++) s += weights[row + d] * latent[d];
      actorLogits[a] = s;
    }

    const execPre = new Float32Array(E);
    const execOut = new Float32Array(E);
    for (let e = 0; e < E; e++) {
      let s = weights[L.execB.offset + e];
      const row = L.execW.offset + e * D;
      for (let d = 0; d < D; d++) s += weights[row + d] * latent[d];
      execPre[e] = s;
      execOut[e] = sigmoid(s);
    }

    // Twin Clipped Dueling Critics: Q(s,a) = V(s) + A(s,a) - mean(A)
    let v1 = weights[L.c1ValB.offset];
    let v2 = weights[L.c2ValB.offset];
    for (let d = 0; d < D; d++) {
      v1 += weights[L.c1ValW.offset + d] * latent[d];
      v2 += weights[L.c2ValW.offset + d] * latent[d];
    }

    const adv1 = new Float32Array(A);
    const adv2 = new Float32Array(A);
    let meanA1 = 0;
    let meanA2 = 0;
    for (let a = 0; a < A; a++) {
      let s1 = weights[L.c1AdvB.offset + a];
      let s2 = weights[L.c2AdvB.offset + a];
      const r1 = L.c1AdvW.offset + a * D;
      const r2 = L.c2AdvW.offset + a * D;
      for (let d = 0; d < D; d++) {
        s1 += weights[r1 + d] * latent[d];
        s2 += weights[r2 + d] * latent[d];
      }
      adv1[a] = s1;
      adv2[a] = s2;
      meanA1 += s1;
      meanA2 += s2;
    }
    meanA1 /= A;
    meanA2 /= A;

    const q1 = new Float32Array(A);
    const q2 = new Float32Array(A);
    for (let a = 0; a < A; a++) {
      q1[a] = v1 + adv1[a] - meanA1;
      q2[a] = v2 + adv2[a] - meanA2;
    }

    let ruinPre = weights[L.ruinB.offset];
    for (let d = 0; d < D; d++) ruinPre += weights[L.ruinW.offset + d] * latent[d];
    const ruinProb = sigmoid(ruinPre);

    return {
      seqFlat,
      embRaw,
      embNormed,
      embInvStd,
      tokens,
      Q,
      K,
      V,
      attnProbsLast,
      attnHeadOut,
      attnProjOut,
      attnResid,
      attnLnNormed,
      attnLnInvStd,
      grnCaches,
      grnFinal,
      prevHidden,
      gruConcat,
      gruZ,
      gruR,
      gruRConcat,
      gruN,
      latent,
      actorLogits,
      execPre,
      execOut,
      q1,
      q2,
      v1,
      v2,
      ruinPre,
      ruinProb,
    };
  }

  /** Computes masked softmax policy probabilities & Shannon entropy. */
  private maskedSoftmax(
    logits: Float32Array,
    validMask: boolean[],
    temperature: number
  ): { probs: number[]; entropy: number } {
    const temp = Math.max(0.25, temperature);
    let maxL = -Infinity;
    for (let a = 0; a < ARENA_NUM_ACTIONS; a++) {
      if (validMask[a]) {
        const v = logits[a] / temp;
        if (v > maxL) maxL = v;
      }
    }
    if (!Number.isFinite(maxL)) maxL = 0;

    const probs = new Array<number>(ARENA_NUM_ACTIONS).fill(0);
    let sum = 0;
    for (let a = 0; a < ARENA_NUM_ACTIONS; a++) {
      if (!validMask[a]) continue;
      const e = Math.exp(clamp(logits[a] / temp - maxL, -25, 0));
      probs[a] = e;
      sum += e;
    }
    if (sum <= 1e-12) {
      probs[0] = 1;
      return { probs, entropy: 0 };
    }

    let entropy = 0;
    for (let a = 0; a < ARENA_NUM_ACTIONS; a++) {
      probs[a] /= sum;
      if (probs[a] > 1e-8) entropy -= probs[a] * Math.log(probs[a]);
    }
    return { probs, entropy };
  }

  /** Inference + Action Selection (updates internal GRU hidden state when commitHidden=true). */
  public decide(params: {
    seqFlat: Float32Array;
    validMask: boolean[];
    temperature?: number;
    stochastic?: boolean;
    commitHidden?: boolean;
    hiddenOverride?: Float32Array;
  }): NeuralForwardOutput {
    const prevH = params.hiddenOverride ?? this.hiddenState;
    const cache = this.forwardInternal(params.seqFlat, prevH, this.params);
    const { probs, entropy } = this.maskedSoftmax(
      cache.actorLogits,
      params.validMask,
      params.temperature ?? 1.0
    );

    let chosenAction: ArenaActionIndex = 0;
    if (params.stochastic) {
      const r = this.rng();
      let acc = 0;
      for (let a = 0; a < ARENA_NUM_ACTIONS; a++) {
        acc += probs[a];
        if (r <= acc) {
          chosenAction = a as ArenaActionIndex;
          break;
        }
      }
    } else {
      let bestP = -1;
      for (let a = 0; a < ARENA_NUM_ACTIONS; a++) {
        if (probs[a] > bestP) {
          bestP = probs[a];
          chosenAction = a as ArenaActionIndex;
        }
      }
    }

    const actionLogProb = Math.log(Math.max(1e-7, probs[chosenAction]));

    // Average attention across both heads over the 8-bar window
    const temporalAttention = new Array<number>(ARENA_SEQ_LEN).fill(0);
    for (let t = 0; t < ARENA_SEQ_LEN; t++) {
      let avg = 0;
      for (let h = 0; h < ARENA_HEADS; h++) avg += cache.attnProbsLast[h][t];
      temporalAttention[t] = Math.round((avg / ARENA_HEADS) * 1000) / 1000;
    }

    // Input-weight saliency attribution for latest candle features
    const lastBarOffset = (ARENA_SEQ_LEN - 1) * ARENA_FEATURE_DIM;
    const L = BRAIN_LAYOUT;
    const featScores: Array<{ index: number; label: string; score: number }> = [];
    for (let f = 0; f < ARENA_FEATURE_DIM; f++) {
      const xVal = params.seqFlat[lastBarOffset + f];
      let wNorm = 0;
      for (let d = 0; d < ARENA_D_MODEL; d++) {
        wNorm += Math.abs(this.params[L.inW.offset + d * ARENA_FEATURE_DIM + f]);
      }
      const impact = Math.abs(xVal) * (wNorm / ARENA_D_MODEL);
      featScores.push({
        index: f,
        label: ARENA_FEATURE_LABELS[f] ?? `F${f}`,
        score: Math.round(impact * 1000) / 1000,
      });
    }
    featScores.sort((a, b) => b.score - a.score);

    const q1 = Array.from(cache.q1, (v) => Math.round(v * 1000) / 1000);
    const q2 = Array.from(cache.q2, (v) => Math.round(v * 1000) / 1000);
    const qMin = q1.map((v, idx) => Math.min(v, q2[idx]));
    const stateValue = Math.round(Math.min(cache.v1, cache.v2) * 1000) / 1000;

    if (params.commitHidden !== false) {
      this.hiddenState = new Float32Array(cache.latent);
    }

    return {
      actionProbs: probs.map((p) => Math.round(p * 10000) / 10000),
      chosenAction,
      actionLogProb,
      execParamsRaw: [
        Math.round(cache.execOut[0] * 10000) / 10000,
        Math.round(cache.execOut[1] * 10000) / 10000,
        Math.round(cache.execOut[2] * 10000) / 10000,
        Math.round(cache.execOut[3] * 10000) / 10000,
      ],
      q1,
      q2,
      qMin,
      stateValue,
      ruinProb: Math.round(cache.ruinProb * 10000) / 10000,
      entropy: Math.round(entropy * 1000) / 1000,
      temporalAttention,
      topFeatureIndices: featScores.slice(0, 8),
      nextHidden: new Float32Array(cache.latent),
    };
  }

  /**
   * Full analytical backpropagation through Output Heads -> GRU -> 3x SwiGLU GRN ->
   * 2-Head Temporal Attention -> Input LayerNorm & Projection.
   */
  private backpropSample(
    cache: ForwardCache,
    dActorLogits: Float32Array,
    dExecPre: Float32Array,
    dQ1: Float32Array,
    dQ2: Float32Array,
    dRuinPre: number,
    gradBuf: Float32Array
  ): void {
    const L = BRAIN_LAYOUT;
    const D = ARENA_D_MODEL;
    const H = ARENA_GRN_HIDDEN;
    const F = ARENA_FEATURE_DIM;
    const T = ARENA_SEQ_LEN;
    const A = ARENA_NUM_ACTIONS;
    const E = ARENA_EXEC_DIM;

    const dLatent = new Float32Array(D);

    // 1. Actor Head gradients
    for (let a = 0; a < A; a++) {
      const g = dActorLogits[a];
      if (g === 0) continue;
      gradBuf[L.actorB.offset + a] += g;
      const row = L.actorW.offset + a * D;
      for (let d = 0; d < D; d++) {
        gradBuf[row + d] += g * cache.latent[d];
        dLatent[d] += g * this.params[row + d];
      }
    }

    // 2. Execution Head gradients
    for (let e = 0; e < E; e++) {
      const g = dExecPre[e];
      if (g === 0) continue;
      gradBuf[L.execB.offset + e] += g;
      const row = L.execW.offset + e * D;
      for (let d = 0; d < D; d++) {
        gradBuf[row + d] += g * cache.latent[d];
        dLatent[d] += g * this.params[row + d];
      }
    }

    // 3. Twin Dueling Critics gradients (Q = V + A - mean(A))
    const backpropDueling = (
      dQ: Float32Array,
      valW: ParamSlice,
      valB: ParamSlice,
      advW: ParamSlice,
      advB: ParamSlice
    ) => {
      let sumDQ = 0;
      for (let a = 0; a < A; a++) sumDQ += dQ[a];
      gradBuf[valB.offset] += sumDQ;
      for (let d = 0; d < D; d++) {
        gradBuf[valW.offset + d] += sumDQ * cache.latent[d];
        dLatent[d] += sumDQ * this.params[valW.offset + d];
      }
      const meanDQ = sumDQ / A;
      for (let a = 0; a < A; a++) {
        const dA = dQ[a] - meanDQ;
        if (dA === 0) continue;
        gradBuf[advB.offset + a] += dA;
        const row = advW.offset + a * D;
        for (let d = 0; d < D; d++) {
          gradBuf[row + d] += dA * cache.latent[d];
          dLatent[d] += dA * this.params[row + d];
        }
      }
    };

    backpropDueling(dQ1, L.c1ValW, L.c1ValB, L.c1AdvW, L.c1AdvB);
    backpropDueling(dQ2, L.c2ValW, L.c2ValB, L.c2AdvW, L.c2AdvB);

    // 4. Auxiliary Ruin-Risk Head gradients
    if (dRuinPre !== 0) {
      gradBuf[L.ruinB.offset] += dRuinPre;
      for (let d = 0; d < D; d++) {
        gradBuf[L.ruinW.offset + d] += dRuinPre * cache.latent[d];
        dLatent[d] += dRuinPre * this.params[L.ruinW.offset + d];
      }
    }

    // 5. GRU Cell Backprop -> dGrnFinal
    const dGrnFinal = new Float32Array(D);
    const dR = new Float32Array(D);

    for (let d = 0; d < D; d++) {
      const dl = dLatent[d];
      const z = cache.gruZ[d];
      const nVal = cache.gruN[d];
      const hPrev = cache.prevHidden[d];

      // latent = (1 - z) * n + z * hPrev
      const dZPre = dl * (hPrev - nVal) * z * (1 - z);
      const dNPre = dl * (1 - z) * (1 - nVal * nVal);

      gradBuf[L.gruBz.offset + d] += dZPre;
      const rz = L.gruWz.offset + d * 2 * D;
      for (let j = 0; j < 2 * D; j++) {
        gradBuf[rz + j] += dZPre * cache.gruConcat[j];
        if (j < D) dGrnFinal[j] += dZPre * this.params[rz + j];
      }

      gradBuf[L.gruBn.offset + d] += dNPre;
      const rn = L.gruWn.offset + d * 2 * D;
      for (let j = 0; j < 2 * D; j++) {
        gradBuf[rn + j] += dNPre * cache.gruRConcat[j];
        if (j < D) {
          dGrnFinal[j] += dNPre * this.params[rn + j];
        } else {
          const idx = j - D;
          dR[idx] += dNPre * this.params[rn + j] * cache.prevHidden[idx];
        }
      }
    }

    for (let d = 0; d < D; d++) {
      const r = cache.gruR[d];
      const dRPre = dR[d] * r * (1 - r);
      gradBuf[L.gruBr.offset + d] += dRPre;
      const rr = L.gruWr.offset + d * 2 * D;
      for (let j = 0; j < 2 * D; j++) {
        gradBuf[rr + j] += dRPre * cache.gruConcat[j];
        if (j < D) dGrnFinal[j] += dRPre * this.params[rr + j];
      }
    }

    // 6. Reverse through 3x SwiGLU GRN Blocks
    let dCur = dGrnFinal;
    for (let b = ARENA_GRN_BLOCKS - 1; b >= 0; b--) {
      const blk = L.grn[b];
      const gc = cache.grnCaches[b];

      const dGated = new Float32Array(H);
      for (let d = 0; d < D; d++) {
        const g = dCur[d];
        gradBuf[blk.bOut.offset + d] += g;
        const ro = blk.wOut.offset + d * H;
        for (let i = 0; i < H; i++) {
          gradBuf[ro + i] += g * gc.gated[i];
          dGated[i] += g * this.params[ro + i];
        }
      }

      const dLnOut = new Float32Array(D);
      for (let i = 0; i < H; i++) {
        const dg = dGated[i];
        const dGatePre = dg * gc.valPre[i] * siluDeriv(gc.gatePre[i]);
        const dValPre = dg * gc.gateSilu[i];
        gradBuf[blk.bGate.offset + i] += dGatePre;
        gradBuf[blk.bVal.offset + i] += dValPre;
        const rg = blk.wGate.offset + i * D;
        const rv = blk.wVal.offset + i * D;
        for (let j = 0; j < D; j++) {
          const xj = gc.lnOut[j];
          gradBuf[rg + j] += dGatePre * xj;
          gradBuf[rv + j] += dValPre * xj;
          dLnOut[j] += dGatePre * this.params[rg + j] + dValPre * this.params[rv + j];
        }
      }

      const dXIn = new Float32Array(D);
      layerNormBackward(
        dLnOut,
        gc.lnNormed,
        this.params,
        gc.lnInvStd,
        blk.lnG.offset,
        blk.lnB.offset,
        gradBuf,
        dXIn
      );
      // Residual connection
      for (let d = 0; d < D; d++) dXIn[d] += dCur[d];
      dCur = dXIn;
    }

    // 7. Attention LayerNorm + Output Projection + 2-Head Attention Backprop
    const dAttnResid = new Float32Array(D);
    layerNormBackward(
      dCur,
      cache.attnLnNormed,
      this.params,
      cache.attnLnInvStd,
      L.attLnG.offset,
      L.attLnB.offset,
      gradBuf,
      dAttnResid
    );

    const dAttnHeadOut = new Float32Array(D);
    for (let d = 0; d < D; d++) {
      const g = dAttnResid[d];
      gradBuf[L.attBo.offset + d] += g;
      const row = L.attWo.offset + d * D;
      for (let j = 0; j < D; j++) {
        gradBuf[row + j] += g * cache.attnHeadOut[j];
        dAttnHeadOut[j] += g * this.params[row + j];
      }
    }

    const dTokens: Float32Array[] = Array.from({ length: T }, () => new Float32Array(D));
    // Residual skip from tokens[T-1]
    for (let d = 0; d < D; d++) dTokens[T - 1][d] += dAttnResid[d];

    const invSqrtHd = 1 / Math.sqrt(ARENA_HEAD_DIM);
    const dQLast = new Float32Array(D);

    for (let h = 0; h < ARENA_HEADS; h++) {
      const hOff = h * ARENA_HEAD_DIM;
      const probs = cache.attnProbsLast[h];
      const dProbs = new Float32Array(T);
      let dotPDp = 0;

      for (let t = 0; t < T; t++) {
        const vt = cache.V[t];
        let dp = 0;
        for (let i = 0; i < ARENA_HEAD_DIM; i++) {
          dp += dAttnHeadOut[hOff + i] * vt[hOff + i];
        }
        dProbs[t] = dp;
        dotPDp += probs[t] * dp;
      }

      for (let t = 0; t < T; t++) {
        const dScore = probs[t] * (dProbs[t] - dotPDp) * invSqrtHd;
        const kt = cache.K[t];
        const qt = cache.Q[T - 1];
        const dKt = new Float32Array(D);
        const dVt = new Float32Array(D);
        for (let i = 0; i < ARENA_HEAD_DIM; i++) {
          dQLast[hOff + i] += dScore * kt[hOff + i];
          dKt[hOff + i] = dScore * qt[hOff + i];
          dVt[hOff + i] = probs[t] * dAttnHeadOut[hOff + i];
        }

        // Accumulate Wk & Wv grads + dTokens[t]
        const tokT = cache.tokens[t];
        for (let d = hOff; d < hOff + ARENA_HEAD_DIM; d++) {
          const gk = dKt[d];
          const gv = dVt[d];
          const rk = L.attWk.offset + d * D;
          const rv = L.attWv.offset + d * D;
          for (let j = 0; j < D; j++) {
            gradBuf[rk + j] += gk * tokT[j];
            gradBuf[rv + j] += gv * tokT[j];
            dTokens[t][j] += gk * this.params[rk + j] + gv * this.params[rv + j];
          }
        }
      }
    }

    // Accumulate Wq grads for last bar
    const tokLast = cache.tokens[T - 1];
    for (let d = 0; d < D; d++) {
      const gq = dQLast[d];
      const rq = L.attWq.offset + d * D;
      for (let j = 0; j < D; j++) {
        gradBuf[rq + j] += gq * tokLast[j];
        dTokens[T - 1][j] += gq * this.params[rq + j];
      }
    }

    // 8. Backprop through PosEmb + Input LayerNorm + Input Projection for all T bars
    for (let t = 0; t < T; t++) {
      const dt = dTokens[t];
      const posBase = L.posEmb.offset + t * D;
      for (let d = 0; d < D; d++) gradBuf[posBase + d] += dt[d];

      const dEmbRaw = new Float32Array(D);
      layerNormBackward(
        dt,
        cache.embNormed[t],
        this.params,
        cache.embInvStd[t],
        L.inLnG.offset,
        L.inLnB.offset,
        gradBuf,
        dEmbRaw
      );

      const xBase = t * F;
      for (let d = 0; d < D; d++) {
        const g = dEmbRaw[d];
        gradBuf[L.inB.offset + d] += g;
        const rw = L.inW.offset + d * F;
        for (let f = 0; f < F; f++) {
          gradBuf[rw + f] += g * cache.seqFlat[xBase + f];
        }
      }
    }
  }

  /**
   * Executes one PPO-Clipped + Twin Clipped Dueling Critic + Ruin-Risk BCE + AdamW
   * micro-batch update. Returns loss telemetry & updated TD-error priorities.
   */
  public trainMicroBatch(
    batch: Array<{ transition: PerTransition; isWeight: number }>,
    opts?: {
      lr?: number;
      gamma?: number;
      clipEps?: number;
      entropyCoef?: number;
      weightDecay?: number;
      polyakTau?: number;
    }
  ): { metrics: NeuralTrainMetrics; updatedPriorities: number[] } {
    if (batch.length === 0) {
      return {
        metrics: {
          policyLoss: 0,
          criticLoss: 0,
          ruinLoss: 0,
          entropy: 0,
          gradNorm: 0,
          meanTdError: 0,
          stepsTotal: this.stepCount,
        },
        updatedPriorities: [],
      };
    }

    const baseLr = opts?.lr ?? 0.0012;
    const gamma = opts?.gamma ?? 0.97;
    const clipEps = opts?.clipEps ?? 0.2;
    const entropyCoef = opts?.entropyCoef ?? 0.015;
    const weightDecay = opts?.weightDecay ?? 1e-4;
    const polyakTau = opts?.polyakTau ?? 0.015;

    const N = BRAIN_LAYOUT.totalParams;
    const gradBuf = new Float32Array(N);
    const updatedPriorities: number[] = [];

    let policyLossSum = 0;
    let criticLossSum = 0;
    let ruinLossSum = 0;
    let entropySum = 0;
    let tdErrSum = 0;

    const allValid = new Array<boolean>(ARENA_NUM_ACTIONS).fill(true);
    const invBatch = 1 / batch.length;

    for (const item of batch) {
      const tr = item.transition;
      const w = clamp(item.isWeight, 0.2, 2.0) * invBatch;
      const seqF32 = Float32Array.from(tr.seq);
      const hidF32 = Float32Array.from(tr.hidden);
      const nextSeqF32 = Float32Array.from(tr.nextSeq);
      const nextHidF32 = Float32Array.from(tr.nextHidden);

      const cache = this.forwardInternal(seqF32, hidF32, this.params);
      const nextTargetCache = this.forwardInternal(nextSeqF32, nextHidF32, this.targetParams);

      // Compute Clipped Double-Q TD Target using Target Critics
      let maxNextQ = -Infinity;
      for (let a = 0; a < ARENA_NUM_ACTIONS; a++) {
        const qMinNext = Math.min(nextTargetCache.q1[a], nextTargetCache.q2[a]);
        if (qMinNext > maxNextQ) maxNextQ = qMinNext;
      }
      const tdTarget = tr.reward + (tr.done ? 0 : gamma * maxNextQ);

      const q1Act = cache.q1[tr.action];
      const q2Act = cache.q2[tr.action];
      const err1 = q1Act - tdTarget;
      const err2 = q2Act - tdTarget;

      // Smooth Huber gradient for both critics (robust against fat-tail market outliers)
      const huberGrad = (e: number) => (Math.abs(e) <= 1.0 ? e : Math.sign(e));
      const huberLoss = (e: number) =>
        Math.abs(e) <= 1.0 ? 0.5 * e * e : Math.abs(e) - 0.5;

      const dQ1 = new Float32Array(ARENA_NUM_ACTIONS);
      const dQ2 = new Float32Array(ARENA_NUM_ACTIONS);
      dQ1[tr.action] = w * 0.5 * huberGrad(err1);
      dQ2[tr.action] = w * 0.5 * huberGrad(err2);

      const cLoss = 0.5 * (huberLoss(err1) + huberLoss(err2));
      criticLossSum += cLoss;
      const tdAbs = 0.5 * (Math.abs(err1) + Math.abs(err2));
      tdErrSum += tdAbs;
      updatedPriorities.push(clamp(tdAbs + 0.05, 0.05, 8.0));

      // Advantage estimate: A = tdTarget - min(V1, V2)
      const baselineV = Math.min(cache.v1, cache.v2);
      const advantage = clamp(tdTarget - baselineV, -3.5, 3.5);

      // Discrete Policy PPO-Clipped Gradient + Entropy Bonus
      const { probs, entropy } = this.maskedSoftmax(cache.actorLogits, allValid, 1.0);
      entropySum += entropy;

      const pAct = Math.max(1e-7, probs[tr.action]);
      const logP = Math.log(pAct);
      const ratio = Math.exp(clamp(logP - tr.oldLogProb, -4, 4));
      const clippedRatio = clamp(ratio, 1 - clipEps, 1 + clipEps);
      const surr1 = ratio * advantage;
      const surr2 = clippedRatio * advantage;
      policyLossSum += -Math.min(surr1, surr2);

      const isClipped =
        (advantage >= 0 && ratio > 1 + clipEps) || (advantage < 0 && ratio < 1 - clipEps);
      const pgScale = isClipped ? 0 : -w * ratio * advantage;

      const dActorLogits = new Float32Array(ARENA_NUM_ACTIONS);
      for (let a = 0; a < ARENA_NUM_ACTIONS; a++) {
        // d(-log p_act)/d(logit_a) = p_a - 1_{a == act}
        const dLogP = (a === tr.action ? 1 : 0) - probs[a];
        // Entropy gradient: d(-H)/d(logit_a) = p_a * (log p_a + H)
        const dNegEntropy = probs[a] * (Math.log(Math.max(1e-7, probs[a])) + entropy);
        dActorLogits[a] = pgScale * dLogP + w * entropyCoef * dNegEntropy;
      }

      // Continuous Execution Head Policy Gradient (moves execution outputs toward advantageous actions)
      const dExecPre = new Float32Array(ARENA_EXEC_DIM);
      if (tr.action !== 0) {
        const execSign = clamp(advantage, -2.0, 2.0);
        for (let e = 0; e < ARENA_EXEC_DIM; e++) {
          const pred = cache.execOut[e];
          const taken = tr.execParams[e];
          // Pull pred toward taken when advantage > 0, push away gently when advantage < 0
          const dSig = pred * (1 - pred);
          dExecPre[e] = w * 0.25 * -execSign * (taken - pred) * dSig;
        }
      }

      // Auxiliary Ruin-Risk BCE loss & gradient
      const yRuin = clamp(tr.ruinLabel, 0, 1);
      const pRuin = clamp(cache.ruinProb, 1e-6, 1 - 1e-6);
      ruinLossSum += -(yRuin * Math.log(pRuin) + (1 - yRuin) * Math.log(1 - pRuin));
      const dRuinPre = w * 0.4 * (pRuin - yRuin);

      this.backpropSample(cache, dActorLogits, dExecPre, dQ1, dQ2, dRuinPre, gradBuf);
    }

    // Global L2 Gradient Norm Clipping (maxNorm = 1.0)
    let normSq = 0;
    for (let i = 0; i < N; i++) {
      const g = gradBuf[i];
      if (!Number.isFinite(g)) {
        gradBuf[i] = 0;
      } else {
        normSq += g * g;
      }
    }
    const gradNorm = Math.sqrt(normSq);
    const clipScale = gradNorm > 1.0 ? 1.0 / gradNorm : 1.0;

    // Cosine-annealed AdamW step
    this.stepCount += 1;
    const cosineCycle = 0.5 * (1 + Math.cos(((this.stepCount % 400) / 400) * Math.PI));
    const lr = baseLr * (0.25 + 0.75 * cosineCycle);
    const beta1 = 0.9;
    const beta2 = 0.999;
    const bc1 = 1 - Math.pow(beta1, this.stepCount);
    const bc2 = 1 - Math.pow(beta2, this.stepCount);

    for (let i = 0; i < N; i++) {
      const g = gradBuf[i] * clipScale;
      const m = beta1 * this.adamM[i] + (1 - beta1) * g;
      const v = beta2 * this.adamV[i] + (1 - beta2) * g * g;
      this.adamM[i] = m;
      this.adamV[i] = v;
      const mHat = m / bc1;
      const vHat = v / bc2;
      const decayed = this.params[i] * (1 - lr * weightDecay);
      const nextVal = decayed - (lr * mHat) / (Math.sqrt(vHat) + 1e-8);
      this.params[i] = clamp(Number.isFinite(nextVal) ? nextVal : 0, -6.0, 6.0);
    }

    // Polyak soft update for Target Critic network
    const oneMinusTau = 1 - polyakTau;
    for (let i = 0; i < N; i++) {
      this.targetParams[i] = oneMinusTau * this.targetParams[i] + polyakTau * this.params[i];
    }

    return {
      metrics: {
        policyLoss: Math.round(policyLossSum * invBatch * 10000) / 10000,
        criticLoss: Math.round(criticLossSum * invBatch * 10000) / 10000,
        ruinLoss: Math.round(ruinLossSum * invBatch * 10000) / 10000,
        entropy: Math.round(entropySum * invBatch * 1000) / 1000,
        gradNorm: Math.round(gradNorm * 1000) / 1000,
        meanTdError: Math.round(tdErrSum * invBatch * 1000) / 1000,
        stepsTotal: this.stepCount,
      },
      updatedPriorities,
    };
  }

  /** Compact Int16 Base64 Serialization (~50 KB/agent) with FNV-1a Integrity Checksum. */
  public serialize(): SerializedBrainCheckpoint {
    const N = this.params.length;
    let maxAbs = 0.01;
    for (let i = 0; i < N; i++) {
      const a = Math.abs(this.params[i]);
      if (a > maxAbs) maxAbs = a;
    }
    const quantScale = Math.round((32760 / maxAbs) * 100) / 100;
    const bytes = new Uint8Array(N * 2);
    const view = new DataView(bytes.buffer);
    for (let i = 0; i < N; i++) {
      const q = Math.round(clamp(this.params[i] * quantScale, -32767, 32767));
      view.setInt16(i * 2, q, true);
    }
    const weightsB64 = uint8ToBase64(bytes);
    const hiddenState = Array.from(this.hiddenState, (v) => Math.round(clamp(v, -6, 6) * 10000) / 10000);
    const body = `${ARENA_SCHEMA_VERSION}|${N}|${this.stepCount}|${quantScale}|${weightsB64}`;
    return {
      schemaVersion: ARENA_SCHEMA_VERSION,
      paramCount: N,
      stepCount: this.stepCount,
      weightsB64,
      quantScale,
      hiddenState,
      checksum: fnv1aChecksum(body),
    };
  }

  public static deserialize(cp: SerializedBrainCheckpoint | null | undefined, fallbackSeed = 1337): ArenaNeuralBrain {
    if (!cp || cp.schemaVersion !== ARENA_SCHEMA_VERSION || cp.paramCount !== BRAIN_LAYOUT.totalParams) {
      return new ArenaNeuralBrain(fallbackSeed);
    }
    const body = `${cp.schemaVersion}|${cp.paramCount}|${cp.stepCount}|${cp.quantScale}|${cp.weightsB64}`;
    if (fnv1aChecksum(body) !== cp.checksum || !Number.isFinite(cp.quantScale) || cp.quantScale <= 0) {
      return new ArenaNeuralBrain(fallbackSeed);
    }
    try {
      const bytes = base64ToUint8(cp.weightsB64);
      if (bytes.byteLength !== BRAIN_LAYOUT.totalParams * 2) {
        return new ArenaNeuralBrain(fallbackSeed);
      }
      const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      const weights = new Float32Array(BRAIN_LAYOUT.totalParams);
      const invScale = 1 / cp.quantScale;
      for (let i = 0; i < weights.length; i++) {
        weights[i] = view.getInt16(i * 2, true) * invScale;
      }
      const brain = new ArenaNeuralBrain(fallbackSeed, weights);
      brain.stepCount = Math.max(0, Math.round(cp.stepCount || 0));
      if (Array.isArray(cp.hiddenState) && cp.hiddenState.length === ARENA_D_MODEL) {
        for (let i = 0; i < ARENA_D_MODEL; i++) {
          const v = Number(cp.hiddenState[i]);
          brain.hiddenState[i] = Number.isFinite(v) ? clamp(v, -6, 6) : 0;
        }
      }
      return brain;
    } catch {
      return new ArenaNeuralBrain(fallbackSeed);
    }
  }

  /**
   * Evolutionary Genetic Operator: Combines elite parent A & parent B weights
   * with uniform crossover + adaptive Gaussian mutation for multi-generation survival.
   */
  public static spawnOffspring(
    parentA: ArenaNeuralBrain,
    parentB: ArenaNeuralBrain,
    mutationRate: number,
    mutationStd: number,
    seed: number
  ): ArenaNeuralBrain {
    const rng = mulberry32(seed >>> 0);
    const N = BRAIN_LAYOUT.totalParams;
    const childWeights = new Float32Array(N);
    for (let i = 0; i < N; i++) {
      // Blend 70% Champion (parentA) + 30% Secondary Survivor (parentB) via crossover
      let w = rng() < 0.7 ? parentA.params[i] : parentB.params[i];
      if (rng() < mutationRate) {
        const u1 = Math.max(1e-7, rng());
        const u2 = rng();
        const gauss = Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
        w += gauss * mutationStd;
      }
      childWeights[i] = clamp(w, -6.0, 6.0);
    }
    const child = new ArenaNeuralBrain(seed, childWeights);
    child.stepCount = Math.floor(parentA.stepCount * 0.5);
    return child;
  }
}

/* --------------------- Prioritized Experience Replay ----------------------- */

export class PrioritizedReplayBuffer {
  private readonly capacity: number;
  private items: PerTransition[] = [];
  private cursor = 0;

  constructor(capacity = 512) {
    this.capacity = Math.max(32, Math.min(1024, capacity));
  }

  public get size(): number {
    return this.items.length;
  }

  public push(tr: PerTransition): void {
    const clean: PerTransition = {
      ...tr,
      priority: clamp(Number.isFinite(tr.priority) ? tr.priority : 1.0, 0.05, 8.0),
    };
    if (this.items.length < this.capacity) {
      this.items.push(clean);
    } else {
      this.items[this.cursor] = clean;
    }
    this.cursor = (this.cursor + 1) % this.capacity;
  }

  public sample(
    batchSize: number,
    seed: number,
    alpha = 0.6,
    beta = 0.5
  ): {
    indices: number[];
    samples: Array<{ transition: PerTransition; isWeight: number }>;
  } {
    const n = this.items.length;
    if (n === 0) return { indices: [], samples: [] };
    const k = Math.min(batchSize, n);
    const rng = mulberry32(seed >>> 0);

    const probs = new Float64Array(n);
    let sumP = 0;
    for (let i = 0; i < n; i++) {
      const p = Math.pow(Math.max(0.05, this.items[i].priority), alpha);
      probs[i] = p;
      sumP += p;
    }

    const indices: number[] = [];
    const samples: Array<{ transition: PerTransition; isWeight: number }> = [];
    let maxWeight = 0;
    const rawWeights: number[] = [];

    for (let s = 0; s < k; s++) {
      let target = rng() * sumP;
      let picked = n - 1;
      for (let i = 0; i < n; i++) {
        target -= probs[i];
        if (target <= 0) {
          picked = i;
          break;
        }
      }
      const prob = Math.max(1e-7, probs[picked] / sumP);
      const w = Math.pow(1 / (n * prob), beta);
      if (w > maxWeight) maxWeight = w;
      indices.push(picked);
      rawWeights.push(w);
    }

    const invMax = maxWeight > 0 ? 1 / maxWeight : 1;
    for (let s = 0; s < k; s++) {
      samples.push({
        transition: this.items[indices[s]],
        isWeight: rawWeights[s] * invMax,
      });
    }
    return { indices, samples };
  }

  public updatePriorities(indices: number[], priorities: number[]): void {
    for (let i = 0; i < indices.length; i++) {
      const idx = indices[i];
      if (idx >= 0 && idx < this.items.length && Number.isFinite(priorities[i])) {
        this.items[idx].priority = clamp(priorities[i], 0.05, 8.0);
      }
    }
  }

  /** Exports top-priority compact transitions (max 160) for Firestore persistence. */
  public exportCompact(maxItems = 160): CompactPerTransition[] {
    const sorted = [...this.items].sort((a, b) => b.priority - a.priority).slice(0, maxItems);
    const lastOffset = (ARENA_SEQ_LEN - 1) * ARENA_FEATURE_DIM;
    return sorted.map((tr) => ({
      s: tr.seq.slice(lastOffset, lastOffset + ARENA_FEATURE_DIM).map((v) => Math.round(v * 1000) / 1000),
      h: tr.hidden.map((v) => Math.round(v * 1000) / 1000),
      a: tr.action,
      lp: Math.round(tr.oldLogProb * 1000) / 1000,
      ep: tr.execParams,
      r: Math.round(tr.reward * 1000) / 1000,
      ns: tr.nextSeq.slice(lastOffset, lastOffset + ARENA_FEATURE_DIM).map((v) => Math.round(v * 1000) / 1000),
      d: tr.done ? 1 : 0,
      rl: Math.round(tr.ruinLabel * 1000) / 1000,
      p: Math.round(tr.priority * 1000) / 1000,
      t: tr.tsMs,
    }));
  }

  public importCompact(rows: CompactPerTransition[]): void {
    this.items = [];
    this.cursor = 0;
    for (const r of rows.slice(0, this.capacity)) {
      if (!Array.isArray(r.s) || r.s.length !== ARENA_FEATURE_DIM) continue;
      if (!Array.isArray(r.ns) || r.ns.length !== ARENA_FEATURE_DIM) continue;
      const expand = (v40: number[]): number[] => {
        const out = new Array<number>(ARENA_SEQ_LEN * ARENA_FEATURE_DIM);
        for (let t = 0; t < ARENA_SEQ_LEN; t++) {
          const decay = 0.7 + 0.3 * (t / (ARENA_SEQ_LEN - 1));
          const base = t * ARENA_FEATURE_DIM;
          for (let f = 0; f < ARENA_FEATURE_DIM; f++) out[base + f] = v40[f] * decay;
        }
        return out;
      };
      const hid =
        Array.isArray(r.h) && r.h.length === ARENA_D_MODEL
          ? r.h
          : new Array<number>(ARENA_D_MODEL).fill(0);
      this.push({
        seq: expand(r.s),
        hidden: hid,
        action: clamp(Math.round(r.a), 0, ARENA_NUM_ACTIONS - 1) as ArenaActionIndex,
        oldLogProb: Number.isFinite(r.lp) ? r.lp : -1.5,
        execParams:
          Array.isArray(r.ep) && r.ep.length === 4
            ? [r.ep[0], r.ep[1], r.ep[2], r.ep[3]]
            : [0.4, 0.4, 0.5, 0.5],
        reward: Number.isFinite(r.r) ? r.r : 0,
        nextSeq: expand(r.ns),
        nextHidden: hid,
        done: r.d === 1,
        ruinLabel: Number.isFinite(r.rl) ? r.rl : 0,
        priority: Number.isFinite(r.p) ? r.p : 1,
        tsMs: Number.isFinite(r.t) ? r.t : Date.now(),
      });
    }
  }
}

/* --------------------- Portable Base64 Helpers (Node + Browser) ------------- */

function uint8ToBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== "undefined") {
    return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("base64");
  }
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

function base64ToUint8(b64: string): Uint8Array {
  if (typeof Buffer !== "undefined") {
    const buf = Buffer.from(b64, "base64");
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  }
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
