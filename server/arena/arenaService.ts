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
import {
  ARENA_PROFILE_IDS,
  ARENA_PROFILES,
  getDefaultConfigForProfile,
  normalizeArenaProfileId,
  type ArenaConfig,
  type ArenaMicroContext,
  type ArenaProfileId,
  type ArenaProfileSummary,
  type ArenaSkippedMarketInfo,
  type ArenaStatePayload,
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

interface ProfileRuntime {
  profileId: ArenaProfileId;
  engine: TradingArenaEngine;
  hydrated: boolean;
  hydratePromise: Promise<void> | null;
  tickRunning: boolean;
  lastTickFinishedMs: number;
  lastFlushMs: number;
}

export class ArenaService {
  private readonly profiles: Record<ArenaProfileId, ProfileRuntime>;
  private internalTimer: ReturnType<typeof setInterval> | null = null;

  constructor(
    private readonly store: ArenaStore,
    private readonly getAatEvaluator?: () => ArenaAatEvaluator
  ) {
    this.profiles = {
      gold: this.createRuntime("gold"),
      crypto: this.createRuntime("crypto"),
      forex: this.createRuntime("forex"),
    };
  }

  private createRuntime(profileId: ArenaProfileId): ProfileRuntime {
    return {
      profileId,
      engine: new TradingArenaEngine(getDefaultConfigForProfile(profileId), profileId),
      hydrated: false,
      hydratePromise: null,
      tickRunning: false,
      lastTickFinishedMs: 0,
      lastFlushMs: 0,
    };
  }

  private getRuntime(profileId?: ArenaProfileId): ProfileRuntime {
    const id = normalizeArenaProfileId(profileId);
    return this.profiles[id];
  }

  private enforceProfileSymbols(profileId: ArenaProfileId, symbols?: string[]): string[] {
    const meta = ARENA_PROFILES[profileId];
    const allowed = new Set(meta.allowedSymbols);
    const cleaned = (Array.isArray(symbols) ? symbols : [])
      .map((s) => String(s || "").toUpperCase().replace(/[^A-Z0-9]/g, ""))
      .filter((s) => allowed.has(s));
    return cleaned.length > 0 ? Array.from(new Set(cleaned)) : [...meta.defaultSymbols];
  }

  public async ensureHydrated(profileId?: ArenaProfileId): Promise<void> {
    if (!profileId) {
      await Promise.all(ARENA_PROFILE_IDS.map((id) => this.ensureHydrated(id)));
      return;
    }
    const rt = this.getRuntime(profileId);
    if (rt.hydrated) return;
    if (rt.hydratePromise) return rt.hydratePromise;
    rt.hydratePromise = (async () => {
      try {
        const saved = await this.store.load(rt.profileId);
        if (saved) {
          rt.engine.hydrateFromPersistence(saved);
          // Strictly enforce profile market boundary even on loaded configs
          rt.engine.config.symbols = this.enforceProfileSymbols(rt.profileId, rt.engine.config.symbols);
        }
        rt.hydrated = true;
      } catch (err) {
        console.warn(`[arenaService:${rt.profileId}] hydration error:`, err instanceof Error ? err.message : err);
        rt.hydrated = true;
      } finally {
        rt.hydratePromise = null;
      }
    })();
    return rt.hydratePromise;
  }

  public buildProfilesOverview(): ArenaProfileSummary[] {
    return ARENA_PROFILE_IDS.map((id) => {
      const rt = this.profiles[id];
      const meta = ARENA_PROFILES[id];
      const champ = rt.engine.agents.find((a) => a.id === rt.engine.championId) ?? rt.engine.agents[0];
      const openTradesCount = rt.engine.agents.reduce((s, a) => s + a.openPositions.length, 0);
      return {
        profileId: id,
        labelEn: meta.labelEn,
        labelFa: meta.labelFa,
        enabled: rt.engine.config.enabled,
        isTickRunning: rt.tickRunning,
        generation: rt.engine.generation,
        totalTicks: rt.engine.totalTicks,
        championId: champ?.id ?? "",
        championName: champ?.genome.name ?? "—",
        championNameFa: champ?.genome.nameFa ?? "—",
        championReturnPct: champ?.returnPct ?? 0,
        championEquityUsd: champ?.equityUsd ?? rt.engine.config.initialCapitalUsd,
        openTradesCount,
        totalClosedTrades: rt.engine.recentClosedTrades.length,
        activeMarketsCount: rt.engine.activeMarkets.length,
        symbols: [...rt.engine.config.symbols],
        lastTickAtUtc: rt.engine.lastTickAtUtc,
      };
    });
  }

  public startBackgroundBackupLoop(): void {
    if (this.internalTimer) return;
    this.internalTimer = setInterval(() => {
      this.wakeFromHealthPing(false);
    }, 60_000);
    if (typeof this.internalTimer.unref === "function") {
      this.internalTimer.unref();
    }
  }

  public stopBackgroundBackupLoop(): void {
    if (this.internalTimer) {
      clearInterval(this.internalTimer);
      this.internalTimer = null;
    }
  }

  /**
   * Non-blocking hook called by `GET /api/health` (cronjob ping).
   * Wakes all 3 independent market profiles in parallel without blocking HTTP response.
   */
  public wakeFromHealthPing(recordHealthTimestamp = true): void {
    const nowIso = new Date().toISOString();
    const nowMs = Date.now();
    for (const id of ARENA_PROFILE_IDS) {
      const rt = this.profiles[id];
      if (recordHealthTimestamp) {
        rt.engine.lastHealthWakeAtUtc = nowIso;
      }
      if (rt.tickRunning) continue;
      if (rt.hydrated && !rt.engine.config.enabled) continue;
      const cooldownMs = rt.engine.config.tickCooldownSec * 1000;
      if (rt.lastTickFinishedMs > 0 && nowMs - rt.lastTickFinishedMs < cooldownMs) {
        continue;
      }
      setImmediate(() => {
        void this.runTick({ source: "cron", force: false, profileId: id });
      });
    }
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

    for (let i = 0; i < symbols.length; i += 2) {
      const batch = symbols.slice(i, i + 2);
      const results = await Promise.allSettled(
        batch.map(async (sym): Promise<{ feed?: RealMarketFeedInput; skip?: ArenaSkippedMarketInfo }> => {
          const yInfo = YAHOO_MAP[sym];

          if (yInfo?.isForex && weekend) {
            return {
              skip: {
                symbol: sym,
                reason: "Forex market closed (weekend) — skipped cleanly (real data only).",
                checkedAtUtc: nowIso,
              },
            };
          }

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
    return ARENA_PROFILE_IDS.some((id) => {
      const rt = this.profiles[id];
      return rt.hydrated && rt.engine.isDirty();
    });
  }

  public getLastFlushAtMs(): number {
    return Math.max(...ARENA_PROFILE_IDS.map((id) => this.profiles[id].lastFlushMs));
  }

  public async flushToStorage(force = false): Promise<{
    flushed: boolean;
    skippedClean?: boolean;
    throttled?: boolean;
    error?: string;
  }> {
    const dirtyProfiles = ARENA_PROFILE_IDS.filter((id) => {
      const rt = this.profiles[id];
      return rt.hydrated && rt.engine.isDirty();
    });
    if (dirtyProfiles.length === 0) {
      return { flushed: false, skippedClean: true };
    }
    const nowMs = Date.now();
    const errors: string[] = [];
    let anyFlushed = false;
    let allThrottled = true;

    for (const id of dirtyProfiles) {
      const rt = this.profiles[id];
      if (!force && rt.lastFlushMs > 0 && nowMs - rt.lastFlushMs < ARENA_CHECKPOINT_INTERVAL_MS) {
        continue;
      }
      allThrottled = false;
      try {
        const snap = rt.engine.exportForPersistence();
        await this.store.save(snap, true, id);
        rt.engine.markClean();
        rt.lastFlushMs = nowMs;
        anyFlushed = true;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        errors.push(`${id}: ${msg}`);
        console.warn(`[arenaService:${id}] save error:`, msg);
      }
    }

    if (errors.length > 0) {
      return { flushed: anyFlushed, error: errors.join(" | ") };
    }
    if (!anyFlushed && allThrottled) {
      return { flushed: false, throttled: true };
    }
    return { flushed: anyFlushed };
  }

  public async runTick(opts: {
    source: "cron" | "manual";
    force: boolean;
    profileId?: ArenaProfileId;
  }): Promise<{
    ok: boolean;
    profileId: ArenaProfileId;
    busy?: boolean;
    skippedCooldown?: boolean;
    tradesOpened: number;
    tradesClosed: number;
    evolved: boolean;
    durationMs: number;
    state: ArenaStatePayload;
  }> {
    const profileId = normalizeArenaProfileId(opts.profileId);
    await this.ensureHydrated();
    const rt = this.getRuntime(profileId);
    const status = await this.store.getStatus();

    if (rt.tickRunning) {
      return {
        ok: false,
        profileId,
        busy: true,
        tradesOpened: 0,
        tradesClosed: 0,
        evolved: false,
        durationMs: 0,
        state: rt.engine.toApiPayload({
          ...status,
          isTickRunning: true,
          profilesOverview: this.buildProfilesOverview(),
        }),
      };
    }

    if (!opts.force && !rt.engine.config.enabled) {
      return {
        ok: true,
        profileId,
        skippedCooldown: true,
        tradesOpened: 0,
        tradesClosed: 0,
        evolved: false,
        durationMs: 0,
        state: rt.engine.toApiPayload({
          ...status,
          isTickRunning: false,
          profilesOverview: this.buildProfilesOverview(),
        }),
      };
    }

    const minGap = opts.force ? MIN_MANUAL_TICK_GAP_MS : rt.engine.config.tickCooldownSec * 1000;
    if (rt.lastTickFinishedMs > 0 && Date.now() - rt.lastTickFinishedMs < minGap) {
      return {
        ok: true,
        profileId,
        skippedCooldown: true,
        tradesOpened: 0,
        tradesClosed: 0,
        evolved: false,
        durationMs: 0,
        state: rt.engine.toApiPayload({
          ...status,
          isTickRunning: false,
          profilesOverview: this.buildProfilesOverview(),
        }),
      };
    }

    rt.tickRunning = true;
    try {
      const scopedSymbols = this.enforceProfileSymbols(profileId, rt.engine.config.symbols);
      const { feeds, skipped } = await this.fetchAllRealFeeds(
        scopedSymbols,
        rt.engine.config.timeframe,
        180,
        false
      );
      const tickRes = rt.engine.processLiveTick({
        feeds,
        skipped,
        stochastic: true,
        aatEvaluator: this.getAatEvaluator?.(),
      });
      rt.lastTickFinishedMs = Date.now();

      const pendingEvents = rt.engine.drainPendingEvents();
      if (pendingEvents.length > 0) {
        void dispatchArenaEvents(pendingEvents, rt.engine.config.alerts);
      }

      logger.learnCycle("Arena profile tick completed", {
        profileId,
        source: opts.source,
        tradesOpened: tickRes.tradesOpened,
        tradesClosed: tickRes.tradesClosed,
        evolved: tickRes.evolved,
        durationMs: tickRes.durationMs,
        dirty: rt.engine.isDirty(),
      });

      return {
        ok: true,
        profileId,
        ...tickRes,
        state: rt.engine.toApiPayload({
          ...status,
          isTickRunning: false,
          profilesOverview: this.buildProfilesOverview(),
        }),
      };
    } catch (err) {
      logger.learnError(`Arena tick error (${profileId})`, err, { source: opts.source });
      throw err;
    } finally {
      rt.tickRunning = false;
    }
  }

  public async runAllProfilesTick(opts: {
    source: "cron" | "manual";
    force: boolean;
    activeProfileId?: ArenaProfileId;
  }): Promise<{
    ok: boolean;
    results: Array<{
      profileId: ArenaProfileId;
      ok: boolean;
      busy?: boolean;
      skippedCooldown?: boolean;
      tradesOpened: number;
      tradesClosed: number;
      evolved: boolean;
      durationMs: number;
      error?: string;
    }>;
    profiles: ArenaProfileSummary[];
    state: ArenaStatePayload;
  }> {
    await this.ensureHydrated();
    const settled = await Promise.allSettled(
      ARENA_PROFILE_IDS.map((profileId) =>
        this.runTick({ source: opts.source, force: opts.force, profileId })
      )
    );
    const results = settled.map((item, idx) => {
      const profileId = ARENA_PROFILE_IDS[idx];
      if (item.status === "fulfilled") {
        const v = item.value;
        return {
          profileId,
          ok: v.ok,
          busy: v.busy,
          skippedCooldown: v.skippedCooldown,
          tradesOpened: v.tradesOpened,
          tradesClosed: v.tradesClosed,
          evolved: v.evolved,
          durationMs: v.durationMs,
        };
      }
      return {
        profileId,
        ok: false,
        tradesOpened: 0,
        tradesClosed: 0,
        evolved: false,
        durationMs: 0,
        error: item.reason instanceof Error ? item.reason.message : "Tick failed.",
      };
    });
    const activeId = normalizeArenaProfileId(opts.activeProfileId);
    const state = await this.getStatePayload(activeId);
    return {
      ok: results.some((r) => r.ok),
      results,
      profiles: this.buildProfilesOverview(),
      state,
    };
  }

  public async runWarmStart(profileId?: ArenaProfileId): Promise<{
    ok: boolean;
    profileId: ArenaProfileId;
    busy?: boolean;
    barsProcessed: number;
    transitionsLearned: number;
    state: ArenaStatePayload;
  }> {
    const id = normalizeArenaProfileId(profileId);
    await this.ensureHydrated();
    const rt = this.getRuntime(id);
    const status = await this.store.getStatus();
    if (rt.tickRunning) {
      return {
        ok: false,
        profileId: id,
        busy: true,
        barsProcessed: 0,
        transitionsLearned: 0,
        state: rt.engine.toApiPayload({
          ...status,
          isTickRunning: true,
          profilesOverview: this.buildProfilesOverview(),
        }),
      };
    }
    rt.tickRunning = true;
    try {
      const scopedSymbols = this.enforceProfileSymbols(id, rt.engine.config.symbols);
      const { feeds } = await this.fetchAllRealFeeds(
        scopedSymbols.slice(0, 6),
        rt.engine.config.timeframe,
        360,
        true
      );
      const res = rt.engine.warmStartFromRealHistory(feeds, 85);
      return {
        ok: true,
        profileId: id,
        ...res,
        state: rt.engine.toApiPayload({
          ...status,
          isTickRunning: false,
          profilesOverview: this.buildProfilesOverview(),
        }),
      };
    } finally {
      rt.tickRunning = false;
    }
  }

  public async evolveNow(profileId?: ArenaProfileId): Promise<{ state: ArenaStatePayload }> {
    const id = normalizeArenaProfileId(profileId);
    await this.ensureHydrated();
    const rt = this.getRuntime(id);
    rt.engine.evolveGeneration("MANUAL_EVOLVE");
    const pendingEvents = rt.engine.drainPendingEvents();
    if (pendingEvents.length > 0) {
      void dispatchArenaEvents(pendingEvents, rt.engine.config.alerts);
    }
    const status = await this.store.getStatus();
    return {
      state: rt.engine.toApiPayload({
        ...status,
        isTickRunning: rt.tickRunning,
        profilesOverview: this.buildProfilesOverview(),
      }),
    };
  }

  public async updateConfig(
    nextRaw: Partial<ArenaConfig>,
    profileId?: ArenaProfileId
  ): Promise<{ state: ArenaStatePayload }> {
    const id = normalizeArenaProfileId(profileId);
    await this.ensureHydrated();
    const rt = this.getRuntime(id);
    const safePatch: Partial<ArenaConfig> = { ...nextRaw };
    if (Array.isArray(safePatch.symbols)) {
      safePatch.symbols = this.enforceProfileSymbols(id, safePatch.symbols);
    }
    rt.engine.updateConfig(safePatch);
    rt.engine.config.symbols = this.enforceProfileSymbols(id, rt.engine.config.symbols);
    const status = await this.store.getStatus();
    return {
      state: rt.engine.toApiPayload({
        ...status,
        isTickRunning: rt.tickRunning,
        profilesOverview: this.buildProfilesOverview(),
      }),
    };
  }

  public async resetArena(
    keepBrains: boolean,
    profileId?: ArenaProfileId
  ): Promise<{ state: ArenaStatePayload }> {
    const id = normalizeArenaProfileId(profileId);
    await this.ensureHydrated();
    const rt = this.getRuntime(id);
    rt.engine.resetArena(keepBrains);
    const status = await this.store.getStatus();
    return {
      state: rt.engine.toApiPayload({
        ...status,
        isTickRunning: rt.tickRunning,
        profilesOverview: this.buildProfilesOverview(),
      }),
    };
  }

  public async getStatePayload(profileId?: ArenaProfileId): Promise<ArenaStatePayload> {
    const id = normalizeArenaProfileId(profileId);
    await this.ensureHydrated();
    const rt = this.getRuntime(id);
    const status = await this.store.getStatus();
    return rt.engine.toApiPayload({
      ...status,
      isTickRunning: rt.tickRunning,
      profilesOverview: this.buildProfilesOverview(),
    });
  }

  public async listProfilesOverview(): Promise<ArenaProfileSummary[]> {
    await this.ensureHydrated();
    return this.buildProfilesOverview();
  }

  public getAlertsStatus() {
    return getArenaAlertsRuntimeStatus();
  }

  public async testAlerts(profileId?: ArenaProfileId) {
    const id = normalizeArenaProfileId(profileId);
    await this.ensureHydrated(id);
    const rt = this.getRuntime(id);
    return sendArenaTestAlert(rt.engine.config.alerts);
  }
}
