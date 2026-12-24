/**
 * Real-Market Autonomous Trading Arena Server Runtime.
 *
 * Engineered strictly for Render Free Tier (512 MB RAM, shared CPU, ephemeral disk, /api/health cronjob):
 * - 100% real market data (Binance Spot/Futures, Bybit Spot, Yahoo COMEX/Forex). ZERO synthetic fallback.
 * - Closed/unreachable markets (e.g., Forex on weekend) are cleanly skipped; Gold switches to 24/7 PAXGUSDT.
 * - Non-blocking `/api/health` heartbeat hook (`wakeFromHealthPing`) returns immediately (<1ms).
 * - Single-flight mutex + cooldown gate + throttled Firestore flush (<200 writes/day).
 */

import { TradingArenaEngine, type ArenaAatEvaluator, type RealMarketFeedInput } from "../../src/quant/arenaEngine";
import type {
  ArenaConfig,
  ArenaMicroContext,
  ArenaSkippedMarketInfo,
  ArenaStatePayload,
} from "../../src/quant/arenaTypes";
import type { OhlcBar, Timeframe } from "../../src/quant/types";
import type { ArenaStore } from "./arenaStore";
import {
  dispatchArenaEvents,
  getArenaAlertsRuntimeStatus,
  sendArenaTestAlert,
} from "./arenaAlerts";
import { logger } from "../logger";

const INTERVAL_MS: Record<Timeframe, number> = {
  "5m": 5 * 60_000,
  "15m": 15 * 60_000,
  "1h": 60 * 60_000,
  "4h": 4 * 60 * 60_000,
  "1d": 24 * 60 * 60_000,
};

const YAHOO_MAP: Record<string, { ticker: string; label: string; isForex: boolean }> = {
  XAUUSD: { ticker: "GC=F", label: "COMEX Gold (GC=F)", isForex: false },
  GOLD: { ticker: "GC=F", label: "COMEX Gold (GC=F)", isForex: false },
  XAGUSD: { ticker: "SI=F", label: "COMEX Silver (SI=F)", isForex: false },
  EURUSD: { ticker: "EURUSD=X", label: "Forex Spot (EUR/USD)", isForex: true },
  GBPUSD: { ticker: "GBPUSD=X", label: "Forex Spot (GBP/USD)", isForex: true },
  USDJPY: { ticker: "USDJPY=X", label: "Forex Spot (USD/JPY)", isForex: true },
  AUDUSD: { ticker: "AUDUSD=X", label: "Forex Spot (AUD/USD)", isForex: true },
  USDCAD: { ticker: "USDCAD=X", label: "Forex Spot (USD/CAD)", isForex: true },
  USDCHF: { ticker: "USDCHF=X", label: "Forex Spot (USD/CHF)", isForex: true },
  NZDUSD: { ticker: "NZDUSD=X", label: "Forex Spot (NZD/USD)", isForex: true },
  EURJPY: { ticker: "EURJPY=X", label: "Forex Spot (EUR/JPY)", isForex: true },
  GBPJPY: { ticker: "GBPJPY=X", label: "Forex Spot (GBP/JPY)", isForex: true },
};

export const ARENA_CHECKPOINT_INTERVAL_MS = 30 * 60_000; // strict max 1 routine flush / 30m
const MIN_MANUAL_TICK_GAP_MS = 20_000; // prevent spamming live exchange APIs

