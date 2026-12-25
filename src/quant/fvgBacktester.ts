/**
 * Dedicated Historical Backtesting Module for the Fair Value Gap (FVG) Strategy.
 *
 * Strictly causal chronological simulation:
 * - At bar i, only bars[0..i] are visible to zone scanning and trade planning.
 * - Conservative adverse-first intrabar resolution: if both SL and TP are touched
 *   inside the same candle, Stop-Loss is assumed filled first.
 * - Tracks planned R:R, realized win/loss payoff ratio (avgWinR / avgLossR),
 *   breakeven win rate vs. actual win rate, expectancy (R/trade), profit factor,
 *   MAE/MFE excursions, LONG vs. SHORT splits, outcome counts, equity/drawdown
 *   curves, and a multi-parameter sensitivity matrix.
 */

import type { OhlcBar } from "./types";
import {
  buildFvgTradePlan,
  sanitizeFvgBotConfig,
  scanPureFvgZonesWithConfig,
  type FvgBotConfig,
  type FvgEntryMode,
  type FvgStopMode,
  type FvgTradePlan,
} from "./fvgBotStrategy";

export type FvgBacktestTargetLevel = "TP1" | "TP2" | "TP3" | "PARTIAL_TP1_TP2";
export type FvgBacktestFillMode = "CLOSE_CONFIRM" | "LIMIT_EXACT";

export interface FvgBacktestOptions {
  targetLevel: FvgBacktestTargetLevel;
  moveSlToBeOnTp1: boolean;
  entryFillMode: FvgBacktestFillMode;
  feeBpsPerSide: number;
  slippageBpsPerSide: number;
  maxHoldBars: number;
  lookbackWindowBars: number;
}

export const DEFAULT_FVG_BACKTEST_OPTIONS: FvgBacktestOptions = {
  targetLevel: "PARTIAL_TP1_TP2",
  moveSlToBeOnTp1: true,
  entryFillMode: "CLOSE_CONFIRM",
  feeBpsPerSide: 5,
  slippageBpsPerSide: 3,
  maxHoldBars: 48,
  lookbackWindowBars: 120,
};

export function sanitizeFvgBacktestOptions(
  raw?: Partial<FvgBacktestOptions> | null
): FvgBacktestOptions {
  const b = DEFAULT_FVG_BACKTEST_OPTIONS;
  if (!raw || typeof raw !== "object") return { ...b };
  const validTargets: FvgBacktestTargetLevel[] = ["TP1", "TP2", "TP3", "PARTIAL_TP1_TP2"];
  const validFills: FvgBacktestFillMode[] = ["CLOSE_CONFIRM", "LIMIT_EXACT"];
  const clamp = (v: number, lo: number, hi: number, fb: number) =>
    Number.isFinite(v) ? Math.max(lo, Math.min(hi, v)) : fb;

  return {
    targetLevel: validTargets.includes(raw.targetLevel as FvgBacktestTargetLevel)
      ? (raw.targetLevel as FvgBacktestTargetLevel)
      : b.targetLevel,
    moveSlToBeOnTp1:
      typeof raw.moveSlToBeOnTp1 === "boolean" ? raw.moveSlToBeOnTp1 : b.moveSlToBeOnTp1,
    entryFillMode: validFills.includes(raw.entryFillMode as FvgBacktestFillMode)
      ? (raw.entryFillMode as FvgBacktestFillMode)
      : b.entryFillMode,
    feeBpsPerSide:
      Math.round(clamp(Number(raw.feeBpsPerSide ?? b.feeBpsPerSide), 0, 50, b.feeBpsPerSide) * 10) /
      10,
    slippageBpsPerSide:
      Math.round(
        clamp(Number(raw.slippageBpsPerSide ?? b.slippageBpsPerSide), 0, 50, b.slippageBpsPerSide) *
          10
      ) / 10,
    maxHoldBars: Math.round(clamp(Number(raw.maxHoldBars ?? b.maxHoldBars), 5, 200, b.maxHoldBars)),
    lookbackWindowBars: Math.round(
      clamp(Number(raw.lookbackWindowBars ?? b.lookbackWindowBars), 40, 500, b.lookbackWindowBars)
    ),
  };
}

