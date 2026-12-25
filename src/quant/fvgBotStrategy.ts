/**
 * Pure FVG (Fair Value Gap) Strategy Engine.
 *
 * Strictly uses 3-candle Fair Value Gap price-action geometry ONLY:
 * - Zero lagging indicators (no RSI, EMA, MACD, Bollinger, VWAP, ML, or RL).
 * - Strictly causal on closed OHLCV bars (uses only bars[0..bars.length - 1]).
 * - Supports both LONG (Bullish FVG retest/rejection) and SHORT (Bearish FVG retest/rejection).
 * - Structural invalidation stop strictly beyond the far edge of the active FVG.
 * - Take-profit anchored to the nearest opposing unmitigated FVG when 1.5R–4.5R, else 2.2R.
 */

import type { OhlcBar } from "./types";

export type FvgDirection = "BULLISH" | "BEARISH";
export type FvgLifecycle = "FRESH" | "RETESTED" | "INVALIDATED";
export type FvgBotAction = "LONG" | "SHORT" | "CLOSE" | "TRAIL_PARTIAL" | "HOLD";

export interface PureFvgZone {
  id: string;
  direction: FvgDirection;
  /** Index of middle displacement candle (i - 1). */
  middleIndex: number;
  /** Index of confirming 3rd candle (i). */
  confirmedIndex: number;
  formedTime: number;
  top: number;
  bottom: number;
  /** Consequent Encroachment (50% midpoint of the FVG). */
  ce: number;
  gapSize: number;
  gapPct: number;
  /** Gap size divided by prior 14-bar average candle range (high - low). */
  displacementRatio: number;
  lifecycle: FvgLifecycle;
  retestedAtIndex: number | null;
  invalidatedAtIndex: number | null;
  barsSinceFormed: number;
}

export interface FvgBotTelemetry {
  signal: FvgBotAction;
  direction: FvgDirection | null;
  activeBullishCount: number;
  activeBearishCount: number;
  freshOppositeFormed: boolean;
  tappedZone: {
    id: string;
    direction: FvgDirection;
    bottom: number;
    top: number;
    ce: number;
    gapPct: number;
    displacementRatio: number;
    lifecycle: FvgLifecycle;
    barsSinceFormed: number;
  } | null;
  nearestBullishFvg: { bottom: number; top: number; ce: number } | null;
  nearestBearishFvg: { bottom: number; top: number; ce: number } | null;
  structuralStopPrice: number | null;
  targetPrice: number | null;
  targetSource: "OPPOSING_FVG" | "RR_2_2" | null;
  riskRewardRatio: number | null;
  reasonEn: string;
  reasonFa: string;
}

export interface FvgBotDecision {
  action: FvgBotAction;
  side: "LONG" | "SHORT" | null;
  confidence: number; // 0..1 derived purely from FVG quality (displacement + CE hold + freshness)
  entryPrice: number;
  stopPrice: number | null;
  takeProfitPrice: number | null;
  slDistPct: number;
  tpDistPct: number;
  riskRewardRatio: number | null;
  telemetry: FvgBotTelemetry;
}

const MAX_ACTIVE_FVG_AGE_BARS = 48;
const MIN_DISPLACEMENT_RATIO = 0.25;
const MIN_GAP_PCT = 0.0005; // 0.05% minimum raw price gap to avoid micro-tick noise
const DEFAULT_RR = 2.2;
const MIN_OPPOSING_RR = 1.5;
const MAX_OPPOSING_RR = 4.5;

function roundPrice(v: number): number {
  if (!Number.isFinite(v)) return 0;
  if (v >= 1000) return Math.round(v * 100) / 100;
  if (v >= 10) return Math.round(v * 1000) / 1000;
  return Math.round(v * 100000) / 100000;
}

function clamp(v: number, min: number, max: number): number {
  if (!Number.isFinite(v)) return min;
  return v < min ? min : v > max ? max : v;
}

/**
 * Simple average candle range (high - low) strictly prior to bar `i`
 * used solely as a scale reference to filter microscopic price noise.
 */
function avgCandleRangePrior(bars: OhlcBar[], endIdxExclusive: number, lookback = 14): number {
  const start = Math.max(0, endIdxExclusive - lookback);
  let sum = 0;
  let count = 0;
  for (let k = start; k < endIdxExclusive; k++) {
    const r = bars[k].high - bars[k].low;
    if (Number.isFinite(r) && r > 0) {
      sum += r;
      count += 1;
    }
  }
  return count > 0 ? sum / count : 0;
}

/**
 * Strictly causal 3-candle Fair Value Gap scanner with bar-by-bar lifecycle tracking.
 */
export function scanPureFvgZones(bars: OhlcBar[]): PureFvgZone[] {
  if (bars.length < 3) return [];
  const zones: PureFvgZone[] = [];
  const lastIdx = bars.length - 1;

  for (let i = 2; i < bars.length; i++) {
    const b0 = bars[i - 2];
    const b1 = bars[i - 1];
    const b2 = bars[i];
    const midPrice = Math.max(1e-8, b1.close);
    const avgRange = avgCandleRangePrior(bars, i, 14) || Math.max(b1.high - b1.low, midPrice * 0.002);
    const minGap = Math.max(midPrice * MIN_GAP_PCT, avgRange * MIN_DISPLACEMENT_RATIO);

    // Bullish 3-candle FVG: bar[i-2].high < bar[i].low
    const bullGap = b2.low - b0.high;
    if (bullGap > minGap && b1.close > b1.open) {
      zones.push({
        id: `pfvg-bull-${b1.time}`,
        direction: "BULLISH",
        middleIndex: i - 1,
        confirmedIndex: i,
        formedTime: b1.time,
        top: roundPrice(b2.low),
        bottom: roundPrice(b0.high),
        ce: roundPrice((b2.low + b0.high) / 2),
        gapSize: bullGap,
        gapPct: (bullGap / midPrice) * 100,
        displacementRatio: avgRange > 1e-8 ? bullGap / avgRange : 1,
        lifecycle: "FRESH",
        retestedAtIndex: null,
        invalidatedAtIndex: null,
        barsSinceFormed: lastIdx - i,
      });
    }

    // Bearish 3-candle FVG: bar[i-2].low > bar[i].high
    const bearGap = b0.low - b2.high;
    if (bearGap > minGap && b1.close < b1.open) {
      zones.push({
        id: `pfvg-bear-${b1.time}`,
        direction: "BEARISH",
        middleIndex: i - 1,
        confirmedIndex: i,
        formedTime: b1.time,
        top: roundPrice(b0.low),
        bottom: roundPrice(b2.high),
        ce: roundPrice((b0.low + b2.high) / 2),
        gapSize: bearGap,
        gapPct: (bearGap / midPrice) * 100,
        displacementRatio: avgRange > 1e-8 ? bearGap / avgRange : 1,
        lifecycle: "FRESH",
        retestedAtIndex: null,
        invalidatedAtIndex: null,
        barsSinceFormed: lastIdx - i,
      });
    }
  }

  // Strictly causal bar-by-bar lifecycle resolution on closed candles after confirmation
  for (const z of zones) {
    for (let k = z.confirmedIndex + 1; k < bars.length; k++) {
      const b = bars[k];
      if (z.direction === "BULLISH") {
        // Closed candle strictly below far edge invalidates Bullish FVG
        if (b.close < z.bottom) {
          z.lifecycle = "INVALIDATED";
          z.invalidatedAtIndex = k;
          break;
        }
        // Price tapped inside or touched proximal edge while staying valid on close
        if (b.low <= z.top && b.high >= z.bottom) {
          z.lifecycle = "RETESTED";
          z.retestedAtIndex = k;
        }
      } else {
        // Closed candle strictly above far edge invalidates Bearish FVG
        if (b.close > z.top) {
          z.lifecycle = "INVALIDATED";
          z.invalidatedAtIndex = k;
          break;
        }
        if (b.high >= z.bottom && b.low <= z.top) {
          z.lifecycle = "RETESTED";
          z.retestedAtIndex = k;
        }
      }
    }
  }

  return zones;
}

