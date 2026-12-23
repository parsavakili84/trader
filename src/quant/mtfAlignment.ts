/**
 * Deterministic Multi-Timeframe Alignment Engine (4H / 1H / 15M).
 *
 * Evaluates closed-bar EMA 20/50 trend, confirmed 3-bar fractal structure (BOS/CHoCH),
 * and RSI(14) across 4H (45% weight), 1H (35% weight), and 15M (20% weight).
 * Also produces the causal HtfMlContext consumed by the ML ensemble.
 */

import { computeAllIndicators } from "./indicators";
import { detectConfirmedFractalPivots, detectStructureEvents } from "./structure";
import type {
  DataMode,
  Direction,
  HtfMlContext,
  MtfAlignmentStatus,
  MtfAlignmentSummary,
  MtfBias,
  MtfTimeframeReading,
  OhlcBar,
} from "./types";

function analyzeSingleTf(
  timeframe: "4h" | "1h" | "15m",
  bars: OhlcBar[] | null | undefined,
  dataSource: DataMode | "missing"
): { reading: MtfTimeframeReading; score: number; htfSpreadAtr: number } {
  if (!bars || bars.length < 25) {
    return {
      reading: {
        timeframe,
        bias: "NEUTRAL",
        emaTrend: "NEUTRAL",
        structureBias: "NEUTRAL",
        rsi: 50,
        close: bars?.[bars.length - 1]?.close ?? 0,
        barCount: bars?.length ?? 0,
        dataSource: "missing",
      },
      score: 0,
      htfSpreadAtr: 0,
    };
  }

  const indicators = computeAllIndicators(bars);
  const pivots = detectConfirmedFractalPivots(bars, 3, 3);
  const events = detectStructureEvents(bars, pivots);

  const last = bars.length - 1;
  const close = bars[last].close;
  const e20 = indicators.ema20[last] ?? close;
  const e50 = indicators.ema50[last] ?? close;
  const atr = Math.max(1e-6, indicators.atr14[last] ?? close * 0.005);
  const rsi = Math.round((indicators.rsi14[last] ?? 50) * 10) / 10;

  const spreadAtr = (e20 - e50) / atr;
  const emaTrend: MtfBias =
    spreadAtr >= 0.12 ? "BULLISH" : spreadAtr <= -0.12 ? "BEARISH" : "NEUTRAL";

  const latestEvent = events[events.length - 1] ?? null;
  const structureBias: MtfBias = latestEvent ? latestEvent.direction : "NEUTRAL";

  let score = 0;
  if (emaTrend === "BULLISH") score += 45;
  else if (emaTrend === "BEARISH") score -= 45;

  if (structureBias === "BULLISH") score += 40;
  else if (structureBias === "BEARISH") score -= 40;

  if (rsi >= 55) score += 15;
  else if (rsi <= 45) score -= 15;

  score = Math.max(-100, Math.min(100, score));
  const bias: MtfBias = score >= 25 ? "BULLISH" : score <= -25 ? "BEARISH" : "NEUTRAL";

  return {
    reading: {
      timeframe,
      bias,
      emaTrend,
      structureBias,
      rsi,
      close,
      barCount: bars.length,
      dataSource,
    },
    score,
    htfSpreadAtr: spreadAtr,
  };
}

