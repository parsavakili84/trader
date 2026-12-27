/**
 * Isolated Per-Market Deep Neural Brain Service & API Routes (`/api/sim-arena/market-brains/*`).
 *
 * Strictly isolates every `symbol__timeframe`:
 * - Dedicated Firestore/Turso document under `users/global_sim_arena_v1/market_brains/{SYMBOL}__{tf}`
 * - Own TF-GRN-GRU-PPO weights, own replay buffer, own loss-pattern memory, own OOS equity curve
 * - Single-flight mutex per scope so concurrent calls never corrupt a checkpoint
 */

import type { Express, Request, Response } from "express";
import type { AuthMiddlewareBundle } from "../authRoutes";
import type { MlPersistenceAdapter } from "../ml/mlStore";
import {
  deepTrainIsolatedMarket,
  marketScopeKey,
  verifyMarketSpecialistRecord,
  type MarketSpecialistRecord,
  type MarketSpecialistSummary,
} from "../../src/quant/deepMarketTrainer";
import type { Timeframe } from "../../src/quant/types";
import { fetchMultiYearBars } from "./historicalFetcher";
import { logger } from "../logger";

const BRAIN_OWNER_ID = "global_sim_arena_v1";
const BRAIN_SUBCOLLECTION = "market_brains";

const ALLOWED_TIMEFRAMES: Timeframe[] = ["1h", "4h", "1d"];

function normalizeTimeframe(raw: unknown): Timeframe {
  const s = String(raw || "4h").toLowerCase();
  return ALLOWED_TIMEFRAMES.includes(s as Timeframe) ? (s as Timeframe) : "4h";
}

function normalizeSymbol(raw: unknown): string {
  const cleaned = String(raw || "")
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "")
    .slice(0, 16);
  if (!cleaned) throw new Error("Symbol is required.");
  return cleaned;
}

export class MarketBrainService {
  private readonly cache = new Map<string, MarketSpecialistRecord>();
  private readonly busyScopes = new Set<string>();
  private hydrated = false;

  constructor(private readonly store: MlPersistenceAdapter) {}

  private async ensureHydrated(): Promise<void> {
    if (this.hydrated) return;
    try {
      const docs = await this.store.listUserSubCollection(BRAIN_OWNER_ID, BRAIN_SUBCOLLECTION);
      for (const item of docs) {
        const rec = item.data as unknown as MarketSpecialistRecord;
        if (verifyMarketSpecialistRecord(rec)) {
          this.cache.set(rec.summary.scopeKey, rec);
        }
      }
      this.hydrated = true;
    } catch (err) {
      logger.learnError("Failed to hydrate isolated market brains", err);
    }
  }

  public async listSummaries(): Promise<{
    summaries: MarketSpecialistSummary[];
    busyScopes: string[];
    storageBackend: string;
  }> {
    await this.ensureHydrated();
    const status = await this.store.getStatus();
    const summaries = Array.from(this.cache.values())
      .map((r) => r.summary)
      .sort((a, b) => b.oosMetrics.compositeScore - a.oosMetrics.compositeScore);
    return {
      summaries,
      busyScopes: Array.from(this.busyScopes.values()),
      storageBackend: status.storageBackend,
    };
  }

  public async trainOne(params: {
    symbol: string;
    timeframe: Timeframe;
    epochs?: number;
    years?: number;
    forcePromote?: boolean;
  }): Promise<{
    ok: boolean;
    busy?: boolean;
    summary?: MarketSpecialistSummary;
    promoted?: boolean;
    reason?: string;
    durationMs?: number;
  }> {
    await this.ensureHydrated();
    const symbol = normalizeSymbol(params.symbol);
    const timeframe = normalizeTimeframe(params.timeframe);
    const scopeKey = marketScopeKey(symbol, timeframe);

    if (this.busyScopes.has(scopeKey)) {
      return { ok: false, busy: true, reason: `${scopeKey} is already training.` };
    }

    this.busyScopes.add(scopeKey);
    try {
      // 1. Fetch real multi-year history strictly for THIS symbol
      const targetYears = Math.max(1, Math.min(5, Math.round(params.years ?? (timeframe === "1d" ? 4 : 2))));
      const history = await fetchMultiYearBars(symbol, timeframe, targetYears);

      // 2. Load incumbent ONLY for this exact symbol__timeframe (never cross-market)
      const incumbent = this.cache.get(scopeKey) ?? null;

      // 3. Run deep multi-epoch causal training with hard-negative loss replay
      const epochs = Math.max(2, Math.min(6, Math.round(params.epochs ?? 4)));
      const seed =
        Array.from(scopeKey).reduce((acc, ch) => (acc * 31 + ch.charCodeAt(0)) >>> 0, 2166136261) ^
        (incumbent ? incumbent.summary.modelVersion * 7919 : 0);

      const trained = deepTrainIsolatedMarket({
        symbol,
        timeframe,
        venueUsed: history.venueUsed,
        bars: history.bars,
        epochs,
        seed,
        incumbent,
        forcePromote: Boolean(params.forcePromote),
      });

      // 4. Persist durably to Turso / Firestore / local fallback
      await this.store.setUserSubDoc(
        BRAIN_OWNER_ID,
        BRAIN_SUBCOLLECTION,
        scopeKey,
        trained.record as unknown as Record<string, unknown>
      );
      this.cache.set(scopeKey, trained.record);

      logger.learnCycle("Isolated market brain trained", {
        scopeKey,
        bars: history.bars.length,
        years: history.yearsCovered,
        promoted: trained.promoted,
        oosScore: trained.record.summary.oosMetrics.compositeScore,
        durationMs: trained.durationMs,
      });

      return {
        ok: true,
        summary: trained.record.summary,
        promoted: trained.promoted,
        reason: trained.reason,
        durationMs: trained.durationMs,
      };
    } finally {
      this.busyScopes.delete(scopeKey);
    }
  }

