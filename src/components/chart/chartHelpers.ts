/**
 * Pure formatting and O(log N) bar-lookup utilities for CandlestickChart.
 */

import type { OhlcBar } from "../../quant/types";

export function fmtChartPrice(p: number): string {
  if (!Number.isFinite(p)) return "—";
  const d = p >= 1000 ? 2 : p >= 10 ? 3 : 5;
  return p.toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d });
}

export function fmtChartTime(sec: number, showDate: boolean): string {
  const d = new Date(sec * 1000);
  const mm = String(d.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(d.getUTCDate()).padStart(2, "0");
  const hh = String(d.getUTCHours()).padStart(2, "0");
  const mi = String(d.getUTCMinutes()).padStart(2, "0");
  return showDate ? `${mm}/${dd} ${hh}:${mi}` : `${hh}:${mi}`;
}

/**
 * O(log N) binary search for the closest bar index to `timeSec` in a chronologically sorted OHLC array.
 */
export function findClosestBarIndex(bars: OhlcBar[], timeSec: number): number {
  const n = bars.length;
  if (n <= 1) return 0;
  if (timeSec <= bars[0].time) return 0;
  if (timeSec >= bars[n - 1].time) return n - 1;

  let lo = 0;
  let hi = n - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const t = bars[mid].time;
    if (t === timeSec) return mid;
    if (t < timeSec) lo = mid + 1;
    else hi = mid - 1;
  }

  // `lo` is the first index with bars[lo].time > timeSec, `hi = lo - 1` has bars[hi].time < timeSec
  const diffLo = Math.abs(bars[lo].time - timeSec);
  const diffHi = Math.abs(bars[hi].time - timeSec);
  return diffLo < diffHi ? lo : hi;
}
