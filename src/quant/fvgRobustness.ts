/**
 * FVG Strategy Robustness Suite:
 * - Trading Session & 24-Hour UTC Win-Rate Heatmap
 * - In-Sample (70%) vs. Out-of-Sample (30%) Walk-Forward Validation Split
 * - Deterministic Seeded Monte Carlo Equity & Drawdown Stress Test
 */

import type { FvgBacktestTradeRecord } from "./fvgBacktester";

export type TradingSessionId = "ASIA" | "LONDON" | "NY_OVERLAP" | "NY_LATE";

export interface FvgSessionStat {
  id: TradingSessionId;
  labelEn: string;
  labelFa: string;
  utcWindow: string;
  tradesCount: number;
  winsCount: number;
  winRatePct: number;
  avgR: number;
  netR: number;
}

export interface FvgHourlyHeatCell {
  hourUtc: number; // 0..23
  tradesCount: number;
  winsCount: number;
  winRatePct: number;
  avgR: number;
  netR: number;
}

export interface WalkForwardSplitStats {
  label: "IN_SAMPLE" | "OUT_OF_SAMPLE";
  tradesCount: number;
  winRatePct: number;
  realizedRrRatio: number;
  expectancyR: number;
  profitFactor: number;
  netR: number;
}

export interface FvgWalkForwardReport {
  sufficientData: boolean;
  inSample: WalkForwardSplitStats;
  outOfSample: WalkForwardSplitStats;
  stabilityVerdict: "ROBUST" | "ACCEPTABLE" | "OVERFIT_WARNING" | "LOW_SAMPLE";
  degradationPct: number;
}

export interface FvgMonteCarloReport {
  iterations: number;
  tradesPerPath: number;
  initialBalanceUsd: number;
  riskPct: number;
  p05FinalEquityUsd: number;
  medianFinalEquityUsd: number;
  p95FinalEquityUsd: number;
  medianMaxDrawdownPct: number;
  p95MaxDrawdownPct: number;
  riskOfRuin20Pct: number; // % of paths that experience >=20% max drawdown
  profitProbabilityPct: number; // % of paths finishing above initial balance
}

export interface FvgRobustnessBundle {
  sessions: FvgSessionStat[];
  hourlyHeatmap: FvgHourlyHeatCell[];
  walkForward: FvgWalkForwardReport;
  monteCarlo: FvgMonteCarloReport;
}

function round2(v: number): number {
  return Number.isFinite(v) ? Math.round(v * 100) / 100 : 0;
}

function classifySession(hourUtc: number): TradingSessionId {
  if (hourUtc < 8) return "ASIA";
  if (hourUtc < 13) return "LONDON";
  if (hourUtc < 17) return "NY_OVERLAP";
  return "NY_LATE";
}

function summarizeSplit(
  label: "IN_SAMPLE" | "OUT_OF_SAMPLE",
  trades: FvgBacktestTradeRecord[]
): WalkForwardSplitStats {
  const n = trades.length;
  if (n === 0) {
    return { label, tradesCount: 0, winRatePct: 0, realizedRrRatio: 0, expectancyR: 0, profitFactor: 0, netR: 0 };
  }
  let wins = 0;
  let losses = 0;
  let grossWin = 0;
  let grossLoss = 0;
  let netR = 0;
  for (const t of trades) {
    netR += t.realizedR;
    if (t.realizedR > 0.02) {
      wins++;
      grossWin += t.realizedR;
    } else if (t.realizedR < -0.02) {
      losses++;
      grossLoss += Math.abs(t.realizedR);
    }
  }
  const avgWin = wins > 0 ? grossWin / wins : 0;
  const avgLoss = losses > 0 ? grossLoss / losses : 0;
  return {
    label,
    tradesCount: n,
    winRatePct: round2((wins / n) * 100),
    realizedRrRatio: round2(avgLoss > 1e-6 ? Math.min(9.99, avgWin / avgLoss) : avgWin > 0 ? 9.99 : 0),
    expectancyR: round2(netR / n),
    profitFactor: round2(grossLoss > 1e-6 ? Math.min(9.99, grossWin / grossLoss) : grossWin > 0 ? 9.99 : 0),
    netR: round2(netR),
  };
}

/** Simple deterministic Mulberry32 PRNG for reproducible Monte Carlo stress tests. */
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

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.floor((sorted.length - 1) * p)));
  return sorted[idx];
}

