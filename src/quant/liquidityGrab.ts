/**
 * Deterministic Liquidity Grab ("گرب سقف و کف") + Structure Shift (BOS/CHoCH) + FVG Engine.
 *
 * Strictly causal on closed OHLCV bars (zero future leakage):
 * - Identifies confirmed fractal swing highs & lows (▲ / ▼ markers).
 * - Detects stop-hunt liquidity grabs where price wicks beyond a confirmed swing
 *   high/low and closes back inside the range ("گرب سقف" / "گرب کف").
 * - Combines Liquidity Grab -> BOS/CHoCH -> unmitigated FVG into a transparent
 *   3-step confluence setup with TradingView-style Risk/Reward box geometry
 *   (SL crimson box, 1.0R emerald box, white Entry line, and bright-blue `tp1.5` line).
 */

import { detectConfirmedFractalPivots, detectStructureEvents } from "./structure";
import { scanPureFvgZones, type PureFvgZone } from "./fvgBotStrategy";
import type { FractalPivot, OhlcBar, StructureEvent } from "./types";

export type LiquidityGrabKind = "HIGH_GRAB" | "LOW_GRAB";

export interface SwingMarker {
  index: number;
  time: number;
  price: number;
  kind: "HIGH" | "LOW";
}

export interface LiquidityGrabEvent {
  id: string;
  kind: LiquidityGrabKind;
  /** Resulting reversal bias: HIGH_GRAB favors SHORT, LOW_GRAB favors LONG. */
  bias: "LONG" | "SHORT";
  pivotIndex: number;
  pivotTime: number;
  levelPrice: number;
  sweepIndex: number;
  sweepTime: number;
  sweepExtreme: number;
  closePrice: number;
  hasFollowThroughBos: boolean;
  hasAlignedFvg: boolean;
  labelFa: string;
  labelEn: string;
}

export interface ChartPositionBox {
  id: string;
  side: "LONG" | "SHORT";
  sourceLabelFa: string;
  sourceLabelEn: string;
  anchorIndex: number;
  entryPrice: number;
  stopPrice: number;
  /** Top/bottom edge of the emerald reward box (1.0R). */
  tp1Price: number;
  /** Bright-blue horizontal target line labeled `tp1.5` (1.5R). */
  tp1_5Price: number;
  tp2Price: number;
  riskDist: number;
  rrToTp1: number;
  rrToTp1_5: number;
}

export interface SetupChecklistStep {
  id: "GRAB" | "BOS" | "FVG";
  done: boolean;
  titleFa: string;
  titleEn: string;
  detailFa: string;
  detailEn: string;
}

export interface LiquidityGrabAnalysis {
  swingMarkers: SwingMarker[];
  grabs: LiquidityGrabEvent[];
  latestGrab: LiquidityGrabEvent | null;
  latestBos: StructureEvent | null;
  alignedFvg: PureFvgZone | null;
  setupBox: ChartPositionBox | null;
  checklist: SetupChecklistStep[];
  confluenceScore: number; // 0..3 steps satisfied
  summaryFa: string;
  summaryEn: string;
}

function roundPx(v: number): number {
  if (!Number.isFinite(v)) return 0;
  if (v >= 1000) return Math.round(v * 100) / 100;
  if (v >= 10) return Math.round(v * 1000) / 1000;
  return Math.round(v * 100000) / 100000;
}

function fmtCompactPrice(p: number): string {
  if (!Number.isFinite(p)) return "—";
  const d = p >= 1000 ? 2 : p >= 10 ? 3 : 5;
  return p.toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d });
}

/**
 * Converts any Entry / Stop-Loss trade plan into a unified TradingView-style
 * Risk-Reward Box with exact 1.0R box edge and 1.5R (`tp1.5`) extended target.
 */
