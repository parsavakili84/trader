/**
 * Multi-Symbol Watchlist Radar & Live Scanner.
 * Evaluates multiple symbols deterministically without mutating RL memory (`skipRlSave: true`).
 */

import { computeUnifiedConfluence } from "./confluence";
import { analyzeMarket, fetchAndAnalyzeSymbol } from "./engine";
import { synthesizeExecutiveVerdict, type ExecutiveDecision, type ExecutiveStrength } from "./executiveVerdict";
import type {
  AnalysisSnapshot,
  DataMode,
  GoldMacroSnapshot,
  MarketRegime,
  OhlcBar,
  Timeframe,
  Venue,
} from "./types";

export interface WatchlistRadarRow {
  symbol: string;
  timeframe: Timeframe;
  price: number;
  changePct: number;
  action: ExecutiveDecision;
  strength: ExecutiveStrength;
  confidenceScore: number;
  regime: MarketRegime;
  lowLiqChop: boolean;
  rsi14: number | null;
  rvol: number;
  dataSource: DataMode;
  venueUsed: string;
  updatedAtUtc: string;
  entryAnchor?: number;
  invalidationLevel?: number;
  target1_5R?: number;
  target2R?: number;
  /** Trailing close-to-close returns for real multi-asset correlation-regime & risk-parity analysis */
  recentReturns?: number[];
  error?: string;
}

export function buildWatchlistRowFromSnapshot(params: {
  snapshot: AnalysisSnapshot;
  macro: GoldMacroSnapshot | null;
  blackoutWindowMinutes?: number;
  manualUsdEventOffsetMinutes?: number | null;
}): WatchlistRadarRow {
  const { snapshot, macro } = params;
  const bars = snapshot.bars;
  const lastIdx = bars.length - 1;
  const lastClose = bars[lastIdx]?.close ?? 0;
  const refIdx = Math.max(0, lastIdx - 24);
  const refClose = bars[refIdx]?.close ?? lastClose;
  const changePct =
    refClose > 0 ? Math.round(((lastClose - refClose) / refClose) * 10000) / 100 : 0;

  const recentReturns: number[] = [];
  const startRetIdx = Math.max(1, bars.length - 60);
  for (let i = startRetIdx; i < bars.length; i++) {
    const prev = bars[i - 1]?.close;
    const curr = bars[i]?.close;
    if (Number.isFinite(prev) && prev > 0 && Number.isFinite(curr)) {
      recentReturns.push(Math.round(((curr - prev) / prev) * 1e6) / 1e6);
    }
  }

  const confluence = computeUnifiedConfluence({
    snapshot,
    macro,
    blackoutWindowMinutes: params.blackoutWindowMinutes ?? 45,
    manualUsdEventOffsetMinutes: params.manualUsdEventOffsetMinutes ?? null,
    mtfAlignment: null,
  });

  const verdict = synthesizeExecutiveVerdict({
    snapshot,
    confluence,
    macro,
  });

  const rawRsi = snapshot.indicators.rsi14[lastIdx];
  const rsi14 = typeof rawRsi === "number" && Number.isFinite(rawRsi) ? Math.round(rawRsi * 10) / 10 : null;

  return {
    symbol: snapshot.symbol,
    timeframe: snapshot.timeframe,
    price: lastClose,
    changePct,
    action: verdict.action,
    strength: verdict.strength,
    confidenceScore: Math.round(verdict.confidenceScore),
    regime: snapshot.regime.current,
    lowLiqChop: snapshot.regime.lowLiqChop,
    rsi14,
    rvol: Math.round(snapshot.regime.rvol * 100) / 100,
    dataSource: snapshot.dataSource,
    venueUsed: snapshot.venueUsed,
    updatedAtUtc: snapshot.scannedAtUtc,
    entryAnchor: verdict.numericLevels?.entryAnchor,
    invalidationLevel: verdict.numericLevels?.invalidationLevel,
    target1_5R: verdict.numericLevels?.target1_5R,
    target2R: verdict.numericLevels?.target2R,
    recentReturns,
  };
}

/**
 * Pure deterministic helper for unit tests and offline evaluation.
 * Never touches or mutates persisted RL memory.
 */
