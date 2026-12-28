/**
 * 24/7 Server-Side Standalone FVG Bot Runtime & Turso Persistence Service.
 *
 * - Stores synced per-account state via `AuthAndSyncStore.getUserSubDoc` / `setUserSubDoc`
 *   (automatically routed to Turso `kv_store` when configured, Firestore/local fallback otherwise).
 * - Runs continuous background scans in RAM for `getConfiguredSchedulerAccountIds()`
 *   (defaults to `["master-env"]`), woken non-blockingly by `/api/health`.
 * - Zero synthetic fallback on market feeds: Binance Spot, Bybit Spot, Yahoo COMEX/Forex.
 * - Integrates with `ServerCheckpointCoordinator` for batched 30-minute persistence
 *   plus immediate flush on config updates and graceful shutdown.
 */

import type { Express, Request, Response } from "express";
import type { AuthAndSyncStore } from "../authStore";
import type { AuthMiddlewareBundle } from "../authRoutes";
import { logger } from "../logger";
import { isSmtpConfigured, sendArenaAlertEmail } from "../emailService";
import type { OhlcBar, Timeframe } from "../../src/quant/types";
import {
  DEFAULT_FVG_BOT_CONFIG,
  aggregateBarsToHigherTf,
  buildFvgTradePlan,
  combineHtfTrends,
  computeHtfTrendFromBars,
  markToMarketFvgTrades,
  sanitizeFvgBotConfig,
  scanPureFvgZonesWithConfig,
  type FvgBotConfig,
  type FvgPaperTrade,
  type FvgTradePlan,
  type HtfTrendBias,
  type HtfTrendState,
} from "../../src/quant/fvgBotStrategy";
import { computeFvgDailyDrawdownPct } from "../../src/quant/portfolioRiskGuard";

const FVG_SUB = "fvg_bot";
const FVG_DOC_STATE = "state_v1";
const FVG_TICK_INTERVAL_MS = 5 * 60_000; // 5m routine RAM cycle
const FVG_WAKE_COOLDOWN_MS = 60_000; // 60s min gap on /api/health wakes
const MAX_PAPER_TRADES = 100;
const MAX_EVENTS = 60;

export const DEFAULT_FVG_WATCHLIST = ["PAXGUSDT", "BTCUSDT", "ETHUSDT", "SOLUSDT", "XAUUSD", "EURUSD"];

export interface FvgServerEvent {
  id: string;
  timestampUtc: string;
  symbol: string;
  kind: "TRIGGER_LONG" | "TRIGGER_SHORT" | "TP1_HIT" | "TP2_HIT" | "TP3_HIT" | "SL_HIT";
  severity: "BULLISH" | "BEARISH" | "INFO";
  titleEn: string;
  titleFa: string;
  bodyEn: string;
  bodyFa: string;
  confidencePct?: number;
}

async function dispatchHighConfidenceFvgEntryAlert(params: {
  symbol: string;
  timeframe: Timeframe;
  plan: FvgTradePlan;
  combinedHtfBias: HtfTrendBias;
  confidencePct: number;
  minConfPct: number;
}): Promise<void> {
  const { symbol, timeframe, plan, combinedHtfBias, confidencePct, minConfPct } = params;
  const tasks: Array<Promise<unknown>> = [];
  const headline = `[Market Radar FVG] High-Confidence ${plan.side} · ${symbol} (${timeframe.toUpperCase()}, ${confidencePct}%)`;
  const lines = [
    `Entry: ${plan.entryPrice} (${plan.entryMode})`,
    `Stop-Loss: ${plan.stopPrice} (-${plan.stopDistPct.toFixed(2)}%)`,
    `Targets: TP1 ${plan.tp1Price} (${plan.tp1Rr}R) | TP2 ${plan.tp2Price} (${plan.tp2Rr}R) | TP3 ${plan.tp3Price} (${plan.tp3Rr}R)`,
    `Confidence: ${confidencePct}% (min ${minConfPct}%) · HTF Bias: ${combinedHtfBias}`,
  ];

  if (isSmtpConfigured()) {
    tasks.push(
      sendArenaAlertEmail({
        subject: headline,
        title: `FVG ${plan.side} Signal — ${symbol}`,
        bodyLines: lines,
        accent: plan.side === "LONG" ? "emerald" : "rose",
        category: "fvg_signal",
      }).catch((err) => {
        logger.apiError("High-confidence FVG email alert failed", err, {
          symbol,
        });
      })
    );
  }

  const tgToken = process.env.TELEGRAM_BOT_TOKEN?.trim() || "";
  const tgChatId = process.env.TELEGRAM_CHAT_ID?.trim() || "";
  if (tgToken && tgChatId) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    tasks.push(
      fetch(`https://api.telegram.org/bot${tgToken}/sendMessage`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          chat_id: tgChatId,
          text: `${headline}\n${lines.join("\n")}`,
          disable_web_page_preview: true,
        }),
        signal: controller.signal,
      })
        .catch((err) => {
          logger.apiError("High-confidence FVG Telegram alert failed", err, {
            symbol,
          });
        })
        .finally(() => clearTimeout(timer))
    );
  }

  if (tasks.length > 0) {
    await Promise.allSettled(tasks);
  }
}

