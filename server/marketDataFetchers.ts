/**
 * Public Read-Only Market Data Fetchers & Bar Normalizers.
 *
 * Security boundaries:
 * - Proxies ONLY allowlisted public read-only exchange/market-data endpoints
 *   (Binance Vision/Spot, Bybit Spot, Yahoo Finance public chart API).
 * - Strict AbortController timeouts on every outbound HTTP request.
 */

import type { OhlcBar, Timeframe, Venue } from "../src/quant/types";

export type HistoricalInterval = "1d" | "4h" | "1h";

export const ALLOWED_VENUES = new Set<Venue>(["binance", "bybit"]);
export const ALLOWED_INTERVALS = new Set<Timeframe>(["5m", "15m", "1h", "4h", "1d"]);
export const ALLOWED_HIST_INTERVALS = new Set<HistoricalInterval>(["1d", "4h", "1h"]);
export const SYMBOL_REGEX = /^[A-Z0-9]{4,16}$/;

export const INTERVAL_MS: Record<Timeframe, number> = {
  "5m": 5 * 60_000,
  "15m": 15 * 60_000,
  "1h": 60 * 60_000,
  "4h": 4 * 60 * 60_000,
  "1d": 24 * 60 * 60_000,
};

const BYBIT_INTERVAL: Record<Timeframe, string> = {
  "5m": "5",
  "15m": "15",
  "1h": "60",
  "4h": "240",
  "1d": "D",
};

export const YAHOO_COMMODITY_MAP: Record<string, { ticker: string; label: string }> = {
  XAUUSD: { ticker: "GC=F", label: "COMEX Gold Public Feed (GC=F)" },
  GOLD: { ticker: "GC=F", label: "COMEX Gold Public Feed (GC=F)" },
  XAGUSD: { ticker: "SI=F", label: "COMEX Silver Public Feed (SI=F)" },
};

export const YAHOO_FOREX_MAP: Record<string, { ticker: string; label: string }> = {
  EURUSD: { ticker: "EURUSD=X", label: "Forex Spot Feed (EUR/USD)" },
  GBPUSD: { ticker: "GBPUSD=X", label: "Forex Spot Feed (GBP/USD)" },
  USDJPY: { ticker: "USDJPY=X", label: "Forex Spot Feed (USD/JPY)" },
  AUDUSD: { ticker: "AUDUSD=X", label: "Forex Spot Feed (AUD/USD)" },
  USDCAD: { ticker: "USDCAD=X", label: "Forex Spot Feed (USD/CAD)" },
  USDCHF: { ticker: "USDCHF=X", label: "Forex Spot Feed (USD/CHF)" },
  NZDUSD: { ticker: "NZDUSD=X", label: "Forex Spot Feed (NZD/USD)" },
  EURJPY: { ticker: "EURJPY=X", label: "Forex Spot Feed (EUR/JPY)" },
  GBPJPY: { ticker: "GBPJPY=X", label: "Forex Spot Feed (GBP/JPY)" },
};

export const YAHOO_MARKET_MAP: Record<string, { ticker: string; label: string }> = {
  ...YAHOO_COMMODITY_MAP,
  ...YAHOO_FOREX_MAP,
};

export async function fetchJsonWithTimeout(
  url: string,
  timeoutMs = 4500,
  userAgent = "MarketRadarReadOnly/1.0"
): Promise<unknown> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: { "User-Agent": userAgent },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchTextWithTimeout(
  url: string,
  timeoutMs = 4000,
  userAgent = "Mozilla/5.0 (compatible; MarketRadarReadOnly/1.0)"
): Promise<string> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: { "User-Agent": userAgent },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.text();
  } finally {
    clearTimeout(timer);
  }
}

export function isForexWeekendUtc(nowMs: number = Date.now()): boolean {
  const d = new Date(nowMs);
  const day = d.getUTCDay(); // 0=Sun, 5=Fri, 6=Sat
  const hour = d.getUTCHours();
  if (day === 6) return true;
  if (day === 5 && hour >= 22) return true;
  if (day === 0 && hour < 22) return true;
  return false;
}