function zoneToSummary(z: PureFvgZone | null) {
  if (!z) return null;
  return {
    id: z.id,
    direction: z.direction,
    bottom: z.bottom,
    top: z.top,
    ce: z.ce,
    gapPct: Math.round(z.gapPct * 1000) / 1000,
    displacementRatio: Math.round(z.displacementRatio * 100) / 100,
    lifecycle: z.lifecycle,
    barsSinceFormed: z.barsSinceFormed,
  };
}

function computeZoneConfidence(z: PureFvgZone, heldCe: boolean, isStrongRejection: boolean): number {
  let score = 0.56;
  score += Math.min(0.18, Math.max(0, z.displacementRatio - 0.25) * 0.14);
  if (heldCe) score += 0.1;
  if (isStrongRejection) score += 0.08;
  if (z.barsSinceFormed <= 12) score += 0.05;
  return Math.round(clamp(score, 0.45, 0.94) * 1000) / 1000;
}

/**
 * Evaluates a strictly FVG-only buy/sell/manage decision on closed OHLCV bars.
 */
export function evaluatePureFvgStrategy(params: {
  bars: OhlcBar[];
  openPosition?: {
    side: "LONG" | "SHORT";
    entryPrice: number;
    stopPrice: number;
    unrealizedR: number;
    partialTaken: boolean;
  } | null;
}): FvgBotDecision {
  const { bars, openPosition } = params;
  const lastIdx = bars.length - 1;
  const lastBar = bars[lastIdx];
  const entryPrice = lastBar ? roundPrice(lastBar.close) : 0;

  if (!lastBar || bars.length < 18 || entryPrice <= 0) {
    return {
      action: "HOLD",
      side: null,
      confidence: 0,
      entryPrice,
      stopPrice: null,
      takeProfitPrice: null,
      slDistPct: 0.015,
      tpDistPct: 0.033,
      riskRewardRatio: null,
      telemetry: {
        signal: "HOLD",
        direction: null,
        activeBullishCount: 0,
        activeBearishCount: 0,
        freshOppositeFormed: false,
        tappedZone: null,
        nearestBullishFvg: null,
        nearestBearishFvg: null,
        structuralStopPrice: null,
        targetPrice: null,
        targetSource: null,
        riskRewardRatio: null,
        reasonEn: "Insufficient closed bars (<18) to detect pure 3-candle FVGs.",
        reasonFa: "تعداد کندل‌های بسته‌شده برای تشخیص FVG سه‌کندلی کافی نیست.",
      },
    };
  }

  const allZones = scanPureFvgZones(bars);
  const activeZones = allZones.filter(
    (z) => z.lifecycle !== "INVALIDATED" && z.barsSinceFormed <= MAX_ACTIVE_FVG_AGE_BARS
  );
  const activeBull = activeZones.filter((z) => z.direction === "BULLISH");
  const activeBear = activeZones.filter((z) => z.direction === "BEARISH");

  // Nearest active zones relative to current close
  const nearestBull =
    activeBull
      .filter((z) => z.bottom <= entryPrice * 1.01)
      .sort((a, b) => Math.abs(entryPrice - a.ce) - Math.abs(entryPrice - b.ce))[0] ?? null;
  const nearestBear =
    activeBear
      .filter((z) => z.top >= entryPrice * 0.99)
      .sort((a, b) => Math.abs(entryPrice - a.ce) - Math.abs(entryPrice - b.ce))[0] ?? null;

  const freshlyConfirmedBull = activeBull.filter((z) => z.confirmedIndex >= lastIdx - 1);
  const freshlyConfirmedBear = activeBear.filter((z) => z.confirmedIndex >= lastIdx - 1);

  // Step 1: Manage an existing open position strictly with FVG invalidation & opposite FVG shifts
  if (openPosition) {
    const isLong = openPosition.side === "LONG";
    const freshOpposite = isLong ? freshlyConfirmedBear[0] ?? null : freshlyConfirmedBull[0] ?? null;
    const justInvalidatedSupport = allZones.find(
      (z) =>
        z.direction === (isLong ? "BULLISH" : "BEARISH") &&
        z.lifecycle === "INVALIDATED" &&
        z.invalidatedAtIndex === lastIdx &&
        z.barsSinceFormed <= MAX_ACTIVE_FVG_AGE_BARS
    );

    if (freshOpposite && freshOpposite.displacementRatio >= 0.45) {
      return {
        action: "CLOSE",
        side: openPosition.side,
        confidence: 0.82,
        entryPrice,
        stopPrice: null,
        takeProfitPrice: null,
        slDistPct: 0.015,
        tpDistPct: 0.033,
        riskRewardRatio: null,
        telemetry: {
          signal: "CLOSE",
          direction: freshOpposite.direction,
          activeBullishCount: activeBull.length,
          activeBearishCount: activeBear.length,
          freshOppositeFormed: true,
          tappedZone: zoneToSummary(freshOpposite),
          nearestBullishFvg: nearestBull ? { bottom: nearestBull.bottom, top: nearestBull.top, ce: nearestBull.ce } : null,
          nearestBearishFvg: nearestBear ? { bottom: nearestBear.bottom, top: nearestBear.top, ce: nearestBear.ce } : null,
          structuralStopPrice: null,
          targetPrice: null,
          targetSource: null,
          riskRewardRatio: null,
          reasonEn: `Fresh opposing ${freshOpposite.direction} FVG formed (${freshOpposite.bottom}–${freshOpposite.top}, ${freshOpposite.displacementRatio.toFixed(2)}x range); exiting ${openPosition.side}.`,
          reasonFa: `تشکیل FVG جدید خلاف جهت (${freshOpposite.direction === "BEARISH" ? "نزولی" : "صعودی"} در ${freshOpposite.bottom}–${freshOpposite.top})؛ خروج از ${openPosition.side}.`,
        },
      };
    }

    if (justInvalidatedSupport) {
      return {
        action: "CLOSE",
        side: openPosition.side,
        confidence: 0.78,
        entryPrice,
        stopPrice: null,
        takeProfitPrice: null,
        slDistPct: 0.015,
        tpDistPct: 0.033,
        riskRewardRatio: null,
        telemetry: {
          signal: "CLOSE",
          direction: justInvalidatedSupport.direction,
          activeBullishCount: activeBull.length,
          activeBearishCount: activeBear.length,
          freshOppositeFormed: false,
          tappedZone: zoneToSummary(justInvalidatedSupport),
          nearestBullishFvg: nearestBull ? { bottom: nearestBull.bottom, top: nearestBull.top, ce: nearestBull.ce } : null,
          nearestBearishFvg: nearestBear ? { bottom: nearestBear.bottom, top: nearestBear.top, ce: nearestBear.ce } : null,
          structuralStopPrice: null,
          targetPrice: null,
          targetSource: null,
          riskRewardRatio: null,
          reasonEn: `Closed candle invalidated ${justInvalidatedSupport.direction} FVG (${justInvalidatedSupport.bottom}–${justInvalidatedSupport.top}); closing ${openPosition.side}.`,
          reasonFa: `ابطال FVG حمایتی با بسته شدن کندل (${justInvalidatedSupport.bottom}–${justInvalidatedSupport.top})؛ بستن معامله.`,
        },
      };
    }

    if (!openPosition.partialTaken && openPosition.unrealizedR >= 1.0) {
      const alignedTrail = isLong ? freshlyConfirmedBull[0] : freshlyConfirmedBear[0];
      if (alignedTrail || openPosition.unrealizedR >= 1.25) {
        return {
          action: "TRAIL_PARTIAL",
          side: openPosition.side,
          confidence: 0.74,
          entryPrice,
          stopPrice: alignedTrail ? (isLong ? alignedTrail.bottom : alignedTrail.top) : openPosition.entryPrice,
          takeProfitPrice: null,
          slDistPct: 0.015,
          tpDistPct: 0.033,
          riskRewardRatio: null,
          telemetry: {
            signal: "TRAIL_PARTIAL",
            direction: isLong ? "BULLISH" : "BEARISH",
            activeBullishCount: activeBull.length,
            activeBearishCount: activeBear.length,
            freshOppositeFormed: false,
            tappedZone: zoneToSummary(alignedTrail ?? null),
            nearestBullishFvg: nearestBull ? { bottom: nearestBull.bottom, top: nearestBull.top, ce: nearestBull.ce } : null,
            nearestBearishFvg: nearestBear ? { bottom: nearestBear.bottom, top: nearestBear.top, ce: nearestBear.ce } : null,
            structuralStopPrice: alignedTrail ? (isLong ? alignedTrail.bottom : alignedTrail.top) : openPosition.entryPrice,
            targetPrice: null,
            targetSource: null,
            riskRewardRatio: null,
            reasonEn: `Trade reached +${openPosition.unrealizedR.toFixed(2)}R with ${alignedTrail ? "new aligned FVG trail" : "positive structure"}; taking 50% partial & locking BE.`,
            reasonFa: `رسیدن معامله به +${openPosition.unrealizedR.toFixed(2)}R؛ برداشت ۵۰٪ سود و انتقال حد ضرر به نقطه ورود.`,
          },
        };
      }
    }

    return {
      action: "HOLD",
      side: openPosition.side,
      confidence: 0.5,
      entryPrice,
      stopPrice: openPosition.stopPrice,
      takeProfitPrice: null,
      slDistPct: 0.015,
      tpDistPct: 0.033,
      riskRewardRatio: null,
      telemetry: {
        signal: "HOLD",
        direction: isLong ? "BULLISH" : "BEARISH",
        activeBullishCount: activeBull.length,
        activeBearishCount: activeBear.length,
        freshOppositeFormed: false,
        tappedZone: zoneToSummary(isLong ? nearestBull : nearestBear),
        nearestBullishFvg: nearestBull ? { bottom: nearestBull.bottom, top: nearestBull.top, ce: nearestBull.ce } : null,
        nearestBearishFvg: nearestBear ? { bottom: nearestBear.bottom, top: nearestBear.top, ce: nearestBear.ce } : null,
        structuralStopPrice: openPosition.stopPrice,
        targetPrice: null,
        targetSource: null,
        riskRewardRatio: null,
        reasonEn: `Holding ${openPosition.side} — no opposing FVG shift or FVG invalidation.`,
        reasonFa: `نگهداری ${openPosition.side} — هیچ FVG مخالف یا ابطالی ثبت نشده است.`,
      },
    };
  }

  // Step 2: Check for pure FVG retest + rejection entries (no open position)
  const prevBar = bars[lastIdx - 1];
  const bullCandidates = activeBull
    .filter((z) => {
      const tappedNow = lastBar.low <= z.top && lastBar.high >= z.bottom;
      const tappedPrev = z.retestedAtIndex === lastIdx - 1 && prevBar.low <= z.top;
      const validClose = lastBar.close > z.bottom && lastBar.close <= z.top * 1.015;
      const bullRejection = lastBar.close > lastBar.open || lastBar.close >= z.ce;
      return (tappedNow || tappedPrev) && validClose && bullRejection;
    })
    .sort((a, b) => b.displacementRatio - a.displacementRatio || a.barsSinceFormed - b.barsSinceFormed);

  const bearCandidates = activeBear
    .filter((z) => {
      const tappedNow = lastBar.high >= z.bottom && lastBar.low <= z.top;
      const tappedPrev = z.retestedAtIndex === lastIdx - 1 && prevBar.high >= z.bottom;
      const validClose = lastBar.close < z.top && lastBar.close >= z.bottom * 0.985;
      const bearRejection = lastBar.close < lastBar.open || lastBar.close <= z.ce;
      return (tappedNow || tappedPrev) && validClose && bearRejection;
    })
    .sort((a, b) => b.displacementRatio - a.displacementRatio || a.barsSinceFormed - b.barsSinceFormed);

  const chosenBull = bullCandidates[0] ?? null;
  const chosenBear = bearCandidates[0] ?? null;

  // Resolve rare simultaneous overlap by choosing the stronger FVG displacement
  let selectedZone: PureFvgZone | null = null;
  if (chosenBull && chosenBear) {
    selectedZone = chosenBull.displacementRatio >= chosenBear.displacementRatio ? chosenBull : chosenBear;
  } else {
    selectedZone = chosenBull ?? chosenBear;
  }

  if (selectedZone) {
    const isBull = selectedZone.direction === "BULLISH";
    const buffer = Math.max(selectedZone.gapSize * 0.25, entryPrice * 0.0012);
    const stopPrice = roundPrice(isBull ? selectedZone.bottom - buffer : selectedZone.top + buffer);
    const slDist = Math.abs(entryPrice - stopPrice);
    const slDistPct = clamp(slDist / entryPrice, 0.0025, 0.08);

    // Prefer nearest opposing unmitigated FVG as natural liquidity target if R:R is healthy
    const opposingTargetZone = isBull
      ? activeBear
          .filter((z) => z.bottom > entryPrice)
          .sort((a, b) => a.bottom - b.bottom)[0] ?? null
      : activeBull
          .filter((z) => z.top < entryPrice)
          .sort((a, b) => b.top - a.top)[0] ?? null;

    let tpPrice = roundPrice(isBull ? entryPrice + slDist * DEFAULT_RR : entryPrice - slDist * DEFAULT_RR);
    let targetSource: "OPPOSING_FVG" | "RR_2_2" = "RR_2_2";

    if (opposingTargetZone && slDist > 1e-8) {
      const oppPx = isBull ? opposingTargetZone.bottom : opposingTargetZone.top;
      const oppDist = Math.abs(oppPx - entryPrice);
      const oppRr = oppDist / slDist;
      if (oppRr >= MIN_OPPOSING_RR && oppRr <= MAX_OPPOSING_RR) {
        tpPrice = roundPrice(oppPx);
        targetSource = "OPPOSING_FVG";
      }
    }

    const tpDist = Math.abs(tpPrice - entryPrice);
    const rr = slDist > 1e-8 ? Math.round((tpDist / slDist) * 100) / 100 : DEFAULT_RR;
    const heldCe = isBull ? lastBar.close >= selectedZone.ce : lastBar.close <= selectedZone.ce;
    const strongRej = isBull ? lastBar.close > lastBar.open : lastBar.close < lastBar.open;
    const confidence = computeZoneConfidence(selectedZone, heldCe, strongRej);

    return {
      action: isBull ? "LONG" : "SHORT",
      side: isBull ? "LONG" : "SHORT",
      confidence,
      entryPrice,
      stopPrice,
      takeProfitPrice: tpPrice,
      slDistPct,
      tpDistPct: clamp(tpDist / entryPrice, 0.004, 0.25),
      riskRewardRatio: rr,
      telemetry: {
        signal: isBull ? "LONG" : "SHORT",
        direction: selectedZone.direction,
        activeBullishCount: activeBull.length,
        activeBearishCount: activeBear.length,
        freshOppositeFormed: false,
        tappedZone: zoneToSummary(selectedZone),
        nearestBullishFvg: nearestBull ? { bottom: nearestBull.bottom, top: nearestBull.top, ce: nearestBull.ce } : null,
        nearestBearishFvg: nearestBear ? { bottom: nearestBear.bottom, top: nearestBear.top, ce: nearestBear.ce } : null,
        structuralStopPrice: stopPrice,
        targetPrice: tpPrice,
        targetSource,
        riskRewardRatio: rr,
        reasonEn: `Pure ${selectedZone.direction} FVG retest (${selectedZone.bottom}–${selectedZone.top}, CE ${selectedZone.ce}, ${selectedZone.displacementRatio.toFixed(2)}x range) rejected cleanly · SL ${stopPrice} · TP ${tpPrice} (${rr}R via ${targetSource === "OPPOSING_FVG" ? "opposing FVG" : "2.2R"}).`,
        reasonFa: `ریتست تمیز FVG ${isBull ? "صعودی" : "نزولی"} (${selectedZone.bottom}–${selectedZone.top}، میانه ${selectedZone.ce}، قدرت ${selectedZone.displacementRatio.toFixed(2)}x) · حد ضرر ${stopPrice} · تارگت ${tpPrice} (${rr}R).`,
      },
    };
  }

  // No FVG retest trigger on this closed bar — stay patient
  const closest =
    [nearestBull, nearestBear]
      .filter((z): z is PureFvgZone => Boolean(z))
      .sort((a, b) => Math.abs(entryPrice - a.ce) - Math.abs(entryPrice - b.ce))[0] ?? null;

  return {
    action: "HOLD",
    side: null,
    confidence: 0,
    entryPrice,
    stopPrice: null,
    takeProfitPrice: null,
    slDistPct: 0.015,
    tpDistPct: 0.033,
    riskRewardRatio: null,
    telemetry: {
      signal: "HOLD",
      direction: null,
      activeBullishCount: activeBull.length,
      activeBearishCount: activeBear.length,
      freshOppositeFormed: false,
      tappedZone: zoneToSummary(closest),
      nearestBullishFvg: nearestBull ? { bottom: nearestBull.bottom, top: nearestBull.top, ce: nearestBull.ce } : null,
      nearestBearishFvg: nearestBear ? { bottom: nearestBear.bottom, top: nearestBear.top, ce: nearestBear.ce } : null,
      structuralStopPrice: null,
      targetPrice: null,
      targetSource: null,
      riskRewardRatio: null,
      reasonEn: closest
        ? `Waiting for pure FVG tap & rejection (${activeBull.length} bull / ${activeBear.length} bear active). Nearest ${closest.direction} FVG: ${closest.bottom}–${closest.top}.`
        : `No unmitigated 3-candle FVG setups within ${MAX_ACTIVE_FVG_AGE_BARS} bars; standing aside.`,
      reasonFa: closest
        ? `در انتظار ریتست و تایید FVG (${activeBull.length} صعودی / ${activeBear.length} نزولی فعال). نزدیک‌ترین FVG: ${closest.bottom}–${closest.top}.`
        : `هیچ FVG فعال در ${MAX_ACTIVE_FVG_AGE_BARS} کندل اخیر یافت نشد؛ حفظ سرمایه.`,
    },
  };
}

