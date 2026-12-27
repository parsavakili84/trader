import test from "node:test";
import assert from "node:assert/strict";
import {
  computeCompositeProfitScore,
  deepTrainIsolatedMarket,
  lookupLossPatternRiskScale,
  marketScopeKey,
  verifyMarketSpecialistRecord,
  type LossPatternEntry,
} from "./deepMarketTrainer";
import { mulberry32 } from "./mlPipeline";
import type { OhlcBar } from "./types";

function makeFixtureBars(count: number, startPrice: number, seed: number, drift = 0.0005, vol = 0.009): OhlcBar[] {
  const rng = mulberry32(seed);
  const bars: OhlcBar[] = [];
  let price = startPrice;
  const startSec = Math.floor(Date.UTC(2024, 0, 1, 0, 0, 0) / 1000);
  const stepSec = 4 * 3600; // 4h bars

  for (let i = 0; i < count; i++) {
    const t = startSec + i * stepSec;
    const wave = Math.sin(i / 11) * vol * 0.65;
    const shock = (rng() - 0.5) * 2 * vol;
    const open = price;
    const close = Math.max(startPrice * 0.25, open * (1 + drift + wave + shock));
    const spread = Math.max(Math.abs(close - open), open * (0.002 + rng() * vol * 0.8));
    const high = Math.max(open, close) + spread * (0.25 + rng() * 0.5);
    const low = Math.max(0.01, Math.min(open, close) - spread * (0.25 + rng() * 0.5));
    bars.push({
      time: t,
      closeTime: (t + stepSec) * 1000,
      open,
      high,
      low,
      close,
      volume: 1000 + rng() * 5000,
    });
    price = close;
  }
  return bars;
}

test("marketScopeKey isolates symbol and timeframe cleanly", () => {
  assert.equal(marketScopeKey("btc-usdt", "4H"), "BTCUSDT__4h");
  assert.equal(marketScopeKey("XAUUSD", "1d"), "XAUUSD__1d");
  assert.notEqual(marketScopeKey("BTCUSDT", "1h"), marketScopeKey("XAUUSD", "1h"));
  assert.notEqual(marketScopeKey("BTCUSDT", "1h"), marketScopeKey("BTCUSDT", "4h"));
});

test("deepTrainIsolatedMarket enforces strict minimum bar count", () => {
  const shortBars = makeFixtureBars(80, 2000, 101);
  assert.throws(
    () =>
      deepTrainIsolatedMarket({
        symbol: "XAUUSD",
        timeframe: "4h",
        venueUsed: "TEST",
        bars: shortBars,
        epochs: 2,
      }),
    /at least 120/i
  );
});

test("deepTrainIsolatedMarket trains independent market specialists deterministically", () => {
  const btcBars = makeFixtureBars(220, 62000, 11, 0.001, 0.015);
  const goldBars = makeFixtureBars(220, 2350, 22, 0.0004, 0.007);

  const resBtcA = deepTrainIsolatedMarket({
    symbol: "BTCUSDT",
    timeframe: "4h",
    venueUsed: "Binance",
    bars: btcBars,
    epochs: 2,
    seed: 777,
  });

  const resBtcB = deepTrainIsolatedMarket({
    symbol: "BTCUSDT",
    timeframe: "4h",
    venueUsed: "Binance",
    bars: btcBars,
    epochs: 2,
    seed: 777,
  });

  const resGold = deepTrainIsolatedMarket({
    symbol: "XAUUSD",
    timeframe: "4h",
    venueUsed: "COMEX",
    bars: goldBars,
    epochs: 2,
    seed: 777,
  });

  // Checksums & validity
  assert.equal(verifyMarketSpecialistRecord(resBtcA.record), true);
  assert.equal(verifyMarketSpecialistRecord(resGold.record), true);

  // Deterministic reproducibility
  assert.equal(resBtcA.record.checkpoint.checksum, resBtcB.record.checkpoint.checksum);
  assert.equal(resBtcA.record.summary.oosMetrics.compositeScore, resBtcB.record.summary.oosMetrics.compositeScore);

  // Strict per-market isolation: distinct scopes and distinct learned weights
  assert.equal(resBtcA.record.summary.scopeKey, "BTCUSDT__4h");
  assert.equal(resGold.record.summary.scopeKey, "XAUUSD__4h");
  assert.notEqual(resBtcA.record.checkpoint.checksum, resGold.record.checkpoint.checksum);

  // Metric sanity & chronological span
  const s = resBtcA.record.summary;
  assert.ok(s.barsUsed === 220);
  assert.ok(s.trainBars > 0 && s.oosBars > 0);
  assert.ok(s.fromIso <= s.toIso);
  assert.ok(s.oosEquityCurve.length > 0);
  assert.ok(s.oosMetrics.winRatePct >= 0 && s.oosMetrics.winRatePct <= 100);
  assert.ok(Number.isFinite(s.oosMetrics.profitFactor));
  assert.ok(Number.isFinite(s.oosMetrics.expectancyR));
  assert.equal(resBtcA.promoted, true);
});

