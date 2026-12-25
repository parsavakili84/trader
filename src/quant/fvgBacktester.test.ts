import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_FVG_BACKTEST_OPTIONS,
  formatFvgBacktestCsv,
  runFvgBacktestReport,
  runFvgSensitivityMatrix,
  sanitizeFvgBacktestOptions,
} from "./fvgBacktester";
import { DEFAULT_FVG_BOT_CONFIG } from "./fvgBotStrategy";
import type { OhlcBar } from "./types";

function bar(time: number, open: number, high: number, low: number, close: number): OhlcBar {
  return { time, closeTime: time + 3600, open, high, low, close, volume: 100 };
}

function buildMultiSetupHistory(): OhlcBar[] {
  const out: OhlcBar[] = [];
  let t = 1_700_000_000;
  // Calm warm-up bars (~2.0 avg range)
  for (let i = 0; i < 24; i++) {
    const base = 100 + Math.sin(i * 0.4) * 0.3;
    out.push(bar(t, base, base + 0.9, base - 0.9, base + 0.05));
    t += 3600;
  }

  // Setup 1: Bullish FVG [101, 106], clean retest, rally through TP1 & TP2
  out.push(bar(t, 100.2, 101.0, 99.6, 100.8)); t += 3600;
  out.push(bar(t, 100.8, 107.2, 100.7, 106.9)); t += 3600;
  out.push(bar(t, 106.9, 108.5, 106.0, 108.1)); t += 3600;
  out.push(bar(t, 107.8, 108.0, 103.3, 105.6)); t += 3600; // retest trigger
  for (let i = 0; i < 14; i++) {
    const p = 106.0 + i * 1.4;
    out.push(bar(t, p, p + 1.5, p - 0.4, p + 1.2));
    t += 3600;
  }

  // Calm consolidation at ~126
  for (let i = 0; i < 12; i++) {
    const base = 125 + Math.sin(i * 0.6) * 0.4;
    out.push(bar(t, base, base + 0.8, base - 0.8, base));
    t += 3600;
  }

  // Setup 2: Bearish FVG, retest, then adverse-first dual-wick bar hitting both SL and TP
  out.push(bar(t, 125.0, 125.8, 124.2, 124.4)); t += 3600;
  out.push(bar(t, 124.4, 124.5, 117.0, 117.2)); t += 3600;
  out.push(bar(t, 117.2, 118.2, 116.2, 116.8)); t += 3600;
  out.push(bar(t, 117.0, 121.6, 116.9, 119.2)); t += 3600; // retest trigger
  // Adverse-first bar: reaches well above SL and well below TP
  out.push(bar(t, 119.0, 132.0, 100.0, 118.0)); t += 3600;

  // Setup 3: Second bullish FVG that hits TP1 then reverses to breakeven
  for (let i = 0; i < 10; i++) {
    out.push(bar(t, 118, 119, 117, 118.1));
    t += 3600;
  }
  out.push(bar(t, 118.1, 119.0, 117.6, 118.8)); t += 3600;
  out.push(bar(t, 118.8, 125.4, 118.6, 125.1)); t += 3600;
  out.push(bar(t, 125.1, 126.5, 124.2, 126.0)); t += 3600;
  out.push(bar(t, 125.8, 126.0, 121.4, 123.6)); t += 3600; // retest
  out.push(bar(t, 123.6, 131.5, 123.5, 130.0)); t += 3600; // hits TP1 (~1.2R)
  out.push(bar(t, 129.8, 130.0, 122.0, 123.0)); t += 3600; // hits BE stop

  return out;
}

test("sanitizeFvgBacktestOptions clamps numeric parameters and validates enums", () => {
  const opt = sanitizeFvgBacktestOptions({
    targetLevel: "INVALID" as typeof DEFAULT_FVG_BACKTEST_OPTIONS.targetLevel,
    entryFillMode: "BAD" as typeof DEFAULT_FVG_BACKTEST_OPTIONS.entryFillMode,
    feeBpsPerSide: -10,
    slippageBpsPerSide: 200,
    maxHoldBars: 999,
    lookbackWindowBars: 5,
    moveSlToBeOnTp1: false,
  });

  assert.equal(opt.targetLevel, DEFAULT_FVG_BACKTEST_OPTIONS.targetLevel);
  assert.equal(opt.entryFillMode, DEFAULT_FVG_BACKTEST_OPTIONS.entryFillMode);
  assert.equal(opt.feeBpsPerSide, 0);
  assert.equal(opt.slippageBpsPerSide, 50);
  assert.equal(opt.maxHoldBars, 200);
  assert.equal(opt.lookbackWindowBars, 40);
  assert.equal(opt.moveSlToBeOnTp1, false);
});

