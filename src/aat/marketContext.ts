/**
 * Professional Market Context & Microstructure Engine (AAT v2.0).
 *
 * Strictly causal & honest:
 * - Swing highs/lows require `pivotLen` confirmed closed candles on BOTH sides before becoming observable.
 * - OHLCV-derived Volume Profile (POC/VAH/VAL) is explicitly labeled as an approximation, NOT exact order book.
 * - Multi-timeframe aggregation uses strictly COMPLETED higher-timeframe candles only (no look-ahead).
 */

import type { OhlcBar } from "../quant/types";
import type { AatMarketRegime } from "./types";

export type AatDetailedRegime =
  | "STRONG_BULL_TREND"
  | "WEAK_BULL_TREND"
  | "STRONG_BEAR_TREND"
  | "WEAK_BEAR_TREND"
  | "SIDEWAYS_RANGE"
  | "HIGH_VOLATILITY"
  | "LOW_VOLATILITY"
  | "VOLATILITY_EXPANSION"
  | "VOLATILITY_CONTRACTION"
  | "UNCERTAIN_TRANSITION"
  | "ABNORMAL_MARKET_CONDITIONS";

export interface AatOrderBookSnapshot {
  available: boolean;
  provider: string;
  symbol: string;
  bestBid: number | null;
  bestAsk: number | null;
  spreadBps: number | null;
  bidDepthUsd: number | null;
  askDepthUsd: number | null;
  orderBookImbalance: number | null; // -1 (all ask) .. +1 (all bid)
  observedAtUtc: string;
  note: string;
}

export interface AatMarketStructureSnapshot {
  symbol: string;
  observableAtBarTimeSec: number;
  structureBias: "BULLISH" | "BEARISH" | "NEUTRAL";
  lastSwingHigh: number | null;
  lastSwingLow: number | null;
  prevSwingHigh: number | null;
  prevSwingLow: number | null;
  patternLabel: "HH_HL" | "LH_LL" | "RANGE_MIXED" | "INSUFFICIENT_DATA";
  bosDetected: "BULL_BOS" | "BEAR_BOS" | "NONE";
  chochDetected: "BULL_CHOCH" | "BEAR_CHOCH" | "NONE";
  liquiditySweepHypothesis: "HIGH_SWEEP_REJECT" | "LOW_SWEEP_RECLAIM" | "NONE";
  failedBreakout: boolean;
  supportZone: [number, number] | null;
  resistanceZone: [number, number] | null;
  prevSessionHigh: number | null;
  prevSessionLow: number | null;
  prevWeekHigh: number | null;
  prevWeekLow: number | null;
  rangeCompressionRatio: number; // <0.7 = compressed, >1.3 = expanded
  confidence: number; // 0..1
  note: string;
}

export interface AatMultiTimeframeContext {
  symbol: string;
  macro1d: "BULL" | "BEAR" | "NEUTRAL";
  trend4h: "BULL" | "BEAR" | "NEUTRAL";
  setup1h: "BULL" | "BEAR" | "NEUTRAL";
  entry15m: "BULL" | "BEAR" | "NEUTRAL";
  alignmentScore: number; // -1..+1
  conflicting: boolean;
  confidencePenalty: number; // 0..0.25
  note: string;
}

