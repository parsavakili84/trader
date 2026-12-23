/**
 * Pure deterministic technical indicators (zero look-ahead):
 * EMA(20/50/200), Wilder RSI(14), ATR(14), ADX(14)/+DI/-DI,
 * Bollinger Bands(20, 2.0), Keltner Channels(20, 1.5), RVOL(20),
 * and strictly causal RSI divergences.
 */

import type { IndicatorSeries, OhlcBar, RsiDivergence } from "./types";

export function computeEma(values: number[], span: number): (number | null)[] {
  const out: (number | null)[] = new Array(values.length).fill(null);
  if (values.length === 0 || span <= 0) return out;

  const alpha = 2 / (span + 1);
  let prev = values[0];
  for (let i = 0; i < values.length; i++) {
    prev = i === 0 ? values[i] : alpha * values[i] + (1 - alpha) * prev;
    if (i >= span - 1) out[i] = prev;
  }
  return out;
}

export function computeWilderEwm(values: number[], period: number): (number | null)[] {
  const out: (number | null)[] = new Array(values.length).fill(null);
  if (values.length === 0 || period <= 0) return out;

  const alpha = 1 / period;
  let prev = values[0];
  for (let i = 0; i < values.length; i++) {
    prev = i === 0 ? values[i] : alpha * values[i] + (1 - alpha) * prev;
    if (i >= period - 1) out[i] = prev;
  }
  return out;
}

export function computeRsi(closes: number[], period = 14): number[] {
  const n = closes.length;
  if (!n) return [];
  const gains = new Array<number>(n).fill(0);
  const losses = new Array<number>(n).fill(0);

  for (let i = 1; i < n; i++) {
    const d = closes[i] - closes[i - 1];
    gains[i] = d > 0 ? d : 0;
    losses[i] = d < 0 ? -d : 0;
  }

  const avgG = computeWilderEwm(gains, period);
  const avgL = computeWilderEwm(losses, period);

  return closes.map((_, i) => {
    const g = avgG[i];
    const l = avgL[i];
    if (g === null || l === null) return 50;
    if (l === 0) return g > 0 ? 100 : 50;
    return 100 - 100 / (1 + g / l);
  });
}

export function computeAtr(bars: OhlcBar[], period = 14): (number | null)[] {
  const tr = bars.map((b, i) => {
    const tr1 = b.high - b.low;
    if (i === 0) return tr1;
    const prevC = bars[i - 1].close;
    return Math.max(tr1, Math.abs(b.high - prevC), Math.abs(b.low - prevC));
  });
  return computeWilderEwm(tr, period);
}

export function computeAdx(
  bars: OhlcBar[],
  period = 14
): { adx: number[]; plusDi: number[]; minusDi: number[] } {
  const n = bars.length;
  const plusDm = new Array<number>(n).fill(0);
  const minusDm = new Array<number>(n).fill(0);

  for (let i = 1; i < n; i++) {
    const up = bars[i].high - bars[i - 1].high;
    const down = bars[i - 1].low - bars[i].low;
    plusDm[i] = up > down && up > 0 ? up : 0;
    minusDm[i] = down > up && down > 0 ? down : 0;
  }

  const atr = computeAtr(bars, period);
  const pSmooth = computeWilderEwm(plusDm, period);
  const mSmooth = computeWilderEwm(minusDm, period);

  const plusDi = new Array<number>(n).fill(0);
  const minusDi = new Array<number>(n).fill(0);
  const dx = new Array<number>(n).fill(0);

  for (let i = 0; i < n; i++) {
    const a = atr[i];
    const p = pSmooth[i];
    const m = mSmooth[i];
    if (a === null || a <= 0 || p === null || m === null) continue;
    plusDi[i] = (100 * p) / a;
    minusDi[i] = (100 * m) / a;
    const sum = plusDi[i] + minusDi[i];
    dx[i] = sum > 0 ? (100 * Math.abs(plusDi[i] - minusDi[i])) / sum : 0;
  }

  const adxSmooth = computeWilderEwm(dx, period);
  return {
    adx: adxSmooth.map((v) => v ?? 0),
    plusDi,
    minusDi,
  };
}

