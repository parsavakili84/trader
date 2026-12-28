/**
 * Market Radar — Strictly Read-Only Full-Stack Server (Express + Vite Dev Middleware).
 *
 * Security boundaries:
 * - ZERO order execution endpoints or private exchange credentials.
 * - `/api/ohlcv` proxies ONLY allowlisted public read-only market-data hosts (Binance / Bybit).
 * - `/api/briefing` keeps `GEMINI_API_KEY` strictly on the server via `@google/genai` Interactions API.
 */

import fs from "node:fs";
import path from "node:path";
import dotenv from "dotenv";
import express, { type NextFunction, type Request, type Response } from "express";
import { GoogleGenAI } from "@google/genai";
import type { OhlcBar, Timeframe, Venue } from "./src/quant/types";
import { registerAuthAndSyncRoutes } from "./server/authRoutes";
import { registerMlRoutes } from "./server/ml/mlRoutes";
import { registerArenaRoutes } from "./server/arena/arenaRoutes";
import { registerMarketBrainRoutes } from "./server/arena/marketBrainService";
import { registerAatRoutes } from "./server/aat/aatRoutes";
import { registerFvgRoutes } from "./server/fvg/fvgService";
import { ServerCheckpointCoordinator, registerCheckpointRoutes } from "./server/checkpointCoordinator";
import { registerAdminControlRoutes } from "./server/adminControlService";
import { isAllowedRequestOrigin } from "./server/authSecurity";
import { logger } from "./server/logger";

declare const __dirname: string | undefined;

const currentDir =
  typeof __dirname === "string" && __dirname.length > 0
    ? __dirname
    : process.argv[1]
      ? path.dirname(path.resolve(process.argv[1]))
      : process.cwd();

const envCandidates = [
  process.env.MARKET_RADAR_ENV_PATH,
  path.join(currentDir, ".env"),
  path.join(currentDir, "..", ".env"),
].filter((p): p is string => Boolean(p && p.trim()));

for (const envFile of envCandidates) {
  if (fs.existsSync(envFile)) {
    dotenv.config({ path: envFile, override: false });
  }
}

const rawPort = process.env.PORT;
const parsedPort = rawPort !== undefined && rawPort !== "" ? Number(rawPort) : 3000;
const PORT = Number.isFinite(parsedPort) && parsedPort >= 0 ? parsedPort : 3000;
const HOST = process.env.HOST?.trim() || "0.0.0.0";

const GEMINI_MODEL = process.env.GEMINI_MODEL?.trim() || "gemini-helium";

const ALLOWED_VENUES = new Set<Venue>(["binance", "bybit"]);
const ALLOWED_INTERVALS = new Set<Timeframe>(["5m", "15m", "1h", "4h", "1d"]);
const SYMBOL_REGEX = /^[A-Z0-9]{4,16}$/;

const INTERVAL_MS: Record<Timeframe, number> = {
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

function getGeminiClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) return null;
  return new GoogleGenAI({
    apiKey,
    httpOptions: { headers: { "User-Agent": "aistudio-build" } },
  });
}

async function fetchPublicBinance(symbol: string, interval: Timeframe, limit: number): Promise<OhlcBar[]> {
  const hosts = ["https://data-api.binance.vision", "https://api.binance.com"];
  let lastError = "Binance public API unreachable";

  for (const host of hosts) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 4500);
    try {
      const url = `${host}/api/v3/klines?symbol=${encodeURIComponent(symbol)}&interval=${encodeURIComponent(interval)}&limit=${limit}`;
      const res = await fetch(url, {
        signal: controller.signal,
        headers: { "User-Agent": "MarketRadarReadOnly/1.0" },
      });
      if (!res.ok) {
        lastError = `Binance HTTP ${res.status}`;
        continue;
      }
      const raw = (await res.json()) as unknown;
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
      lastError = err instanceof Error ? err.message : "Network error";
    } finally {
      clearTimeout(timer);
    }
  }
  throw new Error(lastError);
}

async function fetchPublicBybit(symbol: string, interval: Timeframe, limit: number): Promise<OhlcBar[]> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 4500);
  try {
    const url = `https://api.bybit.com/v5/market/kline?category=spot&symbol=${encodeURIComponent(symbol)}&interval=${encodeURIComponent(BYBIT_INTERVAL[interval])}&limit=${limit}`;
    const res = await fetch(url, {
      signal: controller.signal,
      headers: { "User-Agent": "MarketRadarReadOnly/1.0" },
    });
    if (!res.ok) throw new Error(`Bybit HTTP ${res.status}`);
    const data = (await res.json()) as { result?: { list?: unknown[] } };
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
  } finally {
    clearTimeout(timer);
  }
}

