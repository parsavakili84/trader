/**
 * Read-Only Market Data, Order Book, Macro, Microstructure, and Gemini Briefing Routes.
 *
 * Uses bounded LRU + TTL caches with in-flight Promise coalescing (`TtlCoalescingCache`)
 * to shield upstream public feeds from concurrent duplicate requests while keeping
 * memory strictly bounded.
 */

import type { Express, Request, Response } from "express";
import { GoogleGenAI } from "@google/genai";
import type { OhlcBar, Timeframe, Venue } from "../src/quant/types";
import type { registerAuthAndSyncRoutes } from "./authRoutes";
import type { AdminControlService } from "./adminControlService";

type MarketAuthGate = Pick<
  ReturnType<typeof registerAuthAndSyncRoutes>,
  "requireFullAuth" | "requireCsrfOrigin"
>;
import { TtlCoalescingCache } from "./ttlCache";
import {
  ALLOWED_HIST_INTERVALS,
  ALLOWED_INTERVALS,
  ALLOWED_VENUES,
  SYMBOL_REGEX,
  YAHOO_FOREX_MAP,
  YAHOO_MARKET_MAP,
  fetchHistoricalYahooCommodity,
  fetchJsonWithTimeout,
  fetchPaginatedBinanceHistory,
  fetchPublicBinance,
  fetchPublicBybit,
  fetchPublicYahooCommodity,
  fetchTextWithTimeout,
  fetchYahooDailyQuote,
  isForexWeekendUtc,
  type HistoricalInterval,
} from "./marketDataFetchers";

const GEMINI_MODEL = process.env.GEMINI_MODEL?.trim() || "gemini-helium";

function getGeminiClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) return null;
  return new GoogleGenAI({
    apiKey,
    httpOptions: { headers: { "User-Agent": "aistudio-build" } },
  });
}

function parseSafeIsoDate(raw: string): string {
  if (!raw) return new Date().toISOString();
  const parsedMs = Date.parse(raw);
  return Number.isFinite(parsedMs) ? new Date(parsedMs).toISOString() : new Date().toISOString();
}

function parseOrderBookPairs(rows: unknown): Array<{ price: number; size: number }> {
  if (!Array.isArray(rows)) return [];
  return rows
    .map((row) => {
      if (!Array.isArray(row) || row.length < 2) return null;
      const price = Number(row[0]);
      const size = Number(row[1]);
      return Number.isFinite(price) && price > 0 && Number.isFinite(size) && size > 0
        ? { price, size }
        : null;
    })
    .filter((x): x is { price: number; size: number } => x !== null);
}

async function fetchGoldRssNews() {
  try {
    const rssUrl =
      "https://news.google.com/rss/search?q=gold+price+XAUUSD+OR+Federal+Reserve+yields&hl=en-US&gl=US&ceid=US:en";
    const xml = await fetchTextWithTimeout(rssUrl, 4000);
    const items: Array<{
      title: string;
      source: string;
      publishedAt: string;
      link: string;
      tone: "BULLISH_GOLD" | "BEARISH_GOLD" | "NEUTRAL";
    }> = [];
    const itemMatches = xml.match(/<item>[\s\S]*?<\/item>/g) ?? [];
    const decodeEntities = (s: string) =>
      s
        .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
        .replace(/&amp;/g, "&")
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">")
        .replace(/&quot;/g, '"')
        .replace(/&#39;/g, "'")
        .replace(/<[^>]+>/g, "")
        .trim();

    const bullWords =
      /\b(rally|rallies|surges|soars|record high|safe[- ]haven|rate cut|cuts rates|weaker dollar|inflation hedge|central bank buying|climbs|jumps)\b/i;
    const bearWords =
      /\b(falls|drops|plunges|slides|retreats|stronger dollar|hawkish|rate hike|yields surge|sell[- ]off|slumps|tumbles|pressure)\b/i;

    for (const block of itemMatches.slice(0, 6)) {
      const titleRaw = block.match(/<title>([\s\S]*?)<\/title>/)?.[1] ?? "";
      const linkRaw = block.match(/<link>([\s\S]*?)<\/link>/)?.[1] ?? "";
      const pubRaw = block.match(/<pubDate>([\s\S]*?)<\/pubDate>/)?.[1] ?? "";
      const srcRaw = block.match(/<source[^>]*>([\s\S]*?)<\/source>/)?.[1] ?? "Market News";
      const title = decodeEntities(titleRaw);
      const link = decodeEntities(linkRaw);
      if (!title) continue;
      const safeLink = /^https?:\/\//i.test(link) ? link : "";
      const bullHit = bullWords.test(title);
      const bearHit = bearWords.test(title);
      const tone =
        bullHit && !bearHit
          ? "BULLISH_GOLD"
          : bearHit && !bullHit
            ? "BEARISH_GOLD"
            : "NEUTRAL";
      items.push({
        title,
        source: decodeEntities(srcRaw),
        publishedAt: parseSafeIsoDate(pubRaw),
        link: safeLink,
        tone,
      });
    }
    return items;
  } catch {
    return [];
  }
}