export function computeWatchlistRowFromBars(params: {
  symbol: string;
  timeframe: Timeframe;
  rawBars: OhlcBar[];
  venueUsed?: string;
  dataSource?: DataMode;
  macro?: GoldMacroSnapshot | null;
  nowMs?: number;
}): WatchlistRadarRow {
  const snapshot = analyzeMarket({
    symbol: params.symbol,
    timeframe: params.timeframe,
    rawBars: params.rawBars,
    venueUsed: params.venueUsed ?? "Synthetic Radar",
    dataSource: params.dataSource ?? "demo",
    nowMs: params.nowMs,
    macroBiasScore: params.macro?.biasScore ?? null,
    skipRlSave: true,
  });

  return buildWatchlistRowFromSnapshot({
    snapshot,
    macro: params.macro ?? null,
  });
}

export async function scanWatchlistSymbols(params: {
  symbols: string[];
  timeframe: Timeframe;
  primaryVenue: Venue;
  mode: DataMode;
  macro: GoldMacroSnapshot | null;
  blackoutWindowMinutes?: number;
  manualUsdEventOffsetMinutes?: number | null;
  activeSnapshot?: AnalysisSnapshot | null;
  signal?: AbortSignal;
  onRow?: (row: WatchlistRadarRow) => void;
}): Promise<WatchlistRadarRow[]> {
  const uniqueSymbols = Array.from(
    new Set(
      params.symbols
        .map((s) => s.toUpperCase().replace(/[^A-Z0-9]/g, ""))
        .filter((s) => s.length >= 3)
    )
  ).slice(0, 6);

  const results: WatchlistRadarRow[] = new Array(uniqueSymbols.length);
  let cursor = 0;

  const worker = async () => {
    while (cursor < uniqueSymbols.length) {
      if (params.signal?.aborted) return;
      const idx = cursor++;
      const sym = uniqueSymbols[idx];

      // Reuse active snapshot for the currently open symbol when it matches timeframe & mode
      if (
        params.activeSnapshot &&
        params.activeSnapshot.symbol === sym &&
        params.activeSnapshot.timeframe === params.timeframe &&
        params.activeSnapshot.dataSource === params.mode
      ) {
        const row = buildWatchlistRowFromSnapshot({
          snapshot: params.activeSnapshot,
          macro: params.macro,
          blackoutWindowMinutes: params.blackoutWindowMinutes,
          manualUsdEventOffsetMinutes: params.manualUsdEventOffsetMinutes,
        });
        results[idx] = row;
        params.onRow?.(row);
        continue;
      }

      try {
        const snap = await fetchAndAnalyzeSymbol({
          symbol: sym,
          timeframe: params.timeframe,
          primaryVenue: params.primaryVenue,
          mode: params.mode,
          macroBiasScore: params.macro?.biasScore ?? null,
          skipRlSave: true,
        });
        if (params.signal?.aborted) return;
        const row = buildWatchlistRowFromSnapshot({
          snapshot: snap,
          macro: params.macro,
          blackoutWindowMinutes: params.blackoutWindowMinutes,
          manualUsdEventOffsetMinutes: params.manualUsdEventOffsetMinutes,
        });
        results[idx] = row;
        params.onRow?.(row);
      } catch (err) {
        if (params.signal?.aborted) return;
        const fallbackRow: WatchlistRadarRow = {
          symbol: sym,
          timeframe: params.timeframe,
          price: 0,
          changePct: 0,
          action: "HOLD",
          strength: "HOLD_UNCERTAIN",
          confidenceScore: 0,
          regime: "RANGING",
          lowLiqChop: false,
          rsi14: null,
          rvol: 0,
          dataSource: params.mode,
          venueUsed: "Unavailable",
          updatedAtUtc: new Date().toISOString(),
          error: err instanceof Error ? err.message : "Scan failed",
        };
        results[idx] = fallbackRow;
        params.onRow?.(fallbackRow);
      }
    }
  };

  const concurrency = Math.min(2, uniqueSymbols.length);
  await Promise.all(Array.from({ length: concurrency }, () => worker()));
  return results.filter(Boolean);
}