export function computeFvgRobustnessBundle(params: {
  trades: FvgBacktestTradeRecord[]; // any order; sorted chronologically internally
  initialBalanceUsd: number;
  riskPct: number;
  mcIterations?: number;
  seed?: number;
}): FvgRobustnessBundle {
  const chrono = [...params.trades].sort((a, b) => a.entryTime - b.entryTime);
  const startBal = Math.max(100, params.initialBalanceUsd);
  const riskFrac = Math.max(0.001, Math.min(0.05, params.riskPct / 100));

  // 1. Session breakdown
  const sessionDefs: Array<{ id: TradingSessionId; labelEn: string; labelFa: string; utcWindow: string }> = [
    { id: "ASIA", labelEn: "Asia", labelFa: "آسیا", utcWindow: "00–07 UTC" },
    { id: "LONDON", labelEn: "London", labelFa: "لندن", utcWindow: "08–12 UTC" },
    { id: "NY_OVERLAP", labelEn: "LDN/NY Overlap", labelFa: "همپوشانی لندن/نیویورک", utcWindow: "13–16 UTC" },
    { id: "NY_LATE", labelEn: "NY Late", labelFa: "نیویورک پایانی", utcWindow: "17–23 UTC" },
  ];

  const sessionBuckets = new Map<TradingSessionId, FvgBacktestTradeRecord[]>();
  const hourlyBuckets: FvgBacktestTradeRecord[][] = Array.from({ length: 24 }, () => []);

  for (const t of chrono) {
    const h = new Date(t.entryTime * 1000).getUTCHours();
    const s = classifySession(h);
    const list = sessionBuckets.get(s) ?? [];
    list.push(t);
    sessionBuckets.set(s, list);
    hourlyBuckets[h].push(t);
  }

  const sessions: FvgSessionStat[] = sessionDefs.map((def) => {
    const list = sessionBuckets.get(def.id) ?? [];
    const n = list.length;
    const wins = list.filter((t) => t.realizedR > 0.02).length;
    const netR = list.reduce((s, t) => s + t.realizedR, 0);
    return {
      ...def,
      tradesCount: n,
      winsCount: wins,
      winRatePct: n > 0 ? round2((wins / n) * 100) : 0,
      avgR: n > 0 ? round2(netR / n) : 0,
      netR: round2(netR),
    };
  });

  const hourlyHeatmap: FvgHourlyHeatCell[] = hourlyBuckets.map((list, hourUtc) => {
    const n = list.length;
    const wins = list.filter((t) => t.realizedR > 0.02).length;
    const netR = list.reduce((s, t) => s + t.realizedR, 0);
    return {
      hourUtc,
      tradesCount: n,
      winsCount: wins,
      winRatePct: n > 0 ? round2((wins / n) * 100) : 0,
      avgR: n > 0 ? round2(netR / n) : 0,
      netR: round2(netR),
    };
  });

  // 2. Walk-Forward 70% In-Sample / 30% Out-of-Sample split
  const splitIdx = Math.max(1, Math.floor(chrono.length * 0.7));
  const inSample = summarizeSplit("IN_SAMPLE", chrono.slice(0, splitIdx));
  const outOfSample = summarizeSplit("OUT_OF_SAMPLE", chrono.slice(splitIdx));
  const sufficientData = chrono.length >= 10 && outOfSample.tradesCount >= 3;

  let stabilityVerdict: FvgWalkForwardReport["stabilityVerdict"] = "LOW_SAMPLE";
  let degradationPct = 0;
  if (sufficientData) {
    if (inSample.expectancyR > 0) {
      degradationPct = round2(((inSample.expectancyR - outOfSample.expectancyR) / inSample.expectancyR) * 100);
    } else {
      degradationPct = outOfSample.expectancyR < inSample.expectancyR ? 100 : 0;
    }

    if (outOfSample.expectancyR > 0 && outOfSample.winRatePct >= inSample.winRatePct * 0.85) {
      stabilityVerdict = "ROBUST";
    } else if (outOfSample.expectancyR >= -0.1 && outOfSample.profitFactor >= 0.9) {
      stabilityVerdict = "ACCEPTABLE";
    } else {
      stabilityVerdict = "OVERFIT_WARNING";
    }
  }

  // 3. Seeded Monte Carlo bootstrap simulation
  const iterations = Math.max(100, Math.min(2000, params.mcIterations ?? 500));
  const rSamples = chrono.map((t) => t.realizedR);
  const tradesPerPath = rSamples.length;
  const rng = mulberry32(params.seed ?? 20261225);

  const finalEquities: number[] = [];
  const maxDrawdowns: number[] = [];
  let ruinCount = 0;
  let profitCount = 0;

  if (tradesPerPath > 0) {
    for (let it = 0; it < iterations; it++) {
      let eq = startBal;
      let peak = startBal;
      let maxDd = 0;
      for (let k = 0; k < tradesPerPath; k++) {
        const r = rSamples[Math.floor(rng() * tradesPerPath)];
        eq = Math.max(1, eq * (1 + r * riskFrac));
        if (eq > peak) peak = eq;
        const dd = ((peak - eq) / peak) * 100;
        if (dd > maxDd) maxDd = dd;
      }
      finalEquities.push(eq);
      maxDrawdowns.push(maxDd);
      if (maxDd >= 20) ruinCount++;
      if (eq > startBal) profitCount++;
    }
  }

  finalEquities.sort((a, b) => a - b);
  maxDrawdowns.sort((a, b) => a - b);

  return {
    sessions,
    hourlyHeatmap,
    walkForward: {
      sufficientData,
      inSample,
      outOfSample,
      stabilityVerdict,
      degradationPct,
    },
    monteCarlo: {
      iterations: tradesPerPath > 0 ? iterations : 0,
      tradesPerPath,
      initialBalanceUsd: startBal,
      riskPct: params.riskPct,
      p05FinalEquityUsd: tradesPerPath > 0 ? round2(percentile(finalEquities, 0.05)) : startBal,
      medianFinalEquityUsd: tradesPerPath > 0 ? round2(percentile(finalEquities, 0.5)) : startBal,
      p95FinalEquityUsd: tradesPerPath > 0 ? round2(percentile(finalEquities, 0.95)) : startBal,
      medianMaxDrawdownPct: tradesPerPath > 0 ? round2(percentile(maxDrawdowns, 0.5)) : 0,
      p95MaxDrawdownPct: tradesPerPath > 0 ? round2(percentile(maxDrawdowns, 0.95)) : 0,
      riskOfRuin20Pct: tradesPerPath > 0 ? round2((ruinCount / iterations) * 100) : 0,
      profitProbabilityPct: tradesPerPath > 0 ? round2((profitCount / iterations) * 100) : 0,
    },
  };
}