// ============================================================================
// Standalone FVG Bot: Configurable Exact Entry / SL / TP Planner, Backtest & Journal
// ============================================================================

export type FvgEntryMode = "MARKET_RETEST" | "CE_50" | "PROXIMAL_EDGE";
export type FvgStopMode = "FAR_EDGE_BUFFER" | "CE_TIGHT" | "ORIGIN_CANDLE";
export type FvgTpMode = "MULTI_TARGET" | "OPPOSING_FVG" | "FIXED_RR";
export type FvgDirectionFilter = "BOTH" | "LONG_ONLY" | "SHORT_ONLY";
export type HtfTrendBias = "BULLISH" | "BEARISH" | "NEUTRAL";
export type FvgHtfAlignmentFilter = "OFF" | "PREFER_HTF" | "STRICT_HTF";

export interface HtfTrendState {
  timeframe: "4h" | "1d";
  bias: HtfTrendBias;
  ema20: number;
  ema50: number;
  close: number;
  strength: number; // 0..100
  updatedAtUtc: string;
}

export interface FvgBotConfig {
  enabled: boolean;
  autoPaperTrade: boolean;
  entryMode: FvgEntryMode;
  stopMode: FvgStopMode;
  tpMode: FvgTpMode;
  directionFilter: FvgDirectionFilter;
  htfAlignmentFilter: FvgHtfAlignmentFilter;
  minDisplacementRatio: number; // 0.15..1.5
  minGapPct: number; // 0.02..1.0 (%)
  maxAgeBars: number; // 10..120
  slBufferPct: number; // 0.02..1.0 (%)
  tp1Rr: number; // 0.8..3.0
  tp2Rr: number; // 1.5..5.0
  tp3Rr: number; // 2.0..8.0
  accountBalanceUsd: number;
  riskPct: number; // 0.1..5.0 (%)
  dailyLossLimitPct: number; // 0.5..15.0 (%) auto-pause guardrail
  externalAlertsEnabled: boolean; // send Email/Telegram ONLY for high-confidence live FVG entries
  minAlertConfidencePct: number; // 50..95 (%) threshold for external entry notifications
}