export type FvgDetailedOutcome =
  | "TP1"
  | "TP2"
  | "TP3"
  | "PARTIAL_TP1_TP2"
  | "PARTIAL_TP1_SL_BE"
  | "SL"
  | "TIMEOUT"
  | "OPEN_MARK";

export interface FvgBacktestTradeRecord {
  id: string;
  zoneId: string;
  side: "LONG" | "SHORT";
  entryTime: number;
  exitTime: number;
  barsHeld: number;
  entryPrice: number;
  stopPrice: number;
  tp1Price: number;
  tp2Price: number;
  tp3Price: number;
  exitPrice: number;
  plannedRr: number;
  realizedR: number;
  maeR: number;
  mfeR: number;
  displacementRatio: number;
  gapPct: number;
  tp1Hit: boolean;
  outcome: FvgDetailedOutcome;
  pnlUsd: number;
  pnlPct: number;
}

export interface FvgSideMetrics {
  tradesCount: number;
  winsCount: number;
  lossesCount: number;
  breakevenCount: number;
  winRatePct: number;
  avgPlannedRr: number;
  avgWinR: number;
  avgLossR: number;
  realizedRrRatio: number;
  breakevenWinRatePct: number;
  edgeVsBreakevenPct: number;
  expectancyR: number;
  profitFactor: number;
  netR: number;
  netUsd: number;
  netReturnPct: number;
  avgMaeR: number;
  avgMfeR: number;
  avgBarsHeld: number;
  maxWinStreak: number;
  maxLossStreak: number;
}

export interface FvgEquityPoint {
  index: number;
  time: number;
  equity: number;
  drawdownPct: number;
  cumulativeR: number;
}

export interface FvgRDistributionBin {
  label: string;
  minR: number;
  maxR: number;
  count: number;
  isPositive: boolean;
}

export interface FvgOutcomeBreakdown {
  TP1: number;
  TP2: number;
  TP3: number;
  PARTIAL_TP1_TP2: number;
  PARTIAL_TP1_SL_BE: number;
  SL: number;
  TIMEOUT: number;
  OPEN_MARK: number;
}

export interface FvgBacktestReport {
  barsTotal: number;
  barsEvaluated: number;
  startTime: number;
  endTime: number;
  initialBalanceUsd: number;
  finalBalanceUsd: number;
  maxDrawdownPct: number;
  maxDrawdownR: number;
  recoveryFactor: number;
  sharpePerTrade: number;
  totalFrictionR: number;
  options: FvgBacktestOptions;
  configSnapshot: FvgBotConfig;
  overall: FvgSideMetrics;
  long: FvgSideMetrics;
  short: FvgSideMetrics;
  outcomes: FvgOutcomeBreakdown;
  rDistribution: FvgRDistributionBin[];
  equityCurve: FvgEquityPoint[];
  trades: FvgBacktestTradeRecord[];
}

export interface FvgSensitivityRow {
  id: string;
  label: string;
  entryMode: FvgEntryMode;
  stopMode: FvgStopMode;
  targetLevel: FvgBacktestTargetLevel;
  tradesCount: number;
  winRatePct: number;
  avgPlannedRr: number;
  realizedRrRatio: number;
  expectancyR: number;
  profitFactor: number;
  netR: number;
  maxDrawdownPct: number;
}

function roundPrice(v: number): number {
  if (!Number.isFinite(v)) return 0;
  if (Math.abs(v) >= 1000) return Math.round(v * 100) / 100;
  if (Math.abs(v) >= 10) return Math.round(v * 1000) / 1000;
  return Math.round(v * 100000) / 100000;
}

function round2(v: number): number {
  return Number.isFinite(v) ? Math.round(v * 100) / 100 : 0;
}

