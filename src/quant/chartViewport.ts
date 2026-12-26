/**
 * Shared pure viewport geometry helpers for TradingView-style chart interactions:
 * - Cursor-anchored zoom (mouse wheel, buttons, pinch)
 * - Horizontal pan clamping (drag, trackpad swipe, keyboard arrows)
 * - Vertical price-axis scale & pan (drag on right price scale + Auto-Fit)
 */

export interface ChartViewportState {
  visibleCount: number;
  panOffset: number;
}

export const MIN_VISIBLE_BARS = 16;
export const DEFAULT_VISIBLE_BARS = 95;

export function clampViewport(
  visibleCount: number,
  panOffset: number,
  totalBars: number,
  minBars: number = MIN_VISIBLE_BARS
): ChartViewportState {
  if (totalBars <= 0) {
    return { visibleCount: minBars, panOffset: 0 };
  }
  const effectiveMin = Math.min(totalBars, Math.max(8, minBars));
  const clampedCount = Math.max(effectiveMin, Math.min(totalBars, Math.round(visibleCount)));
  const maxOffset = Math.max(0, totalBars - clampedCount);
  const clampedOffset = Math.max(0, Math.min(maxOffset, Math.round(panOffset)));
  return { visibleCount: clampedCount, panOffset: clampedOffset };
}

/**
 * Zooms in or out while keeping the bar under `anchorFraction` (0 = left edge, 1 = right edge)
 * pinned at the exact same horizontal screen position.
 *
 * `zoomFactor < 1` zooms IN (fewer visible bars); `zoomFactor > 1` zooms OUT (more visible bars).
 */
export function zoomViewportAtAnchor(params: {
  visibleCount: number;
  panOffset: number;
  totalBars: number;
  zoomFactor: number;
  anchorFraction?: number;
  minBars?: number;
}): ChartViewportState {
  const { totalBars, zoomFactor } = params;
  const minBars = params.minBars ?? MIN_VISIBLE_BARS;
  if (totalBars <= 0) return { visibleCount: minBars, panOffset: 0 };

  const cur = clampViewport(params.visibleCount, params.panOffset, totalBars, minBars);
  const anchor = Math.max(0, Math.min(1, params.anchorFraction ?? 0.85));

  const effectiveMin = Math.min(totalBars, Math.max(8, minBars));
  const rawNextCount = cur.visibleCount * zoomFactor;
  // Ensure even small wheel ticks move by at least 1 bar when not at boundary
  let nextCount = Math.round(rawNextCount);
  if (nextCount === cur.visibleCount) {
    if (zoomFactor < 1 && cur.visibleCount > effectiveMin) nextCount = cur.visibleCount - 1;
    else if (zoomFactor > 1 && cur.visibleCount < totalBars) nextCount = cur.visibleCount + 1;
  }
  nextCount = Math.max(effectiveMin, Math.min(totalBars, nextCount));

  // Keep bar index at anchorFraction fixed:
  // oldEnd = totalBars - cur.panOffset; oldStart = oldEnd - cur.visibleCount
  // anchorBar = oldStart + anchor * cur.visibleCount
  const oldEnd = totalBars - cur.panOffset;
  const oldStart = oldEnd - cur.visibleCount;
  const anchorBar = oldStart + anchor * cur.visibleCount;

  // Solve for newEnd such that newStart + anchor * nextCount = anchorBar
  // newStart = anchorBar - anchor * nextCount => newEnd = newStart + nextCount = anchorBar + (1 - anchor) * nextCount
  const nextEnd = anchorBar + (1 - anchor) * nextCount;
  const nextPanOffset = totalBars - nextEnd;

  return clampViewport(nextCount, nextPanOffset, totalBars, minBars);
}

/**
 * Applies vertical price-axis zoom (`yScale`: >1 stretches candles taller, <1 compresses)
 * and optional vertical pan (`yPanFrac` in multiples of base price span).
 */
export function applyVerticalPriceTransform(params: {
  baseMinP: number;
  baseMaxP: number;
  yScale: number;
  yPanFrac: number;
}): { minP: number; maxP: number; span: number } {
  const safeScale = Math.max(0.3, Math.min(4.0, Number.isFinite(params.yScale) ? params.yScale : 1));
  const safePan = Math.max(-2.5, Math.min(2.5, Number.isFinite(params.yPanFrac) ? params.yPanFrac : 0));
  const baseSpan = Math.max(1e-6, params.baseMaxP - params.baseMinP);
  const center = (params.baseMinP + params.baseMaxP) / 2 + safePan * baseSpan;
  const halfSpan = (baseSpan / safeScale) / 2;
  const minP = center - halfSpan;
  const maxP = center + halfSpan;
  return { minP, maxP, span: Math.max(1e-6, maxP - minP) };
}
