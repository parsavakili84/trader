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

function computeEasterSundayUtc(year: number): { month: number; day: number } {
  // Anonymous Gregorian algorithm (valid for all Gregorian calendar years)
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31) - 1; // 0-based
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return { month, day };
}

function isNthWeekdayOfMonth(d: Date, monthZeroBased: number, weekday: number, nth: number): boolean {
  if (d.getUTCMonth() !== monthZeroBased || d.getUTCDay() !== weekday) return false;
  const dayOfMonth = d.getUTCDate();
  return Math.floor((dayOfMonth - 1) / 7) + 1 === nth;
}

function isLastWeekdayOfMonth(d: Date, monthZeroBased: number, weekday: number): boolean {
  if (d.getUTCMonth() !== monthZeroBased || d.getUTCDay() !== weekday) return false;
  const nextWeek = new Date(Date.UTC(d.getUTCFullYear(), monthZeroBased, d.getUTCDate() + 7));
  return nextWeek.getUTCMonth() !== monthZeroBased;
}

export function isUsMarketHolidayUtc(monthZeroBased: number, dayOfMonth: number, year?: number): boolean {
  // Fixed major US/CME/global market closures: New Year's Day (Jan 1), Juneteenth (Jun 19), Independence Day (Jul 4), Christmas (Dec 25)
  if (monthZeroBased === 0 && dayOfMonth === 1) return true;
  if (monthZeroBased === 5 && dayOfMonth === 19) return true;
  if (monthZeroBased === 6 && dayOfMonth === 4) return true;
  if (monthZeroBased === 11 && dayOfMonth === 25) return true;

  if (typeof year === "number" && Number.isFinite(year)) {
    const d = new Date(Date.UTC(year, monthZeroBased, dayOfMonth));
    // MLK Day (3rd Mon Jan), Presidents' Day (3rd Mon Feb), Memorial Day (last Mon May),
    // Labor Day (1st Mon Sep), Thanksgiving (4th Thu Nov)
    if (isNthWeekdayOfMonth(d, 0, 1, 3)) return true;
    if (isNthWeekdayOfMonth(d, 1, 1, 3)) return true;
    if (isLastWeekdayOfMonth(d, 4, 1)) return true;
    if (isNthWeekdayOfMonth(d, 8, 1, 1)) return true;
    if (isNthWeekdayOfMonth(d, 10, 4, 4)) return true;

    // Good Friday (2 days before Easter Sunday)
    const easter = computeEasterSundayUtc(year);
    const goodFriday = new Date(Date.UTC(year, easter.month, easter.day - 2));
    if (
      goodFriday.getUTCMonth() === monthZeroBased &&
      goodFriday.getUTCDate() === dayOfMonth
    ) {
      return true;
    }
  }
  return false;
}

function isHolidayEarlyCloseUtc(d: Date): boolean {
  const month = d.getUTCMonth();
  const dayOfMonth = d.getUTCDate();
  const hour = d.getUTCHours();
  // Christmas Eve (Dec 24): CME COMEX metals & thin holiday session closes early (~14:00–18:45 UTC)
  if (month === 11 && dayOfMonth === 24 && hour >= 14) return true;
  // Boxing Day (Dec 26) thin/closed global liquidity
  if (month === 11 && dayOfMonth === 26) return true;
  // New Year's Eve (Dec 31) early settlement
  if (month === 11 && dayOfMonth === 31 && hour >= 18) return true;
  // Day after Thanksgiving (Black Friday) early CME close
  const prevDay = new Date(Date.UTC(d.getUTCFullYear(), month, dayOfMonth - 1));
  if (isNthWeekdayOfMonth(prevDay, 10, 4, 4) && hour >= 18) return true;
  return false;
}

export function isMetalsClosedAtUtc(
  tsSec: number,
  includeDailyBreak = true,
  kind: MarketScheduleSpec["kind"] = "FOREX_COMEX_METALS"
): boolean {
  const d = new Date(tsSec * 1000);
  const day = d.getUTCDay(); // 0=Sun .. 5=Fri .. 6=Sat
  const hour = d.getUTCHours();

  if (isUsMarketHolidayUtc(d.getUTCMonth(), d.getUTCDate(), d.getUTCFullYear())) return true;
  if (isHolidayEarlyCloseUtc(d)) return true;
  if (day === 6) return true;
  if (day === 5 && hour >= 21) return true;
  // Yahoo Forex Spot feeds reopen Monday 00:00 UTC (Sunday 23:00 UTC is still closed),
  // while COMEX Globex metals reopen Sunday 23:00 UTC.
  if (day === 0 && (kind === "FOREX_SPOT" ? hour <= 23 : hour < 23)) return true;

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

  // For daily bars, weekend/holiday skips 1..4 calendar days cleanly
  if (timeframe === "1d") {
    for (let t = prevBarTimeSec + stepSec; t < currBarTimeSec; t += stepSec) {
      const d = new Date(t * 1000);
      const dow = d.getUTCDay();
      if (
        dow !== 0 &&
        dow !== 6 &&
        !isUsMarketHolidayUtc(d.getUTCMonth(), d.getUTCDate(), d.getUTCFullYear()) &&
        !(d.getUTCMonth() === 11 && d.getUTCDate() === 26)
      ) {
        return false;
      }
    }
    return true;
  }

  // Cap unscheduled multi-week anomalies (> 108h / 4.5 days) as real gaps even for metals/FX
  if (deltaSec > 108 * 3600) return false;

  // Check every intermediate missing bar slot between prevBarTimeSec and currBarTimeSec
  for (let t = prevBarTimeSec + stepSec; t < currBarTimeSec - stepSec * 0.25; t += stepSec) {
    if (!isMetalsClosedAtUtc(t, schedule.hasDailyMaintenanceBreak, schedule.kind)) {
      return false;
    }
  }
  return true;
}

/**
 * Returns true if the current UTC clock is inside a scheduled metals/forex market closure
 * (Forex weekend or COMEX daily 21:00–23:00 UTC maintenance window).
 */
export function isMetalsMarketCurrentlyClosed(symbol: string, nowMs: number = Date.now()): boolean {
  const schedule = getMarketSchedule(symbol);
  if (schedule.kind === "CRYPTO_24_7") return false;
  return isMetalsClosedAtUtc(Math.floor(nowMs / 1000), schedule.hasDailyMaintenanceBreak, schedule.kind);
}