function computeSideMetrics(
  trades: FvgBacktestTradeRecord[],
  startBalance: number
): FvgSideMetrics {
  const n = trades.length;
  if (n === 0) {
    return {
      tradesCount: 0,
      winsCount: 0,
      lossesCount: 0,
      breakevenCount: 0,
      winRatePct: 0,
      avgPlannedRr: 0,
      avgWinR: 0,
      avgLossR: 0,
      realizedRrRatio: 0,
      breakevenWinRatePct: 50,
      edgeVsBreakevenPct: 0,
      expectancyR: 0,
      profitFactor: 0,
      netR: 0,
      netUsd: 0,
      netReturnPct: 0,
      avgMaeR: 0,
      avgMfeR: 0,
      avgBarsHeld: 0,
      maxWinStreak: 0,
      maxLossStreak: 0,
    };
  }

  let winsCount = 0;
  let lossesCount = 0;
  let breakevenCount = 0;
  let grossWinR = 0;
  let grossLossR = 0;
  let sumPlannedRr = 0;
  let sumNetR = 0;
  let sumNetUsd = 0;
  let sumMae = 0;
  let sumMfe = 0;
  let sumBars = 0;

  let curWinStreak = 0;
  let curLossStreak = 0;
  let maxWinStreak = 0;
  let maxLossStreak = 0;

  for (const t of trades) {
    sumPlannedRr += t.plannedRr;
    sumNetR += t.realizedR;
    sumNetUsd += t.pnlUsd;
    sumMae += t.maeR;
    sumMfe += t.mfeR;
    sumBars += t.barsHeld;

    if (t.realizedR > 0.02) {
      winsCount++;
      grossWinR += t.realizedR;
      curWinStreak++;
      curLossStreak = 0;
      if (curWinStreak > maxWinStreak) maxWinStreak = curWinStreak;
    } else if (t.realizedR < -0.02) {
      lossesCount++;
      grossLossR += Math.abs(t.realizedR);
      curLossStreak++;
      curWinStreak = 0;
      if (curLossStreak > maxLossStreak) maxLossStreak = curLossStreak;
    } else {
      breakevenCount++;
      curWinStreak = 0;
      curLossStreak = 0;
    }
  }

  const avgWinR = winsCount > 0 ? grossWinR / winsCount : 0;
  const avgLossR = lossesCount > 0 ? grossLossR / lossesCount : 0;
  const winRatePct = (winsCount / n) * 100;
  const realizedRrRatio =
    avgLossR > 1e-6 ? avgWinR / avgLossR : avgWinR > 0 ? 9.99 : 0;
  const breakevenWinRatePct =
    realizedRrRatio > 1e-6 ? 100 / (1 + realizedRrRatio) : 100;
  const expectancyR = sumNetR / n;
  const profitFactor =
    grossLossR > 1e-6 ? grossWinR / grossLossR : grossWinR > 0 ? 9.99 : 0;

  return {
    tradesCount: n,
    winsCount,
    lossesCount,
    breakevenCount,
    winRatePct: round2(winRatePct),
    avgPlannedRr: round2(sumPlannedRr / n),
    avgWinR: round2(avgWinR),
    avgLossR: round2(avgLossR),
    realizedRrRatio: round2(Math.min(9.99, realizedRrRatio)),
    breakevenWinRatePct: round2(breakevenWinRatePct),
    edgeVsBreakevenPct: round2(winRatePct - breakevenWinRatePct),
    expectancyR: round2(expectancyR),
    profitFactor: round2(Math.min(9.99, profitFactor)),
    netR: round2(sumNetR),
    netUsd: round2(sumNetUsd),
    netReturnPct: round2((sumNetUsd / Math.max(1, startBalance)) * 100),
    avgMaeR: round2(sumMae / n),
    avgMfeR: round2(sumMfe / n),
    avgBarsHeld: round2(sumBars / n),
    maxWinStreak,
    maxLossStreak,
  };
}

