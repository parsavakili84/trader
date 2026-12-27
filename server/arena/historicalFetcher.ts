/**
 * Real Multi-Year Historical Market Data Fetcher (Strictly Read-Only, ZERO Synthetic Data).
 *
 * Pulls genuine deep historical OHLCV bars for ONE isolated symbol at a time:
 * - Crypto (`*USDT`): Binance Spot paginated backwards via `endTime` (up to 4,000 closed bars),
 *   with Bybit Spot v5 paginated fallback.
 * - Gold (`XAUUSD`/`GOLD`) & Silver (`XAGUSD`): Yahoo Finance COMEX (`GC=F`/`SI=F`) multi-year
 *   history (`5y` for `1d`, `2y` for `1h`/aggregated `4h`), with `PAXGUSDT` Binance fallback for gold.
 * - Forex (`EURUSD`, `GBPUSD`, `USDJPY`, ...): Yahoo Finance multi-year (`5y` for `1d`, `2y` for `1h`/`4h`).
 */

import type { OhlcBar, Timeframe } from "../../src/quant/types";

const INTERVAL_MS: Record<Timeframe, number> = {
  "5m": 5 * 60_000,
  "15m": 15 * 60_000,
  "1h": 60 * 60_000,
  "4h": 4 * 60 * 60_000,
  "1d": 24 * 60 * 60_000,
};

const YAHOO_MULTIYEAR_MAP: Record<string, { ticker: string; label: string }> = {
  XAUUSD: { ticker: "GC=F", label: "COMEX Gold Futures (GC=F)" },
  GOLD: { ticker: "GC=F", label: "COMEX Gold Futures (GC=F)" },
  XAGUSD: { ticker: "SI=F", label: "COMEX Silver Futures (SI=F)" },
  EURUSD: { ticker: "EURUSD=X", label: "Forex Spot (EUR/USD)" },
  GBPUSD: { ticker: "GBPUSD=X", label: "Forex Spot (GBP/USD)" },
  USDJPY: { ticker: "USDJPY=X", label: "Forex Spot (USD/JPY)" },
  AUDUSD: { ticker: "AUDUSD=X", label: "Forex Spot (AUD/USD)" },
  USDCAD: { ticker: "USDCAD=X", label: "Forex Spot (USD/CAD)" },
  USDCHF: { ticker: "USDCHF=X", label: "Forex Spot (USD/CHF)" },
  NZDUSD: { ticker: "NZDUSD=X", label: "Forex Spot (NZD/USD)" },
  EURJPY: { ticker: "EURJPY=X", label: "Forex Spot (EUR/JPY)" },
  GBPJPY: { ticker: "GBPJPY=X", label: "Forex Spot (GBP/JPY)" },
};

export interface HistoricalFetchResult {
  symbol: string;
  timeframe: Timeframe;
  venueUsed: string;
  bars: OhlcBar[];
  fromIso: string;
  toIso: string;
  yearsCovered: number;
}

function dedupeSortClosed(bars: OhlcBar[]): OhlcBar[] {
  const nowMs = Date.now();
  const map = new Map<number, OhlcBar>();
  for (const b of bars) {
    if (
      !Number.isFinite(b.time) ||
      !Number.isFinite(b.open) ||
      !Number.isFinite(b.high) ||
      !Number.isFinite(b.low) ||
      !Number.isFinite(b.close) ||
      b.close <= 0
    ) {
      continue;
    }
    if (b.closeTime > nowMs + 5000) continue; // strictly causal: closed bars only
    map.set(b.time, {
      ...b,
      high: Math.max(b.high, b.open, b.close),
      low: Math.min(b.low, b.open, b.close),
      volume: Number.isFinite(b.volume) && b.volume >= 0 ? b.volume : 0,
    });
  }
  return Array.from(map.values()).sort((a, b) => a.time - b.time);
}

function aggregate4hBars(bars: OhlcBar[]): OhlcBar[] {
  const stepMs = INTERVAL_MS["4h"];
  const map = new Map<number, OhlcBar>();
  for (const b of bars) {
    const bucketOpenMs = Math.floor((b.time * 1000) / stepMs) * stepMs;
    const key = Math.floor(bucketOpenMs / 1000);
    const cur = map.get(key);
    if (!cur) {
      map.set(key, {
        time: key,
        closeTime: bucketOpenMs + stepMs,
        open: b.open,
        high: b.high,
        low: b.low,
        close: b.close,
        volume: b.volume,
      });
    } else {
      cur.high = Math.max(cur.high, b.high);
      cur.low = Math.min(cur.low, b.low);
      cur.close = b.close;
      cur.volume += b.volume;
    }
  }
  return Array.from(map.values()).sort((a, b) => a.time - b.time);
}

async function fetchJsonWithTimeout(url: string, timeoutMs = 5500): Promise<unknown> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: { "User-Agent": "Mozilla/5.0 (compatible; MarketRadarDeepTrainer/1.0)" },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