export const DEFAULT_FVG_BOT_CONFIG: FvgBotConfig = {
  enabled: true,
  autoPaperTrade: false,
  entryMode: "CE_50",
  stopMode: "FAR_EDGE_BUFFER",
  tpMode: "MULTI_TARGET",
  directionFilter: "BOTH",
  htfAlignmentFilter: "OFF",
  minDisplacementRatio: 0.25,
  minGapPct: 0.05,
  maxAgeBars: 48,
  slBufferPct: 0.12,
  tp1Rr: 1.2,
  tp2Rr: 2.2,
  tp3Rr: 3.5,
  accountBalanceUsd: 10000,
  riskPct: 1.0,
  dailyLossLimitPct: 3.0,
  externalAlertsEnabled: true,
  minAlertConfidencePct: 75,
};

export const FVG_BOT_CONFIG_KEY = "market_radar_fvg_bot_config_v1";
export const FVG_BOT_TRADES_KEY = "market_radar_fvg_bot_trades_v1";

export function sanitizeFvgBotConfig(raw?: Partial<FvgBotConfig> | null): FvgBotConfig {
  const b = DEFAULT_FVG_BOT_CONFIG;
  if (!raw || typeof raw !== "object") return { ...b };
  const entryModes: FvgEntryMode[] = ["MARKET_RETEST", "CE_50", "PROXIMAL_EDGE"];
  const stopModes: FvgStopMode[] = ["FAR_EDGE_BUFFER", "CE_TIGHT", "ORIGIN_CANDLE"];
  const tpModes: FvgTpMode[] = ["MULTI_TARGET", "OPPOSING_FVG", "FIXED_RR"];
  const dirs: FvgDirectionFilter[] = ["BOTH", "LONG_ONLY", "SHORT_ONLY"];
  const htfModes: FvgHtfAlignmentFilter[] = ["OFF", "PREFER_HTF", "STRICT_HTF"];
  const tp1 = clamp(Number(raw.tp1Rr ?? b.tp1Rr), 0.8, 3.0);
  const tp2 = clamp(Number(raw.tp2Rr ?? b.tp2Rr), Math.max(1.2, tp1 + 0.3), 5.0);
  const tp3 = clamp(Number(raw.tp3Rr ?? b.tp3Rr), Math.max(1.8, tp2 + 0.4), 8.0);
  return {
    enabled: typeof raw.enabled === "boolean" ? raw.enabled : b.enabled,
    autoPaperTrade: typeof raw.autoPaperTrade === "boolean" ? raw.autoPaperTrade : b.autoPaperTrade,
    entryMode: entryModes.includes(raw.entryMode as FvgEntryMode) ? (raw.entryMode as FvgEntryMode) : b.entryMode,
    stopMode: stopModes.includes(raw.stopMode as FvgStopMode) ? (raw.stopMode as FvgStopMode) : b.stopMode,
    tpMode: tpModes.includes(raw.tpMode as FvgTpMode) ? (raw.tpMode as FvgTpMode) : b.tpMode,
    directionFilter: dirs.includes(raw.directionFilter as FvgDirectionFilter)
      ? (raw.directionFilter as FvgDirectionFilter)
      : b.directionFilter,
    htfAlignmentFilter: htfModes.includes(raw.htfAlignmentFilter as FvgHtfAlignmentFilter)
      ? (raw.htfAlignmentFilter as FvgHtfAlignmentFilter)
      : b.htfAlignmentFilter,
    minDisplacementRatio: Math.round(clamp(Number(raw.minDisplacementRatio ?? b.minDisplacementRatio), 0.15, 1.5) * 100) / 100,
    minGapPct: Math.round(clamp(Number(raw.minGapPct ?? b.minGapPct), 0.02, 1.0) * 100) / 100,
    maxAgeBars: Math.round(clamp(Number(raw.maxAgeBars ?? b.maxAgeBars), 10, 120)),
    slBufferPct: Math.round(clamp(Number(raw.slBufferPct ?? b.slBufferPct), 0.02, 1.0) * 100) / 100,
    tp1Rr: Math.round(tp1 * 10) / 10,
    tp2Rr: Math.round(tp2 * 10) / 10,
    tp3Rr: Math.round(tp3 * 10) / 10,
    accountBalanceUsd: Math.round(clamp(Number(raw.accountBalanceUsd ?? b.accountBalanceUsd), 100, 10_000_000)),
    riskPct: Math.round(clamp(Number(raw.riskPct ?? b.riskPct), 0.1, 5.0) * 100) / 100,
    dailyLossLimitPct: Math.round(clamp(Number(raw.dailyLossLimitPct ?? b.dailyLossLimitPct), 0.5, 15.0) * 10) / 10,
    externalAlertsEnabled:
      typeof raw.externalAlertsEnabled === "boolean"
        ? raw.externalAlertsEnabled
        : b.externalAlertsEnabled,
    minAlertConfidencePct: Math.round(
      clamp(Number(raw.minAlertConfidencePct ?? b.minAlertConfidencePct), 50, 95)
    ),
  };
}