function aggregateBars(bars: OhlcBar[], targetIntervalMs: number): OhlcBar[] {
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

const YAHOO_COMMODITY_MAP: Record<string, { ticker: string; label: string }> = {
  XAUUSD: { ticker: "GC=F", label: "COMEX Gold Public Feed (GC=F)" },
  GOLD: { ticker: "GC=F", label: "COMEX Gold Public Feed (GC=F)" },
  XAGUSD: { ticker: "SI=F", label: "COMEX Silver Public Feed (SI=F)" },
};

const YAHOO_FOREX_MAP: Record<string, { ticker: string; label: string }> = {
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

const YAHOO_MARKET_MAP: Record<string, { ticker: string; label: string }> = {
  ...YAHOO_COMMODITY_MAP,
  ...YAHOO_FOREX_MAP,
};

async function fetchPublicYahooCommodity(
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
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(mapped.ticker)}?interval=${encodeURIComponent(yahooInterval)}&range=${encodeURIComponent(range)}`;
    const res = await fetch(url, {
      signal: controller.signal,
      headers: { "User-Agent": "Mozilla/5.0 (compatible; MarketRadarReadOnly/1.0)" },
    });
    if (!res.ok) throw new Error(`Yahoo Finance HTTP ${res.status}`);

    const data = (await res.json()) as {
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

    const result = data?.chart?.result?.[0];
    const ts = result?.timestamp;
    const q = result?.indicators?.quote?.[0];
    if (!Array.isArray(ts) || !q) throw new Error("Empty Yahoo chart response");

    const stepMs = INTERVAL_MS[interval === "4h" ? "1h" : interval];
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
      rawBars.push({
        time: openSec,
        closeTime: openSec * 1000 + stepMs,
        open: o,
        high: Math.max(h, o, c),
        low: Math.min(l, o, c),
        close: c,
        volume: typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : 0,
      });
    }

    const finalBars =
      interval === "4h" ? aggregateBars(rawBars, INTERVAL_MS["4h"]) : rawBars;
    const sliced = finalBars.slice(-limit);
    if (sliced.length < 60) throw new Error("Insufficient COMEX Gold bars returned");
    return { bars: sliced, venueUsed: mapped.label };
  } finally {
    clearTimeout(timer);
  }
}

type HistoricalInterval = "1d" | "4h" | "1h";
const ALLOWED_HIST_INTERVALS = new Set<HistoricalInterval>(["1d", "4h", "1h"]);

interface CachedHistoricalPayload {
  fetchedAtMs: number;
  venueUsed: string;
  bars: OhlcBar[];
  earliestUtc: string;
  latestUtc: string;
}

const HISTORICAL_CACHE = new Map<string, CachedHistoricalPayload>();
const HISTORICAL_CACHE_TTL_MS = 15 * 60_000;

function deduplicateAndSortBars(bars: OhlcBar[]): OhlcBar[] {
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

async function fetchHistoricalYahooCommodity(
  symbol: string,
  interval: HistoricalInterval,
  maxBars: number
): Promise<{ bars: OhlcBar[]; venueUsed: string }> {
  const mapped = YAHOO_MARKET_MAP[symbol];
  if (!mapped) throw new Error("Not a mapped commodity or forex symbol");

  const yahooInterval = interval === "4h" ? "1h" : interval;
  const range = interval === "1d" ? "max" : "2y";
  const nowSec = Math.floor(Date.now() / 1000);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 9000);
  try {
    const queryStr =
      interval === "1d"
        ? `period1=967766400&period2=${nowSec}&interval=1d`
        : `interval=${encodeURIComponent(yahooInterval)}&range=${encodeURIComponent(range)}`;
    const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(mapped.ticker)}?${queryStr}`;
    const res = await fetch(url, {
      signal: controller.signal,
      headers: { "User-Agent": "Mozilla/5.0 (compatible; MarketRadarReadOnly/1.0)" },
    });
    if (!res.ok) throw new Error(`Yahoo Finance historical HTTP ${res.status}`);

    const data = (await res.json()) as {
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

    const result = data?.chart?.result?.[0];
    const ts = result?.timestamp;
    const q = result?.indicators?.quote?.[0];
    if (!Array.isArray(ts) || !q) throw new Error("Empty Yahoo historical chart response");

    const stepMs = INTERVAL_MS[interval === "4h" ? "1h" : interval];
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
      rawBars.push({
        time: openSec,
        closeTime: openSec * 1000 + stepMs,
        open: o,
        high: Math.max(h, o, c),
        low: Math.min(l, o, c),
        close: c,
        volume: typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : 0,
      });
    }

    const aggregated =
      interval === "4h" ? aggregateBars(rawBars, INTERVAL_MS["4h"]) : rawBars;
    const cleaned = deduplicateAndSortBars(aggregated);
    const sliced = cleaned.length > maxBars ? cleaned.slice(-maxBars) : cleaned;
    if (sliced.length < 120) throw new Error("Insufficient historical COMEX bars returned");
    return {
      bars: sliced,
      venueUsed: `${mapped.label} (${range === "max" ? "Max History" : "2Y History"})`,
    };
  } finally {
    clearTimeout(timer);
  }
}

