/**
 * Unified 4-Pillar Gold Confluence Engine (Strictly Read-Only).
 *
 * Combines:
 * 1) Mirza 1H OB Engine (session priority, 3-candle rule, CHoCH/X-CHoCH, IDM, 2-stage SL)
 * 2) IFVG V2 Scanner (causal closed-candle invalidation & fixed rejection retest)
 * 3) Walk-Forward ML + Bearish Reversal Detector
 * 4) Gold Macro Divergence & USD High-Impact Event Caution Filter
 */

import { isForexWeekendUtc } from "./engine";
import { assessMacroDivergence, evaluateUsdBlackoutWindow } from "./macroDivergence";
import { roundPrice } from "./syntheticData";
import type {
  AnalysisSnapshot,
  ConfluenceTier,
  ConfluenceVerdict,
  Direction,
  GoldMacroSnapshot,
  MtfAlignmentSummary,
  PillarBreakdown,
  StructureLinkedFvgAlert,
} from "./types";

function downgradeTier(tier: ConfluenceTier): ConfluenceTier {
  if (tier === "TIER_1_HIGH") return "TIER_2_MODERATE";
  if (tier === "TIER_2_MODERATE") return "WATCHLIST";
  if (tier === "WATCHLIST") return "NO_ALERT";
  return "NO_ALERT";
}

function fmtUsdPrice(v: number): string {
  const d = v >= 1000 ? 2 : v >= 10 ? 3 : 4;
  return `$${v.toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d })}`;
}

