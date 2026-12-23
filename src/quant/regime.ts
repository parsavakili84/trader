/**
 * Deterministic 5-Regime Classifier with Hysteresis + LOW_LIQ_CHOP flag:
 * - TRENDING_BULL
 * - TRENDING_BEAR
 * - RANGING
 * - SQUEEZE
 * - HIGH_VOL_SHOCK
 * + Auxiliary flag: LOW_LIQ_CHOP
 * + Regime Compatibility Matrix
 */

import type {
  IndicatorSeries,
  MarketRegime,
  OhlcBar,
  RegimeAssessment,
  RegimeCompatibilityRow,
} from "./types";

const BASE_MATRIX: { strategy: string; scores: Record<MarketRegime, "Aligned" | "Caution" | "Avoid"> }[] = [
  {
    strategy: "Trend Pullback (BOS + Zone Retest)",
    scores: {
      TRENDING_BULL: "Aligned",
      TRENDING_BEAR: "Aligned",
      RANGING: "Avoid",
      SQUEEZE: "Caution",
      HIGH_VOL_SHOCK: "Avoid",
    },
  },
  {
    strategy: "Volatility Expansion Breakout",
    scores: {
      TRENDING_BULL: "Aligned",
      TRENDING_BEAR: "Aligned",
      RANGING: "Avoid",
      SQUEEZE: "Aligned",
      HIGH_VOL_SHOCK: "Caution",
    },
  },
  {
    strategy: "Value-Area Mean Reversion (VAH/VAL)",
    scores: {
      TRENDING_BULL: "Caution",
      TRENDING_BEAR: "Caution",
      RANGING: "Aligned",
      SQUEEZE: "Caution",
      HIGH_VOL_SHOCK: "Avoid",
    },
  },
  {
    strategy: "CHoCH + RSI Divergence Reversal",
    scores: {
      TRENDING_BULL: "Caution",
      TRENDING_BEAR: "Caution",
      RANGING: "Aligned",
      SQUEEZE: "Avoid",
      HIGH_VOL_SHOCK: "Caution",
    },
  },
];

function rollingZScore(values: number[], idx: number, window = 40): number {
  const start = Math.max(0, idx - window + 1);
  const slice: number[] = [];
  for (let i = start; i <= idx; i++) {
    if (Number.isFinite(values[i]) && values[i] > 0) slice.push(values[i]);
  }
  if (slice.length < 10) return 0;
  const mean = slice.reduce((a, b) => a + b, 0) / slice.length;
  const variance = slice.reduce((a, b) => a + (b - mean) ** 2, 0) / slice.length;
  const std = Math.sqrt(variance);
  return std > 1e-9 ? (values[idx] - mean) / std : 0;
}

export function classifyRegimesWithHysteresis(
  bars: OhlcBar[],
  indicators: IndicatorSeries,
  hysteresisThreshold = 2
): RegimeAssessment {
  const n = bars.length;
  const atrPct = bars.map((b, i) => {
    const a = indicators.atr14[i];
    return a !== null && b.close > 0 ? a / b.close : 0;
  });

  const rawSeries: MarketRegime[] = new Array(n).fill("RANGING");
  const zScores: number[] = new Array(n).fill(0);

  for (let i = 0; i < n; i++) {
    const z = rollingZScore(atrPct, i, 40);
    zScores[i] = z;

    const bbU = indicators.bbUpper[i];
    const bbL = indicators.bbLower[i];
    const kcU = indicators.keltnerUpper[i];
    const kcL = indicators.keltnerLower[i];
    const squeeze = bbU !== null && bbL !== null && kcU !== null && kcL !== null && bbU < kcU && bbL > kcL;

    const adx = indicators.adx14[i];
    const e20 = indicators.ema20[i];
    const e50 = indicators.ema50[i];
    const close = bars[i].close;

    if (z >= 2.15) {
      rawSeries[i] = "HIGH_VOL_SHOCK";
    } else if (squeeze) {
      rawSeries[i] = "SQUEEZE";
    } else if (adx >= 22 && e20 !== null && e50 !== null && e20 > e50 && close > e50) {
      rawSeries[i] = "TRENDING_BULL";
    } else if (adx >= 22 && e20 !== null && e50 !== null && e20 < e50 && close < e50) {
      rawSeries[i] = "TRENDING_BEAR";
    } else {
      rawSeries[i] = "RANGING";
    }
  }

  // Apply hysteresis: require `hysteresisThreshold` consecutive bars to transition
  // (immediate override allowed for emergency HIGH_VOL_SHOCK with z >= 2.4).
  const smoothed: MarketRegime[] = new Array(n).fill("RANGING");
  let current: MarketRegime = rawSeries[0] ?? "RANGING";
  let pending: MarketRegime | null = null;
  let pendingStreak = 0;
  let barsInRegime = 1;

  for (let i = 0; i < n; i++) {
    const candidate = rawSeries[i];
    if (candidate === current) {
      pending = null;
      pendingStreak = 0;
      if (i > 0) barsInRegime += 1;
    } else if (candidate === "HIGH_VOL_SHOCK" && zScores[i] >= 2.4) {
      current = candidate;
      pending = null;
      pendingStreak = 0;
      barsInRegime = 1;
    } else {
      if (candidate === pending) {
        pendingStreak += 1;
      } else {
        pending = candidate;
        pendingStreak = 1;
      }
      if (pendingStreak >= hysteresisThreshold) {
        current = candidate;
        pending = null;
        pendingStreak = 0;
        barsInRegime = pendingStreak;
      } else if (i > 0) {
        barsInRegime += 1;
      }
    }
    smoothed[i] = current;
  }

  const last = Math.max(0, n - 1);
  const currentRegime = smoothed[last] ?? "RANGING";
  const lastRvol = indicators.rvol20[last] ?? 1;
  const lastAdx = indicators.adx14[last] ?? 0;

  // LOW_LIQ_CHOP flag: thin relative volume + weak directional efficiency
  const lowLiqChop = lastRvol < 0.72 && lastAdx < 21;

  const bbU = indicators.bbUpper[last];
  const bbL = indicators.bbLower[last];
  const kcU = indicators.keltnerUpper[last];
  const kcL = indicators.keltnerLower[last];
  const squeezeActive = Boolean(
    bbU !== null && bbL !== null && kcU !== null && kcL !== null && bbU < kcU && bbL > kcL
  );

  const compatibilityMatrix: RegimeCompatibilityRow[] = BASE_MATRIX.map((row) => ({
    strategy: row.strategy,
    scores: row.scores,
    activeRegimeFit: row.scores[currentRegime],
  }));

  return {
    current: currentRegime,
    lowLiqChop,
    barsInRegime,
    hysteresisThreshold,
    atrZScore: Math.round((zScores[last] ?? 0) * 100) / 100,
    adx: Math.round(lastAdx * 10) / 10,
    rvol: Math.round(lastRvol * 100) / 100,
    squeezeActive,
    series: smoothed,
    compatibilityMatrix,
  };
}