function buildRDistribution(trades: FvgBacktestTradeRecord[]): FvgRDistributionBin[] {
  const bins: FvgRDistributionBin[] = [
    { label: "<-1.2R", minR: -Infinity, maxR: -1.2, count: 0, isPositive: false },
    { label: "-1.2..-0.5", minR: -1.2, maxR: -0.5, count: 0, isPositive: false },
    { label: "-0.5..0R", minR: -0.5, maxR: 0, count: 0, isPositive: false },
    { label: "0..+1R", minR: 0, maxR: 1, count: 0, isPositive: true },
    { label: "+1..+2R", minR: 1, maxR: 2, count: 0, isPositive: true },
    { label: "+2..+3R", minR: 2, maxR: 3, count: 0, isPositive: true },
    { label: ">+3R", minR: 3, maxR: Infinity, count: 0, isPositive: true },
  ];
  for (const t of trades) {
    const r = t.realizedR;
    for (const b of bins) {
      const inLow = b.minR === -Infinity ? r < b.maxR : r >= b.minR;
      const inHigh = b.maxR === Infinity ? r >= b.minR : r < b.maxR;
      if (inLow && inHigh) {
        b.count++;
        break;
      }
    }
  }
  return bins;
}

/**
 * Executes a dedicated, strictly causal historical FVG backtest over `bars`.
 */
