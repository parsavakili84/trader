/**
 * Mirza Trader 1H Order Block (CHoCH -> IDM / X-CHoCH -> OB + 2-Stage Safe SL)
 * & Inversion FVG (IFVG V1/V2) Deterministic Read-Only Scanner.
 *
 * Strictly Read-Only: reproduces structural detection, invalidation, retest,
 * and stop-placement math without any automated order execution.
 */

import { roundPrice } from "./syntheticData";
import type {
  Direction,
  FractalPivot,
  IfvgZone,
  MirzaSmcSetup,
  OhlcBar,
  PriceZone,
  SmcPlaybookSnapshot,
  TradingSessionInfo,
} from "./types";

export function assessTradingSession(barTimeSec: number): TradingSessionInfo {
  const d = new Date((barTimeSec || Math.floor(Date.now() / 1000)) * 1000);
  const h = d.getUTCHours();

  if (h >= 12 && h < 16) {
    return {
      session: "NY_LONDON_OVERLAP",
      priority: "PRIORITY_1",
      utcHour: h,
      noteEn: "London–NY Overlap (Priority 1): highest institutional Gold liquidity & cleanest structure.",
      noteFa: "هم‌پوشانی لندن و نیویورک (اولویت اول): بالاترین نقدینگی اسمارت‌مانی و تمیزترین ساختار طلا.",
    };
  }
  if (h >= 16 && h < 21) {
    return {
      session: "NEW_YORK",
      priority: "PRIORITY_1",
      utcHour: h,
      noteEn: "New York Session (Priority 1): US Fed/dollar liquidity active for XAUUSD.",
      noteFa: "سشن نیویورک (اولویت اول): بانک مرکزی آمریکا و سمت دلار طلا فعال است.",
    };
  }
  if (h >= 7 && h < 12) {
    return {
      session: "LONDON",
      priority: "PRIORITY_2",
      utcHour: h,
      noteEn: "London Session (Priority 2): clean directional liquidity ahead of New York.",
      noteFa: "سشن لندن (اولویت دوم): نقدینگی مناسب و ساختار تمیز پیش از نیویورک.",
    };
  }
  return {
    session: "ASIA",
    priority: "NOT_RECOMMENDED",
    utcHour: h,
    noteEn: "Asia Session (Caution): thinner liquidity and relatively wider effective spread/stops.",
    noteFa: "سشن آسیا (توصیه نمی‌شود): نقدینگی کمتر و اسپرد/استاپ نسبتاً بزرگ‌تر.",
  };
}

/**
 * Causal HTF-style swing bias helper: strictly inspects only pivots confirmed on or before `endIdx`.
 */
export function computeCausalHtfBias(
  bars: OhlcBar[],
  pivots: FractalPivot[],
  endIdx: number
): -1 | 0 | 1 {
  if (endIdx < 0 || endIdx >= bars.length) return 0;
  const lastClose = bars[endIdx].close;
  const confirmed = pivots.filter((p) => p.confirmedAtIndex <= endIdx);
  const lastHighPivot = [...confirmed].reverse().find((p) => p.kind === "HIGH");
  const lastLowPivot = [...confirmed].reverse().find((p) => p.kind === "LOW");
  if (!lastHighPivot || !lastLowPivot) return 0;
  if (lastClose > lastHighPivot.price) return 1;
  if (lastClose < lastLowPivot.price) return -1;
  return lastHighPivot.index > lastLowPivot.index ? 1 : -1;
}

/**
 * IFVG V1 / V2 Detector (Audited & Fixed):
 * 1. Bullish FVG: bar[i].low > bar[i-2].high -> invalidated when CLOSED bar closes below lower -> Bearish IFVG.
 *    Bearish IFVG valid retest requires retest_bar_ts > inverted_bar_ts, zone overlap, AND bearish rejection
 *    (closed below lower AND bearish body: close < lower && close < open).
 * 2. Bearish FVG: bar[i].high < bar[i-2].low -> invalidated when CLOSED bar closes above upper -> Bullish IFVG.
 *    Bullish IFVG valid retest requires retest_bar_ts > inverted_bar_ts, zone overlap, AND bullish rejection
 *    (closed above upper AND bullish body: close > upper && close > open).
 * 3. Strictly causal up to `endIdx` (no look-ahead into future candles or unconfirmed pivots).
 */