export interface AatAdvancedMarketContext {
  symbol: string;
  observedAtUtc: string;
  lastPrice: number;
  structure: AatMarketStructureSnapshot;
  mtf: AatMultiTimeframeContext;
  trend: {
    ema20: number;
    ema50: number;
    ema100: number;
    ema200: number;
    adx14: number;
    plusDi: number;
    minusDi: number;
    direction: "BULL" | "BEAR" | "NEUTRAL";
    maturityPct: number;
  };
  momentum: {
    rsi14: number;
    roc10Pct: number;
    macdHistPct: number;
    stochK: number;
    acceleration: number;
  };
  volatility: {
    atrPct: number;
    parkinsonVolPct: number;
    garmanKlassVolPct: number;
    bbWidthPct: number;
    squeezeActive: boolean;
    volRegime: "LOW" | "NORMAL" | "EXPANDING" | "HIGH";
  };
  volume: {
    relativeVolume: number;
    obvSlope: number;
    mfi14: number;
    vwap24h: number;
    pocPriceApprox: number;
    vahPriceApprox: number;
    valPriceApprox: number;
    volumeProfileNote: string;
  };
  detailedRegime: AatDetailedRegime;
  coarseRegime: AatMarketRegime;
  regimeConfidence: number; // 0..1
  regimeRiskFactor: number; // 0.35..1.0 (lower = more defensive sizing)
  orderBook: AatOrderBookSnapshot | null;
}

function clamp(v: number, lo: number, hi: number): number {
  return Number.isFinite(v) ? Math.max(lo, Math.min(hi, v)) : lo;
}

function r2(v: number): number {
  return Math.round((Number.isFinite(v) ? v : 0) * 100) / 100;
}

function r4(v: number): number {
  return Math.round((Number.isFinite(v) ? v : 0) * 10000) / 10000;
}

function emaLast(values: number[], period: number): number {
  if (values.length === 0) return 0;
  const k = 2 / (period + 1);
  let e = values[0];
  for (let i = 1; i < values.length; i++) e = values[i] * k + e * (1 - k);
  return e;
}

function emaSeries(values: number[], period: number): number[] {
  if (values.length === 0) return [];
  const k = 2 / (period + 1);
  const out = new Array<number>(values.length);
  out[0] = values[0];
  for (let i = 1; i < values.length; i++) out[i] = values[i] * k + out[i - 1] * (1 - k);
  return out;
}

function computeRsi(closes: number[], period = 14): number {
  if (closes.length < period + 1) return 50;
  let g = 0;
  let l = 0;
  for (let i = closes.length - period; i < closes.length; i++) {
    const d = closes[i] - closes[i - 1];
    if (d >= 0) g += d;
    else l -= d;
  }
  if (l <= 1e-12) return g > 0 ? 100 : 50;
  return 100 - 100 / (1 + g / l);
}

function computeAdxDmi(bars: OhlcBar[], period = 14): { adx: number; plusDi: number; minusDi: number } {
  if (bars.length < period * 2) return { adx: 15, plusDi: 20, minusDi: 20 };
  const slice = bars.slice(-period * 3);
  let trSum = 0;
  let plusSum = 0;
  let minusSum = 0;
  const dxList: number[] = [];

  for (let i = 1; i < slice.length; i++) {
    const up = slice[i].high - slice[i - 1].high;
    const dn = slice[i - 1].low - slice[i].low;
    const plusDm = up > dn && up > 0 ? up : 0;
    const minusDm = dn > up && dn > 0 ? dn : 0;
    const tr = Math.max(
      slice[i].high - slice[i].low,
      Math.abs(slice[i].high - slice[i - 1].close),
      Math.abs(slice[i].low - slice[i - 1].close)
    );
    if (i <= period) {
      trSum += tr;
      plusSum += plusDm;
      minusSum += minusDm;
    } else {
      trSum = trSum - trSum / period + tr;
      plusSum = plusSum - plusSum / period + plusDm;
      minusSum = minusSum - minusSum / period + minusDm;
      const pDi = trSum > 1e-12 ? (plusSum / trSum) * 100 : 0;
      const mDi = trSum > 1e-12 ? (minusSum / trSum) * 100 : 0;
      const denom = pDi + mDi;
      dxList.push(denom > 1e-12 ? (Math.abs(pDi - mDi) / denom) * 100 : 0);
    }
  }
  const plusDi = trSum > 1e-12 ? (plusSum / trSum) * 100 : 20;
  const minusDi = trSum > 1e-12 ? (minusSum / trSum) * 100 : 20;
  const adx = dxList.length > 0 ? dxList.slice(-period).reduce((s, x) => s + x, 0) / Math.min(period, dxList.length) : 15;
  return { adx: r2(adx), plusDi: r2(plusDi), minusDi: r2(minusDi) };
}