function isForexWeekendUtc(nowMs = Date.now()): boolean {
  const d = new Date(nowMs);
  const day = d.getUTCDay();
  const hour = d.getUTCHours();
  if (day === 6) return true;
  if (day === 5 && hour >= 22) return true;
  if (day === 0 && hour < 22) return true;
  return false;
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

async function fetchJsonWithTimeout(url: string, timeoutMs = 4200): Promise<unknown> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: { "User-Agent": "Mozilla/5.0 (compatible; MarketRadarArena/1.0)" },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

async function fetchBinanceBars(symbol: string, tf: Timeframe, limit: number): Promise<OhlcBar[]> {
  const hosts = ["https://data-api.binance.vision", "https://api.binance.com"];
  let lastErr = "Binance unreachable";
  for (const host of hosts) {
    try {
      const raw = (await fetchJsonWithTimeout(
        `${host}/api/v3/klines?symbol=${encodeURIComponent(symbol)}&interval=${encodeURIComponent(tf)}&limit=${limit}`
      )) as unknown;
      if (!Array.isArray(raw)) continue;
      const bars: OhlcBar[] = [];
      for (const row of raw) {
        if (!Array.isArray(row) || row.length < 7) continue;
        const c = Number(row[4]);
        if (!Number.isFinite(c) || c <= 0) continue;
        bars.push({
          time: Math.floor(Number(row[0]) / 1000),
          closeTime: Number(row[6]),
          open: Number(row[1]),
          high: Number(row[2]),
          low: Number(row[3]),
          close: c,
          volume: Number(row[5]),
        });
      }
      // Drop unclosed final candle strictly to keep decisions causal
      const nowMs = Date.now();
      const closed = bars.filter((b) => b.closeTime <= nowMs + 5000);
      if (closed.length >= 60) return closed;
    } catch (err) {
      lastErr = err instanceof Error ? err.message : "Binance error";
    }
  }
  throw new Error(lastErr);
}

async function fetchBybitBars(symbol: string, tf: Timeframe, limit: number): Promise<OhlcBar[]> {
  const mapTf: Record<Timeframe, string> = { "5m": "5", "15m": "15", "1h": "60", "4h": "240", "1d": "D" };
  const data = (await fetchJsonWithTimeout(
    `https://api.bybit.com/v5/market/kline?category=spot&symbol=${encodeURIComponent(symbol)}&interval=${mapTf[tf]}&limit=${limit}`
  )) as { result?: { list?: unknown[] } };
  const list = data?.result?.list;
  if (!Array.isArray(list)) throw new Error("Empty Bybit payload");
  const stepMs = INTERVAL_MS[tf];
  const bars: OhlcBar[] = [];
  for (const row of list) {
    if (!Array.isArray(row) || row.length < 6) continue;
    const openMs = Number(row[0]);
    const c = Number(row[4]);
    if (!Number.isFinite(c) || c <= 0) continue;
    bars.push({
      time: Math.floor(openMs / 1000),
      closeTime: openMs + stepMs,
      open: Number(row[1]),
      high: Number(row[2]),
      low: Number(row[3]),
      close: c,
      volume: Number(row[5]),
    });
  }
  bars.sort((a, b) => a.time - b.time);
  const closed = bars.filter((b) => b.closeTime <= Date.now() + 5000);
  if (closed.length < 60) throw new Error("Insufficient Bybit closed bars");
  return closed;
}

async function fetchYahooBars(symbol: string, tf: Timeframe, limit: number, wideHistory = false): Promise<{ bars: OhlcBar[]; venueUsed: string }> {
  const info = YAHOO_MAP[symbol];
  if (!info) throw new Error("Unmapped Yahoo symbol");
  const yahooTf = tf === "4h" ? "1h" : tf;
  const range = wideHistory
    ? tf === "1d"
      ? "2y"
      : tf === "15m" || tf === "5m"
        ? "1mo"
        : "6mo"
    : tf === "5m"
      ? "5d"
      : tf === "4h"
        ? "3mo"
        : tf === "1d"
          ? "1y"
          : "1mo";

  const data = (await fetchJsonWithTimeout(
    `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(info.ticker)}?interval=${encodeURIComponent(yahooTf)}&range=${encodeURIComponent(range)}`,
    5000
  )) as {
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
  if (!Array.isArray(ts) || !q) throw new Error("Empty Yahoo response");

  const stepMs = INTERVAL_MS[tf === "4h" ? "1h" : tf];
  const bars: OhlcBar[] = [];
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
    bars.push({
      time: openSec,
      closeTime: openSec * 1000 + stepMs,
      open: o,
      high: Math.max(h, o, c),
      low: Math.min(l, o, c),
      close: c,
      volume: typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : 0,
    });
  }
  const finalBars = (tf === "4h" ? aggregate4hBars(bars) : bars).slice(-limit);
  if (finalBars.length < 60) throw new Error("Insufficient Yahoo bars");
  return { bars: finalBars, venueUsed: info.label };
}

async function fetchCryptoMicro(symbol: string): Promise<ArenaMicroContext> {
  if (!symbol.endsWith("USDT")) return {};
  try {
    const symEnc = encodeURIComponent(symbol);
    const [premRes, takerRes] = await Promise.allSettled([
      fetchJsonWithTimeout(`https://fapi.binance.com/fapi/v1/premiumIndex?symbol=${symEnc}`, 3200),
      fetchJsonWithTimeout(
        `https://fapi.binance.com/futures/data/takerlongshortRatio?symbol=${symEnc}&period=1h&limit=4`,
        3200
      ),
    ]);
    let fundingRate8hPct: number | null = null;
    if (premRes.status === "fulfilled" && premRes.value && typeof premRes.value === "object") {
      const fr = Number((premRes.value as { lastFundingRate?: string }).lastFundingRate);
      if (Number.isFinite(fr)) fundingRate8hPct = Math.round(fr * 100000) / 1000;
    }
    let takerBuySellRatio: number | null = null;
    if (takerRes.status === "fulfilled" && Array.isArray(takerRes.value) && takerRes.value.length > 0) {
      const last = takerRes.value[takerRes.value.length - 1] as { buySellRatio?: string };
      const r = Number(last?.buySellRatio);
      if (Number.isFinite(r) && r > 0) takerBuySellRatio = Math.round(r * 1000) / 1000;
    }
    return { fundingRate8hPct, takerBuySellRatio };
  } catch {
    return {};
  }
}

async function fetchGoldMacroContext(): Promise<ArenaMicroContext> {
  const getChange = async (ticker: string): Promise<number | null> => {
    try {
      const data = (await fetchJsonWithTimeout(
        `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(ticker)}?interval=1d&range=5d`,
        3200
      )) as {
        chart?: {
          result?: Array<{ indicators?: { quote?: Array<{ close?: (number | null)[] }> } }>;
        };
      };
      const closes = (data?.chart?.result?.[0]?.indicators?.quote?.[0]?.close ?? []).filter(
        (v): v is number => typeof v === "number" && Number.isFinite(v) && v > 0
      );
      if (closes.length < 2) return null;
      const prev = closes[closes.length - 2];
      const curr = closes[closes.length - 1];
      return Math.round(((curr - prev) / prev) * 10000) / 100;
    } catch {
      return null;
    }
  };
  const [dxyChangePct, us10yChangePct] = await Promise.all([getChange("DX-Y.NYB"), getChange("^TNX")]);
  return { dxyChangePct, us10yChangePct };
}

export class ArenaService {
  private readonly engine = new TradingArenaEngine();
  private hydrated = false;
  private hydratePromise: Promise<void> | null = null;
  private tickRunning = false;
  private lastTickFinishedMs = 0;
  private lastFlushMs = 0;
  private internalTimer: ReturnType<typeof setInterval> | null = null;

  constructor(
    private readonly store: ArenaStore,
    private readonly getAatEvaluator?: () => ArenaAatEvaluator
  ) {}

  public async ensureHydrated(): Promise<void> {
    if (this.hydrated) return;
    if (this.hydratePromise) return this.hydratePromise;
    this.hydratePromise = (async () => {
      try {
        const saved = await this.store.load();
        if (saved) this.engine.hydrateFromPersistence(saved);
        this.hydrated = true;
      } catch (err) {
        console.warn("[arenaService] hydration error:", err instanceof Error ? err.message : err);
        this.hydrated = true;
      } finally {
        this.hydratePromise = null;
      }
    })();
    return this.hydratePromise;
  }

  public startBackgroundBackupLoop(): void {
    if (this.internalTimer) return;
    // Lightweight fallback poll every 60s when Render container is awake; respects cooldown strictly
    this.internalTimer = setInterval(() => {
      this.wakeFromHealthPing(false);
    }, 60_000);
    if (typeof this.internalTimer.unref === "function") {
      this.internalTimer.unref();
    }
  }

  /**
   * Non-blocking hook called by `GET /api/health` (cronjob ping).
   * Returns synchronously in <0.1ms — NEVER blocks the HTTP health response!
   */
  public wakeFromHealthPing(recordHealthTimestamp = true): void {
    if (recordHealthTimestamp) {
      this.engine.lastHealthWakeAtUtc = new Date().toISOString();
    }
    if (this.tickRunning) return;
    const cooldownMs = this.engine.config.tickCooldownSec * 1000;
    if (this.hydrated && !this.engine.config.enabled) return;
    if (this.lastTickFinishedMs > 0 && Date.now() - this.lastTickFinishedMs < cooldownMs) {
      return;
    }

    setImmediate(() => {
      void this.runTick({ source: "cron", force: false });
    });
  }

  private async fetchAllRealFeeds(
    symbols: string[],
    tf: Timeframe,
    limit: number,
    wideHistory = false
  ): Promise<{ feeds: RealMarketFeedInput[]; skipped: ArenaSkippedMarketInfo[] }> {
    const feeds: RealMarketFeedInput[] = [];
    const skipped: ArenaSkippedMarketInfo[] = [];
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const weekend = isForexWeekendUtc(nowMs);

    const hasGold = symbols.some((s) => s === "XAUUSD" || s === "GOLD" || s === "PAXGUSDT" || s === "XAUTUSDT");
    const goldMacro = hasGold ? await fetchGoldMacroContext() : {};

    // Fetch strictly in small batches of 2 to keep Render Free Tier RAM/CPU calm
    for (let i = 0; i < symbols.length; i += 2) {
      const batch = symbols.slice(i, i + 2);
      const results = await Promise.allSettled(
        batch.map(async (sym): Promise<{ feed?: RealMarketFeedInput; skip?: ArenaSkippedMarketInfo }> => {
          const yInfo = YAHOO_MAP[sym];

          // 1. Forex pairs closed on weekend — NEVER substitute synthetic bars
          if (yInfo?.isForex && weekend) {
            return {
              skip: {
                symbol: sym,
                reason: "Forex market closed (weekend) — skipped cleanly (real data only).",
                checkedAtUtc: nowIso,
              },
            };
          }

          // 2. Gold/Silver/Forex via Yahoo Finance when open
          if (yInfo && !(sym === "XAUUSD" && weekend) && !(sym === "GOLD" && weekend)) {
            try {
              const yr = await fetchYahooBars(sym, tf, limit, wideHistory);
              const lastBar = yr.bars[yr.bars.length - 1];
              const ageHours = lastBar ? (nowMs - lastBar.closeTime) / 3600_000 : 0;
              if (tf !== "1d" && ageHours > 10 && yInfo.isForex) {
                return {
                  skip: {
                    symbol: sym,
                    reason: "Forex live feed stale/closed — skipped (real data only).",
                    checkedAtUtc: nowIso,
                  },
                };
              }
              if (!(tf !== "1d" && ageHours > 8 && (sym === "XAUUSD" || sym === "GOLD"))) {
                return {
                  feed: {
                    symbol: sym,
                    executionSymbol: sym,
                    venueUsed: yr.venueUsed,
                    bars: yr.bars,
                    micro: sym === "XAUUSD" || sym === "GOLD" ? goldMacro : {},
                  },
                };
              }
            } catch (err) {
              if (yInfo.isForex) {
                return {
                  skip: {
                    symbol: sym,
                    reason: `Real FX feed unreachable (${err instanceof Error ? err.message : "timeout"}).`,
                    checkedAtUtc: nowIso,
                  },
                };
              }
            }
          }

          // 3. Crypto & 24/7 Gold Proxy (XAUUSD/GOLD -> PAXGUSDT / XAUTUSDT real spot)
          const execSym = sym === "XAUUSD" || sym === "GOLD" ? "PAXGUSDT" : sym;
          try {
            const bars = await fetchBinanceBars(execSym, tf, limit);
            const micro =
              sym === "XAUUSD" || sym === "GOLD"
                ? goldMacro
                : await fetchCryptoMicro(execSym);
            return {
              feed: {
                symbol: sym,
                executionSymbol: execSym,
                venueUsed:
                  execSym !== sym
                    ? `Binance ${execSym} (Real 24/7 Gold)`
                    : `Binance Spot (${execSym})`,
                bars,
                micro,
              },
            };
          } catch {
            // Backup: Bybit real public spot feed
            try {
              const bybitSym = sym === "XAUUSD" || sym === "GOLD" ? "XAUTUSDT" : execSym;
              const bars = await fetchBybitBars(bybitSym, tf, limit);
              return {
                feed: {
                  symbol: sym,
                  executionSymbol: bybitSym,
                  venueUsed:
                    bybitSym !== sym
                      ? `Bybit ${bybitSym} (Real 24/7 Gold)`
                      : `Bybit Spot (${bybitSym})`,
                  bars,
                  micro: sym === "XAUUSD" || sym === "GOLD" ? goldMacro : {},
                },
              };
            } catch (err2) {
              return {
                skip: {
                  symbol: sym,
                  reason: `All real feeds unreachable (${err2 instanceof Error ? err2.message : "network error"}).`,
                  checkedAtUtc: nowIso,
                },
              };
            }
          }
        })
      );

      for (const r of results) {
        if (r.status === "fulfilled") {
          if (r.value.feed) feeds.push(r.value.feed);
          if (r.value.skip) skipped.push(r.value.skip);
        }
      }
    }

    return { feeds, skipped };
  }

  public isDirty(): boolean {
    return this.hydrated && this.engine.isDirty();
  }

  public getLastFlushAtMs(): number {
    return this.lastFlushMs;
  }

  public async flushToStorage(force = false): Promise<{
    flushed: boolean;
    skippedClean?: boolean;
    throttled?: boolean;
    error?: string;
  }> {
    if (!this.hydrated || !this.engine.isDirty()) {
      return { flushed: false, skippedClean: true };
    }
    const nowMs = Date.now();
    if (!force && this.lastFlushMs > 0 && nowMs - this.lastFlushMs < ARENA_CHECKPOINT_INTERVAL_MS) {
      return { flushed: false, throttled: true };
    }
    try {
      const snap = this.engine.exportForPersistence();
      await this.store.save(snap, true);
      this.engine.markClean();
      this.lastFlushMs = nowMs;
      return { flushed: true };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.warn("[arenaService] save error:", msg);
      return { flushed: false, error: msg };
    }
  }

  public async runTick(opts: { source: "cron" | "manual"; force: boolean }): Promise<{
    ok: boolean;
    busy?: boolean;
    skippedCooldown?: boolean;
    tradesOpened: number;
    tradesClosed: number;
    evolved: boolean;
    durationMs: number;
    state: ArenaStatePayload;
  }> {
    await this.ensureHydrated();
    const status = await this.store.getStatus();

    if (this.tickRunning) {
      return {
        ok: false,
        busy: true,
        tradesOpened: 0,
        tradesClosed: 0,
        evolved: false,
        durationMs: 0,
        state: this.engine.toApiPayload({ ...status, isTickRunning: true }),
      };
    }

    if (!opts.force && !this.engine.config.enabled) {
      return {
        ok: true,
        skippedCooldown: true,
        tradesOpened: 0,
        tradesClosed: 0,
        evolved: false,
        durationMs: 0,
        state: this.engine.toApiPayload({ ...status, isTickRunning: false }),
      };
    }

    const minGap = opts.force ? MIN_MANUAL_TICK_GAP_MS : this.engine.config.tickCooldownSec * 1000;
    if (this.lastTickFinishedMs > 0 && Date.now() - this.lastTickFinishedMs < minGap) {
      return {
        ok: true,
        skippedCooldown: true,
        tradesOpened: 0,
        tradesClosed: 0,
        evolved: false,
        durationMs: 0,
        state: this.engine.toApiPayload({ ...status, isTickRunning: false }),
      };
    }

    this.tickRunning = true;
    try {
      const { feeds, skipped } = await this.fetchAllRealFeeds(
        this.engine.config.symbols,
        this.engine.config.timeframe,
        180,
        false
      );
      const tickRes = this.engine.processLiveTick({
        feeds,
        skipped,
        stochastic: true,
        aatEvaluator: this.getAatEvaluator?.(),
      });
      this.lastTickFinishedMs = Date.now();

      // Keep tick state strictly in server RAM (`dirty = true`); periodic 30m checkpoint,
      // explicit Save Data click, or graceful shutdown will flush to Firestore.

      // Fire-and-forget Email/Telegram alerts (never blocks API or /api/health cron)
      const pendingEvents = this.engine.drainPendingEvents();
      if (pendingEvents.length > 0) {
        void dispatchArenaEvents(pendingEvents, this.engine.config.alerts);
      }

      logger.learnCycle("Arena tick completed", {
        source: opts.source,
        tradesOpened: tickRes.tradesOpened,
        tradesClosed: tickRes.tradesClosed,
        evolved: tickRes.evolved,
        durationMs: tickRes.durationMs,
        dirty: this.engine.isDirty(),
      });

      return {
        ok: true,
        ...tickRes,
        state: this.engine.toApiPayload({ ...status, isTickRunning: false }),
      };
    } catch (err) {
      logger.learnError("Arena tick error", err, { source: opts.source });
      throw err;
    } finally {
      this.tickRunning = false;
    }
  }

  public async runWarmStart(): Promise<{
    ok: boolean;
    busy?: boolean;
    barsProcessed: number;
    transitionsLearned: number;
    state: ArenaStatePayload;
  }> {
    await this.ensureHydrated();
    const status = await this.store.getStatus();
    if (this.tickRunning) {
      return {
        ok: false,
        busy: true,
        barsProcessed: 0,
        transitionsLearned: 0,
        state: this.engine.toApiPayload({ ...status, isTickRunning: true }),
      };
    }
    this.tickRunning = true;
    try {
      const { feeds } = await this.fetchAllRealFeeds(
        this.engine.config.symbols.slice(0, 6),
        this.engine.config.timeframe,
        360,
        true
      );
      const res = this.engine.warmStartFromRealHistory(feeds, 85);
      return {
        ok: true,
        ...res,
        state: this.engine.toApiPayload({ ...status, isTickRunning: false }),
      };
    } finally {
      this.tickRunning = false;
    }
  }

  public async evolveNow(): Promise<{ state: ArenaStatePayload }> {
    await this.ensureHydrated();
    this.engine.evolveGeneration("MANUAL_EVOLVE");
    const pendingEvents = this.engine.drainPendingEvents();
    if (pendingEvents.length > 0) {
      void dispatchArenaEvents(pendingEvents, this.engine.config.alerts);
    }
    const status = await this.store.getStatus();
    return { state: this.engine.toApiPayload({ ...status, isTickRunning: this.tickRunning }) };
  }

  public async updateConfig(nextRaw: Partial<ArenaConfig>): Promise<{ state: ArenaStatePayload }> {
    await this.ensureHydrated();
    this.engine.updateConfig(nextRaw);
    const status = await this.store.getStatus();
    return { state: this.engine.toApiPayload({ ...status, isTickRunning: this.tickRunning }) };
  }

  public async resetArena(keepBrains: boolean): Promise<{ state: ArenaStatePayload }> {
    await this.ensureHydrated();
    this.engine.resetArena(keepBrains);
    const status = await this.store.getStatus();
    return { state: this.engine.toApiPayload({ ...status, isTickRunning: this.tickRunning }) };
  }

  public async getStatePayload(): Promise<ArenaStatePayload> {
    await this.ensureHydrated();
    const status = await this.store.getStatus();
    return this.engine.toApiPayload({ ...status, isTickRunning: this.tickRunning });
  }

  public getAlertsStatus() {
    return getArenaAlertsRuntimeStatus();
  }

  public async testAlerts() {
    await this.ensureHydrated();
    return sendArenaTestAlert(this.engine.config.alerts);
  }
}
