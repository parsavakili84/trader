/**
 * Institutional Statistical Validation, Risk X-Ray, Correlation-Regime Hysteresis,
 * and Risk-Parity Portfolio Allocation Engine.
 *
 * Pure, deterministic TypeScript implementation incorporating battle-tested quantitative
 * methods studied from HKUDS/Vibe-Trading:
 *  - Probabilistic Sharpe Ratio (PSR) & Deflated Sharpe Ratio (DSR) (Bailey & López de Prado)
 *  - Seeded Monte Carlo trade-order permutation fan-chart & p-value test
 *  - Non-parametric Bootstrap Sharpe Confidence Interval
 *  - Risk X-Ray: exact non-interpolating VaR / CVaR (Expected Shortfall), Ulcer & Pain Index,
 *    and Top Drawdown Episodes (Peak -> Trough -> Recovery / Ongoing with 1e-12 near-peak tolerance)
 *  - Slippage & execution friction stress-testing
 *  - Correlation-Regime edge density with causal Schmitt-trigger hysteresis (FUSED vs DISPERSED)
 *  - Equal-Risk-Contribution (Risk Parity) simplex allocation + Diversification Ratio & HHI
 */

const EULER_MASCHERONI = 0.5772156649015329;
const RECOVERY_RTOL = 1e-12;
const EPISODE_LIMIT = 5;

export interface ReturnMoments {
  n: number;
  mean: number;
  std: number;
  perPeriodSharpe: number;
  skew: number;
  /** Non-excess kurtosis (3.0 for Gaussian, >= 1.0 for any valid distribution) */
  kurtosis: number;
}

export interface DeflatedSharpeResult {
  observedSharpe: number;
  expectedMaxSharpe: number;
  psr: number; // Probability true Sharpe > 0
  dsr: number; // Probability true Sharpe > E[max(N trials)]
  nTrials: number;
  nObservations: number;
  trialSharpeStd: number;
  skew: number;
  kurtosis: number;
  survives: boolean;
  confidence: number;
}

export interface MonteCarloBandPaths {
  steps: number[];
  initialCapital: number;
  actual: number[];
  bandP5: number[];
  bandP25: number[];
  bandP50: number[];
  bandP75: number[];
  bandP95: number[];
}

export interface MonteCarloResult {
  available: boolean;
  reason?: string;
  nSimulations: number;
  nTrades: number;
  actualSharpe: number;
  actualMaxDdPct: number; // negative or 0, e.g. -12.4
  pValueSharpe: number;
  pValueMaxDd: number;
  simulatedSharpeMean: number;
  simulatedSharpeP5: number;
  simulatedSharpeP95: number;
  simulatedMaxDdP5Pct: number;
  simulatedMaxDdP50Pct: number;
  paths: MonteCarloBandPaths | null;
}

export interface BootstrapSharpeResult {
  available: boolean;
  reason?: string;
  nBootstrap: number;
  confidence: number;
  observedSharpe: number;
  medianSharpe: number;
  ciLower: number;
  ciUpper: number;
  probPositive: number;
}

export interface DrawdownEpisode {
  peakIdx: number;
  troughIdx: number;
  recoveryIdx: number | null;
  peakLabel: string;
  troughLabel: string;
  recoveryLabel: string | null;
  /** Positive loss magnitude in percent, e.g. 8.4 means -8.4% peak-to-trough */
  depthPct: number;
  durationSteps: number;
  recovered: boolean;
}

export interface RiskXRayResult {
  observations: number;
  /** Positive loss magnitudes in % (e.g. 2.8 means 2.8% loss); CVaR >= VaR always holds */
  var95Pct: number;
  cvar95Pct: number;
  var99Pct: number;
  cvar99Pct: number;
  ulcerIndexPct: number;
  painIndexPct: number;
  maxDrawdownPct: number;
  tailRatio: number | null;
  skew: number;
  kurtosis: number;
  totalEpisodes: number;
  topEpisodes: DrawdownEpisode[];
  currentEpisode: DrawdownEpisode | null;
}

export interface SlippageStressPoint {
  slippageR: number;
  netR: number;
  winRatePct: number;
  profitFactor: number | null;
  perTradeSharpe: number;
  maxDrawdownR: number;
  dsr: number;
  survives: boolean;
}

export interface CorrelationRegimeResult {
  available: boolean;
  symbols: string[];
  avgPairwiseAbsCorr: number;
  edgeDensity: number; // fraction of pairs with |corr| >= edgeThreshold
  state: "FUSED" | "DISPERSED";
  maxPair: { a: string; b: string; corr: number } | null;
  matrix: Array<{ a: string; b: string; corr: number }>;
  timeline: Array<{ idx: number; density: number; smoothed: number; fused: boolean }>;
}

export interface RiskParityAssetAllocation {
  symbol: string;
  weight: number; // [0, 1], sums to 1
  annualizedVolPct: number;
  riskContributionPct: number; // percentage of total portfolio variance/vol
}

export interface RiskParityResult {
  available: boolean;
  assets: RiskParityAssetAllocation[];
  portfolioVolPct: number;
  diversificationRatio: number;
  hhi: number;
  effectiveN: number;
}

