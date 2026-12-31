/**
 * OpenTick-inspired pure deterministic quant/charting primitives:
 * - Line-cross price alert geometry with cooldown (horizontal & sloped trendlines)
 * - Fibonacci retracement levels (0%, 23.6%, 38.2%, 50%, 61.8%, 78.6%, 100%)
 * - Bar Replay cursor stepping (1x, 2x, 5x, 10x)
 * - L2 Order Book (DOM) cumulative depth, spread, and order-book imbalance math
 */

import type { ChartDrawing } from "./chartDrawings";

export const OPENTICK_ALERT_COOLDOWN_SEC = 30;
export const OPENTICK_REPLAY_SPEEDS = [1, 2, 5, 10] as const;
export type ReplaySpeed = (typeof OPENTICK_REPLAY_SPEEDS)[number];

export interface FibLevel {
  ratio: number;
  label: string;
  price: number;
  isGoldenPocket: boolean;
}

export const FIB_RATIOS: ReadonlyArray<{ ratio: number; label: string }> = [
  { ratio: 0, label: "0%" },
  { ratio: 0.236, label: "23.6%" },
  { ratio: 0.382, label: "38.2%" },
  { ratio: 0.5, label: "50%" },
  { ratio: 0.618, label: "61.8%" },
  { ratio: 0.786, label: "78.6%" },
  { ratio: 1, label: "100%" },
];

export function computeFibonacciLevels(
  startPrice: number,
  endPrice: number
): FibLevel[] {
  const diff = endPrice - startPrice;
  return FIB_RATIOS.map(({ ratio, label }) => ({
    ratio,
    label,
    price: endPrice - diff * ratio,
    isGoldenPocket: ratio === 0.5 || ratio === 0.618,
  }));
}

/**
 * Computes the price along a horizontal line or sloped trendline at a given
 * unix timestamp (seconds), mirroring OpenTick's `geometry::linePriceAt`.
 */
export function drawingLinePriceAt(
  drawing: ChartDrawing,
  timeSec: number
): number | null {
  if (!drawing.alertEnabled) return null;
  if (drawing.type === "hline") {
    return Number.isFinite(drawing.p1.price) ? drawing.p1.price : null;
  }
  if (drawing.type === "trendline") {
    const dt = drawing.p2.time - drawing.p1.time;
    if (dt === 0) return null;
    // Allow forward ray projection past the segment start so trendline alerts fire on live candles
    const startT = Math.min(drawing.p1.time, drawing.p2.time);
    if (timeSec < startT) return null;
    return drawing.p1.price + ((drawing.p2.price - drawing.p1.price) / dt) * (timeSec - drawing.p1.time);
  }
  return null;
}

export interface TriggeredDrawingAlert {
  drawingId: string;
  drawingType: "hline" | "trendline";
  linePrice: number;
  currentPrice: number;
  direction: "CROSS_UP" | "CROSS_DOWN";
  triggeredAtSec: number;
}

/**
 * Evaluates all alert-enabled horizontal lines and trendlines against a price transition
 * `(prevPrice -> currentPrice)` with OpenTick's 30-second anti-spam cooldown.
 */
export function evaluateDrawingLineAlerts(params: {
  drawings: ChartDrawing[];
  prevPrice: number;
  currentPrice: number;
  nowSec: number;
  cooldownSec?: number;
}): {
  fired: TriggeredDrawingAlert[];
  updatedDrawings: ChartDrawing[];
} {
  const {
    drawings,
    prevPrice,
    currentPrice,
    nowSec,
    cooldownSec = OPENTICK_ALERT_COOLDOWN_SEC,
  } = params;

  if (!Number.isFinite(prevPrice) || !Number.isFinite(currentPrice) || drawings.length === 0) {
    return { fired: [], updatedDrawings: drawings };
  }

  const fired: TriggeredDrawingAlert[] = [];
  let mutated = false;

  const updatedDrawings = drawings.map((d) => {
    if (d.type !== "hline" && d.type !== "trendline") return d;
    const lp = drawingLinePriceAt(d, nowSec);
    if (lp === null || !Number.isFinite(lp)) return d;

    const crossedUp = prevPrice < lp && currentPrice >= lp;
    const crossedDown = prevPrice > lp && currentPrice <= lp;
    if (!crossedUp && !crossedDown) return d;

    const last = d.lastAlertAtSec ?? 0;
    const cooled = last === 0 || (nowSec >= last && nowSec - last >= cooldownSec);
    if (!cooled) return d;

    mutated = true;
    fired.push({
      drawingId: d.id,
      drawingType: d.type,
      linePrice: lp,
      currentPrice,
      direction: crossedUp ? "CROSS_UP" : "CROSS_DOWN",
      triggeredAtSec: nowSec,
    });
    return { ...d, lastAlertAtSec: nowSec };
  });

  return {
    fired,
    updatedDrawings: mutated ? updatedDrawings : drawings,
  };
}