export function buildChartPositionBox(params: {
  id: string;
  side: "LONG" | "SHORT";
  anchorIndex: number;
  entryPrice: number;
  stopPrice: number;
  tp1Override?: number | null;
  tp1_5Override?: number | null;
  tp2Override?: number | null;
  sourceLabelFa: string;
  sourceLabelEn: string;
}): ChartPositionBox | null {
  const { side, anchorIndex, entryPrice, stopPrice } = params;
  if (!Number.isFinite(entryPrice) || !Number.isFinite(stopPrice) || entryPrice <= 0 || stopPrice <= 0) {
    return null;
  }
  const rawRisk = side === "LONG" ? entryPrice - stopPrice : stopPrice - entryPrice;
  if (!Number.isFinite(rawRisk) || rawRisk <= 1e-8) return null;

  const sign = side === "LONG" ? 1 : -1;
  const tp1Price =
    params.tp1Override && Number.isFinite(params.tp1Override) && (params.tp1Override - entryPrice) * sign > 0
      ? roundPx(params.tp1Override)
      : roundPx(entryPrice + sign * rawRisk * 1.0);
  const tp1_5Price =
    params.tp1_5Override && Number.isFinite(params.tp1_5Override) && (params.tp1_5Override - entryPrice) * sign > 0
      ? roundPx(params.tp1_5Override)
      : roundPx(entryPrice + sign * rawRisk * 1.5);
  const tp2Price =
    params.tp2Override && Number.isFinite(params.tp2Override) && (params.tp2Override - entryPrice) * sign > 0
      ? roundPx(params.tp2Override)
      : roundPx(entryPrice + sign * rawRisk * 2.0);

  return {
    id: params.id,
    side,
    sourceLabelFa: params.sourceLabelFa,
    sourceLabelEn: params.sourceLabelEn,
    anchorIndex,
    entryPrice: roundPx(entryPrice),
    stopPrice: roundPx(stopPrice),
    tp1Price,
    tp1_5Price,
    tp2Price,
    riskDist: rawRisk,
    rrToTp1: Math.round((Math.abs(tp1Price - entryPrice) / rawRisk) * 100) / 100,
    rrToTp1_5: Math.round((Math.abs(tp1_5Price - entryPrice) / rawRisk) * 100) / 100,
  };
}

/**
 * Strictly causal detector for Swing Markers, Liquidity Grabs ("گرب سقف و کف"),
 * BOS/CHoCH follow-through, aligned FVG zones, and ready-to-draw ChartPositionBox.
 */