/**
 * Strictly causal higher-timeframe candle aggregator.
 * Excludes the currently-forming incomplete bucket so no future/unfinished candle enters HTF checks.
 */
function aggregateCompletedBars(bars: OhlcBar[], bucketSeconds: number): OhlcBar[] {
  if (bars.length < 4) return [];
  const lastTime = bars[bars.length - 1].time;
  const currentBucket = Math.floor(lastTime / bucketSeconds) * bucketSeconds;
  const map = new Map<number, OhlcBar>();
  for (const b of bars) {
    const key = Math.floor(b.time / bucketSeconds) * bucketSeconds;
    if (key >= currentBucket) continue; // exclude unfinished HTF candle!
    const existing = map.get(key);
    if (!existing) {
      map.set(key, { ...b, time: key, closeTime: (key + bucketSeconds) * 1000 });
    } else {
      existing.high = Math.max(existing.high, b.high);
      existing.low = Math.min(existing.low, b.low);
      existing.close = b.close;
      existing.volume += b.volume;
    }
  }
  return Array.from(map.values()).sort((a, b) => a.time - b.time);
}

function classifyTfTrend(bars: OhlcBar[]): "BULL" | "BEAR" | "NEUTRAL" {
  if (bars.length < 15) return "NEUTRAL";
  const closes = bars.map((b) => b.close);
  const last = closes[closes.length - 1];
  const eFast = emaLast(closes.slice(-30), 8);
  const eSlow = emaLast(closes.slice(-50), 21);
  if (eFast > eSlow * 1.0015 && last > eSlow) return "BULL";
  if (eFast < eSlow * 0.9985 && last < eSlow) return "BEAR";
  return "NEUTRAL";
}