export function aggregateBars(bars: OhlcBar[], targetIntervalMs: number): OhlcBar[] {
  const buckets = new Map<number, OhlcBar>();
  for (const b of bars) {
    const bucketOpenMs = Math.floor((b.time * 1000) / targetIntervalMs) * targetIntervalMs;
    const bucketSec = Math.floor(bucketOpenMs / 1000);
    const existing = buckets.get(bucketSec);
    if (!existing) {
      buckets.set(bucketSec, {
        time: bucketSec,
        closeTime: bucketOpenMs + targetIntervalMs,
        open: b.open,
        high: b.high,
        low: b.low,
        close: b.close,
        volume: b.volume,
      });
    } else {
      existing.high = Math.max(existing.high, b.high);
      existing.low = Math.min(existing.low, b.low);
      existing.close = b.close;
      existing.volume += b.volume;
    }
  }
  return Array.from(buckets.values()).sort((a, b) => a.time - b.time);
}

export function deduplicateAndSortBars(bars: OhlcBar[]): OhlcBar[] {
  const byTime = new Map<number, OhlcBar>();
  for (const b of bars) {
    if (
      !Number.isFinite(b.time) ||
      !Number.isFinite(b.open) ||
      !Number.isFinite(b.high) ||
      !Number.isFinite(b.low) ||
      !Number.isFinite(b.close) ||
      b.open <= 0 ||
      b.close <= 0
    ) {
      continue;
    }
    byTime.set(b.time, {
      ...b,
      high: Math.max(b.high, b.open, b.close),
      low: Math.min(b.low, b.open, b.close),
      volume: Number.isFinite(b.volume) && b.volume >= 0 ? b.volume : 0,
    });
  }
  return Array.from(byTime.values()).sort((a, b) => a.time - b.time);
}

