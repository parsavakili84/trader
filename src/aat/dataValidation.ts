/**
 * Market Data Validation, Provenance & Closed-Candle Freshness Gate for AAT.
 *
 * Enforced quantitative invariants:
 * - Strictly separates CLOSED candles (`closeTime <= nowMs`) from the current
 *   unfinished live candle (`incompleteBar`). Incomplete candles NEVER enter
 *   closed-bar feature pipelines, strategy evaluations, backtests, or training.
 * - Strictly rejects future-dated bar opens (`time * 1000 > nowMs`).
 * - Never fabricates missing bars or replaces missing volume with fake constants.
 * - Tags every series with explicit `dataClassification` and `instrumentIdentity`.
 */

import type { OhlcBar, Timeframe } from "../quant/types";
import type {
  AatDataClassification,
  AatInstrumentIdentity,
  AatMarketHealth,
  AatValidatedSeries,
} from "./types";

const INTERVAL_MS_MAP: Record<Timeframe, number> = {
  "5m": 5 * 60_000,
  "15m": 15 * 60_000,
  "1h": 60 * 60_000,
  "4h": 4 * 60 * 60_000,
  "1d": 24 * 60 * 60_000,
};

export function intervalMs(tf: Timeframe): number {
  return INTERVAL_MS_MAP[tf];
}

export function buildInstrumentIdentity(symbol: string, provider: string): AatInstrumentIdentity {
  const cleanSym = String(symbol || "UNKNOWN").toUpperCase().replace(/[^A-Z0-9]/g, "");
  const cleanProvider = String(provider || "unknown").toLowerCase();
  const exchange = cleanProvider.includes("binance")
    ? "BINANCE"
    : cleanProvider.includes("bybit")
      ? "BYBIT"
      : cleanProvider.includes("yahoo")
        ? "YAHOO"
        : cleanProvider.toUpperCase();

  let baseCurrency = cleanSym;
  let quoteCurrency = "USD";
  for (const quote of ["USDT", "USDC", "BUSD", "USD", "EUR", "BTC"]) {
    if (cleanSym.endsWith(quote) && cleanSym.length > quote.length) {
      baseCurrency = cleanSym.slice(0, -quote.length);
      quoteCurrency = quote;
      break;
    }
  }

  return {
    provider: cleanProvider,
    exchange,
    symbol: cleanSym,
    instrumentType: "SPOT",
    baseCurrency,
    quoteCurrency,
    sourceId: `${exchange}:SPOT:${cleanSym}`,
  };
}

export interface ValidateBarsOptions {
  symbol: string;
  timeframe: Timeframe;
  provider: string;
  rawBars: OhlcBar[];
  nowMs?: number;
  maxStaleMinutes?: number;
  bid?: number | null;
  ask?: number | null;
  minBars?: number;
  /** Optional explicit classification override (e.g., "HISTORICAL", "SYNTHETIC", "DEMO"). */
  sourceClassification?: "LIVE" | "HISTORICAL" | "SYNTHETIC" | "DEMO";
}

/**
 * Validates raw OHLCV bars strictly:
 * - Rejects future bar opens (`time * 1000 > nowMs`)
 * - Separates unfinished live candles (`closeTime > nowMs`) into `incompleteBar`
 * - Rejects malformed OHLC (NaN, <=0, high < max(o,c,l), low > min(o,c,h), negative volume)
 * - Tracks missing/zero volume honestly without fabricating placeholder volume
 * - Deduplicates identical bar open times (retaining latest observation)
 * - Counts missing candle intervals and classifies provenance honestly
 */