/** Confirmed causal market structure detector (pivotLen=3). */
export function detectCausalMarketStructure(symbol: string, bars: OhlcBar[], pivotLen = 3): AatMarketStructureSnapshot {
  const lastBar = bars[bars.length - 1];
  const observableAtBarTimeSec = lastBar ? lastBar.time : 0;

  if (bars.length < 30) {
    return {
      symbol,
      observableAtBarTimeSec,
      structureBias: "NEUTRAL",
      lastSwingHigh: null,
      lastSwingLow: null,
      prevSwingHigh: null,
      prevSwingLow: null,
      patternLabel: "INSUFFICIENT_DATA",
      bosDetected: "NONE",
      chochDetected: "NONE",
      liquiditySweepHypothesis: "NONE",
      failedBreakout: false,
      supportZone: null,
      resistanceZone: null,
      prevSessionHigh: null,
      prevSessionLow: null,
      prevWeekHigh: null,
      prevWeekLow: null,
      rangeCompressionRatio: 1,
      confidence: 0.2,
      note: "Insufficient bars for confirmed swing structure.",
    };
  }

  const swingHighs: Array<{ price: number; idx: number }> = [];
  const swingLows: Array<{ price: number; idx: number }> = [];

  // Only confirm pivots where idx + pivotLen <= bars.length - 1 (strictly causal!)
  const maxIdx = bars.length - 1 - pivotLen;
  const startIdx = Math.max(pivotLen, bars.length - 120);
  for (let i = startIdx; i <= maxIdx; i++) {
    let isHigh = true;
    let isLow = true;
    for (let k = 1; k <= pivotLen; k++) {
      if (bars[i].high <= bars[i - k].high || bars[i].high < bars[i + k].high) isHigh = false;
      if (bars[i].low >= bars[i - k].low || bars[i].low > bars[i + k].low) isLow = false;
    }
    if (isHigh) swingHighs.push({ price: bars[i].high, idx: i });
    if (isLow) swingLows.push({ price: bars[i].low, idx: i });
  }

  const lastSh = swingHighs.length >= 1 ? swingHighs[swingHighs.length - 1].price : null;
  const prevSh = swingHighs.length >= 2 ? swingHighs[swingHighs.length - 2].price : null;
  const lastSl = swingLows.length >= 1 ? swingLows[swingLows.length - 1].price : null;
  const prevSl = swingLows.length >= 2 ? swingLows[swingLows.length - 2].price : null;

  let patternLabel: AatMarketStructureSnapshot["patternLabel"] = "RANGE_MIXED";
  let structureBias: AatMarketStructureSnapshot["structureBias"] = "NEUTRAL";
  if (lastSh !== null && prevSh !== null && lastSl !== null && prevSl !== null) {
    if (lastSh > prevSh && lastSl > prevSl) {
      patternLabel = "HH_HL";
      structureBias = "BULLISH";
    } else if (lastSh < prevSh && lastSl < prevSl) {
      patternLabel = "LH_LL";
      structureBias = "BEARISH";
    }
  }

  const close = lastBar.close;
  let bosDetected: AatMarketStructureSnapshot["bosDetected"] = "NONE";
  let chochDetected: AatMarketStructureSnapshot["chochDetected"] = "NONE";
  if (lastSh !== null && close > lastSh) {
    if (structureBias === "BEARISH") chochDetected = "BULL_CHOCH";
    else bosDetected = "BULL_BOS";
  } else if (lastSl !== null && close < lastSl) {
    if (structureBias === "BULLISH") chochDetected = "BEAR_CHOCH";
    else bosDetected = "BEAR_BOS";
  }

  let liquiditySweepHypothesis: AatMarketStructureSnapshot["liquiditySweepHypothesis"] = "NONE";
  let failedBreakout = false;
  if (lastSh !== null && lastBar.high > lastSh && close < lastSh) {
    liquiditySweepHypothesis = "HIGH_SWEEP_REJECT";
    failedBreakout = true;
  } else if (lastSl !== null && lastBar.low < lastSl && close > lastSl) {
    liquiditySweepHypothesis = "LOW_SWEEP_RECLAIM";
    failedBreakout = true;
  }

  const band = close * 0.004;
  const supportZone: [number, number] | null = lastSl !== null ? [r2(lastSl - band), r2(lastSl + band)] : null;
  const resistanceZone: [number, number] | null = lastSh !== null ? [r2(lastSh - band), r2(lastSh + band)] : null;

  const sessSlice = bars.slice(-48, -24);
  const prevSessionHigh = sessSlice.length > 0 ? Math.max(...sessSlice.map((b) => b.high)) : null;
  const prevSessionLow = sessSlice.length > 0 ? Math.min(...sessSlice.map((b) => b.low)) : null;
  const wkSlice = bars.slice(-168, -24);
  const prevWeekHigh = wkSlice.length >= 24 ? Math.max(...wkSlice.map((b) => b.high)) : null;
  const prevWeekLow = wkSlice.length >= 24 ? Math.min(...wkSlice.map((b) => b.low)) : null;

  const recentRanges = bars.slice(-12).map((b) => b.high - b.low);
  const olderRanges = bars.slice(-48, -12).map((b) => b.high - b.low);
  const avgRec = recentRanges.reduce((s, r) => s + r, 0) / Math.max(1, recentRanges.length);
  const avgOld = olderRanges.reduce((s, r) => s + r, 0) / Math.max(1, olderRanges.length);
  const rangeCompressionRatio = avgOld > 1e-9 ? r2(avgRec / avgOld) : 1;

  const confidence = r2(clamp((swingHighs.length >= 2 && swingLows.length >= 2 ? 0.65 : 0.4) + (bosDetected !== "NONE" ? 0.2 : 0), 0.2, 0.9));

  return {
    symbol,
    observableAtBarTimeSec,
    structureBias,
    lastSwingHigh: lastSh !== null ? r2(lastSh) : null,
    lastSwingLow: lastSl !== null ? r2(lastSl) : null,
    prevSwingHigh: prevSh !== null ? r2(prevSh) : null,
    prevSwingLow: prevSl !== null ? r2(prevSl) : null,
    patternLabel,
    bosDetected,
    chochDetected,
    liquiditySweepHypothesis,
    failedBreakout,
    supportZone,
    resistanceZone,
    prevSessionHigh: prevSessionHigh !== null ? r2(prevSessionHigh) : null,
    prevSessionLow: prevSessionLow !== null ? r2(prevSessionLow) : null,
    prevWeekHigh: prevWeekHigh !== null ? r2(prevWeekHigh) : null,
    prevWeekLow: prevWeekLow !== null ? r2(prevWeekLow) : null,
    rangeCompressionRatio,
    confidence,
    note: `Causal pivot(${pivotLen}) structure: ${patternLabel}${bosDetected !== "NONE" ? ` · ${bosDetected}` : ""}${chochDetected !== "NONE" ? ` · ${chochDetected}` : ""}. Sweeps are testable hypotheses only.`,
  };
}