function calcEma(values: number[], period: number): number {
  if (values.length === 0) return 0;
  const k = 2 / (period + 1);
  let ema = values[0];
  for (let i = 1; i < values.length; i++) {
    ema = values[i] * k + ema * (1 - k);
  }
  return ema;
}

export function aggregateBarsToHigherTf(bars: OhlcBar[], bucketSeconds: number): OhlcBar[] {
  if (bars.length === 0 || bucketSeconds <= 0) return [];
  const map = new Map<number, OhlcBar>();
  for (const b of bars) {
    const bucketStart = Math.floor(b.time / bucketSeconds) * bucketSeconds;
    const cur = map.get(bucketStart);
    if (!cur) {
      map.set(bucketStart, {
        time: bucketStart,
        closeTime: bucketStart + bucketSeconds,
        open: b.open,
        high: b.high,
        low: b.low,
        close: b.close,
        volume: b.volume,
      });
    } else {
      cur.high = Math.max(cur.high, b.high);
      cur.low = Math.min(cur.low, b.low);
      cur.close = b.close;
      cur.volume += b.volume;
    }
  }
  return Array.from(map.values()).sort((a, b) => a.time - b.time);
}

/**
 * Computes deterministic EMA20/EMA50 higher-timeframe trend bias on closed bars.
 */
export function computeHtfTrendFromBars(bars: OhlcBar[], timeframe: "4h" | "1d"): HtfTrendState {
  const nowIso = new Date().toISOString();
  if (bars.length < 10) {
    const lastClose = bars[bars.length - 1]?.close ?? 0;
    return {
      timeframe,
      bias: "NEUTRAL",
      ema20: roundPrice(lastClose),
      ema50: roundPrice(lastClose),
      close: roundPrice(lastClose),
      strength: 0,
      updatedAtUtc: nowIso,
    };
  }
  const closes = bars.map((b) => b.close);
  const ema20 = calcEma(closes, Math.min(20, closes.length));
  const ema50 = calcEma(closes, Math.min(50, closes.length));
  const lastClose = closes[closes.length - 1];
  const spreadPct = ema50 > 1e-8 ? ((ema20 - ema50) / ema50) * 100 : 0;
  const priceVsEma20Pct = ema20 > 1e-8 ? ((lastClose - ema20) / ema20) * 100 : 0;

  let bias: HtfTrendBias = "NEUTRAL";
  if (spreadPct > 0.08 && lastClose >= ema50) {
    bias = "BULLISH";
  } else if (spreadPct < -0.08 && lastClose <= ema50) {
    bias = "BEARISH";
  } else if (priceVsEma20Pct > 0.25 && ema20 >= ema50) {
    bias = "BULLISH";
  } else if (priceVsEma20Pct < -0.25 && ema20 <= ema50) {
    bias = "BEARISH";
  }
  const strength = Math.round(clamp(Math.abs(spreadPct) * 35 + Math.abs(priceVsEma20Pct) * 20, 0, 100));
  return {
    timeframe,
    bias,
    ema20: roundPrice(ema20),
    ema50: roundPrice(ema50),
    close: roundPrice(lastClose),
    strength,
    updatedAtUtc: nowIso,
  };
}

export function combineHtfTrends(
  tf4h?: HtfTrendState | null,
  tf1d?: HtfTrendState | null
): HtfTrendBias {
  const b4 = tf4h?.bias ?? "NEUTRAL";
  const b1 = tf1d?.bias ?? "NEUTRAL";
  if (b4 === "BULLISH" && b1 === "BULLISH") return "BULLISH";
  if (b4 === "BEARISH" && b1 === "BEARISH") return "BEARISH";
  if (b4 === "NEUTRAL" && b1 !== "NEUTRAL") return b1;
  if (b1 === "NEUTRAL" && b4 !== "NEUTRAL") return b4;
  return "NEUTRAL";
}

export function doesFvgMatchHtf(
  direction: FvgDirection,
  combinedBias: HtfTrendBias,
  filter: FvgHtfAlignmentFilter
): boolean {
  if (filter === "OFF") return true;
  if (combinedBias === "NEUTRAL") return filter !== "STRICT_HTF";
  if (direction === "BULLISH") return combinedBias === "BULLISH";
  return combinedBias === "BEARISH";
}

export function loadFvgBotConfig(): FvgBotConfig {
  if (typeof window === "undefined") return { ...DEFAULT_FVG_BOT_CONFIG };
  try {
    const raw = window.localStorage.getItem(FVG_BOT_CONFIG_KEY);
    return raw ? sanitizeFvgBotConfig(JSON.parse(raw) as Partial<FvgBotConfig>) : { ...DEFAULT_FVG_BOT_CONFIG };
  } catch {
    return { ...DEFAULT_FVG_BOT_CONFIG };
  }
}

export function saveFvgBotConfig(cfg: FvgBotConfig): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(FVG_BOT_CONFIG_KEY, JSON.stringify(sanitizeFvgBotConfig(cfg)));
  } catch {
    // ignore storage quota errors
  }
}

export interface FvgTradePlan {
  zoneId: string;
  direction: FvgDirection;
  side: "LONG" | "SHORT";
  entryMode: FvgEntryMode;
  stopMode: FvgStopMode;
  tpMode: FvgTpMode;
  zoneBottom: number;
  zoneTop: number;
  zoneCe: number;
  displacementRatio: number;
  gapPct: number;
  lifecycle: FvgLifecycle;
  entryPrice: number;
  stopPrice: number;
  tp1Price: number;
  tp2Price: number;
  tp3Price: number;
  tp1Rr: number;
  tp2Rr: number;
  tp3Rr: number;
  tpSource: "OPPOSING_FVG" | "FIXED_RR" | "MULTI_TARGET";
  stopDist: number;
  stopDistPct: number;
  riskUsd: number;
  rewardTp1Usd: number;
  rewardTp2Usd: number;
  rewardTp3Usd: number;
  opposingZoneId: string | null;
  triggeredNow: boolean;
  confidence: number;
  htfBias?: HtfTrendBias;
  htfAligned?: boolean;
  invalidationEn: string;
  invalidationFa: string;
  rationaleEn: string;
  rationaleFa: string;
}

