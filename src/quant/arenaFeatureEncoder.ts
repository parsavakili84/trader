/**
 * Causal 8x40 Real-Market Feature & Account-Psychology Sequence Encoder.
 *
 * Strictly zero look-ahead:
 * - Uses only closed real OHLCV candles up to index `i`.
 * - Encodes market structure (BOS/CHoCH, OB/FVG distance, POC/VA), momentum, volatility,
 *   real microstructure (Funding/Taker ratio or DXY/US10Y), session timing, and
 *   live portfolio psychology (cash ratio, margin usage, drawdown, streak/position).
 */

import { computeAllIndicators } from "./indicators";
import { detectConfirmedFractalPivots, detectStructureEvents, detectZones, computeVolumeProfile } from "./structure";
import { classifyRegimesWithHysteresis } from "./regime";
import { classifyAssetClass } from "./multiAssetQuant";
import { ARENA_FEATURE_DIM, ARENA_SEQ_LEN } from "./arenaNeuralNet";
import type { ArenaMicroContext, ArenaSessionName } from "./arenaTypes";
import type {
  IndicatorSeries,
  MarketRegime,
  OhlcBar,
  PriceZone,
  StructureEvent,
  VolumeProfile,
} from "./types";

function clamp(v: number, min: number, max: number): number {
  if (!Number.isFinite(v)) return 0;
  return v < min ? min : v > max ? max : v;
}

export function classifyMarketSession(barTimeSec: number, symbol: string): ArenaSessionName {
  const d = new Date(barTimeSec * 1000);
  const day = d.getUTCDay();
  const hour = d.getUTCHours();
  const assetClass = classifyAssetClass(symbol);

  const isWeekend = day === 6 || (day === 5 && hour >= 22) || (day === 0 && hour < 22);
  if (isWeekend && (assetClass === "CRYPTO" || symbol.startsWith("PAXG") || symbol.startsWith("XAUT"))) {
    return "WEEKEND_CRYPTO";
  }
  if (hour >= 13 && hour < 16) return "OVERLAP";
  if (hour >= 7 && hour < 13) return "LONDON";
  if (hour >= 16 && hour < 21) return "NEW_YORK";
  return "ASIA";
}

function sessionPriorityScore(session: ArenaSessionName): number {
  switch (session) {
    case "OVERLAP":
      return 1.0;
    case "LONDON":
      return 0.72;
    case "NEW_YORK":
      return 0.65;
    case "WEEKEND_CRYPTO":
      return 0.15;
    case "ASIA":
    default:
      return -0.25;
  }
}

export interface PreparedMarketSeries {
  symbol: string;
  bars: OhlcBar[];
  indicators: IndicatorSeries;
  structureEvents: StructureEvent[];
  zones: PriceZone[];
  /** Latest-bar volume profile (used only for idx === bars.length - 1 or UI display). */
  volumeProfile: VolumeProfile;
  /** Memoized strictly causal volume profiles keyed by bar index. */
  causalVolumeProfiles?: Map<number, VolumeProfile>;
  regimeSeries: MarketRegime[];
  currentRegime: MarketRegime;
  lowLiqChop: boolean;
  atrZScore: number;
  micro?: ArenaMicroContext;
}

export function prepareRealMarketSeries(
  symbol: string,
  bars: OhlcBar[],
  micro?: ArenaMicroContext
): PreparedMarketSeries {
  const indicators = computeAllIndicators(bars);
  const pivots = detectConfirmedFractalPivots(bars, 3, 3);
  const structureEvents = detectStructureEvents(bars, pivots);
  const zones = detectZones(bars, indicators, structureEvents);
  const volumeProfile = computeVolumeProfile(bars.slice(-160), 28);
  const regime = classifyRegimesWithHysteresis(bars, indicators, 2);
  return {
    symbol,
    bars,
    indicators,
    structureEvents,
    zones,
    volumeProfile,
    causalVolumeProfiles: new Map<number, VolumeProfile>(),
    regimeSeries: regime.series,
    currentRegime: regime.current,
    lowLiqChop: regime.lowLiqChop,
    atrZScore: regime.atrZScore,
    micro,
  };
}

