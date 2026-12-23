/**
 * Deterministic multi-regime synthetic OHLCV dataset generator.
 * Used automatically whenever direct Binance / Bybit public REST endpoints
 * are unreachable (offline inside Electron, CORS, or geo-restriction) or
 * when the user toggles Demo mode.
 */

import type { OhlcBar, Timeframe } from "./types";

export const TIMEFRAME_MS: Record<Timeframe, number> = {
  "5m": 5 * 60 * 1000,
  "15m": 15 * 60 * 1000,
  "1h": 60 * 60 * 1000,
  "4h": 4 * 60 * 60 * 1000,
  "1d": 24 * 60 * 60 * 1000,
};

function hashString(str: string): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function basePriceForSymbol(symbol: string): number {
  const s = symbol.toUpperCase();
  if (s === "XAUUSD" || s === "GOLD" || s.startsWith("PAXG") || s.startsWith("XAUT")) return 3580;
  if (s === "XAGUSD" || s === "SILVER") return 38.5;
  if (s === "EURUSD") return 1.0845;
  if (s === "GBPUSD") return 1.2715;
  if (s === "AUDUSD") return 0.654;
  if (s === "NZDUSD") return 0.598;
  if (s === "USDCHF") return 0.884;
  if (s === "USDCAD") return 1.389;
  if (s === "USDJPY") return 152.4;
  if (s === "EURJPY") return 165.3;
  if (s === "GBPJPY") return 193.8;
  if (s.startsWith("BTC")) return 92400;
  if (s.startsWith("ETH")) return 3340;
  if (s.startsWith("SOL")) return 212;
  if (s.startsWith("BNB")) return 645;
  if (s.startsWith("XRP")) return 2.38;
  if (s.startsWith("AVAX")) return 42.5;
  if (s.startsWith("LINK")) return 24.8;
  const h = hashString(s) % 450;
  return 18 + h;
}

export function roundPrice(val: number, reference: number): number {
  const decimals = reference >= 1000 ? 2 : reference >= 10 ? 3 : 5;
  const factor = Math.pow(10, decimals);
  return Math.round(val * factor) / factor;
}

export function generateMultiRegimeSyntheticBars(
  symbol: string,
  timeframe: Timeframe,
  count = 260,
  nowMs = Date.now()
): OhlcBar[] {
  const stepMs = TIMEFRAME_MS[timeframe];
  // Align strictly to the last CLOSED bar boundary
  const latestCloseMs = Math.floor(nowMs / stepMs) * stepMs;
  const firstOpenMs = latestCloseMs - count * stepMs;

  const upperSym = symbol.toUpperCase();
  const seed = hashString(`${upperSym}:${timeframe}:v2`);
  const rand = mulberry32(seed);

  const anchor = basePriceForSymbol(upperSym);
  const isForexSpot = /^(EUR|GBP|AUD|NZD|USD|CHF|CAD|JPY){2}$/.test(upperSym) && upperSym !== "XAUUSD" && upperSym !== "XAGUSD";
  let price = isForexSpot ? anchor * 0.992 : anchor * 0.94;
  const rawBaseVolPct =
    timeframe === "5m"
      ? 0.0022
      : timeframe === "15m"
        ? 0.0036
        : timeframe === "1h"
          ? 0.0065
          : timeframe === "4h"
            ? 0.0115
            : 0.021;
  const baseVolPct = isForexSpot ? rawBaseVolPct * 0.34 : rawBaseVolPct;

  const bars: OhlcBar[] = [];

  for (let i = 0; i < count; i++) {
    const openMs = firstOpenMs + i * stepMs;
    const closeMs = openMs + stepMs;

    // Cycle across realistic market regimes so every research diagnostic is populated
    const progress = i / count;
    let drift = 0;
    let volMult = 1.0;
    let volFactor = 1.0;

    if (progress < 0.24) {
      // Phase 1: RANGING + occasional low-liquidity chop
      drift = Math.sin(i * 0.35) * baseVolPct * 0.35;
      volMult = 0.72;
      volFactor = 0.75;
    } else if (progress < 0.34) {
      // Phase 2: SQUEEZE (volatility contraction)
      drift = 0.0002;
      volMult = 0.38;
      volFactor = 0.62;
    } else if (progress < 0.58) {
      // Phase 3: TRENDING_BULL breakout + pullbacks
      const pullback = i % 11 === 0 || i % 11 === 1 ? -0.9 : 0.65;
      drift = baseVolPct * 0.52 * pullback;
      volMult = 1.15;
      volFactor = 1.38;
    } else if (progress < 0.66) {
      // Phase 4: HIGH_VOL_SHOCK blow-off / liquidation sweep
      drift = (i % 2 === 0 ? 1 : -1.25) * baseVolPct * 1.15;
      volMult = 2.05;
      volFactor = 2.35;
    } else if (progress < 0.84) {
      // Phase 5: TRENDING_BEAR controlled markdown
      const bounce = i % 9 === 0 ? 0.8 : -0.58;
      drift = baseVolPct * 0.48 * bounce;
      volMult = 1.08;
      volFactor = 1.25;
    } else {
      // Phase 6: Recent bullish recovery + structure break (gives active live setup)
      const pull = i % 8 === 0 ? -0.6 : 0.68;
      drift = baseVolPct * 0.5 * pull;
      volMult = 0.98;
      volFactor = 1.32;
    }

    const noise = (rand() - 0.5) * 2 * baseVolPct * volMult;
    const pctMove = drift + noise;

    const open = roundPrice(price, anchor);
    const close = roundPrice(Math.max(anchor * 0.45, open * (1 + pctMove)), anchor);
    const bodyMax = Math.max(open, close);
    const bodyMin = Math.min(open, close);
    const wickScale = open * baseVolPct * volMult * (0.2 + rand() * 0.65);

    const high = roundPrice(bodyMax + wickScale * (0.4 + rand() * 0.7), anchor);
    const low = roundPrice(Math.max(anchor * 0.4, bodyMin - wickScale * (0.4 + rand() * 0.7)), anchor);

    const baseVolume = anchor >= 1000 ? 640 : anchor >= 100 ? 14500 : 120000;
    const volume = Math.round(baseVolume * volFactor * (0.65 + rand() * 0.95));

    bars.push({
      time: Math.floor(openMs / 1000),
      closeTime: closeMs,
      open,
      high,
      low,
      close,
      volume,
    });

    price = close;
  }

  return bars;
}