/** OHLCV-approximated Volume Profile (POC, VAH, VAL). Clearly labeled as approximation! */
function estimateVolumeProfile(bars: OhlcBar[], bins = 18): { poc: number; vah: number; val: number } {
  const slice = bars.slice(-72);
  if (slice.length === 0) return { poc: 0, vah: 0, val: 0 };
  const lo = Math.min(...slice.map((b) => b.low));
  const hi = Math.max(...slice.map((b) => b.high));
  if (hi <= lo) return { poc: lo, vah: hi, val: lo };

  const step = (hi - lo) / bins;
  const volBins = new Array<number>(bins).fill(0);
  let totalVol = 0;
  for (const b of slice) {
    const mid = (b.high + b.low + b.close) / 3;
    const idx = Math.min(bins - 1, Math.max(0, Math.floor((mid - lo) / step)));
    volBins[idx] += b.volume;
    totalVol += b.volume;
  }

  let pocIdx = 0;
  for (let i = 1; i < bins; i++) {
    if (volBins[i] > volBins[pocIdx]) pocIdx = i;
  }

  // Expand outward until 70% value area captured
  let captured = volBins[pocIdx];
  let lowIdx = pocIdx;
  let highIdx = pocIdx;
  const target = totalVol * 0.7;
  while (captured < target && (lowIdx > 0 || highIdx < bins - 1)) {
    const nextLo = lowIdx > 0 ? volBins[lowIdx - 1] : -1;
    const nextHi = highIdx < bins - 1 ? volBins[highIdx + 1] : -1;
    if (nextHi >= nextLo) {
      highIdx++;
      captured += volBins[highIdx];
    } else {
      lowIdx--;
      captured += volBins[lowIdx];
    }
  }

  return {
    poc: r2(lo + (pocIdx + 0.5) * step),
    vah: r2(lo + (highIdx + 1) * step),
    val: r2(lo + lowIdx * step),
  };
}