async function fetchBinanceMultiYear(
  symbol: string,
  tf: Timeframe,
  targetYears: number
): Promise<{ bars: OhlcBar[]; venueUsed: string }> {
  const hosts = ["https://data-api.binance.vision", "https://api.binance.com"];
  const cutoffSec = Math.floor((Date.now() - targetYears * 365.25 * 86_400_000) / 1000);
  const maxPages = tf === "1d" ? 3 : tf === "4h" ? 5 : 4; // Safe cap for Render latency & memory
  const maxBars = 4000;

  let lastErr = "Binance unreachable";
  for (const host of hosts) {
    try {
      const collected: OhlcBar[] = [];
      let endTimeMs: number | undefined;
      for (let page = 0; page < maxPages; page++) {
        const endParam = endTimeMs ? `&endTime=${endTimeMs}` : "";
        const url = `${host}/api/v3/klines?symbol=${encodeURIComponent(symbol)}&interval=${encodeURIComponent(tf)}&limit=1000${endParam}`;
        const raw = (await fetchJsonWithTimeout(url)) as unknown;
        if (!Array.isArray(raw) || raw.length === 0) break;

        let earliestMs = Infinity;
        for (const row of raw) {
          if (!Array.isArray(row) || row.length < 7) continue;
          const openMs = Number(row[0]);
          const closePrice = Number(row[4]);
          if (!Number.isFinite(openMs) || !Number.isFinite(closePrice) || closePrice <= 0) continue;
          if (openMs < earliestMs) earliestMs = openMs;
          collected.push({
            time: Math.floor(openMs / 1000),
            closeTime: Number(row[6]),
            open: Number(row[1]),
            high: Number(row[2]),
            low: Number(row[3]),
            close: closePrice,
            volume: Number(row[5]),
          });
        }

        if (!Number.isFinite(earliestMs) || raw.length < 200) break;
        if (Math.floor(earliestMs / 1000) <= cutoffSec) break;
        if (collected.length >= maxBars) break;
        endTimeMs = earliestMs - 1;
      }

      const closed = dedupeSortClosed(collected).slice(-maxBars);
      if (closed.length >= 120) {
        return { bars: closed, venueUsed: host.includes("vision") ? "Binance Vision (Multi-Year)" : "Binance Spot (Multi-Year)" };
      }
      lastErr = `Insufficient Binance bars for ${symbol} (${closed.length})`;
    } catch (err) {
      lastErr = err instanceof Error ? err.message : "Binance error";
    }
  }
  throw new Error(lastErr);
}

async function fetchBybitMultiYear(
  symbol: string,
  tf: Timeframe,
  targetYears: number
): Promise<{ bars: OhlcBar[]; venueUsed: string }> {
  const mapTf: Record<Timeframe, string> = { "5m": "5", "15m": "15", "1h": "60", "4h": "240", "1d": "D" };
  const stepMs = INTERVAL_MS[tf];
  const cutoffSec = Math.floor((Date.now() - targetYears * 365.25 * 86_400_000) / 1000);
  const maxPages = tf === "1d" ? 3 : 4;
  const collected: OhlcBar[] = [];
  let endMs: number | undefined;

  for (let page = 0; page < maxPages; page++) {
    const endParam = endMs ? `&end=${endMs}` : "";
    const url = `https://api.bybit.com/v5/market/kline?category=spot&symbol=${encodeURIComponent(symbol)}&interval=${mapTf[tf]}&limit=1000${endParam}`;
    const data = (await fetchJsonWithTimeout(url)) as { result?: { list?: unknown[] } };
    const list = data?.result?.list;
    if (!Array.isArray(list) || list.length === 0) break;

    let earliestMs = Infinity;
    for (const row of list) {
      if (!Array.isArray(row) || row.length < 6) continue;
      const openMs = Number(row[0]);
      const c = Number(row[4]);
      if (!Number.isFinite(openMs) || !Number.isFinite(c) || c <= 0) continue;
      if (openMs < earliestMs) earliestMs = openMs;
      collected.push({
        time: Math.floor(openMs / 1000),
        closeTime: openMs + stepMs,
        open: Number(row[1]),
        high: Number(row[2]),
        low: Number(row[3]),
        close: c,
        volume: Number(row[5]),
      });
    }

    if (!Number.isFinite(earliestMs) || list.length < 200) break;
    if (Math.floor(earliestMs / 1000) <= cutoffSec) break;
    endMs = earliestMs - 1;
  }

  const closed = dedupeSortClosed(collected).slice(-4000);
  if (closed.length < 120) {
    throw new Error(`Insufficient Bybit historical bars for ${symbol} (${closed.length}).`);
  }
  return { bars: closed, venueUsed: "Bybit Spot (Multi-Year)" };
}

