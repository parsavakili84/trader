/**
 * Gold Macro Divergence Detector & USD High-Impact Event Caution / Blackout Filter.
 *
 * Strictly Read-Only:
 * - Classifies directional alignment between Gold's recent closed-bar move and DXY/US10Y.
 * - Detects proximity to high-impact USD macro events (CPI, NFP, FOMC, PCE, Fed Chair)
 *   using live parsed events + curated calendar schedule + user manual test override.
 */

import { isUsMarketHolidayUtc } from "./marketSchedule";
import type {
  BlackoutWindowState,
  GoldMacroSnapshot,
  MacroDivergenceAssessment,
  OhlcBar,
  UsdMacroEvent,
} from "./types";

/**
 * Assesses whether Gold's trailing price move aligns with or diverges from USD & US10Y yields.
 * - Gold up & DXY/US10Y down (or Gold down & DXY/US10Y up) -> ALIGNED_TAILWIND
 * - Gold up while BOTH/dominant DXY & US10Y rising -> SAFE_HAVEN_DIVERGENCE (risk-off hedge)
 * - Gold falling with rising DXY/US10Y -> MACRO_HEADWIND
 */
export function assessMacroDivergence(
  bars: OhlcBar[],
  macro: GoldMacroSnapshot | null,
  lookbackBars = 12
): MacroDivergenceAssessment {
  const n = bars.length;
  const recentIdx = Math.max(0, n - 1);
  const baseIdx = Math.max(0, n - 1 - lookbackBars);
  const curClose = bars[recentIdx]?.close ?? 0;
  const baseClose = bars[baseIdx]?.close ?? curClose;
  const goldReturnPct =
    baseClose > 0 ? Math.round(((curClose - baseClose) / baseClose) * 10000) / 100 : 0;

  if (!macro) {
    return {
      state: "NEUTRAL",
      goldReturnPct,
      dxyChangePct: null,
      us10yChangePct: null,
      rationaleEn: "Macro driver snapshot unavailable — awaiting DXY and US10Y data.",
      rationaleFa: "داده‌های کلان DXY و بازده ۱۰ ساله آمریکا هنوز بارگذاری نشده است.",
    };
  }

  const dxy = macro.drivers.find((d) => d.id === "DXY")?.changePct ?? null;
  const us10y = macro.drivers.find((d) => d.id === "US10Y")?.changePct ?? null;

  const usdFirm = (dxy !== null && dxy >= 0.12) || (us10y !== null && us10y >= 0.35);
  const usdSoft = (dxy !== null && dxy <= -0.12) || (us10y !== null && us10y <= -0.35);
  const goldRising = goldReturnPct >= 0.15;
  const goldFalling = goldReturnPct <= -0.15;

  if (goldRising && usdFirm) {
    return {
      state: "SAFE_HAVEN_DIVERGENCE",
      goldReturnPct,
      dxyChangePct: dxy,
      us10yChangePct: us10y,
      rationaleEn: `Safe-Haven Divergence: Gold gained +${goldReturnPct.toFixed(2)}% despite firmer DXY/US10Y — buyers are absorbing traditional dollar headwinds.`,
      rationaleFa: `واگرایی پناهگاه امن (Safe-Haven): با وجود رشد دلار/اوراق ۱۰ ساله، طلا +${goldReturnPct.toFixed(2)}% رشد کرده است؛ تقاضای ریسک‌گریز قوی است.`,
    };
  }

  if (usdFirm && !goldRising) {
    return {
      state: "MACRO_HEADWIND",
      goldReturnPct,
      dxyChangePct: dxy,
      us10yChangePct: us10y,
      rationaleEn: `Macro Headwind: firmer USD/yields pressuring Gold (${goldReturnPct >= 0 ? "+" : ""}${goldReturnPct.toFixed(2)}%) — upside setups face elevated pullback risk.`,
      rationaleFa: `فشار نزولی کلان (Headwind): تقویت دلار و بازده اوراق روی طلا فشار آورده است — ریسک بازگشت نزولی در ستاپ‌های خرید بالاتر است.`,
    };
  }

  if ((goldRising && usdSoft) || (goldFalling && usdSoft && macro.overallBias === "SUPPORTIVE_GOLD")) {
    return {
      state: "ALIGNED_TAILWIND",
      goldReturnPct,
      dxyChangePct: dxy,
      us10yChangePct: us10y,
      rationaleEn: `Aligned Macro Tailwind: softer DXY (${dxy?.toFixed(2) ?? "—"}%) & yields (${us10y?.toFixed(2) ?? "—"}%) reinforce Gold structure.`,
      rationaleFa: `هم‌سویی کلان (Tailwind): افت شاخص دلار (${dxy?.toFixed(2) ?? "—"}%) و نرخ بهره از ساختار صعودی طلا حمایت می‌کند.`,
    };
  }

  if (goldFalling && usdFirm) {
    return {
      state: "MACRO_HEADWIND",
      goldReturnPct,
      dxyChangePct: dxy,
      us10yChangePct: us10y,
      rationaleEn: `Macro Headwind: Gold (${goldReturnPct.toFixed(2)}%) is sliding alongside rising DXY/US10Y.`,
      rationaleFa: `فشار نزولی کلان: هم‌زمان با رشد دلار و بازده اوراق، طلا نیز افت کرده است.`,
    };
  }

  return {
    state: "NEUTRAL",
    goldReturnPct,
    dxyChangePct: dxy,
    us10yChangePct: us10y,
    rationaleEn: "Macro drivers are balanced relative to Gold's trailing move.",
    rationaleFa: "شاخص‌های کلان (دلار و اوراق ۱۰ ساله) نسبت به حرکت اخیر طلا در وضعیت متعادل هستند.",
  };
}