export function buildAdvancedMarketContext(params: {
  symbol: string;
  bars1h: OhlcBar[];
  bars15m?: OhlcBar[];
  orderBook?: AatOrderBookSnapshot | null;
  nowMs?: number;
}): AatAdvancedMarketContext {
  const { symbol, bars1h } = params;
  const nowMs = params.nowMs ?? Date.now();
  const closes = bars1h.map((b) => b.close);
  const last = closes[closes.length - 1] ?? 0;

  const structure = detectCausalMarketStructure(symbol, bars1h, 3);

  // Trend indicators
  const ema20 = emaLast(closes.slice(-60), 20);
  const ema50 = emaLast(closes.slice(-120), 50);
  const ema100 = emaLast(closes.slice(-180), 100);
  const ema200 = emaLast(closes.slice(-260), Math.min(200, closes.length));
  const { adx, plusDi, minusDi } = computeAdxDmi(bars1h, 14);
  const trendDir: "BULL" | "BEAR" | "NEUTRAL" =
    ema20 > ema50 && ema50 >= ema100 * 0.999 ? "BULL" : ema20 < ema50 && ema50 <= ema100 * 1.001 ? "BEAR" : "NEUTRAL";
  const maturityPct = r2(clamp(ema200 > 0 ? Math.abs((last - ema200) / ema200) * 600 : 0, 0, 100));

  // Momentum indicators
  const rsi14 = r2(computeRsi(closes, 14));
  const roc10Pct =
    closes.length >= 11 && closes[closes.length - 11] > 0
      ? r2(((last - closes[closes.length - 11]) / closes[closes.length - 11]) * 100)
      : 0;
  const e12 = emaSeries(closes.slice(-80), 12);
  const e26 = emaSeries(closes.slice(-80), 26);
  const macdLine = e12.map((v, i) => v - (e26[i] ?? v));
  const macdSig = emaSeries(macdLine, 9);
  const macdHistPct = last > 0 && macdLine.length > 0 ? r4(((macdLine[macdLine.length - 1] - macdSig[macdSig.length - 1]) / last) * 100) : 0;
  const low14 = Math.min(...bars1h.slice(-14).map((b) => b.low));
  const high14 = Math.max(...bars1h.slice(-14).map((b) => b.high));
  const stochK = high14 > low14 ? r2(((last - low14) / (high14 - low14)) * 100) : 50;
  const prevRoc =
    closes.length >= 14 && closes[closes.length - 14] > 0
      ? ((closes[closes.length - 4] - closes[closes.length - 14]) / closes[closes.length - 14]) * 100
      : roc10Pct;
  const acceleration = r2(roc10Pct - prevRoc);

  // Volatility indicators (ATR, Parkinson, Garman-Klass, BB-KC squeeze)
  let trSum = 0;
  let parkSum = 0;
  let gkSum = 0;
  const vStart = Math.max(1, bars1h.length - 20);
  let vCount = 0;
  for (let i = vStart; i < bars1h.length; i++) {
    const b = bars1h[i];
    const pc = bars1h[i - 1].close;
    trSum += Math.max(b.high - b.low, Math.abs(b.high - pc), Math.abs(b.low - pc));
    if (b.high > 0 && b.low > 0 && b.open > 0 && b.close > 0) {
      const hl = Math.log(b.high / b.low);
      const co = Math.log(b.close / b.open);
      parkSum += (hl * hl) / (4 * Math.LN2);
      gkSum += Math.max(0, 0.5 * hl * hl - (2 * Math.LN2 - 1) * co * co);
      vCount++;
    }
  }
  const atr = vCount > 0 ? trSum / vCount : last * 0.015;
  const atrPct = last > 0 ? r2((atr / last) * 100) : 1.5;
  const parkinsonVolPct = vCount > 0 ? r2(Math.sqrt(parkSum / vCount) * 100) : atrPct;
  const garmanKlassVolPct = vCount > 0 ? r2(Math.sqrt(gkSum / vCount) * 100) : atrPct;

  const bbSlice = closes.slice(-20);
  const bbMean = bbSlice.reduce((s, v) => s + v, 0) / Math.max(1, bbSlice.length);
  const bbStd = Math.sqrt(bbSlice.reduce((s, v) => s + (v - bbMean) ** 2, 0) / Math.max(1, bbSlice.length));
  const bbWidthPct = bbMean > 0 ? r2(((4 * bbStd) / bbMean) * 100) : 0;
  const kcWidth = 3 * atr;
  const squeezeActive = 4 * bbStd < kcWidth && bbSlice.length >= 20;

  let volRegime: AatAdvancedMarketContext["volatility"]["volRegime"] = "NORMAL";
  if (atrPct >= 3.2) volRegime = "HIGH";
  else if (structure.rangeCompressionRatio >= 1.35) volRegime = "EXPANDING";
  else if (squeezeActive || atrPct <= 0.7) volRegime = "LOW";

  // Volume indicators (VWAP, OBV slope, MFI, OHLCV Volume Profile)
  const v24 = bars1h.slice(-24);
  let pvSum = 0;
  let volSum = 0;
  for (const b of v24) {
    const tp = (b.high + b.low + b.close) / 3;
    pvSum += tp * b.volume;
    volSum += b.volume;
  }
  const vwap24h = volSum > 0 ? r2(pvSum / volSum) : r2(last);
  const avgVolPrev = bars1h.slice(-25, -1).reduce((s, b) => s + b.volume, 0) / Math.max(1, Math.min(24, bars1h.length - 1));
  const relativeVolume = avgVolPrev > 0 ? r2((bars1h[bars1h.length - 1]?.volume ?? 0) / avgVolPrev) : 1;

  let obv = 0;
  const obvArr: number[] = [];
  for (let i = Math.max(1, bars1h.length - 20); i < bars1h.length; i++) {
    if (bars1h[i].close > bars1h[i - 1].close) obv += bars1h[i].volume;
    else if (bars1h[i].close < bars1h[i - 1].close) obv -= bars1h[i].volume;
    obvArr.push(obv);
  }
  const obvSlope = obvArr.length >= 2 && avgVolPrev > 0 ? r2((obvArr[obvArr.length - 1] - obvArr[0]) / (avgVolPrev * 10)) : 0;

  let posMf = 0;
  let negMf = 0;
  for (let i = Math.max(1, bars1h.length - 14); i < bars1h.length; i++) {
    const tpCur = (bars1h[i].high + bars1h[i].low + bars1h[i].close) / 3;
    const tpPrev = (bars1h[i - 1].high + bars1h[i - 1].low + bars1h[i - 1].close) / 3;
    const mf = tpCur * bars1h[i].volume;
    if (tpCur >= tpPrev) posMf += mf;
    else negMf += mf;
  }
  const mfi14 = negMf <= 1e-9 ? 100 : r2(100 - 100 / (1 + posMf / negMf));

  const vp = estimateVolumeProfile(bars1h, 18);

  // Multi-timeframe causal alignment (1d -> 4h -> 1h -> 15m)
  const bars4h = aggregateCompletedBars(bars1h, 4 * 3600);
  const bars1d = aggregateCompletedBars(bars1h, 24 * 3600);
  const macro1d = classifyTfTrend(bars1d);
  const trend4h = classifyTfTrend(bars4h);
  const setup1h = trendDir;
  const entry15m = params.bars15m && params.bars15m.length >= 20 ? classifyTfTrend(params.bars15m) : setup1h;
  const mapDir = (d: "BULL" | "BEAR" | "NEUTRAL") => (d === "BULL" ? 1 : d === "BEAR" ? -1 : 0);
  const alignmentScore = r2(0.35 * mapDir(macro1d) + 0.30 * mapDir(trend4h) + 0.20 * mapDir(setup1h) + 0.15 * mapDir(entry15m));
  const conflicting =
    (macro1d === "BULL" && setup1h === "BEAR") ||
    (macro1d === "BEAR" && setup1h === "BULL") ||
    (trend4h === "BULL" && setup1h === "BEAR") ||
    (trend4h === "BEAR" && setup1h === "BULL");
  const confidencePenalty = conflicting ? 0.15 : 0;

  // 11-state detailed regime classifier
  let detailedRegime: AatDetailedRegime = "SIDEWAYS_RANGE";
  let coarseRegime: AatMarketRegime = "SIDEWAYS_RANGE";
  let regimeConfidence = 0.6;
  let regimeRiskFactor = 0.85;

  if (atrPct >= 5.0 || relativeVolume >= 4.0) {
    detailedRegime = "ABNORMAL_MARKET_CONDITIONS";
    coarseRegime = "HIGH_VOLATILITY";
    regimeConfidence = 0.75;
    regimeRiskFactor = 0.35;
  } else if (atrPct >= 3.2) {
    detailedRegime = "HIGH_VOLATILITY";
    coarseRegime = "HIGH_VOLATILITY";
    regimeConfidence = 0.72;
    regimeRiskFactor = 0.5;
  } else if (squeezeActive) {
    detailedRegime = "VOLATILITY_CONTRACTION";
    coarseRegime = "LOW_VOLATILITY_SQUEEZE";
    regimeConfidence = 0.68;
    regimeRiskFactor = 0.8;
  } else if (structure.rangeCompressionRatio >= 1.4) {
    detailedRegime = "VOLATILITY_EXPANSION";
    coarseRegime = "HIGH_VOLATILITY";
    regimeConfidence = 0.65;
    regimeRiskFactor = 0.65;
  } else if (trendDir === "BULL" && adx >= 25) {
    detailedRegime = "STRONG_BULL_TREND";
    coarseRegime = "TRENDING_BULL";
    regimeConfidence = 0.78;
    regimeRiskFactor = 1.0;
  } else if (trendDir === "BULL") {
    detailedRegime = "WEAK_BULL_TREND";
    coarseRegime = "TRENDING_BULL";
    regimeConfidence = 0.58;
    regimeRiskFactor = 0.85;
  } else if (trendDir === "BEAR" && adx >= 25) {
    detailedRegime = "STRONG_BEAR_TREND";
    coarseRegime = "TRENDING_BEAR";
    regimeConfidence = 0.78;
    regimeRiskFactor = 0.55;
  } else if (trendDir === "BEAR") {
    detailedRegime = "WEAK_BEAR_TREND";
    coarseRegime = "TRENDING_BEAR";
    regimeConfidence = 0.58;
    regimeRiskFactor = 0.65;
  } else if (conflicting) {
    detailedRegime = "UNCERTAIN_TRANSITION";
    coarseRegime = "SIDEWAYS_RANGE";
    regimeConfidence = 0.4;
    regimeRiskFactor = 0.55;
  } else if (atrPct <= 0.75) {
    detailedRegime = "LOW_VOLATILITY";
    coarseRegime = "LOW_VOLATILITY_SQUEEZE";
    regimeConfidence = 0.65;
    regimeRiskFactor = 0.85;
  }

  return {
    symbol,
    observedAtUtc: new Date(nowMs).toISOString(),
    lastPrice: r2(last),
    structure,
    mtf: {
      symbol,
      macro1d,
      trend4h,
      setup1h,
      entry15m,
      alignmentScore,
      conflicting,
      confidencePenalty,
      note: conflicting
        ? `Timeframe conflict (1d=${macro1d}, 4h=${trend4h}, 1h=${setup1h}); confidence penalized -${Math.round(confidencePenalty * 100)}%.`
        : `Aligned MTF context (1d=${macro1d}, 4h=${trend4h}, 1h=${setup1h}, score ${alignmentScore.toFixed(2)}).`,
    },
    trend: {
      ema20: r2(ema20),
      ema50: r2(ema50),
      ema100: r2(ema100),
      ema200: r2(ema200),
      adx14: adx,
      plusDi,
      minusDi,
      direction: trendDir,
      maturityPct,
    },
    momentum: {
      rsi14,
      roc10Pct,
      macdHistPct,
      stochK,
      acceleration,
    },
    volatility: {
      atrPct,
      parkinsonVolPct,
      garmanKlassVolPct,
      bbWidthPct,
      squeezeActive,
      volRegime,
    },
    volume: {
      relativeVolume,
      obvSlope,
      mfi14,
      vwap24h,
      pocPriceApprox: vp.poc,
      vahPriceApprox: vp.vah,
      valPriceApprox: vp.val,
      volumeProfileNote: "OHLCV-derived approximation (not true exchange order book).",
    },
    detailedRegime,
    coarseRegime,
    regimeConfidence,
    regimeRiskFactor,
    orderBook: params.orderBook ?? null,
  };
}
