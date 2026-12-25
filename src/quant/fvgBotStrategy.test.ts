import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_FVG_BOT_CONFIG,
  aggregateBarsToHigherTf,
  buildFvgTradePlan,
  combineHtfTrends,
  computeHtfTrendFromBars,
  doesFvgMatchHtf,
  markToMarketFvgTrades,
  runStandaloneFvgBacktest,
  sanitizeFvgBotConfig,
  scanPureFvgZonesWithConfig,
  type FvgBotConfig,
  type FvgPaperTrade,
} from "./fvgBotStrategy";
import type { OhlcBar } from "./types";

function makeBar(time: number, open: number, high: number, low: number, close: number, volume = 100): OhlcBar {
  return { time, closeTime: time + 3600, open, high, low, close, volume };
}

function buildBullishFvgBars(withRetest = true): OhlcBar[] {
  const bars: OhlcBar[] = [];
  let t = 1_700_000_000;
  // Seed calm range bars for stable avgRange (~2)
  for (let i = 0; i < 16; i++) {
    const base = 100 + (i % 2 === 0 ? 0 : 0.4);
    bars.push(makeBar(t, base, base + 1.0, base - 1.0, base + 0.1));
    t += 3600;
  }
  // 3-candle bullish displacement creating FVG between b0.high=101 and b2.low=106 (CE=103.5)
  bars.push(makeBar(t, 100.2, 101.0, 99.6, 100.8)); // origin candle (b0)
  t += 3600;
  bars.push(makeBar(t, 100.8, 107.2, 100.7, 106.9)); // displacement candle (b1)
  t += 3600;
  bars.push(makeBar(t, 106.9, 108.5, 106.0, 108.1)); // confirm candle (b2)
  t += 3600;

  if (withRetest) {
    // Retest into [101, 106] and reject bullishly
    bars.push(makeBar(t, 107.8, 108.0, 103.2, 105.4));
  }
  return bars;
}

function buildBearishFvgBars(): OhlcBar[] {
  const bars: OhlcBar[] = [];
  let t = 1_700_100_000;
  for (let i = 0; i < 16; i++) {
    const base = 200 + (i % 2 === 0 ? 0 : 0.4);
    bars.push(makeBar(t, base, base + 1.0, base - 1.0, base - 0.1));
    t += 3600;
  }
  // 3-candle bearish displacement creating FVG between b2.high=194 and b0.low=199 (CE=196.5)
  bars.push(makeBar(t, 199.8, 200.5, 199.0, 199.2)); // b0
  t += 3600;
  bars.push(makeBar(t, 199.2, 199.3, 192.5, 192.8)); // b1
  t += 3600;
  bars.push(makeBar(t, 192.8, 194.0, 191.5, 192.0)); // b2
  t += 3600;
  // Retest into [194, 199] and reject bearishly
  bars.push(makeBar(t, 192.5, 196.8, 192.1, 194.8));
  return bars;
}

test("sanitizeFvgBotConfig clamps numeric bounds, validates enums, and enforces TP ordering", () => {
  const cfg = sanitizeFvgBotConfig({
    entryMode: "INVALID_MODE" as FvgBotConfig["entryMode"],
    stopMode: "BAD_STOP" as FvgBotConfig["stopMode"],
    tpMode: "BAD_TP" as FvgBotConfig["tpMode"],
    directionFilter: "SIDEWAYS" as FvgBotConfig["directionFilter"],
    minDisplacementRatio: 9.9,
    minGapPct: 0.001,
    maxAgeBars: 999,
    slBufferPct: -2,
    tp1Rr: 2.5,
    tp2Rr: 1.0, // deliberately inverted below tp1Rr
    tp3Rr: 1.2, // deliberately inverted below tp2Rr
    accountBalanceUsd: 10,
    riskPct: 99,
  });

  assert.equal(cfg.entryMode, DEFAULT_FVG_BOT_CONFIG.entryMode);
  assert.equal(cfg.stopMode, DEFAULT_FVG_BOT_CONFIG.stopMode);
  assert.equal(cfg.tpMode, DEFAULT_FVG_BOT_CONFIG.tpMode);
  assert.equal(cfg.directionFilter, DEFAULT_FVG_BOT_CONFIG.directionFilter);
  assert.equal(cfg.minDisplacementRatio, 1.5);
  assert.equal(cfg.minGapPct, 0.02);
  assert.equal(cfg.maxAgeBars, 120);
  assert.equal(cfg.slBufferPct, 0.02);
  assert.ok(cfg.tp1Rr < cfg.tp2Rr, `Expected tp1Rr (${cfg.tp1Rr}) < tp2Rr (${cfg.tp2Rr})`);
  assert.ok(cfg.tp2Rr < cfg.tp3Rr, `Expected tp2Rr (${cfg.tp2Rr}) < tp3Rr (${cfg.tp3Rr})`);
  assert.equal(cfg.accountBalanceUsd, 100);
  assert.equal(cfg.riskPct, 5);
});

