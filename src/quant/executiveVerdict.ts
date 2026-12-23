/**
 * Executive Verdict Synthesizer.
 *
 * Synthesizes all 5 pillars of Market Radar:
 * 1. Mirza 1H Order Block Engine (SMC)
 * 2. Structure-Linked IFVG V2 Scanner
 * 3. Walk-Forward ML & Deep Learning Residual MLP (experience-gated)
 * 4. Gold Macro, DXY/US10Y Divergence & USD News Blackout Filter
 * 5. Self-Learning Loss-Averse RL Policy (experience-gated)
 *
 * Strict policy:
 * - HOLD is reserved strictly for 3 external hazards: USD news blackout,
 *   Forex weekend closure, and stale/degraded data feed.
 * - Outside those 3 hazards, always emit a decisive directional verdict
 *   (STRONG, MODERATE, or LEAN BUY/SELL) with real Entry POI, SL, and R targets.
 * - Novice ML/RL models observe silently (0% authority, zero veto, zero drag).
 */

import type {
  AnalysisSnapshot,
  ConfluenceVerdict,
  Direction,
  GoldMacroSnapshot,
  RlPolicyAction,
} from "./types";

export type ExecutiveDecision = "BUY" | "SELL" | "HOLD";

export type ExecutiveStrength =
  | "STRONG_BUY"
  | "MODERATE_BUY"
  | "LEAN_BUY"
  | "STRONG_SELL"
  | "MODERATE_SELL"
  | "LEAN_SELL"
  | "HOLD_CHOP"
  | "HOLD_BLACKOUT"
  | "HOLD_CONFLICT"
  | "HOLD_UNCERTAIN";

export interface PillarConsensusItem {
  id: "MIRZA_OB" | "IFVG" | "ML_DL" | "MACRO_NEWS" | "RL_POLICY";
  nameEn: string;
  nameFa: string;
  state: "BULLISH" | "BEARISH" | "NEUTRAL" | "WARNING";
  scoreTextEn: string;
  scoreTextFa: string;
  detailEn: string;
  detailFa: string;
}

export interface ExecutiveVerdict {
  action: ExecutiveDecision;
  strength: ExecutiveStrength;
  badgeLabelEn: string;
  badgeLabelFa: string;
  headlineEn: string;
  headlineFa: string;
  summaryEn: string;
  summaryFa: string;
  confidenceScore: number; // 0 to 100
  recommendedRiskPct: number;
  sizeMultiplier: number;
  sizingTier: string;
  entryZoneText: string;
  invalidationText: string;
  targetsText: string;
  trailingStopText: string;
  trailingStopTextFa: string;
  pillarsConsensus: PillarConsensusItem[];
  topConditionToWatchEn: string;
  topConditionToWatchFa: string;
  numericLevels?: {
    entryAnchor: number;
    zoneLow: number;
    zoneHigh: number;
    invalidationLevel: number;
    target1_5R: number;
    target2R: number;
  };
}

