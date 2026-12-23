/**
 * Institutional Multi-Asset Quantitative Engine (Forex, Gold & Crypto)
 *
 * Strictly pure & deterministic:
 * - Forex: Ornstein-Uhlenbeck Mean-Reversion AR(1) Half-Life + HAR-RV Volatility + FX Session
 * - Gold (XAU/USD, PAXG, XAUT): Multivariate Online State-Space Kalman Filter on [1, US10Y, ln(DXY)]
 * - Crypto: Volatility-Scaled Multi-Horizon CTA Trend + Perpetual Funding/OI/CVD Squeeze Detector
 * - Cross-Market Risk & Stationarity: Volatility Parity, 95% Expected Shortfall (CVaR),
 *   Variance Ratio stationarity test, Drawdown Circuit Breaker, Triple-Barrier & Fractional Kelly
 */

import type {
  CrossAssetRiskMetrics,
  CryptoMicrostructurePayload,
  CryptoQuantResult,
  ForexOuModelResult,
  GoldKalmanResult,
  GoldMacroSnapshot,
  MultiAssetQuantSummary,
  OhlcBar,
  QuantAssetClass,
  Timeframe,
} from "./types";

const FOREX_PAIRS = new Set([
  "EURUSD",
  "GBPUSD",
  "USDJPY",
  "AUDUSD",
  "USDCAD",
  "USDCHF",
  "NZDUSD",
  "EURJPY",
  "GBPJPY",
]);

const GOLD_SYMBOLS = new Set(["XAUUSD", "GOLD", "XAGUSD", "PAXGUSDT", "XAUTUSDT"]);