export interface FvgSymbolScanSummary {
  symbol: string;
  timeframe: Timeframe;
  spotPrice: number;
  activeBullZones: number;
  activeBearZones: number;
  htf4h: HtfTrendState;
  htf1d: HtfTrendState;
  combinedHtfBias: HtfTrendBias;
  triggeredPlan: FvgTradePlan | null;
  topActivePlan: FvgTradePlan | null;
  updatedAtUtc: string;
}

export interface FvgServerAccountState {
  config: FvgBotConfig;
  watchlistSymbols: string[];
  timeframe: Timeframe;
  paperTrades: FvgPaperTrade[];
  recentEvents: FvgServerEvent[];
  symbolSummaries: Record<string, FvgSymbolScanSummary>;
  lastTickAtUtc: string | null;
  lastTickDurationMs: number;
  lastTickError: string | null;
  totalTicks: number;
  updatedAtUtc: string;
}

export interface FvgStatePayload extends FvgServerAccountState {
  ownerId: string;
  storageBackend: string;
  dirty: boolean;
}

const YAHOO_MAP: Record<string, { ticker: string; isForex: boolean }> = {
  XAUUSD: { ticker: "GC=F", isForex: false },
  GOLD: { ticker: "GC=F", isForex: false },
  XAGUSD: { ticker: "SI=F", isForex: false },
  EURUSD: { ticker: "EURUSD=X", isForex: true },
  GBPUSD: { ticker: "GBPUSD=X", isForex: true },
  USDJPY: { ticker: "USDJPY=X", isForex: true },
  AUDUSD: { ticker: "AUDUSD=X", isForex: true },
  USDCAD: { ticker: "USDCAD=X", isForex: true },
};

function isForexWeekendUtc(nowMs = Date.now()): boolean {
  const d = new Date(nowMs);
  const day = d.getUTCDay();
  const hour = d.getUTCHours();
  if (day === 6) return true;
  if (day === 5 && hour >= 22) return true;
  if (day === 0 && hour < 22) return true;
  return false;
}

async function fetchJsonTimeout(url: string, timeoutMs = 4500): Promise<unknown> {
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      signal: ac.signal,
      headers: { "User-Agent": "Mozilla/5.0 (compatible; MarketRadarFvgBot/1.0)" },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(t);
  }
}

