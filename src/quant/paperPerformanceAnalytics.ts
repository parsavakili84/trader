/**
 * Deterministic Advanced Performance Analytics & Win/Loss Ratio Series
 * for Paper Trading Journals (Main Decision Journal, FVG Bot Journal, Mirza Bot Journal).
 */

import type { PaperTrade } from "./paperAndRisk";
import type { FvgPaperTrade } from "./fvgBotStrategy";
import type { MirzaPaperTrade } from "./mirzaBotStrategy";

export interface JournalAnalyticsTrade {
  id: string;
  symbol: string;
  timeframe: string;
  side: "LONG" | "SHORT";
  status: string;
  isOpen: boolean;
  openedAtMs: number;
  closedAtMs: number | null;
  realizedR: number | null;
  realizedUsd: number | null;
  unrealizedR: number;
  riskUsd: number;
}

export interface SideBreakdownStats {
  closedCount: number;
  winsCount: number;
  lossesCount: number;
  breakevenCount: number;
  winRatePct: number;
  netR: number;
  netUsd: number;
  profitFactor: number | null; // null = infinite (wins > 0, losses == 0)
}

export interface SymbolBreakdownStats {
  symbol: string;
  closedCount: number;
  winsCount: number;
  lossesCount: number;
  breakevenCount: number;
  winRatePct: number;
  netR: number;
  netUsd: number;
}

export interface EquityCurvePoint {
  idx: number; // 0 = baseline start, 1..N = closed trades chronologically
  tradeId: string | null;
  symbol: string | null;
  side: "LONG" | "SHORT" | null;
  r: number;
  usd: number;
  cumR: number;
  cumUsd: number;
  drawdownR: number; // <= 0
  drawdownUsd: number; // <= 0
}

export interface RollingWinRatePoint {
  idx: number; // 1..N
  tradeId: string;
  symbol: string;
  isWin: boolean;
  cumWinRatePct: number;
  rollingWinRatePct: number;
  windowSize: number;
}

export interface RDistributionBucket {
  id: string;
  label: string;
  count: number;
  polarity: "loss" | "flat" | "win";
}

export interface PaperJournalAnalytics {
  totalCount: number;
  openCount: number;
  closedCount: number;
  winsCount: number;
  lossesCount: number;
  breakevenCount: number;

  winRatePct: number;
  lossRatePct: number;
  breakevenRatePct: number;
  /** Wins divided by Losses count; null if losses === 0 && wins > 0, 0 if no wins */
  winLossCountRatio: number | null;

  netR: number;
  netUsd: number;
  unrealizedR: number;
  grossWinR: number;
  grossLossR: number; // positive magnitude
  grossWinUsd: number;
  grossLossUsd: number; // positive magnitude

  /** Gross Win / Gross Loss; null if grossLoss === 0 && grossWin > 0 */
  profitFactor: number | null;
  /** Avg Win R / |Avg Loss R|; null if no losses && wins > 0 */
  payoffRatio: number | null;
  /** Expected R per closed trade (mean R) */
  expectancyR: number;
  /** Expected USD per closed trade */
  expectancyUsd: number;

  avgWinR: number;
  avgLossR: number; // negative or 0
  avgWinUsd: number;
  avgLossUsd: number; // negative or 0
  bestTradeR: number;
  worstTradeR: number;

  /** Max peak-to-trough drawdown in R (positive magnitude) */
  maxDrawdownR: number;
  /** Max peak-to-trough drawdown in USD (positive magnitude) */
  maxDrawdownUsd: number;
  /** Net R / Max Drawdown R; null if maxDrawdownR === 0 && netR > 0 */
  recoveryFactor: number | null;

  /** Per-trade Sharpe ratio (meanR / stdevR) */
  tradeSharpe: number;
  /** Per-trade Sortino ratio (meanR / downsideStdevR) */
  tradeSortino: number;
  /** Van Tharp System Quality Number: sqrt(N) * meanR / stdevR */
  sqn: number;

  maxWinStreak: number;
  maxLossStreak: number;
  currentStreakType: "WIN" | "LOSS" | "FLAT" | "NONE";
  currentStreakCount: number;

  longStats: SideBreakdownStats;
  shortStats: SideBreakdownStats;
  bySymbol: SymbolBreakdownStats[];

  equityCurve: EquityCurvePoint[];
  rollingWinRate: RollingWinRatePoint[];
  rDistribution: RDistributionBucket[];
}

const EPS = 1e-6;