test("scanPureFvgZonesWithConfig detects fresh, retested, and invalidated zones respecting config filters", () => {
  const bars = buildBullishFvgBars(true);
  const zones = scanPureFvgZonesWithConfig(bars, DEFAULT_FVG_BOT_CONFIG);
  assert.ok(zones.length >= 1, "Expected at least one bullish FVG");
  const bull = zones.find((z) => z.direction === "BULLISH")!;
  assert.equal(bull.bottom, 101);
  assert.equal(bull.top, 106);
  assert.equal(bull.ce, 103.5);
  assert.equal(bull.lifecycle, "RETESTED");

  // Strict displacement filter suppresses it
  const strictZones = scanPureFvgZonesWithConfig(bars, {
    ...DEFAULT_FVG_BOT_CONFIG,
    minDisplacementRatio: 5.0,
    minGapPct: 20,
  });
  assert.equal(strictZones.length, 0);

  // Close strictly below z.bottom invalidates it
  const invBars = [...bars, makeBar(bars[bars.length - 1].time + 3600, 105, 105.2, 99.5, 100.0)];
  const invZones = scanPureFvgZonesWithConfig(invBars, DEFAULT_FVG_BOT_CONFIG);
  const invBull = invZones.find((z) => z.direction === "BULLISH")!;
  assert.equal(invBull.lifecycle, "INVALIDATED");
});

test("buildFvgTradePlan computes exact LONG levels across entry/stop/TP modes with strict ordering", () => {
  const bars = buildBullishFvgBars(true);
  const cfgBase: FvgBotConfig = { ...DEFAULT_FVG_BOT_CONFIG };
  const zones = scanPureFvgZonesWithConfig(bars, cfgBase);
  const bull = zones.find((z) => z.direction === "BULLISH")!;

  for (const entryMode of ["CE_50", "PROXIMAL_EDGE", "MARKET_RETEST"] as const) {
    for (const stopMode of ["FAR_EDGE_BUFFER", "CE_TIGHT", "ORIGIN_CANDLE"] as const) {
      const cfg: FvgBotConfig = { ...cfgBase, entryMode, stopMode };
      const plan = buildFvgTradePlan({ bars, zone: bull, allActiveZones: zones, config: cfg });
      assert.ok(plan !== null, `Plan should exist for ${entryMode}/${stopMode}`);
      assert.equal(plan.side, "LONG");
      assert.equal(plan.triggeredNow, true);
      assert.ok(plan.stopPrice < plan.entryPrice, `LONG SL must be below entry (${entryMode}/${stopMode})`);
      assert.ok(plan.entryPrice < plan.tp1Price, `LONG TP1 must be above entry (${entryMode}/${stopMode})`);
      assert.ok(plan.tp1Price < plan.tp2Price, `LONG TP2 must be above TP1 (${entryMode}/${stopMode})`);
      assert.ok(plan.tp2Price < plan.tp3Price, `LONG TP3 must be above TP2 (${entryMode}/${stopMode})`);

      if (entryMode === "CE_50") assert.equal(plan.entryPrice, bull.ce);
      if (entryMode === "PROXIMAL_EDGE") assert.equal(plan.entryPrice, bull.top);
      if (entryMode === "MARKET_RETEST") assert.equal(plan.entryPrice, bars[bars.length - 1].close);
    }
  }

  // OPPOSING_FVG target mode uses active opposing bearish FVG when within [1.2R, 6.0R]
  const opposingZone = {
    ...bull,
    id: "opp-bear-1",
    direction: "BEARISH" as const,
    bottom: 112,
    top: 115,
    ce: 113.5,
    lifecycle: "FRESH" as const,
  };
  const oppPlan = buildFvgTradePlan({
    bars,
    zone: bull,
    allActiveZones: [bull, opposingZone],
    config: { ...cfgBase, tpMode: "OPPOSING_FVG" },
  });
  assert.ok(oppPlan !== null);
  assert.equal(oppPlan.tpSource, "OPPOSING_FVG");
  assert.equal(oppPlan.opposingZoneId, "opp-bear-1");
  assert.equal(oppPlan.tp2Price, 112);
  assert.equal(oppPlan.tp3Price, 115);
});

