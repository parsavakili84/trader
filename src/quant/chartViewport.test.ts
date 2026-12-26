import test from "node:test";
import assert from "node:assert/strict";
import {
  applyVerticalPriceTransform,
  clampViewport,
  zoomViewportAtAnchor,
} from "./chartViewport";

test("clampViewport enforces min/max visible bars and panOffset bounds", () => {
  const c1 = clampViewport(5, 500, 200);
  assert.equal(c1.visibleCount, 16);
  assert.equal(c1.panOffset, 184);

  const c2 = clampViewport(400, -10, 120);
  assert.equal(c2.visibleCount, 120);
  assert.equal(c2.panOffset, 0);
});

test("zoomViewportAtAnchor keeps the hovered bar pinned under the cursor", () => {
  // 200 total bars, viewing last 100 (bars 100..200), cursor right in the middle (bar 150)
  const next = zoomViewportAtAnchor({
    visibleCount: 100,
    panOffset: 0,
    totalBars: 200,
    zoomFactor: 0.5, // zoom in 2x -> 50 bars
    anchorFraction: 0.5,
  });
  assert.equal(next.visibleCount, 50);
  const newEnd = 200 - next.panOffset;
  const newStart = newEnd - next.visibleCount;
  const newMid = newStart + 0.5 * next.visibleCount;
  assert.equal(newMid, 150);

  // Cursor at right edge (anchorFraction = 1) keeps latest candle pinned at right edge
  const rightPinned = zoomViewportAtAnchor({
    visibleCount: 100,
    panOffset: 0,
    totalBars: 200,
    zoomFactor: 0.6,
    anchorFraction: 1,
  });
  assert.equal(rightPinned.visibleCount, 60);
  assert.equal(rightPinned.panOffset, 0);
});

test("applyVerticalPriceTransform scales and pans price range cleanly without NaN", () => {
  const identity = applyVerticalPriceTransform({
    baseMinP: 100,
    baseMaxP: 200,
    yScale: 1,
    yPanFrac: 0,
  });
  assert.equal(identity.minP, 100);
  assert.equal(identity.maxP, 200);

  const stretched = applyVerticalPriceTransform({
    baseMinP: 100,
    baseMaxP: 200,
    yScale: 2, // 2x taller candles -> half the price span centered at 150 -> [125, 175]
    yPanFrac: 0,
  });
  assert.equal(stretched.minP, 125);
  assert.equal(stretched.maxP, 175);

  const panned = applyVerticalPriceTransform({
    baseMinP: 100,
    baseMaxP: 200,
    yScale: 1,
    yPanFrac: 0.25, // shift center up by 25
  });
  assert.equal(panned.minP, 125);
  assert.equal(panned.maxP, 225);
});