export function scanPureFvgZonesWithConfig(bars: OhlcBar[], config: FvgBotConfig): PureFvgZone[] {
  if (bars.length < 3) return [];
  const zones: PureFvgZone[] = [];
  const lastIdx = bars.length - 1;
  const minGapPctFrac = Math.max(0.0002, config.minGapPct / 100);

  for (let i = 2; i < bars.length; i++) {
    const b0 = bars[i - 2];
    const b1 = bars[i - 1];
    const b2 = bars[i];
    const midPrice = Math.max(1e-8, b1.close);
    const avgRange = avgCandleRangePrior(bars, i, 14) || Math.max(b1.high - b1.low, midPrice * 0.002);
    const minGap = Math.max(midPrice * minGapPctFrac, avgRange * config.minDisplacementRatio);

    const bullGap = b2.low - b0.high;
    if (bullGap > minGap && b1.close > b1.open) {
      zones.push({
        id: `pfvg-bull-${b1.time}`,
        direction: "BULLISH",
        middleIndex: i - 1,
        confirmedIndex: i,
        formedTime: b1.time,
        top: roundPrice(b2.low),
        bottom: roundPrice(b0.high),
        ce: roundPrice((b2.low + b0.high) / 2),
        gapSize: bullGap,
        gapPct: (bullGap / midPrice) * 100,
        displacementRatio: avgRange > 1e-8 ? bullGap / avgRange : 1,
        lifecycle: "FRESH",
        retestedAtIndex: null,
        invalidatedAtIndex: null,
        barsSinceFormed: lastIdx - i,
      });
    }

    const bearGap = b0.low - b2.high;
    if (bearGap > minGap && b1.close < b1.open) {
      zones.push({
        id: `pfvg-bear-${b1.time}`,
        direction: "BEARISH",
        middleIndex: i - 1,
        confirmedIndex: i,
        formedTime: b1.time,
        top: roundPrice(b0.low),
        bottom: roundPrice(b2.high),
        ce: roundPrice((b0.low + b2.high) / 2),
        gapSize: bearGap,
        gapPct: (bearGap / midPrice) * 100,
        displacementRatio: avgRange > 1e-8 ? bearGap / avgRange : 1,
        lifecycle: "FRESH",
        retestedAtIndex: null,
        invalidatedAtIndex: null,
        barsSinceFormed: lastIdx - i,
      });
    }
  }

  for (const z of zones) {
    for (let k = z.confirmedIndex + 1; k < bars.length; k++) {
      const b = bars[k];
      if (z.direction === "BULLISH") {
        if (b.close < z.bottom) {
          z.lifecycle = "INVALIDATED";
          z.invalidatedAtIndex = k;
          break;
        }
        if (b.low <= z.top && b.high >= z.bottom) {
          z.lifecycle = "RETESTED";
          z.retestedAtIndex = k;
        }
      } else {
        if (b.close > z.top) {
          z.lifecycle = "INVALIDATED";
          z.invalidatedAtIndex = k;
          break;
        }
        if (b.high >= z.bottom && b.low <= z.top) {
          z.lifecycle = "RETESTED";
          z.retestedAtIndex = k;
        }
      }
    }
  }
  return zones;
}

/**
 * Computes exact Entry, Stop-Loss, TP1/TP2/TP3, Risk USD, and Invalidation for a specific FVG zone.
 */
export function buildFvgTradePlan(params: {
  bars: OhlcBar[];
  zone: PureFvgZone;
  allActiveZones: PureFvgZone[];
  config: FvgBotConfig;
  htfBias?: HtfTrendBias;
}): FvgTradePlan | null {
  const { bars, zone, allActiveZones, config, htfBias = "NEUTRAL" } = params;
  const lastIdx = bars.length - 1;
  const lastBar = bars[lastIdx];
  if (!lastBar || zone.gapSize <= 0) return null;

  const isBull = zone.direction === "BULLISH";
  const side: "LONG" | "SHORT" = isBull ? "LONG" : "SHORT";
  const prevBar = bars[Math.max(0, lastIdx - 1)];

  const tappedNow = lastBar.low <= zone.top && lastBar.high >= zone.bottom;
  const tappedPrev = zone.retestedAtIndex === lastIdx - 1 && (isBull ? prevBar.low <= zone.top : prevBar.high >= zone.bottom);
  const validClose = isBull
    ? lastBar.close > zone.bottom && lastBar.close <= zone.top * 1.015
    : lastBar.close < zone.top && lastBar.close >= zone.bottom * 0.985;
  const rejected = isBull
    ? lastBar.close > lastBar.open || lastBar.close >= zone.ce
    : lastBar.close < lastBar.open || lastBar.close <= zone.ce;
  const htfAligned = doesFvgMatchHtf(zone.direction, htfBias, config.htfAlignmentFilter);
  const rawTriggered = zone.lifecycle !== "INVALIDATED" && (tappedNow || tappedPrev) && validClose && rejected;
  const triggeredNow =
    config.htfAlignmentFilter === "STRICT_HTF" ? rawTriggered && htfAligned : rawTriggered;

  // Exact Entry
  let entryRaw = zone.ce;
  if (config.entryMode === "PROXIMAL_EDGE") {
    entryRaw = isBull ? zone.top : zone.bottom;
  } else if (config.entryMode === "MARKET_RETEST") {
    entryRaw = triggeredNow ? lastBar.close : zone.ce;
  } else {
    entryRaw = zone.ce;
  }
  const entryPrice = roundPrice(entryRaw);
  if (entryPrice <= 0) return null;

  // Exact Stop-Loss
  const bufDist = Math.max(zone.gapSize * 0.2, entryPrice * (config.slBufferPct / 100));
  const originBar = bars[Math.max(0, zone.middleIndex - 1)];
  let stopRaw = isBull ? zone.bottom - bufDist : zone.top + bufDist;
  if (config.stopMode === "CE_TIGHT") {
    const tightAnchor = isBull ? Math.min(zone.ce, zone.bottom + zone.gapSize * 0.25) : Math.max(zone.ce, zone.top - zone.gapSize * 0.25);
    stopRaw = isBull ? tightAnchor - bufDist * 0.65 : tightAnchor + bufDist * 0.65;
    if ((isBull && stopRaw >= entryPrice) || (!isBull && stopRaw <= entryPrice)) {
      stopRaw = isBull ? zone.bottom - bufDist : zone.top + bufDist;
    }
  } else if (config.stopMode === "ORIGIN_CANDLE" && originBar) {
    stopRaw = isBull ? Math.min(zone.bottom, originBar.low) - bufDist : Math.max(zone.top, originBar.high) + bufDist;
  }
  // Enforce a safe minimum SL distance so R:R math never explodes on ultra-tight gaps
  const minSlDist = entryPrice * 0.0015;
  let slDist = Math.abs(entryPrice - stopRaw);
  if (slDist < minSlDist) {
    slDist = minSlDist;
    stopRaw = isBull ? entryPrice - slDist : entryPrice + slDist;
  }
  const stopPrice = roundPrice(stopRaw);
  const stopDist = Math.abs(entryPrice - stopPrice);
  const stopDistPct = (stopDist / entryPrice) * 100;

  // Exact TP1 / TP2 / TP3
  let tp1Rr = config.tp1Rr;
  let tp2Rr = config.tp2Rr;
  let tp3Rr = config.tp3Rr;
  let tpSource: FvgTradePlan["tpSource"] = config.tpMode;
  let opposingZoneId: string | null = null;

  const opposingZones = allActiveZones
    .filter((z) => z.direction !== zone.direction && z.lifecycle !== "INVALIDATED")
    .filter((z) => (isBull ? z.bottom > entryPrice : z.top < entryPrice))
    .sort((a, b) => (isBull ? a.bottom - b.bottom : b.top - a.top));

  let tp1Raw = isBull ? entryPrice + stopDist * tp1Rr : entryPrice - stopDist * tp1Rr;
  let tp2Raw = isBull ? entryPrice + stopDist * tp2Rr : entryPrice - stopDist * tp2Rr;
  let tp3Raw = isBull ? entryPrice + stopDist * tp3Rr : entryPrice - stopDist * tp3Rr;

  if (config.tpMode === "OPPOSING_FVG" && opposingZones[0]) {
    const opp = opposingZones[0];
    const oppPx = isBull ? opp.bottom : opp.top;
    const oppRr = Math.abs(oppPx - entryPrice) / stopDist;
    if (oppRr >= 1.2 && oppRr <= 6.0) {
      tp2Raw = oppPx;
      tp2Rr = Math.round(oppRr * 100) / 100;
      tp1Rr = Math.max(0.8, Math.round(tp2Rr * 0.55 * 100) / 100);
      tp3Rr = Math.round(tp2Rr * 1.45 * 100) / 100;
      tp1Raw = isBull ? entryPrice + stopDist * tp1Rr : entryPrice - stopDist * tp1Rr;
      tp3Raw = isBull ? opp.top : opp.bottom;
      if (Math.abs(tp3Raw - entryPrice) <= Math.abs(tp2Raw - entryPrice)) {
        tp3Raw = isBull ? entryPrice + stopDist * tp3Rr : entryPrice - stopDist * tp3Rr;
      } else {
        tp3Rr = Math.round((Math.abs(tp3Raw - entryPrice) / stopDist) * 100) / 100;
      }
      opposingZoneId = opp.id;
      tpSource = "OPPOSING_FVG";
    } else {
      tpSource = "FIXED_RR";
    }
  } else if (config.tpMode === "OPPOSING_FVG") {
    tpSource = "FIXED_RR";
  }

  const tp1Price = roundPrice(tp1Raw);
  const tp2Price = roundPrice(tp2Raw);
  const tp3Price = roundPrice(tp3Raw);
  const riskUsd = Math.round(config.accountBalanceUsd * (config.riskPct / 100) * 100) / 100;
  const heldCe = isBull ? lastBar.close >= zone.ce : lastBar.close <= zone.ce;
  const strongRej = isBull ? lastBar.close > lastBar.open : lastBar.close < lastBar.open;
  const baseConf = computeZoneConfidence(zone, heldCe, strongRej);
  const confidence =
    config.htfAlignmentFilter === "PREFER_HTF" && !htfAligned
      ? Math.max(15, baseConf - 18)
      : config.htfAlignmentFilter !== "OFF" && htfBias !== "NEUTRAL" && htfAligned
        ? Math.min(98, baseConf + 8)
        : baseConf;

  return {
    zoneId: zone.id,
    direction: zone.direction,
    side,
    entryMode: config.entryMode,
    stopMode: config.stopMode,
    tpMode: config.tpMode,
    zoneBottom: zone.bottom,
    zoneTop: zone.top,
    zoneCe: zone.ce,
    displacementRatio: Math.round(zone.displacementRatio * 100) / 100,
    gapPct: Math.round(zone.gapPct * 1000) / 1000,
    lifecycle: zone.lifecycle,
    entryPrice,
    stopPrice,
    tp1Price,
    tp2Price,
    tp3Price,
    tp1Rr,
    tp2Rr,
    tp3Rr,
    tpSource,
    stopDist: roundPrice(stopDist),
    stopDistPct: Math.round(stopDistPct * 100) / 100,
    riskUsd,
    rewardTp1Usd: Math.round(riskUsd * tp1Rr * 100) / 100,
    rewardTp2Usd: Math.round(riskUsd * tp2Rr * 100) / 100,
    rewardTp3Usd: Math.round(riskUsd * tp3Rr * 100) / 100,
    opposingZoneId,
    triggeredNow,
    confidence,
    htfBias,
    htfAligned,
    invalidationEn: `Close ${isBull ? "below" : "above"} ${stopPrice}`,
    invalidationFa: `بسته شدن کندل ${isBull ? "زیر" : "بالای"} ${stopPrice}`,
    rationaleEn: `${zone.direction} FVG [${zone.bottom}–${zone.top}] (${zone.displacementRatio.toFixed(2)}x range, ${zone.lifecycle}). Entry ${entryPrice} (${config.entryMode}), SL ${stopPrice}, TP1 ${tp1Price} (${tp1Rr}R) / TP2 ${tp2Price} (${tp2Rr}R) / TP3 ${tp3Price} (${tp3Rr}R).`,
    rationaleFa: `ناحیه FVG ${isBull ? "صعودی" : "نزولی"} [${zone.bottom}–${zone.top}] (قدرت ${zone.displacementRatio.toFixed(2)}x). ورود دقیق ${entryPrice}، حد ضرر ${stopPrice}، تارگت‌ها: TP1 ${tp1Price} (${tp1Rr}R) · TP2 ${tp2Price} (${tp2Rr}R) · TP3 ${tp3Price} (${tp3Rr}R).`,
  };
}