interface YahooChartPayload {
  chart?: {
    result?: Array<{
      timestamp?: number[];
      meta?: { regularMarketPrice?: number; chartPreviousClose?: number; previousClose?: number };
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
}

function parseYahooBars(data: YahooChartPayload, stepMs: number): OhlcBar[] {
  const result = data?.chart?.result?.[0];
  const ts = result?.timestamp;
  const q = result?.indicators?.quote?.[0];
  if (!Array.isArray(ts) || !q) return [];

  const stepSec = Math.max(60, Math.round(stepMs / 1000));
  const isIntraday = stepMs < INTERVAL_MS["1d"];
  const rawBars: OhlcBar[] = [];
  for (let i = 0; i < ts.length; i++) {
    const o = q.open?.[i];
    const h = q.high?.[i];
    const l = q.low?.[i];
    const c = q.close?.[i];
    const v = q.volume?.[i];
    if (
      typeof o !== "number" ||
      typeof h !== "number" ||
      typeof l !== "number" ||
      typeof c !== "number" ||
      !Number.isFinite(o) ||
      !Number.isFinite(h) ||
      !Number.isFinite(l) ||
      !Number.isFinite(c) ||
      o <= 0 ||
      c <= 0
    ) {
      continue;
    }
    const openSec = Number(ts[i]);
    const highVal = Math.max(h, o, c);
    const lowVal = Math.min(l, o, c);
    const volVal = typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : 0;

    // Yahoo Finance intraday feeds often append a trailing unaligned snapshot quote
    // (e.g. 13:04:59 right after 13:00:00 with volume 0). Merge it into the active bucket.
    const prev = rawBars[rawBars.length - 1];
    if (isIntraday && prev && openSec >= prev.time && openSec < prev.time + stepSec) {
      prev.high = Math.max(prev.high, highVal);
      prev.low = Math.min(prev.low, lowVal);
      prev.close = c;
      prev.volume += volVal;
      continue;
    }

    rawBars.push({
      time: openSec,
      closeTime: openSec * 1000 + stepMs,
      open: o,
      high: highVal,
      low: lowVal,
      close: c,
      volume: volVal,
    });
  }
  return rawBars;
}

export async function fetchPublicBinance(
  symbol: string,
  interval: Timeframe,
  limit: number
): Promise<OhlcBar[]> {
  const hosts = ["https://data-api.binance.vision", "https://api.binance.com"];
  let lastError = "Binance public API unreachable";

  for (const host of hosts) {
    try {
      const url = `${host}/api/v3/klines?symbol=${encodeURIComponent(symbol)}&interval=${encodeURIComponent(interval)}&limit=${limit}`;
      const raw = await fetchJsonWithTimeout(url, 4500);
      if (!Array.isArray(raw)) continue;

      const bars: OhlcBar[] = [];
      for (const row of raw) {
        if (!Array.isArray(row) || row.length < 7) continue;
        bars.push({
          time: Math.floor(Number(row[0]) / 1000),
          closeTime: Number(row[6]),
          open: Number(row[1]),
          high: Number(row[2]),
          low: Number(row[3]),
          close: Number(row[4]),
          volume: Number(row[5]),
        });
      }
      if (bars.length >= 60) return bars;
    } catch (err) {
      lastError = err instanceof Error ? `Binance ${err.message}` : "Network error";
    }
  }
  throw new Error(lastError);
}

export async function fetchPublicBybit(
  symbol: string,
  interval: Timeframe,
  limit: number
): Promise<OhlcBar[]> {
  const url = `https://api.bybit.com/v5/market/kline?category=spot&symbol=${encodeURIComponent(symbol)}&interval=${encodeURIComponent(BYBIT_INTERVAL[interval])}&limit=${limit}`;
  const data = (await fetchJsonWithTimeout(url, 4500)) as { result?: { list?: unknown[] } };
  const list = data?.result?.list;
  if (!Array.isArray(list)) throw new Error("Bybit empty kline payload");

  const stepMs = INTERVAL_MS[interval];
  const bars: OhlcBar[] = [];
  for (const row of list) {
    if (!Array.isArray(row) || row.length < 6) continue;
    const openMs = Number(row[0]);
    bars.push({
      time: Math.floor(openMs / 1000),
      closeTime: openMs + stepMs,
      open: Number(row[1]),
      high: Number(row[2]),
      low: Number(row[3]),
      close: Number(row[4]),
      volume: Number(row[5]),
    });
  }
  bars.sort((a, b) => a.time - b.time);
  if (bars.length < 60) throw new Error("Bybit returned fewer than 60 bars");
  return bars;
}

export async function fetchPublicYahooCommodity(
  symbol: string,
  interval: Timeframe,
  limit: number
): Promise<{ bars: OhlcBar[]; venueUsed: string }> {
  const mapped = YAHOO_MARKET_MAP[symbol];
  if (!mapped) throw new Error("Not a mapped commodity or forex symbol");

  const yahooInterval = interval === "4h" ? "1h" : interval;
  const rangeMap: Record<Timeframe, string> = {
    "5m": "5d",
    "15m": "1mo",
    "1h": "1mo",
    "4h": "3mo",
    "1d": "2y",
  };
  const range = rangeMap[interval];
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(mapped.ticker)}?interval=${encodeURIComponent(yahooInterval)}&range=${encodeURIComponent(range)}`;
  const data = (await fetchJsonWithTimeout(
    url,
    5000,
    "Mozilla/5.0 (compatible; MarketRadarReadOnly/1.0)"
  )) as YahooChartPayload;

  const stepMs = INTERVAL_MS[interval === "4h" ? "1h" : interval];
  const rawBars = parseYahooBars(data, stepMs);
  if (rawBars.length === 0) throw new Error("Empty Yahoo chart response");

  const finalBars = interval === "4h" ? aggregateBars(rawBars, INTERVAL_MS["4h"]) : rawBars;
  const sliced = finalBars.slice(-limit);
  if (sliced.length < 60) throw new Error("Insufficient COMEX Gold bars returned");
  return { bars: sliced, venueUsed: mapped.label };
}

export async function fetchHistoricalYahooCommodity(
  symbol: string,
  interval: HistoricalInterval,
  maxBars: number
): Promise<{ bars: OhlcBar[]; venueUsed: string }> {
  const mapped = YAHOO_MARKET_MAP[symbol];
  if (!mapped) throw new Error("Not a mapped commodity or forex symbol");

  const yahooInterval = interval === "4h" ? "1h" : interval;
  const range = interval === "1d" ? "max" : "2y";
  const nowSec = Math.floor(Date.now() / 1000);
  const queryStr =
    interval === "1d"
      ? `period1=967766400&period2=${nowSec}&interval=1d`
      : `interval=${encodeURIComponent(yahooInterval)}&range=${encodeURIComponent(range)}`;
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(mapped.ticker)}?${queryStr}`;
  const data = (await fetchJsonWithTimeout(
    url,
    9000,
    "Mozilla/5.0 (compatible; MarketRadarReadOnly/1.0)"
  )) as YahooChartPayload;

  const stepMs = INTERVAL_MS[interval === "4h" ? "1h" : interval];
  const rawBars = parseYahooBars(data, stepMs);
  if (rawBars.length === 0) throw new Error("Empty Yahoo historical chart response");

  const aggregated = interval === "4h" ? aggregateBars(rawBars, INTERVAL_MS["4h"]) : rawBars;
  const cleaned = deduplicateAndSortBars(aggregated);
  const sliced = cleaned.length > maxBars ? cleaned.slice(-maxBars) : cleaned;
  if (sliced.length < 120) throw new Error("Insufficient historical COMEX bars returned");
  return {
    bars: sliced,
    venueUsed: `${mapped.label} (${range === "max" ? "Max History" : "2Y History"})`,
  };
}

export async function fetchPaginatedBinanceHistory(
  symbol: string,
  interval: HistoricalInterval,
  maxBars: number
): Promise<{ bars: OhlcBar[]; venueUsed: string }> {
  const hosts = ["https://data-api.binance.vision", "https://api.binance.com"];
  const effectiveSym =
    symbol === "XAUUSD" || symbol === "GOLD" || symbol === "XAUTUSDT" ? "PAXGUSDT" : symbol;

  const maxPages = Math.max(1, Math.min(8, Math.ceil(maxBars / 1000)));
  let lastError = "Binance historical API unreachable";

  for (const host of hosts) {
    try {
      const collected: OhlcBar[] = [];
      let endTimeMs: number | null = null;

      for (let page = 0; page < maxPages; page++) {
        const endParam = endTimeMs !== null ? `&endTime=${endTimeMs}` : "";
        const url = `${host}/api/v3/klines?symbol=${encodeURIComponent(effectiveSym)}&interval=${encodeURIComponent(interval)}&limit=1000${endParam}`;
        const raw = await fetchJsonWithTimeout(url, 5000);
        if (!Array.isArray(raw) || raw.length === 0) break;

        let earliestOpenMs = Infinity;
        for (const row of raw) {
          if (!Array.isArray(row) || row.length < 7) continue;
          const openMs = Number(row[0]);
          if (openMs < earliestOpenMs) earliestOpenMs = openMs;
          collected.push({
            time: Math.floor(openMs / 1000),
            closeTime: Number(row[6]),
            open: Number(row[1]),
            high: Number(row[2]),
            low: Number(row[3]),
            close: Number(row[4]),
            volume: Number(row[5]),
          });
        }

        if (raw.length < 1000 || !Number.isFinite(earliestOpenMs)) {
          break;
        }
        endTimeMs = earliestOpenMs - 1;
      }

      const cleaned = deduplicateAndSortBars(collected);
      if (cleaned.length >= 120) {
        const sliced = cleaned.length > maxBars ? cleaned.slice(-maxBars) : cleaned;
        return {
          bars: sliced,
          venueUsed:
            effectiveSym !== symbol
              ? `Binance ${effectiveSym} Historical (Gold 1:1)`
              : `Binance ${effectiveSym} Historical`,
        };
      }
    } catch (err) {
      lastError = err instanceof Error ? err.message : "Network error";
    }
  }
  throw new Error(lastError);
}

export async function fetchYahooDailyQuote(
  ticker: string
): Promise<{ price: number; changePct: number; series: Array<{ day: string; close: number }> } | null> {
  try {
    const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(ticker)}?interval=1d&range=3mo`;
    const j = (await fetchJsonWithTimeout(
      url,
      4500,
      "Mozilla/5.0 (compatible; MarketRadarReadOnly/1.0)"
    )) as YahooChartPayload;
    const item = j?.chart?.result?.[0];
    const tsList = item?.timestamp ?? [];
    const rawCloses = item?.indicators?.quote?.[0]?.close ?? [];
    const series: Array<{ day: string; close: number }> = [];
    for (let i = 0; i < rawCloses.length; i++) {
      const v = rawCloses[i];
      const ts = tsList[i];
      if (typeof v === "number" && Number.isFinite(v) && v > 0 && typeof ts === "number") {
        const day = new Date(ts * 1000).toISOString().slice(0, 10);
        series.push({ day, close: v });
      }
    }
    const closes = series.map((s) => s.close);
    const price = item?.meta?.regularMarketPrice ?? closes[closes.length - 1] ?? null;
    const prev =
      closes.length >= 2
        ? closes[closes.length - 2]
        : item?.meta?.previousClose ?? item?.meta?.chartPreviousClose ?? price;
    if (price === null || !prev || prev <= 0) return null;
    return {
      price: Math.round(price * 100) / 100,
      changePct: Math.round(((price - prev) / prev) * 10000) / 100,
      series,
    };
  } catch {
    return null;
  }
}