function round2(v: number): number {
  return Math.round(v * 100) / 100;
}

function round1(v: number): number {
  return Math.round(v * 10) / 10;
}

function parseTimestampMs(iso: string | null | undefined, fallbackEpoch: number): number {
  if (iso) {
    const ms = Date.parse(iso);
    if (Number.isFinite(ms)) return ms;
  }
  if (Number.isFinite(fallbackEpoch) && fallbackEpoch > 0) {
    return fallbackEpoch < 1e12 ? fallbackEpoch * 1000 : fallbackEpoch;
  }
  return 0;
}

export function fromPaperTrades(trades: PaperTrade[]): JournalAnalyticsTrade[] {
  return trades.map((t) => ({
    id: t.id,
    symbol: t.symbol,
    timeframe: t.timeframe,
    side: t.direction === "BUY" ? "LONG" : "SHORT",
    status: t.status,
    isOpen: t.status === "OPEN",
    openedAtMs: parseTimestampMs(t.openedAtUtc, t.openedBarTime),
    closedAtMs: t.closedAtUtc ? parseTimestampMs(t.closedAtUtc, t.openedBarTime) : null,
    realizedR: t.realizedR,
    realizedUsd: t.realizedUsd,
    unrealizedR: t.unrealizedR,
    riskUsd: t.riskUsd,
  }));
}

export function fromFvgPaperTrades(trades: FvgPaperTrade[]): JournalAnalyticsTrade[] {
  return trades.map((t) => ({
    id: t.id,
    symbol: t.symbol,
    timeframe: t.timeframe,
    side: t.side,
    status: t.status,
    isOpen: t.status === "OPEN" || t.status === "HIT_TP1_OPEN",
    openedAtMs: parseTimestampMs(t.openedAtUtc, t.openedBarTime),
    closedAtMs: t.closedAtUtc ? parseTimestampMs(t.closedAtUtc, t.openedBarTime) : null,
    realizedR: t.realizedR,
    realizedUsd: t.realizedUsd,
    unrealizedR: t.unrealizedR,
    riskUsd: t.riskUsd,
  }));
}

export function fromMirzaPaperTrades(trades: MirzaPaperTrade[]): JournalAnalyticsTrade[] {
  return trades.map((t) => ({
    id: t.id,
    symbol: t.symbol,
    timeframe: t.timeframe,
    side: t.side,
    status: t.status,
    isOpen: t.status === "OPEN" || t.status === "HIT_TP1_5",
    openedAtMs: parseTimestampMs(t.openedAtUtc, t.openedAtTime),
    closedAtMs: t.closedAtUtc ? parseTimestampMs(t.closedAtUtc, t.openedAtTime) : null,
    realizedR: t.realizedR,
    realizedUsd: t.realizedPnlUsd,
    unrealizedR: t.unrealizedR,
    riskUsd: t.riskUsd,
  }));
}

function computeSideStats(closedTrades: JournalAnalyticsTrade[]): SideBreakdownStats {
  const wins = closedTrades.filter((t) => (t.realizedR ?? 0) > EPS);
  const losses = closedTrades.filter((t) => (t.realizedR ?? 0) < -EPS);
  const breakeven = closedTrades.length - wins.length - losses.length;

  const grossWinR = wins.reduce((acc, t) => acc + Math.max(0, t.realizedR ?? 0), 0);
  const grossLossR = losses.reduce((acc, t) => acc + Math.abs(Math.min(0, t.realizedR ?? 0)), 0);
  const grossWinUsd = wins.reduce((acc, t) => acc + Math.max(0, t.realizedUsd ?? 0), 0);
  const grossLossUsd = losses.reduce((acc, t) => acc + Math.abs(Math.min(0, t.realizedUsd ?? 0)), 0);

  const netR = closedTrades.reduce((acc, t) => acc + (t.realizedR ?? 0), 0);
  const netUsd = closedTrades.reduce((acc, t) => acc + (t.realizedUsd ?? 0), 0);

  let profitFactor: number | null = 0;
  if (grossLossUsd > EPS) {
    profitFactor = round2(grossWinUsd / grossLossUsd);
  } else if (grossLossR > EPS) {
    profitFactor = round2(grossWinR / grossLossR);
  } else if (grossWinUsd > EPS || grossWinR > EPS) {
    profitFactor = null; // infinite
  }

  return {
    closedCount: closedTrades.length,
    winsCount: wins.length,
    lossesCount: losses.length,
    breakevenCount: breakeven,
    winRatePct: closedTrades.length > 0 ? round1((wins.length / closedTrades.length) * 100) : 0,
    netR: round2(netR),
    netUsd: round2(netUsd),
    profitFactor,
  };
}