export function computeUnifiedConfluence(params: {
  snapshot: AnalysisSnapshot;
  macro: GoldMacroSnapshot | null;
  blackoutWindowMinutes?: number;
  manualUsdEventOffsetMinutes?: number | null;
  nowMs?: number;
  mtfAlignment?: MtfAlignmentSummary | null;
}): ConfluenceVerdict {
  const { snapshot, macro } = params;
  const nowMs = params.nowMs ?? Date.now();
  const bars = snapshot.bars;
  const lastBar = bars[bars.length - 1];
  const refPrice = lastBar?.close ?? 3500;
  const atr =
    snapshot.indicators.atr14[bars.length - 1] ?? Math.max(refPrice * 0.006, 6);

  const mirza = snapshot.smcPlaybook.mirzaOb;
  const activeIfvg = snapshot.smcPlaybook.activeIfvgSignal;
  const ml = snapshot.mlForecast;
  const session = snapshot.smcPlaybook.session;
  const liq = snapshot.liquidity;

  const macroDivergence = assessMacroDivergence(bars, macro, 12);
  const blackout = evaluateUsdBlackoutWindow({
    nowMs,
    windowMinutes: params.blackoutWindowMinutes ?? 45,
    macro,
    manualEventOffsetMinutes: params.manualUsdEventOffsetMinutes ?? null,
  });

  // Determine signed directional votes (-25..+25 per pillar; + = BULLISH, - = BEARISH)
  // Pillar 1: Mirza 1H OB
  let p1Signed = 0;
  let p1Passes = 0;
  if (mirza.active) {
    if (mirza.thirdCandleRulePassed) p1Passes++;
    if (mirza.chochBroken) p1Passes++;
    if (mirza.idmSwept) p1Passes++;
    if (mirza.singleCandleConfirmed) p1Passes++;

    const rawMag =
      8 +
      p1Passes * 3.5 +
      (session.priority === "PRIORITY_1" ? 3 : session.priority === "PRIORITY_2" ? 1 : -3);
    p1Signed = (mirza.direction === "BULLISH" ? 1 : -1) * Math.max(4, Math.min(25, Math.round(rawMag)));
  }

  // Pillar 2: IFVG V2
  let p2Signed = 0;
  if (activeIfvg && activeIfvg.status !== "EXPIRED") {
    const base =
      activeIfvg.status === "RETEST_SIGNAL"
        ? 18
        : 10;
    const htfBonus = activeIfvg.htfContextAligned ? 5 : -3;
    const rejBonus = activeIfvg.rejectionConfirmed ? 2 : 0;
    const mag = Math.max(4, Math.min(25, base + htfBonus + rejBonus));
    p2Signed = (activeIfvg.invertedDirection === "BULLISH" ? 1 : -1) * mag;
  }

  // Pillar 3: Walk-Forward ML + Bearish Reversal Detector
  // Experience-gated: novice learners observe silently (0% authority, zero drag).
  const mlExp = ml.experience;
  const mlAuthority = mlExp ? mlExp.authorityFactor : 0;
  const mlIsNovice = !mlExp || mlExp.tier === "NOVICE";
  const mlIsExperienced = mlExp?.tier === "EXPERIENCED" || mlExp?.tier === "VETERAN";
  const mlIsMarginal = !ml.skillValidated && ml.validationTier === "MARGINAL_EDGE";
  const mlEffectiveWeightPct =
    ml.effectiveVoteWeightPct ??
    (mlIsNovice
      ? 0
      : ml.skillValidated
        ? (mlExp?.authorityPct ?? 0)
        : mlIsMarginal
          ? Math.round((mlExp?.authorityPct ?? 0) * 0.4)
          : 0);

  let p3Signed = 0;
  if ((ml.skillValidated || mlIsMarginal) && mlAuthority > 0) {
    const mlDiff = ml.bullishProbPct - ml.bearishProbPct; // -100..+100
    let rawP3 = Math.round((mlDiff / 50) * 16);
    if (ml.bearishReversal.riskLevel === "HIGH_WARNING") {
      rawP3 -= 9;
    } else if (ml.bearishReversal.riskLevel === "ELEVATED") {
      rawP3 -= 4;
    }
    rawP3 = Math.max(-25, Math.min(25, rawP3));
    const tierScale = ml.skillValidated ? 1.0 : 0.4;
    p3Signed = Math.round(rawP3 * mlAuthority * tierScale);
  } else {
    p3Signed = 0;
  }

  // Pillar 4: Gold Macro Divergence & Event Alignment
  let p4Signed = 0;
  if (macro) {
    p4Signed = Math.round((macro.biasScore / 100) * 18);
    if (macroDivergence.state === "ALIGNED_TAILWIND") {
      p4Signed += macro.overallBias === "HEADWIND_BEARISH" ? -4 : 5;
    } else if (macroDivergence.state === "MACRO_HEADWIND") {
      p4Signed -= 5;
    } else if (macroDivergence.state === "SAFE_HAVEN_DIVERGENCE") {
      p4Signed += 4;
    }
  }
  p4Signed = Math.max(-25, Math.min(25, p4Signed));

  const netSigned = p1Signed + p2Signed + p3Signed + p4Signed; // -100..+100
  const direction: ConfluenceVerdict["direction"] =
    netSigned >= 5 ? "BULLISH" : netSigned <= -5 ? "BEARISH" : "NEUTRAL";
  const alignSign = direction === "BEARISH" ? -1 : 1;

  // Score from 0..100 representing strength in the chosen direction (or neutral consensus)
  const dirStrength =
    direction === "NEUTRAL"
      ? 34
      : Math.max(
          20,
          Math.min(
            96,
            Math.round(50 + ((p1Signed + p2Signed + p3Signed + p4Signed) * alignSign) * 0.5)
          )
        );

  const pillars: PillarBreakdown[] = [
    {
      id: "MIRZA_OB",
      labelEn: "Mirza 1H OB Engine",
      labelFa: "موتور اوردربلاک ۱ ساعته",
      direction: p1Signed > 0 ? "BULLISH" : p1Signed < 0 ? "BEARISH" : "NEUTRAL",
      score: p1Signed,
      maxScore: 25,
      statusTextEn: `${mirza.direction} (${p1Passes}/4 checks · ${mirza.mode === "X_CHOCH_SWEEP" ? "X-CHoCH" : "IDM"})`,
      statusTextFa: `${mirza.direction === "BULLISH" ? "صعودی" : "نزولی"} (${p1Passes}/۴ شرط · ${mirza.mode === "X_CHOCH_SWEEP" ? "سوئیپ X-CHoCH" : "استاندارد IDM"})`,
    },
    {
      id: "IFVG",
      labelEn: "IFVG V2 Scanner",
      labelFa: "اسکنر IFVG V2",
      direction: p2Signed > 0 ? "BULLISH" : p2Signed < 0 ? "BEARISH" : "NEUTRAL",
      score: p2Signed,
      maxScore: 25,
      statusTextEn: activeIfvg
        ? `${activeIfvg.invertedDirection} (${activeIfvg.status === "RETEST_SIGNAL" ? "Retest Confirmed" : "Awaiting Retest"})`
        : "No active IFVG",
      statusTextFa: activeIfvg
        ? `${activeIfvg.invertedDirection === "BULLISH" ? "صعودی" : "نزولی"} (${activeIfvg.status === "RETEST_SIGNAL" ? "ریتست تایید شد" : "در انتظار ریتست"})`
        : "ناحیه IFVG فعال نیست",
    },
    {
      id: "ML_BEARISH",
      labelEn: "Walk-Forward ML + Bearish Risk",
      labelFa: "مدل ML + تشخیص ریزش",
      direction: p3Signed > 2 ? "BULLISH" : p3Signed < -2 ? "BEARISH" : "NEUTRAL",
      score: p3Signed,
      maxScore: 25,
      statusTextEn: mlIsNovice
        ? `Learning silently (${mlExp?.episodesLearned ?? 0} ep · 0% weight)`
        : ml.skillValidated
          ? `Bull ${ml.bullishProbPct}% / Bear ${ml.bearishProbPct}% · Voice ${mlEffectiveWeightPct}%`
          : mlIsMarginal
            ? `Soft Edge (OOS ${ml.oosAccuracyPct.toFixed(1)}% · ${mlEffectiveWeightPct}% weight)`
            : `Unvalidated (OOS ${ml.oosAccuracyPct.toFixed(1)}% · 0% weight)`,
      statusTextFa: mlIsNovice
        ? `در حال یادگیری خاموش (${mlExp?.episodesLearned ?? 0} اپیزود · وزن ۰٪)`
        : ml.skillValidated
          ? `صعود ${ml.bullishProbPct}% / نزول ${ml.bearishProbPct}% · رای ${mlEffectiveWeightPct}%`
          : mlIsMarginal
            ? `لبه نرم (دقت OOS ${ml.oosAccuracyPct.toFixed(1)}% · وزن ${mlEffectiveWeightPct}%)`
            : `عدم تایید OOS (${ml.oosAccuracyPct.toFixed(1)}% · وزن ۰٪)`,
    },
    {
      id: "MACRO_NEWS",
      labelEn: "Gold Macro & Event Filter",
      labelFa: "فاندامنتال کلان و اخبار USD",
      direction: p4Signed > 2 ? "BULLISH" : p4Signed < -2 ? "BEARISH" : "NEUTRAL",
      score: p4Signed,
      maxScore: 25,
      statusTextEn: `${macroDivergence.state.replace(/_/g, " ")}${blackout.inCautionWindow ? " · USD CAUTION" : ""}`,
      statusTextFa: `${macroDivergence.state.replace(/_/g, " ")}${blackout.inCautionWindow ? " · احتیاط خبر دلار" : ""}`,
    },
  ];

  // Supporting Factors vs Explicit Contradictions / Conflicts
  const supportingFactorsEn: string[] = [];
  const supportingFactorsFa: string[] = [];
  const conflictsEn: string[] = [];
  const conflictsFa: string[] = [];

  if (direction !== "NEUTRAL") {
    if (p1Signed * alignSign >= 10) {
      supportingFactorsEn.push(
        `Mirza 1H OB aligns ${direction} (${p1Passes}/4 checks passed, ${session.session.replace(/_/g, " ")} session).`
      );
      supportingFactorsFa.push(
        `ساختار اوردربلاک ۱ ساعته هم‌جهت (${p1Passes} از ۴ شرط تایید شده در سشن ${session.session.replace(/_/g, " ")}).`
      );
    } else if (p1Signed * alignSign < -4) {
      conflictsEn.push(
        `Mirza 1H OB leans ${mirza.direction} — opposing the net ${direction} verdict.`
      );
      conflictsFa.push(
        `تضاد ساختاری: اوردربلاک ۱ ساعته سوگیری ${mirza.direction} دارد که مخالف برآیند ${direction} است.`
      );
    }

    if (p2Signed * alignSign >= 8 && activeIfvg) {
      supportingFactorsEn.push(
        `${activeIfvg.invertedDirection} IFVG ${activeIfvg.status === "RETEST_SIGNAL" ? "confirmed with closed rejection candle" : "active near price"}${activeIfvg.htfContextAligned ? " & HTF-aligned" : ""}.`
      );
      supportingFactorsFa.push(
        `ناحیه IFVG ${activeIfvg.invertedDirection === "BULLISH" ? "صعودی" : "نزولی"} ${activeIfvg.status === "RETEST_SIGNAL" ? "با کندل برگشتی بسته تایید شد" : "فعال است"}.`
      );
    } else if (p2Signed * alignSign < -4 && activeIfvg) {
      conflictsEn.push(
        `Active ${activeIfvg.invertedDirection} IFVG opposes the ${direction} thesis.`
      );
      conflictsFa.push(
        `تضاد IFVG: یک ناحیه ${activeIfvg.invertedDirection} فعال در خلاف جهت برآیند قرار دارد.`
      );
    }

    if (p3Signed * alignSign >= 6) {
      supportingFactorsEn.push(
        `Walk-forward ML agrees (${direction === "BULLISH" ? ml.bullishProbPct : ml.bearishProbPct}% probability, OOS acc ${ml.oosAccuracyPct.toFixed(1)}%).`
      );
      supportingFactorsFa.push(
        `مدل ماشین لرنینگ هم‌سو است (احتمال ${direction === "BULLISH" ? ml.bullishProbPct : ml.bearishProbPct}%، دقت OOS ${ml.oosAccuracyPct.toFixed(1)}%).`
      );
    } else if (p3Signed * alignSign < -4) {
      conflictsEn.push(
        `ML / Bearish Detector opposes ${direction}: ML bearish ${ml.bearishProbPct}% with ${ml.bearishReversal.riskLevel} reversal risk.`
      );
      conflictsFa.push(
        `تضاد مدل ML: احتمال ریزش ${ml.bearishProbPct}% و سطح هشدار بازگشت ${ml.bearishReversal.riskLevel} است.`
      );
    }

    if (direction === "BULLISH" && ml.bearishReversal.riskLevel === "HIGH_WARNING") {
      conflictsEn.push(
        `Explicit Caution: Bearish Reversal Detector is at HIGH_WARNING (${ml.bearishReversal.scorePct}/100) against bullish setup.`
      );
      conflictsFa.push(
        `هشدار جدی: ردیاب نزولی در وضعیت HIGH_WARNING (${ml.bearishReversal.scorePct}/100) مقابل دیدگاه صعودی قرار دارد.`
      );
    }
  }

  // Macro divergence & liquidity sweep context
  if (macroDivergence.state === "MACRO_HEADWIND" && direction === "BULLISH") {
    conflictsEn.push(
      `Macro Headwind: firmer DXY (${macroDivergence.dxyChangePct?.toFixed(2) ?? "—"}%) / US10Y (${macroDivergence.us10yChangePct?.toFixed(2) ?? "—"}%) pressures Gold longs.`
    );
    conflictsFa.push(
      `فشار کلان: رشد شاخص دلار یا بازده اوراق خزانه علیه موقعیت خرید طلا عمل می‌کند.`
    );
  } else if (macroDivergence.state === "ALIGNED_TAILWIND" && direction === "BULLISH") {
    supportingFactorsEn.push(macroDivergence.rationaleEn);
    supportingFactorsFa.push(macroDivergence.rationaleFa);
  } else if (macroDivergence.state === "SAFE_HAVEN_DIVERGENCE" && direction === "BULLISH") {
    supportingFactorsEn.push(macroDivergence.rationaleEn);
    supportingFactorsFa.push(macroDivergence.rationaleFa);
  }

  if (liq.asiaLowSwept && direction === "BULLISH") {
    supportingFactorsEn.push("Asia Session Low swept earlier — sell-side liquidity cleared for upside reaction.");
    supportingFactorsFa.push("کف سشن آسیا قبلاً سوئیپ شده و نقدینگی فروش جمع‌آوری گردیده است.");
  }
  if (liq.asiaHighSwept && direction === "BEARISH") {
    supportingFactorsEn.push("Asia Session High swept earlier — buy-side liquidity cleared for downside reaction.");
    supportingFactorsFa.push("سقف سشن آسیا قبلاً سوئیپ شده و نقدینگی خرید جمع‌آوری گردیده است.");
  }

  // Structure-Linked FVG Retest & Lifecycle Integration
  const tfLabel = snapshot.timeframe.toUpperCase();
  const activeLinkedFvgs = snapshot.zones.filter(
    (z) =>
      z.kind === "FVG" &&
      z.isStructureLinked &&
      (z.lifecycle === "FRESH" || z.lifecycle === "RETESTED")
  );
  const nearLinkedFvgs = activeLinkedFvgs.filter(
    (z) => refPrice >= z.bottom - atr * 1.25 && refPrice <= z.top + atr * 1.25
  );
  const withinRangeLinkedFvgs = activeLinkedFvgs.filter(
    (z) => Math.abs((z.top + z.bottom) / 2 - refPrice) <= atr * 4.5
  );
  const chosenLinkedFvg =
    nearLinkedFvgs.find((z) => z.lifecycle === "FRESH") ??
    nearLinkedFvgs[nearLinkedFvgs.length - 1] ??
    withinRangeLinkedFvgs.filter((z) => z.lifecycle === "FRESH").slice(-1)[0] ??
    withinRangeLinkedFvgs[withinRangeLinkedFvgs.length - 1] ??
    null;

  let structureLinkedFvgAlert: StructureLinkedFvgAlert | null = null;
  if (chosenLinkedFvg) {
    const fvgLow = roundPrice(chosenLinkedFvg.bottom, refPrice);
    const fvgHigh = roundPrice(chosenLinkedFvg.top, refPrice);
    const fvgInvRaw =
      chosenLinkedFvg.direction === "BULLISH" ? chosenLinkedFvg.bottom : chosenLinkedFvg.top;
    const fvgInv = roundPrice(fvgInvRaw, refPrice);
    const parentType = chosenLinkedFvg.linkedStructureType ?? "BOS";
    const lifecycle: "FRESH" | "RETESTED" =
      chosenLinkedFvg.lifecycle === "RETESTED" ? "RETESTED" : "FRESH";
    const dirWordEn = chosenLinkedFvg.direction === "BULLISH" ? "below" : "above";
    const dirWordFa = chosenLinkedFvg.direction === "BULLISH" ? "پایین‌تر از" : "بالاتر از";

    structureLinkedFvgAlert = {
      zoneId: chosenLinkedFvg.id,
      direction: chosenLinkedFvg.direction,
      parentType,
      parentTime: chosenLinkedFvg.linkedStructureTime ?? chosenLinkedFvg.startTime,
      zoneLow: fvgLow,
      zoneHigh: fvgHigh,
      lifecycle,
      invalidationLevel: fvgInv,
      invalidationConditionEn: `Closed ${tfLabel} candle ${dirWordEn} ${fmtUsdPrice(fvgInv)}`,
      invalidationConditionFa: `بسته شدن کندل ${tfLabel} ${dirWordFa} \u2066${fmtUsdPrice(fvgInv)}\u2069`,
    };

    if (direction === "NEUTRAL" || structureLinkedFvgAlert.direction === direction) {
      supportingFactorsEn.push(
        `${lifecycle} Structure-Linked ${structureLinkedFvgAlert.direction} FVG (from ${parentType}) at $${fvgLow.toFixed(2)}–$${fvgHigh.toFixed(2)} · Inval: ${structureLinkedFvgAlert.invalidationConditionEn}.`
      );
      supportingFactorsFa.push(
        `ناحیه ${lifecycle === "FRESH" ? "تازه (FRESH)" : "ریتست‌شده (RETESTED)"} FVG متصل به ساختار ${parentType} در محدوده \u2066$${fvgLow.toFixed(2)}–$${fvgHigh.toFixed(2)}\u2069 · ابطال: ${structureLinkedFvgAlert.invalidationConditionFa}.`
      );
    } else {
      conflictsEn.push(
        `Opposing ${lifecycle} Structure-Linked ${structureLinkedFvgAlert.direction} FVG (${parentType}) at $${fvgLow.toFixed(2)}–$${fvgHigh.toFixed(2)}.`
      );
      conflictsFa.push(
        `تضاد FVG ساختاری: ناحیه ${structureLinkedFvgAlert.direction === "BULLISH" ? "صعودی" : "نزولی"} (${parentType}) در \u2066$${fvgLow.toFixed(2)}–$${fvgHigh.toFixed(2)}\u2069 خلاف برآیند است.`
      );
    }
  }

  const weekendGapRisk =
    snapshot.symbol === "XAUUSD" &&
    (snapshot.weekendFallback || isForexWeekendUtc(nowMs));
  if (weekendGapRisk) {
    conflictsEn.push(
      "WEEKEND_GAP_RISK: Spot Gold/Forex market is closed for the weekend (Fri 22:00 – Sun 22:00 UTC); Monday open gap risk applies."
    );
    conflictsFa.push(
      "WEEKEND_GAP_RISK: بازار اسپات طلا در آخر هفته بسته است؛ ریسک گپ قیمتی در بازگشایی دوشنبه وجود دارد."
    );
  }

  if (!ml.skillValidated && mlIsExperienced) {
    if (mlIsMarginal) {
      conflictsEn.push(
        `ML Skill Note (soft): MARGINAL EDGE (OOS Acc ${ml.oosAccuracyPct.toFixed(1)}%, Brier ${ml.oosBrierScore.toFixed(3)}) — soft advisory weight (${mlEffectiveWeightPct}%).`
      );
      conflictsFa.push(
        `یادداشت مدل ML (نرم): لبه آماری مرزی (دقت OOS ${ml.oosAccuracyPct.toFixed(1)}%، Brier ${ml.oosBrierScore.toFixed(3)}) — رای مشورتی نرم (${mlEffectiveWeightPct}%).`
      );
    } else {
      conflictsEn.push(
        `ML Skill Note (soft): UNVALIDATED / NO EDGE (OOS Acc ${ml.oosAccuracyPct.toFixed(1)}%, Brier ${ml.oosBrierScore.toFixed(3)} >= 0.250) — ML vote paused.`
      );
      conflictsFa.push(
        `یادداشت مدل ML (نرم): Brier ${ml.oosBrierScore.toFixed(3)} بالاتر از آستانه 0.250 است (دقت OOS ${ml.oosAccuracyPct.toFixed(1)}%) — رای ML موقتاً صفر است.`
      );
    }
  }

  if (snapshot.hygiene.status === "STALE") {
    conflictsEn.push(
      `STALE FEED: Latest closed bar age (${Math.round(snapshot.hygiene.feedAgeSec / 60)}m) exceeds threshold — tier capped at NO_ALERT.`
    );
    conflictsFa.push(
      `داده منقضی (STALE): آخرین کندل بسته قدیمی است — سطح هشدار روی NO_ALERT محدود شد.`
    );
  } else if (snapshot.hygiene.status === "DEGRADED") {
    conflictsEn.push(
      `DEGRADED FEED: Data hygiene gate flagged ${snapshot.hygiene.gapsDetected} open-hours gap(s) / ${snapshot.hygiene.badTicksRejected} bad tick(s) — max tier capped at WATCHLIST.`
    );
    conflictsFa.push(
      `کیفیت داده کاهش‌یافته (DEGRADED): گپ یا تیک معیوب شناسایی شد — حداکثر سطح روی WATCHLIST محدود گردید.`
    );
  }

  if (snapshot.research.maxPsi >= 0.25) {
    conflictsEn.push(
      `Critical Feature Drift (soft): Max PSI is ${snapshot.research.maxPsi.toFixed(3)} (>= 0.25) — sizing softened (-4 score).`
    );
    conflictsFa.push(
      `انحراف آماری ویژگی‌ها (نرم · PSI = ${snapshot.research.maxPsi.toFixed(3)}): تعدیل جزئی امتیاز (-۴) و حجم پیشنهادی.`
    );
  }

  if (snapshot.regime.rvol < 0.7) {
    conflictsEn.push(
      `Low Relative Volume (RVOL ${snapshot.regime.rvol.toFixed(2)}x < 0.70x): thin liquidity reduces structural follow-through.`
    );
    conflictsFa.push(
      `حجم نسبی پایین (RVOL ${snapshot.regime.rvol.toFixed(2)}x): مشارکت کم بازار ریسک شکست فیک را افزایش می‌دهد.`
    );
  }

  if (
    (direction === "BULLISH" && snapshot.regime.current === "TRENDING_BEAR") ||
    (direction === "BEARISH" && snapshot.regime.current === "TRENDING_BULL")
  ) {
    conflictsEn.push(
      `Regime Opposition: Net verdict (${direction}) opposes broader hysteresis regime (${snapshot.regime.current}).`
    );
    conflictsFa.push(
      `تضاد رژیم بازار: برآیند (${direction}) در خلاف رژیم غالب (${snapshot.regime.current}) قرار دارد.`
    );
  }

  if (session.priority === "NOT_RECOMMENDED") {
    conflictsEn.push("Asia Session hours: lower institutional liquidity & wider effective spread/stops.");
    conflictsFa.push("ساعات سشن آسیا: نقدینگی کمتر و ریسک نوسان فریبنده بالاتر است.");
  }
  if (snapshot.regime.lowLiqChop) {
    conflictsEn.push("LOW_LIQ_CHOP regime active: false breakouts are statistically elevated.");
    conflictsFa.push("وضعیت LOW_LIQ_CHOP فعال است: احتمال شکست فیک در رنج کم‌حجم بالاست.");
  }
  if (supportingFactorsEn.length === 0) {
    supportingFactorsEn.push("Mixed multi-pillar inputs — wait for a clean London/NY structure break or IFVG retest.");
    supportingFactorsFa.push("ورودی‌های ۴گانه هنوز هم‌گرا نشده‌اند — منتظر شکست تمیز ساختار یا ریتست IFVG بمانید.");
  }

  // Tier assignment from structural/macro pillars + soft risk adjustments
  let adjustedScore = dirStrength;
  const mtf = params.mtfAlignment;
  if (mtf && direction !== "NEUTRAL") {
    if (
      (direction === "BULLISH" && mtf.status === "ALIGNED_BULL") ||
      (direction === "BEARISH" && mtf.status === "ALIGNED_BEAR")
    ) {
      adjustedScore = Math.min(96, adjustedScore + 4);
      supportingFactorsEn.push(
        `Multi-timeframe (4H/1H/15M) alignment confirms ${direction} bias (${mtf.alignedCount}/3 aligned, score ${mtf.alignmentScore >= 0 ? "+" : ""}${mtf.alignmentScore}).`
      );
      supportingFactorsFa.push(
        `هم‌جهتی تایم‌فریم‌های ۴ساعته/۱ساعته/۱۵دقیقه جهت ${direction === "BULLISH" ? "صعودی" : "نزولی"} را تایید می‌کند (${mtf.alignedCount}/۳ هم‌سو).`
      );
    } else if (mtf.status === "MIXED_CONFLICT") {
      adjustedScore = Math.max(24, adjustedScore - 4);
      conflictsEn.push(
        `Multi-timeframe tension (4H/1H/15M mixed): counter-HTF pullback risk applies (-4 score).`
      );
      conflictsFa.push(
        `اختلاف بین تایم‌فریم‌های 4H/1H/15M (ریسک پولبک خلاف روند تایم بالا · تعدیل نرم -۴).`
      );
    }
  }
  if (conflictsEn.length >= 2) adjustedScore = Math.max(24, adjustedScore - 6);
  if (session.priority === "NOT_RECOMMENDED") adjustedScore = Math.max(24, adjustedScore - 4);
  if (snapshot.regime.lowLiqChop) adjustedScore = Math.max(24, adjustedScore - 4);
  if (snapshot.regime.rvol < 0.7) adjustedScore = Math.max(24, adjustedScore - 4);
  if (snapshot.research.maxPsi >= 0.25) adjustedScore = Math.max(24, adjustedScore - 4);

  let baseTierBeforeNews: ConfluenceTier = "NO_ALERT";
  if (direction !== "NEUTRAL") {
    if (adjustedScore >= 68 && conflictsEn.length <= 2) baseTierBeforeNews = "TIER_1_HIGH";
    else if (adjustedScore >= 46) baseTierBeforeNews = "TIER_2_MODERATE";
    else if (adjustedScore >= 34) baseTierBeforeNews = "WATCHLIST";
  }

  // Only hard hygiene gates cap tier automatically (PSI is now a soft score/sizing adjustment)
  if (snapshot.hygiene.status === "STALE") {
    baseTierBeforeNews = "NO_ALERT";
  } else if (snapshot.hygiene.status === "DEGRADED") {
    if (baseTierBeforeNews === "TIER_1_HIGH" || baseTierBeforeNews === "TIER_2_MODERATE") {
      baseTierBeforeNews = "WATCHLIST";
    }
  }

  const tier = blackout.inCautionWindow ? downgradeTier(baseTierBeforeNews) : baseTierBeforeNews;
  const downgradedByNews = blackout.inCautionWindow && tier !== baseTierBeforeNews;

  if (blackout.inCautionWindow && blackout.activeEvent) {
    conflictsEn.push(
      `USD Event Caution Window (±${blackout.windowMinutes}m): ${blackout.activeEvent.title} (${blackout.minutesToEvent ?? 0}m) — tier automatically downgraded by 1 level.`
    );
    conflictsFa.push(
      `پنجره احتیاط خبر مهم دلار (±${blackout.windowMinutes} دقیقه): ${blackout.activeEvent.title} — سطح سیگنال ۱ درجه کاهش یافت.`
    );
  }

  // Determine dominant directional bias even when net score is NEUTRAL so levels are always real
  const dominantDirection: Direction =
    direction !== "NEUTRAL"
      ? direction
      : netSigned !== 0
        ? netSigned > 0
          ? "BULLISH"
          : "BEARISH"
        : activeIfvg
          ? activeIfvg.invertedDirection
          : mirza.active
            ? mirza.direction
            : structureLinkedFvgAlert
              ? structureLinkedFvgAlert.direction
              : snapshot.regime.current === "TRENDING_BEAR"
                ? "BEARISH"
                : "BULLISH";

  const wantBull = dominantDirection === "BULLISH";
  const maxReachDist = atr * 3.5;
  const isNearPrice = (low: number, high: number) =>
    Number.isFinite(low) &&
    Number.isFinite(high) &&
    low > 0 &&
    high >= low &&
    Math.abs((low + high) / 2 - refPrice) <= maxReachDist;

  let zoneLow = roundPrice(refPrice - atr * 0.45, refPrice);
  let zoneHigh = roundPrice(refPrice + atr * 0.45, refPrice);
  let anchorSource: "IFVG" | "MIRZA" | "FVG" | "ML" = "ML";

  if (
    activeIfvg &&
    activeIfvg.invertedDirection === dominantDirection &&
    activeIfvg.status !== "EXPIRED" &&
    isNearPrice(activeIfvg.lower, activeIfvg.upper)
  ) {
    zoneLow = activeIfvg.lower;
    zoneHigh = activeIfvg.upper;
    anchorSource = "IFVG";
  } else if (
    mirza.active &&
    mirza.direction === dominantDirection &&
    isNearPrice(mirza.poiLower, mirza.poiUpper)
  ) {
    zoneLow = mirza.poiLower;
    zoneHigh = mirza.poiUpper;
    anchorSource = "MIRZA";
  } else if (
    structureLinkedFvgAlert &&
    structureLinkedFvgAlert.direction === dominantDirection &&
    isNearPrice(structureLinkedFvgAlert.zoneLow, structureLinkedFvgAlert.zoneHigh)
  ) {
    zoneLow = structureLinkedFvgAlert.zoneLow;
    zoneHigh = structureLinkedFvgAlert.zoneHigh;
    anchorSource = "FVG";
  } else if (isNearPrice(ml.entryZoneLow, ml.entryZoneHigh)) {
    zoneLow = ml.entryZoneLow;
    zoneHigh = ml.entryZoneHigh;
    anchorSource = "ML";
  }

  const entryAnchor = roundPrice((zoneLow + zoneHigh) / 2, refPrice);
  const slRaw =
    anchorSource === "MIRZA" &&
    Math.abs(mirza.stage2SafeStopLoss - entryAnchor) <= atr * 4 &&
    (wantBull ? mirza.stage2SafeStopLoss < entryAnchor : mirza.stage2SafeStopLoss > entryAnchor)
      ? mirza.stage2SafeStopLoss
      : anchorSource === "IFVG" &&
          activeIfvg &&
          Math.abs(activeIfvg.structuralSl - entryAnchor) <= atr * 4 &&
          (wantBull ? activeIfvg.structuralSl < entryAnchor : activeIfvg.structuralSl > entryAnchor)
        ? activeIfvg.structuralSl
        : anchorSource === "FVG" && structureLinkedFvgAlert
          ? wantBull
            ? structureLinkedFvgAlert.zoneLow - atr * 0.45
            : structureLinkedFvgAlert.zoneHigh + atr * 0.45
          : wantBull
            ? entryAnchor - atr * 1.35
            : entryAnchor + atr * 1.35;
  const invalidationLevel = roundPrice(slRaw, refPrice);
  const riskDist = Math.max(Math.abs(entryAnchor - invalidationLevel), refPrice * 0.002);

  const target1_5R = roundPrice(
    wantBull ? entryAnchor + riskDist * 1.5 : entryAnchor - riskDist * 1.5,
    refPrice
  );
  const target2R = roundPrice(
    wantBull ? entryAnchor + riskDist * 2.0 : entryAnchor - riskDist * 2.0,
    refPrice
  );
  const target3R = roundPrice(
    wantBull ? entryAnchor + riskDist * 3.0 : entryAnchor - riskDist * 3.0,
    refPrice
  );

  const invDirLabelEn = wantBull ? "below" : "above";
  const invDirLabelFa = wantBull ? "پایین‌تر از" : "بالاتر از";

  return {
    direction,
    tier,
    baseTierBeforeNews,
    downgradedByNews,
    score: adjustedScore,
    pillars,
    supportingFactorsEn,
    supportingFactorsFa,
    conflictsEn,
    conflictsFa,
    zoneLow,
    zoneHigh,
    invalidationLevel,
    invalidationConditionEn: `Closed ${tfLabel} candle ${invDirLabelEn} ${fmtUsdPrice(invalidationLevel)}`,
    invalidationConditionFa: `بسته شدن کندل ${tfLabel} ${invDirLabelFa} \u2066${fmtUsdPrice(invalidationLevel)}\u2069`,
    target1_5R,
    target2R,
    target3R,
    macroDivergence,
    blackout,
    structureLinkedFvgAlert,
    weekendGapRisk,
  };
}
