/**
 * Zero-dependency UTC + Iran Tehran (IRST / UTC+03:30) + Jalali (Persian) Calendar utility.
 * Uses built-in Intl.DateTimeFormat with `Asia/Tehran` and `u-ca-persian`.
 */

export interface TehranClockInfo {
  utcTime: string;
  tehranTime: string;
  jalaliDateEn: string;
  jalaliDateFa: string;
  combinedEn: string;
  combinedFa: string;
  isoUtc: string;
}

function toValidDate(input?: string | number | Date | null): Date | null {
  if (input === null || input === undefined) return null;
  const d = input instanceof Date ? input : new Date(input);
  return Number.isFinite(d.getTime()) ? d : null;
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function extractNumericParts(
  formatter: Intl.DateTimeFormat,
  date: Date
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of formatter.formatToParts(date)) {
    if (part.type !== "literal") out[part.type] = part.value;
  }
  return out;
}

export function formatTehranClock(input?: string | number | Date | null): TehranClockInfo {
  const date = toValidDate(input);
  if (!date) {
    return {
      utcTime: "--:-- UTC",
      tehranTime: "--:-- IRST",
      jalaliDateEn: "----/--/--",
      jalaliDateFa: "—",
      combinedEn: "--:-- UTC · --:-- IRST",
      combinedFa: "--:-- تهران · --:-- UTC",
      isoUtc: "",
    };
  }

  const utcTime = `${pad2(date.getUTCHours())}:${pad2(date.getUTCMinutes())} UTC`;

  let tehranTime = "--:-- IRST";
  try {
    const tf = new Intl.DateTimeFormat("en-GB", {
      timeZone: "Asia/Tehran",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    });
    const parts = extractNumericParts(tf, date);
    const hh = parts.hour === "24" ? "00" : (parts.hour ?? "00");
    const mm = parts.minute ?? "00";
    tehranTime = `${hh}:${mm} IRST`;
  } catch {
    // Fallback fixed UTC+03:30 offset (Iran abolished DST permanently in Sep 2022)
    const tehranMs = date.getTime() + 210 * 60_000;
    const td = new Date(tehranMs);
    tehranTime = `${pad2(td.getUTCHours())}:${pad2(td.getUTCMinutes())} IRST`;
  }

  let jalaliDateEn = "";
  try {
    const jfEn = new Intl.DateTimeFormat("en-US-u-ca-persian", {
      timeZone: "Asia/Tehran",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    });
    const parts = extractNumericParts(jfEn, date);
    const yr = (parts.year ?? "").replace(/[^0-9]/g, "");
    const mo = (parts.month ?? "").replace(/[^0-9]/g, "").padStart(2, "0");
    const da = (parts.day ?? "").replace(/[^0-9]/g, "").padStart(2, "0");
    if (yr && mo && da) {
      jalaliDateEn = `${yr}/${mo}/${da}`;
    } else {
      jalaliDateEn = jfEn.format(date);
    }
  } catch {
    jalaliDateEn = date.toISOString().slice(0, 10);
  }

  let jalaliDateFa = jalaliDateEn;
  try {
    const jfFa = new Intl.DateTimeFormat("fa-IR-u-ca-persian", {
      timeZone: "Asia/Tehran",
      year: "numeric",
      month: "long",
      day: "numeric",
    });
    jalaliDateFa = jfFa.format(date);
  } catch {
    jalaliDateFa = jalaliDateEn;
  }

  return {
    utcTime,
    tehranTime,
    jalaliDateEn,
    jalaliDateFa,
    combinedEn: `${tehranTime} · ${jalaliDateEn} · ${utcTime}`,
    combinedFa: `${jalaliDateFa} · ${tehranTime} (${utcTime})`,
    isoUtc: date.toISOString(),
  };
}
