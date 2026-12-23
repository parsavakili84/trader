/**
 * Instrument-aware market trading hours calendar (UTC).
 *
 * - Crypto-backed 24/7 Gold tokens (PAXGUSDT, XAUTUSDT, BTCUSDT, etc.): always open.
 * - Spot / COMEX Gold & Silver (XAUUSD, GC=F, XAGUSD):
 *   - Weekend closure: Friday 21:00/22:00 UTC through Sunday 23:00 UTC.
 *   - Daily COMEX maintenance settlement break: ~21:00–23:00 UTC (Mon–Thu).
 *   - Major US holidays when COMEX/spot feeds pause (e.g., Jan 1, Dec 25).
 */

import { TIMEFRAME_MS } from "./syntheticData";
import type { Timeframe } from "./types";

export interface MarketScheduleSpec {
  kind: "CRYPTO_24_7" | "FOREX_COMEX_METALS" | "FOREX_SPOT";
  hasWeekendClosure: boolean;
  hasDailyMaintenanceBreak: boolean;
}

const FOREX_SPOT_SET = new Set([
  "EURUSD",
  "GBPUSD",
  "USDJPY",
  "AUDUSD",
  "USDCAD",
  "USDCHF",
  "NZDUSD",
  "EURJPY",
  "GBPJPY",
]);

export function getMarketSchedule(symbol: string): MarketScheduleSpec {
  const s = symbol.toUpperCase();
  if (s === "XAUUSD" || s === "GC=F" || s === "XAGUSD" || s.includes("COMEX")) {
    return {
      kind: "FOREX_COMEX_METALS",
      hasWeekendClosure: true,
      hasDailyMaintenanceBreak: true,
    };
  }
  if (FOREX_SPOT_SET.has(s)) {
    return {
      kind: "FOREX_SPOT",
      hasWeekendClosure: true,
      hasDailyMaintenanceBreak: false,
    };
  }
  return {
    kind: "CRYPTO_24_7",
    hasWeekendClosure: false,
    hasDailyMaintenanceBreak: false,
  };
}

export function isUsMarketHolidayUtc(monthZeroBased: number, dayOfMonth: number): boolean {
  // Fixed major US market closures: New Year's Day (Jan 1), Independence Day (Jul 4), Christmas (Dec 25)
  if (monthZeroBased === 0 && dayOfMonth === 1) return true;
  if (monthZeroBased === 6 && dayOfMonth === 4) return true;
  if (monthZeroBased === 11 && dayOfMonth === 25) return true;
  return false;
}

export function isMetalsClosedAtUtc(tsSec: number, includeDailyBreak = true): boolean {
  const d = new Date(tsSec * 1000);
  const day = d.getUTCDay(); // 0=Sun .. 5=Fri .. 6=Sat
  const hour = d.getUTCHours();

  if (isUsMarketHolidayUtc(d.getUTCMonth(), d.getUTCDate())) return true;
  if (day === 6) return true;
  if (day === 5 && hour >= 21) return true;
  if (day === 0 && hour < 23) return true;

  // Normal COMEX daily maintenance break (~21:00–23:00 UTC)
  if (includeDailyBreak && (hour === 21 || hour === 22)) return true;

  return false;
}

/**
 * Returns true ONLY if an observed bar-to-bar gap (`currTimeSec - prevTimeSec > step`)
 * is fully explained by a scheduled market closure (COMEX daily break / weekend / US holiday).
 * For 24/7 symbols (PAXGUSDT, XAUTUSDT, crypto), always returns false.
 */
export function isScheduledMarketClosure(
  symbol: string,
  prevBarTimeSec: number,
  currBarTimeSec: number,
  timeframe: Timeframe
): boolean {
  const schedule = getMarketSchedule(symbol);
  if (schedule.kind === "CRYPTO_24_7") return false;

  const stepSec = Math.max(60, Math.round(TIMEFRAME_MS[timeframe] / 1000));
  const deltaSec = currBarTimeSec - prevBarTimeSec;
  if (deltaSec <= stepSec * 1.15) return false;

  // For daily bars, weekend/holiday skips 1..3 calendar days cleanly
  if (timeframe === "1d") {
    for (let t = prevBarTimeSec + stepSec; t < currBarTimeSec; t += stepSec) {
      const d = new Date(t * 1000);
      const dow = d.getUTCDay();
      if (dow !== 0 && dow !== 6 && !isUsMarketHolidayUtc(d.getUTCMonth(), d.getUTCDate())) {
        return false;
      }
    }
    return true;
  }

  // Cap unscheduled multi-week anomalies (> 90h) as real gaps even for metals
  if (deltaSec > 90 * 3600) return false;

  // Check every intermediate missing bar slot between prevBarTimeSec and currBarTimeSec
  for (let t = prevBarTimeSec + stepSec; t < currBarTimeSec - stepSec * 0.25; t += stepSec) {
    if (!isMetalsClosedAtUtc(t, schedule.hasDailyMaintenanceBreak)) {
      return false;
    }
  }
  return true;
}

/**
 * Returns true if the current UTC clock is inside a scheduled metals market closure
 * (Forex weekend or COMEX daily 21:00–23:00 UTC maintenance window).
 */
export function isMetalsMarketCurrentlyClosed(symbol: string, nowMs: number = Date.now()): boolean {
  const schedule = getMarketSchedule(symbol);
  if (schedule.kind === "CRYPTO_24_7") return false;
  return isMetalsClosedAtUtc(Math.floor(nowMs / 1000), schedule.hasDailyMaintenanceBreak);
}