export function runFvgBacktestReport(
  bars: OhlcBar[],
  rawConfig: FvgBotConfig,
  rawOptions?: Partial<FvgBacktestOptions>
): FvgBacktestReport {
  const config = sanitizeFvgBotConfig(rawConfig);
  const options = sanitizeFvgBacktestOptions(rawOptions);
  const startBalance = Math.max(100, config.accountBalanceUsd);
  const warmupBars = 20;

  const emptyOutcomes: FvgOutcomeBreakdown = {
    TP1: 0,
    TP2: 0,
    TP3: 0,
    PARTIAL_TP1_TP2: 0,
    PARTIAL_TP1_SL_BE: 0,
    SL: 0,
    TIMEOUT: 0,
    OPEN_MARK: 0,
  };

  if (bars.length < warmupBars + 10) {
    return {
      barsTotal: bars.length,
      barsEvaluated: 0,
      startTime: bars[0]?.time ?? 0,
      endTime: bars[bars.length - 1]?.time ?? 0,
      initialBalanceUsd: startBalance,
      finalBalanceUsd: startBalance,
      maxDrawdownPct: 0,
      maxDrawdownR: 0,
      recoveryFactor: 0,
      sharpePerTrade: 0,
      totalFrictionR: 0,
      options,
      configSnapshot: config,
      overall: computeSideMetrics([], startBalance),
      long: computeSideMetrics([], startBalance),
      short: computeSideMetrics([], startBalance),
      outcomes: emptyOutcomes,
      rDistribution: buildRDistribution([]),
      equityCurve: [
        {
          index: 0,
          time: bars[0]?.time ?? 0,
          equity: startBalance,
          drawdownPct: 0,
          cumulativeR: 0,
        },
      ],
      trades: [],
    };
  }

  const frictionPerSide = (options.feeBpsPerSide + options.slippageBpsPerSide) / 10_000;
  let equity = startBalance;
  let peakEquity = startBalance;
  let maxDrawdownPct = 0;
  let cumR = 0;
  let peakCumR = 0;
  let maxDrawdownR = 0;
  let totalFrictionR = 0;

  const equityCurve: FvgEquityPoint[] = [
    {
      index: warmupBars,
      time: bars[warmupBars].time,
      equity: round2(equity),
      drawdownPct: 0,
      cumulativeR: 0,
    },
  ];
  const trades: FvgBacktestTradeRecord[] = [];
  const usedZoneIds = new Set<string>();
  const outcomes: FvgOutcomeBreakdown = { ...emptyOutcomes };

  interface ActivePosition {
    zoneId: string;
    side: "LONG" | "SHORT";
    entryBarIdx: number;
    entryTime: number;
    entryPrice: number;
    stopPrice: number;
    initialStopPrice: number;
    tp1Price: number;
    tp2Price: number;
    tp3Price: number;
    slDist: number;
    plannedRr: number;
    riskUsd: number;
    displacementRatio: number;
    gapPct: number;
    tp1Hit: boolean;
    maeR: number;
    mfeR: number;
  }

  let active: ActivePosition | null = null;
  const curveStep = Math.max(1, Math.floor((bars.length - warmupBars) / 60));

  const finalizeTrade = (
    pos: ActivePosition,
    exitTime: number,
    exitBarIdx: number,
    exitPrice: number,
    grossR: number,
    outcome: FvgDetailedOutcome
  ) => {
    const frictionR =
      (pos.entryPrice * frictionPerSide * 2) / Math.max(1e-8, pos.slDist);
    const realizedR = grossR - frictionR;
    totalFrictionR += frictionR;

    const pnlUsd = pos.riskUsd * realizedR;
    equity = Math.max(10, equity + pnlUsd);
    cumR += realizedR;

    if (equity > peakEquity) peakEquity = equity;
    const ddPct = peakEquity > 0 ? ((peakEquity - equity) / peakEquity) * 100 : 0;
    if (ddPct > maxDrawdownPct) maxDrawdownPct = ddPct;

    if (cumR > peakCumR) peakCumR = cumR;
    const ddR = peakCumR - cumR;
    if (ddR > maxDrawdownR) maxDrawdownR = ddR;

    outcomes[outcome] += 1;

    trades.push({
      id: `fvgbt_${pos.side.toLowerCase()}_${pos.entryTime}_${exitBarIdx}`,
      zoneId: pos.zoneId,
      side: pos.side,
      entryTime: pos.entryTime,
      exitTime,
      barsHeld: Math.max(1, exitBarIdx - pos.entryBarIdx),
      entryPrice: roundPrice(pos.entryPrice),
      stopPrice: roundPrice(pos.initialStopPrice),
      tp1Price: roundPrice(pos.tp1Price),
      tp2Price: roundPrice(pos.tp2Price),
      tp3Price: roundPrice(pos.tp3Price),
      exitPrice: roundPrice(exitPrice),
      plannedRr: round2(pos.plannedRr),
      realizedR: round2(realizedR),
      maeR: round2(pos.maeR),
      mfeR: round2(pos.mfeR),
      displacementRatio: pos.displacementRatio,
      gapPct: pos.gapPct,
      tp1Hit: pos.tp1Hit,
      outcome,
      pnlUsd: round2(pnlUsd),
      pnlPct: round2((pnlUsd / startBalance) * 100),
    });
  };

  for (let i = warmupBars; i < bars.length; i++) {
    const bar = bars[i];

    // 1. Manage open position (adverse-first intrabar SL check)
    if (active) {
      const isLong = active.side === "LONG";
      const favMove = isLong ? bar.high - active.entryPrice : active.entryPrice - bar.low;
      const advMove = isLong ? active.entryPrice - bar.low : bar.high - active.entryPrice;
      active.mfeR = Math.max(active.mfeR, Math.max(0, favMove / active.slDist));
      active.maeR = Math.max(active.maeR, Math.max(0, advMove / active.slDist));

      const hitSl = isLong ? bar.low <= active.stopPrice : bar.high >= active.stopPrice;
      const hitTp1 = isLong ? bar.high >= active.tp1Price : bar.low <= active.tp1Price;
      const hitTp2 = isLong ? bar.high >= active.tp2Price : bar.low <= active.tp2Price;
      const hitTp3 = isLong ? bar.high >= active.tp3Price : bar.low <= active.tp3Price;

      const tp1R = Math.abs(active.tp1Price - active.entryPrice) / active.slDist;
      const tp2R = Math.abs(active.tp2Price - active.entryPrice) / active.slDist;
      const tp3R = Math.abs(active.tp3Price - active.entryPrice) / active.slDist;

      if (hitSl) {
        if (options.targetLevel === "PARTIAL_TP1_TP2" && active.tp1Hit) {
          // Remaining 50% stopped at BE (or original stop if BE disabled)
          const exitPx = active.stopPrice;
          const remMove = isLong
            ? exitPx - active.entryPrice
            : active.entryPrice - exitPx;
          const remR = remMove / active.slDist;
          finalizeTrade(
            active,
            bar.time,
            i,
            exitPx,
            tp1R * 0.5 + remR * 0.5,
            "PARTIAL_TP1_SL_BE"
          );
        } else {
          finalizeTrade(active, bar.time, i, active.stopPrice, -1, "SL");
        }
        active = null;
      } else if (options.targetLevel === "TP1" && hitTp1) {
        finalizeTrade(active, bar.time, i, active.tp1Price, tp1R, "TP1");
        active = null;
      } else if (options.targetLevel === "TP2" && hitTp2) {
        finalizeTrade(active, bar.time, i, active.tp2Price, tp2R, "TP2");
        active = null;
      } else if (options.targetLevel === "TP3" && hitTp3) {
        finalizeTrade(active, bar.time, i, active.tp3Price, tp3R, "TP3");
        active = null;
      } else if (options.targetLevel === "PARTIAL_TP1_TP2") {
        if (!active.tp1Hit && hitTp1) {
          active.tp1Hit = true;
          if (options.moveSlToBeOnTp1) {
            active.stopPrice = active.entryPrice;
          }
        }
        if (active.tp1Hit && hitTp2) {
          finalizeTrade(
            active,
            bar.time,
            i,
            active.tp2Price,
            tp1R * 0.5 + tp2R * 0.5,
            "PARTIAL_TP1_TP2"
          );
          active = null;
        }
      }

      if (active && i - active.entryBarIdx >= options.maxHoldBars) {
        const move = isLong
          ? bar.close - active.entryPrice
          : active.entryPrice - bar.close;
        const closeR = move / active.slDist;
        const grossR =
          options.targetLevel === "PARTIAL_TP1_TP2" && active.tp1Hit
            ? tp1R * 0.5 + closeR * 0.5
            : closeR;
        finalizeTrade(active, bar.time, i, bar.close, grossR, "TIMEOUT");
        active = null;
      }
    }

    // 2. Scan for a new FVG setup strictly using bars[<= i]
    if (!active && i < bars.length - 1) {
      const startSlice = Math.max(0, i - options.lookbackWindowBars + 1);
      const slice = bars.slice(startSlice, i + 1);
      const zones = scanPureFvgZonesWithConfig(slice, config);
      const activeZones = zones.filter(
        (z) =>
          z.lifecycle !== "INVALIDATED" &&
          z.barsSinceFormed <= config.maxAgeBars &&
          !usedZoneIds.has(z.id)
      );

      const candidates = activeZones
        .filter((z) => {
          if (config.directionFilter === "LONG_ONLY" && z.direction !== "BULLISH") return false;
          if (config.directionFilter === "SHORT_ONLY" && z.direction !== "BEARISH") return false;
          return true;
        })
        .sort(
          (a, b) =>
            b.displacementRatio - a.displacementRatio ||
            a.barsSinceFormed - b.barsSinceFormed
        );

      let chosenPlan: FvgTradePlan | null = null;
      for (const z of candidates) {
        const plan = buildFvgTradePlan({
          bars: slice,
          zone: z,
          allActiveZones: activeZones,
          config,
        });
        if (!plan) continue;
        if (options.entryFillMode === "CLOSE_CONFIRM") {
          if (plan.triggeredNow) {
            chosenPlan = plan;
            break;
          }
        } else {
          // LIMIT_EXACT: fill if this closed bar actually reached planned entry without closing invalidated
          const touchedEntry =
            plan.side === "LONG"
              ? bar.low <= plan.entryPrice && bar.close > plan.stopPrice
              : bar.high >= plan.entryPrice && bar.close < plan.stopPrice;
          if (touchedEntry && z.confirmedIndex < slice.length - 1) {
            chosenPlan = plan;
            break;
          }
        }
      }

      if (chosenPlan) {
        const isLong = chosenPlan.side === "LONG";
        const entryPx =
          options.entryFillMode === "LIMIT_EXACT" ? chosenPlan.entryPrice : bar.close;
        const slDist = Math.max(Math.abs(entryPx - chosenPlan.stopPrice), entryPx * 0.0015);
        const stopPx = isLong ? entryPx - slDist : entryPx + slDist;

        // Ensure TP1 < TP2 < TP3 remain ordered relative to actual entry
        const rawTp1 = isLong
          ? Math.max(chosenPlan.tp1Price, entryPx + slDist * Math.max(0.6, config.tp1Rr * 0.8))
          : Math.min(chosenPlan.tp1Price, entryPx - slDist * Math.max(0.6, config.tp1Rr * 0.8));
        const rawTp2 = isLong
          ? Math.max(chosenPlan.tp2Price, rawTp1 + slDist * 0.4)
          : Math.min(chosenPlan.tp2Price, rawTp1 - slDist * 0.4);
        const rawTp3 = isLong
          ? Math.max(chosenPlan.tp3Price, rawTp2 + slDist * 0.5)
          : Math.min(chosenPlan.tp3Price, rawTp2 - slDist * 0.5);

        const tp1R = Math.abs(rawTp1 - entryPx) / slDist;
        const tp2R = Math.abs(rawTp2 - entryPx) / slDist;
        const tp3R = Math.abs(rawTp3 - entryPx) / slDist;
        const plannedRr =
          options.targetLevel === "TP1"
            ? tp1R
            : options.targetLevel === "TP3"
              ? tp3R
              : options.targetLevel === "PARTIAL_TP1_TP2"
                ? tp1R * 0.5 + tp2R * 0.5
                : tp2R;

        usedZoneIds.add(chosenPlan.zoneId);
        active = {
          zoneId: chosenPlan.zoneId,
          side: chosenPlan.side,
          entryBarIdx: i,
          entryTime: bar.time,
          entryPrice: entryPx,
          stopPrice: stopPx,
          initialStopPrice: stopPx,
          tp1Price: rawTp1,
          tp2Price: rawTp2,
          tp3Price: rawTp3,
          slDist,
          plannedRr,
          riskUsd: equity * (config.riskPct / 100),
          displacementRatio: chosenPlan.displacementRatio,
          gapPct: chosenPlan.gapPct,
          tp1Hit: false,
          maeR: 0,
          mfeR: 0,
        };
      }
    }

    if (i % curveStep === 0 || i === bars.length - 1) {
      const ddPct = peakEquity > 0 ? ((peakEquity - equity) / peakEquity) * 100 : 0;
      equityCurve.push({
        index: i,
        time: bar.time,
        equity: round2(equity),
        drawdownPct: round2(ddPct),
        cumulativeR: round2(cumR),
      });
    }
  }

  // Close open trade at last bar close for complete R:R accounting
  if (active) {
    const last = bars[bars.length - 1];
    const isLong = active.side === "LONG";
    const move = isLong
      ? last.close - active.entryPrice
      : active.entryPrice - last.close;
    const closeR = move / active.slDist;
    const tp1R = Math.abs(active.tp1Price - active.entryPrice) / active.slDist;
    const grossR =
      options.targetLevel === "PARTIAL_TP1_TP2" && active.tp1Hit
        ? tp1R * 0.5 + closeR * 0.5
        : closeR;
    finalizeTrade(active, last.time, bars.length - 1, last.close, grossR, "OPEN_MARK");
  }

  const overall = computeSideMetrics(trades, startBalance);
  const long = computeSideMetrics(
    trades.filter((t) => t.side === "LONG"),
    startBalance
  );
  const short = computeSideMetrics(
    trades.filter((t) => t.side === "SHORT"),
    startBalance
  );

  // Per-trade Sharpe ratio (mean R / std R)
  let sharpePerTrade = 0;
  if (trades.length >= 2) {
    const mean = trades.reduce((s, t) => s + t.realizedR, 0) / trades.length;
    const variance =
      trades.reduce((s, t) => s + (t.realizedR - mean) ** 2, 0) / (trades.length - 1);
    const std = Math.sqrt(Math.max(0, variance));
    sharpePerTrade = std > 1e-6 ? round2(mean / std) : 0;
  }

  const recoveryFactor =
    maxDrawdownR > 1e-6 ? round2(overall.netR / maxDrawdownR) : overall.netR > 0 ? 9.99 : 0;

  return {
    barsTotal: bars.length,
    barsEvaluated: bars.length - warmupBars,
    startTime: bars[warmupBars].time,
    endTime: bars[bars.length - 1].time,
    initialBalanceUsd: startBalance,
    finalBalanceUsd: round2(equity),
    maxDrawdownPct: round2(maxDrawdownPct),
    maxDrawdownR: round2(maxDrawdownR),
    recoveryFactor,
    sharpePerTrade,
    totalFrictionR: round2(totalFrictionR),
    options,
    configSnapshot: config,
    overall,
    long,
    short,
    outcomes,
    rDistribution: buildRDistribution(trades),
    equityCurve,
    trades: [...trades].reverse(),
  };
}