test("buildFvgTradePlan mirrors exact SHORT ordering invariant", () => {
  const bars = buildBearishFvgBars();
  const zones = scanPureFvgZonesWithConfig(bars, DEFAULT_FVG_BOT_CONFIG);
  const bear = zones.find((z) => z.direction === "BEARISH")!;
  const plan = buildFvgTradePlan({
    bars,
    zone: bear,
    allActiveZones: zones,
    config: DEFAULT_FVG_BOT_CONFIG,
  });

  assert.ok(plan !== null);
  assert.equal(plan.side, "SHORT");
  assert.equal(plan.triggeredNow, true);
  assert.ok(plan.stopPrice > plan.entryPrice);
  assert.ok(plan.entryPrice > plan.tp1Price);
  assert.ok(plan.tp1Price > plan.tp2Price);
  assert.ok(plan.tp2Price > plan.tp3Price);
});

test("runStandaloneFvgBacktest handles short history and executes causal backtest with finite stats", () => {
  const shortRes = runStandaloneFvgBacktest(buildBullishFvgBars(true), DEFAULT_FVG_BOT_CONFIG);
  assert.equal(shortRes.barsEvaluated, 0);
  assert.equal(shortRes.tradesCount, 0);

  // Build longer bar sequence with two clean bullish FVG setups followed by expansion to TP
  const bars: OhlcBar[] = [];
  let t = 1_700_200_000;
  for (let i = 0; i < 24; i++) {
    const base = 100 + Math.sin(i * 0.4) * 0.4;
    bars.push(makeBar(t, base, base + 0.9, base - 0.9, base + 0.1));
    t += 3600;
  }
  // Setup 1: bullish FVG [101, 106]
  bars.push(makeBar(t, 100.2, 101.0, 99.6, 100.8)); t += 3600;
  bars.push(makeBar(t, 100.8, 107.2, 100.7, 106.9)); t += 3600;
  bars.push(makeBar(t, 106.9, 108.5, 106.0, 108.1)); t += 3600;
  // Retest & bounce
  bars.push(makeBar(t, 107.8, 108.0, 103.3, 105.5)); t += 3600;
  // Rally hitting TP
  for (let i = 0; i < 12; i++) {
    const p = 106 + i * 1.4;
    bars.push(makeBar(t, p, p + 1.5, p - 0.4, p + 1.2));
    t += 3600;
  }
  // Setup 2: bearish FVG reversing sharply and hitting SL on adverse spike
  bars.push(makeBar(t, 122.5, 123.2, 122.0, 122.2)); t += 3600;
  bars.push(makeBar(t, 122.2, 122.3, 114.8, 115.0)); t += 3600;
  bars.push(makeBar(t, 115.0, 116.5, 114.0, 114.5)); t += 3600;
  bars.push(makeBar(t, 115.0, 119.5, 114.8, 117.0)); t += 3600;
  // Dual-sided bar breaching both SL and TP — must resolve as SL (adverse-first)
  bars.push(makeBar(t, 117.0, 130.0, 100.0, 115.0)); t += 3600;

  const res = runStandaloneFvgBacktest(bars, DEFAULT_FVG_BOT_CONFIG);
  assert.ok(res.barsEvaluated > 0);
  assert.ok(res.tradesCount >= 1, "Expected at least one simulated FVG trade");
  assert.ok(Number.isFinite(res.netR));
  assert.ok(Number.isFinite(res.netReturnPct));
  assert.ok(Number.isFinite(res.maxDrawdownPct) && res.maxDrawdownPct >= 0);
  assert.ok(Number.isFinite(res.profitFactor) && res.profitFactor >= 0);
  assert.ok(res.equityCurve.length >= 2);
});