test("runFvgBacktestReport returns empty bounded report on short histories", () => {
  const short = buildMultiSetupHistory().slice(0, 18);
  const rep = runFvgBacktestReport(short, DEFAULT_FVG_BOT_CONFIG);
  assert.equal(rep.barsEvaluated, 0);
  assert.equal(rep.overall.tradesCount, 0);
  assert.equal(rep.overall.winRatePct, 0);
  assert.equal(rep.overall.realizedRrRatio, 0);
  assert.equal(rep.finalBalanceUsd, rep.initialBalanceUsd);
});

test("runFvgBacktestReport calculates consistent win rate, realized R:R, LONG/SHORT split, and breakeven edge", () => {
  const bars = buildMultiSetupHistory();
  const rep = runFvgBacktestReport(bars, DEFAULT_FVG_BOT_CONFIG, {
    targetLevel: "PARTIAL_TP1_TP2",
    moveSlToBeOnTp1: true,
    feeBpsPerSide: 5,
    slippageBpsPerSide: 3,
  });

  assert.ok(rep.overall.tradesCount >= 2, `Expected >=2 trades, got ${rep.overall.tradesCount}`);
  assert.equal(
    rep.long.tradesCount + rep.short.tradesCount,
    rep.overall.tradesCount,
    "LONG + SHORT counts must sum to overall tradesCount"
  );
  assert.ok(rep.overall.winRatePct >= 0 && rep.overall.winRatePct <= 100);
  assert.ok(Number.isFinite(rep.overall.realizedRrRatio) && rep.overall.realizedRrRatio >= 0);
  assert.ok(Number.isFinite(rep.overall.avgPlannedRr) && rep.overall.avgPlannedRr > 0);
  assert.ok(Number.isFinite(rep.overall.expectancyR));
  assert.ok(Number.isFinite(rep.overall.breakevenWinRatePct));
  assert.ok(rep.equityCurve.length >= 2);

  // R-distribution bins sum must equal tradesCount
  const binSum = rep.rDistribution.reduce((s, b) => s + b.count, 0);
  assert.equal(binSum, rep.overall.tradesCount);

  // Outcome counts sum must equal tradesCount
  const outcomeSum = Object.values(rep.outcomes).reduce((s, c) => s + c, 0);
  assert.equal(outcomeSum, rep.overall.tradesCount);

  // Adverse-first invariant: bearish setup with dual-wick bar resolves SL, not TP
  const bearTrade = rep.trades.find((t) => t.side === "SHORT");
  if (bearTrade) {
    assert.equal(bearTrade.outcome, "SL");
    assert.ok(bearTrade.realizedR < -0.9);
  }
});

test("runFvgSensitivityMatrix benchmarks 6 distinct Entry/SL/Target variants and CSV formats cleanly", () => {
  const bars = buildMultiSetupHistory();
  const matrix = runFvgSensitivityMatrix(bars, DEFAULT_FVG_BOT_CONFIG, DEFAULT_FVG_BACKTEST_OPTIONS);
  assert.equal(matrix.length, 6);
  for (const row of matrix) {
    assert.ok(row.label.length > 0);
    assert.ok(Number.isFinite(row.winRatePct));
    assert.ok(Number.isFinite(row.realizedRrRatio));
    assert.ok(Number.isFinite(row.expectancyR));
    assert.ok(Number.isFinite(row.maxDrawdownPct) && row.maxDrawdownPct >= 0);
  }

  const rep = runFvgBacktestReport(bars, DEFAULT_FVG_BOT_CONFIG, DEFAULT_FVG_BACKTEST_OPTIONS);
  const csv = formatFvgBacktestCsv(rep, "XAUUSD", "1h");
  const lines = csv.trim().split("\n");
  assert.equal(lines.length, rep.trades.length + 1);
  assert.ok(lines[0].includes("plannedRR,realizedR,maeR,mfeR"));
});