/**
 * Compares 6 key Entry / Stop / Target FVG variants on the exact same bar series
 * so users can benchmark Win Rate vs. Realized R:R side-by-side.
 */
export function runFvgSensitivityMatrix(
  bars: OhlcBar[],
  baseConfig: FvgBotConfig,
  baseOptions: FvgBacktestOptions
): FvgSensitivityRow[] {
  const combos: Array<{
    id: string;
    label: string;
    entryMode: FvgEntryMode;
    stopMode: FvgStopMode;
    targetLevel: FvgBacktestTargetLevel;
  }> = [
    {
      id: "ce_far_tp1",
      label: "CE 50% · Far SL · TP1",
      entryMode: "CE_50",
      stopMode: "FAR_EDGE_BUFFER",
      targetLevel: "TP1",
    },
    {
      id: "ce_far_partial",
      label: "CE 50% · Far SL · Partial 1+2",
      entryMode: "CE_50",
      stopMode: "FAR_EDGE_BUFFER",
      targetLevel: "PARTIAL_TP1_TP2",
    },
    {
      id: "ce_far_tp2",
      label: "CE 50% · Far SL · TP2",
      entryMode: "CE_50",
      stopMode: "FAR_EDGE_BUFFER",
      targetLevel: "TP2",
    },
    {
      id: "ce_tight_tp2",
      label: "CE 50% · Tight SL · TP2",
      entryMode: "CE_50",
      stopMode: "CE_TIGHT",
      targetLevel: "TP2",
    },
    {
      id: "prox_far_partial",
      label: "Proximal · Far SL · Partial 1+2",
      entryMode: "PROXIMAL_EDGE",
      stopMode: "FAR_EDGE_BUFFER",
      targetLevel: "PARTIAL_TP1_TP2",
    },
    {
      id: "mkt_origin_tp3",
      label: "Retest · Origin SL · TP3",
      entryMode: "MARKET_RETEST",
      stopMode: "ORIGIN_CANDLE",
      targetLevel: "TP3",
    },
  ];

  return combos.map((c) => {
    const rep = runFvgBacktestReport(
      bars,
      { ...baseConfig, entryMode: c.entryMode, stopMode: c.stopMode },
      { ...baseOptions, targetLevel: c.targetLevel }
    );
    return {
      id: c.id,
      label: c.label,
      entryMode: c.entryMode,
      stopMode: c.stopMode,
      targetLevel: c.targetLevel,
      tradesCount: rep.overall.tradesCount,
      winRatePct: rep.overall.winRatePct,
      avgPlannedRr: rep.overall.avgPlannedRr,
      realizedRrRatio: rep.overall.realizedRrRatio,
      expectancyR: rep.overall.expectancyR,
      profitFactor: rep.overall.profitFactor,
      netR: rep.overall.netR,
      maxDrawdownPct: rep.maxDrawdownPct,
    };
  });
}

export function formatFvgBacktestCsv(report: FvgBacktestReport, symbol: string, timeframe: string): string {
  const header = [
    "symbol",
    "timeframe",
    "side",
    "entryTimeUtc",
    "exitTimeUtc",
    "barsHeld",
    "entryPrice",
    "stopPrice",
    "tp1Price",
    "tp2Price",
    "tp3Price",
    "exitPrice",
    "plannedRR",
    "realizedR",
    "maeR",
    "mfeR",
    "outcome",
    "pnlUsd",
    "pnlPct",
  ].join(",");

  const rows = [...report.trades].reverse().map((t) =>
    [
      symbol,
      timeframe,
      t.side,
      new Date(t.entryTime * 1000).toISOString(),
      new Date(t.exitTime * 1000).toISOString(),
      t.barsHeld,
      t.entryPrice,
      t.stopPrice,
      t.tp1Price,
      t.tp2Price,
      t.tp3Price,
      t.exitPrice,
      t.plannedRr,
      t.realizedR,
      t.maeR,
      t.mfeR,
      t.outcome,
      t.pnlUsd,
      t.pnlPct,
    ].join(",")
  );

  return [header, ...rows].join("\n");
}