async function fetchYahooMultiYear(
  symbol: string,
  tf: Timeframe,
  targetYears: number
): Promise<{ bars: OhlcBar[]; venueUsed: string }> {
  const info = YAHOO_MULTIYEAR_MAP[symbol];
  if (!info) throw new Error(`No Yahoo multi-year ticker mapped for ${symbol}.`);

  const yahooTf = tf === "4h" ? "1h" : tf;
  const clampedYears = Math.max(1, Math.min(5, Math.round(targetYears)));
  const range =
    tf === "1d"
      ? `${clampedYears}y`
      : tf === "15m" || tf === "5m"
        ? "60d"
        : "730d"; // Yahoo max for 1h (covers ~2 full years; aggregated to 4h when requested)

  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(info.ticker)}?interval=${encodeURIComponent(yahooTf)}&range=${encodeURIComponent(range)}`;
  const data = (await fetchJsonWithTimeout(url, 6500)) as {
    chart?: {
      result?: Array<{
        timestamp?: number[];
        indicators?: {
          quote?: Array<{
            open?: (number | null)[];
            high?: (number | null)[];
            low?: (number | null)[];
            close?: (number | null)[];
            volume?: (number | null)[];
          }>;
        };
      }>;
    };
  };

  const res = data?.chart?.result?.[0];
  const ts = res?.timestamp;
  const q = res?.indicators?.quote?.[0];
  if (!Array.isArray(ts) || !q) throw new Error(`Empty Yahoo history for ${info.ticker}.`);

  const stepMs = INTERVAL_MS[yahooTf];
  const rawBars: OhlcBar[] = [];
  for (let i = 0; i < ts.length; i++) {
    const o = q.open?.[i];
    const h = q.high?.[i];
    const l = q.low?.[i];
    const c = q.close?.[i];
    if (
      typeof o !== "number" ||
      typeof h !== "number" ||
      typeof l !== "number" ||
      typeof c !== "number" ||
      !Number.isFinite(c) ||
      c <= 0
    ) {
      continue;
    }
    const openSec = Number(ts[i]);
    const v = q.volume?.[i];
    rawBars.push({
      time: openSec,
      closeTime: openSec * 1000 + stepMs,
      open: o,
      high: h,
      low: l,
      close: c,
      volume: typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : 0,
    });
  }

  const aggregated = tf === "4h" ? aggregate4hBars(rawBars) : rawBars;
  const closed = dedupeSortClosed(aggregated).slice(-4000);
  if (closed.length < 120) {
    throw new Error(`Insufficient Yahoo historical bars for ${symbol} (${closed.length}).`);
  }
  return { bars: closed, venueUsed: `${info.label} · ${range}` };
}

/**
 * Fetches genuine multi-year closed historical bars for ONE isolated market symbol.
 * Throws clearly if no live exchange/vendor returned enough real bars (never fabricates data).
 */
export async function fetchMultiYearBars(
  rawSymbol: string,
  timeframe: Timeframe,
  targetYears = 3
): Promise<HistoricalFetchResult> {
  const symbol = String(rawSymbol || "XAUUSD").toUpperCase().replace(/[^A-Z0-9]/g, "");
  const tf: Timeframe = ["5m", "15m", "1h", "4h", "1d"].includes(timeframe) ? timeframe : "4h";
  const years = Math.max(1, Math.min(5, Number.isFinite(targetYears) ? targetYears : 3));

  let fetched: { bars: OhlcBar[]; venueUsed: string } | null = null;
  const errors: string[] = [];

  if (symbol in YAHOO_MULTIYEAR_MAP) {
    try {
      fetched = await fetchYahooMultiYear(symbol, tf, years);
    } catch (err) {
      errors.push(`Yahoo: ${err instanceof Error ? err.message : "failed"}`);
    }
    // Gold backup: 24/7 PAXGUSDT tokenized physical gold from Binance
    if (!fetched && (symbol === "XAUUSD" || symbol === "GOLD")) {
      try {
        const paxg = await fetchBinanceMultiYear("PAXGUSDT", tf, years);
        fetched = { bars: paxg.bars, venueUsed: `${paxg.venueUsed} [PAXG proxy]` };
      } catch (err) {
        errors.push(`PAXG fallback: ${err instanceof Error ? err.message : "failed"}`);
      }
    }
  } else {
    const pair = symbol.endsWith("USDT") ? symbol : `${symbol}USDT`;
    try {
      fetched = await fetchBinanceMultiYear(pair, tf, years);
    } catch (err) {
      errors.push(`Binance: ${err instanceof Error ? err.message : "failed"}`);
    }
    if (!fetched) {
      try {
        fetched = await fetchBybitMultiYear(pair, tf, years);
      } catch (err) {
        errors.push(`Bybit: ${err instanceof Error ? err.message : "failed"}`);
      }
    }
  }

  if (!fetched) {
    throw new Error(
      `Could not fetch real multi-year history for ${symbol} (${tf}): ${errors.join(" | ")}`
    );
  }

  const fromSec = fetched.bars[0].time;
  const toSec = fetched.bars[fetched.bars.length - 1].time;
  const yearsCovered = Math.round(Math.max(0.01, (toSec - fromSec) / (365.25 * 86_400)) * 100) / 100;

  return {
    symbol,
    timeframe: tf,
    venueUsed: fetched.venueUsed,
    bars: fetched.bars,
    fromIso: new Date(fromSec * 1000).toISOString().slice(0, 10),
    toIso: new Date(toSec * 1000).toISOString().slice(0, 10),
    yearsCovered,
  };
}