export interface FvgBacktestTrade {
  id: string;
  side: "LONG" | "SHORT";
  entryTime: number;
  exitTime: number;
  entryPrice: number;
  stopPrice: number;
  takeProfitPrice: number;
  exitPrice: number;
  outcome: "TP" | "SL" | "OPEN_MARK";
  realizedR: number;
  pnlPct: number;
}

export interface FvgBacktestResult {
  barsEvaluated: number;
  tradesCount: number;
  winsCount: number;
  lossesCount: number;
  winRatePct: number;
  netR: number;
  netReturnPct: number;
  maxDrawdownPct: number;
  profitFactor: number;
  equityCurve: Array<{ index: number; time: number; equity: number }>;
  trades: FvgBacktestTrade[];
}

/**
 * Strictly causal chronological walk-forward backtest for the standalone FVG bot.
 * Adverse-first intrabar SL check, with taker fee + slippage deducted per side.
 */
export function runStandaloneFvgBacktest(
  bars: OhlcBar[],
  config: FvgBotConfig,
  feeBps = 5,
  slippageBps = 3
): FvgBacktestResult {
  const startBal = Math.max(100, config.accountBalanceUsd);
  if (bars.length < 35) {
    return {
      barsEvaluated: 0,
      tradesCount: 0,
      winsCount: 0,
      lossesCount: 0,
      winRatePct: 0,
      netR: 0,
      netReturnPct: 0,
      maxDrawdownPct: 0,
      profitFactor: 1,
      equityCurve: [{ index: 0, time: bars[0]?.time ?? 0, equity: startBal }],
      trades: [],
    };
  }

  const frictionFrac = (feeBps + slippageBps) / 10_000;
  let equity = startBal;
  let peak = startBal;
  let maxDd = 0;
  const equityCurve: FvgBacktestResult["equityCurve"] = [{ index: 20, time: bars[20].time, equity }];
  const trades: FvgBacktestTrade[] = [];

  let active: {
    side: "LONG" | "SHORT";
    entryTime: number;
    entryPrice: number;
    stopPrice: number;
    tpPrice: number;
    slDist: number;
    riskUsd: number;
  } | null = null;

  for (let i = 20; i < bars.length; i++) {
    const bar = bars[i];

    // Manage active trade adverse-first
    if (active) {
      const isLong = active.side === "LONG";
      const hitSl = isLong ? bar.low <= active.stopPrice : bar.high >= active.stopPrice;
      const hitTp = isLong ? bar.high >= active.tpPrice : bar.low <= active.tpPrice;

      if (hitSl || hitTp) {
        const outcome: "SL" | "TP" = hitSl ? "SL" : "TP";
        const exitPx = hitSl ? active.stopPrice : active.tpPrice;
        const rawMove = isLong ? exitPx - active.entryPrice : active.entryPrice - exitPx;
        const frictionCostR = (active.entryPrice * frictionFrac * 2) / Math.max(1e-8, active.slDist);
        const r = rawMove / Math.max(1e-8, active.slDist) - frictionCostR;
        const pnlUsd = active.riskUsd * r;
        equity = Math.max(10, equity + pnlUsd);
        trades.push({
          id: `fvgbt_${active.entryTime}_${i}`,
          side: active.side,
          entryTime: active.entryTime,
          exitTime: bar.time,
          entryPrice: roundPrice(active.entryPrice),
          stopPrice: roundPrice(active.stopPrice),
          takeProfitPrice: roundPrice(active.tpPrice),
          exitPrice: roundPrice(exitPx),
          outcome,
          realizedR: Math.round(r * 100) / 100,
          pnlPct: Math.round((pnlUsd / startBal) * 10000) / 100,
        });
        active = null;
      }
    }

    // Look for new entry strictly using bars[0..i]
    if (!active && i < bars.length - 1) {
      const slice = bars.slice(Math.max(0, i - 90), i + 1);
      const zones = scanPureFvgZonesWithConfig(slice, config);
      const activeZones = zones.filter((z) => z.lifecycle !== "INVALIDATED" && z.barsSinceFormed <= config.maxAgeBars);
      const candidate = activeZones
        .filter((z) => {
          if (config.directionFilter === "LONG_ONLY" && z.direction !== "BULLISH") return false;
          if (config.directionFilter === "SHORT_ONLY" && z.direction !== "BEARISH") return false;
          return true;
        })
        .sort((a, b) => b.displacementRatio - a.displacementRatio || a.barsSinceFormed - b.barsSinceFormed)
        .map((z) => buildFvgTradePlan({ bars: slice, zone: z, allActiveZones: activeZones, config }))
        .find((p): p is FvgTradePlan => Boolean(p && p.triggeredNow));

      if (candidate) {
        const entryPx = candidate.side === "LONG" ? bar.close * (1 + frictionFrac) : bar.close * (1 - frictionFrac);
        const slDist = Math.max(Math.abs(entryPx - candidate.stopPrice), entryPx * 0.0015);
        const stopPx = candidate.side === "LONG" ? entryPx - slDist : entryPx + slDist;
        const tpDist = Math.max(Math.abs(candidate.tp2Price - entryPx), slDist * 1.2);
        const tpPx = candidate.side === "LONG" ? entryPx + tpDist : entryPx - tpDist;
        active = {
          side: candidate.side,
          entryTime: bar.time,
          entryPrice: entryPx,
          stopPrice: stopPx,
          tpPrice: tpPx,
          slDist,
          riskUsd: equity * (config.riskPct / 100),
        };
      }
    }

    if (equity > peak) peak = equity;
    const dd = peak > 0 ? ((peak - equity) / peak) * 100 : 0;
    if (dd > maxDd) maxDd = dd;
    if (i % Math.max(1, Math.floor((bars.length - 20) / 40)) === 0 || i === bars.length - 1) {
      equityCurve.push({ index: i, time: bar.time, equity: Math.round(equity * 100) / 100 });
    }
  }

  // Close open trade at last bar close for clean reporting
  if (active) {
    const last = bars[bars.length - 1];
    const isLong = active.side === "LONG";
    const rawMove = isLong ? last.close - active.entryPrice : active.entryPrice - last.close;
    const r = rawMove / Math.max(1e-8, active.slDist);
    const pnlUsd = active.riskUsd * r;
    equity = Math.max(10, equity + pnlUsd);
    trades.push({
      id: `fvgbt_open_${active.entryTime}`,
      side: active.side,
      entryTime: active.entryTime,
      exitTime: last.time,
      entryPrice: roundPrice(active.entryPrice),
      stopPrice: roundPrice(active.stopPrice),
      takeProfitPrice: roundPrice(active.tpPrice),
      exitPrice: roundPrice(last.close),
      outcome: "OPEN_MARK",
      realizedR: Math.round(r * 100) / 100,
      pnlPct: Math.round((pnlUsd / startBal) * 10000) / 100,
    });
  }

  const wins = trades.filter((t) => t.realizedR > 0);
  const losses = trades.filter((t) => t.realizedR < 0);
  const grossWin = wins.reduce((s, t) => s + t.realizedR, 0);
  const grossLoss = Math.abs(losses.reduce((s, t) => s + t.realizedR, 0));
  const netR = trades.reduce((s, t) => s + t.realizedR, 0);

  return {
    barsEvaluated: bars.length - 20,
    tradesCount: trades.length,
    winsCount: wins.length,
    lossesCount: losses.length,
    winRatePct: trades.length > 0 ? Math.round((wins.length / trades.length) * 1000) / 10 : 0,
    netR: Math.round(netR * 100) / 100,
    netReturnPct: Math.round(((equity - startBal) / startBal) * 10000) / 100,
    maxDrawdownPct: Math.round(maxDd * 100) / 100,
    profitFactor: grossLoss > 1e-6 ? Math.round((grossWin / grossLoss) * 100) / 100 : grossWin > 0 ? 9.99 : 1,
    equityCurve,
    trades: trades.slice(-40).reverse(),
  };
}

