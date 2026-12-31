import test from "node:test";
import assert from "node:assert/strict";
import {
  computeFibonacciLevels,
  computeOrderBookAnalytics,
  drawingLinePriceAt,
  evaluateDrawingLineAlerts,
  stepReplayCursor,
} from "./openTickEngine";
import type { ChartDrawing } from "./chartDrawings";

test("computeFibonacciLevels calculates exact OpenTick retracement levels and golden pocket", () => {
  const levels = computeFibonacciLevels(100, 200);
  assert.equal(levels.length, 7);
  assert.equal(levels[0].price, 200); // 0%
  assert.equal(levels[3].price, 150); // 50%
  assert.equal(levels[3].isGoldenPocket, true);
  assert.ok(Math.abs(levels[4].price - 138.2) < 1e-6); // 61.8%
  assert.equal(levels[4].isGoldenPocket, true);
  assert.equal(levels[6].price, 100); // 100%
});

test("drawingLinePriceAt and evaluateDrawingLineAlerts detect crosses with 30s cooldown", () => {
  const hline: ChartDrawing = {
    id: "h1",
    type: "hline",
    p1: { time: 1000, price: 2500 },
    p2: { time: 1000, price: 2500 },
    createdAt: 1000,
    alertEnabled: true,
  };
  const trend: ChartDrawing = {
    id: "t1",
    type: "trendline",
    p1: { time: 1000, price: 2400 },
    p2: { time: 2000, price: 2500 },
    createdAt: 1000,
    alertEnabled: true,
  };

  assert.equal(drawingLinePriceAt(trend, 1500), 2450);
  assert.equal(drawingLinePriceAt(trend, 2500), 2550);

  // Price crosses above hline 2500 at t=2000
  const first = evaluateDrawingLineAlerts({
    drawings: [hline, trend],
    prevPrice: 2495,
    currentPrice: 2505,
    nowSec: 2000,
  });
  assert.equal(first.fired.length, 2); // crosses both hline (2500) and trendline (2500 at t=2000)
  assert.equal(first.fired[0].direction, "CROSS_UP");

  // Within 30s cooldown -> must NOT re-fire
  const withinCooldown = evaluateDrawingLineAlerts({
    drawings: first.updatedDrawings,
    prevPrice: 2505,
    currentPrice: 2490,
    nowSec: 2015,
  });
  assert.equal(withinCooldown.fired.length, 0);

  // After 30s cooldown -> fires CROSS_DOWN
  const afterCooldown = evaluateDrawingLineAlerts({
    drawings: first.updatedDrawings,
    prevPrice: 2505,
    currentPrice: 2490,
    nowSec: 2035,
  });
  assert.equal(afterCooldown.fired.length, 2);
  assert.equal(afterCooldown.fired[0].direction, "CROSS_DOWN");
});

test("stepReplayCursor advances by speed and pauses cleanly at final bar", () => {
  assert.deepEqual(stepReplayCursor(50, 5, 100), {
    nextCursor: 55,
    reachedEnd: false,
  });
  assert.deepEqual(stepReplayCursor(96, 10, 100), {
    nextCursor: 99,
    reachedEnd: true,
  });
});

test("computeOrderBookAnalytics computes spread, cumulative depth, and bid/ask imbalance", () => {
  const book = computeOrderBookAnalytics(
    [
      { price: 100.0, size: 30 },
      { price: 99.5, size: 40 },
    ],
    [
      { price: 100.5, size: 10 },
      { price: 101.0, size: 20 },
    ]
  );
  assert.ok(book);
  assert.equal(book.bestBid, 100.0);
  assert.equal(book.bestAsk, 100.5);
  assert.equal(book.spread, 0.5);
  assert.equal(book.totalBidSize, 70);
  assert.equal(book.totalAskSize, 30);
  assert.ok(Math.abs(book.imbalance - 0.4) < 1e-6); // (70 - 30) / 100 = +0.4
  assert.equal(book.bids[1].depthPct, 100);
});
