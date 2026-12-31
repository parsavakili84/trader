/**
 * Persistent Manual Chart Drawings (per symbol + timeframe in localStorage).
 * Purely client-side visual annotations — never interferes with quant math.
 */

export type DrawingTool =
  | "none"
  | "trendline"
  | "hline"
  | "rect"
  | "fib"
  | "measure"
  | "select";

export interface ChartDrawingPoint {
  time: number; // Unix seconds (snapped to nearest bar or interpolated)
  price: number;
}

export interface ChartDrawing {
  id: string;
  type: "trendline" | "hline" | "rect" | "fib" | "measure";
  p1: ChartDrawingPoint;
  p2: ChartDrawingPoint;
  createdAt: number;
  alertEnabled?: boolean;
  lastAlertAtSec?: number;
}

const DRAWINGS_KEY = "market_radar_drawings_v1";

export function drawingScopeKey(symbol: string, timeframe: string): string {
  return `${symbol.toUpperCase()}__${timeframe.toLowerCase()}`;
}

export function loadDrawingsForScope(symbol: string, timeframe: string): ChartDrawing[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(DRAWINGS_KEY);
    if (!raw) return [];
    const map = JSON.parse(raw) as Record<string, ChartDrawing[]>;
    const list = map[drawingScopeKey(symbol, timeframe)];
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

export function saveDrawingsForScope(
  symbol: string,
  timeframe: string,
  drawings: ChartDrawing[]
): void {
  if (typeof window === "undefined") return;
  try {
    const raw = window.localStorage.getItem(DRAWINGS_KEY);
    const map: Record<string, ChartDrawing[]> = raw ? (JSON.parse(raw) as Record<string, ChartDrawing[]>) : {};
    map[drawingScopeKey(symbol, timeframe)] = drawings.slice(0, 60);
    window.localStorage.setItem(DRAWINGS_KEY, JSON.stringify(map));
  } catch {
    // ignore storage quota errors
  }
}

export function distToSegmentPx(
  px: number,
  py: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number
): number {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-6) return Math.hypot(px - x1, py - y1);
  const t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / lenSq));
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}