async function fetchRealBars(symbol: string, timeframe: Timeframe, limit = 160): Promise<OhlcBar[]> {
  const sym = symbol.toUpperCase().replace(/[^A-Z0-9]/g, "");
  const yahoo = YAHOO_MAP[sym];

  if (yahoo) {
    if (yahoo.isForex && isForexWeekendUtc()) return [];
    const yInterval = timeframe === "1d" ? "1d" : timeframe === "15m" ? "15m" : "1h";
    const yRange = timeframe === "1d" ? "6mo" : timeframe === "15m" ? "14d" : "30d";
    const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(
      yahoo.ticker
    )}?interval=${yInterval}&range=${yRange}`;
    const raw = (await fetchJsonTimeout(url)) as {
      chart?: {
        result?: Array<{
          timestamp?: number[];
          indicators?: {
            quote?: Array<{
              open?: Array<number | null>;
              high?: Array<number | null>;
              low?: Array<number | null>;
              close?: Array<number | null>;
              volume?: Array<number | null>;
            }>;
          };
        }>;
      };
    };
    const r0 = raw.chart?.result?.[0];
    const ts = r0?.timestamp ?? [];
    const q = r0?.indicators?.quote?.[0];
    if (!q || ts.length === 0) return [];
    const stepSec = timeframe === "1d" ? 86400 : timeframe === "15m" ? 900 : 3600;
    const out: OhlcBar[] = [];
    for (let i = 0; i < ts.length; i++) {
      const o = q.open?.[i];
      const h = q.high?.[i];
      const l = q.low?.[i];
      const c = q.close?.[i];
      if (o == null || h == null || l == null || c == null) continue;
      if (!Number.isFinite(o) || !Number.isFinite(h) || !Number.isFinite(l) || !Number.isFinite(c)) continue;
      out.push({
        time: ts[i],
        closeTime: (ts[i] + stepSec) * 1000,
        open: o,
        high: h,
        low: l,
        close: c,
        volume: Math.max(0, Number(q.volume?.[i] ?? 0)),
      });
    }
    const base = timeframe === "4h" ? aggregateBarsToHigherTf(out, 14400) : out;
    return base.slice(-limit);
  }

  // Crypto: try Binance public hosts, then Bybit Spot
  const binanceHosts = ["https://data-api.binance.vision", "https://api.binance.com"];
  for (const host of binanceHosts) {
    try {
      const url = `${host}/api/v3/klines?symbol=${encodeURIComponent(sym)}&interval=${encodeURIComponent(
        timeframe
      )}&limit=${limit}`;
      const rows = (await fetchJsonTimeout(url)) as Array<Array<string | number>>;
      if (Array.isArray(rows) && rows.length >= 20) {
        return rows.map((r) => ({
          time: Math.floor(Number(r[0]) / 1000),
          closeTime: Number(r[6]),
          open: Number(r[1]),
          high: Number(r[2]),
          low: Number(r[3]),
          close: Number(r[4]),
          volume: Number(r[5]),
        }));
      }
    } catch {
      // try next host
    }
  }

  // Bybit fallback
  try {
    const bybitInt: Record<Timeframe, string> = {
      "5m": "5",
      "15m": "15",
      "1h": "60",
      "4h": "240",
      "1d": "D",
    };
    const url = `https://api.bybit.com/v5/market/kline?category=spot&symbol=${encodeURIComponent(
      sym
    )}&interval=${bybitInt[timeframe]}&limit=${limit}`;
    const raw = (await fetchJsonTimeout(url)) as {
      result?: { list?: Array<string[]> };
    };
    const list = raw.result?.list ?? [];
    if (list.length >= 20) {
      return [...list]
        .reverse()
        .map((r) => ({
          time: Math.floor(Number(r[0]) / 1000),
          closeTime: Number(r[0]) + (timeframe === "1d" ? 86_400_000 : timeframe === "4h" ? 14_400_000 : 3_600_000),
          open: Number(r[1]),
          high: Number(r[2]),
          low: Number(r[3]),
          close: Number(r[4]),
          volume: Number(r[5]),
        }));
    }
  } catch {
    // ignore unreachable venue
  }
  return [];
}

function createEmptyAccountState(): FvgServerAccountState {
  const nowIso = new Date().toISOString();
  return {
    config: { ...DEFAULT_FVG_BOT_CONFIG },
    watchlistSymbols: [...DEFAULT_FVG_WATCHLIST],
    timeframe: "1h",
    paperTrades: [],
    recentEvents: [],
    symbolSummaries: {},
    lastTickAtUtc: null,
    lastTickDurationMs: 0,
    lastTickError: null,
    totalTicks: 0,
    updatedAtUtc: nowIso,
  };
}

function sanitizeSymbols(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [...DEFAULT_FVG_WATCHLIST];
  const cleaned = raw
    .map((s) => String(s ?? "").toUpperCase().replace(/[^A-Z0-9]/g, ""))
    .filter((s) => s.length >= 4 && s.length <= 14);
  return cleaned.length > 0 ? Array.from(new Set(cleaned)).slice(0, 12) : [...DEFAULT_FVG_WATCHLIST];
}

function sanitizeTimeframe(raw: unknown): Timeframe {
  const valid: Timeframe[] = ["15m", "1h", "4h"];
  return valid.includes(raw as Timeframe) ? (raw as Timeframe) : "1h";
}

function resolveAccountOwnerId(req: Request): string {
  const user = (req as Request & { authUser?: { uid?: string; userId?: string } }).authUser;
  const candidate = user?.uid || user?.userId || "master-env";
  return candidate.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 80) || "master-env";
}

export class FvgBotService {
  private readonly accounts = new Map<string, FvgServerAccountState>();
  private readonly loadedAccounts = new Set<string>();
  private readonly dirtyAccounts = new Set<string>();
  private readonly runningTicks = new Set<string>();
  private bgTimer: NodeJS.Timeout | null = null;
  private lastWakeMs = 0;

  constructor(private readonly store: AuthAndSyncStore) {}

  public getConfiguredSchedulerAccountIds(): string[] {
    const raw =
      process.env.FVG_SCHEDULER_ACCOUNT_IDS ||
      process.env.AAT_SCHEDULER_ACCOUNT_IDS ||
      "master-env";
    const parsed = raw
      .split(",")
      .map((s) => s.trim().replace(/[^a-zA-Z0-9_-]/g, ""))
      .filter((s) => s.length > 0);
    return parsed.length > 0 ? Array.from(new Set(parsed)) : ["master-env"];
  }

  public startBackgroundLoop(intervalMs = FVG_TICK_INTERVAL_MS): void {
    if (this.bgTimer) return;
    const schedulerIds = this.getConfiguredSchedulerAccountIds();
    logger.schedulerInit("24/7 FVG Bot scheduler started", {
      accounts: schedulerIds,
      intervalMs,
    });
    this.bgTimer = setInterval(() => {
      for (const accId of this.getConfiguredSchedulerAccountIds()) {
        void this.runTick(accId, "interval").catch((err) => {
          logger.learnError("FVG background cycle error", err, { accountId: accId });
        });
      }
    }, intervalMs);
    if (typeof this.bgTimer.unref === "function") {
      this.bgTimer.unref();
    }
  }

  public stopBackgroundLoop(): void {
    if (this.bgTimer) {
      clearInterval(this.bgTimer);
      this.bgTimer = null;
    }
  }

  public wakeFromHealthPing(asyncStart = true): void {
    const now = Date.now();
    if (now - this.lastWakeMs < FVG_WAKE_COOLDOWN_MS) return;
    this.lastWakeMs = now;
    if (!asyncStart) return;
    for (const accId of this.getConfiguredSchedulerAccountIds()) {
      void this.runTick(accId, "health-wake").catch((err) => {
        logger.learnError("FVG health-wake cycle error", err, { accountId: accId });
      });
    }
  }

  public hasDirtyAccounts(): boolean {
    return this.dirtyAccounts.size > 0;
  }

  public getDirtyAccountIds(): string[] {
    return Array.from(this.dirtyAccounts);
  }

  public async ensureLoaded(ownerId: string): Promise<FvgServerAccountState> {
    const existing = this.accounts.get(ownerId);
    if (existing && this.loadedAccounts.has(ownerId)) {
      return existing;
    }
    try {
      const doc = await this.store.getUserSubDoc(ownerId, FVG_SUB, FVG_DOC_STATE);
      if (doc) {
        const merged: FvgServerAccountState = {
          config: sanitizeFvgBotConfig(doc.config as Partial<FvgBotConfig>),
          watchlistSymbols: sanitizeSymbols(doc.watchlistSymbols),
          timeframe: sanitizeTimeframe(doc.timeframe),
          paperTrades: Array.isArray(doc.paperTrades)
            ? (doc.paperTrades as FvgPaperTrade[]).slice(0, MAX_PAPER_TRADES)
            : [],
          recentEvents: Array.isArray(doc.recentEvents)
            ? (doc.recentEvents as FvgServerEvent[]).slice(0, MAX_EVENTS)
            : [],
          symbolSummaries:
            doc.symbolSummaries && typeof doc.symbolSummaries === "object"
              ? (doc.symbolSummaries as Record<string, FvgSymbolScanSummary>)
              : {},
          lastTickAtUtc: typeof doc.lastTickAtUtc === "string" ? doc.lastTickAtUtc : null,
          lastTickDurationMs: Number(doc.lastTickDurationMs ?? 0) || 0,
          lastTickError: typeof doc.lastTickError === "string" ? doc.lastTickError : null,
          totalTicks: Number(doc.totalTicks ?? 0) || 0,
          updatedAtUtc:
            typeof doc.updatedAtUtc === "string" ? doc.updatedAtUtc : new Date().toISOString(),
        };
        this.accounts.set(ownerId, merged);
        this.loadedAccounts.add(ownerId);
        return merged;
      }
    } catch (err) {
      logger.storageError("Failed to hydrate FVG bot state", err, { ownerId });
    }
    const fresh = existing ?? createEmptyAccountState();
    this.accounts.set(ownerId, fresh);
    this.loadedAccounts.add(ownerId);
    return fresh;
  }

  public async getStatePayload(ownerId: string): Promise<FvgStatePayload> {
    const state = await this.ensureLoaded(ownerId);
    const status = await this.store.getStatus();
    return {
      ...state,
      ownerId,
      storageBackend: status.storageBackend,
      dirty: this.dirtyAccounts.has(ownerId),
    };
  }

  public async updateConfig(
    ownerId: string,
    patch: {
      config?: Partial<FvgBotConfig>;
      watchlistSymbols?: string[];
      timeframe?: Timeframe;
      flushNow?: boolean;
    }
  ): Promise<FvgStatePayload> {
    const state = await this.ensureLoaded(ownerId);
    if (patch.config) {
      state.config = sanitizeFvgBotConfig({ ...state.config, ...patch.config });
    }
    if (patch.watchlistSymbols) {
      state.watchlistSymbols = sanitizeSymbols(patch.watchlistSymbols);
    }
    if (patch.timeframe) {
      state.timeframe = sanitizeTimeframe(patch.timeframe);
    }
    state.updatedAtUtc = new Date().toISOString();
    this.dirtyAccounts.add(ownerId);
    if (patch.flushNow !== false) {
      await this.flushAccount(ownerId);
    }
    return this.getStatePayload(ownerId);
  }

  public async openManualTrade(ownerId: string, trade: FvgPaperTrade): Promise<FvgStatePayload> {
    const state = await this.ensureLoaded(ownerId);
    const alreadyOpen = state.paperTrades.some(
      (t) =>
        t.symbol === trade.symbol &&
        t.zoneId === trade.zoneId &&
        (t.status === "OPEN" || t.status === "HIT_TP1_OPEN")
    );
    if (!alreadyOpen) {
      state.paperTrades = [trade, ...state.paperTrades].slice(0, MAX_PAPER_TRADES);
      state.updatedAtUtc = new Date().toISOString();
      this.dirtyAccounts.add(ownerId);
      await this.flushAccount(ownerId);
    }
    return this.getStatePayload(ownerId);
  }

  public async closeTradeManually(
    ownerId: string,
    tradeId: string,
    exitPrice?: number
  ): Promise<FvgStatePayload> {
    const state = await this.ensureLoaded(ownerId);
    const nowIso = new Date().toISOString();
    let changed = false;
    state.paperTrades = state.paperTrades.map((t) => {
      if (t.id !== tradeId || (t.status !== "OPEN" && t.status !== "HIT_TP1_OPEN")) return t;
      changed = true;
      const closePx =
        typeof exitPrice === "number" && Number.isFinite(exitPrice) && exitPrice > 0
          ? exitPrice
          : t.currentPrice;
      const slDist = Math.max(1e-8, Math.abs(t.entryPrice - t.stopPrice));
      const move = t.side === "LONG" ? closePx - t.entryPrice : t.entryPrice - closePx;
      const r = Math.round((move / slDist) * 100) / 100;
      return {
        ...t,
        status: "CLOSED_MANUAL",
        currentPrice: closePx,
        unrealizedR: r,
        realizedR: r,
        realizedUsd: Math.round(t.riskUsd * r * 100) / 100,
        closedAtUtc: nowIso,
      };
    });
    if (changed) {
      state.updatedAtUtc = nowIso;
      this.dirtyAccounts.add(ownerId);
      await this.flushAccount(ownerId);
    }
    return this.getStatePayload(ownerId);
  }

  public async updateTradeNotes(
    ownerId: string,
    tradeId: string,
    patch: { note?: string; tags?: string[] }
  ): Promise<FvgStatePayload> {
    const state = await this.ensureLoaded(ownerId);
    let changed = false;
    state.paperTrades = state.paperTrades.map((t) => {
      if (t.id !== tradeId) return t;
      changed = true;
      const cleanNote = typeof patch.note === "string" ? patch.note.slice(0, 400) : t.note;
      const cleanTags = Array.isArray(patch.tags)
        ? Array.from(new Set(patch.tags.map((g) => String(g).trim().slice(0, 24)).filter(Boolean))).slice(0, 6)
        : t.tags;
      return { ...t, note: cleanNote, tags: cleanTags };
    });
    if (changed) {
      state.updatedAtUtc = new Date().toISOString();
      this.dirtyAccounts.add(ownerId);
      await this.flushAccount(ownerId);
    }
    return this.getStatePayload(ownerId);
  }

  public async clearTrades(ownerId: string): Promise<FvgStatePayload> {
    const state = await this.ensureLoaded(ownerId);
    state.paperTrades = [];
    state.updatedAtUtc = new Date().toISOString();
    this.dirtyAccounts.add(ownerId);
    await this.flushAccount(ownerId);
    return this.getStatePayload(ownerId);
  }

  public async runTick(
    ownerId: string,
    source: "interval" | "manual" | "health-wake" = "interval"
  ): Promise<{ ok: boolean; busy?: boolean; state: FvgStatePayload }> {
    if (this.runningTicks.has(ownerId)) {
      return { ok: false, busy: true, state: await this.getStatePayload(ownerId) };
    }
    this.runningTicks.add(ownerId);
    const startMs = Date.now();
    const state = await this.ensureLoaded(ownerId);

    try {
      let assetsProcessed = 0;
      let triggersFired = 0;
      let statusChanges = 0;
      const nowIso = new Date().toISOString();

      for (const symbol of state.watchlistSymbols) {
        const bars = await fetchRealBars(symbol, state.timeframe, 160);
        if (bars.length < 25) continue;
        assetsProcessed++;

        // Higher-timeframe 4H & 1D trend alignment
        const bars4h =
          state.timeframe === "4h" ? bars : aggregateBarsToHigherTf(bars, 4 * 3600);
        let bars1d = await fetchRealBars(symbol, "1d", 80).catch(() => []);
        if (bars1d.length < 15) {
          bars1d = aggregateBarsToHigherTf(bars, 86400);
        }
        const htf4h = computeHtfTrendFromBars(bars4h, "4h");
        const htf1d = computeHtfTrendFromBars(bars1d, "1d");
        const combinedHtfBias = combineHtfTrends(htf4h, htf1d);

        // Scan FVGs & build trade plans with HTF trend filter applied
        const zones = scanPureFvgZonesWithConfig(bars, state.config);
        const activeZones = zones
          .filter((z) => z.lifecycle !== "INVALIDATED" && z.barsSinceFormed <= state.config.maxAgeBars)
          .filter((z) => {
            if (state.config.directionFilter === "LONG_ONLY" && z.direction !== "BULLISH") return false;
            if (state.config.directionFilter === "SHORT_ONLY" && z.direction !== "BEARISH") return false;
            return true;
          })
          .sort((a, b) => b.displacementRatio - a.displacementRatio || a.barsSinceFormed - b.barsSinceFormed);

        const plans = activeZones
          .map((z) =>
            buildFvgTradePlan({
              bars,
              zone: z,
              allActiveZones: activeZones,
              config: state.config,
              htfBias: combinedHtfBias,
            })
          )
          .filter((p): p is FvgTradePlan => Boolean(p));

        const triggeredPlan = plans.find((p) => p.triggeredNow) ?? null;
        const topActivePlan = triggeredPlan ?? plans[0] ?? null;

        state.symbolSummaries[symbol] = {
          symbol,
          timeframe: state.timeframe,
          spotPrice: bars[bars.length - 1].close,
          activeBullZones: activeZones.filter((z) => z.direction === "BULLISH").length,
          activeBearZones: activeZones.filter((z) => z.direction === "BEARISH").length,
          htf4h,
          htf1d,
          combinedHtfBias,
          triggeredPlan,
          topActivePlan,
          updatedAtUtc: nowIso,
        };

        // Mark-to-market existing open server paper trades adverse-first
        const beforeStatuses = new Map(state.paperTrades.map((t) => [t.id, t.status]));
        state.paperTrades = markToMarketFvgTrades(state.paperTrades, symbol, bars);
        for (const t of state.paperTrades) {
          const prevStatus = beforeStatuses.get(t.id);
          if (prevStatus && prevStatus !== t.status && t.symbol === symbol) {
            statusChanges++;
            const evId = `fvg-status-${t.id}-${t.status}`;
            if (!state.recentEvents.some((e) => e.id === evId)) {
              const isWin = t.status === "HIT_TP1_OPEN" || t.status === "HIT_TP2" || t.status === "HIT_TP3";
              const ev: FvgServerEvent = {
                id: evId,
                timestampUtc: nowIso,
                symbol,
                kind:
                  t.status === "HIT_TP3"
                    ? "TP3_HIT"
                    : t.status === "HIT_TP2"
                      ? "TP2_HIT"
                      : t.status === "HIT_TP1_OPEN"
                        ? "TP1_HIT"
                        : "SL_HIT",
                severity: isWin ? "BULLISH" : "BEARISH",
                titleEn: `FVG ${t.side} ${symbol}: ${t.status}`,
                titleFa: `معامله FVG ${symbol}: ${t.status}`,
                bodyEn: `Entry ${t.entryPrice} · Exit/Mark ${t.currentPrice} · R: ${t.realizedR ?? t.unrealizedR}R`,
                bodyFa: `ورود ${t.entryPrice} · قیمت ${t.currentPrice} · بازده: ${t.realizedR ?? t.unrealizedR}R`,
              };
              state.recentEvents = [ev, ...state.recentEvents].slice(0, MAX_EVENTS);
            }
          }
        }

        // Emit trigger alert & optional auto-open server paper trade
        if (triggeredPlan && state.config.enabled) {
          const evId = `fvg-trig-${symbol}-${state.timeframe}-${triggeredPlan.zoneId}-${bars[bars.length - 1].time}`;
          if (!state.recentEvents.some((e) => e.id === evId)) {
            triggersFired++;
            const isLong = triggeredPlan.side === "LONG";
            const confPct = Math.round(triggeredPlan.confidence * 100);
            const ev: FvgServerEvent = {
              id: evId,
              timestampUtc: nowIso,
              symbol,
              kind: isLong ? "TRIGGER_LONG" : "TRIGGER_SHORT",
              severity: isLong ? "BULLISH" : "BEARISH",
              titleEn: `FVG ${triggeredPlan.side} Trigger · ${symbol} (${state.timeframe}, ${confPct}%)`,
              titleFa: `سیگنال ورود FVG ${isLong ? "خرید" : "فروش"} · ${symbol} (${confPct}٪)`,
              bodyEn: `Entry ${triggeredPlan.entryPrice} · SL ${triggeredPlan.stopPrice} · TP1 ${triggeredPlan.tp1Price} / TP2 ${triggeredPlan.tp2Price} (HTF: ${combinedHtfBias})`,
              bodyFa: `ورود ${triggeredPlan.entryPrice} · حد ضرر ${triggeredPlan.stopPrice} · تارگت ${triggeredPlan.tp1Price} / ${triggeredPlan.tp2Price} (روند کلان: ${combinedHtfBias})`,
              confidencePct: confPct,
            };
            state.recentEvents = [ev, ...state.recentEvents].slice(0, MAX_EVENTS);

            // External notifications fire STRICTLY for high-confidence FVG live entries
            const minConfPct = state.config.minAlertConfidencePct ?? 75;
            if (state.config.externalAlertsEnabled !== false && confPct >= minConfPct) {
              void dispatchHighConfidenceFvgEntryAlert({
                symbol,
                timeframe: state.timeframe,
                plan: triggeredPlan,
                combinedHtfBias,
                confidencePct: confPct,
                minConfPct,
              }).catch(() => {
                // non-blocking delivery
              });
            }
          }

          if (state.config.autoPaperTrade) {
            const ddCheck = computeFvgDailyDrawdownPct(
              state.paperTrades,
              state.config.accountBalanceUsd
            );
            const limitPct = state.config.dailyLossLimitPct || 3.0;
            if (ddCheck.dailyDrawdownPct >= limitPct) {
              state.config.autoPaperTrade = false;
              const cbEvId = `fvg-cb-${new Date().toISOString().slice(0, 10)}`;
              if (!state.recentEvents.some((e) => e.id === cbEvId)) {
                const cbEvent: FvgServerEvent = {
                  id: cbEvId,
                  timestampUtc: nowIso,
                  symbol,
                  kind: "SL_HIT",
                  severity: "BEARISH",
                  titleEn: `FVG Circuit Breaker Tripped (-${ddCheck.dailyDrawdownPct.toFixed(2)}%)`,
                  titleFa: `مدارشکن ضرر روزانه FVG فعال شد (-${ddCheck.dailyDrawdownPct.toFixed(2)}٪)`,
                  bodyEn: `Daily loss limit (${limitPct.toFixed(1)}%) reached. Auto paper-trading paused.`,
                  bodyFa: `سقف ضرر روزانه (${limitPct.toFixed(1)}٪) لمس شد. ثبت خودکار متوقف شد.`,
                };
                state.recentEvents = [cbEvent, ...state.recentEvents].slice(0, MAX_EVENTS);
                statusChanges++;
              }
            } else {
              const dup = state.paperTrades.some(
                (t) =>
                  t.symbol === symbol &&
                  t.zoneId === triggeredPlan.zoneId &&
                  (t.status === "OPEN" || t.status === "HIT_TP1_OPEN")
              );
              if (!dup) {
                const slDist = Math.max(1e-8, Math.abs(triggeredPlan.entryPrice - triggeredPlan.stopPrice));
                const qty = Math.round((triggeredPlan.riskUsd / slDist) * 10000) / 10000;
                const autoTrade: FvgPaperTrade = {
                  id: `fvg-srv-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
                  symbol,
                  timeframe: state.timeframe,
                  zoneId: triggeredPlan.zoneId,
                  side: triggeredPlan.side,
                  entryMode: triggeredPlan.entryMode,
                  entryPrice: triggeredPlan.entryPrice,
                  stopPrice: triggeredPlan.stopPrice,
                  tp1Price: triggeredPlan.tp1Price,
                  tp2Price: triggeredPlan.tp2Price,
                  tp3Price: triggeredPlan.tp3Price,
                  currentPrice: bars[bars.length - 1].close,
                  riskUsd: triggeredPlan.riskUsd,
                  lotSize: qty,
                  unitLabel: symbol.includes("XAU") ? "oz" : "units",
                  openedAtUtc: nowIso,
                  openedBarTime: bars[bars.length - 1].time,
                  closedAtUtc: null,
                  status: "OPEN",
                  tp1Taken: false,
                  unrealizedR: 0,
                  realizedR: null,
                  realizedUsd: null,
                };
                state.paperTrades = [autoTrade, ...state.paperTrades].slice(0, MAX_PAPER_TRADES);
                statusChanges++;
              }
            }
          }
        }
      }

      const dur = Date.now() - startMs;
      state.lastTickAtUtc = nowIso;
      state.lastTickDurationMs = dur;
      state.lastTickError = null;
      state.totalTicks += 1;
      state.updatedAtUtc = nowIso;

      if (triggersFired > 0 || statusChanges > 0 || source === "manual") {
        this.dirtyAccounts.add(ownerId);
      }

      logger.learnCycle("FVG bot cycle completed", {
        accountId: ownerId,
        source,
        assetsProcessed,
        triggersFired,
        statusChanges,
        dirty: this.dirtyAccounts.has(ownerId),
        durationMs: dur,
      });

      return { ok: true, state: await this.getStatePayload(ownerId) };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      state.lastTickError = msg;
      logger.learnError("FVG tick failed", err, { accountId: ownerId, source });
      return { ok: false, state: await this.getStatePayload(ownerId) };
    } finally {
      this.runningTicks.delete(ownerId);
    }
  }

  private async flushAccount(ownerId: string): Promise<boolean> {
    const state = this.accounts.get(ownerId);
    if (!state) return false;
    try {
      await this.store.setUserSubDoc(
        ownerId,
        FVG_SUB,
        FVG_DOC_STATE,
        state as unknown as Record<string, unknown>
      );
      this.dirtyAccounts.delete(ownerId);
      return true;
    } catch (err) {
      logger.syncError("FVG account flush failed", err, { ownerId });
      throw err;
    }
  }

  public async flushDirtyAccountsToStorage(force = false): Promise<{
    flushedAccounts: number;
    skippedClean?: boolean;
    errors?: Record<string, string>;
  }> {
    const targets = force
      ? Array.from(new Set([...this.dirtyAccounts, ...this.accounts.keys()]))
      : Array.from(this.dirtyAccounts);

    if (targets.length === 0) {
      return { flushedAccounts: 0, skippedClean: true };
    }
    let flushedAccounts = 0;
    const errors: Record<string, string> = {};
    for (const ownerId of targets) {
      try {
        const ok = await this.flushAccount(ownerId);
        if (ok) flushedAccounts++;
      } catch (err) {
        errors[ownerId] = err instanceof Error ? err.message : String(err);
      }
    }
    return {
      flushedAccounts,
      errors: Object.keys(errors).length > 0 ? errors : undefined,
    };
  }
}