  public async trainAllSequentially(params: {
    symbols: string[];
    timeframe: Timeframe;
    epochs?: number;
    years?: number;
  }): Promise<
    Array<{
      symbol: string;
      scopeKey: string;
      ok: boolean;
      promoted?: boolean;
      reason?: string;
      summary?: MarketSpecialistSummary;
      error?: string;
    }>
  > {
    const tf = normalizeTimeframe(params.timeframe);
    const uniqueSymbols = Array.from(
      new Set(
        (Array.isArray(params.symbols) ? params.symbols : [])
          .map((s) => String(s || "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 16))
          .filter(Boolean)
      )
    ).slice(0, 8);

    const results: Array<{
      symbol: string;
      scopeKey: string;
      ok: boolean;
      promoted?: boolean;
      reason?: string;
      summary?: MarketSpecialistSummary;
      error?: string;
    }> = [];

    for (const symbol of uniqueSymbols) {
      const scopeKey = marketScopeKey(symbol, tf);
      try {
        const res = await this.trainOne({
          symbol,
          timeframe: tf,
          epochs: params.epochs,
          years: params.years,
        });
        if (!res.ok) {
          results.push({ symbol, scopeKey, ok: false, error: res.reason || "Busy" });
        } else {
          results.push({
            symbol,
            scopeKey,
            ok: true,
            promoted: res.promoted,
            reason: res.reason,
            summary: res.summary,
          });
        }
      } catch (err) {
        results.push({
          symbol,
          scopeKey,
          ok: false,
          error: err instanceof Error ? err.message : "Training failed.",
        });
      }
    }
    return results;
  }
}

export function registerMarketBrainRoutes(
  app: Express,
  authGate: AuthMiddlewareBundle,
  sharedStore: MlPersistenceAdapter
): MarketBrainService {
  const service = new MarketBrainService(sharedStore);

  app.get("/api/sim-arena/market-brains", authGate.requireFullAuth, async (_req: Request, res: Response) => {
    try {
      const data = await service.listSummaries();
      res.json({ ok: true, ...data });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : "Failed to load isolated market brains.",
      });
    }
  });

  app.post(
    "/api/sim-arena/market-brains/train",
    authGate.requireCsrfOrigin,
    authGate.requireFullAuth,
    async (req: Request, res: Response) => {
      try {
        const body = (req.body ?? {}) as {
          symbol?: string;
          timeframe?: Timeframe;
          epochs?: number;
          years?: number;
          forcePromote?: boolean;
        };
        const result = await service.trainOne({
          symbol: String(body.symbol || ""),
          timeframe: normalizeTimeframe(body.timeframe),
          epochs: Number.isFinite(body.epochs) ? Number(body.epochs) : undefined,
          years: Number.isFinite(body.years) ? Number(body.years) : undefined,
          forcePromote: Boolean(body.forcePromote),
        });
        if (result.busy) {
          res.status(409).json({ ok: false, error: result.reason });
          return;
        }
        res.json(result);
      } catch (err) {
        res.status(500).json({
          ok: false,
          error: err instanceof Error ? err.message : "Isolated market training failed.",
        });
      }
    }
  );

  app.post(
    "/api/sim-arena/market-brains/train-all",
    authGate.requireCsrfOrigin,
    authGate.requireFullAuth,
    async (req: Request, res: Response) => {
      try {
        const body = (req.body ?? {}) as {
          symbols?: string[];
          timeframe?: Timeframe;
          epochs?: number;
          years?: number;
        };
        const results = await service.trainAllSequentially({
          symbols: Array.isArray(body.symbols) ? body.symbols : [],
          timeframe: normalizeTimeframe(body.timeframe),
          epochs: Number.isFinite(body.epochs) ? Number(body.epochs) : undefined,
          years: Number.isFinite(body.years) ? Number(body.years) : undefined,
        });
        const list = await service.listSummaries();
        res.json({ ok: true, results, ...list });
      } catch (err) {
        res.status(500).json({
          ok: false,
          error: err instanceof Error ? err.message : "Sequential multi-market training failed.",
        });
      }
    }
  );

  return service;
}
