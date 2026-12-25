import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { FvgBacktestTradeRecord } from "./fvgBacktester";
import { computeFvgRobustnessBundle } from "./fvgRobustness";

function makeTrade(idx: number, hourUtc: number, realizedR: number): FvgBacktestTradeRecord {
  const day = 1 + Math.floor(idx / 4);
  const entryTime = Math.floor(Date.UTC(2026, 9, day, hourUtc, 0, 0) / 1000);
  return {
    id: `bt_${idx}`,
    zoneId: `z_${idx}`,
    side: idx % 2 === 0 ? "LONG" : "SHORT",
    entryTime,
    exitTime: entryTime + 3600,
    entryPrice: 100,
    stopPrice: 99,
    tp1Price: 101,
    tp2Price: 102,
    tp3Price: 103,
    exitPrice: 100 + realizedR,
    plannedRr: 2.0,
    realizedR,
    maeR: realizedR < 0 ? 1 : 0.2,
    mfeR: realizedR > 0 ? realizedR : 0.4,
    displacementRatio: 0.6,
    gapPct: 0.35,
    tp1Hit: realizedR > 0,
    barsHeld: 4,
    outcome: realizedR > 0 ? "TP2" : "SL",
    pnlUsd: realizedR * 100,
    pnlPct: realizedR,
  };
}

describe("fvgRobustness", () => {
  it("groups all trades accurately across sessions and 24 UTC hours", () => {
    const trades = [
      makeTrade(0, 2, 1.8),  // ASIA win
      makeTrade(1, 9, -1.0), // LONDON loss
      makeTrade(2, 14, 2.1), // NY_OVERLAP win
      makeTrade(3, 15, 1.5), // NY_OVERLAP win
      makeTrade(4, 20, -1.0), // NY_LATE loss
      makeTrade(5, 22, 0.5), // NY_LATE win
    ];

    const bundle = computeFvgRobustnessBundle({
      trades,
      initialBalanceUsd: 10_000,
      riskPct: 1,
      mcIterations: 200,
      seed: 42,
    });

    const sessionTotal = bundle.sessions.reduce((s, x) => s + x.tradesCount, 0);
    const hourTotal = bundle.hourlyHeatmap.reduce((s, x) => s + x.tradesCount, 0);
    assert.equal(sessionTotal, trades.length);
    assert.equal(hourTotal, trades.length);

    const overlap = bundle.sessions.find((s) => s.id === "NY_OVERLAP");
    assert.ok(overlap);
    assert.equal(overlap.tradesCount, 2);
    assert.equal(overlap.winRatePct, 100);
    assert.equal(overlap.netR, 3.6);
  });

  it("computes deterministic seeded Monte Carlo percentiles in proper order", () => {
    const trades = Array.from({ length: 20 }, (_, i) =>
      makeTrade(i, (i * 3) % 24, i % 3 === 0 ? -1.0 : 1.8)
    );

    const run1 = computeFvgRobustnessBundle({
      trades,
      initialBalanceUsd: 10_000,
      riskPct: 1,
      mcIterations: 300,
      seed: 12345,
    });
    const run2 = computeFvgRobustnessBundle({
      trades,
      initialBalanceUsd: 10_000,
      riskPct: 1,
      mcIterations: 300,
      seed: 12345,
    });

    assert.deepEqual(run1.monteCarlo, run2.monteCarlo);
    assert.ok(run1.monteCarlo.p05FinalEquityUsd <= run1.monteCarlo.medianFinalEquityUsd);
    assert.ok(run1.monteCarlo.medianFinalEquityUsd <= run1.monteCarlo.p95FinalEquityUsd);
    assert.ok(run1.monteCarlo.medianMaxDrawdownPct <= run1.monteCarlo.p95MaxDrawdownPct);
    assert.equal(run1.walkForward.sufficientData, true);
    assert.equal(
      run1.walkForward.inSample.tradesCount + run1.walkForward.outOfSample.tradesCount,
      trades.length
    );
    assert.equal(run1.walkForward.stabilityVerdict, "ROBUST");
  });

  it("flags LOW_SAMPLE when fewer than 10 trades are provided and handles empty arrays", () => {
    const empty = computeFvgRobustnessBundle({
      trades: [],
      initialBalanceUsd: 10_000,
      riskPct: 1,
    });
    assert.equal(empty.walkForward.stabilityVerdict, "LOW_SAMPLE");
    assert.equal(empty.monteCarlo.iterations, 0);
    assert.equal(empty.monteCarlo.medianFinalEquityUsd, 10_000);
  });
});