test("markToMarketFvgTrades applies adverse-first SL check, TP1 breakeven move, and TP2/TP3 closure", () => {
  const baseTrade: FvgPaperTrade = {
    id: "ft-1",
    symbol: "XAUUSD",
    timeframe: "1h",
    zoneId: "pfvg-bull-1",
    side: "LONG",
    entryMode: "CE_50",
    entryPrice: 100,
    stopPrice: 95,
    tp1Price: 106, // 1.2R
    tp2Price: 111, // 2.2R
    tp3Price: 117.5, // 3.5R
    currentPrice: 100,
    riskUsd: 100,
    lotSize: 0.2,
    unitLabel: "oz",
    openedAtUtc: "2026-01-01T00:00:00.000Z",
    openedBarTime: 1000,
    closedAtUtc: null,
    status: "OPEN",
    tp1Taken: false,
    unrealizedR: 0,
    realizedR: null,
    realizedUsd: null,
  };

  // 1) Same bar hits BOTH SL and TP3 -> adverse-first HIT_SL (-1R)
  const bothHit = markToMarketFvgTrades(
    [baseTrade],
    "XAUUSD",
    [makeBar(1000, 100, 120, 94, 110)]
  )[0];
  assert.equal(bothHit.status, "HIT_SL");
  assert.equal(bothHit.realizedR, -1);
  assert.equal(bothHit.realizedUsd, -100);

  // 2) Hits TP1 only -> HIT_TP1_OPEN and stop moves to breakeven (entryPrice)
  const tp1Only = markToMarketFvgTrades(
    [baseTrade],
    "XAUUSD",
    [makeBar(1000, 100, 107, 98, 105)]
  )[0];
  assert.equal(tp1Only.status, "HIT_TP1_OPEN");
  assert.equal(tp1Only.tp1Taken, true);
  assert.equal(tp1Only.stopPrice, 100);

  // 3) Hits TP1 then TP2 -> closes HIT_TP2 with blended positive R (0.5 * 1.2 + 0.5 * 2.2 = 1.7R)
  const tp2Hit = markToMarketFvgTrades(
    [baseTrade],
    "XAUUSD",
    [
      makeBar(1000, 100, 107, 98, 105),
      makeBar(4600, 105, 112, 104, 111.5),
    ]
  )[0];
  assert.equal(tp2Hit.status, "HIT_TP2");
  assert.equal(tp2Hit.realizedR, 1.7);
  assert.equal(tp2Hit.realizedUsd, 170);

  // 4) Hits TP1 then reverses to breakeven stop -> banks half TP1 (+0.6R)
  const beAfterTp1 = markToMarketFvgTrades(
    [baseTrade],
    "XAUUSD",
    [
      makeBar(1000, 100, 107, 98, 105),
      makeBar(4600, 105, 106, 99.5, 101),
    ]
  )[0];
  assert.equal(beAfterTp1.status, "CLOSED_MANUAL");
  assert.equal(beAfterTp1.realizedR, 0.6);
  assert.equal(beAfterTp1.realizedUsd, 60);
});

test("HTF 4H/1D trend helpers classify trend direction and STRICT_HTF filters conflicting FVG triggers", () => {
  // Build clearly rising and falling bar series
  const rising: OhlcBar[] = [];
  const falling: OhlcBar[] = [];
  const baseTime = Math.floor(1_700_000_000 / (4 * 3600)) * (4 * 3600);
  for (let i = 0; i < 60; i++) {
    const t = baseTime + i * 3600;
    const up = 100 + i * 0.8;
    const dn = 200 - i * 0.8;
    rising.push(makeBar(t, up - 0.2, up + 0.5, up - 0.5, up + 0.2));
    falling.push(makeBar(t, dn + 0.2, dn + 0.5, dn - 0.5, dn - 0.2));
  }

  const agg4h = aggregateBarsToHigherTf(rising, 4 * 3600);
  assert.equal(agg4h.length, 15);

  const bull4h = computeHtfTrendFromBars(rising, "4h");
  const bear1d = computeHtfTrendFromBars(falling, "1d");
  assert.equal(bull4h.bias, "BULLISH");
  assert.equal(bear1d.bias, "BEARISH");
  assert.equal(combineHtfTrends(bull4h, bull4h), "BULLISH");
  assert.equal(combineHtfTrends(bull4h, bear1d), "NEUTRAL");
  assert.equal(doesFvgMatchHtf("BULLISH", "BEARISH", "STRICT_HTF"), false);
  assert.equal(doesFvgMatchHtf("BULLISH", "BULLISH", "STRICT_HTF"), true);
  assert.equal(doesFvgMatchHtf("BULLISH", "BEARISH", "OFF"), true);

  // Verify sanitize defaults invalid htfAlignmentFilter to OFF
  const san = sanitizeFvgBotConfig({
    htfAlignmentFilter: "INVALID" as FvgBotConfig["htfAlignmentFilter"],
  });
  assert.equal(san.htfAlignmentFilter, "OFF");

  // Verify STRICT_HTF blocks a bullish FVG trigger when HTF bias is BEARISH
  const bullBars = buildBullishFvgBars(true);
  const zones = scanPureFvgZonesWithConfig(bullBars, DEFAULT_FVG_BOT_CONFIG);
  const bull = zones.find((z) => z.direction === "BULLISH")!;

  const strictBlocked = buildFvgTradePlan({
    bars: bullBars,
    zone: bull,
    allActiveZones: zones,
    config: { ...DEFAULT_FVG_BOT_CONFIG, htfAlignmentFilter: "STRICT_HTF" },
    htfBias: "BEARISH",
  });
  assert.ok(strictBlocked !== null);
  assert.equal(strictBlocked.htfAligned, false);
  assert.equal(strictBlocked.triggeredNow, false);

  const strictAllowed = buildFvgTradePlan({
    bars: bullBars,
    zone: bull,
    allActiveZones: zones,
    config: { ...DEFAULT_FVG_BOT_CONFIG, htfAlignmentFilter: "STRICT_HTF" },
    htfBias: "BULLISH",
  });
  assert.ok(strictAllowed !== null);
  assert.equal(strictAllowed.htfAligned, true);
  assert.equal(strictAllowed.triggeredNow, true);
});