export function detectIfvgZonesAt(
  bars: OhlcBar[],
  pivots: FractalPivot[],
  endIdx: number = bars.length - 1
): IfvgZone[] {
  const limitIdx = Math.min(bars.length - 1, endIdx);
  const n = limitIdx + 1;
  if (n < 15) return [];

  const minGap = Math.max((bars[limitIdx].close || 1) * 0.0003, 0.01);
  const maxAgeBars = 80;
  const htfBias = computeCausalHtfBias(bars, pivots, limitIdx);

  interface InternalGap {
    originalDirection: Direction;
    upper: number;
    lower: number;
    createdIdx: number;
    createdTime: number;
    inverted: boolean;
    invertedIdx: number;
    invertedTime: number;
    retested: boolean;
    retestTime: number | null;
    rejectionConfirmed: boolean;
    expired: boolean;
  }

  const tracked: InternalGap[] = [];
  const startScan = Math.max(2, n - 120);

  for (let i = startScan; i <= limitIdx; i++) {
    const cur = bars[i];
    const old = bars[i - 2];

    // Check existing gaps for invalidation or strictly subsequent retest on this closed bar
    for (const g of tracked) {
      if (g.expired) continue;
      if (i - (g.inverted ? g.invertedIdx : g.createdIdx) > maxAgeBars) {
        g.expired = true;
        continue;
      }

      if (!g.inverted) {
        if (g.originalDirection === "BULLISH" && cur.close < g.lower) {
          // Original Bullish FVG invalidated -> Bearish IFVG
          g.inverted = true;
          g.invertedIdx = i;
          g.invertedTime = cur.time;
        } else if (g.originalDirection === "BEARISH" && cur.close > g.upper) {
          // Original Bearish FVG invalidated -> Bullish IFVG
          g.inverted = true;
          g.invertedIdx = i;
          g.invertedTime = cur.time;
        }
      } else if (!g.retested && i > g.invertedIdx && cur.time > g.invertedTime) {
        // Strict rule: retest_bar_ts > inverted_bar_ts (never same-bar inversion + retest)
        const overlaps = cur.high >= g.lower && cur.low <= g.upper;
        if (overlaps) {
          const invertedDir: Direction =
            g.originalDirection === "BULLISH" ? "BEARISH" : "BULLISH";
          // Fixed rejection direction:
          // - Bullish IFVG (from Bearish FVG): bullish candle rejecting above upper bound
          // - Bearish IFVG (from Bullish FVG): bearish candle rejecting below lower bound
          const bullishRejection = cur.close > g.upper && cur.close > cur.open;
          const bearishRejection = cur.close < g.lower && cur.close < cur.open;

          if (
            (invertedDir === "BULLISH" && bullishRejection) ||
            (invertedDir === "BEARISH" && bearishRejection)
          ) {
            g.retested = true;
            g.retestTime = cur.time;
            g.rejectionConfirmed = true;
          }
        }
      }
    }

    // Detect newly formed 3-candle FVG on closed bar i (cannot invert/retest on same bar i)
    if (cur.low - old.high >= minGap) {
      tracked.push({
        originalDirection: "BULLISH",
        upper: roundPrice(cur.low, cur.close),
        lower: roundPrice(old.high, cur.close),
        createdIdx: i,
        createdTime: cur.time,
        inverted: false,
        invertedIdx: -1,
        invertedTime: 0,
        retested: false,
        retestTime: null,
        rejectionConfirmed: false,
        expired: false,
      });
    } else if (old.low - cur.high >= minGap) {
      tracked.push({
        originalDirection: "BEARISH",
        upper: roundPrice(old.low, cur.close),
        lower: roundPrice(cur.high, cur.close),
        createdIdx: i,
        createdTime: cur.time,
        inverted: false,
        invertedIdx: -1,
        invertedTime: 0,
        retested: false,
        retestTime: null,
        rejectionConfirmed: false,
        expired: false,
      });
    }
  }

  const refPrice = bars[limitIdx].close;
  const ifvgs = tracked
    .filter((g) => g.inverted)
    .slice(-6)
    .reverse()
    .map((g, idx): IfvgZone => {
      const invertedDirection: Direction =
        g.originalDirection === "BULLISH" ? "BEARISH" : "BULLISH";
      const wantBull = invertedDirection === "BULLISH";
      const entryApprox = wantBull ? g.upper : g.lower;
      const structuralSl = roundPrice(wantBull ? g.lower : g.upper, refPrice);
      const risk = Math.max(Math.abs(entryApprox - structuralSl), refPrice * 0.0015);
      const target1_5R = roundPrice(
        wantBull ? entryApprox + risk * 1.5 : entryApprox - risk * 1.5,
        refPrice
      );
      const target2R = roundPrice(
        wantBull ? entryApprox + risk * 2.0 : entryApprox - risk * 2.0,
        refPrice
      );

      const htfContextAligned =
        htfBias === 0 || (wantBull && htfBias > 0) || (!wantBull && htfBias < 0);

      let status: IfvgZone["status"] = "ACTIVE_IFVG_WAIT";
      if (g.expired) status = "EXPIRED";
      else if (g.retested) status = "RETEST_SIGNAL";

      return {
        id: `ifvg-${g.invertedTime}-${idx}`,
        originalDirection: g.originalDirection,
        invertedDirection,
        upper: g.upper,
        lower: g.lower,
        createdTime: g.createdTime,
        invertedTime: g.invertedTime,
        retested: g.retested,
        retestTime: g.retestTime,
        rejectionConfirmed: g.rejectionConfirmed,
        htfContextAligned,
        structuralSl,
        target1_5R,
        target2R,
        status,
      };
    });

  return ifvgs;
}

