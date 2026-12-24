/**
 * Public Read-Only Market Data & Optional News Provider for AAT v1.0.0.
 *
 * - Primary: Binance public spot endpoints (`data-api.binance.vision`, `api.binance.com`).
 * - Fallback: Bybit public spot endpoint (`api.bybit.com`).
 * - Zero API keys or trading credentials required.
 * - Strict retry with exponential backoff, timeouts, and OHLCV validation.
 */

import { validateMarketSeries } from "../../src/aat/dataValidation";
import type { AatOrderBookSnapshot } from "../../src/aat/marketContext";
import type { AatNewsSentimentItem, AatValidatedSeries } from "../../src/aat/types";
import type { OhlcBar, Timeframe } from "../../src/quant/types";

const BYBIT_INTERVAL: Record<Timeframe, string> = {
  "5m": "5",
  "15m": "15",
  "1h": "60",
  "4h": "240",
  "1d": "D",
};

const INTERVAL_MS: Record<Timeframe, number> = {
  "5m": 5 * 60_000,
  "15m": 15 * 60_000,
  "1h": 60 * 60_000,
  "4h": 4 * 60 * 60_000,
  "1d": 24 * 60 * 60_000,
};

async function fetchWithRetry(url: string, retries = 2, timeoutMs = 4500): Promise<Response> {
  let lastErr: unknown = new Error("Request failed");
  for (let attempt = 0; attempt <= retries; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(url, {
        signal: controller.signal,
        headers: { "User-Agent": "AutonomousAITrader-ReadOnly/1.0" },
      });
      if (res.ok) return res;
      if (res.status === 429 || res.status >= 500) {
        lastErr = new Error(`HTTP ${res.status}`);
      } else {
        throw new Error(`HTTP ${res.status}`);
      }
    } catch (err) {
      lastErr = err;
    } finally {
      clearTimeout(timer);
    }
    if (attempt < retries) {
      await new Promise((r) => setTimeout(r, 250 * Math.pow(2, attempt)));
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error("Upstream fetch error");
}

async function fetchBinanceKlinesAndBook(
  symbol: string,
  timeframe: Timeframe,
  limit: number
): Promise<{ bars: OhlcBar[]; bid: number | null; ask: number | null; provider: string }> {
  const hosts = ["https://data-api.binance.vision", "https://api.binance.com"];
  let lastError = "Binance unreachable";

  for (const host of hosts) {
    try {
      const klineUrl = `${host}/api/v3/klines?symbol=${encodeURIComponent(symbol)}&interval=${encodeURIComponent(timeframe)}&limit=${limit}`;
      const res = await fetchWithRetry(klineUrl, 1, 4500);
      const raw = (await res.json()) as unknown;
      if (!Array.isArray(raw) || raw.length < 30) {
        lastError = "Binance returned insufficient candles";
        continue;
      }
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

      let bid: number | null = null;
      let ask: number | null = null;
      try {
        const bookRes = await fetchWithRetry(
          `${host}/api/v3/ticker/bookTicker?symbol=${encodeURIComponent(symbol)}`,
          0,
          2500
        );
        const book = (await bookRes.json()) as { bidPrice?: string; askPrice?: string };
        const b = Number(book?.bidPrice);
        const a = Number(book?.askPrice);
        if (Number.isFinite(b) && b > 0 && Number.isFinite(a) && a >= b) {
          bid = b;
          ask = a;
        }
      } catch {
        // Optional spread enrichment
      }

      return { bars, bid, ask, provider: host.includes("vision") ? "binance-vision" : "binance-spot" };
    } catch (err) {
      lastError = err instanceof Error ? err.message : "Binance error";
    }
  }
  throw new Error(lastError);
}

async function fetchBybitKlines(
  symbol: string,
  timeframe: Timeframe,
  limit: number
): Promise<{ bars: OhlcBar[]; bid: number | null; ask: number | null; provider: string }> {
  const url = `https://api.bybit.com/v5/market/kline?category=spot&symbol=${encodeURIComponent(symbol)}&interval=${encodeURIComponent(BYBIT_INTERVAL[timeframe])}&limit=${limit}`;
  const res = await fetchWithRetry(url, 1, 4500);
  const data = (await res.json()) as { result?: { list?: unknown[] } };
  const list = data?.result?.list;
  if (!Array.isArray(list) || list.length < 30) {
    throw new Error("Bybit returned insufficient candles");
  }
  const stepMs = INTERVAL_MS[timeframe];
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
  return { bars, bid: null, ask: null, provider: "bybit-spot" };
}

export async function fetchValidatedSpotSeries(
  symbol: string,
  timeframe: Timeframe,
  limit = 320,
  maxStaleMinutes = 180
): Promise<AatValidatedSeries> {
  const cleanSym = symbol.toUpperCase().replace(/[^A-Z0-9]/g, "");
  const cappedLimit = Math.min(1000, Math.max(80, Math.floor(limit)));
  try {
    const bin = await fetchBinanceKlinesAndBook(cleanSym, timeframe, cappedLimit);
    return validateMarketSeries({
      symbol: cleanSym,
      timeframe,
      provider: bin.provider,
      rawBars: bin.bars,
      bid: bin.bid,
      ask: bin.ask,
      maxStaleMinutes,
    });
  } catch (binErr) {
    try {
      const byb = await fetchBybitKlines(cleanSym, timeframe, cappedLimit);
      return validateMarketSeries({
        symbol: cleanSym,
        timeframe,
        provider: byb.provider,
        rawBars: byb.bars,
        maxStaleMinutes,
      });
    } catch (bybErr) {
      return validateMarketSeries({
        symbol: cleanSym,
        timeframe,
        provider: "unavailable",
        rawBars: [],
        maxStaleMinutes,
      });
    }
  }
}

const BULL_WORDS = ["surge", "rally", "breakout", "inflow", "etf approval", "adoption", "record high", "bullish", "upgrade", "partnership"];
const BEAR_WORDS = ["hack", "exploit", "outflow", "ban", "lawsuit", "crash", "sell-off", "bearish", "liquidat", "insolvent", "downgrade"];

function scoreHeadlineSentiment(title: string): { score: number; confidence: number } {
  const lower = title.toLowerCase();
  let score = 0;
  let hits = 0;
  for (const w of BULL_WORDS) {
    if (lower.includes(w)) {
      score += 0.35;
      hits++;
    }
  }
  for (const w of BEAR_WORDS) {
    if (lower.includes(w)) {
      score -= 0.4;
      hits++;
    }
  }
  return {
    score: Math.max(-1, Math.min(1, Math.round(score * 100) / 100)),
    confidence: hits === 0 ? 0.2 : Math.min(0.85, 0.35 + hits * 0.15),
  };
}

/**
 * Lightweight optional crypto RSS headline baseline.
 * Never throws or blocks trading cycles if external RSS is unreachable.
 */
export async function fetchOptionalCryptoNews(maxItems = 12): Promise<AatNewsSentimentItem[]> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 3500);
  try {
    const res = await fetch("https://cointelegraph.com/rss", {
      signal: controller.signal,
      headers: { "User-Agent": "AutonomousAITrader-News/1.0" },
    });
    if (!res.ok) return [];
    const xml = await res.text();
    const items: AatNewsSentimentItem[] = [];
    const matches = xml.match(/<item>([\s\S]*?)<\/item>/gi) ?? [];
    const nowMs = Date.now();
    for (const block of matches.slice(0, maxItems)) {
      const titleRaw = block.match(/<title>(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?<\/title>/i)?.[1]?.trim() ?? "";
      const linkRaw = block.match(/<link>([\s\S]*?)<\/link>/i)?.[1]?.trim() ?? "";
      const pubRaw = block.match(/<pubDate>([\s\S]*?)<\/pubDate>/i)?.[1]?.trim() ?? "";
      if (!titleRaw || !linkRaw.startsWith("http")) continue;
      const pubMs = Date.parse(pubRaw);
      const publishedAtUtc = Number.isFinite(pubMs) && pubMs <= nowMs + 60_000 ? new Date(pubMs).toISOString() : new Date(nowMs).toISOString();
      const upper = titleRaw.toUpperCase();
      const assets: string[] = [];
      if (upper.includes("BTC") || upper.includes("BITCOIN")) assets.push("BTCUSDT");
      if (upper.includes("ETH") || upper.includes("ETHEREUM")) assets.push("ETHUSDT");
      if (upper.includes("SOL") || upper.includes("SOLANA")) assets.push("SOLUSDT");
      if (assets.length === 0) assets.push("CRYPTO");

      const sent = scoreHeadlineSentiment(titleRaw);
      const id = `news-${linkRaw.slice(-28).replace(/[^a-zA-Z0-9]/g, "")}`;
      items.push({
        id,
        title: titleRaw.replace(/<[^>]+>/g, "").slice(0, 180),
        source: "Cointelegraph RSS",
        url: linkRaw,
        publishedAtUtc,
        assets,
        sentimentScore: sent.score,
        confidence: sent.confidence,
        classification: sent.confidence >= 0.5 ? "CONFIRMED_EVENT" : "OPINION_HEADLINE",
      });
    }
    return items;
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Fetches a real top-20 spot order book snapshot from Binance public depth API.
 * Strictly honest: returns `available: false` on any network/rate-limit failure (never synthesizes depth).
 */
export async function fetchBinanceOrderBookSnapshot(symbol: string): Promise<AatOrderBookSnapshot> {
  const cleanSym = symbol.toUpperCase().replace(/[^A-Z0-9]/g, "");
  const hosts = ["https://data-api.binance.vision", "https://api.binance.com"];
  const nowUtc = new Date().toISOString();

  for (const host of hosts) {
    try {
      const res = await fetchWithRetry(
        `${host}/api/v3/depth?symbol=${encodeURIComponent(cleanSym)}&limit=20`,
        0,
        2500
      );
      const data = (await res.json()) as { bids?: Array<[string, string]>; asks?: Array<[string, string]> };
      const bids = Array.isArray(data?.bids) ? data.bids : [];
      const asks = Array.isArray(data?.asks) ? data.asks : [];
      if (bids.length === 0 || asks.length === 0) continue;

      const bestBid = Number(bids[0][0]);
      const bestAsk = Number(asks[0][0]);
      if (!Number.isFinite(bestBid) || !Number.isFinite(bestAsk) || bestBid <= 0 || bestAsk < bestBid) continue;

      const mid = (bestBid + bestAsk) / 2;
      const spreadBps = Math.round(((bestAsk - bestBid) / mid) * 10_000 * 100) / 100;
      const bidDepthUsd = bids.reduce((s, [p, q]) => s + Number(p) * Number(q), 0);
      const askDepthUsd = asks.reduce((s, [p, q]) => s + Number(p) * Number(q), 0);
      const totalDepth = bidDepthUsd + askDepthUsd;
      const orderBookImbalance =
        totalDepth > 0 ? Math.round(((bidDepthUsd - askDepthUsd) / totalDepth) * 1000) / 1000 : 0;

      return {
        available: true,
        provider: host.includes("vision") ? "binance-vision-l2-top20" : "binance-spot-l2-top20",
        symbol: cleanSym,
        bestBid,
        bestAsk,
        spreadBps,
        bidDepthUsd: Math.round(bidDepthUsd),
        askDepthUsd: Math.round(askDepthUsd),
        orderBookImbalance,
        observedAtUtc: nowUtc,
        note: "Real top-20 spot depth snapshot (Binance public API).",
      };
    } catch {
      // try next host
    }
  }

  return {
    available: false,
    provider: "unavailable",
    symbol: cleanSym,
    bestBid: null,
    bestAsk: null,
    spreadBps: null,
    bidDepthUsd: null,
    askDepthUsd: null,
    orderBookImbalance: null,
    observedAtUtc: nowUtc,
    note: "Real order book depth unavailable; falling back to ticker/OHLCV spread estimate.",
  };
}