function fmtUsd(v: number): string {
  const d = v >= 1000 ? 2 : v >= 10 ? 3 : 4;
  return `$${v.toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d })}`;
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

export function synthesizeExecutiveVerdict(params: {
  snapshot: AnalysisSnapshot;
  confluence: ConfluenceVerdict | null;
  macro: GoldMacroSnapshot | null;
}): ExecutiveVerdict {
  const { snapshot, confluence, macro } = params;
  const ml = snapshot.mlForecast;
  const rl = ml.reinforcementLearning;
  const exp = ml.experience;
  const isAiNovice = !exp || exp.tier === "NOVICE";
  const isAiExperienced = exp?.tier === "EXPERIENCED" || exp?.tier === "VETERAN";
  const bear = ml.bearishReversal;
  const mirza = snapshot.smcPlaybook.mirzaOb;
  const activeIfvg = snapshot.smcPlaybook.activeIfvgSignal;
  const blackout = confluence?.blackout;
  const isWeekend = confluence?.weekendGapRisk ?? false;
  const isDegraded = snapshot.hygiene.status !== "HEALTHY";
  const isLowLiqChop = snapshot.regime.lowLiqChop;
  const isLowRvol = snapshot.regime.rvol < 0.7;
  const maxPsi = snapshot.research.maxPsi;

  const currentPrice = snapshot.bars[snapshot.bars.length - 1]?.close ?? 3500;
  const atr =
    snapshot.indicators.atr14[snapshot.bars.length - 1] ?? Math.max(currentPrice * 0.005, 5);
  const tfLabel = snapshot.timeframe.toUpperCase();
  const confScore = confluence?.score ?? 42;
  const confDir = confluence?.direction ?? "NEUTRAL";
  const confTier = confluence?.tier ?? "NO_ALERT";
  const rlAction: RlPolicyAction = rl?.recommendedAction ?? "WAIT_PRESERVE";

  // Build 5-pillar consensus items (reflecting earned AI authority cleanly)
  const mirzaState: PillarConsensusItem["state"] =
    mirza.direction === "BULLISH" ? "BULLISH" : mirza.direction === "BEARISH" ? "BEARISH" : "NEUTRAL";
  const ifvgState: PillarConsensusItem["state"] =
    activeIfvg?.invertedDirection === "BULLISH"
      ? "BULLISH"
      : activeIfvg?.invertedDirection === "BEARISH"
        ? "BEARISH"
        : "NEUTRAL";

  const mlIsMarginal = !ml.skillValidated && ml.validationTier === "MARGINAL_EDGE";
  const mlEffectiveWeightPct =
    ml.effectiveVoteWeightPct ??
    (isAiNovice
      ? 0
      : ml.skillValidated
        ? (exp?.authorityPct ?? 0)
        : mlIsMarginal
          ? Math.round((exp?.authorityPct ?? 0) * 0.4)
          : 0);

  const mlState: PillarConsensusItem["state"] = isAiNovice
    ? "NEUTRAL"
    : !ml.skillValidated && !mlIsMarginal
      ? "NEUTRAL"
      : ml.bullishProbPct >= (mlIsMarginal ? 52 : 54)
        ? "BULLISH"
        : ml.bearishProbPct >= (mlIsMarginal ? 52 : 54)
          ? "BEARISH"
          : "NEUTRAL";

  const macroState: PillarConsensusItem["state"] = blackout?.inCautionWindow
    ? "WARNING"
    : macro?.overallBias === "SUPPORTIVE_GOLD"
      ? "BULLISH"
      : macro?.overallBias === "HEADWIND_BEARISH"
        ? "BEARISH"
        : "NEUTRAL";

  const rlState: PillarConsensusItem["state"] = isAiNovice
    ? "NEUTRAL"
    : rlAction === "STRONG_BULL" || rlAction === "CAUTIOUS_LONG"
      ? "BULLISH"
      : rlAction === "STRONG_BEAR" || rlAction === "CAUTIOUS_SHORT"
        ? "BEARISH"
        : "NEUTRAL";

  const rlLabelFa = isAiNovice
    ? "مشاهده‌گر (۰٪)"
    : rlAction === "STRONG_BULL"
      ? "خرید قوی"
      : rlAction === "CAUTIOUS_LONG"
        ? "خرید محتاط"
        : rlAction === "STRONG_BEAR"
          ? "فروش قوی"
          : rlAction === "CAUTIOUS_SHORT"
            ? "فروش محتاط"
            : "خنثی · بدون وتو";

  const pillarsConsensus: PillarConsensusItem[] = [
    {
      id: "MIRZA_OB",
      nameEn: "Mirza 1H OB",
      nameFa: "اوردربلاک ۱ ساعته میرزا",
      state: mirzaState,
      scoreTextEn: mirza.direction,
      scoreTextFa:
        mirza.direction === "BULLISH" ? "صعودی" : mirza.direction === "BEARISH" ? "نزولی" : "خنثی",
      detailEn: `${mirza.checklistSteps.filter((s) => s.passed).length}/4 checks · ${mirza.mode}`,
      detailFa: `${mirza.checklistSteps.filter((s) => s.passed).length} از ۴ شرط · ${mirza.mode}`,
    },
    {
      id: "IFVG",
      nameEn: "IFVG V2",
      nameFa: "اسکنر اینورس FVG",
      state: ifvgState,
      scoreTextEn: activeIfvg ? ifvgState : "NO SETUP",
      scoreTextFa:
        ifvgState === "BULLISH" ? "صعودی" : ifvgState === "BEARISH" ? "نزولی" : "بدون ریتست",
      detailEn: activeIfvg
        ? activeIfvg.retested
          ? "Retested & Validated"
          : "Awaiting Retest"
        : "No Active Retest",
      detailFa: activeIfvg
        ? activeIfvg.retested
          ? "ریتست و تایید شد"
          : "در انتظار ریتست"
        : "ناحیه فعال ندارد",
    },
    {
      id: "ML_DL",
      nameEn: "Deep ML Ensemble",
      nameFa: "هوش مصنوعی و یادگیری عمیق",
      state: mlState,
      scoreTextEn: isAiNovice
        ? "Observer (0%)"
        : ml.skillValidated
          ? `${ml.bullishProbPct}% Bull · ${mlEffectiveWeightPct}%`
          : mlIsMarginal
            ? `Soft Edge (${mlEffectiveWeightPct}%)`
            : "Unvalidated (0%)",
      scoreTextFa: isAiNovice
        ? "مشاهده‌گر (۰٪)"
        : ml.skillValidated
          ? `${ml.bullishProbPct}٪ صعودی · رای ${mlEffectiveWeightPct}٪`
          : mlIsMarginal
            ? `لبه نرم (${mlEffectiveWeightPct}٪)`
            : "عدم تایید (رای ۰٪)",
      detailEn: isAiNovice
        ? `${exp?.episodesLearned ?? 0} ep · Learning silently`
        : ml.skillValidated
          ? `${exp?.labelEn ?? "Active"} · OOS ${ml.oosAccuracyPct.toFixed(1)}%`
          : mlIsMarginal
            ? `Soft Advisory · OOS ${ml.oosAccuracyPct.toFixed(1)}% / Brier ${ml.oosBrierScore.toFixed(3)}`
            : `Paused · OOS ${ml.oosAccuracyPct.toFixed(1)}% / Brier ${ml.oosBrierScore.toFixed(3)}`,
      detailFa: isAiNovice
        ? `${exp?.episodesLearned ?? 0} اپیزود · در حال یادگیری`
        : ml.skillValidated
          ? `${exp?.labelFa ?? "فعال"} · دقت ${ml.oosAccuracyPct.toFixed(1)}٪`
          : mlIsMarginal
            ? `مشورتی نرم · دقت ${ml.oosAccuracyPct.toFixed(1)}٪ / Brier ${ml.oosBrierScore.toFixed(3)}`
            : `متوقف · Brier ${ml.oosBrierScore.toFixed(3)}`,
    },
    {
      id: "MACRO_NEWS",
      nameEn: "Macro & USD News",
      nameFa: "کلان، دلار و فیلتر خبر",
      state: macroState,
      scoreTextEn: blackout?.inCautionWindow
        ? "NEWS BLACKOUT"
        : macro?.overallBias === "SUPPORTIVE_GOLD"
          ? "SUPPORTIVE"
          : macro?.overallBias === "HEADWIND_BEARISH"
            ? "HEADWIND"
            : "NEUTRAL",
      scoreTextFa: blackout?.inCautionWindow
        ? "پنجره خبر مهم"
        : macro?.overallBias === "SUPPORTIVE_GOLD"
          ? "حامی طلا"
          : macro?.overallBias === "HEADWIND_BEARISH"
            ? "فشار نزولی"
            : "متعادل",
      detailEn: blackout?.inCautionWindow
        ? `Caution window (${blackout.minutesToEvent}m to event)`
        : "Clear of high-impact releases",
      detailFa: blackout?.inCautionWindow
        ? `پنجره احتیاط (${blackout.minutesToEvent} دقیقه تا خبر)`
        : "خارج از پنجره اخبار بحرانی",
    },
    {
      id: "RL_POLICY",
      nameEn: "Self-Learning RL",
      nameFa: "عامل یادگیری تقویتی RL",
      state: rlState,
      scoreTextEn: isAiNovice ? "Observer (0%)" : rlAction,
      scoreTextFa: rlLabelFa,
      detailEn: isAiNovice
        ? `Needs 150 ep to vote (${exp?.episodesLearned ?? 0}/150)`
        : rlAction === "WAIT_PRESERVE"
          ? `${exp?.labelEn ?? "Active"} · No hard veto`
          : `${exp?.labelEn ?? "Active"} · Size ${rl?.positionSizing?.sizeMultiplier.toFixed(2) ?? "0.50"}x`,
      detailFa: isAiNovice
        ? `نیاز به ۱۵۰ اپیزود (${exp?.episodesLearned ?? 0}/۱۵۰)`
        : rlAction === "WAIT_PRESERVE"
          ? `${exp?.labelFa ?? "فعال"} · بدون وتو`
          : `${exp?.labelFa ?? "فعال"} · حجم ${rl?.positionSizing?.sizeMultiplier.toFixed(2) ?? "0.50"}x`,
    },
  ];

  // 1. Strict External Hazards Only -> HOLD
  if (blackout?.inCautionWindow) {
    return {
      action: "HOLD",
      strength: "HOLD_BLACKOUT",
      badgeLabelEn: "HOLD · USD NEWS BLACKOUT",
      badgeLabelFa: "هولد و صبر (خبر مهم دلار)",
      headlineEn: "Stay in Cash: High-Impact USD Macro Release Imminent",
      headlineFa: "توقف موقت به دلیل نزدیکی به انتشار خبر با اهمیت بالای دلار",
      summaryEn: `An authoritative USD release is scheduled within ${blackout.minutesToEvent} minutes. Spreads widen sharply and whipsaws spike around the release. Stand aside until structure settles.`,
      summaryFa: `رویداد مهم اقتصادی دلار ظرف ${blackout.minutesToEvent} دقیقه آینده منتشر می‌شود. برای پرهیز از اسپرد بالا و نوسان لحظه‌ای، تا تثبیت ساختار پس از خبر صبر کنید.`,
      confidenceScore: Math.min(confScore, 40),
      recommendedRiskPct: 0.0,
      sizeMultiplier: 0.0,
      sizingTier: "NEWS_BLACKOUT",
      entryZoneText: "Post-News Wait",
      invalidationText: `${blackout.minutesToEvent ?? 0}m to USD`,
      targetsText: "Resume after release",
      trailingStopText: "OFF (News Blackout)",
      trailingStopTextFa: "غیرفعال (پنجره خبر)",
      pillarsConsensus,
      topConditionToWatchEn:
        "Wait 30–45 minutes after the release for a clean closed displacement candle.",
      topConditionToWatchFa:
        "۳۰ تا ۴۵ دقیقه پس از انتشار خبر صبر کنید تا ساختار جدید تثبیت شود.",
    };
  }

  if (isWeekend) {
    return {
      action: "HOLD",
      strength: "HOLD_CHOP",
      badgeLabelEn: "HOLD · WEEKEND CLOSED",
      badgeLabelFa: "هولد و صبر (تعطیلی آخر هفته)",
      headlineEn: "Market Closed: Stand Aside Over Weekend Gap Risk",
      headlineFa: "بازار اسپات طلا در تعطیلات آخر هفته بسته است",
      summaryEn:
        "Forex spot market is closed for the weekend. Avoid initiating exposure into Monday opening gap risk.",
      summaryFa:
        "بازار اسپات طلا در آخر هفته بسته است؛ به دلیل ریسک گپ بازگشایی دوشنبه، ورود جدید متوقف است.",
      confidenceScore: 25,
      recommendedRiskPct: 0.0,
      sizeMultiplier: 0.0,
      sizingTier: "WEEKEND_CLOSED",
      entryZoneText: "Market Closed",
      invalidationText: "Mon Open Gap",
      targetsText: "Resume Sun 22:00 UTC",
      trailingStopText: "OFF (Weekend)",
      trailingStopTextFa: "غیرفعال (آخر هفته)",
      pillarsConsensus,
      topConditionToWatchEn:
        "Wait for Sunday 22:00 UTC market open and initial Asian session liquidity build.",
      topConditionToWatchFa:
        "منتظر بازگشایی بازار و تثبیت نقدینگی اولیه در ابتدای هفته باشید.",
    };
  }

  if (isDegraded) {
    return {
      action: "HOLD",
      strength: "HOLD_UNCERTAIN",
      badgeLabelEn: "HOLD · FEED DEGRADED",
      badgeLabelFa: "هولد و صبر (کیفیت پایین داده)",
      headlineEn: "Unreliable Feed: Waiting for Clean Market Data",
      headlineFa: "کیفیت فید داده کاهش یافته — صبر تا برقراری کندل‌های سالم",
      summaryEn:
        "Data hygiene gate detected missing intervals or stale bars during open trading hours. New entries resume once clean bars arrive.",
      summaryFa:
        "گیت سلامت داده قطعی یا کندل‌های قدیمی را تشخیص داده است؛ پس از همگام‌سازی کامل فید، تصمیم نهایی به‌روزرسانی می‌شود.",
      confidenceScore: 25,
      recommendedRiskPct: 0.0,
      sizeMultiplier: 0.0,
      sizingTier: "DEGRADED_FEED",
      entryZoneText: "Syncing Feed",
      invalidationText: "Stale / Gaps",
      targetsText: "Awaiting clean bars",
      trailingStopText: "OFF (Feed Check)",
      trailingStopTextFa: "غیرفعال (بررسی فید)",
      pillarsConsensus,
      topConditionToWatchEn: "Verify live market data feed synchronization completes cleanly.",
      topConditionToWatchFa: "همگام‌سازی کامل فید زنده را بررسی کنید.",
    };
  }

  // 2. Always Emit a Decisive Directional Verdict (Strong / Moderate / Lean)
  const netPillarSum = (confluence?.pillars ?? []).reduce((sum, p) => sum + p.score, 0);
  const dominantDirection: Direction =
    confDir === "BULLISH"
      ? "BULLISH"
      : confDir === "BEARISH"
        ? "BEARISH"
        : netPillarSum > 0
          ? "BULLISH"
          : netPillarSum < 0
            ? "BEARISH"
            : activeIfvg
              ? activeIfvg.invertedDirection
              : mirza.active
                ? mirza.direction
                : snapshot.regime.current === "TRENDING_BEAR"
                  ? "BEARISH"
                  : "BULLISH";

  const isBull = dominantDirection === "BULLISH";
  const rlStrongOpposes =
    isAiExperienced &&
    ((isBull && rlAction === "STRONG_BEAR") || (!isBull && rlAction === "STRONG_BULL"));
  const bearWarningAgainstBull =
    isBull && isAiExperienced && bear.riskLevel === "HIGH_WARNING";

  const isStrong =
    confDir === dominantDirection &&
    confTier === "TIER_1_HIGH" &&
    confScore >= 68 &&
    !rlStrongOpposes &&
    !bearWarningAgainstBull;

  const isModerate =
    !isStrong &&
    confDir === dominantDirection &&
    (confTier === "TIER_1_HIGH" || confTier === "TIER_2_MODERATE" || confScore >= 46) &&
    !rlStrongOpposes;

  // Soft risk scaling (never hard-locks to 0.00x)
  let softNotesEn: string[] = [];
  let softNotesFa: string[] = [];
  let softScale = 1.0;

  if (isLowLiqChop) {
    softScale *= 0.72;
    softNotesEn.push("thin-liquidity chop");
    softNotesFa.push("نقدینگی پایین");
  }
  if (isLowRvol) {
    softScale *= 0.85;
    softNotesEn.push(`low RVOL (${snapshot.regime.rvol.toFixed(2)}x)`);
    softNotesFa.push(`حجم کم (${snapshot.regime.rvol.toFixed(2)}x)`);
  }
  if (maxPsi >= 0.25) {
    softScale *= 0.80;
    softNotesEn.push(`PSI drift (${maxPsi.toFixed(2)})`);
    softNotesFa.push(`تغییر توزیع PSI (${maxPsi.toFixed(2)})`);
  }
  if (isAiNovice) {
    softNotesEn.push(`AI observing (${exp?.episodesLearned ?? 0} ep · 0% veto)`);
    softNotesFa.push(`مدل AI مشاهده‌گر (${exp?.episodesLearned ?? 0} اپیزود · بدون وتو)`);
  }

  const rawRlMult =
    !isAiNovice && rl?.positionSizing?.sizeMultiplier && rl.positionSizing.sizeMultiplier > 0
      ? rl.positionSizing.sizeMultiplier
      : null;

  let sizeMultiplier: number;
  let recommendedRiskPct: number;
  let sizingTier: string;
  let strength: ExecutiveStrength;

  if (isStrong) {
    strength = isBull ? "STRONG_BUY" : "STRONG_SELL";
    sizeMultiplier = Number(clamp((rawRlMult ?? 1.0) * softScale, 0.7, 1.25).toFixed(2));
    recommendedRiskPct = Number(clamp(0.85 * sizeMultiplier, 0.55, 1.1).toFixed(2));
    sizingTier = "CONVICTION";
  } else if (isModerate) {
    strength = isBull ? "MODERATE_BUY" : "MODERATE_SELL";
    sizeMultiplier = Number(clamp((rawRlMult ?? 0.65) * softScale, 0.45, 0.75).toFixed(2));
    recommendedRiskPct = Number(clamp(0.65 * sizeMultiplier, 0.35, 0.6).toFixed(2));
    sizingTier = "MODERATE";
  } else {
    strength = isBull ? "LEAN_BUY" : "LEAN_SELL";
    sizeMultiplier = Number(clamp(0.40 * softScale, 0.25, 0.40).toFixed(2));
    recommendedRiskPct = Number(clamp(0.75 * sizeMultiplier, 0.20, 0.35).toFixed(2));
    sizingTier = "DEFENSIVE_LEAN";
  }

  // Real Entry POI, Invalidation SL, and R Targets (never placeholders)
  const zoneLow =
    confluence && Number.isFinite(confluence.zoneLow) && confluence.zoneLow > 0
      ? confluence.zoneLow
      : mirza.active && mirza.direction === dominantDirection
        ? mirza.poiLower
        : activeIfvg && activeIfvg.invertedDirection === dominantDirection
          ? activeIfvg.lower
          : currentPrice - atr * 0.4;
  const zoneHigh =
    confluence && Number.isFinite(confluence.zoneHigh) && confluence.zoneHigh > 0
      ? confluence.zoneHigh
      : mirza.active && mirza.direction === dominantDirection
        ? mirza.poiUpper
        : activeIfvg && activeIfvg.invertedDirection === dominantDirection
          ? activeIfvg.upper
          : currentPrice + atr * 0.4;
  const slLevel =
    confluence && Number.isFinite(confluence.invalidationLevel) && confluence.invalidationLevel > 0
      ? confluence.invalidationLevel
      : mirza.active && mirza.direction === dominantDirection
        ? mirza.stage2SafeStopLoss
        : activeIfvg && activeIfvg.invertedDirection === dominantDirection
          ? activeIfvg.structuralSl
          : isBull
            ? currentPrice - atr * 1.35
            : currentPrice + atr * 1.35;

  const entryAnchor = (zoneLow + zoneHigh) / 2;
  const riskDist = Math.max(Math.abs(entryAnchor - slLevel), currentPrice * 0.002);
  const t1 =
    confluence && Number.isFinite(confluence.target1_5R) && confluence.target1_5R > 0
      ? confluence.target1_5R
      : isBull
        ? entryAnchor + riskDist * 1.5
        : entryAnchor - riskDist * 1.5;
  const t2 =
    confluence && Number.isFinite(confluence.target2R) && confluence.target2R > 0
      ? confluence.target2R
      : isBull
        ? entryAnchor + riskDist * 2.0
        : entryAnchor - riskDist * 2.0;

  const bePrice = isBull ? entryAnchor + riskDist : entryAnchor - riskDist;
  const softSummaryEn = softNotesEn.length > 0 ? ` Soft filters: ${softNotesEn.join(", ")}.` : "";
  const softSummaryFa = softNotesFa.length > 0 ? ` تعدیل نرم: ${softNotesFa.join("، ")}.` : "";

  const displayConfidence = isStrong
    ? Math.max(confScore, 68)
    : isModerate
      ? Math.max(confScore, 48)
      : clamp(confScore, 34, 52);

  if (isBull) {
    return {
      action: "BUY",
      strength,
      badgeLabelEn: isStrong
        ? "STRONG BUY"
        : isModerate
          ? "CAUTIOUS BUY"
          : "LEAN BUY · DEFENSIVE",
      badgeLabelFa: isStrong
        ? "خرید قوی (STRONG BUY)"
        : isModerate
          ? "خرید محتاطانه (BUY)"
          : "سوگیری خرید · حجم کم",
      headlineEn: isStrong
        ? "High-Conviction Bullish Alignment Across Active Pillars"
        : isModerate
          ? "Moderate Bullish Edge: Scaled Long Entry at POI"
          : "Dominant Bullish Lean: Defensive Starter Sizing Only",
      headlineFa: isStrong
        ? "همگرایی قوی ارکان فعال: برتری واضح برای خرید"
        : isModerate
          ? "برتری متعادل صعودی: ورود پله‌ای در محدوده بهینه"
          : "سوگیری غالب به سمت خرید با حجم دفاعی و حد ابطال مشخص",
      summaryEn: isStrong
        ? `Structural pillars confirm upside continuation with ${sizeMultiplier.toFixed(2)}x sizing (${recommendedRiskPct}% risk). Focus entries inside ${fmtUsd(zoneLow)}–${fmtUsd(zoneHigh)} with closed-candle invalidation at ${fmtUsd(slLevel)}.${softSummaryEn}`
        : isModerate
          ? `Bullish structure leads active signals. Use stepped entry inside ${fmtUsd(zoneLow)}–${fmtUsd(zoneHigh)} at ${sizeMultiplier.toFixed(2)}x size (${recommendedRiskPct}% risk), invalidated strictly on a closed ${tfLabel} candle below ${fmtUsd(slLevel)}.${softSummaryEn}`
          : `Signals are mixed, yet bullish structure holds the dominant edge. Prefer defensive ${sizeMultiplier.toFixed(2)}x starter sizing (${recommendedRiskPct}% risk) at ${fmtUsd(zoneLow)}–${fmtUsd(zoneHigh)} with hard invalidation at ${fmtUsd(slLevel)}.${softSummaryEn}`,
      summaryFa: isStrong
        ? `ارکان فعال ساختار صعودی را با قوت تایید می‌کنند (حجم ${sizeMultiplier.toFixed(2)}x · ریسک ${recommendedRiskPct}٪). محدوده ورود ${fmtUsd(zoneLow)} تا ${fmtUsd(zoneHigh)} و حد ابطال قطعی ${fmtUsd(slLevel)}.${softSummaryFa}`
        : isModerate
          ? `کفه تحلیل‌ها به سمت خرید است. ورود پله‌ای در محدوده ${fmtUsd(zoneLow)} تا ${fmtUsd(zoneHigh)} با حجم ${sizeMultiplier.toFixed(2)}x (ریسک ${recommendedRiskPct}٪) و حد ابطال بسته شدن کندل ${tfLabel} زیر ${fmtUsd(slLevel)}.${softSummaryFa}`
          : `با وجود تضاد نسبی، سوگیری غالب به سمت خرید است. در صورت ورود، صرفاً حجم دفاعی ${sizeMultiplier.toFixed(2)}x (ریسک ${recommendedRiskPct}٪) در ${fmtUsd(zoneLow)} تا ${fmtUsd(zoneHigh)} با حد ابطال قطعی ${fmtUsd(slLevel)}.${softSummaryFa}`,
      confidenceScore: displayConfidence,
      recommendedRiskPct,
      sizeMultiplier,
      sizingTier,
      entryZoneText: `${fmtUsd(zoneLow)} – ${fmtUsd(zoneHigh)}`,
      invalidationText: `${fmtUsd(slLevel)}`,
      targetsText: `1.5R: ${fmtUsd(t1)} · 2R: ${fmtUsd(t2)}`,
      trailingStopText: `BE @ +1R (${fmtUsd(bePrice)}) · Trail @ +1.5R`,
      trailingStopTextFa: `قفل ورود در +1R (${fmtUsd(bePrice)}) · تریل در +1.5R`,
      pillarsConsensus,
      topConditionToWatchEn: `A closed ${tfLabel} candle below ${fmtUsd(slLevel)} invalidates this BUY bias immediately.`,
      topConditionToWatchFa: `بسته شدن کندل ${tfLabel} پایین‌تر از ${fmtUsd(slLevel)} این دیدگاه خرید را باطل می‌کند.`,
      numericLevels: {
        entryAnchor,
        zoneLow,
        zoneHigh,
        invalidationLevel: slLevel,
        target1_5R: t1,
        target2R: t2,
      },
    };
  }

  return {
    action: "SELL",
    strength,
    badgeLabelEn: isStrong
      ? "STRONG SELL"
      : isModerate
        ? "CAUTIOUS SELL"
        : "LEAN SELL · DEFENSIVE",
    badgeLabelFa: isStrong
      ? "فروش قوی (STRONG SELL)"
      : isModerate
        ? "فروش محتاطانه (SELL)"
        : "سوگیری فروش · حجم کم",
    headlineEn: isStrong
      ? "High-Conviction Bearish Alignment Across Active Pillars"
      : isModerate
        ? "Moderate Bearish Edge: Scaled Short Entry at POI"
        : "Dominant Bearish Lean: Defensive Starter Sizing Only",
    headlineFa: isStrong
      ? "همگرایی قوی ارکان فعال: برتری واضح برای فروش"
      : isModerate
        ? "برتری متعادل نزولی: ورود پله‌ای فروش در محدوده بهینه"
        : "سوگیری غالب به سمت فروش با حجم دفاعی و حد ابطال مشخص",
    summaryEn: isStrong
      ? `Structural pillars confirm downside continuation with ${sizeMultiplier.toFixed(2)}x sizing (${recommendedRiskPct}% risk). Focus short entries inside ${fmtUsd(zoneLow)}–${fmtUsd(zoneHigh)} with closed-candle invalidation at ${fmtUsd(slLevel)}.${softSummaryEn}`
      : isModerate
        ? `Bearish structure leads active signals. Use stepped short entry inside ${fmtUsd(zoneLow)}–${fmtUsd(zoneHigh)} at ${sizeMultiplier.toFixed(2)}x size (${recommendedRiskPct}% risk), invalidated strictly on a closed ${tfLabel} candle above ${fmtUsd(slLevel)}.${softSummaryEn}`
        : `Signals are mixed, yet bearish structure holds the dominant edge. Prefer defensive ${sizeMultiplier.toFixed(2)}x starter sizing (${recommendedRiskPct}% risk) at ${fmtUsd(zoneLow)}–${fmtUsd(zoneHigh)} with hard invalidation at ${fmtUsd(slLevel)}.${softSummaryEn}`,
    summaryFa: isStrong
      ? `ارکان فعال ساختار نزولی را با قوت تایید می‌کنند (حجم ${sizeMultiplier.toFixed(2)}x · ریسک ${recommendedRiskPct}٪). محدوده ورود فروش ${fmtUsd(zoneLow)} تا ${fmtUsd(zoneHigh)} و حد ابطال قطعی ${fmtUsd(slLevel)}.${softSummaryFa}`
      : isModerate
        ? `کفه تحلیل‌ها به سمت فروش است. ورود پله‌ای فروش در محدوده ${fmtUsd(zoneLow)} تا ${fmtUsd(zoneHigh)} با حجم ${sizeMultiplier.toFixed(2)}x (ریسک ${recommendedRiskPct}٪) و حد ابطال بسته شدن کندل ${tfLabel} بالای ${fmtUsd(slLevel)}.${softSummaryFa}`
        : `با وجود تضاد نسبی، سوگیری غالب به سمت فروش است. در صورت ورود، صرفاً حجم دفاعی ${sizeMultiplier.toFixed(2)}x (ریسک ${recommendedRiskPct}٪) در ${fmtUsd(zoneLow)} تا ${fmtUsd(zoneHigh)} با حد ابطال قطعی ${fmtUsd(slLevel)}.${softSummaryFa}`,
    confidenceScore: displayConfidence,
    recommendedRiskPct,
    sizeMultiplier,
    sizingTier,
    entryZoneText: `${fmtUsd(zoneLow)} – ${fmtUsd(zoneHigh)}`,
    invalidationText: `${fmtUsd(slLevel)}`,
    targetsText: `1.5R: ${fmtUsd(t1)} · 2R: ${fmtUsd(t2)}`,
    trailingStopText: `BE @ +1R (${fmtUsd(bePrice)}) · Trail @ +1.5R`,
    trailingStopTextFa: `قفل ورود در +1R (${fmtUsd(bePrice)}) · تریل در +1.5R`,
    pillarsConsensus,
    topConditionToWatchEn: `A closed ${tfLabel} candle above ${fmtUsd(slLevel)} invalidates this SELL bias immediately.`,
    topConditionToWatchFa: `بسته شدن کندل ${tfLabel} بالاتر از ${fmtUsd(slLevel)} این دیدگاه فروش را باطل می‌کند.`,
    numericLevels: {
      entryAnchor,
      zoneLow,
      zoneHigh,
      invalidationLevel: slLevel,
      target1_5R: t1,
      target2R: t2,
    },
  };
}