export function computeBollinger(
  closes: number[],
  period = 20,
  numStd = 2.0
): {
  upper: (number | null)[];
  mid: (number | null)[];
  lower: (number | null)[];
  width: number[];
} {
  const n = closes.length;
  const upper: (number | null)[] = new Array(n).fill(null);
  const mid: (number | null)[] = new Array(n).fill(null);
  const lower: (number | null)[] = new Array(n).fill(null);
  const width = new Array<number>(n).fill(0);

  for (let i = period - 1; i < n; i++) {
    let sum = 0;
    for (let j = i - period + 1; j <= i; j++) sum += closes[j];
    const mean = sum / period;
    let sq = 0;
    for (let j = i - period + 1; j <= i; j++) {
      const diff = closes[j] - mean;
      sq += diff * diff;
    }
    const std = Math.sqrt(sq / period);
    mid[i] = mean;
    upper[i] = mean + numStd * std;
    lower[i] = mean - numStd * std;
    width[i] = mean > 0 ? (upper[i]! - lower[i]!) / mean : 0;
  }

  return { upper, mid, lower, width };
}

export function computeRvol(bars: OhlcBar[], period = 20): number[] {
  const n = bars.length;
  const rvol = new Array<number>(n).fill(1);
  for (let i = 0; i < n; i++) {
    const start = Math.max(0, i - period);
    const count = i - start;
    if (count < 5) {
      rvol[i] = 1;
      continue;
    }
    let sum = 0;
    for (let j = start; j < i; j++) sum += bars[j].volume;
    const avg = sum / count;
    rvol[i] = avg > 0 ? bars[i].volume / avg : 1;
  }
  return rvol;
}

export function detectCausalRsiDivergences(
  bars: OhlcBar[],
  rsi: number[],
  rightLag = 3
): RsiDivergence[] {
  const divergences: RsiDivergence[] = [];
  const n = bars.length;
  let lastHighIdx = -1;
  let lastLowIdx = -1;

  // Pivot at p is confirmed ONLY when index c = p + rightLag closes
  for (let p = rightLag; p < n - rightLag; p++) {
    let isHigh = true;
    let isLow = true;
    for (let k = p - rightLag; k <= p + rightLag; k++) {
      if (k === p) continue;
      if (bars[k].high >= bars[p].high) isHigh = false;
      if (bars[k].low <= bars[p].low) isLow = false;
    }

    if (isHigh) {
      if (lastHighIdx >= 0 && p - lastHighIdx >= 5 && p - lastHighIdx <= 45) {
        if (bars[p].high > bars[lastHighIdx].high && rsi[p] < rsi[lastHighIdx] - 2.2) {
          divergences.push({
            index: p + rightLag,
            time: bars[p + rightLag].time,
            prevIndex: lastHighIdx,
            prevTime: bars[lastHighIdx].time,
            direction: "BEARISH",
            priceStart: bars[lastHighIdx].high,
            priceEnd: bars[p].high,
            rsiStart: rsi[lastHighIdx],
            rsiEnd: rsi[p],
          });
        }
      }
      lastHighIdx = p;
    }

    if (isLow) {
      if (lastLowIdx >= 0 && p - lastLowIdx >= 5 && p - lastLowIdx <= 45) {
        if (bars[p].low < bars[lastLowIdx].low && rsi[p] > rsi[lastLowIdx] + 2.2) {
          divergences.push({
            index: p + rightLag,
            time: bars[p + rightLag].time,
            prevIndex: lastLowIdx,
            prevTime: bars[lastLowIdx].time,
            direction: "BULLISH",
            priceStart: bars[lastLowIdx].low,
            priceEnd: bars[p].low,
            rsiStart: rsi[lastLowIdx],
            rsiEnd: rsi[p],
          });
        }
      }
      lastLowIdx = p;
    }
  }

  return divergences;
}

export function computeAllIndicators(bars: OhlcBar[]): IndicatorSeries {
  const closes = bars.map((b) => b.close);
  const ema20 = computeEma(closes, 20);
  const ema50 = computeEma(closes, 50);
  const ema200 = computeEma(closes, 200);
  const rsi14 = computeRsi(closes, 14);
  const atr14 = computeAtr(bars, 14);
  const { adx: adx14, plusDi, minusDi } = computeAdx(bars, 14);
  const bb = computeBollinger(closes, 20, 2.0);
  const rvol20 = computeRvol(bars, 20);

  const keltnerUpper = ema20.map((e, i) => (e !== null && atr14[i] !== null ? e + 1.5 * atr14[i]! : null));
  const keltnerLower = ema20.map((e, i) => (e !== null && atr14[i] !== null ? e - 1.5 * atr14[i]! : null));
  const divergences = detectCausalRsiDivergences(bars, rsi14, 3);

  return {
    ema20,
    ema50,
    ema200,
    rsi14,
    atr14,
    adx14,
    plusDi,
    minusDi,
    bbUpper: bb.upper,
    bbMid: bb.mid,
    bbLower: bb.lower,
    bbWidth: bb.width,
    keltnerUpper,
    keltnerLower,
    rvol20,
    divergences,
  };
}