export interface AccountPsychologyContext {
  cashRatio: number; // cash / equity (0..1+)
  marginUtilRatio: number; // marginUsed / equity (0..1)
  drawdownRatio: number; // (peak - equity) / peak (0..1)
  openPosSigned: number; // +1 long, -1 short, 0 flat on this symbol
  consecutiveLosses: number;
  unrealizedR: number;
}

/**
 * Encodes a single closed bar `idx` into the 40-dimensional normalized feature vector.
 * Strictly causal: never observes any bar with index > idx.
 */
export function encodeSingleBarFeatures(
  prep: PreparedMarketSeries,
  idx: number,
  account: AccountPsychologyContext
): number[] {
  const { bars, indicators, structureEvents, zones, regimeSeries, micro, symbol } = prep;
  const b = bars[idx];
  const out = new Array<number>(ARENA_FEATURE_DIM).fill(0);
  if (!b || b.close <= 0) return out;

  const price = b.close;
  const atr = Math.max(price * 0.0008, indicators.atr14[idx] ?? price * 0.005);
  const safeRet = (lookback: number): number => {
    const prev = bars[Math.max(0, idx - lookback)]?.close ?? price;
    return prev > 0 ? clamp((Math.log(price / prev) * 100) / 3.0, -4, 4) : 0;
  };

  // 0..3: Multi-horizon log returns
  out[0] = safeRet(1);
  out[1] = safeRet(3);
  out[2] = safeRet(8);
  out[3] = safeRet(24);

  // 4..6: Trend EMAs normalized by ATR
  const e20 = indicators.ema20[idx] ?? price;
  const e50 = indicators.ema50[idx] ?? price;
  const e200 = indicators.ema200[idx] ?? e50;
  out[4] = clamp((e20 - e50) / (atr * 2.5), -3, 3);
  out[5] = clamp((e50 - e200) / (atr * 4.0), -3, 3);
  out[6] = clamp((price - e20) / (atr * 2.5), -3, 3);

  // 7..9: Momentum (RSI, RSI slope, MACD-proxy = EMA12-EMA26 / ATR)
  const rsi = indicators.rsi14[idx] ?? 50;
  const rsiPrev = indicators.rsi14[Math.max(0, idx - 3)] ?? rsi;
  out[7] = clamp((rsi - 50) / 25, -2.5, 2.5);
  out[8] = clamp((rsi - rsiPrev) / 15, -2.5, 2.5);
  const macdProxy = (e20 - e50) / Math.max(atr, 1e-6) - ( (indicators.ema20[Math.max(0, idx - 5)] ?? e20) - (indicators.ema50[Math.max(0, idx - 5)] ?? e50) ) / Math.max(atr, 1e-6);
  out[9] = clamp(macdProxy * 1.6, -3, 3);

  // 10..11: ADX & DI balance
  const adx = indicators.adx14[idx] ?? 20;
  const pDi = indicators.plusDi[idx] ?? 20;
  const mDi = indicators.minusDi[idx] ?? 20;
  out[10] = clamp((adx - 22) / 18, -2, 3);
  out[11] = clamp((pDi - mDi) / 30, -2.5, 2.5);

  // 12..13: Bollinger %B & Keltner Squeeze
  const bbU = indicators.bbUpper[idx];
  const bbL = indicators.bbLower[idx];
  const kcU = indicators.keltnerUpper[idx];
  const kcL = indicators.keltnerLower[idx];
  if (bbU !== null && bbL !== null && bbU > bbL) {
    out[12] = clamp(((price - bbL) / (bbU - bbL) - 0.5) * 2.2, -3, 3);
  }
  out[13] =
    bbU !== null && bbL !== null && kcU !== null && kcL !== null && bbU < kcU && bbL > kcL
      ? 1.0
      : -0.25;

  // 14..16: Candle anatomy (body, upper wick, lower wick ratios)
  const range = Math.max(1e-8, b.high - b.low);
  out[14] = clamp((b.close - b.open) / range, -1, 1);
  out[15] = clamp((b.high - Math.max(b.open, b.close)) / range, 0, 1);
  out[16] = clamp((Math.min(b.open, b.close) - b.low) / range, 0, 1);

  // 17: Relative Volume
  out[17] = clamp((indicators.rvol20[idx] ?? 1) - 1, -1.5, 4);

  // 18: Causal Structure Bias (latest BOS / CHoCH with index <= idx)
  let structBias = 0;
  let lastEv: StructureEvent | null = null;
  for (let k = structureEvents.length - 1; k >= 0; k--) {
    if (structureEvents[k].index <= idx) {
      lastEv = structureEvents[k];
      break;
    }
  }
  if (lastEv) {
    const age = Math.max(0, idx - lastEv.index);
    const decay = Math.exp(-age / 24);
    const mag = lastEv.type === "CHoCH" ? 1.2 : 0.85;
    structBias = (lastEv.direction === "BULLISH" ? 1 : -1) * mag * decay;
  }
  out[18] = clamp(structBias, -1.5, 1.5);

  // 19..20: Distance to nearest active Order Block & FVG (ATR normalized)
  let nearestOb = 0;
  let nearestObAbs = Infinity;
  let nearestFvg = 0;
  let nearestFvgAbs = Infinity;
  for (let k = zones.length - 1; k >= 0; k--) {
    const z = zones[k];
    if (z.startIndex > idx) continue;
    if (z.mitigated && z.mitigatedAtIndex !== null && z.mitigatedAtIndex <= idx) continue;
    const mid = (z.top + z.bottom) * 0.5;
    const distAtr = clamp((price - mid) / Math.max(atr, 1e-6), -6, 6);
    const absD = Math.abs(distAtr);
    if (z.kind === "ORDER_BLOCK" && absD < nearestObAbs) {
      nearestObAbs = absD;
      nearestOb = distAtr / 4;
    } else if (z.kind === "FVG" && absD < nearestFvgAbs) {
      nearestFvgAbs = absD;
      nearestFvg = distAtr / 4;
    }
  }
  out[19] = clamp(nearestOb, -2, 2);
  out[20] = clamp(nearestFvg, -2, 2);

  // 21..22: Strictly causal Volume Profile POC distance & VAH/VAL position (computed ONLY from bars[max(0, idx-159)..idx])
  let causalVp: VolumeProfile;
  if (idx === bars.length - 1) {
    causalVp = prep.volumeProfile;
  } else {
    const cached = prep.causalVolumeProfiles?.get(idx);
    if (cached) {
      causalVp = cached;
    } else {
      const vpStart = Math.max(0, idx - 159);
      causalVp = computeVolumeProfile(bars.slice(vpStart, idx + 1), 28);
      prep.causalVolumeProfiles?.set(idx, causalVp);
    }
  }
  out[21] = clamp((price - causalVp.poc) / (atr * 3), -3, 3);
  const vaSpan = Math.max(atr * 0.5, causalVp.vah - causalVp.val);
  out[22] = clamp(((price - causalVp.val) / vaSpan - 0.5) * 2, -2.5, 2.5);

  // 23: Causal Liquidity Sweep flag (swept trailing 16-bar extreme and closed back inside)
  let sweep = 0;
  if (idx >= 16) {
    let hi16 = -Infinity;
    let lo16 = Infinity;
    for (let k = idx - 16; k < idx; k++) {
      if (bars[k].high > hi16) hi16 = bars[k].high;
      if (bars[k].low < lo16) lo16 = bars[k].low;
    }
    if (b.high > hi16 && b.close < hi16) sweep = -1.0; // Bearish buy-side sweep
    else if (b.low < lo16 && b.close > lo16) sweep = 1.0; // Bullish sell-side sweep
  }
  out[23] = sweep;

  // 24..25: ATR volatility Z-score & realized vol ratio (10/40)
  const atrPctSeries: number[] = [];
  for (let k = Math.max(0, idx - 39); k <= idx; k++) {
    const a = indicators.atr14[k];
    if (a !== null && bars[k].close > 0) atrPctSeries.push(a / bars[k].close);
  }
  if (atrPctSeries.length >= 6) {
    const meanA = atrPctSeries.reduce((s, v) => s + v, 0) / atrPctSeries.length;
    const varA = atrPctSeries.reduce((s, v) => s + (v - meanA) ** 2, 0) / atrPctSeries.length;
    const stdA = Math.sqrt(varA);
    out[24] = stdA > 1e-8 ? clamp((atrPctSeries[atrPctSeries.length - 1] - meanA) / stdA, -3, 3) : 0;
    const recent10 = atrPctSeries.slice(-10);
    const mean10 = recent10.reduce((s, v) => s + v, 0) / recent10.length;
    out[25] = meanA > 1e-8 ? clamp(mean10 / meanA - 1, -1.5, 2.5) : 0;
  }

  // 26..27: Real Microstructure / Macro Impulse
  const assetClass = classifyAssetClass(symbol);
  if (assetClass === "CRYPTO") {
    const fund = micro?.fundingRate8hPct;
    const ratio = micro?.takerBuySellRatio;
    out[26] = typeof fund === "number" && Number.isFinite(fund) ? clamp(fund / 0.05, -3, 3) : 0;
    out[27] = typeof ratio === "number" && Number.isFinite(ratio) ? clamp((ratio - 1) * 2.5, -3, 3) : 0;
  } else {
    const dxy = micro?.dxyChangePct;
    const yld = micro?.us10yChangePct;
    out[26] = typeof dxy === "number" && Number.isFinite(dxy) ? clamp(-dxy / 0.6, -3, 3) : 0;
    out[27] = typeof yld === "number" && Number.isFinite(yld) ? clamp(-yld / 1.5, -3, 3) : 0;
  }

  // 28..31: One-hot Market Regime
  const reg = regimeSeries[idx] ?? "RANGING";
  out[28] = reg === "TRENDING_BULL" ? 1 : 0;
  out[29] = reg === "TRENDING_BEAR" ? 1 : 0;
  out[30] = reg === "RANGING" || reg === "SQUEEZE" ? 1 : 0;
  out[31] = reg === "HIGH_VOL_SHOCK" ? 1 : 0;

  // 32..34: Cyclical Session Timing (UTC Hour sin/cos + priority)
  const d = new Date(b.time * 1000);
  const hourFloat = d.getUTCHours() + d.getUTCMinutes() / 60;
  out[32] = Math.sin((2 * Math.PI * hourFloat) / 24);
  out[33] = Math.cos((2 * Math.PI * hourFloat) / 24);
  out[34] = sessionPriorityScore(classifyMarketSession(b.time, symbol));

  // 35: Asset Class normalized tag
  out[35] = assetClass === "GOLD" ? 1.0 : assetClass === "CRYPTO" ? 0.0 : -1.0;

  // 36..39: Live Account Psychology & Risk State
  out[36] = clamp(account.cashRatio, 0, 1.5);
  out[37] = clamp(account.marginUtilRatio, 0, 1.5);
  out[38] = clamp(account.drawdownRatio * 2.0, 0, 2.0);
  out[39] = clamp(
    account.openPosSigned * 0.5 +
      clamp(account.unrealizedR * 0.2, -0.5, 0.5) -
      Math.min(5, account.consecutiveLosses) * 0.12,
    -1.5,
    1.5
  );

  return out;
}

/**
 * Builds the flattened 8x40 sequence tensor (length 320) ending strictly at closed bar `endIdx`.
 */
export function buildArenaSequenceTensor(
  prep: PreparedMarketSeries,
  endIdx: number,
  account: AccountPsychologyContext
): Float32Array {
  const tensor = new Float32Array(ARENA_SEQ_LEN * ARENA_FEATURE_DIM);
  for (let t = 0; t < ARENA_SEQ_LEN; t++) {
    const barIdx = Math.max(0, Math.min(prep.bars.length - 1, endIdx - (ARENA_SEQ_LEN - 1 - t)));
    const row = encodeSingleBarFeatures(prep, barIdx, account);
    const offset = t * ARENA_FEATURE_DIM;
    for (let f = 0; f < ARENA_FEATURE_DIM; f++) {
      tensor[offset + f] = row[f];
    }
  }
  return tensor;
}