export function computePaperJournalAnalytics(
  trades: JournalAnalyticsTrade[],
  rollingWindow: number = 10
): PaperJournalAnalytics {
  const open = trades.filter((t) => t.isOpen);
  // Sort closed trades chronologically by close time (fallback to open time)
  const closed = trades
    .filter((t) => !t.isOpen)
    .slice()
    .sort((a, b) => {
      const ta = a.closedAtMs ?? a.openedAtMs;
      const tb = b.closedAtMs ?? b.openedAtMs;
      if (ta !== tb) return ta - tb;
      return a.openedAtMs - b.openedAtMs;
    });

  const wins = closed.filter((t) => (t.realizedR ?? 0) > EPS);
  const losses = closed.filter((t) => (t.realizedR ?? 0) < -EPS);
  const breakevenCount = closed.length - wins.length - losses.length;

  const grossWinR = wins.reduce((acc, t) => acc + Math.max(0, t.realizedR ?? 0), 0);
  const grossLossR = losses.reduce((acc, t) => acc + Math.abs(Math.min(0, t.realizedR ?? 0)), 0);
  const grossWinUsd = wins.reduce((acc, t) => acc + Math.max(0, t.realizedUsd ?? 0), 0);
  const grossLossUsd = losses.reduce((acc, t) => acc + Math.abs(Math.min(0, t.realizedUsd ?? 0)), 0);

  const netR = closed.reduce((acc, t) => acc + (t.realizedR ?? 0), 0);
  const netUsd = closed.reduce((acc, t) => acc + (t.realizedUsd ?? 0), 0);
  const unrealizedR = open.reduce((acc, t) => acc + (Number.isFinite(t.unrealizedR) ? t.unrealizedR : 0), 0);

  const winRatePct = closed.length > 0 ? round1((wins.length / closed.length) * 100) : 0;
  const lossRatePct = closed.length > 0 ? round1((losses.length / closed.length) * 100) : 0;
  const breakevenRatePct =
    closed.length > 0 ? round1((breakevenCount / closed.length) * 100) : 0;

  const winLossCountRatio =
    losses.length > 0
      ? round2(wins.length / losses.length)
      : wins.length > 0
        ? null
        : 0;

  let profitFactor: number | null = 0;
  if (grossLossUsd > EPS) {
    profitFactor = round2(grossWinUsd / grossLossUsd);
  } else if (grossLossR > EPS) {
    profitFactor = round2(grossWinR / grossLossR);
  } else if (grossWinUsd > EPS || grossWinR > EPS) {
    profitFactor = null;
  }

  const avgWinR = wins.length > 0 ? grossWinR / wins.length : 0;
  const avgLossR = losses.length > 0 ? -(grossLossR / losses.length) : 0;
  const avgWinUsd = wins.length > 0 ? grossWinUsd / wins.length : 0;
  const avgLossUsd = losses.length > 0 ? -(grossLossUsd / losses.length) : 0;

  const payoffRatio =
    Math.abs(avgLossR) > EPS
      ? round2(avgWinR / Math.abs(avgLossR))
      : avgWinR > EPS
        ? null
        : 0;

  const expectancyR = closed.length > 0 ? netR / closed.length : 0;
  const expectancyUsd = closed.length > 0 ? netUsd / closed.length : 0;

  const rValues = closed.map((t) => t.realizedR ?? 0);
  const bestTradeR = rValues.length > 0 ? Math.max(...rValues) : 0;
  const worstTradeR = rValues.length > 0 ? Math.min(...rValues) : 0;

  // Chronological equity curve, drawdown, rolling win rate, and streak analysis
  let cumR = 0;
  let cumUsd = 0;
  let peakR = 0;
  let peakUsd = 0;
  let maxDrawdownR = 0;
  let maxDrawdownUsd = 0;

  let maxWinStreak = 0;
  let maxLossStreak = 0;
  let curWinStreak = 0;
  let curLossStreak = 0;
  let currentStreakType: "WIN" | "LOSS" | "FLAT" | "NONE" = "NONE";
  let currentStreakCount = 0;

  const equityCurve: EquityCurvePoint[] = [
    {
      idx: 0,
      tradeId: null,
      symbol: null,
      side: null,
      r: 0,
      usd: 0,
      cumR: 0,
      cumUsd: 0,
      drawdownR: 0,
      drawdownUsd: 0,
    },
  ];

  const rollingWinRate: RollingWinRatePoint[] = [];
  let cumWinsSoFar = 0;
  const recentOutcomes: number[] = [];
  const winWindow = Math.max(2, rollingWindow);

  // R-multiple buckets
  let bDeepLoss = 0; // <= -1.0R
  let bSmallLoss = 0; // (-1.0R, 0)
  let bFlat = 0; // 0R
  let bSmallWin = 0; // (0, +1.0R]
  let bMedWin = 0; // (+1.0R, +2.0R]
  let bBigWin = 0; // > +2.0R

  for (let i = 0; i < closed.length; i++) {
    const t = closed[i];
    const r = t.realizedR ?? 0;
    const usd = t.realizedUsd ?? 0;

    cumR += r;
    cumUsd += usd;
    if (cumR > peakR) peakR = cumR;
    if (cumUsd > peakUsd) peakUsd = cumUsd;

    const ddR = peakR - cumR; // >= 0
    const ddUsd = peakUsd - cumUsd; // >= 0
    if (ddR > maxDrawdownR) maxDrawdownR = ddR;
    if (ddUsd > maxDrawdownUsd) maxDrawdownUsd = ddUsd;

    equityCurve.push({
      idx: i + 1,
      tradeId: t.id,
      symbol: t.symbol,
      side: t.side,
      r: round2(r),
      usd: round2(usd),
      cumR: round2(cumR),
      cumUsd: round2(cumUsd),
      drawdownR: round2(-ddR),
      drawdownUsd: round2(-ddUsd),
    });

    const isWin = r > EPS;
    const isLoss = r < -EPS;
    if (isWin) {
      cumWinsSoFar += 1;
      curWinStreak += 1;
      curLossStreak = 0;
      if (curWinStreak > maxWinStreak) maxWinStreak = curWinStreak;
      if (currentStreakType === "WIN") {
        currentStreakCount += 1;
      } else {
        currentStreakType = "WIN";
        currentStreakCount = 1;
      }
    } else if (isLoss) {
      curLossStreak += 1;
      curWinStreak = 0;
      if (curLossStreak > maxLossStreak) maxLossStreak = curLossStreak;
      if (currentStreakType === "LOSS") {
        currentStreakCount += 1;
      } else {
        currentStreakType = "LOSS";
        currentStreakCount = 1;
      }
    } else {
      curWinStreak = 0;
      curLossStreak = 0;
      if (currentStreakType === "FLAT") {
        currentStreakCount += 1;
      } else {
        currentStreakType = "FLAT";
        currentStreakCount = 1;
      }
    }

    recentOutcomes.push(isWin ? 1 : 0);
    if (recentOutcomes.length > winWindow) recentOutcomes.shift();
    const recentWins = recentOutcomes.reduce((a, b) => a + b, 0);

    rollingWinRate.push({
      idx: i + 1,
      tradeId: t.id,
      symbol: t.symbol,
      isWin,
      cumWinRatePct: round1((cumWinsSoFar / (i + 1)) * 100),
      rollingWinRatePct: round1((recentWins / recentOutcomes.length) * 100),
      windowSize: recentOutcomes.length,
    });

    if (r <= -1.0 + EPS) bDeepLoss += 1;
    else if (r < -EPS) bSmallLoss += 1;
    else if (r <= EPS) bFlat += 1;
    else if (r <= 1.0 + EPS) bSmallWin += 1;
    else if (r <= 2.0 + EPS) bMedWin += 1;
    else bBigWin += 1;
  }

  // Statistical dispersion: Trade Sharpe, Sortino, and SQN
  let tradeSharpe = 0;
  let tradeSortino = 0;
  let sqn = 0;
  if (rValues.length >= 2) {
    const mean = expectancyR;
    const variance =
      rValues.reduce((sum, r) => sum + (r - mean) * (r - mean), 0) / (rValues.length - 1);
    const stdev = Math.sqrt(variance);
    if (stdev > EPS) {
      tradeSharpe = round2(mean / stdev);
      sqn = round2((Math.sqrt(rValues.length) * mean) / stdev);
    }

    const downsideSq =
      rValues.reduce((sum, r) => sum + (r < 0 ? r * r : 0), 0) / rValues.length;
    const downsideDev = Math.sqrt(downsideSq);
    if (downsideDev > EPS) {
      tradeSortino = round2(mean / downsideDev);
    }
  }

  const recoveryFactor =
    maxDrawdownR > EPS
      ? round2(netR / maxDrawdownR)
      : netR > EPS
        ? null
        : 0;

  // Long vs Short breakdown
  const longStats = computeSideStats(closed.filter((t) => t.side === "LONG"));
  const shortStats = computeSideStats(closed.filter((t) => t.side === "SHORT"));

  // Per-Symbol breakdown
  const symbolMap = new Map<string, JournalAnalyticsTrade[]>();
  for (const t of closed) {
    const arr = symbolMap.get(t.symbol) ?? [];
    arr.push(t);
    symbolMap.set(t.symbol, arr);
  }
  const bySymbol: SymbolBreakdownStats[] = Array.from(symbolMap.entries())
    .map(([symbol, list]) => {
      const s = computeSideStats(list);
      return {
        symbol,
        closedCount: s.closedCount,
        winsCount: s.winsCount,
        lossesCount: s.lossesCount,
        breakevenCount: s.breakevenCount,
        winRatePct: s.winRatePct,
        netR: s.netR,
        netUsd: s.netUsd,
      };
    })
    .sort((a, b) => b.closedCount - a.closedCount || Math.abs(b.netR) - Math.abs(a.netR));

  const rDistribution: RDistributionBucket[] = [
    { id: "deep_loss", label: "≤ -1R", count: bDeepLoss, polarity: "loss" },
    { id: "small_loss", label: "-1..0R", count: bSmallLoss, polarity: "loss" },
    { id: "flat", label: "0R", count: bFlat, polarity: "flat" },
    { id: "small_win", label: "0..+1R", count: bSmallWin, polarity: "win" },
    { id: "med_win", label: "+1..+2R", count: bMedWin, polarity: "win" },
    { id: "big_win", label: "> +2R", count: bBigWin, polarity: "win" },
  ];

  return {
    totalCount: trades.length,
    openCount: open.length,
    closedCount: closed.length,
    winsCount: wins.length,
    lossesCount: losses.length,
    breakevenCount,
    winRatePct,
    lossRatePct,
    breakevenRatePct,
    winLossCountRatio,
    netR: round2(netR),
    netUsd: round2(netUsd),
    unrealizedR: round2(unrealizedR),
    grossWinR: round2(grossWinR),
    grossLossR: round2(grossLossR),
    grossWinUsd: round2(grossWinUsd),
    grossLossUsd: round2(grossLossUsd),
    profitFactor,
    payoffRatio,
    expectancyR: round2(expectancyR),
    expectancyUsd: round2(expectancyUsd),
    avgWinR: round2(avgWinR),
    avgLossR: round2(avgLossR),
    avgWinUsd: round2(avgWinUsd),
    avgLossUsd: round2(avgLossUsd),
    bestTradeR: round2(bestTradeR),
    worstTradeR: round2(worstTradeR),
    maxDrawdownR: round2(maxDrawdownR),
    maxDrawdownUsd: round2(maxDrawdownUsd),
    recoveryFactor,
    tradeSharpe,
    tradeSortino,
    sqn,
    maxWinStreak,
    maxLossStreak,
    currentStreakType,
    currentStreakCount,
    longStats,
    shortStats,
    bySymbol,
    equityCurve,
    rollingWinRate,
    rDistribution,
  };
}

export function paperTradesToCsv(trades: PaperTrade[]): string {
  const header = [
    "id",
    "symbol",
    "timeframe",
    "direction",
    "status",
    "openedAtUtc",
    "closedAtUtc",
    "entryPrice",
    "stopLossPrice",
    "target1_5R",
    "target2R",
    "riskUsd",
    "lotSize",
    "units",
    "unitLabel",
    "realizedR",
    "realizedUsd",
    "unrealizedR",
  ];
  const escape = (v: unknown): string => {
    const s = v === null || v === undefined ? "" : String(v);
    if (/[",\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
    return s;
  };
  const rows = trades.map((t) =>
    [
      t.id,
      t.symbol,
      t.timeframe,
      t.direction,
      t.status,
      t.openedAtUtc,
      t.closedAtUtc ?? "",
      t.entryPrice,
      t.stopLossPrice,
      t.target1_5R,
      t.target2R,
      t.riskUsd,
      t.lotSize,
      t.units,
      t.unitLabel,
      t.realizedR ?? "",
      t.realizedUsd ?? "",
      t.unrealizedR,
    ]
      .map(escape)
      .join(",")
  );
  return [header.join(","), ...rows].join("\n");
}