export function stepReplayCursor(
  cursor: number,
  speed: number,
  totalBars: number
): { nextCursor: number; reachedEnd: boolean } {
  if (totalBars <= 0) return { nextCursor: 0, reachedEnd: true };
  const lastIdx = totalBars - 1;
  const target = cursor + Math.max(1, Math.floor(speed));
  if (target >= lastIdx) {
    return { nextCursor: lastIdx, reachedEnd: true };
  }
  return { nextCursor: Math.max(0, target), reachedEnd: false };
}

export interface OrderBookRawLevel {
  price: number;
  size: number;
}

export interface OrderBookLevel extends OrderBookRawLevel {
  cumulative: number;
  depthPct: number; // 0..100 relative to max side cumulative size
}

export interface OrderBookAnalytics {
  bids: OrderBookLevel[];
  asks: OrderBookLevel[];
  bestBid: number;
  bestAsk: number;
  midPrice: number;
  spread: number;
  spreadBps: number;
  totalBidSize: number;
  totalAskSize: number;
  imbalance: number; // -1..+1: (cumBid - cumAsk) / (cumBid + cumAsk)
}

export function computeOrderBookAnalytics(
  rawBids: OrderBookRawLevel[],
  rawAsks: OrderBookRawLevel[],
  maxLevels = 12
): OrderBookAnalytics | null {
  const validBids = rawBids
    .filter((l) => Number.isFinite(l.price) && l.price > 0 && Number.isFinite(l.size) && l.size > 0)
    .sort((a, b) => b.price - a.price)
    .slice(0, maxLevels);

  const validAsks = rawAsks
    .filter((l) => Number.isFinite(l.price) && l.price > 0 && Number.isFinite(l.size) && l.size > 0)
    .sort((a, b) => a.price - b.price)
    .slice(0, maxLevels);

  if (validBids.length === 0 || validAsks.length === 0) return null;

  let cumBid = 0;
  const bidsCum = validBids.map((l) => {
    cumBid += l.size;
    return { ...l, cumulative: cumBid };
  });

  let cumAsk = 0;
  const asksCum = validAsks.map((l) => {
    cumAsk += l.size;
    return { ...l, cumulative: cumAsk };
  });

  const maxCum = Math.max(1e-9, cumBid, cumAsk);
  const bids: OrderBookLevel[] = bidsCum.map((l) => ({
    ...l,
    depthPct: Math.min(100, (l.cumulative / maxCum) * 100),
  }));
  const asks: OrderBookLevel[] = asksCum.map((l) => ({
    ...l,
    depthPct: Math.min(100, (l.cumulative / maxCum) * 100),
  }));

  const bestBid = bids[0].price;
  const bestAsk = asks[0].price;
  const midPrice = (bestBid + bestAsk) / 2;
  const spread = Math.max(0, bestAsk - bestBid);
  const spreadBps = midPrice > 0 ? (spread / midPrice) * 10_000 : 0;
  const denom = cumBid + cumAsk;
  const imbalance = denom > 0 ? (cumBid - cumAsk) / denom : 0;

  return {
    bids,
    asks,
    bestBid,
    bestAsk,
    midPrice,
    spread,
    spreadBps,
    totalBidSize: cumBid,
    totalAskSize: cumAsk,
    imbalance,
  };
}