// ---------------------------------------------------------------------------
// Seeded deterministic PRNG (Mulberry32) for reproducible Monte Carlo / Bootstrap
// ---------------------------------------------------------------------------

function createSeededRng(seed: number): () => number {
  let state = (seed >>> 0) || 1;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------------------------------------------------------------------------
// Standard Normal CDF & Inverse CDF (Acklam's rational approximation)
// ---------------------------------------------------------------------------

function erfApprox(x: number): number {
  const sign = x < 0 ? -1 : 1;
  const ax = Math.abs(x);
  const t = 1 / (1 + 0.3275911 * ax);
  const y =
    1 -
    (((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t +
      0.254829592) *
      t) *
      Math.exp(-ax * ax);
  return sign * y;
}

export function normalCdf(z: number): number {
  if (!Number.isFinite(z)) return z > 0 ? 1 : 0;
  return 0.5 * (1 + erfApprox(z / Math.SQRT2));
}

export function normalInvCdf(p: number): number {
  if (!Number.isFinite(p) || p <= 0) return -Infinity;
  if (p >= 1) return Infinity;
  if (p === 0.5) return 0;

  const a = [
    -3.969683028665376e1,
    2.209460984245205e2,
    -2.759285104469687e2,
    1.38357751867269e2,
    -3.066479806614716e1,
    2.506628277459239,
  ];
  const b = [
    -5.447609879822406e1,
    1.615858368580409e2,
    -1.556989798598866e2,
    6.680131188771972e1,
    -1.328068155288572e1,
  ];
  const c = [
    -7.784894002430293e-3,
    -3.223964580411365e-1,
    -2.400758277161838,
    -2.549732539343734,
    4.374664141464968,
    2.938163982698783,
  ];
  const d = [
    7.784695709041462e-3,
    3.224671290700398e-1,
    2.445134137142996,
    3.754408661907416,
  ];

  const pLow = 0.02425;
  const pHigh = 1 - pLow;

  if (p < pLow) {
    const q = Math.sqrt(-2 * Math.log(p));
    return (
      (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) /
      ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1)
    );
  }
  if (p <= pHigh) {
    const q = p - 0.5;
    const r = q * q;
    return (
      ((((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q) /
      (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1)
    );
  }
  const q = Math.sqrt(-2 * Math.log(1 - p));
  return -(
    (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) /
    ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1)
  );
}

function percentileSorted(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  if (sorted.length === 1) return sorted[0];
  const pos = (p / 100) * (sorted.length - 1);
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  if (lo === hi) return sorted[lo];
  return sorted[lo] + (pos - lo) * (sorted[hi] - sorted[lo]);
}

function round4(v: number): number {
  return Number.isFinite(v) ? Math.round(v * 10000) / 10000 : 0;
}

function round2(v: number): number {
  return Number.isFinite(v) ? Math.round(v * 100) / 100 : 0;
}

// ---------------------------------------------------------------------------
// 1. Return Moments, PSR & Deflated Sharpe Ratio (Bailey & López de Prado)
// ---------------------------------------------------------------------------

export function computeReturnMoments(returns: number[]): ReturnMoments {
  const clean = returns.filter((r) => Number.isFinite(r));
  const n = clean.length;
  if (n === 0) {
    return { n: 0, mean: 0, std: 0, perPeriodSharpe: 0, skew: 0, kurtosis: 3 };
  }
  const m = clean.reduce((s, x) => s + x, 0) / n;
  if (n < 2) {
    return { n, mean: m, std: 0, perPeriodSharpe: 0, skew: 0, kurtosis: 3 };
  }

  let m2 = 0;
  let m3 = 0;
  let m4 = 0;
  for (const x of clean) {
    const d = x - m;
    const d2 = d * d;
    m2 += d2;
    m3 += d2 * d;
    m4 += d2 * d2;
  }

  const variance = m2 / (n - 1);
  const std = Math.sqrt(Math.max(0, variance));
  if (std <= 1e-12) {
    return { n, mean: m, std: 0, perPeriodSharpe: 0, skew: 0, kurtosis: 3 };
  }

  const popStd = Math.sqrt(m2 / n);
  const skew = popStd > 1e-12 ? m3 / n / Math.pow(popStd, 3) : 0;
  // Non-excess kurtosis (>= 1.0, 3.0 for Gaussian)
  const rawKurt = popStd > 1e-12 ? m4 / n / Math.pow(popStd, 4) : 3;
  const kurtosis = Math.max(1.0, rawKurt);

  return {
    n,
    mean: m,
    std,
    perPeriodSharpe: m / std,
    skew,
    kurtosis,
  };
}

export function probabilisticSharpeRatio(params: {
  observedSharpe: number;
  nObservations: number;
  benchmarkSharpe?: number;
  skew?: number;
  kurtosis?: number;
}): number {
  const {
    observedSharpe,
    nObservations,
    benchmarkSharpe = 0,
    skew = 0,
    kurtosis = 3,
  } = params;
  if (
    !Number.isFinite(observedSharpe) ||
    !Number.isFinite(benchmarkSharpe) ||
    nObservations < 3
  ) {
    return 0.5;
  }
  const safeKurt = Math.max(1.0, Number.isFinite(kurtosis) ? kurtosis : 3);
  const safeSkew = Number.isFinite(skew) ? skew : 0;
  const varianceTerm =
    1 - safeSkew * observedSharpe + ((safeKurt - 1) / 4) * observedSharpe * observedSharpe;
  if (varianceTerm <= 1e-9) {
    return observedSharpe > benchmarkSharpe ? 1 : 0;
  }
  const z =
    ((observedSharpe - benchmarkSharpe) * Math.sqrt(nObservations - 1)) /
    Math.sqrt(varianceTerm);
  return normalCdf(z);
}

export function expectedMaximumSharpe(nTrials: number, trialSharpeStd: number): number {
  if (!Number.isFinite(nTrials) || !Number.isFinite(trialSharpeStd)) return 0;
  const k = Math.max(1, Math.floor(nTrials));
  if (k <= 1 || trialSharpeStd <= 0) return 0;
  const qA = normalInvCdf(1 - 1 / k);
  const qB = normalInvCdf(1 - 1 / (k * Math.E));
  return trialSharpeStd * ((1 - EULER_MASCHERONI) * qA + EULER_MASCHERONI * qB);
}

export function computeDeflatedSharpeRatio(params: {
  returns: number[];
  nTrials?: number;
  trialSharpeStd?: number;
  confidence?: number;
}): DeflatedSharpeResult {
  const nTrials = Math.max(1, Math.floor(params.nTrials ?? 10));
  const confidence = Math.min(0.999, Math.max(0.5, params.confidence ?? 0.95));
  const moments = computeReturnMoments(params.returns);
  // Default cross-trial Sharpe dispersion heuristic when searching multiple variants (per-period scale)
  const trialSharpeStd =
    params.trialSharpeStd !== undefined && params.trialSharpeStd >= 0
      ? params.trialSharpeStd
      : Math.max(0.08, Math.abs(moments.perPeriodSharpe) * 0.35);

  const bar = expectedMaximumSharpe(nTrials, trialSharpeStd);
  const psr = probabilisticSharpeRatio({
    observedSharpe: moments.perPeriodSharpe,
    nObservations: moments.n,
    benchmarkSharpe: 0,
    skew: moments.skew,
    kurtosis: moments.kurtosis,
  });
  const dsr = probabilisticSharpeRatio({
    observedSharpe: moments.perPeriodSharpe,
    nObservations: moments.n,
    benchmarkSharpe: bar,
    skew: moments.skew,
    kurtosis: moments.kurtosis,
  });

  return {
    observedSharpe: round4(moments.perPeriodSharpe),
    expectedMaxSharpe: round4(bar),
    psr: round4(psr),
    dsr: round4(dsr),
    nTrials,
    nObservations: moments.n,
    trialSharpeStd: round4(trialSharpeStd),
    skew: round4(moments.skew),
    kurtosis: round4(moments.kurtosis),
    survives: moments.n >= 5 && dsr >= confidence,
    confidence,
  };
}

// ---------------------------------------------------------------------------
// 2. Monte Carlo Trade-Order Permutation Test & Fan Chart
// ---------------------------------------------------------------------------

function pathMetricsFromPnls(
  pnls: number[],
  initialCapital: number
): { sharpe: number; maxDdPct: number } | null {
  let equity = initialCapital;
  if (!Number.isFinite(equity) || equity <= 0) return null;
  let peak = equity;
  let maxDd = 0; // <= 0
  const rets: number[] = [];

  for (let i = 0; i < pnls.length; i++) {
    const prev = equity;
    equity += pnls[i];
    if (!Number.isFinite(equity) || equity <= 0) return null;
    rets.push((equity - prev) / prev);
    if (equity > peak) peak = equity;
    const dd = (equity - peak) / peak;
    if (dd < maxDd) maxDd = dd;
  }

  const m = computeReturnMoments(rets);
  return { sharpe: m.perPeriodSharpe, maxDdPct: maxDd * 100 };
}

export function runMonteCarloPermutationTest(params: {
  tradePnls: number[];
  initialCapital: number;
  nSimulations?: number;
  seed?: number;
}): MonteCarloResult {
  const cleanPnls = params.tradePnls.filter((x) => Number.isFinite(x));
  const nSim = Math.min(2000, Math.max(50, Math.floor(params.nSimulations ?? 500)));
  const seed = params.seed ?? 42;
  const initCap = params.initialCapital > 0 ? params.initialCapital : 10000;

  if (cleanPnls.length < 3) {
    return {
      available: false,
      reason: "Need at least 3 closed trades for Monte Carlo permutation.",
      nSimulations: nSim,
      nTrades: cleanPnls.length,
      actualSharpe: 0,
      actualMaxDdPct: 0,
      pValueSharpe: 1,
      pValueMaxDd: 1,
      simulatedSharpeMean: 0,
      simulatedSharpeP5: 0,
      simulatedSharpeP95: 0,
      simulatedMaxDdP5Pct: 0,
      simulatedMaxDdP50Pct: 0,
      paths: null,
    };
  }

  // Ensure equity stays positive even under extreme worst-case orderings
  const totalNeg = cleanPnls.reduce((acc, p) => (p < 0 ? acc + Math.abs(p) : acc), 0);
  const safeInitCap = Math.max(initCap, totalNeg * 1.15 + 1);
  const actual = pathMetricsFromPnls(cleanPnls, safeInitCap);
  if (!actual) {
    return {
      available: false,
      reason: "Non-positive equity encountered along observed path.",
      nSimulations: nSim,
      nTrades: cleanPnls.length,
      actualSharpe: 0,
      actualMaxDdPct: 0,
      pValueSharpe: 1,
      pValueMaxDd: 1,
      simulatedSharpeMean: 0,
      simulatedSharpeP5: 0,
      simulatedSharpeP95: 0,
      simulatedMaxDdP5Pct: 0,
      simulatedMaxDdP50Pct: 0,
      paths: null,
    };
  }

  const rng = createSeededRng(seed);
  const nTrades = cleanPnls.length;
  const maxSteps = Math.min(nTrades, 80);
  const stepIndices: number[] = [];
  for (let s = 0; s < maxSteps; s++) {
    const idx = Math.round((s / Math.max(1, maxSteps - 1)) * (nTrades - 1));
    if (stepIndices.length === 0 || stepIndices[stepIndices.length - 1] !== idx) {
      stepIndices.push(idx);
    }
  }

  const colBuckets: number[][] = stepIndices.map(() => []);
  const simSharpes: number[] = [];
  const simMaxDds: number[] = [];
  let sharpeBetterCount = 0;
  let ddBetterCount = 0;

  const work = [...cleanPnls];
  for (let sim = 0; sim < nSim; sim++) {
    // Fisher-Yates shuffle
    for (let i = nTrades - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      const tmp = work[i];
      work[i] = work[j];
      work[j] = tmp;
    }

    let eq = safeInitCap;
    let peak = eq;
    let maxDd = 0;
    const rets: number[] = new Array(nTrades);
    let bucketPtr = 0;

    for (let i = 0; i < nTrades; i++) {
      const prev = eq;
      eq += work[i];
      rets[i] = prev > 0 ? (eq - prev) / prev : 0;
      if (eq > peak) peak = eq;
      const dd = peak > 0 ? (eq - peak) / peak : 0;
      if (dd < maxDd) maxDd = dd;
      if (bucketPtr < stepIndices.length && i === stepIndices[bucketPtr]) {
        colBuckets[bucketPtr].push(eq);
        bucketPtr++;
      }
    }

    const sSharpe = computeReturnMoments(rets).perPeriodSharpe;
    const sMaxDdPct = maxDd * 100;
    simSharpes.push(sSharpe);
    simMaxDds.push(sMaxDdPct);
    if (sSharpe >= actual.sharpe) sharpeBetterCount++;
    if (sMaxDdPct >= actual.maxDdPct) ddBetterCount++; // less negative = better
  }

  const actualCurve: number[] = [];
  let actEq = safeInitCap;
  let bPtr = 0;
  for (let i = 0; i < nTrades; i++) {
    actEq += cleanPnls[i];
    if (bPtr < stepIndices.length && i === stepIndices[bPtr]) {
      actualCurve.push(round2(actEq));
      bPtr++;
    }
  }

  const bandP5: number[] = [];
  const bandP25: number[] = [];
  const bandP50: number[] = [];
  const bandP75: number[] = [];
  const bandP95: number[] = [];

  for (const col of colBuckets) {
    col.sort((a, b) => a - b);
    bandP5.push(round2(percentileSorted(col, 5)));
    bandP25.push(round2(percentileSorted(col, 25)));
    bandP50.push(round2(percentileSorted(col, 50)));
    bandP75.push(round2(percentileSorted(col, 75)));
    bandP95.push(round2(percentileSorted(col, 95)));
  }

  const sortedSharpes = [...simSharpes].sort((a, b) => a - b);
  const sortedDds = [...simMaxDds].sort((a, b) => a - b);
  const meanSimSharpe = simSharpes.reduce((s, x) => s + x, 0) / nSim;

  return {
    available: true,
    nSimulations: nSim,
    nTrades,
    actualSharpe: round4(actual.sharpe),
    actualMaxDdPct: round2(actual.maxDdPct),
    pValueSharpe: round4(sharpeBetterCount / nSim),
    pValueMaxDd: round4(ddBetterCount / nSim),
    simulatedSharpeMean: round4(meanSimSharpe),
    simulatedSharpeP5: round4(percentileSorted(sortedSharpes, 5)),
    simulatedSharpeP95: round4(percentileSorted(sortedSharpes, 95)),
    simulatedMaxDdP5Pct: round2(percentileSorted(sortedDds, 5)),
    simulatedMaxDdP50Pct: round2(percentileSorted(sortedDds, 50)),
    paths: {
      steps: stepIndices.map((i) => i + 1),
      initialCapital: round2(safeInitCap),
      actual: actualCurve,
      bandP5,
      bandP25,
      bandP50,
      bandP75,
      bandP95,
    },
  };
}

// ---------------------------------------------------------------------------
// 3. Bootstrap Sharpe Confidence Interval
// ---------------------------------------------------------------------------

export function runBootstrapSharpeCi(params: {
  returns: number[];
  nBootstrap?: number;
  confidence?: number;
  seed?: number;
}): BootstrapSharpeResult {
  const clean = params.returns.filter((x) => Number.isFinite(x));
  const nBoot = Math.min(2000, Math.max(100, Math.floor(params.nBootstrap ?? 600)));
  const conf = Math.min(0.99, Math.max(0.5, params.confidence ?? 0.95));
  const seed = params.seed ?? 42;

  if (clean.length < 5) {
    return {
      available: false,
      reason: "Need at least 5 return observations for Bootstrap CI.",
      nBootstrap: nBoot,
      confidence: conf,
      observedSharpe: 0,
      medianSharpe: 0,
      ciLower: 0,
      ciUpper: 0,
      probPositive: 0.5,
    };
  }

  const observed = computeReturnMoments(clean).perPeriodSharpe;
  const rng = createSeededRng(seed);
  const n = clean.length;
  const samples: number[] = new Array(nBoot);
  let posCount = 0;

  for (let b = 0; b < nBoot; b++) {
    let sum = 0;
    let sumSq = 0;
    for (let i = 0; i < n; i++) {
      const val = clean[Math.floor(rng() * n)];
      sum += val;
      sumSq += val * val;
    }
    const mean = sum / n;
    const varNum = Math.max(0, sumSq - n * mean * mean);
    const std = Math.sqrt(varNum / Math.max(1, n - 1));
    const sr = std > 1e-12 ? mean / std : 0;
    samples[b] = sr;
    if (sr > 0) posCount++;
  }

  samples.sort((a, b) => a - b);
  const alphaPct = ((1 - conf) / 2) * 100;

  return {
    available: true,
    nBootstrap: nBoot,
    confidence: conf,
    observedSharpe: round4(observed),
    medianSharpe: round4(percentileSorted(samples, 50)),
    ciLower: round4(percentileSorted(samples, alphaPct)),
    ciUpper: round4(percentileSorted(samples, 100 - alphaPct)),
    probPositive: round4(posCount / nBoot),
  };
}

// ---------------------------------------------------------------------------
// 4. Risk X-Ray: Non-Interpolating VaR/CVaR, Ulcer/Pain Index, Drawdown Episodes
// ---------------------------------------------------------------------------

function lowerOrderStatisticIndex(n: number, confidence: number): number {
  const rank = Math.ceil((1 - confidence) * n) - 1;
  return Math.min(Math.max(rank, 0), n - 1);
}

export function historicalVarAndCvar(
  returns: number[],
  confidence: number
): { varLoss: number; cvarLoss: number } {
  const clean = returns.filter((r) => Number.isFinite(r)).sort((a, b) => a - b);
  if (clean.length === 0) return { varLoss: 0, cvarLoss: 0 };
  const idx = lowerOrderStatisticIndex(clean.length, confidence);
  const cutoff = clean[idx];
  const varLoss = -cutoff;
  // Average every observation at or below the VaR order statistic (inclusive) -> guarantees cvar >= var
  let tailSum = 0;
  let tailCount = 0;
  for (let i = 0; i < clean.length; i++) {
    if (clean[i] <= cutoff) {
      tailSum += clean[i];
      tailCount++;
    }
  }
  const cvarLoss = tailCount > 0 ? -(tailSum / tailCount) : varLoss;
  return { varLoss, cvarLoss: Math.max(varLoss, cvarLoss) };
}

export function describeDrawdownEpisodes(
  equityCurve: number[],
  labels?: string[]
): {
  episodes: DrawdownEpisode[];
  topEpisodes: DrawdownEpisode[];
  currentEpisode: DrawdownEpisode | null;
  maxDrawdownPct: number;
  ulcerIndexPct: number;
  painIndexPct: number;
} {
  if (equityCurve.length < 2) {
    return {
      episodes: [],
      topEpisodes: [],
      currentEpisode: null,
      maxDrawdownPct: 0,
      ulcerIndexPct: 0,
      painIndexPct: 0,
    };
  }

  const labelAt = (i: number) => labels?.[i] ?? `#${i}`;
  const n = equityCurve.length;
  const normalized = new Array<number>(n);
  let runPeak = Math.max(1e-9, equityCurve[0]);
  const ddPcts = new Array<number>(n);

  for (let i = 0; i < n; i++) {
    const raw = Math.max(1e-9, equityCurve[i]);
    if (raw > runPeak) runPeak = raw;
    // Near-peak tolerance normalization (1e-12) so floating-point noise doesn't delay recovery
    const nearPeak = Math.abs(raw - runPeak) <= RECOVERY_RTOL * Math.abs(runPeak);
    const val = nearPeak ? runPeak : raw;
    normalized[i] = val;
    ddPcts[i] = runPeak > 0 ? ((runPeak - val) / runPeak) * 100 : 0;
  }

  // Ulcer Index = sqrt(mean(dd_pct^2)), Pain Index = mean(dd_pct)
  const sumDd = ddPcts.reduce((s, d) => s + d, 0);
  const sumDdSq = ddPcts.reduce((s, d) => s + d * d, 0);
  const painIndexPct = round2(sumDd / n);
  const ulcerIndexPct = round2(Math.sqrt(sumDdSq / n));
  const maxDrawdownPct = round2(Math.max(...ddPcts));

  // Extract peak -> trough -> recovery drawdown episodes
  const episodes: DrawdownEpisode[] = [];
  let peakVal = normalized[0];
  let peakIdx = 0;
  let inDrawdown = false;
  let troughVal = normalized[0];
  let troughIdx = 0;

  for (let i = 1; i < n; i++) {
    const v = normalized[i];
    if (!inDrawdown) {
      if (v < peakVal) {
        inDrawdown = true;
        troughVal = v;
        troughIdx = i;
      } else {
        peakVal = v;
        peakIdx = i;
      }
    } else {
      if (v < troughVal) {
        troughVal = v;
        troughIdx = i;
      }
      if (v >= peakVal) {
        const depthPct = round2(((peakVal - troughVal) / peakVal) * 100);
        episodes.push({
          peakIdx,
          troughIdx,
          recoveryIdx: i,
          peakLabel: labelAt(peakIdx),
          troughLabel: labelAt(troughIdx),
          recoveryLabel: labelAt(i),
          depthPct,
          durationSteps: i - peakIdx,
          recovered: true,
        });
        inDrawdown = false;
        peakVal = v;
        peakIdx = i;
      }
    }
  }

  let currentEpisode: DrawdownEpisode | null = null;
  if (inDrawdown) {
    const depthPct = round2(((peakVal - troughVal) / peakVal) * 100);
    currentEpisode = {
      peakIdx,
      troughIdx,
      recoveryIdx: null,
      peakLabel: labelAt(peakIdx),
      troughLabel: labelAt(troughIdx),
      recoveryLabel: null,
      depthPct,
      durationSteps: n - 1 - peakIdx,
      recovered: false,
    };
    episodes.push(currentEpisode);
  }

  const topEpisodes = [...episodes]
    .sort((a, b) => b.depthPct - a.depthPct)
    .slice(0, EPISODE_LIMIT);

  return {
    episodes,
    topEpisodes,
    currentEpisode,
    maxDrawdownPct,
    ulcerIndexPct,
    painIndexPct,
  };
}

export function computeRiskXRay(params: {
  equityCurve: number[];
  returns: number[];
  labels?: string[];
}): RiskXRayResult {
  const cleanRets = params.returns.filter((r) => Number.isFinite(r));
  const moments = computeReturnMoments(cleanRets);
  const { varLoss: var95, cvarLoss: cvar95 } = historicalVarAndCvar(cleanRets, 0.95);
  const { varLoss: var99, cvarLoss: cvar99 } = historicalVarAndCvar(cleanRets, 0.99);
  const dd = describeDrawdownEpisodes(params.equityCurve, params.labels);

  let tailRatio: number | null = null;
  if (cleanRets.length >= 5) {
    const sorted = [...cleanRets].sort((a, b) => a - b);
    const p95 = percentileSorted(sorted, 95);
    const p05 = percentileSorted(sorted, 5);
    if (Math.abs(p05) > 1e-9) {
      tailRatio = round2(Math.abs(p95 / p05));
    }
  }

  return {
    observations: cleanRets.length,
    var95Pct: round2(var95 * 100),
    cvar95Pct: round2(cvar95 * 100),
    var99Pct: round2(var99 * 100),
    cvar99Pct: round2(cvar99 * 100),
    ulcerIndexPct: dd.ulcerIndexPct,
    painIndexPct: dd.painIndexPct,
    maxDrawdownPct: dd.maxDrawdownPct,
    tailRatio,
    skew: round2(moments.skew),
    kurtosis: round2(moments.kurtosis),
    totalEpisodes: dd.episodes.length,
    topEpisodes: dd.topEpisodes,
    currentEpisode: dd.currentEpisode,
  };
}

// ---------------------------------------------------------------------------
// 5. Execution Friction / Slippage Sensitivity Curve
// ---------------------------------------------------------------------------

export function computeSlippageStressCurve(params: {
  rMultiples: number[];
  nTrials?: number;
  slippageStepsR?: number[];
}): SlippageStressPoint[] {
  const steps = params.slippageStepsR ?? [0, 0.05, 0.1, 0.15, 0.2, 0.3];
  const base = params.rMultiples.filter((r) => Number.isFinite(r));
  const nTrials = params.nTrials ?? 10;

  return steps.map((slip) => {
    const adj = base.map((r) => r - slip);
    const netR = adj.reduce((s, r) => s + r, 0);
    const wins = adj.filter((r) => r > 0);
    const losses = adj.filter((r) => r < 0);
    const grossWin = wins.reduce((s, r) => s + r, 0);
    const grossLoss = Math.abs(losses.reduce((s, r) => s + r, 0));
    const profitFactor =
      grossLoss > 1e-6 ? round2(grossWin / grossLoss) : grossWin > 0 ? null : 0;

    let cum = 0;
    let peak = 0;
    let maxDdR = 0;
    for (const r of adj) {
      cum += r;
      if (cum > peak) peak = cum;
      const dd = peak - cum;
      if (dd > maxDdR) maxDdR = dd;
    }

    const dsrRes = computeDeflatedSharpeRatio({ returns: adj, nTrials });
    return {
      slippageR: round2(slip),
      netR: round2(netR),
      winRatePct: adj.length > 0 ? round2((wins.length / adj.length) * 100) : 0,
      profitFactor,
      perTradeSharpe: round2(dsrRes.observedSharpe),
      maxDrawdownR: round2(maxDdR),
      dsr: round4(dsrRes.dsr),
      survives: dsrRes.survives,
    };
  });
}

// ---------------------------------------------------------------------------
// 6. Correlation-Regime Hysteresis (FUSED vs DISPERSED) & Risk Parity
// ---------------------------------------------------------------------------

function pearsonCorr(a: number[], b: number[]): number {
  const n = Math.min(a.length, b.length);
  if (n < 3) return NaN;
  let sumA = 0;
  let sumB = 0;
  for (let i = 0; i < n; i++) {
    sumA += a[i];
    sumB += b[i];
  }
  const mA = sumA / n;
  const mB = sumB / n;
  let cov = 0;
  let varA = 0;
  let varB = 0;
  for (let i = 0; i < n; i++) {
    const dA = a[i] - mA;
    const dB = b[i] - mB;
    cov += dA * dB;
    varA += dA * dA;
    varB += dB * dB;
  }
  const denom = Math.sqrt(varA * varB);
  if (!Number.isFinite(denom) || denom <= 1e-12) return NaN;
  return Math.max(-1, Math.min(1, cov / denom));
}

export function computeCorrelationRegime(params: {
  returnsBySymbol: Record<string, number[]>;
  corrWindow?: number;
  edgeThreshold?: number;
  smoothWindow?: number;
  enterThreshold?: number;
  exitThreshold?: number;
}): CorrelationRegimeResult {
  const symbols = Object.keys(params.returnsBySymbol).sort();
  if (symbols.length < 2) {
    return {
      available: false,
      symbols,
      avgPairwiseAbsCorr: 0,
      edgeDensity: 0,
      state: "DISPERSED",
      maxPair: null,
      matrix: [],
      timeline: [],
    };
  }

  const minLen = Math.min(...symbols.map((s) => params.returnsBySymbol[s].length));
  const corrWindow = Math.min(Math.max(5, params.corrWindow ?? 20), minLen);
  const edgeThreshold = params.edgeThreshold ?? 0.5;
  const smoothWindow = Math.max(1, params.smoothWindow ?? 5);
  const enterThreshold = params.enterThreshold ?? 0.65;
  const exitThreshold = Math.min(enterThreshold - 0.05, params.exitThreshold ?? 0.45);

  if (minLen < 5) {
    return {
      available: false,
      symbols,
      avgPairwiseAbsCorr: 0,
      edgeDensity: 0,
      state: "DISPERSED",
      maxPair: null,
      matrix: [],
      timeline: [],
    };
  }

  // Align tail to common length
  const aligned: number[][] = symbols.map((s) => params.returnsBySymbol[s].slice(-minLen));
  const nAssets = symbols.length;
  const nPairs = (nAssets * (nAssets - 1)) / 2;

  const densities: number[] = [];
  for (let end = corrWindow; end <= minLen; end++) {
    let edges = 0;
    let validPairs = 0;
    for (let i = 0; i < nAssets; i++) {
      for (let j = i + 1; j < nAssets; j++) {
        const c = pearsonCorr(
          aligned[i].slice(end - corrWindow, end),
          aligned[j].slice(end - corrWindow, end)
        );
        if (Number.isFinite(c)) {
          validPairs++;
          if (Math.abs(c) >= edgeThreshold) edges++;
        }
      }
    }
    densities.push(validPairs === nPairs ? edges / nPairs : 0);
  }

  // Causal trailing smoothing + Schmitt-trigger hysteresis
  const timeline: Array<{ idx: number; density: number; smoothed: number; fused: boolean }> = [];
  let fused = false;
  for (let t = 0; t < densities.length; t++) {
    const start = Math.max(0, t - smoothWindow + 1);
    let sum = 0;
    for (let k = start; k <= t; k++) sum += densities[k];
    const smoothed = sum / (t - start + 1);
    if (!fused && smoothed >= enterThreshold) fused = true;
    else if (fused && smoothed <= exitThreshold) fused = false;
    timeline.push({
      idx: t,
      density: round4(densities[t]),
      smoothed: round4(smoothed),
      fused,
    });
  }

  // Latest pairwise correlation matrix over trailing corrWindow
  const matrix: Array<{ a: string; b: string; corr: number }> = [];
  let sumAbs = 0;
  let validCount = 0;
  let maxPair: { a: string; b: string; corr: number } | null = null;
  for (let i = 0; i < nAssets; i++) {
    for (let j = i + 1; j < nAssets; j++) {
      const c = pearsonCorr(
        aligned[i].slice(minLen - corrWindow, minLen),
        aligned[j].slice(minLen - corrWindow, minLen)
      );
      if (Number.isFinite(c)) {
        const rc = round4(c);
        matrix.push({ a: symbols[i], b: symbols[j], corr: rc });
        sumAbs += Math.abs(rc);
        validCount++;
        if (!maxPair || Math.abs(rc) > Math.abs(maxPair.corr)) {
          maxPair = { a: symbols[i], b: symbols[j], corr: rc };
        }
      }
    }
  }

  const latest = timeline[timeline.length - 1];
  return {
    available: true,
    symbols,
    avgPairwiseAbsCorr: validCount > 0 ? round4(sumAbs / validCount) : 0,
    edgeDensity: latest ? latest.smoothed : 0,
    state: latest?.fused ? "FUSED" : "DISPERSED",
    maxPair,
    matrix,
    timeline: timeline.slice(-40),
  };
}

/**
 * Equal-Risk-Contribution (Risk Parity) allocation on the long-only simplex.
 * Uses iterative multiplicative risk-budget updates (Spinu / Cyclical Risk Parity)
 * starting from inverse-volatility weights, matching Vibe-Trading's risk_parity.py semantics.
 */
export function computeRiskParityAllocation(params: {
  returnsBySymbol: Record<string, number[]>;
  periodsPerYear?: number;
}): RiskParityResult {
  const symbols = Object.keys(params.returnsBySymbol).sort();
  const n = symbols.length;
  const ppy = params.periodsPerYear ?? 252;

  if (n === 0) {
    return {
      available: false,
      assets: [],
      portfolioVolPct: 0,
      diversificationRatio: 1,
      hhi: 1,
      effectiveN: 0,
    };
  }

  const minLen = Math.min(...symbols.map((s) => params.returnsBySymbol[s].length));
  if (minLen < 5) {
    const eqW = 1 / n;
    return {
      available: true,
      assets: symbols.map((symbol) => ({
        symbol,
        weight: round4(eqW),
        annualizedVolPct: 0,
        riskContributionPct: round2(100 / n),
      })),
      portfolioVolPct: 0,
      diversificationRatio: 1,
      hhi: round4(1 / n),
      effectiveN: round2(n),
    };
  }

  const series = symbols.map((s) => params.returnsBySymbol[s].slice(-minLen));
  const means = series.map((arr) => arr.reduce((a, b) => a + b, 0) / minLen);

  // Sample covariance matrix
  const cov: number[][] = Array.from({ length: n }, () => new Array<number>(n).fill(0));
  for (let i = 0; i < n; i++) {
    for (let j = i; j < n; j++) {
      let s = 0;
      for (let t = 0; t < minLen; t++) {
        s += (series[i][t] - means[i]) * (series[j][t] - means[j]);
      }
      const c = s / (minLen - 1);
      cov[i][j] = c;
      cov[j][i] = c;
    }
  }

  const vols = cov.map((row, i) => Math.sqrt(Math.max(1e-14, row[i])));
  // Seed: inverse volatility
  const invVolSum = vols.reduce((s, v) => s + 1 / v, 0);
  let w = vols.map((v) => 1 / v / invVolSum);

  // Multiplicative ERC updates converging to equal marginal risk contributions w_i * (Cov w)_i = var / n
  for (let iter = 0; iter < 150; iter++) {
    const cw = new Array<number>(n).fill(0);
    for (let i = 0; i < n; i++) {
      let acc = 0;
      for (let j = 0; j < n; j++) acc += cov[i][j] * w[j];
      cw[i] = acc;
    }
    let portVar = 0;
    for (let i = 0; i < n; i++) portVar += w[i] * cw[i];
    if (!Number.isFinite(portVar) || portVar <= 1e-16) break;

    const target = portVar / n;
    let maxErr = 0;
    const nextW = new Array<number>(n);
    for (let i = 0; i < n; i++) {
      const rc = w[i] * cw[i];
      maxErr = Math.max(maxErr, Math.abs(rc - target) / portVar);
      // Damped multiplicative step for guaranteed simplex positivity
      const ratio = rc > 1e-16 ? Math.sqrt(target / rc) : 1;
      nextW[i] = Math.max(1e-6, w[i] * (0.5 + 0.5 * Math.min(2, Math.max(0.5, ratio))));
    }
    const sumW = nextW.reduce((s, x) => s + x, 0);
    w = nextW.map((x) => x / sumW);
    if (maxErr < 1e-6) break;
  }

  const cw = new Array<number>(n).fill(0);
  for (let i = 0; i < n; i++) {
    let acc = 0;
    for (let j = 0; j < n; j++) acc += cov[i][j] * w[j];
    cw[i] = acc;
  }
  const portVar = Math.max(1e-14, w.reduce((s, wi, i) => s + wi * cw[i], 0));
  const portVol = Math.sqrt(portVar);
  const annFactor = Math.sqrt(ppy);

  const weightedAvgVol = w.reduce((s, wi, i) => s + Math.abs(wi) * vols[i], 0);
  const diversificationRatio = portVol > 1e-12 ? weightedAvgVol / portVol : 1;
  const hhi = w.reduce((s, wi) => s + wi * wi, 0);
  const effectiveN = hhi > 1e-12 ? 1 / hhi : n;

  const assets: RiskParityAssetAllocation[] = symbols.map((symbol, i) => ({
    symbol,
    weight: round4(w[i]),
    annualizedVolPct: round2(vols[i] * annFactor * 100),
    riskContributionPct: round2(((w[i] * cw[i]) / portVar) * 100),
  }));

  return {
    available: true,
    assets,
    portfolioVolPct: round2(portVol * annFactor * 100),
    diversificationRatio: round2(diversificationRatio),
    hhi: round4(hhi),
    effectiveN: round2(effectiveN),
  };
}