export function validateMarketSeries(opts: ValidateBarsOptions): AatValidatedSeries {
  const nowMs = opts.nowMs ?? Date.now();
  const maxStaleSec = (opts.maxStaleMinutes ?? 180) * 60;
  const stepMs = INTERVAL_MS_MAP[opts.timeframe];
  const stepSec = Math.floor(stepMs / 1000);
  const minBars = opts.minBars ?? 30;
  const instrumentIdentity = buildInstrumentIdentity(opts.symbol, opts.provider);

  let futureRejected = 0;
  let malformedRejected = 0;
  let duplicatesRemoved = 0;
  let missingVolumeCount = 0;
  let incompleteBar: OhlcBar | null = null;

  const dedupedClosed = new Map<number, OhlcBar>();

  for (const bar of opts.rawBars) {
    if (!bar) {
      malformedRejected++;
      continue;
    }
    const { time, open, high, low, close, volume } = bar;
    const closeTime =
      Number.isFinite(bar.closeTime) && bar.closeTime > 0
        ? bar.closeTime
        : time * 1000 + stepMs;

    if (
      !Number.isFinite(time) ||
      time <= 0 ||
      !Number.isFinite(open) ||
      !Number.isFinite(high) ||
      !Number.isFinite(low) ||
      !Number.isFinite(close) ||
      !Number.isFinite(volume) ||
      open <= 0 ||
      high <= 0 ||
      low <= 0 ||
      close <= 0 ||
      volume < 0
    ) {
      malformedRejected++;
      continue;
    }

    // OHLC geometric integrity
    if (
      high + 1e-12 < Math.max(open, close, low) ||
      low - 1e-12 > Math.min(open, close, high)
    ) {
      malformedRejected++;
      continue;
    }

    // Strict future-open rejection (zero tolerance for future opens)
    if (time * 1000 > nowMs) {
      futureRejected++;
      continue;
    }

    const sanitized: OhlcBar = {
      time: Math.floor(time),
      closeTime,
      open,
      high,
      low,
      close,
      volume,
    };

    // Strict closed-candle boundary: unfinished bars are isolated, never mixed into closedBars
    if (closeTime > nowMs) {
      if (!incompleteBar || sanitized.time >= incompleteBar.time) {
        incompleteBar = sanitized;
      }
      continue;
    }

    if (volume === 0) {
      missingVolumeCount++;
    }

    if (dedupedClosed.has(sanitized.time)) {
      duplicatesRemoved++;
    }
    dedupedClosed.set(sanitized.time, sanitized);
  }

  const bars = Array.from(dedupedClosed.values()).sort((a, b) => a.time - b.time);

  let missingIntervals = 0;
  for (let i = 1; i < bars.length; i++) {
    const gap = bars[i].time - bars[i - 1].time;
    if (gap > stepSec * 1.5) {
      missingIntervals += Math.max(0, Math.round(gap / stepSec) - 1);
    }
  }

  const last = bars[bars.length - 1];
  const lastPrice = last ? last.close : 0;
  const lastCandleTimeSec = last ? last.time : 0;
  const lastCandleCloseTimeMs = last ? last.closeTime : 0;
  const refMs = last ? Math.min(nowMs, last.closeTime) : 0;
  const freshnessSec = last
    ? Math.max(0, Math.round((nowMs - Math.max(last.time * 1000, refMs)) / 1000))
    : Number.MAX_SAFE_INTEGER;
  const isStale = !last || freshnessSec > maxStaleSec;

  let spreadBpsEstimate = 2.5; // conservative crypto spot estimate when orderbook unavailable
  const bid =
    typeof opts.bid === "number" && Number.isFinite(opts.bid) && opts.bid > 0 ? opts.bid : null;
  const ask =
    typeof opts.ask === "number" && Number.isFinite(opts.ask) && opts.ask > 0 ? opts.ask : null;
  if (bid !== null && ask !== null && ask >= bid && bid > 0) {
    const mid = (bid + ask) / 2;
    spreadBpsEstimate = Math.min(50, Math.max(0.2, ((ask - bid) / mid) * 10_000));
  }

  // Determine explicit data classification (never mislabel synthetic/demo/stale/incomplete as LIVE)
  let dataClassification: AatDataClassification;
  if (opts.sourceClassification === "SYNTHETIC" || opts.sourceClassification === "DEMO") {
    dataClassification = opts.sourceClassification;
  } else if (bars.length === 0) {
    dataClassification = incompleteBar
      ? "INCOMPLETE"
      : malformedRejected > 0 || futureRejected > 0
        ? "INVALID"
        : "MISSING";
  } else if (bars.length < minBars) {
    dataClassification = "INCOMPLETE";
  } else if (isStale && opts.sourceClassification !== "HISTORICAL") {
    dataClassification = "STALE";
  } else {
    dataClassification = opts.sourceClassification === "HISTORICAL" ? "HISTORICAL" : "LIVE";
  }

  const isRealTradableClass = dataClassification === "LIVE" || dataClassification === "HISTORICAL";
  const healthy =
    bars.length >= minBars &&
    (!isStale || dataClassification === "HISTORICAL") &&
    lastPrice > 0 &&
    isRealTradableClass;

  let error: string | null = null;
  if (dataClassification === "SYNTHETIC" || dataClassification === "DEMO") {
    error = `Non-real data classification (${dataClassification}): ineligible for live paper trading or online learning.`;
  } else if (bars.length < minBars) {
    error = `Insufficient validated closed candles (${bars.length}/${minBars}).`;
  } else if (isStale && dataClassification !== "HISTORICAL") {
    error = `Market data stale (${Math.round(freshnessSec / 60)}m old > ${Math.round(maxStaleSec / 60)}m limit).`;
  }

  const health: AatMarketHealth = {
    symbol: opts.symbol,
    provider: opts.provider,
    dataClassification,
    instrumentIdentity,
    healthy,
    lastCandleTimeSec,
    lastCandleCloseTimeMs,
    freshnessSec:
      Number.isFinite(freshnessSec) && freshnessSec < Number.MAX_SAFE_INTEGER ? freshnessSec : -1,
    isStale,
    candleCount: bars.length,
    incompleteBarExcluded: Boolean(incompleteBar),
    lastIncompleteBarTimeSec: incompleteBar ? incompleteBar.time : null,
    lastIncompletePrice: incompleteBar ? incompleteBar.close : null,
    missingVolumeCount,
    duplicatesRemoved,
    futureRejected,
    malformedRejected,
    missingIntervals,
    spreadBpsEstimate: Math.round(spreadBpsEstimate * 100) / 100,
    lastPrice,
    bid,
    ask,
    checkedAtUtc: new Date(nowMs).toISOString(),
    error,
  };

  return {
    symbol: opts.symbol,
    timeframe: opts.timeframe,
    provider: opts.provider,
    dataClassification,
    instrumentIdentity,
    bars,
    incompleteBar,
    health,
  };
}