export function registerFvgRoutes(
  app: Express,
  authGate: AuthMiddlewareBundle,
  sharedStore: AuthAndSyncStore
): FvgBotService {
  const service = new FvgBotService(sharedStore);
  service.startBackgroundLoop();

  app.get("/api/fvg/state", authGate.requireFullAuth, async (req: Request, res: Response) => {
    try {
      const ownerId = resolveAccountOwnerId(req);
      const state = await service.getStatePayload(ownerId);
      res.json({ ok: true, state });
    } catch (err) {
      logger.apiError("GET /api/fvg/state failed", err, { method: "GET", path: "/api/fvg/state", status: 500 });
      res.status(500).json({ ok: false, error: err instanceof Error ? err.message : "Failed to load FVG state." });
    }
  });

  app.post(
    "/api/fvg/config",
    authGate.requireCsrfOrigin,
    authGate.requireFullAuth,
    async (req: Request, res: Response) => {
      try {
        const ownerId = resolveAccountOwnerId(req);
        const body = (req.body ?? {}) as {
          config?: Partial<FvgBotConfig>;
          watchlistSymbols?: string[];
          timeframe?: Timeframe;
          flushNow?: boolean;
        };
        const state = await service.updateConfig(ownerId, body);
        res.json({ ok: true, state });
      } catch (err) {
        logger.apiError("POST /api/fvg/config failed", err, { method: "POST", path: "/api/fvg/config", status: 500 });
        res.status(500).json({ ok: false, error: err instanceof Error ? err.message : "Failed to save FVG config." });
      }
    }
  );

  app.post(
    "/api/fvg/trades",
    authGate.requireCsrfOrigin,
    authGate.requireFullAuth,
    async (req: Request, res: Response) => {
      try {
        const ownerId = resolveAccountOwnerId(req);
        const trade = (req.body as { trade?: FvgPaperTrade })?.trade;
        if (!trade || !trade.id || !trade.symbol) {
          res.status(400).json({ ok: false, error: "Invalid FVG trade payload." });
          return;
        }
        const state = await service.openManualTrade(ownerId, trade);
        res.json({ ok: true, state });
      } catch (err) {
        logger.apiError("POST /api/fvg/trades failed", err, { method: "POST", path: "/api/fvg/trades", status: 500 });
        res.status(500).json({ ok: false, error: err instanceof Error ? err.message : "Failed to open FVG trade." });
      }
    }
  );

  app.post(
    "/api/fvg/trades/:id/close",
    authGate.requireCsrfOrigin,
    authGate.requireFullAuth,
    async (req: Request, res: Response) => {
      try {
        const ownerId = resolveAccountOwnerId(req);
        const exitPrice = (req.body as { exitPrice?: number })?.exitPrice;
        const state = await service.closeTradeManually(ownerId, String(req.params.id), exitPrice);
        res.json({ ok: true, state });
      } catch (err) {
        logger.apiError("POST /api/fvg/trades/:id/close failed", err, { method: "POST", path: "/api/fvg/trades/:id/close", status: 500 });
        res.status(500).json({ ok: false, error: err instanceof Error ? err.message : "Failed to close FVG trade." });
      }
    }
  );

  app.patch(
    "/api/fvg/trades/:id/notes",
    authGate.requireCsrfOrigin,
    authGate.requireFullAuth,
    async (req: Request, res: Response) => {
      try {
        const ownerId = resolveAccountOwnerId(req);
        const body = (req.body ?? {}) as { note?: string; tags?: string[] };
        const state = await service.updateTradeNotes(ownerId, String(req.params.id), body);
        res.json({ ok: true, state });
      } catch (err) {
        logger.apiError("PATCH /api/fvg/trades/:id/notes failed", err, {
          method: "PATCH",
          path: "/api/fvg/trades/:id/notes",
          status: 500,
        });
        res.status(500).json({ ok: false, error: err instanceof Error ? err.message : "Failed to save trade notes." });
      }
    }
  );

  app.delete(
    "/api/fvg/trades",
    authGate.requireCsrfOrigin,
    authGate.requireFullAuth,
    async (req: Request, res: Response) => {
      try {
        const ownerId = resolveAccountOwnerId(req);
        const state = await service.clearTrades(ownerId);
        res.json({ ok: true, state });
      } catch (err) {
        logger.apiError("DELETE /api/fvg/trades failed", err, { method: "DELETE", path: "/api/fvg/trades", status: 500 });
        res.status(500).json({ ok: false, error: err instanceof Error ? err.message : "Failed to clear FVG trades." });
      }
    }
  );

  app.post(
    "/api/fvg/tick",
    authGate.requireCsrfOrigin,
    authGate.requireFullAuth,
    async (req: Request, res: Response) => {
      try {
        const ownerId = resolveAccountOwnerId(req);
        const result = await service.runTick(ownerId, "manual");
        if (result.busy) {
          res.status(409).json({ ok: false, error: "FVG scan already running.", state: result.state });
          return;
        }
        res.json(result);
      } catch (err) {
        logger.apiError("POST /api/fvg/tick failed", err, { method: "POST", path: "/api/fvg/tick", status: 500 });
        res.status(500).json({ ok: false, error: err instanceof Error ? err.message : "FVG tick failed." });
      }
    }
  );

  return service;
}
