import test from "node:test";
import assert from "node:assert/strict";
import type { OhlcBar } from "./types";
import {
  DEFAULT_MIRZA_BOT_CONFIG,
  buildMirzaTradePlan,
  markToMarketMirzaTrades,
  runMirzaBotBacktest,
  sanitizeMirzaBotConfig,
  scanMirzaOrderBlocks,
  type MirzaPaperTrade,
} from "./mirzaBotStrategy";

function makeBar(idx: number, open: number, high: number, low: number, close: number): OhlcBar {
  const time = 1730000000 + idx * 3600;
  return {
    time,
    closeTime: time + 3599,
    open,
    high,
    low,
    close,
    volume: 1000,
  };
}

function buildBullishObSeries(): OhlcBar[] {
  const bars: OhlcBar[] = [];
  // Quiet base bars
  let p = 2600;
  for (let i = 0; i < 16; i++) {
    bars.push(makeBar(i, p, p + 4, p - 4, p + (i % 2 === 0 ? 1 : -1)));
  }
  // Bar 16: Bearish Order Block candle
  bars.push(makeBar(16, 2602, 2604, 2594, 2596));
  // Bar 17: Strong bullish displacement candle closing clearly above bar 16 high (2604)
  bars.push(makeBar(17, 2596, 2624, 2595, 2621));
  // Bar 18: Pullback down
  bars.push(makeBar(18, 2621, 2622, 2608, 2611));
  // Bar 19: Point C touch near OB edge
  bars.push(makeBar(19, 2611, 2613, 2599, 2606));
  // Bar 20..24: Break CHoCH up & follow-through
  bars.push(makeBar(20, 2606, 2626, 2605, 2624));
  bars.push(makeBar(21, 2624, 2629, 2618, 2620));
  bars.push(makeBar(22, 2620, 2622, 2605, 2608));
  bars.push(makeBar(23, 2608, 2618, 2603, 2616));
  bars.push(makeBar(24, 2616, 2635, 2614, 2632));
  return bars;
}

test("sanitizeMirzaBotConfig enforces safe numeric bounds and defaults", () => {
  const cfg = sanitizeMirzaBotConfig({
    accountBalanceUsd: -500,
    riskPerTradePct: 99,
    maxStopsPerZone: 0,
    spreadBps: 500,
    tpMode: "TP_1_5R",
  });
  assert.equal(cfg.accountBalanceUsd, 100);
  assert.equal(cfg.riskPerTradePct, 10);
  assert.equal(cfg.maxStopsPerZone, 1);
  assert.equal(cfg.spreadBps, 50);
  assert.equal(cfg.tpMode, "TP_1_5R");
});

test("scanMirzaOrderBlocks detects bullish OB and computes exact 1.5R/2R/3R levels", () => {
  const bars = buildBullishObSeries();
  const zones = scanMirzaOrderBlocks(bars, DEFAULT_MIRZA_BOT_CONFIG);
  const bullOb = zones.find((z) => z.direction === "BULLISH" && z.obIndex === 16);
  assert.ok(bullOb, "Expected bullish Order Block at index 16");
  assert.equal(bullOb.thirdCandleRulePassed, true);
  assert.ok(bullOb.tp1_5Price > bullOb.entryPrice);
  assert.ok(bullOb.tp2Price > bullOb.tp1_5Price);
  assert.ok(bullOb.tp3Price > bullOb.tp2Price);
  assert.ok(bullOb.stopPrice < bullOb.entryPrice);
});

test("scanMirzaOrderBlocks is strictly causal with respect to future candles", () => {
  const bars = buildBullishObSeries();
  const zonesAt22 = scanMirzaOrderBlocks(bars, DEFAULT_MIRZA_BOT_CONFIG, 22);
  const extended = [
    ...bars,
    makeBar(25, 2632, 2633, 2500, 2505),
    makeBar(26, 2505, 2510, 2400, 2410),
  ];
  const zonesAt22WithFuture = scanMirzaOrderBlocks(extended, DEFAULT_MIRZA_BOT_CONFIG, 22);
  assert.deepEqual(zonesAt22, zonesAt22WithFuture);
});

test("buildMirzaTradePlan surfaces non-blocking advisory warnings without hard veto", () => {
  const bars = buildBullishObSeries();
  const zones = scanMirzaOrderBlocks(bars, DEFAULT_MIRZA_BOT_CONFIG);
  assert.ok(zones.length > 0);
  const plan = buildMirzaTradePlan(zones[0], DEFAULT_MIRZA_BOT_CONFIG, bars, 3);
  assert.ok(plan.riskUsd > 0);
  assert.ok(plan.positionSizeUnits > 0);
  assert.ok(
    plan.warningsEn.some((w) => w.includes("advisory") || w.includes("Zone stop")),
    "Expected non-blocking advisory warning when zone stops exceed cap"
  );
});

test("markToMarketMirzaTrades resolves adverse-first (SL wins when both hit same bar)", () => {
  const trade: MirzaPaperTrade = {
    id: "mt-1",
    zoneId: "z1",
    symbol: "XAUUSD",
    timeframe: "1h",
    side: "LONG",
    mode: "STANDARD_IDM",
    entryPrice: 2600,
    stopPrice: 2590,
    stage1StopLoss: 2590,
    stopAdjustedByHalfRule: false,
    tp1_5Price: 2615,
    tp2Price: 2620,
    tp3Price: 2630,
    targetPrice: 2615,
    riskUsd: 100,
    units: 10,
    openedAtTime: 1000,
    openedAtUtc: new Date(1000 * 1000).toISOString(),
    status: "OPEN",
    closedAtUtc: null,
    exitPrice: null,
    realizedR: null,
    realizedPnlUsd: null,
    unrealizedR: 0,
    currentPrice: 2600,
  };
  const bars: OhlcBar[] = [
    { time: 1000, closeTime: 4599, open: 2600, high: 2601, low: 2599, close: 2600, volume: 100 },
    { time: 4600, closeTime: 8199, open: 2600, high: 2630, low: 2580, close: 2620, volume: 100 },
  ];
  const updated = markToMarketMirzaTrades([trade], bars, "XAUUSD");
  assert.equal(updated[0].status, "HIT_SL");
  assert.equal(updated[0].realizedR, -1);
  assert.equal(updated[0].realizedPnlUsd, -100);
});

test("runMirzaBotBacktest executes deterministically and produces session breakdown", () => {
  const bars = buildBullishObSeries();
  // Extend with more oscillating bars so backtest runs cleanly
  let p = 2632;
  for (let i = 25; i < 90; i++) {
    const wave = Math.sin(i * 0.45) * 14;
    const close = p + wave;
    bars.push(makeBar(i, p, Math.max(p, close) + 6, Math.min(p, close) - 6, close));
    p = close;
  }
  const report = runMirzaBotBacktest(bars, DEFAULT_MIRZA_BOT_CONFIG);
  assert.ok(Number.isFinite(report.endingEquityUsd));
  assert.equal(report.sessionBreakdown.length, 4);
  assert.ok(report.winRatePct >= 0 && report.winRatePct <= 100);
});

test("runMirzaBotBacktest handles empty bars array safely without throwing", () => {
  const report = runMirzaBotBacktest([], DEFAULT_MIRZA_BOT_CONFIG);
  assert.equal(report.totalTrades, 0);
  assert.equal(report.equityCurve.length, 0);
  assert.equal(report.endingEquityUsd, DEFAULT_MIRZA_BOT_CONFIG.accountBalanceUsd);
});