export type FvgPaperTradeStatus = "OPEN" | "HIT_TP1_OPEN" | "HIT_TP2" | "HIT_TP3" | "HIT_SL" | "CLOSED_MANUAL";

export interface FvgPaperTrade {
  id: string;
  symbol: string;
  timeframe: string;
  zoneId: string;
  side: "LONG" | "SHORT";
  entryMode: FvgEntryMode;
  entryPrice: number;
  stopPrice: number;
  tp1Price: number;
  tp2Price: number;
  tp3Price: number;
  currentPrice: number;
  riskUsd: number;
  lotSize: number;
  unitLabel: string;
  openedAtUtc: string;
  openedBarTime: number;
  closedAtUtc: string | null;
  status: FvgPaperTradeStatus;
  tp1Taken: boolean;
  unrealizedR: number;
  realizedR: number | null;
  realizedUsd: number | null;
  note?: string;
  tags?: string[];
}

export function loadFvgPaperTrades(): FvgPaperTrade[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(FVG_BOT_TRADES_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? (parsed as FvgPaperTrade[]).slice(0, 80) : [];
  } catch {
    return [];
  }
}

export function saveFvgPaperTrades(trades: FvgPaperTrade[]): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(FVG_BOT_TRADES_KEY, JSON.stringify(trades.slice(0, 80)));
  } catch {
    // ignore storage errors
  }
}

export function markToMarketFvgTrades(trades: FvgPaperTrade[], symbol: string, bars: OhlcBar[]): FvgPaperTrade[] {
  if (bars.length === 0) return trades;
  const spot = bars[bars.length - 1].close;
  const nowIso = new Date().toISOString();

  return trades.map((t) => {
    if (t.symbol !== symbol || (t.status !== "OPEN" && t.status !== "HIT_TP1_OPEN")) return t;
    const isLong = t.side === "LONG";
    const slDist = Math.max(1e-8, Math.abs(t.entryPrice - t.stopPrice));
    const afterBars = bars.filter((b) => b.time >= t.openedBarTime);

    let status: FvgPaperTradeStatus = t.status;
    let tp1Taken = t.tp1Taken;
    let stopPrice = t.stopPrice;
    let realizedR: number | null = null;

    for (const b of afterBars) {
      // Conservative adverse-first SL check before TP
      if (isLong ? b.low <= stopPrice : b.high >= stopPrice) {
        status = tp1Taken ? "CLOSED_MANUAL" : "HIT_SL";
        realizedR = tp1Taken ? Math.round(((Math.abs(t.tp1Price - t.entryPrice) / slDist) * 0.5) * 100) / 100 : -1;
        break;
      }
      if (!tp1Taken && (isLong ? b.high >= t.tp1Price : b.low <= t.tp1Price)) {
        tp1Taken = true;
        status = "HIT_TP1_OPEN";
        // Move stop to breakeven once TP1 is hit
        stopPrice = t.entryPrice;
      }
      if (isLong ? b.high >= t.tp3Price : b.low <= t.tp3Price) {
        status = "HIT_TP3";
        realizedR = Math.round(((Math.abs(t.tp3Price - t.entryPrice) / slDist) * (tp1Taken ? 0.5 : 1) + (tp1Taken ? (Math.abs(t.tp1Price - t.entryPrice) / slDist) * 0.5 : 0)) * 100) / 100;
        break;
      }
      if (isLong ? b.high >= t.tp2Price : b.low <= t.tp2Price) {
        status = "HIT_TP2";
        realizedR = Math.round(((Math.abs(t.tp2Price - t.entryPrice) / slDist) * (tp1Taken ? 0.5 : 1) + (tp1Taken ? (Math.abs(t.tp1Price - t.entryPrice) / slDist) * 0.5 : 0)) * 100) / 100;
        break;
      }
    }

    const move = isLong ? spot - t.entryPrice : t.entryPrice - spot;
    const unrealizedR = Math.round((move / slDist) * 100) / 100;

    if (realizedR !== null && status !== "OPEN" && status !== "HIT_TP1_OPEN") {
      return {
        ...t,
        status,
        tp1Taken,
        stopPrice,
        currentPrice: roundPrice(spot),
        unrealizedR: realizedR,
        realizedR,
        realizedUsd: Math.round(t.riskUsd * realizedR * 100) / 100,
        closedAtUtc: nowIso,
      };
    }

    return {
      ...t,
      status,
      tp1Taken,
      stopPrice,
      currentPrice: roundPrice(spot),
      unrealizedR,
    };
  });
}