export function computeMtfAlignment(params: {
  bars4h?: OhlcBar[] | null;
  bars1h?: OhlcBar[] | null;
  bars15m?: OhlcBar[] | null;
  source4h?: DataMode | "missing";
  source1h?: DataMode | "missing";
  source15m?: DataMode | "missing";
}): MtfAlignmentSummary {
  const r4h = analyzeSingleTf("4h", params.bars4h, params.source4h ?? (params.bars4h ? "live" : "missing"));
  const r1h = analyzeSingleTf("1h", params.bars1h, params.source1h ?? (params.bars1h ? "live" : "missing"));
  const r15m = analyzeSingleTf("15m", params.bars15m, params.source15m ?? (params.bars15m ? "live" : "missing"));

  const items = [
    { ...r4h, weight: 0.45 },
    { ...r1h, weight: 0.35 },
    { ...r15m, weight: 0.2 },
  ];

  let totalWeight = 0;
  let weightedSum = 0;
  for (const item of items) {
    if (item.reading.dataSource !== "missing") {
      weightedSum += item.score * item.weight;
      totalWeight += item.weight;
    }
  }

  const alignmentScore =
    totalWeight > 0 ? Math.round(Math.max(-100, Math.min(100, weightedSum / totalWeight))) : 0;

  const b4 = r4h.reading.bias;
  const b1 = r1h.reading.bias;
  const b15 = r15m.reading.bias;
  const activeBiases = [b4, b1, b15].filter((_, idx) => items[idx].reading.dataSource !== "missing");

  const bullCount = activeBiases.filter((b) => b === "BULLISH").length;
  const bearCount = activeBiases.filter((b) => b === "BEARISH").length;

  let status: MtfAlignmentStatus = "TRANSITION";
  let dominantDirection: Direction | "NEUTRAL" =
    alignmentScore >= 18 ? "BULLISH" : alignmentScore <= -18 ? "BEARISH" : "NEUTRAL";

  const hasHtfConflict =
    (b4 === "BULLISH" && (b1 === "BEARISH" || b15 === "BEARISH")) ||
    (b4 === "BEARISH" && (b1 === "BULLISH" || b15 === "BULLISH"));

  if (alignmentScore >= 40 && b4 !== "BEARISH" && bullCount >= 2) {
    status = "ALIGNED_BULL";
    dominantDirection = "BULLISH";
  } else if (alignmentScore <= -40 && b4 !== "BULLISH" && bearCount >= 2) {
    status = "ALIGNED_BEAR";
    dominantDirection = "BEARISH";
  } else if (hasHtfConflict || (bullCount >= 1 && bearCount >= 1)) {
    status = "MIXED_CONFLICT";
  } else {
    status = "TRANSITION";
  }

  const alignedCount =
    dominantDirection === "BULLISH"
      ? bullCount
      : dominantDirection === "BEARISH"
        ? bearCount
        : Math.max(bullCount, bearCount);

  const labelMap: Record<MtfAlignmentStatus, { en: string; fa: string; noteEn: string; noteFa: string }> = {
    ALIGNED_BULL: {
      en: "HTF + LTF Bullish Aligned",
      fa: "هم‌جهت صعودی (4H / 1H / 15M)",
      noteEn: `${alignedCount}/3 timeframes support upside continuation; 4H trend confirms.`,
      noteFa: `${alignedCount} از ۳ تایم‌فریم هم‌جهت صعودی هستند و روند ۴ ساعته تایید می‌کند.`,
    },
    ALIGNED_BEAR: {
      en: "HTF + LTF Bearish Aligned",
      fa: "هم‌جهت نزولی (4H / 1H / 15M)",
      noteEn: `${alignedCount}/3 timeframes support downside continuation; 4H trend confirms.`,
      noteFa: `${alignedCount} از ۳ تایم‌فریم هم‌جهت نزولی هستند و روند ۴ ساعته تایید می‌کند.`,
    },
    MIXED_CONFLICT: {
      en: "Mixed / Counter-HTF Pullback",
      fa: "مختلط / پولبک خلاف تایم بالا",
      noteEn: "Lower timeframe conflicts with 4H bias — keep entries tactical & sized down.",
      noteFa: "تایم‌فریم پایین‌تر با سوگیری ۴ ساعته اختلاف دارد — با احتیاط و حجم کنترل‌شده عمل کنید.",
    },
    TRANSITION: {
      en: "Neutral / Transitioning",
      fa: "خنثی / در حال تغییر فاز",
      noteEn: "Timeframes are transitioning between regimes; watch 1H close for confirmation.",
      noteFa: "تایم‌فریم‌ها در حال تغییر فاز هستند؛ منتظر تایید کلوز ۱ ساعته بمانید.",
    },
  };

  let htfMlContext: HtfMlContext | null = null;
  if (r4h.reading.dataSource !== "missing") {
    const trendSign: -1 | 0 | 1 =
      r4h.reading.bias === "BULLISH" ? 1 : r4h.reading.bias === "BEARISH" ? -1 : 0;
    const trendStrength = Math.round(
      Math.max(0, Math.min(1, Math.abs(r4h.htfSpreadAtr) / 2.2)) * 100
    ) / 100;
    const rsiNorm = Math.round(Math.max(-1, Math.min(1, (r4h.reading.rsi - 50) / 30)) * 100) / 100;
    htfMlContext = {
      htfTimeframe: "4h",
      trendSign,
      trendStrength,
      rsiNorm,
      alignedWithStructure: r4h.reading.emaTrend !== "NEUTRAL" && r4h.reading.emaTrend === r4h.reading.structureBias,
    };
  }

  return {
    readings: [r4h.reading, r1h.reading, r15m.reading],
    alignmentScore,
    status,
    dominantDirection,
    alignedCount,
    labelEn: labelMap[status].en,
    labelFa: labelMap[status].fa,
    noteEn: labelMap[status].noteEn,
    noteFa: labelMap[status].noteFa,
    htfMlContext,
  };
}
