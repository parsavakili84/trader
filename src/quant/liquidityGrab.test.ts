import test from "node:test";
import assert from "node:assert/strict";
import { analyzeLiquidityGrabSetup, buildChartPositionBox } from "./liquidityGrab";
import type { OhlcBar } from "./types";

function makeBar(index: number, open: number, high: number, low: number, close: number): OhlcBar {
  const time = 1_700_000_000 + index * 3600;
  return {
    time,
    closeTime: time + 3600,
    open,
    high,
    low,
    close,
    volume: 1000,
  };
}

test("buildChartPositionBox computes exact 1.0R and tp1.5 (1.5R) levels for LONG and SHORT", () => {
  const longBox = buildChartPositionBox({
    id: "long-1",
    side: "LONG",
    anchorIndex: 10,
    entryPrice: 100,
    stopPrice: 90,
    sourceLabelFa: "خرید",
    sourceLabelEn: "Long",
  });
  assert.ok(longBox);
  assert.equal(longBox.tp1Price, 110);
  assert.equal(longBox.tp1_5Price, 115);
  assert.equal(longBox.tp2Price, 120);
  assert.equal(longBox.rrToTp1, 1);
  assert.equal(longBox.rrToTp1_5, 1.5);

  const shortBox = buildChartPositionBox({
    id: "short-1",
    side: "SHORT",
    anchorIndex: 12,
    entryPrice: 200,
    stopPrice: 210,
    sourceLabelFa: "فروش",
    sourceLabelEn: "Short",
  });
  assert.ok(shortBox);
  assert.equal(shortBox.tp1Price, 190);
  assert.equal(shortBox.tp1_5Price, 185);
  assert.equal(shortBox.tp2Price, 180);

  // Invalid stop on wrong side returns null
  const invalid = buildChartPositionBox({
    id: "bad-1",
    side: "LONG",
    anchorIndex: 5,
    entryPrice: 100,
    stopPrice: 105,
    sourceLabelFa: "نامعتبر",
    sourceLabelEn: "Invalid",
  });
  assert.equal(invalid, null);
});

test("analyzeLiquidityGrabSetup detects LOW_GRAB ('گرب کف') & HIGH_GRAB ('گرب سقف') strictly causally", () => {
  const bars: OhlcBar[] = [
    makeBar(0, 106, 107, 105, 106),
    makeBar(1, 105, 106, 103, 104),
    makeBar(2, 103, 104, 100, 101), // Swing Low at 100 (confirmed at index 4)
    makeBar(3, 101, 104, 101, 103),
    makeBar(4, 103, 106, 102, 105),
    makeBar(5, 105, 108, 104, 107),
    makeBar(6, 107, 112, 106, 111), // Swing High at 112 (confirmed at index 8)
    makeBar(7, 111, 111.5, 108, 109),
    makeBar(8, 109, 109.5, 105, 106),
    makeBar(9, 106, 106.5, 102, 103),
    // Index 10: Wicks below Swing Low 100 (low = 98.5) and closes back inside (102.5) -> LOW_GRAB!
    makeBar(10, 103, 103.5, 98.5, 102.5),
    makeBar(11, 102.5, 107, 102, 106.5),
    makeBar(12, 106.5, 111, 106, 110.5),
    // Index 13: Wicks above Swing High 112 (high = 113.5) and closes back inside (111.2) -> HIGH_GRAB!
    makeBar(13, 110.5, 113.5, 109.8, 111.2),
    makeBar(14, 111.2, 111.5, 106, 106.5),
    makeBar(15, 106.5, 107, 103, 104),
  ];

  const analysis = analyzeLiquidityGrabSetup(bars);
  assert.ok(analysis.swingMarkers.length >= 2, "Should detect confirmed swing markers");

  const lowGrab = analysis.grabs.find((g) => g.kind === "LOW_GRAB");
  assert.ok(lowGrab, "Should detect LOW_GRAB ('گرب کف')");
  assert.equal(lowGrab.sweepIndex, 10);
  assert.equal(lowGrab.bias, "LONG");
  assert.equal(lowGrab.labelFa, "گرب کف");

  const highGrab = analysis.grabs.find((g) => g.kind === "HIGH_GRAB");
  assert.ok(highGrab, "Should detect HIGH_GRAB ('گرب سقف')");
  assert.equal(highGrab.sweepIndex, 13);
  assert.equal(highGrab.bias, "SHORT");
  assert.equal(highGrab.labelFa, "گرب سقف");

  assert.equal(analysis.checklist.length, 3);
  assert.ok(analysis.setupBox, "Should emit a ready-to-draw ChartPositionBox with tp1.5");
  assert.equal(analysis.setupBox.rrToTp1_5, 1.5);

  // Strict causality check: truncating at index 11 must NOT contain the future index-13 grab
  const truncated = analyzeLiquidityGrabSetup(bars.slice(0, 12));
  assert.ok(truncated.grabs.every((g) => g.sweepIndex <= 11));
  assert.equal(truncated.grabs.some((g) => g.kind === "HIGH_GRAB"), false);
});