async function fetchPaginatedBinanceHistory(
  symbol: string,
  interval: HistoricalInterval,
  maxBars: number
): Promise<{ bars: OhlcBar[]; venueUsed: string }> {
  const hosts = ["https://data-api.binance.vision", "https://api.binance.com"];
  const effectiveSym =
    symbol === "XAUUSD" || symbol === "GOLD" || symbol === "XAUTUSDT"
      ? "PAXGUSDT"
      : symbol;

  const maxPages = Math.max(1, Math.min(8, Math.ceil(maxBars / 1000)));
  let lastError = "Binance historical API unreachable";

  for (const host of hosts) {
    try {
      const collected: OhlcBar[] = [];
      let endTimeMs: number | null = null;

      for (let page = 0; page < maxPages; page++) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 5000);
        try {
          const endParam = endTimeMs !== null ? `&endTime=${endTimeMs}` : "";
          const url = `${host}/api/v3/klines?symbol=${encodeURIComponent(effectiveSym)}&interval=${encodeURIComponent(interval)}&limit=1000${endParam}`;
          const res = await fetch(url, {
            signal: controller.signal,
            headers: { "User-Agent": "MarketRadarReadOnly/1.0" },
          });
          if (!res.ok) {
            lastError = `Binance historical HTTP ${res.status}`;
            break;
          }
          const raw = (await res.json()) as unknown;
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
            break; // Reached earliest available inception bar
          }
          endTimeMs = earliestOpenMs - 1;
        } finally {
          clearTimeout(timer);
        }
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

function isForexWeekendUtc(nowMs: number = Date.now()): boolean {
  const d = new Date(nowMs);
  const day = d.getUTCDay(); // 0=Sun, 5=Fri, 6=Sat
  const hour = d.getUTCHours();
  if (day === 6) return true;
  if (day === 5 && hour >= 22) return true;
  if (day === 0 && hour < 22) return true;
  return false;
}

async function createServer() {
  const isElectronRuntime = process.env.MARKET_RADAR_ELECTRON === "1";
  const app = express();
  app.disable("x-powered-by");
  // Render fronts the app with a single reverse proxy; trust exactly one hop so
  // req.ip / req.ips reflect the real client behind X-Forwarded-For and the
  // brute-force lockout key is not spoofable.
  app.set("trust proxy", 1);
  // Lightweight security headers. HSTS only when actually serving over HTTPS in prod.
  const isProdHeader = process.env.NODE_ENV === "production" || isElectronRuntime;
  app.use((req: Request, res: Response, next: NextFunction) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
    if (isProdHeader && req.secure) {
      res.setHeader(
        "Strict-Transport-Security",
        "max-age=63072000; includeSubDomains; preload"
      );
    }
    next();
  });
  app.use(express.json({ limit: "256kb" }));
  app.use(express.urlencoded({ extended: false, limit: "256kb" }));

  // Allow credentials only for exact APP_URL / matching host / packaged Electron loopback callers
  app.use((req: Request, res: Response, next: NextFunction) => {
    const origin = req.headers.origin;
    if (
      typeof origin === "string" &&
      isAllowedRequestOrigin({
        originHeader: origin,
        appUrl: process.env.APP_URL,
        publicSiteUrl: process.env.PUBLIC_SITE_URL,
        renderExternalUrl: process.env.RENDER_EXTERNAL_URL,
        forwardedHost: String(req.headers["x-forwarded-host"] || ""),
        host: String(req.headers.host || ""),
        forwardedProto: String(req.headers["x-forwarded-proto"] || ""),
        isElectronLoopback: isElectronRuntime,
      })
    ) {
      res.setHeader("Access-Control-Allow-Origin", origin);
      res.setHeader("Access-Control-Allow-Credentials", "true");
      res.setHeader("Vary", "Origin");
      res.setHeader("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS");
      res.setHeader("Access-Control-Allow-Headers", "Content-Type");
    }
    if (req.method === "OPTIONS") {
      res.status(204).end();
      return;
    }
    next();
  });

  const authGate = registerAuthAndSyncRoutes(app, { isElectronRuntime });
  // Durable ML/NN persistence (Firestore + local fallback), sharing the SAME
  // store (single firebase-admin app) as the auth/sync routes.
  const mlStore = registerMlRoutes(app, authGate, authGate.store);
  // Autonomous AI Trader (AAT) v1.0.0 — Spot Paper-Only Research Platform (/api/v1/*)
  const aatService = registerAatRoutes(app, authGate, authGate.store);
  // Autonomous Real-Market Multi-Generation Deep RL Trading Arena (4 RL bots + Calibrated AAT System)
  const arenaService = registerArenaRoutes(app, authGate, authGate.store, () => aatService.getArenaAatEvaluator());
  // Isolated Per-Market Deep Neural Specialists (strict symbol__timeframe separation, multi-year real history)
  const marketBrainService = registerMarketBrainRoutes(app, authGate, authGate.store);
  // Standalone 24/7 FVG Bot (Turso-synced config, paper trades, HTF 4H/1D trend filter & trigger alerts)
  const fvgService = registerFvgRoutes(app, authGate, authGate.store);

  const checkpointCoordinator = new ServerCheckpointCoordinator({
    authStore: authGate.store,
    mlStore,
    aatService,
    arenaService,
    fvgService,
  });
  checkpointCoordinator.startPeriodicLoop();
  registerCheckpointRoutes(app, authGate, checkpointCoordinator, authGate.store);

  // Full-Site Granular Admin Control Center (site config, emails, notifications, sessions, bots, AI, audit)
  const adminControlService = registerAdminControlRoutes(app, {
    store: authGate.store,
    authGate,
    arenaService,
    aatService,
    fvgService,
    marketBrainService,
    checkpointCoordinator,
  });
  await authGate.store.logDiagnostics();

  const handleLivenessCheck = (_req: Request, res: Response) => {
    // Strictly side-effect-free liveness check: no background cycles, no storage writes, no user data.
    res.setHeader("Cache-Control", "no-cache, no-store, must-revalidate, max-age=0");
    res.setHeader("Pragma", "no-cache");
    res.setHeader("Expires", "0");
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.status(200).json({
      status: "ok",
      ok: true,
      probe: "liveness",
      service: "market-radar",
      uptimeSec: Math.floor(process.uptime()),
      timestamp: new Date().toISOString(),
      readOnly: true,
      liveTrading: false,
      forexWeekend: isForexWeekendUtc(),
    });
  };

  const handleWakeAndLivenessCheck = (req: Request, res: Response) => {
    // Non-blocking wake hook for continuous 24/7 background learning in RAM (<0.1ms, zero DB I/O on the HTTP ping thread)
    arenaService.wakeFromHealthPing(true);
    aatService.wakeFromHealthPing(true);
    fvgService.wakeFromHealthPing(true);
    void authGate.store
      .getStatus()
      .then((status) => {
        logger.health("ok", {
          uptimeSec: Math.floor(process.uptime()),
          backendMode: status.storageBackend,
        });
      })
      .catch(() => {
        logger.health("ok", { uptimeSec: Math.floor(process.uptime()) });
      });
    handleLivenessCheck(req, res);
  };

  const handleReadinessCheck = async (_req: Request, res: Response) => {
    const storeStatus = await authGate.store.getStatus();
    const isProduction = process.env.NODE_ENV === "production" && !isElectronRuntime;
    const allowEphemeral = process.env.AAT_ALLOW_EPHEMERAL_FALLBACK === "1";
    const ready = !isProduction || storeStatus.storageBackend === "turso" || storeStatus.storageBackend === "firestore" || allowEphemeral;
    res.setHeader("Cache-Control", "no-cache, no-store, must-revalidate, max-age=0");
    res.setHeader("Pragma", "no-cache");
    res.setHeader("Expires", "0");
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.status(ready ? 200 : 503).json({
      status: ready ? "ready" : "degraded",
      ok: ready,
      probe: "readiness",
      service: "market-radar",
      storageBackend: storeStatus.storageBackend,
      uptimeSec: Math.floor(process.uptime()),
      timestamp: new Date().toISOString(),
      readOnly: true,
      liveTrading: false,
      geminiConfigured: Boolean(process.env.GEMINI_API_KEY?.trim()),
      forexWeekend: isForexWeekendUtc(),
    });
  };

  // Strictly side-effect-free pure liveness probes (zero DB I/O, zero trading side-effects)
  app.all(["/api/health/live", "/api/health/live/"], handleLivenessCheck);

  // Uptime pings and Render cronjob wake hooks (wakes in-memory loops in RAM, zero Firestore writes)
  app.all(
    [
      "/api/health",
      "/api/health/",
      "/health",
      "/health/",
      "/ping",
      "/ping/",
      "/api/ping",
      "/api/ping/",
    ],
    handleWakeAndLivenessCheck
  );
  app.all(["/api/health/ready", "/api/health/ready/"], handleReadinessCheck);

  app.get("/api/ohlcv", authGate.requireFullAuth, async (req: Request, res: Response) => {
    const venueRaw = String(req.query.venue || "binance").toLowerCase() as Venue;
    const backupRaw = String(req.query.backup || (venueRaw === "binance" ? "bybit" : "binance")).toLowerCase() as Venue;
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
          res.status(200).json({
            ok: false,
            weekendFallback: true,
            weekendNotice:
              "Forex spot markets are closed for the weekend (Fri 22:00 – Sun 22:00 UTC); synthetic multi-regime FX model active.",
            fallbackReason: "Forex weekend closure",
          });
          return;
        }
        weekendFallback = true;
        weekendNotice =
          "Forex/COMEX Gold is closed for the weekend (Fri 22:00 – Sun 22:00 UTC). Auto-switched to 24/7 PAXGUSDT / XAUTUSDT Gold feed.";
      } else {
        try {
          const marketRes = await fetchPublicYahooCommodity(symbolRaw, intervalRaw, limitNum);
          const lastBar = marketRes.bars[marketRes.bars.length - 1];
          const ageMs = lastBar ? nowMs - lastBar.closeTime : 0;
          // If COMEX Gold feed is > 6h stale on 1h/15m/5m, route Gold to 24/7 backup
          if (intervalRaw !== "1d" && ageMs > 6 * 3600_000 && (symbolRaw === "XAUUSD" || symbolRaw === "GOLD")) {
            weekendFallback = true;
            weekendNotice =
              "COMEX Gold feed appears paused/between sessions. Auto-switched to 24/7 PAXGUSDT / XAUTUSDT Gold backup.";
          } else {
            res.json({
              ok: true,
              venueUsed: marketRes.venueUsed,
              bars: marketRes.bars,
              weekendFallback: false,
              weekendNotice: null,
              latestBarUtc: lastBar ? new Date(lastBar.time * 1000).toISOString() : new Date().toISOString(),
            });
            return;
          }
        } catch (err) {
          lastReason = err instanceof Error ? err.message : "Yahoo Finance feed unavailable";
          if (isFxPair) {
            res.status(200).json({
              ok: false,
              weekendFallback: weekend,
              weekendNotice: weekend
                ? "Forex spot markets are closed for the weekend."
                : null,
              fallbackReason: lastReason,
            });
            return;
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

        res.json({
          ok: true,
          venueUsed,
          bars,
          weekendFallback,
          weekendNotice,
          latestBarUtc: lastBar ? new Date(lastBar.time * 1000).toISOString() : new Date().toISOString(),
        });
        return;
      } catch (err) {
        lastReason = err instanceof Error ? err.message : "Request failed";
      }
    }

    res.status(502).json({
      ok: false,
      fallbackReason: lastReason,
    });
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
      res.status(400).json({ ok: false, error: "Unsupported historical interval. Allowed: 1d, 4h, 1h." });
      return;
    }

    const cacheKey = `${symbolRaw}:${intervalRaw}:${maxBarsNum}`;
    const cached = HISTORICAL_CACHE.get(cacheKey);
    if (cached && Date.now() - cached.fetchedAtMs < HISTORICAL_CACHE_TTL_MS) {
      res.json({
        ok: true,
        symbol: symbolRaw,
        interval: intervalRaw,
        venueUsed: cached.venueUsed,
        bars: cached.bars,
        barCount: cached.bars.length,
        earliestUtc: cached.earliestUtc,
        latestUtc: cached.latestUtc,
        cached: true,
      });
      return;
    }

    let lastReason = "Historical feeds temporarily unavailable";

    // 1. Try Yahoo Finance multi-year history first for Gold / Silver / Forex
    if (YAHOO_MARKET_MAP[symbolRaw]) {
      try {
        const hist = await fetchHistoricalYahooCommodity(symbolRaw, intervalRaw, maxBarsNum);
        const earliestUtc = new Date(hist.bars[0].time * 1000).toISOString();
        const latestUtc = new Date(hist.bars[hist.bars.length - 1].time * 1000).toISOString();
        if (HISTORICAL_CACHE.size >= 24) {
          const oldestKey = HISTORICAL_CACHE.keys().next().value;
          if (oldestKey) HISTORICAL_CACHE.delete(oldestKey);
        }
        HISTORICAL_CACHE.set(cacheKey, {
          fetchedAtMs: Date.now(),
          venueUsed: hist.venueUsed,
          bars: hist.bars,
          earliestUtc,
          latestUtc,
        });
        res.json({
          ok: true,
          symbol: symbolRaw,
          interval: intervalRaw,
          venueUsed: hist.venueUsed,
          bars: hist.bars,
          barCount: hist.bars.length,
          earliestUtc,
          latestUtc,
          cached: false,
        });
        return;
      } catch (err) {
        lastReason = err instanceof Error ? err.message : "COMEX historical feed unavailable";
      }
    }

    // 2. Fallback / Primary for crypto & 24/7 Gold: Paginated Binance multi-year klines
    try {
      const hist = await fetchPaginatedBinanceHistory(symbolRaw, intervalRaw, maxBarsNum);
      const earliestUtc = new Date(hist.bars[0].time * 1000).toISOString();
      const latestUtc = new Date(hist.bars[hist.bars.length - 1].time * 1000).toISOString();
      if (HISTORICAL_CACHE.size >= 24) {
        const oldestKey = HISTORICAL_CACHE.keys().next().value;
        if (oldestKey) HISTORICAL_CACHE.delete(oldestKey);
      }
      HISTORICAL_CACHE.set(cacheKey, {
        fetchedAtMs: Date.now(),
        venueUsed: hist.venueUsed,
        bars: hist.bars,
        earliestUtc,
        latestUtc,
      });
      res.json({
        ok: true,
        symbol: symbolRaw,
        interval: intervalRaw,
        venueUsed: hist.venueUsed,
        bars: hist.bars,
        barCount: hist.bars.length,
        earliestUtc,
        latestUtc,
        cached: false,
      });
      return;
    } catch (err) {
      lastReason = err instanceof Error ? err.message : "Paginated Binance history unavailable";
    }

    res.status(502).json({
      ok: false,
      fallbackReason: lastReason,
    });
  });

  app.get("/api/gold-macro", authGate.requireFullAuth, async (_req: Request, res: Response) => {
    const fetchQuote = async (
      ticker: string
    ): Promise<{ price: number; changePct: number; series: Array<{ day: string; close: number }> } | null> => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 4500);
      try {
        const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(ticker)}?interval=1d&range=3mo`;
        const r = await fetch(url, {
          signal: controller.signal,
          headers: { "User-Agent": "Mozilla/5.0 (compatible; MarketRadarReadOnly/1.0)" },
        });
        if (!r.ok) return null;
        const j = (await r.json()) as {
          chart?: {
            result?: Array<{
              timestamp?: number[];
              meta?: { regularMarketPrice?: number; chartPreviousClose?: number; previousClose?: number };
              indicators?: { quote?: Array<{ close?: (number | null)[] }> };
            }>;
          };
        };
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
        const price =
          item?.meta?.regularMarketPrice ?? closes[closes.length - 1] ?? null;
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
      } finally {
        clearTimeout(timer);
      }
    };

    const fetchGoldRssNews = async () => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 4000);
      try {
        const rssUrl =
          "https://news.google.com/rss/search?q=gold+price+XAUUSD+OR+Federal+Reserve+yields&hl=en-US&gl=US&ceid=US:en";
        const r = await fetch(rssUrl, {
          signal: controller.signal,
          headers: { "User-Agent": "Mozilla/5.0 (compatible; MarketRadarReadOnly/1.0)" },
        });
        if (!r.ok) return [];
        const xml = await r.text();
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

        const bullWords = /\b(rally|rallies|surges|soars|record high|safe[- ]haven|rate cut|cuts rates|weaker dollar|inflation hedge|central bank buying|climbs|jumps)\b/i;
        const bearWords = /\b(falls|drops|plunges|slides|retreats|stronger dollar|hawkish|rate hike|yields surge|sell[- ]off|slumps|tumbles|pressure)\b/i;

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
            publishedAt: pubRaw ? new Date(pubRaw).toISOString() : new Date().toISOString(),
            link: safeLink,
            tone,
          });
        }
        return items;
      } catch {
        return [];
      } finally {
        clearTimeout(timer);
      }
    };

    const [dxy, us10y, vix, silver, gold, news] = await Promise.all([
      fetchQuote("DX-Y.NYB"),
      fetchQuote("^TNX"),
      fetchQuote("^VIX"),
      fetchQuote("SI=F"),
      fetchQuote("GC=F"),
      fetchGoldRssNews(),
    ]);

    const nowUtc = new Date().toISOString();
    const drivers = [];
    let score = 0;

    if (dxy) {
      const impact =
        dxy.changePct <= -0.15 ? "BULLISH_GOLD" : dxy.changePct >= 0.15 ? "BEARISH_GOLD" : "NEUTRAL";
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
        us10y.changePct <= -0.4 ? "BULLISH_GOLD" : us10y.changePct >= 0.4 ? "BEARISH_GOLD" : "NEUTRAL";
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
        vix.changePct >= 2.0 ? "BULLISH_GOLD" : vix.changePct <= -2.0 ? "BEARISH_GOLD" : "NEUTRAL";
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
        silver.changePct >= 0.35 ? "BULLISH_GOLD" : silver.changePct <= -0.35 ? "BEARISH_GOLD" : "NEUTRAL";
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

    // Extract any high-impact USD macro event mentions from recent live headlines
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
      res.status(200).json({ ok: false, error: "Macro providers temporarily unreachable" });
      return;
    }

    // Align trailing 3-month daily closes across Gold, DXY, and US10Y for Kalman state-space filtering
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

    res.json({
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
    });
  });

  /**
   * Read-only public Crypto Perpetual Microstructure proxy:
   * Fetches public Binance Futures Funding Rate, Open Interest History, Perp Taker Ratio,
   * and Spot Taker Volume for Spot vs Perp CVD divergence & crowded leverage detection.
   */
  app.get("/api/crypto-microstructure", authGate.requireFullAuth, async (req: Request, res: Response) => {
    const rawSym = String(req.query.symbol || "BTCUSDT").toUpperCase().trim();
    if (!SYMBOL_REGEX.test(rawSym) || !rawSym.endsWith("USDT")) {
      res.status(200).json({ ok: false, reason: "Symbol has no USDT perpetual derivatives pair." });
      return;
    }

    const fetchJson = async (url: string, timeoutMs = 3800): Promise<unknown> => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const r = await fetch(url, {
          signal: controller.signal,
          headers: { "User-Agent": "MarketRadarReadOnly/1.0" },
        });
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return await r.json();
      } finally {
        clearTimeout(timer);
      }
    };

    try {
      const symEnc = encodeURIComponent(rawSym);
      const [premiumRes, fundingHistRes, oiHistRes, perpTakerRes, spotKlinesRes] = await Promise.allSettled([
        fetchJson(`https://fapi.binance.com/fapi/v1/premiumIndex?symbol=${symEnc}`),
        fetchJson(`https://fapi.binance.com/fapi/v1/fundingRate?symbol=${symEnc}&limit=30`),
        fetchJson(`https://fapi.binance.com/futures/data/openInterestHist?symbol=${symEnc}&period=1h&limit=30`),
        fetchJson(`https://fapi.binance.com/futures/data/takerlongshortRatio?symbol=${symEnc}&period=1h&limit=24`),
        fetchJson(`https://data-api.binance.vision/api/v3/klines?symbol=${symEnc}&interval=1h&limit=24`),
      ]);

      const prem =
        premiumRes.status === "fulfilled" && premiumRes.value && typeof premiumRes.value === "object"
          ? (premiumRes.value as { lastFundingRate?: string; markPrice?: string; indexPrice?: string })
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
        res.status(200).json({ ok: false, reason: "Perpetual futures feed unreachable or unsupported pair." });
        return;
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
          if (Number.isFinite(totalBase) && totalBase > 0 && Number.isFinite(takerBuyBase)) {
            totalVol += totalBase;
            netTaker += takerBuyBase - (totalBase - takerBuyBase);
          }
        }
        if (totalVol > 0) spotCvdNorm = netTaker / totalVol; // -1..+1
      }

      let perpCvdNorm = 0;
      if (perpRatios.length > 0) {
        const recent = perpRatios.slice(-8);
        const avgRatio = recent.reduce((a, b) => a + b, 0) / recent.length;
        // Map buy/sell ratio (e.g. 1.25 vs 0.80) into signed [-1, 1]
        perpCvdNorm = Math.max(-1, Math.min(1, (avgRatio - 1) / (avgRatio + 1)));
      }

      const markPx = prem?.markPrice ? Number(prem.markPrice) : NaN;
      const indexPx = prem?.indexPrice ? Number(prem.indexPrice) : NaN;
      const basisPct =
        Number.isFinite(markPx) && Number.isFinite(indexPx) && indexPx > 0
          ? ((markPx - indexPx) / indexPx) * 100
          : 0;

      res.json({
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
      });
    } catch (err) {
      res.status(200).json({
        ok: false,
        reason: err instanceof Error ? err.message : "Crypto perpetual feed unavailable",
      });
    }
  });

  app.post("/api/briefing", authGate.requireCsrfOrigin, authGate.requireFullAuth, async (req: Request, res: Response) => {
    const authRole =
      (req as Request & { authSession?: { user?: { role?: "admin" | "member" } } }).authSession?.user?.role === "admin"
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
        error: "Gemini API key is not configured on this server — showing deterministic template briefing.",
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
              summary: { type: "string", description: "2-3 sentence calm summary of current regime and setup." },
              contradictions: {
                type: "array",
                items: { type: "string" },
                description: "1-3 concrete contradictions or alignment checks across indicators, regime, and drift.",
              },
              keyRisks: {
                type: "array",
                items: { type: "string" },
                description: "2-3 key structural or statistical risks.",
              },
              checklist: {
                type: "array",
                items: { type: "string" },
                description: "2-3 objective read-only verification items before trusting the signal.",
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
          contradictions: Array.isArray(parsed.contradictions) ? parsed.contradictions.map(String) : [],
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
  });

  const isProd = process.env.NODE_ENV === "production" || isElectronRuntime;
  const distCandidates = [
    process.env.MARKET_RADAR_DIST_DIR,
    path.join(currentDir, "dist"),
    path.join(currentDir, "..", "dist"),
  ].filter((p): p is string => Boolean(p && p.trim()));
  const distDir =
    distCandidates.find((d) => fs.existsSync(path.join(d, "index.html"))) ??
    path.join(currentDir, "dist");

  const serverBootAtUtc = new Date().toISOString();
  const devBuildId =
    process.env.MARKET_RADAR_DEV_BUILD_ID || `dev-${Date.now().toString(36)}`;
  if (!isProd && !process.env.MARKET_RADAR_DEV_BUILD_ID) {
    process.env.MARKET_RADAR_DEV_BUILD_ID = devBuildId;
  }

  const readCurrentAppVersion = (): { buildId: string; builtAtUtc: string; mode: "prod" | "dev" } => {
    if (isProd) {
      const versionFile = path.join(distDir, "app-version.json");
      try {
        if (fs.existsSync(versionFile)) {
          const parsed = JSON.parse(fs.readFileSync(versionFile, "utf-8")) as {
            buildId?: unknown;
            builtAtUtc?: unknown;
          };
          if (typeof parsed.buildId === "string" && parsed.buildId.trim()) {
            return {
              buildId: parsed.buildId.trim(),
              builtAtUtc:
                typeof parsed.builtAtUtc === "string" ? parsed.builtAtUtc : serverBootAtUtc,
              mode: "prod",
            };
          }
        }
        const indexPath = path.join(distDir, "index.html");
        if (fs.existsSync(indexPath)) {
          const stat = fs.statSync(indexPath);
          return {
            buildId: `prod-${Math.floor(stat.mtimeMs).toString(36)}`,
            builtAtUtc: stat.mtime.toISOString(),
            mode: "prod",
          };
        }
      } catch {
        // fall through to boot build id
      }
      return {
        buildId: `prod-${serverBootAtUtc.replace(/[-:.TZ]/g, "").slice(0, 14)}`,
        builtAtUtc: serverBootAtUtc,
        mode: "prod",
      };
    }
    return {
      buildId: devBuildId,
      builtAtUtc: serverBootAtUtc,
      mode: "dev",
    };
  };

  app.get("/api/app-version", (_req: Request, res: Response) => {
    res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate, proxy-revalidate");
    res.setHeader("Pragma", "no-cache");
    res.setHeader("Expires", "0");
    const ver = readCurrentAppVersion();
    res.json({
      ok: true,
      buildId: ver.buildId,
      builtAtUtc: ver.builtAtUtc,
      mode: ver.mode,
      serverTimeUtc: new Date().toISOString(),
    });
  });

  if (!isProd) {
    // Serve a zero-WebSocket /@vite/client shim so Vite 8's client never attempts
    // a failing HMR WebSocket connection when HMR/WS is disabled.
    app.get("/@vite/client", (_req: Request, res: Response) => {
      res.type("application/javascript").send(`
const sheetsMap = new Map();
export function updateStyle(id, content) {
  let style = sheetsMap.get(id);
  if (!style) {
    style = document.createElement("style");
    style.setAttribute("type", "text/css");
    style.setAttribute("data-vite-dev-id", id);
    style.textContent = content;
    document.head.appendChild(style);
    sheetsMap.set(id, style);
  } else {
    style.textContent = content;
  }
}
export function removeStyle(id) {
  const style = sheetsMap.get(id);
  if (style) {
    document.head.removeChild(style);
    sheetsMap.delete(id);
  }
}
export function createHotContext() {
  return {
    data: {},
    accept() {},
    acceptExports() {},
    dispose() {},
    prune() {},
    decline() {},
    invalidate() {},
    on() {},
    off() {},
    send() {},
  };
}
export function injectQuery(url, queryToInject) {
  if (!url || !queryToInject) return url;
  const sep = url.includes("?") ? "&" : "?";
  return url + sep + queryToInject;
}
export class ErrorOverlay {}
`);
    });

    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: false, ws: false },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else if (fs.existsSync(distDir)) {
    const noCacheNames = new Set([
      "index.html",
      "sw.js",
      "registerSW.js",
      "manifest.webmanifest",
      "app-version.json",
    ]);
    app.use(
      express.static(distDir, {
        setHeaders: (res, filePath) => {
          const baseName = path.basename(filePath);
          if (noCacheNames.has(baseName) || baseName.startsWith("workbox-")) {
            res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate, proxy-revalidate");
            res.setHeader("Pragma", "no-cache");
            res.setHeader("Expires", "0");
          } else if (filePath.includes(`${path.sep}assets${path.sep}`)) {
            res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
          }
        },
      })
    );
    app.get("*", (req: Request, res: Response) => {
      const p = req.path;
      if (p.startsWith("/api/")) {
        res.status(404).json({ error: "Not found" });
        return;
      }
      if (p.startsWith("/auth/")) {
        res.status(404).end();
        return;
      }
      res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate, proxy-revalidate");
      res.setHeader("Pragma", "no-cache");
      res.setHeader("Expires", "0");
      res.sendFile(path.join(distDir, "index.html"));
    });
  }

  // Central API error handler for unhandled 5xx exceptions
  app.use((err: unknown, req: Request, res: Response, next: NextFunction) => {
    const status = typeof (err as { status?: unknown })?.status === "number"
      ? (err as { status: number }).status
      : 500;
    if (status >= 500) {
      logger.apiError(`${req.method} ${req.path} failed with status ${status}`, err, {
        method: req.method,
        path: req.path,
        status,
      });
    }
    if (res.headersSent) {
      return next(err);
    }
    res.status(status).json({
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    });
  });

  const httpServer = app.listen(PORT, HOST, () => {
    const addr = httpServer.address();
    const actualPort = typeof addr === "object" && addr ? addr.port : PORT;
    console.log(`Market Radar (Read-Only) listening on http://${HOST}:${actualPort}`);
    logger.boot("Market Radar server listening", {
      host: HOST,
      port: actualPort,
      nodeEnv: process.env.NODE_ENV || "development",
      platform: process.platform,
      pid: process.pid,
    });
    if (isElectronRuntime) {
      console.log(`MARKET_RADAR_SERVER_READY ${JSON.stringify({ host: HOST, port: actualPort })}`);
    }
  });

  let isShuttingDown = false;
  const gracefulShutdown = async (signal: string) => {
    if (isShuttingDown) return;
    isShuttingDown = true;
    const reason = signal === "SIGTERM" ? "sigterm-shutdown" : "sigint-shutdown";
    console.log(`[server] Received ${signal} — flushing dirty state to storage before exit...`);
    logger.syncFlush(`Received ${signal} — initiating graceful shutdown flush`, { signal, reason });
    try {
      const shutdownTimer = setTimeout(() => {
        logger.fatal("Shutdown flush timed out after 8s — forcing exit");
        console.warn("[server] Shutdown flush timed out after 8s — forcing exit.");
        process.exit(0);
      }, 8000);
      if (typeof shutdownTimer.unref === "function") shutdownTimer.unref();

      await adminControlService.flushAdminDocs();
      await checkpointCoordinator.flushAll({ force: true, reason });
      checkpointCoordinator.stopPeriodicLoop();
      aatService.stopBackgroundSchedulerLoop();
      fvgService.stopBackgroundLoop();
    } catch (err) {
      logger.syncError("Shutdown flush error", err, { signal });
      console.error("[server] Shutdown flush error:", err);
    }
    httpServer.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 1000).unref();
  };
  process.on("SIGTERM", () => void gracefulShutdown("SIGTERM"));
  process.on("SIGINT", () => void gracefulShutdown("SIGINT"));
}

process.on("unhandledRejection", (reason: unknown) => {
  logger.fatal("Unhandled promise rejection in Node process", reason);
});

process.on("uncaughtException", (err: Error) => {
  logger.fatal("Uncaught exception in Node process", err);
});

createServer().catch((err) => {
  logger.fatal("Failed to start Market Radar server", err);
  console.error("Failed to start Market Radar server:", err);
  process.exit(1);
});
