/**
 * Gold Institutional Liquidity Levels & Sweep Detector (Strictly Read-Only):
 * - Previous Day High/Low (PDH / PDL)
 * - Asian Session Range High/Low (00:00–07:00 UTC) + London/NY sweep detection
 * - London Session Range High/Low (07:00–12:00 UTC)
 * - Nearest psychological round levels ($50 and $100 increments)
 */

import { roundPrice } from "./syntheticData";
import type { GoldLiquidityLevels, OhlcBar, Timeframe } from "./types";

function utcDayKey(sec: number): string {
  const d = new Date(sec * 1000);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, "0");
  const day = String(d.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

export function computeGoldLiquidityLevels(
  bars: OhlcBar[],
  timeframe: Timeframe
): GoldLiquidityLevels {
  const n = bars.length;
  if (n === 0) {
    return {
      referenceDateUtc: "—",
      pdh: null,
      pdl: null,
      asiaHigh: null,
      asiaLow: null,
      londonHigh: null,
      londonLow: null,
      asiaHighSwept: false,
      asiaLowSwept: false,
      pdhSwept: false,
      pdlSwept: false,
      nearestRound50Below: 3500,
      nearestRound50Above: 3550,
      nearestRound100Below: 3500,
      nearestRound100Above: 3600,
      sessionNote: "Insufficient bars",
      sweepNotesEn: [],
      sweepNotesFa: [],
    };
  }

  const lastBar = bars[n - 1];
  const refPrice = lastBar.close;

  // Psychological round increments ($50 and $100 on Gold, or scaled gracefully on low-price assets)
  const step50 = refPrice >= 200 ? 50 : refPrice >= 20 ? 5 : 1;
  const step100 = refPrice >= 200 ? 100 : refPrice >= 20 ? 10 : 2;
  const nearestRound50Below = Math.floor(refPrice / step50) * step50;
  const nearestRound50Above = Math.ceil(refPrice / step50) * step50;
  const nearestRound100Below = Math.floor(refPrice / step100) * step100;
  const nearestRound100Above = Math.ceil(refPrice / step100) * step100;

  // Group bars by UTC calendar day
  const dayOrder: string[] = [];
  const byDay = new Map<string, OhlcBar[]>();
  for (const b of bars) {
    const key = utcDayKey(b.time);
    let arr = byDay.get(key);
    if (!arr) {
      arr = [];
      byDay.set(key, arr);
      dayOrder.push(key);
    }
    arr.push(b);
  }

  const todayKey = dayOrder[dayOrder.length - 1];
  const prevKey = dayOrder.length >= 2 ? dayOrder[dayOrder.length - 2] : null;
  const todayBars = byDay.get(todayKey) ?? [];
  const prevBars = prevKey ? byDay.get(prevKey) ?? [] : [];

  let pdh: number | null = null;
  let pdl: number | null = null;
  if (prevBars.length > 0) {
    pdh = roundPrice(Math.max(...prevBars.map((b) => b.high)), refPrice);
    pdl = roundPrice(Math.min(...prevBars.map((b) => b.low)), refPrice);
  } else if (n >= 24) {
    // Fallback trailing 24 bars when single day loaded
    const prior = bars.slice(-48, -24);
    if (prior.length > 0) {
      pdh = roundPrice(Math.max(...prior.map((b) => b.high)), refPrice);
      pdl = roundPrice(Math.min(...prior.map((b) => b.low)), refPrice);
    }
  }

  // Session highs/lows require <= 1h resolution for clean intraday boundaries; fallback gracefully on 4h/1d
  const isDailyOr4h = timeframe === "1d" || timeframe === "4h";
  let asiaBars = todayBars.filter((b) => {
    const h = new Date(b.time * 1000).getUTCHours();
    return h >= 0 && h < 7;
  });
  let postAsiaBars = todayBars.filter((b) => new Date(b.time * 1000).getUTCHours() >= 7);

  // If latest bar is inside Asia session (or 0 today Asia bars), reference yesterday's completed Asia session
  let asiaRefKey = todayKey;
  if (asiaBars.length === 0 && prevBars.length > 0) {
    asiaBars = prevBars.filter((b) => {
      const h = new Date(b.time * 1000).getUTCHours();
      return h >= 0 && h < 7;
    });
    postAsiaBars = [
      ...prevBars.filter((b) => new Date(b.time * 1000).getUTCHours() >= 7),
      ...todayBars,
    ];
    asiaRefKey = prevKey ?? todayKey;
  }

  let londonBars = todayBars.filter((b) => {
    const h = new Date(b.time * 1000).getUTCHours();
    return h >= 7 && h < 12;
  });
  if (londonBars.length === 0 && prevBars.length > 0) {
    londonBars = prevBars.filter((b) => {
      const h = new Date(b.time * 1000).getUTCHours();
      return h >= 7 && h < 12;
    });
  }

  const asiaHigh =
    !isDailyOr4h && asiaBars.length > 0
      ? roundPrice(Math.max(...asiaBars.map((b) => b.high)), refPrice)
      : null;
  const asiaLow =
    !isDailyOr4h && asiaBars.length > 0
      ? roundPrice(Math.min(...asiaBars.map((b) => b.low)), refPrice)
      : null;

  const londonHigh =
    !isDailyOr4h && londonBars.length > 0
      ? roundPrice(Math.max(...londonBars.map((b) => b.high)), refPrice)
      : null;
  const londonLow =
    !isDailyOr4h && londonBars.length > 0
      ? roundPrice(Math.min(...londonBars.map((b) => b.low)), refPrice)
      : null;

  // Sweep detection on post-Asia / today bars
  const asiaHighSwept =
    asiaHigh !== null && postAsiaBars.some((b) => b.high > asiaHigh);
  const asiaLowSwept =
    asiaLow !== null && postAsiaBars.some((b) => b.low < asiaLow);
  const pdhSwept = pdh !== null && todayBars.some((b) => b.high > pdh);
  const pdlSwept = pdl !== null && todayBars.some((b) => b.low < pdl);

  const sweepNotesEn: string[] = [];
  const sweepNotesFa: string[] = [];

  if (asiaHighSwept && asiaHigh !== null) {
    const rejectedBelow = lastBar.close < asiaHigh;
    sweepNotesEn.push(
      rejectedBelow
        ? `Asia High ($${asiaHigh.toFixed(2)}) swept and closed back inside — watch buy-side stop-hunt reversal.`
        : `Asia High ($${asiaHigh.toFixed(2)}) broken upward during London/NY.`
    );
    sweepNotesFa.push(
      rejectedBelow
        ? `سقف سشن آسیا ($${asiaHigh.toFixed(2)}) سوئیپ شد و قیمت زیر آن بسته شد — هشدار جمع‌آوری نقدینگی.`
        : `سقف سشن آسیا ($${asiaHigh.toFixed(2)}) در سشن لندن/نیویورک به سمت بالا شکسته شد.`
    );
  }

  if (asiaLowSwept && asiaLow !== null) {
    const reclaimedAbove = lastBar.close > asiaLow;
    sweepNotesEn.push(
      reclaimedAbove
        ? `Asia Low ($${asiaLow.toFixed(2)}) swept and reclaimed above — potential sell-side liquidity grab.`
        : `Asia Low ($${asiaLow.toFixed(2)}) broken downward during London/NY.`
    );
    sweepNotesFa.push(
      reclaimedAbove
        ? `کف سشن آسیا ($${asiaLow.toFixed(2)}) سوئیپ شد و قیمت بالای آن برگشت — احتمال جمع‌آوری نقدینگی خرید.`
        : `کف سشن آسیا ($${asiaLow.toFixed(2)}) در سشن لندن/نیویورک به سمت پایین شکسته شد.`
    );
  }

  if (pdhSwept && pdh !== null) {
    sweepNotesEn.push(`PDH ($${pdh.toFixed(2)}) has been swept today.`);
    sweepNotesFa.push(`سقف روز قبل PDH ($${pdh.toFixed(2)}) امروز تاچ/سوئیپ شده است.`);
  }
  if (pdlSwept && pdl !== null) {
    sweepNotesEn.push(`PDL ($${pdl.toFixed(2)}) has been swept today.`);
    sweepNotesFa.push(`کف روز قبل PDL ($${pdl.toFixed(2)}) امروز تاچ/سوئیپ شده است.`);
  }

  if (sweepNotesEn.length === 0) {
    sweepNotesEn.push("No Asia Range or PDH/PDL liquidity sweep detected on the active session.");
    sweepNotesFa.push("در سشن فعلی هنوز سوئیپ نقدینگی سشن آسیا یا PDH/PDL رخ نداده است.");
  }

  const sessionNote = isDailyOr4h
    ? `4H/1D timeframe: PDH/PDL & psychological levels active (switch to 1H/15m/5m for Asia & London ranges).`
    : `Intraday ranges anchored to UTC ${asiaRefKey} (Asia 00–07 UTC, London 07–12 UTC).`;

  return {
    referenceDateUtc: todayKey,
    pdh,
    pdl,
    asiaHigh,
    asiaLow,
    londonHigh,
    londonLow,
    asiaHighSwept,
    asiaLowSwept,
    pdhSwept,
    pdlSwept,
    nearestRound50Below,
    nearestRound50Above,
    nearestRound100Below,
    nearestRound100Above,
    sessionNote,
    sweepNotesEn,
    sweepNotesFa,
  };
}