/**
 * Generates deterministic high-impact USD macro schedule anchors (First Friday NFP at 12:30/13:30 UTC,
 * mid-month CPI/PCE, FOMC cycle) plus merges live feed headlines & any user-supplied test event.
 */
function computeNfpReleaseDateUtc(year: number, monthZeroBased: number): Date {
  const firstOfMonth = new Date(Date.UTC(year, monthZeroBased, 1, 13, 30, 0));
  const dow = firstOfMonth.getUTCDay();
  const offsetToFriday = (5 - dow + 7) % 7;
  let day = 1 + offsetToFriday;
  // Advance to the following Friday if the first Friday is a US federal market holiday (e.g., Jan 1 New Year's Day)
  if (isUsMarketHolidayUtc(monthZeroBased, day)) {
    day += 7;
  }
  return new Date(Date.UTC(year, monthZeroBased, day, 13, 30, 0));
}

export function buildCuratedUsdSchedule(nowMs: number): UsdMacroEvent[] {
  const now = new Date(nowMs);
  const year = now.getUTCFullYear();
  const month = now.getUTCMonth();

  // Compute First non-holiday Friday of current month for NFP (13:30 UTC)
  const nfpDate = computeNfpReleaseDateUtc(year, month);

  // Typical US CPI (~12th-14th at 12:30 UTC), FOMC (~18th at 18:00 UTC), Core PCE (~27th at 12:30 UTC)
  const cpiDate = new Date(Date.UTC(year, month, 13, 12, 30, 0));
  const fomcDate = new Date(Date.UTC(year, month, 18, 18, 0, 0));
  const pceDate = new Date(Date.UTC(year, month, 27, 12, 30, 0));

  // Also include next month's non-holiday NFP
  const nextMonthDate = new Date(Date.UTC(year, month + 1, 1, 13, 30, 0));
  const nextNfpDate = computeNfpReleaseDateUtc(
    nextMonthDate.getUTCFullYear(),
    nextMonthDate.getUTCMonth()
  );

  const candidates: UsdMacroEvent[] = [
    {
      id: `cal-nfp-${year}-${month + 1}`,
      title: "US Non-Farm Payrolls (NFP) & Unemployment Rate",
      category: "NFP",
      timestampUtc: nfpDate.toISOString(),
      impact: "HIGH",
      source: "CALENDAR_ESTIMATE",
    },
    {
      id: `cal-cpi-${year}-${month + 1}`,
      title: "US CPI Inflation Release (USD High Impact)",
      category: "CPI",
      timestampUtc: cpiDate.toISOString(),
      impact: "HIGH",
      source: "CALENDAR_ESTIMATE",
    },
    {
      id: `cal-fomc-${year}-${month + 1}`,
      title: "FOMC Rate Decision & Fed Chair Press Conference",
      category: "FOMC",
      timestampUtc: fomcDate.toISOString(),
      impact: "HIGH",
      source: "CALENDAR_ESTIMATE",
    },
    {
      id: `cal-pce-${year}-${month + 1}`,
      title: "US Core PCE Price Index (Fed Preferred Inflation)",
      category: "PCE",
      timestampUtc: pceDate.toISOString(),
      impact: "HIGH",
      source: "CALENDAR_ESTIMATE",
    },
    {
      id: `cal-nfp-next-${year}-${month + 2}`,
      title: "Next US Non-Farm Payrolls (NFP)",
      category: "NFP",
      timestampUtc: nextNfpDate.toISOString(),
      impact: "HIGH",
      source: "CALENDAR_ESTIMATE",
    },
  ];

  // Return events within -2h to +21 days sorted chronologically
  return candidates
    .filter((ev) => {
      const diffMs = Date.parse(ev.timestampUtc) - nowMs;
      return diffMs >= -2 * 3600_000 && diffMs <= 21 * 86400_000;
    })
    .sort((a, b) => Date.parse(a.timestampUtc) - Date.parse(b.timestampUtc));
}