export function classifyAssetClass(symbol: string): QuantAssetClass {
  const s = symbol.toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (GOLD_SYMBOLS.has(s) || s.startsWith("PAXG") || s.startsWith("XAUT")) {
    return "GOLD";
  }
  if (FOREX_PAIRS.has(s) || /^(EUR|GBP|AUD|NZD|USD|CHF|CAD|JPY){2}$/.test(s)) {
    return "FOREX";
  }
  return "CRYPTO";
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function roundN(v: number, digits = 3): number {
  if (!Number.isFinite(v)) return 0;
  const f = Math.pow(10, digits);
  return Math.round(v * f) / f;
}

function mean(arr: number[]): number {
  if (arr.length === 0) return 0;
  return arr.reduce((a, b) => a + b, 0) / arr.length;
}

function stdDev(arr: number[]): number {
  if (arr.length < 2) return 0;
  const m = mean(arr);
  let sumSq = 0;
  for (const x of arr) {
    const d = x - m;
    sumSq += d * d;
  }
  return Math.sqrt(sumSq / (arr.length - 1));
}

function barsPerYearFor(assetClass: QuantAssetClass, timeframe: Timeframe): number {
  const tradingDays = assetClass === "CRYPTO" ? 365 : 252;
  const barsPerDay =
    timeframe === "5m"
      ? 288
      : timeframe === "15m"
        ? 96
        : timeframe === "1h"
          ? 24
          : timeframe === "4h"
            ? 6
            : 1;
  return tradingDays * barsPerDay;
}

/**
 * Forex Ornstein-Uhlenbeck Mean Reversion & Half-Life AR(1) Model:
 *   dy_t = alpha + beta * y_{t-1} + eps_t
 *   theta = -beta
 *   half-life t_{1/2} = -ln(2) / beta
 * Admissible strictly when 3 <= halfLife <= 30 bars.
 */
export function computeOrnsteinUhlenbeck(
  bars: OhlcBar[],
  lookback = 60
): Omit<
  ForexOuModelResult,
  "harRvDailyPct" | "harRvWeeklyPct" | "harRvMonthlyPct" | "harRvForecastAnnualPct" | "volRegime" | "sessionWindow"
> {
  const cleanCloses = bars.map((b) => b.close).filter((c) => Number.isFinite(c) && c > 0);
  if (cleanCloses.length < 25) {
    return {
      halfLifeBars: 999,
      beta: 0,
      theta: 0,
      zScore: 0,
      meanRevertingValid: false,
      regimeState: "TRENDING_UNSUITABLE",
      signalScore: 0,
    };
  }

  const slice = cleanCloses.slice(-Math.max(25, lookback));
  const y = slice.map((c) => Math.log(c));
  const yLag: number[] = [];
  const dy: number[] = [];
  for (let i = 1; i < y.length; i++) {
    yLag.push(y[i - 1]);
    dy.push(y[i] - y[i - 1]);
  }

  const mLag = mean(yLag);
  const mDy = mean(dy);
  let cov = 0;
  let varLag = 0;
  for (let i = 0; i < yLag.length; i++) {
    const dx = yLag[i] - mLag;
    const ddy = dy[i] - mDy;
    cov += dx * ddy;
    varLag += dx * dx;
  }

  const beta = varLag > 1e-12 ? cov / varLag : 0;
  const theta = -beta;
  const halfLifeBars = beta < -1e-6 ? Math.min(999, -Math.LN2 / beta) : 999;
  const meanRevertingValid = beta < -1e-6 && halfLifeBars >= 3 && halfLifeBars <= 30;

  const rollWin = clamp(Math.round(meanRevertingValid ? halfLifeBars : 20), 6, Math.min(40, y.length));
  const tail = y.slice(-rollWin);
  const mu = mean(tail);
  const sigma = stdDev(tail);
  const zScore = sigma > 1e-9 ? (y[y.length - 1] - mu) / sigma : 0;

  // OU entry signal: fade statistically significant positive/negative Z-deviations only in mean-reverting regime
  let signalScore = 0;
  if (meanRevertingValid) {
    if (Math.abs(zScore) >= 0.45) {
      signalScore = clamp(-zScore / 2.2, -1, 1);
    }
  }

  return {
    halfLifeBars: roundN(halfLifeBars, 1),
    beta: roundN(beta, 4),
    theta: roundN(theta, 4),
    zScore: roundN(zScore, 2),
    meanRevertingValid,
    regimeState: meanRevertingValid ? "MEAN_REVERTING" : "TRENDING_UNSUITABLE",
    signalScore: roundN(signalScore, 3),
  };
}

/**
 * Heterogeneous Autoregressive Realized Volatility (HAR-RV):
 * Combines 1-bar, 5-bar, and 22-bar squared return variance components into annualized vol forecast.
 */
export function computeHarRealizedVol(
  bars: OhlcBar[],
  timeframe: Timeframe,
  assetClass: QuantAssetClass = "FOREX"
): {
  harRvDailyPct: number;
  harRvWeeklyPct: number;
  harRvMonthlyPct: number;
  harRvForecastAnnualPct: number;
  volRegime: "COMPRESSED" | "NORMAL" | "EXPANDED";
} {
  const rets: number[] = [];
  for (let i = 1; i < bars.length; i++) {
    if (bars[i].close > 0 && bars[i - 1].close > 0) {
      rets.push(Math.log(bars[i].close / bars[i - 1].close));
    }
  }
  if (rets.length < 10) {
    return {
      harRvDailyPct: 0,
      harRvWeeklyPct: 0,
      harRvMonthlyPct: 0,
      harRvForecastAnnualPct: 0,
      volRegime: "NORMAL",
    };
  }

  const sq = rets.map((r) => r * r);
  const rv1 = sq[sq.length - 1];
  const rv5 = mean(sq.slice(-5));
  const rv22 = mean(sq.slice(-22));
  const rvForecast = 0.38 * rv1 + 0.34 * rv5 + 0.28 * rv22;

  const annFactor = barsPerYearFor(assetClass, timeframe);
  const toAnnPct = (varBar: number) => Math.sqrt(Math.max(0, varBar) * annFactor) * 100;

  const dPct = toAnnPct(rv1);
  const wPct = toAnnPct(rv5);
  const mPct = toAnnPct(rv22);
  const fPct = toAnnPct(rvForecast);

  const volRatio = mPct > 1e-6 ? fPct / mPct : 1;
  const volRegime =
    volRatio >= 1.35 ? "EXPANDED" : volRatio <= 0.72 ? "COMPRESSED" : "NORMAL";

  return {
    harRvDailyPct: roundN(dPct, 2),
    harRvWeeklyPct: roundN(wPct, 2),
    harRvMonthlyPct: roundN(mPct, 2),
    harRvForecastAnnualPct: roundN(fPct, 2),
    volRegime,
  };
}

function getFxSessionWindow(nowMs: number): ForexOuModelResult["sessionWindow"] {
  const hr = new Date(nowMs).getUTCHours();
  if (hr >= 12 && hr < 17) return "LONDON_NY_OVERLAP";
  if (hr >= 7 && hr < 16) return "LONDON";
  if (hr >= 17 && hr < 22) return "NEW_YORK";
  return "ASIA_RANGE";
}

/**
 * Gold Multivariate State-Space Kalman Filter:
 *   ln(Gold_t) = beta_0,t + beta_1,t * (US10Y_t / 100) + beta_2,t * ln(DXY_t) + e_t
 * Dynamically tracks shifting macro sensitivities (e.g. rates regime vs safe-haven breakdown).
 */
export function computeGoldKalmanFairValue(
  bars: OhlcBar[],
  macro?: GoldMacroSnapshot | null
): GoldKalmanResult {
  const liveSeries = macro?.kalmanSeries;
  let goldCloses: number[] = [];
  let dxyCloses: number[] = [];
  let us10yCloses: number[] = [];
  let dataSource: "live_macro_series" | "synthetic_proxy" = "synthetic_proxy";

  if (
    liveSeries &&
    liveSeries.goldCloses.length >= 15 &&
    liveSeries.goldCloses.length === liveSeries.dxyCloses.length &&
    liveSeries.goldCloses.length === liveSeries.us10yCloses.length
  ) {
    goldCloses = liveSeries.goldCloses;
    dxyCloses = liveSeries.dxyCloses;
    us10yCloses = liveSeries.us10yCloses;
    dataSource = "live_macro_series";
  } else {
    // Deterministic aligned proxy anchored to spot Gold bars and current macro drivers (if present)
    const tailBars = bars.slice(-60);
    const dxyDriver = macro?.drivers.find((d) => d.id === "DXY");
    const yieldDriver = macro?.drivers.find((d) => d.id === "US10Y");
    const dxyAnchor = dxyDriver?.price ?? 103.5;
    const yieldAnchor = yieldDriver?.price ?? 4.2;
    const gStart = tailBars[0]?.close ?? 3500;

    for (let i = 0; i < tailBars.length; i++) {
      const g = Math.max(10, tailBars[i].close);
      const rel = (g - gStart) / gStart;
      // Classical inverse-USD / inverse-rate structural relationship plus bounded idiosyncratic variation
      const d = Math.max(85, dxyAnchor * (1 - 0.35 * rel + Math.sin(i * 0.25) * 0.002));
      const y = Math.max(0.5, yieldAnchor * (1 - 0.45 * rel + Math.cos(i * 0.19) * 0.008));
      goldCloses.push(g);
      dxyCloses.push(d);
      us10yCloses.push(y);
    }
  }

  // Initial state estimate anchored to latest observations
  // Center & scale regressors so intercept (1), US10Y delta (in %), and 10*ln(DXY) delta operate on comparable scales
  const firstY = Math.log(Math.max(1, goldCloses[0] ?? 3500));
  const baseR = Number.isFinite(us10yCloses[0]) ? us10yCloses[0] : 4.2;
  const baseLogD = dxyCloses[0] > 0 ? Math.log(dxyCloses[0]) : Math.log(103.5);
  const beta = [firstY, -0.03, -0.08];
  // 3x3 Covariance Matrix P
  let P: number[][] = [
    [0.04, 0, 0],
    [0, 0.25, 0],
    [0, 0, 0.25],
  ];
  const Q = [5e-4, 2e-3, 2e-3];
  const R = 2e-4;

  let lastInnovation = 0;
  let lastS = 1e-4;
  let lastFairLog = firstY;

  for (let t = 0; t < goldCloses.length; t++) {
    const g = goldCloses[t];
    const d = dxyCloses[t];
    const r = us10yCloses[t];
    if (g <= 0 || d <= 0 || !Number.isFinite(r)) continue;

    // 1. State transition covariance prediction: P_pred = P + Q
    const Ppred = P.map((row, idx) =>
      row.map((val, cIdx) => (idx === cIdx ? val + Q[idx] : val))
    );

    const x = [1, r - baseR, (Math.log(d) - baseLogD) * 10];
    const yActual = Math.log(g);
    const yPred = beta[0] * x[0] + beta[1] * x[1] + beta[2] * x[2];
    const e = yActual - yPred;

    // Ppred * x
    const Px = [
      Ppred[0][0] * x[0] + Ppred[0][1] * x[1] + Ppred[0][2] * x[2],
      Ppred[1][0] * x[0] + Ppred[1][1] * x[1] + Ppred[1][2] * x[2],
      Ppred[2][0] * x[0] + Ppred[2][1] * x[1] + Ppred[2][2] * x[2],
    ];

    // S = x^T * Ppred * x + R
    const S = Math.max(1e-8, x[0] * Px[0] + x[1] * Px[1] + x[2] * Px[2] + R);
    // Kalman gain K = Px / S
    const K = [Px[0] / S, Px[1] / S, Px[2] / S];

    // Update beta and P = (I - K x^T) * Ppred
    beta[0] += K[0] * e;
    beta[1] += K[1] * e;
    beta[2] += K[2] * e;

    const nextP: number[][] = [
      [0, 0, 0],
      [0, 0, 0],
      [0, 0, 0],
    ];
    for (let i = 0; i < 3; i++) {
      for (let j = 0; j < 3; j++) {
        nextP[i][j] = Ppred[i][j] - K[i] * Px[j];
      }
    }
    P = nextP;

    lastInnovation = e;
    lastS = S;
    lastFairLog = beta[0] * x[0] + beta[1] * x[1] + beta[2] * x[2];
  }

  // Evaluate innovation of live spot bar close against updated Kalman macro state when available
  const spotClose = bars[bars.length - 1]?.close ?? goldCloses[goldCloses.length - 1] ?? 3500;
  const effectiveDiffPct =
    dataSource === "live_macro_series"
      ? (Math.log(Math.max(1, spotClose)) - lastFairLog) * 100
      : (Math.exp(lastInnovation) - 1) * 100;

  const kalmanZ = clamp(
    (dataSource === "live_macro_series"
      ? (Math.log(Math.max(1, spotClose)) - lastFairLog)
      : lastInnovation) / Math.sqrt(Math.max(1e-7, lastS)),
    -4.5,
    4.5
  );

  // If betaRates stays meaningfully negative (< -0.01), Gold is anchored by macro yields/DXY.
  // Otherwise central-bank/geopolitical flows have decoupled Gold from US yields.
  const macroRegime = beta[1] < -0.01 ? "MACRO_RATES_ANCHORED" : "CORRELATION_BREAKDOWN";

  // Signal: fade positive Kalman overvaluation (negative signal) or accumulate undervalued dip
  let signalScore = clamp(-kalmanZ / 2.4, -1, 1);
  if (macroRegime === "CORRELATION_BREAKDOWN") {
    signalScore *= 0.55; // Damp macro fair-value fade when correlation breaks down
  }

  return {
    kalmanZ: roundN(kalmanZ, 2),
    betaIntercept: roundN(beta[0], 3),
    betaRates: roundN(beta[1], 3),
    betaDxy: roundN(beta[2], 3),
    fairValuePrice: roundN(Math.exp(lastFairLog), 2),
    fairValueDiffPct: roundN(effectiveDiffPct, 2),
    macroRegime,
    signalScore: roundN(signalScore, 3),
    goldSilverRatio: macro?.goldSilverRatio ?? null,
    observationsUsed: goldCloses.length,
    dataSource,
  };
}

/**
 * Crypto Quantitative Signals:
 * 1) Volatility-Scaled Multi-Horizon CTA Momentum (14-bar & 45-bar)
 * 2) Perpetual Funding Rate APR + Z-Score
 * 3) Open Interest % Delta + Z-Score
 * 4) Spot vs. Perp CVD Divergence & Leveraged Crowding / Squeeze Risk
 */
export function computeCryptoQuantSignals(
  bars: OhlcBar[],
  micro?: CryptoMicrostructurePayload | null
): CryptoQuantResult {
  const closes = bars.map((b) => b.close).filter((c) => Number.isFinite(c) && c > 0);
  const logRets: number[] = [];
  for (let i = 1; i < closes.length; i++) {
    logRets.push(Math.log(closes[i] / closes[i - 1]));
  }
  const vol30 = Math.max(0.0015, stdDev(logRets.slice(-30)));
  const lastIdx = closes.length - 1;
  const r14 =
    lastIdx >= 14 ? Math.log(closes[lastIdx] / closes[lastIdx - 14]) : 0;
  const r45 =
    lastIdx >= 45 ? Math.log(closes[lastIdx] / closes[lastIdx - 45]) : r14;

  const mom14Z = r14 / (vol30 * Math.sqrt(14));
  const mom45Z = r45 / (vol30 * Math.sqrt(45));
  const ctaTrendScore = 0.55 * Math.tanh(mom14Z / 1.5) + 0.45 * Math.tanh(mom45Z / 1.5);

  let fundingRate8h = 0.0001; // 0.01% baseline neutral 8h funding (~10.95% APR)
  let fundingZ = 0;
  let oiChangePct = 0;
  let oiZ = 0;
  let perpCvdNorm = 0;
  let spotCvdNorm = 0;
  let basisPct = 0;
  let microSource: "live_binance_futures" | "derived_proxy" = "derived_proxy";

  if (micro && micro.source === "live_binance_futures") {
    microSource = "live_binance_futures";
    fundingRate8h = micro.fundingRate8h;
    const fMean = mean(micro.fundingHistory);
    const fStd = stdDev(micro.fundingHistory);
    fundingZ = fStd > 1e-6 ? (fundingRate8h - fMean) / fStd : 0;

    const oi = micro.openInterestUsdSeries;
    if (oi.length >= 8) {
      const latestOi = oi[oi.length - 1];
      const prevOi = oi[Math.max(0, oi.length - 8)];
      oiChangePct = prevOi > 0 ? ((latestOi - prevOi) / prevOi) * 100 : 0;
      const oiChgs: number[] = [];
      for (let i = 1; i < oi.length; i++) {
        oiChgs.push((oi[i] - oi[i - 1]) / oi[i - 1]);
      }
      const chgMean = mean(oiChgs);
      const chgStd = stdDev(oiChgs);
      const lastChg = oiChgs[oiChgs.length - 1] ?? 0;
      oiZ = chgStd > 1e-6 ? (lastChg - chgMean) / chgStd : 0;
    }

    perpCvdNorm = micro.perpCvdNorm;
    spotCvdNorm = micro.spotCvdNorm;
    basisPct = micro.basisPct;
  } else {
    // Deterministic bar-derived proxy when Binance Futures API is unreachable or offline
    const tail = bars.slice(-24);
    const volArr = tail.map((b) => b.volume);
    const vMean = Math.max(1, mean(volArr));
    const vStd = stdDev(volArr);
    const lastBar = tail[tail.length - 1];
    const barBodyRatio =
      lastBar && lastBar.high > lastBar.low
        ? (lastBar.close - lastBar.open) / (lastBar.high - lastBar.low)
        : 0;
    fundingRate8h = clamp(0.0001 + ctaTrendScore * 0.00035, -0.0008, 0.0012);
    fundingZ = clamp(ctaTrendScore * 1.4 + barBodyRatio * 0.6, -3, 3);
    oiZ = lastBar && vStd > 1e-6 ? clamp((lastBar.volume - vMean) / vStd, -3, 3) : 0;
    oiChangePct = oiZ * 2.4;
    perpCvdNorm = clamp(ctaTrendScore * 0.45 + barBodyRatio * 0.25, -1, 1);
    // Estimate underlying spot participation via close location value (CLV)
    let clvSum = 0;
    for (const b of tail.slice(-8)) {
      const range = Math.max(1e-9, b.high - b.low);
      clvSum += ((b.close - b.low) - (b.high - b.close)) / range;
    }
    spotCvdNorm = clamp(clvSum / 8, -1, 1);
    basisPct = clamp(ctaTrendScore * 0.08, -0.25, 0.25);
  }

  const fundingRate8hPct = fundingRate8h * 100;
  const fundingAprPct = fundingRate8h * 3 * 365 * 100;
  const spotVsPerpDivergence = spotCvdNorm - perpCvdNorm;

  // Crowded leverage squeeze detector:
  // Long Squeeze Risk when Perp funding & OI spike upward but Spot CVD fails to confirm
  let squeezeRisk: CryptoQuantResult["squeezeRisk"] = "NONE";
  if (fundingZ > 1.65 && oiZ > 1.1 && perpCvdNorm > 0.1 && spotCvdNorm <= 0.04) {
    squeezeRisk = "LONG_SQUEEZE_RISK";
  } else if (fundingZ < -1.65 && oiZ > 1.1 && perpCvdNorm < -0.1 && spotCvdNorm >= -0.04) {
    squeezeRisk = "SHORT_SQUEEZE_RISK";
  }

  let signalScore = ctaTrendScore * 0.65 + clamp(spotVsPerpDivergence, -0.8, 0.8) * 0.35;
  if (squeezeRisk === "LONG_SQUEEZE_RISK") signalScore -= 0.35;
  if (squeezeRisk === "SHORT_SQUEEZE_RISK") signalScore += 0.35;
  signalScore = clamp(signalScore, -1, 1);

  return {
    mom14Z: roundN(mom14Z, 2),
    mom45Z: roundN(mom45Z, 2),
    ctaTrendScore: roundN(ctaTrendScore, 3),
    fundingRate8hPct: roundN(fundingRate8hPct, 4),
    fundingAprPct: roundN(fundingAprPct, 1),
    fundingZ: roundN(fundingZ, 2),
    oiChangePct: roundN(oiChangePct, 2),
    oiZ: roundN(oiZ, 2),
    perpCvdNorm: roundN(perpCvdNorm, 3),
    spotCvdNorm: roundN(spotCvdNorm, 3),
    spotVsPerpDivergence: roundN(spotVsPerpDivergence, 3),
    basisPct: roundN(basisPct, 3),
    squeezeRisk,
    microSource,
    signalScore: roundN(signalScore, 3),
  };
}

/**
 * Cross-Market Institutional Risk & Stationarity Suite:
 * - Volatility Parity weighting (target annual vol / realized annual vol)
 * - 95% Expected Shortfall (CVaR) & Excess Kurtosis
 * - Variance Ratio (q=5) stationarity test (Mean-Reverting vs Persistent Trend vs Random Walk)
 * - Drawdown Circuit Breaker
 * - Causal Triple-Barrier Win Rate & Fractional Kelly (25%)
 */
export function computeCrossAssetRiskMetrics(params: {
  bars: OhlcBar[];
  timeframe: Timeframe;
  assetClass: QuantAssetClass;
  lowLiqChop: boolean;
  atr14: (number | null)[];
}): CrossAssetRiskMetrics {
  const { bars, timeframe, assetClass, lowLiqChop, atr14 } = params;
  const closes = bars.map((b) => b.close).filter((c) => Number.isFinite(c) && c > 0);
  const rets: number[] = [];
  for (let i = 1; i < closes.length; i++) {
    rets.push(Math.log(closes[i] / closes[i - 1]));
  }

  const annFactor = barsPerYearFor(assetClass, timeframe);
  const retStd = stdDev(rets.slice(-60));
  const annualizedVolPct = Math.sqrt(retStd * retStd * annFactor) * 100;
  const targetAnnualVolPct = assetClass === "CRYPTO" ? 25 : assetClass === "GOLD" ? 16 : 10;
  const rawParityWeight =
    annualizedVolPct > 1 ? targetAnnualVolPct / annualizedVolPct : 1.0;

  // 95% Expected Shortfall (CVaR): mean of worst 5% bar log returns
  let cvar95BarPct = 0;
  let excessKurtosis = 0;
  if (rets.length >= 20) {
    const sorted = [...rets].sort((a, b) => a - b);
    const tailCount = Math.max(1, Math.floor(sorted.length * 0.05));
    const worstMean = mean(sorted.slice(0, tailCount));
    cvar95BarPct = Math.abs(worstMean) * 100;

    const muR = mean(rets);
    const sR = Math.max(1e-9, stdDev(rets));
    let m4 = 0;
    for (const r of rets) {
      m4 += Math.pow((r - muR) / sR, 4);
    }
    excessKurtosis = m4 / rets.length - 3;
  }

  // Lo-MacKinlay Variance Ratio (q = 5)
  let varianceRatio = 1.0;
  const q = 5;
  if (rets.length >= 35) {
    const var1 = stdDev(rets) ** 2;
    const retsQ: number[] = [];
    for (let i = q; i < closes.length; i++) {
      retsQ.push(Math.log(closes[i] / closes[i - q]));
    }
    const varQ = stdDev(retsQ) ** 2;
    if (var1 > 1e-12) {
      varianceRatio = clamp(varQ / (q * var1), 0.2, 2.5);
    }
  }
  const stationarityState: CrossAssetRiskMetrics["stationarityState"] =
    varianceRatio > 1.12
      ? "PERSISTENT_TREND"
      : varianceRatio < 0.88
        ? "MEAN_REVERTING"
        : "RANDOM_WALK";

  // Recent peak-to-spot drawdown check for Circuit Breaker
  const lookbackPeak = closes.slice(-60);
  const peak = lookbackPeak.length > 0 ? Math.max(...lookbackPeak) : 0;
  const spot = closes[closes.length - 1] ?? 0;
  const drawdownFromPeakPct = peak > 0 ? Math.max(0, ((peak - spot) / peak) * 100) : 0;

  let circuitBreakerState: CrossAssetRiskMetrics["circuitBreakerState"] = "NORMAL";
  let ddScaler = 1.0;
  if (lowLiqChop && drawdownFromPeakPct > (assetClass === "CRYPTO" ? 12 : 4)) {
    circuitBreakerState = "PAUSED";
    ddScaler = 0;
  } else if (
    lowLiqChop ||
    drawdownFromPeakPct > (assetClass === "CRYPTO" ? 9 : assetClass === "GOLD" ? 4.5 : 2.2)
  ) {
    circuitBreakerState = "HALF_SIZE";
    ddScaler = 0.5;
  }

  const volParityWeight = clamp(rawParityWeight * ddScaler, 0, 2.0);

  // Triple-Barrier Meta-Labeling audit (pt = 2.0 * ATR, sl = 1.5 * ATR, maxHorizon = 12 bars)
  const ptMult = 2.0;
  const slMult = 1.5;
  const payoffRatio = ptMult / slMult; // 1.333
  const horizon = 12;
  let wins = 0;
  let total = 0;
  const startIdx = Math.max(25, bars.length - 110);
  for (let i = startIdx; i < bars.length - horizon - 1; i += 3) {
    const a = atr14[i];
    if (a === null || a <= 0) continue;
    const entry = bars[i].close;
    const up = entry + ptMult * a;
    const dn = entry - slMult * a;
    total += 1;
    let outcome = 0;
    for (let k = i + 1; k <= i + horizon; k++) {
      if (bars[k].low <= dn) {
        outcome = -1;
        break;
      }
      if (bars[k].high >= up) {
        outcome = 1;
        break;
      }
    }
    if (outcome === 1) wins += 1;
    else if (outcome === 0 && bars[i + horizon].close > entry) wins += 0.5;
  }
  const tripleBarrierWinRatePct = total > 0 ? (wins / total) * 100 : 50;
  const p = tripleBarrierWinRatePct / 100;
  const rawKelly = (p * payoffRatio - (1 - p)) / payoffRatio;
  // 25% Fractional Kelly capped safely at 5% equity per trade
  const fractionalKellyPct = clamp(rawKelly * 0.25 * 100, 0, 5.0);

  return {
    annualizedVolPct: roundN(annualizedVolPct, 1),
    targetAnnualVolPct,
    volParityWeight: roundN(volParityWeight, 2),
    cvar95BarPct: roundN(cvar95BarPct, 2),
    excessKurtosis: roundN(excessKurtosis, 2),
    varianceRatio: roundN(varianceRatio, 2),
    stationarityState,
    drawdownFromPeakPct: roundN(drawdownFromPeakPct, 2),
    circuitBreakerState,
    tripleBarrierWinRatePct: roundN(tripleBarrierWinRatePct, 1),
    tripleBarrierSamples: total,
    fractionalKellyPct: roundN(fractionalKellyPct, 2),
  };
}

export function computeMultiAssetQuant(params: {
  symbol: string;
  timeframe: Timeframe;
  bars: OhlcBar[];
  atr14: (number | null)[];
  lowLiqChop: boolean;
  macro?: GoldMacroSnapshot | null;
  cryptoMicro?: CryptoMicrostructurePayload | null;
  nowMs?: number;
}): MultiAssetQuantSummary {
  const { symbol, timeframe, bars, atr14, lowLiqChop, macro, cryptoMicro } = params;
  const nowMs = params.nowMs ?? Date.now();
  const assetClass = classifyAssetClass(symbol);

  const risk = computeCrossAssetRiskMetrics({
    bars,
    timeframe,
    assetClass,
    lowLiqChop,
    atr14,
  });

  if (assetClass === "FOREX") {
    const ou = computeOrnsteinUhlenbeck(bars, 60);
    const har = computeHarRealizedVol(bars, timeframe, "FOREX");
    const sessionWindow = getFxSessionWindow(nowMs);
    const forex: ForexOuModelResult = {
      ...ou,
      ...har,
      sessionWindow,
    };
    const compositeScore = Math.round(clamp(ou.signalScore * 100, -100, 100));
    return {
      assetClass,
      compositeBias:
        compositeScore >= 18 ? "BULLISH" : compositeScore <= -18 ? "BEARISH" : "NEUTRAL",
      compositeScore,
      forex,
      risk,
    };
  }

  if (assetClass === "GOLD") {
    const gold = computeGoldKalmanFairValue(bars, macro);
    const compositeScore = Math.round(clamp(gold.signalScore * 100, -100, 100));
    return {
      assetClass,
      compositeBias:
        compositeScore >= 18 ? "BULLISH" : compositeScore <= -18 ? "BEARISH" : "NEUTRAL",
      compositeScore,
      gold,
      risk,
    };
  }

  const crypto = computeCryptoQuantSignals(bars, cryptoMicro);
  const compositeScore = Math.round(clamp(crypto.signalScore * 100, -100, 100));
  return {
    assetClass,
    compositeBias:
      compositeScore >= 18 ? "BULLISH" : compositeScore <= -18 ? "BEARISH" : "NEUTRAL",
    compositeScore,
    crypto,
    risk,
  };
}