export function detectIfvgZones(bars: OhlcBar[], pivots: FractalPivot[]): IfvgZone[] {
  return detectIfvgZonesAt(bars, pivots, bars.length - 1);
}

/**
 * Evaluates the Mirza Trader 1H Order Block 3-step SMC Playbook causally up to `endIdx`.
 */
export function evaluateMirzaSmcSetupAt(
  bars: OhlcBar[],
  zones: PriceZone[],
  pivots: FractalPivot[],
  endIdx: number = bars.length - 1
): MirzaSmcSetup {
  const limitIdx = Math.min(bars.length - 1, endIdx);
  const n = limitIdx + 1;
  const lastBar = bars[limitIdx];
  const refPrice = lastBar?.close ?? 3500;
  const spreadBuffer = roundPrice(Math.max(refPrice * 0.00025, 0.25), refPrice);

  // Strictly filter causal zones and confirmed pivots up to limitIdx
  const causalPivots = pivots.filter((p) => p.confirmedAtIndex <= limitIdx);
  const causalZones = zones.filter(
    (z) =>
      z.startIndex <= limitIdx &&
      (z.mitigatedAtIndex === null || z.mitigatedAtIndex > limitIdx)
  );

  // Pick nearest unmitigated Order Block (or fallback to recent FVG/pivot zone)
  const obZones = causalZones.filter((z) => z.kind === "ORDER_BLOCK");
  const candidatePool = obZones.length > 0 ? obZones : causalZones;
  const sortedPool = [...candidatePool].sort((a, b) => {
    const midA = (a.top + a.bottom) / 2;
    const midB = (b.top + b.bottom) / 2;
    return Math.abs(midA - refPrice) - Math.abs(midB - refPrice);
  });

  const poi = sortedPool[0];
  const direction: Direction = poi
    ? poi.direction
    : causalPivots[causalPivots.length - 1]?.kind === "LOW"
      ? "BULLISH"
      : "BEARISH";
  const wantBull = direction === "BULLISH";

  const poiUpper = poi ? roundPrice(poi.top, refPrice) : roundPrice(refPrice * 1.002, refPrice);
  const poiLower = poi ? roundPrice(poi.bottom, refPrice) : roundPrice(refPrice * 0.998, refPrice);
  const startIdx = poi ? poi.startIndex : Math.max(0, n - 18);
  const candlesSinceOb = Math.max(0, limitIdx - startIdx);

  // Rule of 3rd Candle: Candle 1 = OB, Candle 2 = next bar, valid interaction starts from Candle 3+
  const thirdCandleRulePassed = candlesSinceOb >= 2;

  // Locate touch point C (after candle 2) up to limitIdx
  const searchStart = Math.min(limitIdx, startIdx + 2);
  let idxC = searchStart;
  for (let i = searchStart; i <= limitIdx; i++) {
    if (wantBull ? bars[i].low <= bars[idxC].low : bars[i].high >= bars[idxC].high) {
      idxC = i;
    }
  }
  const pointC = roundPrice(wantBull ? bars[idxC].low : bars[idxC].high, refPrice);

  // Find closest valid pullback before C -> CHoCH level B & origin A
  let idxB = Math.max(0, idxC - 3);
  for (let i = idxC - 1; i >= Math.max(0, idxC - 16); i--) {
    if (wantBull ? bars[i].high > bars[idxB].high : bars[i].low < bars[idxB].low) {
      idxB = i;
    }
  }
  const chochLevel = roundPrice(wantBull ? bars[idxB].high : bars[idxB].low, refPrice);
  const idxA = Math.max(0, idxB - 2);

  // X-CHoCH Wick Sweep exception: between A and C, check whether prior highs/lows were broken only by wick
  let onlyWickBreaksBetweenAC = idxC > idxA + 1;
  for (let i = idxA + 1; i <= idxC; i++) {
    const prev = bars[i - 1];
    const curr = bars[i];
    if (wantBull && curr.close < prev.low) {
      onlyWickBreaksBetweenAC = false;
      break;
    }
    if (!wantBull && curr.close > prev.high) {
      onlyWickBreaksBetweenAC = false;
      break;
    }
  }
  const mode: MirzaSmcSetup["mode"] = onlyWickBreaksBetweenAC ? "X_CHOCH_SWEEP" : "STANDARD_IDM";

  // Check if CHoCH has been broken since C (closed or swept by limitIdx)
  let chochBroken = false;
  for (let i = idxC + 1; i <= limitIdx; i++) {
    if (wantBull ? bars[i].high > chochLevel : bars[i].low < chochLevel) {
      chochBroken = true;
      break;
    }
  }

  // Point X (furthest price after C) & IDM (latest pullback between C and X)
  let pointX: number | null = null;
  let idmLevel: number | null = null;
  let idmSwept = mode === "X_CHOCH_SWEEP";

  if (idxC < limitIdx) {
    let idxX = idxC + 1;
    for (let i = idxC + 1; i <= limitIdx; i++) {
      if (wantBull ? bars[i].high >= bars[idxX].high : bars[i].low <= bars[idxX].low) {
        idxX = i;
      }
    }
    pointX = roundPrice(wantBull ? bars[idxX].high : bars[idxX].low, refPrice);

    if (idxX > idxC + 1) {
      let idmVal = bars[idxC + 1][wantBull ? "low" : "high"];
      for (let i = idxC + 1; i < idxX; i++) {
        idmVal = wantBull ? Math.min(idmVal, bars[i].low) : Math.max(idmVal, bars[i].high);
      }
      idmLevel = roundPrice(idmVal, refPrice);

      // Did price sweep/collect IDM after X?
      for (let i = idxX + 1; i <= limitIdx; i++) {
        if (wantBull ? bars[i].low <= idmLevel : bars[i].high >= idmLevel) {
          idmSwept = true;
          break;
        }
      }
    }
  }

  // Single OB vs Multi OB + Gann Box 0–1.5 filter
  const sameDirActive = candidatePool.filter((z) => z.direction === direction);
  const gannFiltered = sameDirActive.filter((z) => {
    const w = Math.max(z.top - z.bottom, 1e-6);
    const dist = wantBull ? refPrice - z.top : z.bottom - refPrice;
    return dist > w * 1.5;
  });

  const remainingObs = Math.max(1, sameDirActive.length - gannFiltered.length);
  const singleCandleRule: MirzaSmcSetup["singleCandleRule"] =
    remainingObs >= 2 ? "MULTI_OB_NEED_SINGLE_CANDLE" : "SINGLE_OB_DIRECT";

  // Single Candle check on latest closed bars inside/near OB
  let singleCandleConfirmed = singleCandleRule === "SINGLE_OB_DIRECT";
  if (limitIdx >= 1) {
    const prev = bars[limitIdx - 1];
    const curr = bars[limitIdx];
    const sweptWickOnly = wantBull
      ? curr.low < prev.low && curr.close >= prev.low
      : curr.high > prev.high && curr.close <= prev.high;
    if (sweptWickOnly) singleCandleConfirmed = true;
  }

  const entryLevel = roundPrice(wantBull ? poiUpper : poiLower, refPrice);
  const stage1StopLoss = roundPrice(
    wantBull ? poiLower - spreadBuffer : poiUpper + spreadBuffer,
    refPrice
  );

  // Stage 2: Half-Distance Safe Stop-Loss Rule toward point C
  const baseStopDist = Math.abs(entryLevel - stage1StopLoss);
  const distToC = Math.abs(stage1StopLoss - pointC);
  let stage2SafeStopLoss = stage1StopLoss;
  let stopAdjustedByHalfRule = false;

  if (
    baseStopDist > 0 &&
    distToC > 0 &&
    distToC < baseStopDist * 0.5 &&
    ((wantBull && pointC < stage1StopLoss) || (!wantBull && pointC > stage1StopLoss))
  ) {
    stage2SafeStopLoss = roundPrice(
      wantBull ? pointC - spreadBuffer : pointC + spreadBuffer,
      refPrice
    );
    stopAdjustedByHalfRule = true;
  }

  const finalRisk = Math.max(Math.abs(entryLevel - stage2SafeStopLoss), refPrice * 0.002);
  const target1_5R = roundPrice(
    wantBull ? entryLevel + finalRisk * 1.5 : entryLevel - finalRisk * 1.5,
    refPrice
  );
  const target2R = roundPrice(
    wantBull ? entryLevel + finalRisk * 2.0 : entryLevel - finalRisk * 2.0,
    refPrice
  );
  const target3R = roundPrice(
    wantBull ? entryLevel + finalRisk * 3.0 : entryLevel - finalRisk * 3.0,
    refPrice
  );

  return {
    active: Boolean(poi),
    direction,
    poiUpper,
    poiLower,
    thirdCandleRulePassed,
    candlesSinceOb,
    pointC,
    chochLevel,
    chochBroken,
    pointX,
    idmLevel,
    idmSwept,
    mode,
    singleCandleRule,
    singleCandleConfirmed,
    gannBoxFilteredOutCount: gannFiltered.length,
    entryLevel,
    stage1StopLoss,
    stage2SafeStopLoss,
    stopAdjustedByHalfRule,
    target1_5R,
    target2R,
    target3R,
    checklistSteps: [
      {
        step: "1",
        labelEn: `Rule of 3rd Candle (${candlesSinceOb} bars since OB)`,
        labelFa: `قانون کندل سوم (${candlesSinceOb} کندل پس از OB)`,
        passed: thirdCandleRulePassed,
      },
      {
        step: "2",
        labelEn: `CHoCH Trend Weakness (${chochLevel.toFixed(2)})`,
        labelFa: `ضعف روند CHoCH (${chochLevel.toFixed(2)})`,
        passed: chochBroken,
      },
      {
        step: "3",
        labelEn:
          mode === "X_CHOCH_SWEEP"
            ? "X-CHoCH Wick Sweep (IDM Exempt)"
            : `IDM Liquidity Sweep (${idmLevel ? idmLevel.toFixed(2) : "Tracking X"})`,
        labelFa:
          mode === "X_CHOCH_SWEEP"
            ? "سوئیپ نقدینگی X-CHoCH (بی‌نیاز از IDM)"
            : `جمع‌آوری نقدینگی IDM (${idmLevel ? idmLevel.toFixed(2) : "در حال ردیابی X"})`,
        passed: idmSwept,
      },
      {
        step: "4",
        labelEn:
          singleCandleRule === "SINGLE_OB_DIRECT"
            ? "Single OB Direct Edge Entry"
            : singleCandleConfirmed
              ? "Multi-OB Single Candle Confirmed"
              : "Awaiting Single Candle Sweep",
        labelFa:
          singleCandleRule === "SINGLE_OB_DIRECT"
            ? "تک اوردربلاک (ورود مستقیم لبه ناحیه)"
            : singleCandleConfirmed
              ? "تأییدیه سینگل کندل در چند اوردربلاک صادر شد"
              : "در انتظار سینگل کندل درون OB",
        passed: singleCandleConfirmed,
      },
    ],
  };
}

export function evaluateMirzaSmcSetup(
  bars: OhlcBar[],
  zones: PriceZone[],
  pivots: FractalPivot[]
): MirzaSmcSetup {
  return evaluateMirzaSmcSetupAt(bars, zones, pivots, bars.length - 1);
}

export function buildSmcPlaybookSnapshot(
  bars: OhlcBar[],
  zones: PriceZone[],
  pivots: FractalPivot[]
): SmcPlaybookSnapshot {
  const latestTime = bars[bars.length - 1]?.time ?? Math.floor(Date.now() / 1000);
  const session = assessTradingSession(latestTime);
  const mirzaOb = evaluateMirzaSmcSetupAt(bars, zones, pivots, bars.length - 1);
  const ifvgZones = detectIfvgZonesAt(bars, pivots, bars.length - 1);
  const activeIfvgSignal =
    ifvgZones.find((z) => z.status === "RETEST_SIGNAL") ??
    ifvgZones.find((z) => z.status === "ACTIVE_IFVG_WAIT") ??
    null;

  return {
    session,
    mirzaOb,
    ifvgZones,
    activeIfvgSignal,
  };
}