export function evaluateUsdBlackoutWindow(params: {
  nowMs?: number;
  windowMinutes: number;
  macro: GoldMacroSnapshot | null;
  manualEventOffsetMinutes?: number | null; // optional manual test event e.g. +15 mins from now
}): BlackoutWindowState {
  const nowMs = params.nowMs ?? Date.now();
  const windowMin = Math.max(15, Math.min(120, params.windowMinutes || 45));

  const merged: UsdMacroEvent[] = [];
  if (params.macro?.upcomingEvents && params.macro.upcomingEvents.length > 0) {
    merged.push(...params.macro.upcomingEvents);
  }
  merged.push(...buildCuratedUsdSchedule(nowMs));

  if (
    typeof params.manualEventOffsetMinutes === "number" &&
    Number.isFinite(params.manualEventOffsetMinutes)
  ) {
    merged.unshift({
      id: "manual-usd-test-event",
      title: "USD FOMC / CPI Event Test",
      category: "MANUAL",
      timestampUtc: new Date(nowMs + params.manualEventOffsetMinutes * 60_000).toISOString(),
      impact: "HIGH",
      source: "MANUAL_TEST",
    });
  }

  // Deduplicate by id
  const seen = new Set<string>();
  const upcomingEvents = merged.filter((e) => {
    if (seen.has(e.id)) return false;
    seen.add(e.id);
    return true;
  });

  let activeEvent: UsdMacroEvent | null = null;
  let minAbsMinutes = Infinity;
  let signedMinutes: number | null = null;

  for (const ev of upcomingEvents) {
    const t = Date.parse(ev.timestampUtc);
    if (!Number.isFinite(t)) continue;
    const diffMin = Math.round((t - nowMs) / 60_000);
    const absMin = Math.abs(diffMin);
    if (absMin <= windowMin && absMin < minAbsMinutes) {
      minAbsMinutes = absMin;
      activeEvent = ev;
      signedMinutes = diffMin;
    }
  }

  const hasLiveFeed = Boolean(params.macro?.upcomingEvents?.length);
  const sourceLabel = params.manualEventOffsetMinutes !== null && params.manualEventOffsetMinutes !== undefined
    ? "Manual + Calendar Filter"
    : hasLiveFeed
      ? "Live Headline + USD Schedule"
      : "Curated USD Schedule (Offline Safe)";

  return {
    inCautionWindow: activeEvent !== null,
    windowMinutes: windowMin,
    activeEvent,
    minutesToEvent: signedMinutes,
    upcomingEvents: upcomingEvents.slice(0, 5),
    sourceLabel,
  };
}