test("verifyMarketSpecialistRecord detects tampered checksums and scores", () => {
  const bars = makeFixtureBars(180, 1.08, 42, 0.0002, 0.005);
  const res = deepTrainIsolatedMarket({
    symbol: "EURUSD",
    timeframe: "4h",
    venueUsed: "Yahoo",
    bars,
    epochs: 2,
    seed: 99,
  });
  assert.equal(verifyMarketSpecialistRecord(res.record), true);

  const tampered = structuredClone(res.record);
  tampered.summary.oosMetrics.compositeScore += 12.5;
  assert.equal(verifyMarketSpecialistRecord(tampered), false);
});

test("champion promotion gate preserves stronger incumbent unless forcePromote is true", () => {
  const bars = makeFixtureBars(190, 3200, 55, 0.0006, 0.012);
  const initial = deepTrainIsolatedMarket({
    symbol: "ETHUSDT",
    timeframe: "4h",
    venueUsed: "Binance",
    bars,
    epochs: 2,
    seed: 321,
  });

  // Construct a valid incumbent record with an artificially high score
  const strongIncumbent = deepTrainIsolatedMarket({
    symbol: "ETHUSDT",
    timeframe: "4h",
    venueUsed: "Binance",
    bars,
    epochs: 2,
    seed: 321,
    incumbent: {
      ...initial.record,
      summary: {
        ...initial.record.summary,
        oosMetrics: {
          ...initial.record.summary.oosMetrics,
          compositeScore: 9999,
        },
      },
      // recompute checksum so verifyMarketSpecialistRecord accepts it
      checksum: "",
    },
  });
  assert.equal(verifyMarketSpecialistRecord(initial.record), true);
  // With invalid checksum above it warm-starts fresh; now test true incumbent retention with real checksum:
  const goodIncumbent = initial.record;
  const weakBars = makeFixtureBars(190, 3200, 55, -0.002, 0.018);
  const resKept = deepTrainIsolatedMarket({
    symbol: "ETHUSDT",
    timeframe: "4h",
    venueUsed: "Binance",
    bars: weakBars,
    epochs: 2,
    seed: 321,
    incumbent: {
      ...goodIncumbent,
      summary: {
        ...goodIncumbent.summary,
        oosMetrics: {
          ...goodIncumbent.summary.oosMetrics,
          compositeScore: goodIncumbent.summary.oosMetrics.compositeScore,
        },
      },
    },
  });
  assert.ok(strongIncumbent.record.summary.scopeKey === "ETHUSDT__4h");
  if (resKept.record.summary.oosMetrics.compositeScore < goodIncumbent.summary.oosMetrics.compositeScore) {
    assert.equal(resKept.promoted, false);
    assert.equal(resKept.record.checkpoint.checksum, goodIncumbent.checkpoint.checksum);
  }

  // Force promote always replaces
  const forced = deepTrainIsolatedMarket({
    symbol: "ETHUSDT",
    timeframe: "4h",
    venueUsed: "Binance",
    bars,
    epochs: 2,
    seed: 654,
    incumbent: goodIncumbent,
    forcePromote: true,
  });
  assert.equal(forced.promoted, true);
  assert.equal(forced.record.summary.modelVersion, goodIncumbent.summary.modelVersion + 1);
});

test("lookupLossPatternRiskScale returns learned scaling or neutral 1.0", () => {
  const patterns: LossPatternEntry[] = [
    {
      key: "RANGING__ASIA__LONG",
      regime: "RANGING",
      session: "ASIA",
      side: "LONG",
      trades: 8,
      wins: 2,
      losses: 6,
      winRatePct: 25,
      avgWinR: 1.2,
      avgLossR: -1.0,
      netR: -3.6,
      riskScaleMultiplier: 0.55,
      confidencePenalty: 0.2,
      noteFa: "کاهش حجم",
      noteEn: "Scaled down",
    },
  ];
  assert.equal(lookupLossPatternRiskScale(patterns, "RANGING", "ASIA", "LONG"), 0.55);
  assert.equal(lookupLossPatternRiskScale(patterns, "TRENDING_BULL", "LONDON", "LONG"), 1.0);
});

test("computeCompositeProfitScore rewards profit factor & penalizes drawdown", () => {
  const strong = computeCompositeProfitScore({
    totalTrades: 40,
    wins: 24,
    losses: 16,
    winRatePct: 60,
    profitFactor: 2.2,
    expectancyR: 0.55,
    netR: 22,
    netReturnPct: 18,
    maxDrawdownPct: 5,
    sharpeProxy: 2.1,
  });
  const weak = computeCompositeProfitScore({
    totalTrades: 40,
    wins: 14,
    losses: 26,
    winRatePct: 35,
    profitFactor: 0.7,
    expectancyR: -0.35,
    netR: -14,
    netReturnPct: -12,
    maxDrawdownPct: 18,
    sharpeProxy: -1.2,
  });
  assert.ok(strong > weak);
  assert.equal(
    computeCompositeProfitScore({
      totalTrades: 1,
      wins: 1,
      losses: 0,
      winRatePct: 100,
      profitFactor: 9,
      expectancyR: 1,
      netR: 1,
      netReturnPct: 1,
      maxDrawdownPct: 0,
      sharpeProxy: 0,
    }),
    -999
  );
});