export function analyzeLiquidityGrabSetup(
  bars: OhlcBar[],
  opts?: { leftBars?: number; rightBars?: number; maxGrabAgeBars?: number }
): LiquidityGrabAnalysis {
  const leftBars = opts?.leftBars ?? 2;
  const rightBars = opts?.rightBars ?? 2;
  const maxGrabAgeBars = opts?.maxGrabAgeBars ?? 36;

  if (bars.length < 10) {
    return {
      swingMarkers: [],
      grabs: [],
      latestGrab: null,
      latestBos: null,
      alignedFvg: null,
      setupBox: null,
      checklist: [
        {
          id: "GRAB",
          done: false,
          titleFa: "۱. گرب سقف و کف",
          titleEn: "1. Liquidity Grab",
          detailFa: "در انتظار کندل‌های کافی",
          detailEn: "Waiting for sufficient bars",
        },
        {
          id: "BOS",
          done: false,
          titleFa: "۲. شکست ساختار (BOS)",
          titleEn: "2. Structure Shift (BOS)",
          detailFa: "در انتظار تایید",
          detailEn: "Pending confirmation",
        },
        {
          id: "FVG",
          done: false,
          titleFa: "۳. ورود FVG و هدف tp1.5",
          titleEn: "3. FVG Entry & tp1.5",
          detailFa: "در انتظار ناحیه معتبر",
          detailEn: "Waiting for valid zone",
        },
      ],
      confluenceScore: 0,
      summaryFa: "داده کافی برای تحلیل گرب نقدینگی موجود نیست.",
      summaryEn: "Insufficient bars for Liquidity Grab analysis.",
    };
  }

  const pivots: FractalPivot[] = detectConfirmedFractalPivots(bars, leftBars, rightBars);
  const structureEvents: StructureEvent[] = detectStructureEvents(bars, pivots);
  const fvgZones: PureFvgZone[] = scanPureFvgZones(bars);

  const swingMarkers: SwingMarker[] = pivots.map((p) => ({
    index: p.index,
    time: p.time,
    price: p.price,
    kind: p.kind,
  }));

  // Detect strictly causal swing liquidity sweeps (wick beyond prior confirmed swing, close back inside)
  const grabs: LiquidityGrabEvent[] = [];
  const usedSweepBars = new Set<string>();

  for (const pv of pivots) {
    const scanEnd = Math.min(bars.length - 1, pv.confirmedAtIndex + 30);
    for (let k = pv.confirmedAtIndex + 1; k <= scanEnd; k++) {
      const b = bars[k];
      if (pv.kind === "HIGH") {
        // Broken cleanly by close before any rejection sweep -> level consumed
        if (b.close > pv.price) break;
        if (b.high > pv.price && b.close <= pv.price) {
          const key = `H-${k}`;
          if (!usedSweepBars.has(key)) {
            usedSweepBars.add(key);
            grabs.push({
              id: `grab-high-${pv.index}-${k}`,
              kind: "HIGH_GRAB",
              bias: "SHORT",
              pivotIndex: pv.index,
              pivotTime: pv.time,
              levelPrice: roundPx(pv.price),
              sweepIndex: k,
              sweepTime: b.time,
              sweepExtreme: roundPx(b.high),
              closePrice: roundPx(b.close),
              hasFollowThroughBos: false,
              hasAlignedFvg: false,
              labelFa: "گرب سقف",
              labelEn: "High Grab",
            });
          }
          break;
        }
      } else {
        if (b.close < pv.price) break;
        if (b.low < pv.price && b.close >= pv.price) {
          const key = `L-${k}`;
          if (!usedSweepBars.has(key)) {
            usedSweepBars.add(key);
            grabs.push({
              id: `grab-low-${pv.index}-${k}`,
              kind: "LOW_GRAB",
              bias: "LONG",
              pivotIndex: pv.index,
              pivotTime: pv.time,
              levelPrice: roundPx(pv.price),
              sweepIndex: k,
              sweepTime: b.time,
              sweepExtreme: roundPx(b.low),
              closePrice: roundPx(b.close),
              hasFollowThroughBos: false,
              hasAlignedFvg: false,
              labelFa: "گرب کف",
              labelEn: "Low Grab",
            });
          }
          break;
        }
      }
    }
  }

  // Enrich each grab with BOS/CHoCH follow-through and aligned active FVG
  const activeFvgs = fvgZones.filter((z) => z.lifecycle !== "INVALIDATED");
  for (const g of grabs) {
    const expectedDir = g.bias === "LONG" ? "BULLISH" : "BEARISH";
    g.hasFollowThroughBos = structureEvents.some(
      (ev) => ev.direction === expectedDir && ev.index >= g.sweepIndex && ev.index <= g.sweepIndex + 16
    );
    g.hasAlignedFvg = activeFvgs.some(
      (z) => z.direction === expectedDir && z.confirmedIndex >= g.sweepIndex - 1 && z.confirmedIndex <= g.sweepIndex + 16
    );
  }

  const lastIdx = bars.length - 1;
  const recentGrabs = grabs.filter((g) => lastIdx - g.sweepIndex <= maxGrabAgeBars);
  const latestGrab = recentGrabs.length > 0 ? recentGrabs[recentGrabs.length - 1] : null;
  const latestBos = structureEvents.length > 0 ? structureEvents[structureEvents.length - 1] : null;

  // Determine coherent directional bias (priority: recent grab -> latest BOS -> nearest active FVG)
  const preferredSide: "LONG" | "SHORT" | null = latestGrab
    ? latestGrab.bias
    : latestBos
      ? latestBos.direction === "BULLISH"
        ? "LONG"
        : "SHORT"
      : activeFvgs.length > 0
        ? activeFvgs[activeFvgs.length - 1].direction === "BULLISH"
          ? "LONG"
          : "SHORT"
        : null;

  const expectedFvgDir = preferredSide === "LONG" ? "BULLISH" : preferredSide === "SHORT" ? "BEARISH" : null;
  const alignedFvg =
    expectedFvgDir !== null
      ? activeFvgs
          .filter((z) => z.direction === expectedFvgDir)
          .sort((a, b) => b.confirmedIndex - a.confirmedIndex)[0] ?? null
      : null;

  const bosAligned = Boolean(
    preferredSide &&
      latestBos &&
      ((preferredSide === "LONG" && latestBos.direction === "BULLISH") ||
        (preferredSide === "SHORT" && latestBos.direction === "BEARISH"))
  );

  // Build exact TradingView-style Position Box (SL crimson, 1.0R emerald, white entry, blue tp1.5)
  let setupBox: ChartPositionBox | null = null;
  const lastBar = bars[lastIdx];
  if (preferredSide) {
    let avgRange = 0;
    const rngStart = Math.max(0, lastIdx - 14);
    for (let i = rngStart; i <= lastIdx; i++) avgRange += Math.max(0, bars[i].high - bars[i].low);
    avgRange = Math.max(lastBar.close * 0.002, avgRange / Math.max(1, lastIdx - rngStart + 1));

    const entryPrice = alignedFvg ? alignedFvg.ce : lastBar.close;
    let stopPrice: number;
    if (preferredSide === "LONG") {
      const fvgLow = alignedFvg ? alignedFvg.bottom - avgRange * 0.18 : Infinity;
      const grabLow = latestGrab && latestGrab.bias === "LONG" ? latestGrab.sweepExtreme - avgRange * 0.12 : Infinity;
      const candidate = Math.min(fvgLow, grabLow);
      stopPrice =
        Number.isFinite(candidate) && candidate < entryPrice - avgRange * 0.2
          ? candidate
          : entryPrice - avgRange * 1.15;
    } else {
      const fvgHigh = alignedFvg ? alignedFvg.top + avgRange * 0.18 : -Infinity;
      const grabHigh = latestGrab && latestGrab.bias === "SHORT" ? latestGrab.sweepExtreme + avgRange * 0.12 : -Infinity;
      const candidate = Math.max(fvgHigh, grabHigh);
      stopPrice =
        Number.isFinite(candidate) && candidate > entryPrice + avgRange * 0.2
          ? candidate
          : entryPrice + avgRange * 1.15;
    }

    const anchorIndex = alignedFvg
      ? Math.max(alignedFvg.confirmedIndex, lastIdx - 18)
      : latestGrab
        ? latestGrab.sweepIndex
        : Math.max(0, lastIdx - 6);

    setupBox = buildChartPositionBox({
      id: `lg-box-${preferredSide}-${anchorIndex}`,
      side: preferredSide,
      anchorIndex,
      entryPrice,
      stopPrice,
      sourceLabelFa:
        latestGrab && alignedFvg
          ? "ستاپ گرب نقدینگی + FVG"
          : alignedFvg
            ? "ستاپ FVG"
            : "ستاپ ساختار بازار",
      sourceLabelEn:
        latestGrab && alignedFvg
          ? "Liquidity Grab + FVG Setup"
          : alignedFvg
            ? "FVG Entry Setup"
            : "Market Structure Setup",
    });
  }

  const checklist: SetupChecklistStep[] = [
    {
      id: "GRAB",
      done: Boolean(latestGrab),
      titleFa: "۱. گرب سقف و کف",
      titleEn: "1. Liquidity Grab",
      detailFa: latestGrab
        ? `${latestGrab.labelFa} در ${fmtCompactPrice(latestGrab.levelPrice)}`
        : "هنوز هانت سقف یا کف تایید نشده",
      detailEn: latestGrab
        ? `${latestGrab.labelEn} at ${fmtCompactPrice(latestGrab.levelPrice)}`
        : "No recent swing sweep yet",
    },
    {
      id: "BOS",
      done: bosAligned,
      titleFa: "۲. شکست ساختار (BOS)",
      titleEn: "2. Structure Shift (BOS)",
      detailFa: latestBos
        ? `${latestBos.type} ${latestBos.direction === "BULLISH" ? "صعودی" : "نزولی"} در ${fmtCompactPrice(latestBos.breakLevel)}`
        : "در انتظار شکست ساختار",
      detailEn: latestBos
        ? `${latestBos.direction} ${latestBos.type} @ ${fmtCompactPrice(latestBos.breakLevel)}`
        : "Waiting for BOS / CHoCH",
    },
    {
      id: "FVG",
      done: Boolean(alignedFvg && setupBox),
      titleFa: "۳. ورود FVG و هدف tp1.5",
      titleEn: "3. FVG Entry & tp1.5",
      detailFa:
        alignedFvg && setupBox
          ? `ورود ${fmtCompactPrice(setupBox.entryPrice)} · tp1.5: ${fmtCompactPrice(setupBox.tp1_5Price)}`
          : setupBox
            ? `ورود ${fmtCompactPrice(setupBox.entryPrice)} · tp1.5: ${fmtCompactPrice(setupBox.tp1_5Price)}`
            : "در انتظار تشکیل FVG هم‌جهت",
      detailEn:
        alignedFvg && setupBox
          ? `Entry ${fmtCompactPrice(setupBox.entryPrice)} · tp1.5: ${fmtCompactPrice(setupBox.tp1_5Price)}`
          : setupBox
            ? `Entry ${fmtCompactPrice(setupBox.entryPrice)} · tp1.5: ${fmtCompactPrice(setupBox.tp1_5Price)}`
            : "Waiting for aligned FVG",
    },
  ];

  const confluenceScore = checklist.filter((c) => c.done).length;
  const sideFa = preferredSide === "LONG" ? "خرید (Long)" : preferredSide === "SHORT" ? "فروش (Short)" : "خنثی";
  const summaryFa = setupBox
    ? `ستاپ ${sideFa} (${confluenceScore}/۳ تایید) · ورود ${fmtCompactPrice(setupBox.entryPrice)} · حد ضرر ${fmtCompactPrice(setupBox.stopPrice)} · هدف tp1.5: ${fmtCompactPrice(setupBox.tp1_5Price)}`
    : "در انتظار شکل‌گیری گرب نقدینگی یا ناحیه FVG معتبر.";
  const summaryEn = setupBox
    ? `${preferredSide} Setup (${confluenceScore}/3 steps) · Entry ${fmtCompactPrice(setupBox.entryPrice)} · SL ${fmtCompactPrice(setupBox.stopPrice)} · tp1.5: ${fmtCompactPrice(setupBox.tp1_5Price)}`
    : "Waiting for a valid Liquidity Grab or FVG setup.";

  return {
    swingMarkers,
    grabs,
    latestGrab,
    latestBos,
    alignedFvg,
    setupBox,
    checklist,
    confluenceScore,
    summaryFa,
    summaryEn,
  };
}