interface OhlcvRoutePayload {
  status: number;
  body: Record<string, unknown>;
}

interface HistoricalCachePayload {
  venueUsed: string;
  bars: OhlcBar[];
  earliestUtc: string;
  latestUtc: string;
}

const OTC_FX_NO_ORDERBOOK = new Set([
  "EURUSD",
  "GBPUSD",
  "AUDUSD",
  "NZDUSD",
  "USDCAD",
  "USDCHF",
  "USDJPY",
]);

export function registerMarketRoutes(
  app: Express,
  authGate: MarketAuthGate,
  adminControlService: AdminControlService
): void {
  const ohlcvCache = new TtlCoalescingCache<OhlcvRoutePayload>(64);
  const historicalCache = new TtlCoalescingCache<HistoricalCachePayload>(24);
  const goldMacroCache = new TtlCoalescingCache<Record<string, unknown>>(4);
  const cryptoMicroCache = new TtlCoalescingCache<Record<string, unknown>>(32);
  const orderBookCache = new TtlCoalescingCache<Record<string, unknown>>(32);

  app.get("/api/ohlcv", authGate.requireFullAuth, async (req: Request, res: Response) => {
    const venueRaw = String(req.query.venue || "binance").toLowerCase() as Venue;
    const backupRaw = String(
      req.query.backup || (venueRaw === "binance" ? "bybit" : "binance")
    ).toLowerCase() as Venue;
    const symbolRaw = String(req.query.symbol || "XAUUSD").toUpperCase().trim();
    const intervalRaw = String(req.query.interval || "1h").toLowerCase() as Timeframe;
    const limitNum = Math.max(60, Math.min(500, Number(req.query.limit || 260) || 260));

    if (!ALLOWED_VENUES.has(venueRaw) || !ALLOWED_VENUES.has(backupRaw)) {
      res.status(400).json({ ok: false, error: "Unsupported venue. Allowed: binance, bybit." });
      return;
    }
    if (!SYMBOL_REGEX.test(symbolRaw)) {
      res.status(400).json({ ok: false, error: "Invalid symbol format." });
      return;
    }
    if (!ALLOWED_INTERVALS.has(intervalRaw)) {
      res.status(400).json({ ok: false, error: "Unsupported interval." });
      return;
    }

    const cacheKey = `${venueRaw}:${backupRaw}:${symbolRaw}:${intervalRaw}:${limitNum}`;
    const { value } = await ohlcvCache.getOrFetch(
      cacheKey,
      4_000,
      async (): Promise<OhlcvRoutePayload> => {
        const nowMs = Date.now();
        const weekend = isForexWeekendUtc(nowMs);
        let lastReason = "Public exchange feeds unavailable";
        let weekendFallback = false;
        let weekendNotice: string | null = null;

        // 1. Live COMEX Gold / Silver & Forex Spot public feed when markets are open
        const isFxPair = Boolean(YAHOO_FOREX_MAP[symbolRaw]);
        if (YAHOO_MARKET_MAP[symbolRaw]) {
          if (weekend && (symbolRaw === "XAUUSD" || symbolRaw === "GOLD" || isFxPair)) {
            if (isFxPair) {
              return {
                status: 200,
                body: {
                  ok: false,
                  weekendFallback: true,
                  weekendNotice:
                    "Forex spot markets are closed for the weekend (Fri 22:00 – Sun 22:00 UTC); synthetic multi-regime FX model active.",
                  fallbackReason: "Forex weekend closure",
                },
              };
            }
            weekendFallback = true;
            weekendNotice =
              "Forex/COMEX Gold is closed for the weekend (Fri 22:00 – Sun 22:00 UTC). Auto-switched to 24/7 PAXGUSDT / XAUTUSDT Gold feed.";
          } else {
            try {
              const marketRes = await fetchPublicYahooCommodity(symbolRaw, intervalRaw, limitNum);
              const lastBar = marketRes.bars[marketRes.bars.length - 1];
              const ageMs = lastBar ? nowMs - lastBar.closeTime : 0;
              if (
                intervalRaw !== "1d" &&
                ageMs > 6 * 3600_000 &&
                (symbolRaw === "XAUUSD" || symbolRaw === "GOLD")
              ) {
                weekendFallback = true;
                weekendNotice =
                  "COMEX Gold feed appears paused/between sessions. Auto-switched to 24/7 PAXGUSDT / XAUTUSDT Gold backup.";
              } else {
                return {
                  status: 200,
                  body: {
                    ok: true,
                    venueUsed: marketRes.venueUsed,
                    bars: marketRes.bars,
                    weekendFallback: false,
                    weekendNotice: null,
                    latestBarUtc: lastBar
                      ? new Date(lastBar.time * 1000).toISOString()
                      : new Date().toISOString(),
                  },
                };
              }
            } catch (err) {
              lastReason = err instanceof Error ? err.message : "Yahoo Finance feed unavailable";
              if (isFxPair) {
                return {
                  status: 200,
                  body: {
                    ok: false,
                    weekendFallback: weekend,
                    weekendNotice: weekend
                      ? "Forex spot markets are closed for the weekend."
                      : null,
                    fallbackReason: lastReason,
                  },
                };
              }
              if (symbolRaw === "XAUUSD" || symbolRaw === "GOLD") {
                weekendFallback = weekend;
                weekendNotice = weekend
                  ? "Forex/COMEX closed for the weekend. Auto-switched to 24/7 PAXGUSDT / XAUTUSDT Gold feed."
                  : "COMEX feed temporarily unavailable — using 24/7 physical Gold proxy (PAXGUSDT / XAUTUSDT).";
              }
            }
          }
        }

        // 2. Public Binance / Bybit REST (with smart Gold pair routing for XAUUSD / XAUTUSDT)
        const order: Venue[] =
          symbolRaw === "XAUTUSDT"
            ? ["bybit", "binance"]
            : venueRaw === backupRaw
              ? [venueRaw]
              : [venueRaw, backupRaw];

        for (const v of order) {
          try {
            const effectiveSym =
              symbolRaw === "XAUUSD" || symbolRaw === "GOLD"
                ? v === "binance"
                  ? "PAXGUSDT"
                  : "XAUTUSDT"
                : symbolRaw === "XAUTUSDT" && v === "binance"
                  ? "PAXGUSDT"
                  : symbolRaw;

            const bars =
              v === "binance"
                ? await fetchPublicBinance(effectiveSym, intervalRaw, limitNum)
                : await fetchPublicBybit(effectiveSym, intervalRaw, limitNum);

            const lastBar = bars[bars.length - 1];
            const venueUsed =
              effectiveSym !== symbolRaw
                ? `${v === "binance" ? "Binance" : "Bybit"} ${effectiveSym} (Gold 1:1 Backup)`
                : v === "binance"
                  ? "Binance Public REST"
                  : "Bybit Public REST";

            return {
              status: 200,
              body: {
                ok: true,
                venueUsed,
                bars,
                weekendFallback,
                weekendNotice,
                latestBarUtc: lastBar
                  ? new Date(lastBar.time * 1000).toISOString()
                  : new Date().toISOString(),
              },
            };
          } catch (err) {
            lastReason = err instanceof Error ? err.message : "Request failed";
          }
        }

        return {
          status: 502,
          body: {
            ok: false,
            fallbackReason: lastReason,
          },
        };
      },
      (payload) => payload.status === 200 && payload.body.ok === true
    );

    res.status(value.status).json(value.body);
  });

  app.get("/api/historical-ohlcv", authGate.requireFullAuth, async (req: Request, res: Response) => {
    const symbolRaw = String(req.query.symbol || "XAUUSD").toUpperCase().trim();
    const intervalRaw = String(req.query.interval || "1d").toLowerCase() as HistoricalInterval;
    const defaultMax = intervalRaw === "1d" ? 8000 : intervalRaw === "4h" ? 5000 : 7500;
    const maxBarsNum = Math.max(
      250,
      Math.min(10000, Number(req.query.maxBars || defaultMax) || defaultMax)
    );

    if (!SYMBOL_REGEX.test(symbolRaw)) {
      res.status(400).json({ ok: false, error: "Invalid symbol format." });
      return;
    }
    if (!ALLOWED_HIST_INTERVALS.has(intervalRaw)) {
      res
        .status(400)
        .json({ ok: false, error: "Unsupported historical interval. Allowed: 1d, 4h, 1h." });
      return;
    }

    const cacheKey = `${symbolRaw}:${intervalRaw}:${maxBarsNum}`;
    try {
      const { value, cached } = await historicalCache.getOrFetch(
        cacheKey,
        15 * 60_000,
        async (): Promise<HistoricalCachePayload> => {
          let lastReason = "Historical feeds temporarily unavailable";
          if (YAHOO_MARKET_MAP[symbolRaw]) {
            try {
              const hist = await fetchHistoricalYahooCommodity(symbolRaw, intervalRaw, maxBarsNum);
              return {
                venueUsed: hist.venueUsed,
                bars: hist.bars,
                earliestUtc: new Date(hist.bars[0].time * 1000).toISOString(),
                latestUtc: new Date(hist.bars[hist.bars.length - 1].time * 1000).toISOString(),
              };
            } catch (err) {
              lastReason = err instanceof Error ? err.message : "COMEX historical feed unavailable";
            }
          }

          try {
            const hist = await fetchPaginatedBinanceHistory(symbolRaw, intervalRaw, maxBarsNum);
            return {
              venueUsed: hist.venueUsed,
              bars: hist.bars,
              earliestUtc: new Date(hist.bars[0].time * 1000).toISOString(),
              latestUtc: new Date(hist.bars[hist.bars.length - 1].time * 1000).toISOString(),
            };
          } catch (err) {
            lastReason =
              err instanceof Error ? err.message : "Paginated Binance history unavailable";
          }
          throw new Error(lastReason);
        }
      );

      res.json({
        ok: true,
        symbol: symbolRaw,
        interval: intervalRaw,
        venueUsed: value.venueUsed,
        bars: value.bars,
        barCount: value.bars.length,
        earliestUtc: value.earliestUtc,
        latestUtc: value.latestUtc,
        cached,
      });
    } catch (err) {
      res.status(502).json({
        ok: false,
        fallbackReason: err instanceof Error ? err.message : "Historical feeds unavailable",
      });
    }
  });

  app.get("/api/gold-macro", authGate.requireFullAuth, async (_req: Request, res: Response) => {
    const { value } = await goldMacroCache.getOrFetch(
      "gold-macro",
      60_000,
      async () => {
        const [dxy, us10y, vix, silver, gold, news] = await Promise.all([
          fetchYahooDailyQuote("DX-Y.NYB"),
          fetchYahooDailyQuote("^TNX"),
          fetchYahooDailyQuote("^VIX"),
          fetchYahooDailyQuote("SI=F"),
          fetchYahooDailyQuote("GC=F"),
          fetchGoldRssNews(),
        ]);

        const nowUtc = new Date().toISOString();
        const drivers = [];
        let score = 0;

        if (dxy) {
          const impact =
            dxy.changePct <= -0.15
              ? "BULLISH_GOLD"
              : dxy.changePct >= 0.15
                ? "BEARISH_GOLD"
                : "NEUTRAL";
          if (impact === "BULLISH_GOLD") score += 28;
          if (impact === "BEARISH_GOLD") score -= 28;
          drivers.push({
            id: "DXY",
            name: "US Dollar Index (DXY)",
            ticker: "DX-Y.NYB",
            price: dxy.price,
            changePct: dxy.changePct,
            goldImpact: impact,
            updatedAtUtc: nowUtc,
            rationale:
              impact === "BULLISH_GOLD"
                ? "Weaker USD reduces inverse pressure on Gold."
                : impact === "BEARISH_GOLD"
                  ? "Stronger USD creates a direct headwind for XAU/USD."
                  : "USD steady — neutral near-term impact on Gold.",
          });
        }

        if (us10y) {
          const impact =
            us10y.changePct <= -0.4
              ? "BULLISH_GOLD"
              : us10y.changePct >= 0.4
                ? "BEARISH_GOLD"
                : "NEUTRAL";
          if (impact === "BULLISH_GOLD") score += 28;
          if (impact === "BEARISH_GOLD") score -= 28;
          drivers.push({
            id: "US10Y",
            name: "US 10Y Treasury Yield",
            ticker: "^TNX",
            price: us10y.price,
            changePct: us10y.changePct,
            goldImpact: impact,
            updatedAtUtc: nowUtc,
            rationale:
              impact === "BULLISH_GOLD"
                ? "Falling Treasury yields support non-yielding Gold."
                : impact === "BEARISH_GOLD"
                  ? "Rising yields increase opportunity cost of holding Gold."
                  : "Yields stable — limited real-rate pressure.",
          });
        }

        if (vix) {
          const impact =
            vix.changePct >= 2.0
              ? "BULLISH_GOLD"
              : vix.changePct <= -2.0
                ? "BEARISH_GOLD"
                : "NEUTRAL";
          if (impact === "BULLISH_GOLD") score += 16;
          if (impact === "BEARISH_GOLD") score -= 12;
          drivers.push({
            id: "VIX",
            name: "Market Fear Index (VIX)",
            ticker: "^VIX",
            price: vix.price,
            changePct: vix.changePct,
            goldImpact: impact,
            updatedAtUtc: nowUtc,
            rationale:
              impact === "BULLISH_GOLD"
                ? "Higher equity volatility boosts safe-haven demand."
                : impact === "BEARISH_GOLD"
                  ? "Calm risk-on sentiment softens safe-haven bids."
                  : "Volatility balanced across risk assets.",
          });
        }

        if (silver) {
          const impact =
            silver.changePct >= 0.35
              ? "BULLISH_GOLD"
              : silver.changePct <= -0.35
                ? "BEARISH_GOLD"
                : "NEUTRAL";
          if (impact === "BULLISH_GOLD") score += 14;
          if (impact === "BEARISH_GOLD") score -= 14;
          drivers.push({
            id: "SILVER",
            name: "COMEX Silver (oz)",
            ticker: "SI=F",
            price: silver.price,
            changePct: silver.changePct,
            goldImpact: impact,
            updatedAtUtc: nowUtc,
            rationale:
              impact === "BULLISH_GOLD"
                ? "Precious-metals complex confirming bullish breadth."
                : impact === "BEARISH_GOLD"
                  ? "Silver weakness flags precious-metals distribution risk."
                  : "Silver consolidating alongside Gold.",
          });
        }

        for (const item of news) {
          if (item.tone === "BULLISH_GOLD") score += 6;
          if (item.tone === "BEARISH_GOLD") score -= 6;
        }

        const upcomingEvents: Array<{
          id: string;
          title: string;
          category: "CPI" | "NFP" | "FOMC" | "PCE" | "FED_SPEECH";
          timestampUtc: string;
          impact: "HIGH" | "MEDIUM";
          source: "LIVE_FEED";
        }> = [];
        for (let i = 0; i < news.length; i++) {
          const t = news[i].title;
          const cat = /\bCPI\b|inflation report/i.test(t)
            ? "CPI"
            : /\bNFP\b|nonfarm payroll|payrolls/i.test(t)
              ? "NFP"
              : /\bFOMC\b|rate decision/i.test(t)
                ? "FOMC"
                : /\bPCE\b/i.test(t)
                  ? "PCE"
                  : /\bPowell\b|Fed Chair/i.test(t)
                    ? "FED_SPEECH"
                    : null;
          if (cat) {
            upcomingEvents.push({
              id: `rss-ev-${i}-${cat}`,
              title: t,
              category: cat,
              timestampUtc: news[i].publishedAt,
              impact: "HIGH",
              source: "LIVE_FEED",
            });
          }
        }

        const clampedScore = Math.max(-100, Math.min(100, Math.round(score)));
        const overallBias =
          clampedScore >= 18
            ? "SUPPORTIVE_GOLD"
            : clampedScore <= -18
              ? "HEADWIND_BEARISH"
              : "MIXED_NEUTRAL";

        const goldSilverRatio =
          gold && silver && silver.price > 0
            ? Math.round((gold.price / silver.price) * 10) / 10
            : null;

        if (drivers.length === 0) {
          return { ok: false, error: "Macro providers temporarily unreachable" };
        }

        let kalmanSeries:
          | {
              dates: string[];
              goldCloses: number[];
              dxyCloses: number[];
              us10yCloses: number[];
            }
          | undefined;

        if (gold?.series.length && dxy?.series.length && us10y?.series.length) {
          const dxyMap = new Map(dxy.series.map((p) => [p.day, p.close]));
          const yieldMap = new Map(us10y.series.map((p) => [p.day, p.close]));
          const dates: string[] = [];
          const goldCloses: number[] = [];
          const dxyCloses: number[] = [];
          const us10yCloses: number[] = [];
          for (const pt of gold.series) {
            const d = dxyMap.get(pt.day);
            const y = yieldMap.get(pt.day);
            if (typeof d === "number" && typeof y === "number" && pt.close > 0 && d > 0) {
              dates.push(pt.day);
              goldCloses.push(pt.close);
              dxyCloses.push(d);
              us10yCloses.push(y);
            }
          }
          if (dates.length >= 15) {
            kalmanSeries = { dates, goldCloses, dxyCloses, us10yCloses };
          }
        }

        return {
          ok: true,
          macro: {
            fetchedAtUtc: nowUtc,
            dataSource: "live",
            overallBias,
            biasScore: clampedScore,
            goldSilverRatio,
            drivers,
            news,
            upcomingEvents,
            kalmanSeries,
            summary:
              overallBias === "SUPPORTIVE_GOLD"
                ? `Macro backdrop is supportive for Gold (score +${clampedScore}): USD / yield conditions lean favorable alongside live headlines.`
                : overallBias === "HEADWIND_BEARISH"
                  ? `Macro headwinds detected for Gold (score ${clampedScore}): firmer USD or rising yields elevate bearish reversal risk.`
                  : `Macro drivers are mixed for Gold (score ${clampedScore}): rely closely on confirmed chart structure and exact close invalidation.`,
          },
        };
      },
      (payload) => payload.ok === true
    );

    res.status(200).json(value);
  });

  app.get(
    "/api/crypto-microstructure",
    authGate.requireFullAuth,
    async (req: Request, res: Response) => {
      const rawSym = String(req.query.symbol || "BTCUSDT").toUpperCase().trim();
      if (!SYMBOL_REGEX.test(rawSym) || !rawSym.endsWith("USDT")) {
        res
          .status(200)
          .json({ ok: false, reason: "Symbol has no USDT perpetual derivatives pair." });
        return;
      }

      const { value } = await cryptoMicroCache.getOrFetch(
        rawSym,
        20_000,
        async () => {
          try {
            const symEnc = encodeURIComponent(rawSym);
            const [premiumRes, fundingHistRes, oiHistRes, perpTakerRes, spotKlinesRes] =
              await Promise.allSettled([
                fetchJsonWithTimeout(`https://fapi.binance.com/fapi/v1/premiumIndex?symbol=${symEnc}`, 3800),
                fetchJsonWithTimeout(`https://fapi.binance.com/fapi/v1/fundingRate?symbol=${symEnc}&limit=30`, 3800),
                fetchJsonWithTimeout(`https://fapi.binance.com/futures/data/openInterestHist?symbol=${symEnc}&period=1h&limit=30`, 3800),
                fetchJsonWithTimeout(`https://fapi.binance.com/futures/data/takerlongshortRatio?symbol=${symEnc}&period=1h&limit=24`, 3800),
                fetchJsonWithTimeout(`https://data-api.binance.vision/api/v3/klines?symbol=${symEnc}&interval=1h&limit=24`, 3800),
              ]);

            const prem =
              premiumRes.status === "fulfilled" &&
              premiumRes.value &&
              typeof premiumRes.value === "object"
                ? (premiumRes.value as {
                    lastFundingRate?: string;
                    markPrice?: string;
                    indexPrice?: string;
                  })
                : null;

            const fundingHist =
              fundingHistRes.status === "fulfilled" && Array.isArray(fundingHistRes.value)
                ? (fundingHistRes.value as Array<{ fundingRate?: string }>)
                    .map((x) => Number(x.fundingRate))
                    .filter(Number.isFinite)
                : [];

            const latestFunding =
              prem?.lastFundingRate !== undefined && Number.isFinite(Number(prem.lastFundingRate))
                ? Number(prem.lastFundingRate)
                : fundingHist[fundingHist.length - 1] ?? null;

            if (latestFunding === null) {
              return {
                ok: false,
                reason: "Perpetual futures feed unreachable or unsupported pair.",
              };
            }

            const oiSeries =
              oiHistRes.status === "fulfilled" && Array.isArray(oiHistRes.value)
                ? (oiHistRes.value as Array<{ sumOpenInterestValue?: string }>)
                    .map((x) => Number(x.sumOpenInterestValue))
                    .filter((v) => Number.isFinite(v) && v > 0)
                : [];

            const perpRatios =
              perpTakerRes.status === "fulfilled" && Array.isArray(perpTakerRes.value)
                ? (perpTakerRes.value as Array<{ buySellRatio?: string }>)
                    .map((x) => Number(x.buySellRatio))
                    .filter((v) => Number.isFinite(v) && v > 0)
                : [];

            const spotKlines =
              spotKlinesRes.status === "fulfilled" && Array.isArray(spotKlinesRes.value)
                ? (spotKlinesRes.value as unknown[][])
                : [];

            let spotCvdNorm = 0;
            if (spotKlines.length > 0) {
              let totalVol = 0;
              let netTaker = 0;
              for (const k of spotKlines) {
                const totalBase = Number(k[5]);
                const takerBuyBase = Number(k[9]);
                if (
                  Number.isFinite(totalBase) &&
                  totalBase > 0 &&
                  Number.isFinite(takerBuyBase)
                ) {
                  totalVol += totalBase;
                  netTaker += takerBuyBase - (totalBase - takerBuyBase);
                }
              }
              if (totalVol > 0) spotCvdNorm = netTaker / totalVol;
            }

            let perpCvdNorm = 0;
            if (perpRatios.length > 0) {
              const recent = perpRatios.slice(-8);
              const avgRatio = recent.reduce((a, b) => a + b, 0) / recent.length;
              perpCvdNorm = Math.max(-1, Math.min(1, (avgRatio - 1) / (avgRatio + 1)));
            }

            const markPx = prem?.markPrice ? Number(prem.markPrice) : NaN;
            const indexPx = prem?.indexPrice ? Number(prem.indexPrice) : NaN;
            const basisPct =
              Number.isFinite(markPx) && Number.isFinite(indexPx) && indexPx > 0
                ? ((markPx - indexPx) / indexPx) * 100
                : 0;

            return {
              ok: true,
              micro: {
                symbol: rawSym,
                source: "live_binance_futures",
                fetchedAtUtc: new Date().toISOString(),
                fundingRate8h: latestFunding,
                fundingHistory: fundingHist,
                openInterestUsdSeries: oiSeries,
                perpCvdNorm: Math.round(perpCvdNorm * 10000) / 10000,
                spotCvdNorm: Math.round(spotCvdNorm * 10000) / 10000,
                basisPct: Math.round(basisPct * 10000) / 10000,
              },
            };
          } catch (err) {
            return {
              ok: false,
              reason: err instanceof Error ? err.message : "Crypto perpetual feed unavailable",
            };
          }
        },
        (payload) => payload.ok === true
      );

      res.status(200).json(value);
    }
  );

  app.get("/api/orderbook", authGate.requireFullAuth, async (req: Request, res: Response) => {
    const rawSym = String(req.query.symbol || "BTCUSDT").toUpperCase().trim();
    if (!SYMBOL_REGEX.test(rawSym)) {
      res.status(400).json({ ok: false, reason: "Invalid symbol format." });
      return;
    }

    const isGoldProxy = rawSym === "XAUUSD" || rawSym === "GOLD";
    const bookSymbol = isGoldProxy
      ? "PAXGUSDT"
      : rawSym.endsWith("USDT")
        ? rawSym
        : rawSym.endsWith("USD") && rawSym.length >= 6 && !OTC_FX_NO_ORDERBOOK.has(rawSym)
          ? `${rawSym.slice(0, -3)}USDT`
          : null;

    if (!bookSymbol) {
      res.status(200).json({
        ok: false,
        symbol: rawSym,
        reason: "Public exchange L2 order book is available for Crypto and Gold (PAXG) pairs.",
      });
      return;
    }

    const { value } = await orderBookCache.getOrFetch(
      `${rawSym}:${bookSymbol}`,
      1_500,
      async () => {
        const symEnc = encodeURIComponent(bookSymbol);
        try {
          let bids: Array<{ price: number; size: number }> = [];
          let asks: Array<{ price: number; size: number }> = [];
          let venue = "Binance Spot L2";

          try {
            const payload = (await fetchJsonWithTimeout(
              `https://data-api.binance.vision/api/v3/depth?symbol=${symEnc}&limit=20`,
              3800
            )) as { bids?: unknown; asks?: unknown };
            bids = parseOrderBookPairs(payload?.bids);
            asks = parseOrderBookPairs(payload?.asks);
          } catch {
            const okxInst = bookSymbol.replace(/USDT$/, "-USDT");
            const okxPayload = (await fetchJsonWithTimeout(
              `https://www.okx.com/api/v5/market/books?instId=${encodeURIComponent(okxInst)}&sz=20`,
              3800
            )) as { data?: Array<{ bids?: unknown; asks?: unknown }> };
            const first = okxPayload?.data?.[0];
            bids = parseOrderBookPairs(first?.bids);
            asks = parseOrderBookPairs(first?.asks);
            venue = "OKX Spot L2";
          }

          if (bids.length === 0 || asks.length === 0) {
            return {
              ok: false,
              symbol: rawSym,
              bookSymbol,
              reason: "Live L2 depth temporarily unavailable from exchange feeds.",
            };
          }

          return {
            ok: true,
            symbol: rawSym,
            bookSymbol,
            isGoldProxy,
            venue,
            fetchedAtUtc: new Date().toISOString(),
            bids: bids.slice(0, 14),
            asks: asks.slice(0, 14),
          };
        } catch (err) {
          return {
            ok: false,
            symbol: rawSym,
            bookSymbol,
            reason: err instanceof Error ? err.message : "L2 order book unavailable",
          };
        }
      },
      (payload) => payload.ok === true
    );

    res.status(200).json(value);
  });

  app.post(
    "/api/briefing",
    authGate.requireCsrfOrigin,
    authGate.requireFullAuth,
    async (req: Request, res: Response) => {
      const authRole =
        (req as Request & { authSession?: { user?: { role?: "admin" | "member" } } }).authSession
          ?.user?.role === "admin"
          ? "admin"
          : "member";
      if (!adminControlService.isModuleAccessible("gemini_briefing", authRole)) {
        res.status(200).json({
          ok: false,
          fallback: true,
          code: "MODULE_DISABLED_BY_ADMIN",
          error: "Gemini AI briefing is currently disabled by site administrator.",
        });
        return;
      }
      const body = req.body as { snapshotSummary?: Record<string, unknown> } | null;
      if (!body || typeof body.snapshotSummary !== "object" || body.snapshotSummary === null) {
        res.status(400).json({ ok: false, error: "Missing pre-computed snapshotSummary JSON." });
        return;
      }

      const ai = getGeminiClient();
      if (!ai) {
        res.status(200).json({
          ok: false,
          fallback: true,
          code: "GEMINI_UNCONFIGURED",
          error:
            "Gemini API key is not configured on this server — showing deterministic template briefing.",
        });
        return;
      }

      try {
        const safeJson = JSON.stringify(body.snapshotSummary).slice(0, 12000);
        const interaction = await ai.interactions.create({
          model: GEMINI_MODEL,
          store: false,
          system_instruction:
            "You are a calm, strictly read-only quantitative market research reviewer. " +
            "Never recommend trades, never give financial advice, and NEVER use hype words like 'guaranteed', 'certain', or 'risk-free'. " +
            "Review ONLY the pre-computed deterministic JSON snapshot provided. Flag any contradictions between structure, regime, volume profile, drift (PSI), or hygiene status. Keep all text concise and plain-English.",
          input: `Review this pre-computed read-only market research snapshot and return a concise structured briefing JSON:\n${safeJson}`,
          generation_config: { thinking_level: "low" },
          response_format: {
            type: "text",
            mime_type: "application/json",
            schema: {
              type: "object",
              properties: {
                summary: {
                  type: "string",
                  description: "2-3 sentence calm summary of current regime and setup.",
                },
                contradictions: {
                  type: "array",
                  items: { type: "string" },
                  description:
                    "1-3 concrete contradictions or alignment checks across indicators, regime, and drift.",
                },
                keyRisks: {
                  type: "array",
                  items: { type: "string" },
                  description: "2-3 key structural or statistical risks.",
                },
                checklist: {
                  type: "array",
                  items: { type: "string" },
                  description:
                    "2-3 objective read-only verification items before trusting the signal.",
                },
              },
              required: ["summary", "contradictions", "keyRisks", "checklist"],
            },
          },
        });

        const rawText = interaction.output_text?.trim();
        if (!rawText) {
          throw new Error("Empty response from Gemini Interactions API");
        }
        const parsed = JSON.parse(rawText) as {
          summary: string;
          contradictions: string[];
          keyRisks: string[];
          checklist: string[];
        };

        res.json({
          ok: true,
          briefing: {
            source: "gemini",
            model: GEMINI_MODEL,
            generatedAtUtc: new Date().toISOString(),
            summary: String(parsed.summary || ""),
            contradictions: Array.isArray(parsed.contradictions)
              ? parsed.contradictions.map(String)
              : [],
            keyRisks: Array.isArray(parsed.keyRisks) ? parsed.keyRisks.map(String) : [],
            checklist: Array.isArray(parsed.checklist) ? parsed.checklist.map(String) : [],
          },
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : "Gemini request failed";
        res.status(502).json({
          ok: false,
          code: "GEMINI_UPSTREAM_ERROR",
          error: `Gemini briefing unavailable (${msg}).`,
        });
      }
    }
  );
}
