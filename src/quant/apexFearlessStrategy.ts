/**
 * Apex Fearless Alpha — Hybrid Smart Money + Deep Neural Strategy & Pattern Mistake-Memory Engine.
 *
 * Strictly Causal & Real-Market Only:
 * - Fuses Pure 3-Candle FVG, Mirza Order Block + Liquidity Grab sweeps, and live Deep Neural Brain
 *   action/Q-value outputs into a fearless, high-conviction scoring engine.
 * - Dynamic Smart Aggressive Risk: 3.0%–5.0% risk per trade & up to 5.0x leverage, mathematically
 *   guarded so structural Stop-Loss ALWAYS triggers strictly before Liquidation Price.
 * - Pattern-Based Mistake-Memory Ledger: indexes outcomes by (Symbol|Side|Setup|Session|Regime),
 *   immediately escalating losing setups to CAUTION -> BLOCKED so identical mistakes are never
 *   repeated, while promoting proven setups to unlock maximum conviction sizing.
 */

import type { NeuralForwardOutput } from "./arenaNeuralNet";
import type {
  ApexFearlessTelemetry,
  ApexSetupTag,
  ArenaSessionName,
  ArenaTradeSide,
  MistakeMemoryEntry,
  MistakePatternStatus,
} from "./arenaTypes";
import { evaluatePureFvgStrategy } from "./fvgBotStrategy";
import { DEFAULT_MIRZA_BOT_CONFIG, scanMirzaOrderBlocks } from "./mirzaBotStrategy";
import type { MarketRegime, OhlcBar } from "./types";

export const MAX_MISTAKE_MEMORY_ENTRIES = 48;

function clamp(v: number, min: number, max: number): number {
  if (!Number.isFinite(v)) return min;
  return v < min ? min : v > max ? max : v;
}

function round2(v: number): number {
  return Math.round((Number.isFinite(v) ? v : 0) * 100) / 100;
}

export function buildMistakePatternKey(params: {
  symbol: string;
  side: ArenaTradeSide;
  setupTag: ApexSetupTag;
  session: ArenaSessionName;
  regime: MarketRegime;
}): string {
  return `${params.symbol.toUpperCase()}|${params.side}|${params.setupTag}|${params.session}|${params.regime}`;
}

export interface MistakeMemoryGuardResult {
  decision: ApexFearlessTelemetry["memoryDecision"];
  entry: MistakeMemoryEntry | null;
  riskMultiplier: number;
  leverageBonus: number;
  minConvictionBoost: number;
  reasonEn: string;
  reasonFa: string;
}

/**
 * Evaluates whether a candidate setup pattern is allowed, boosted (PROVEN),
 * downgraded (CAUTION), or hard-blocked (BLOCKED) based on past real-market outcomes.
 */
export function evaluateMistakeMemoryGuard(params: {
  ledger: MistakeMemoryEntry[];
  patternKey: string;
  currentBarTime: number;
}): MistakeMemoryGuardResult {
  const { ledger, patternKey, currentBarTime } = params;
  const entry = ledger.find((e) => e.key === patternKey) ?? null;

  if (!entry) {
    return {
      decision: "ALLOWED",
      entry: null,
      riskMultiplier: 1.0,
      leverageBonus: 0,
      minConvictionBoost: 0,
      reasonEn: "New pattern fingerprint — fearless entry cleared.",
      reasonFa: "الگوی تازه — مجوز ورود بی‌باک صادر شد.",
    };
  }

  if (entry.status === "BLOCKED") {
    return {
      decision: "BLOCKED_MISTAKE",
      entry,
      riskMultiplier: 0,
      leverageBonus: 0,
      minConvictionBoost: 100,
      reasonEn: `Blocked by Mistake Memory (${entry.losses}L/${entry.wins}W, ${entry.netR.toFixed(2)}R) — refusing to repeat losing setup.`,
      reasonFa: `مسدود توسط حافظه اشتباهات (${entry.losses} ضرر / ${entry.wins} سود، ${entry.netR.toFixed(2)}R) — تکرار خطا ممنوع.`,
    };
  }

  if (entry.status === "CAUTION") {
    // Respect short cooldown right after a fresh loss before even retrying at half size
    if (entry.cooldownUntilBarTime > currentBarTime) {
      return {
        decision: "BLOCKED_MISTAKE",
        entry,
        riskMultiplier: 0,
        leverageBonus: 0,
        minConvictionBoost: 100,
        reasonEn: `Mistake-Memory cooldown active after recent loss (${entry.netR.toFixed(2)}R) — skipping repeat.`,
        reasonFa: `حافظه اشتباهات پس از ضرر اخیر در حالت استراحت است (${entry.netR.toFixed(2)}R) — ورود مسدود شد.`,
      };
    }
    return {
      decision: "CAUTION_HALF_SIZE",
      entry,
      riskMultiplier: 0.65,
      leverageBonus: -0.8,
      minConvictionBoost: 14,
      reasonEn: `Caution pattern (${entry.losses}L/${entry.wins}W) — requires higher conviction & trimmed risk.`,
      reasonFa: `الگوی احتیاطی (${entry.losses} ضرر / ${entry.wins} سود) — نیازمند تایید بالاتر و کاهش ریسک.`,
    };
  }

  if (entry.status === "PROVEN") {
    return {
      decision: "BOOSTED_PROVEN",
      entry,
      riskMultiplier: 1.18,
      leverageBonus: 0.6,
      minConvictionBoost: -4,
      reasonEn: `Proven winning pattern (${entry.wins}W/${entry.losses}L, +${entry.netR.toFixed(2)}R) — pressing maximum fearless sizing.`,
      reasonFa: `الگوی اثبات‌شده سودده (${entry.wins} سود / ${entry.losses} ضرر، +${entry.netR.toFixed(2)}R) — فعال‌سازی حداکثر قدرت ورود.`,
    };
  }

  return {
    decision: "ALLOWED",
    entry,
    riskMultiplier: 1.0,
    leverageBonus: 0,
    minConvictionBoost: 0,
    reasonEn: `Neutral pattern history (${entry.wins}W/${entry.losses}L) — cleared.`,
    reasonFa: `سابقه متعادل الگو (${entry.wins} سود / ${entry.losses} ضرر) — مجاز.`,
  };
}

/**
 * Records a closed trade's outcome into the bounded Mistake-Memory Ledger.
 * - First real loss (-0.45R or worse) -> CAUTION + 4-bar cooldown.
 * - Severe loss (<= -1.25R), liquidation, 2+ consecutive losses, or >=2 losses with netR <= -1.6R -> BLOCKED.
 * - Strong wins (+0.8R or cumulative netR >= +1.2R with >=60% win rate) -> PROVEN.
 */
export function recordMistakeMemoryOutcome(params: {
  ledger: MistakeMemoryEntry[];
  symbol: string;
  side: ArenaTradeSide;
  setupTag: ApexSetupTag;
  session: ArenaSessionName;
  regime: MarketRegime;
  realizedR: number;
  wasLiquidated: boolean;
  closedBarTime: number;
  barIntervalSec: number;
  nowIso: string;
}): MistakeMemoryEntry[] {
  const {
    ledger,
    symbol,
    side,
    setupTag,
    session,
    regime,
    realizedR,
    wasLiquidated,
    closedBarTime,
    barIntervalSec,
    nowIso,
  } = params;

  const key = buildMistakePatternKey({ symbol, side, setupTag, session, regime });
  const next = ledger.map((e) => ({ ...e }));
  let item = next.find((e) => e.key === key);

  if (!item) {
    item = {
      key,
      symbol: symbol.toUpperCase(),
      side,
      setupTag,
      session,
      regime,
      trades: 0,
      wins: 0,
      losses: 0,
      consecutiveLosses: 0,
      netR: 0,
      status: "NEUTRAL",
      cooldownUntilBarTime: 0,
      blockedCount: 0,
      lastUpdatedUtc: nowIso,
    };
    next.unshift(item);
  }

  item.trades += 1;
  item.netR = round2(item.netR + realizedR);
  item.lastUpdatedUtc = nowIso;

  const isWin = realizedR > 0.05;
  const isMeaningfulLoss = realizedR <= -0.45 || wasLiquidated;

  if (isWin) {
    item.wins += 1;
    item.consecutiveLosses = 0;
    item.cooldownUntilBarTime = 0;
  } else {
    item.losses += 1;
    item.consecutiveLosses += 1;
  }

  // Classify pattern status strictly to guarantee mistakes are never repeated
  let nextStatus: MistakePatternStatus = item.status;
  const winRate = item.trades > 0 ? item.wins / item.trades : 0;

  if (
    wasLiquidated ||
    item.consecutiveLosses >= 2 ||
    realizedR <= -1.25 ||
    (item.losses >= 2 && item.netR <= -1.6)
  ) {
    nextStatus = "BLOCKED";
    item.cooldownUntilBarTime = closedBarTime + Math.max(3600, barIntervalSec * 24);
  } else if (isMeaningfulLoss) {
    nextStatus = "CAUTION";
    item.cooldownUntilBarTime = closedBarTime + Math.max(1800, barIntervalSec * 4);
  } else if (item.wins >= 2 && item.netR >= 1.2 && winRate >= 0.6) {
    nextStatus = "PROVEN";
  } else if (isWin && item.netR > 0 && item.status === "CAUTION") {
    nextStatus = "NEUTRAL";
  } else if (item.status !== "BLOCKED") {
    nextStatus = "NEUTRAL";
  }

  item.status = nextStatus;

  // Enforce strict bounded storage cap (<= 48 entries per profile):
  // Preserve BLOCKED and PROVEN entries first, pruning oldest NEUTRAL/CAUTION entries.
  if (next.length > MAX_MISTAKE_MEMORY_ENTRIES) {
    const priorityRank = (s: MistakePatternStatus): number =>
      s === "BLOCKED" ? 3 : s === "PROVEN" ? 2 : s === "CAUTION" ? 1 : 0;
    next.sort((a, b) => {
      const pr = priorityRank(b.status) - priorityRank(a.status);
      if (pr !== 0) return pr;
      return b.lastUpdatedUtc.localeCompare(a.lastUpdatedUtc);
    });
    next.length = MAX_MISTAKE_MEMORY_ENTRIES;
  }

  return next;
}

export interface ApexFearlessEvalInput {
  symbol: string;
  bars: OhlcBar[];
  atr: number;
  session: ArenaSessionName;
  regime: MarketRegime;
  equityUsd: number;
  circuitBreaker: "NORMAL" | "HALF_SIZE" | "DEFENSIVE" | "BANKRUPT";
  brainOut: NeuralForwardOutput;
  ledger: MistakeMemoryEntry[];
  mistakesPreventedTotal: number;
  openPosition?: {
    side: ArenaTradeSide;
    entryPrice: number;
    stopPrice: number;
    initialStopPrice: number;
    unrealizedR: number;
    maxFavorableR: number;
    partialTaken: boolean;
  } | null;
}

export interface ApexFearlessEvalResult {
  action: "LONG" | "SHORT" | "HOLD" | "CLOSE" | "TRAIL_PARTIAL";
  side: ArenaTradeSide | null;
  setupTag: ApexSetupTag | "SCANNING";
  patternKey: string | null;
  convictionScorePct: number;
  riskPct: number;
  leverage: number;
  stopPrice: number | null;
  takeProfitPrice: number | null;
  riskRewardRatio: number | null;
  blockedByMistakeMemory: boolean;
  blockedPatternKey: string | null;
  telemetry: ApexFearlessTelemetry;
}

/**
 * Evaluates Apex Fearless Alpha on real closed OHLCV bars:
 * 1) Runs causal FVG + Mirza OB/Liquidity Grab + Deep Neural Brain fusion
 * 2) Guards candidate setups through Mistake-Memory Ledger
 * 3) Computes smart aggressive 3%-5% risk and liquidation-safe leverage up to 5x
 */
export function evaluateApexFearlessStrategy(input: ApexFearlessEvalInput): ApexFearlessEvalResult {
  const {
    symbol,
    bars,
    atr,
    session,
    regime,
    equityUsd,
    circuitBreaker,
    brainOut,
    ledger,
    mistakesPreventedTotal,
    openPosition,
  } = input;

  const lastBar = bars[bars.length - 1];
  const blockedPatternsCount = ledger.filter((e) => e.status === "BLOCKED").length;
  const provenPatternsCount = ledger.filter((e) => e.status === "PROVEN").length;

  // 1. Causal 3-Candle FVG signal
  const fvgEval = evaluatePureFvgStrategy({
    bars,
    openPosition: openPosition
      ? {
          side: openPosition.side,
          entryPrice: openPosition.entryPrice,
          stopPrice: openPosition.stopPrice,
          unrealizedR: openPosition.unrealizedR,
          partialTaken: openPosition.partialTaken,
        }
      : null,
  });
  const fvgDir: "LONG" | "SHORT" | "NONE" =
    fvgEval.action === "LONG"
      ? "LONG"
      : fvgEval.action === "SHORT"
        ? "SHORT"
        : fvgEval.telemetry.tappedZone
          ? fvgEval.telemetry.tappedZone.direction === "BULLISH"
            ? "LONG"
            : "SHORT"
          : "NONE";

  // 2. Causal Mirza Order Block + Liquidity Grab signal
  const mirzaCfg = { ...DEFAULT_MIRZA_BOT_CONFIG, accountBalanceUsd: Math.max(100, equityUsd) };
  const mirzaZones = scanMirzaOrderBlocks(bars, mirzaCfg);
  const readyObs = mirzaZones.filter((z) => z.lifecycle === "READY");
  const tappedOb =
    readyObs.find((z) => lastBar.low <= z.top && lastBar.high >= z.bottom) ??
    readyObs.find((z) => {
      const prox = atr * 0.45;
      return lastBar.low <= z.top + prox && lastBar.high >= z.bottom - prox;
    }) ??
    null;
  const recentSweep = mirzaZones.some(
    (z) => (z.idmSwept || z.mode === "X_CHOCH_SWEEP") && bars.length - 1 - z.obIndex <= 32
  );
  const obDir: "LONG" | "SHORT" | "NONE" = tappedOb
    ? tappedOb.direction === "BULLISH"
      ? "LONG"
      : "SHORT"
    : "NONE";

  // 3. Live Deep Neural Brain directional probability & Q-value bias
  const pLong = (brainOut.actionProbs[1] ?? 0) + (brainOut.actionProbs[2] ?? 0);
  const pShort = (brainOut.actionProbs[3] ?? 0) + (brainOut.actionProbs[4] ?? 0);
  const qLong = Math.max(brainOut.qMin[1] ?? -1, brainOut.qMin[2] ?? -1);
  const qShort = Math.max(brainOut.qMin[3] ?? -1, brainOut.qMin[4] ?? -1);
  const neuralEdgeLong = pLong - pShort + clamp((qLong - qShort) * 0.12, -0.2, 0.2);
  const neuralEdgeShort = -neuralEdgeLong;

  const neuralBias: "LONG" | "SHORT" | "NEUTRAL" =
    neuralEdgeLong > 0.08 ? "LONG" : neuralEdgeShort > 0.08 ? "SHORT" : "NEUTRAL";
  const neuralConfPct = round2(clamp(Math.max(pLong, pShort) * 100, 0, 100));

  // 4. Manage existing open position first (breakeven, +1.5R partial, aggressive runner trail, opposing SMC flip)
  if (openPosition) {
    const oppSide: ArenaTradeSide = openPosition.side === "LONG" ? "SHORT" : "LONG";
    const strongOpposingSmc = fvgDir === oppSide && obDir === oppSide;
    const fvgInvalidated = fvgEval.action === "CLOSE" && openPosition.unrealizedR <= -0.35;

    if (strongOpposingSmc || fvgInvalidated) {
      return {
        action: "CLOSE",
        side: openPosition.side,
        setupTag: "SCANNING",
        patternKey: null,
        convictionScorePct: 82,
        riskPct: 0,
        leverage: 1,
        stopPrice: null,
        takeProfitPrice: null,
        riskRewardRatio: null,
        blockedByMistakeMemory: false,
        blockedPatternKey: null,
        telemetry: {
          setupTag: "SCANNING",
          convictionScorePct: 82,
          fvgSignal: fvgDir,
          obGrabSignal: obDir,
          liquiditySweepDetected: recentSweep,
          neuralBias,
          neuralConfidencePct: neuralConfPct,
          activeRiskPct: 0,
          activeLeverage: 1,
          memoryDecision: "ALLOWED",
          matchedPatternKey: null,
          blockedPatternsCount,
          provenPatternsCount,
          mistakesPreventedTotal,
          reasonEn: strongOpposingSmc
            ? `Opposing FVG+OB confluence (${oppSide}) triggered sharp tactical exit.`
            : "FVG structure invalidated — cutting position decisively.",
          reasonFa: strongOpposingSmc
            ? `تلاقی معکوس FVG و اردربلاک (${oppSide}) — خروج هوشمند و سریع.`
            : "ساختار FVG باطل شد — خروج قاطع برای حفظ سرمایه.",
        },
      };
    }

    const riskDist = Math.max(Math.abs(openPosition.entryPrice - openPosition.initialStopPrice), atr * 0.5);
    if (!openPosition.partialTaken && openPosition.unrealizedR >= 1.5) {
      const lockSl =
        openPosition.side === "LONG"
          ? openPosition.entryPrice + riskDist * 0.45
          : openPosition.entryPrice - riskDist * 0.45;
      return {
        action: "TRAIL_PARTIAL",
        side: openPosition.side,
        setupTag: "SCANNING",
        patternKey: null,
        convictionScorePct: 88,
        riskPct: 0,
        leverage: 1,
        stopPrice: lockSl,
        takeProfitPrice: null,
        riskRewardRatio: null,
        blockedByMistakeMemory: false,
        blockedPatternKey: null,
        telemetry: {
          setupTag: "SCANNING",
          convictionScorePct: 88,
          fvgSignal: fvgDir,
          obGrabSignal: obDir,
          liquiditySweepDetected: recentSweep,
          neuralBias,
          neuralConfidencePct: neuralConfPct,
          activeRiskPct: 0,
          activeLeverage: 1,
          memoryDecision: "ALLOWED",
          matchedPatternKey: null,
          blockedPatternsCount,
          provenPatternsCount,
          mistakesPreventedTotal,
          reasonEn: `Hit +${openPosition.unrealizedR.toFixed(2)}R (tp1.5) — booking 40% partial & locking stop at +0.45R.`,
          reasonFa: `رسیدن به +${openPosition.unrealizedR.toFixed(2)}R (tp1.5) — سیو سود ۴۰٪ و انتقال استاپ به سود.`,
        },
      };
    }

    // Dynamic breakeven & trailing upgrade without closing
    let updatedTrailSl: number | null = null;
    if (openPosition.unrealizedR >= 1.0 && openPosition.maxFavorableR >= 1.0) {
      const trailR = openPosition.maxFavorableR >= 2.2 ? openPosition.maxFavorableR - 0.85 : 0.08;
      const candSl =
        openPosition.side === "LONG"
          ? openPosition.entryPrice + riskDist * trailR
          : openPosition.entryPrice - riskDist * trailR;
      if (
        (openPosition.side === "LONG" && candSl > openPosition.stopPrice) ||
        (openPosition.side === "SHORT" && candSl < openPosition.stopPrice)
      ) {
        updatedTrailSl = candSl;
      }
    }

    return {
      action: "HOLD",
      side: openPosition.side,
      setupTag: "SCANNING",
      patternKey: null,
      convictionScorePct: round2(clamp(55 + openPosition.unrealizedR * 12, 20, 96)),
      riskPct: 0,
      leverage: 1,
      stopPrice: updatedTrailSl,
      takeProfitPrice: null,
      riskRewardRatio: null,
      blockedByMistakeMemory: false,
      blockedPatternKey: null,
      telemetry: {
        setupTag: "SCANNING",
        convictionScorePct: round2(clamp(55 + openPosition.unrealizedR * 12, 20, 96)),
        fvgSignal: fvgDir,
        obGrabSignal: obDir,
        liquiditySweepDetected: recentSweep,
        neuralBias,
        neuralConfidencePct: neuralConfPct,
        activeRiskPct: 0,
        activeLeverage: 1,
        memoryDecision: "ALLOWED",
        matchedPatternKey: null,
        blockedPatternsCount,
        provenPatternsCount,
        mistakesPreventedTotal,
        reasonEn: updatedTrailSl
          ? `Riding open ${openPosition.side} (+${openPosition.unrealizedR.toFixed(2)}R) — trailing stop ratcheted.`
          : `Holding fearless ${openPosition.side} (${openPosition.unrealizedR >= 0 ? "+" : ""}${openPosition.unrealizedR.toFixed(2)}R).`,
        reasonFa: updatedTrailSl
          ? `همراهی روند ${openPosition.side} (+${openPosition.unrealizedR.toFixed(2)}R) — تریلینگ استاپ ارتقا یافت.`
          : `نگهداری پوزیشن ${openPosition.side} (${openPosition.unrealizedR >= 0 ? "+" : ""}${openPosition.unrealizedR.toFixed(2)}R).`,
      },
    };
  }

  // 5. Flat: Compute fearless directional confluence scores (Bull vs Bear)
  const bodyRatio = lastBar.high > lastBar.low ? (lastBar.close - lastBar.open) / (lastBar.high - lastBar.low) : 0;
  const bullMomentum = bodyRatio > 0.3 ? 10 : 0;
  const bearMomentum = bodyRatio < -0.3 ? 10 : 0;
  const sweepBonus = recentSweep ? 10 : 0;

  let bullScore = 0;
  if (fvgDir === "LONG") bullScore += fvgEval.action === "LONG" ? 38 : 26;
  if (obDir === "LONG") bullScore += tappedOb?.idmSwept || tappedOb?.mode === "X_CHOCH_SWEEP" ? 40 : 32;
  if (neuralBias === "LONG") bullScore += Math.round(clamp(16 + neuralEdgeLong * 35, 16, 30));
  if (bullScore > 0) bullScore += bullMomentum + (obDir === "LONG" || fvgDir === "LONG" ? sweepBonus : 0);

  let bearScore = 0;
  if (fvgDir === "SHORT") bearScore += fvgEval.action === "SHORT" ? 38 : 26;
  if (obDir === "SHORT") bearScore += tappedOb?.idmSwept || tappedOb?.mode === "X_CHOCH_SWEEP" ? 40 : 32;
  if (neuralBias === "SHORT") bearScore += Math.round(clamp(16 + neuralEdgeShort * 35, 16, 30));
  if (bearScore > 0) bearScore += bearMomentum + (obDir === "SHORT" || fvgDir === "SHORT" ? sweepBonus : 0);

  const chosenSide: ArenaTradeSide | null =
    bullScore >= bearScore && bullScore >= 46
      ? "LONG"
      : bearScore > bullScore && bearScore >= 46
        ? "SHORT"
        : null;

  if (!chosenSide) {
    const maxScore = Math.max(bullScore, bearScore);
    return {
      action: "HOLD",
      side: null,
      setupTag: "SCANNING",
      patternKey: null,
      convictionScorePct: clamp(maxScore, 0, 100),
      riskPct: 0,
      leverage: 1,
      stopPrice: null,
      takeProfitPrice: null,
      riskRewardRatio: null,
      blockedByMistakeMemory: false,
      blockedPatternKey: null,
      telemetry: {
        setupTag: "SCANNING",
        convictionScorePct: clamp(maxScore, 0, 100),
        fvgSignal: fvgDir,
        obGrabSignal: obDir,
        liquiditySweepDetected: recentSweep,
        neuralBias,
        neuralConfidencePct: neuralConfPct,
        activeRiskPct: 0,
        activeLeverage: 1,
        memoryDecision: "ALLOWED",
        matchedPatternKey: null,
        blockedPatternsCount,
        provenPatternsCount,
        mistakesPreventedTotal,
        reasonEn: `Scanning ${symbol} (${regime}/${session}) for FVG, Liquidity Grab, OB, or Neural strike (conviction ${maxScore}%).`,
        reasonFa: `پایش ${symbol} (${regime}) در انتظار تلاقی FVG، گرب نقدینگی، اردربلاک یا ضربه عصبی (امتیاز ${maxScore}٪).`,
      },
    };
  }

  const rawConviction = clamp(chosenSide === "LONG" ? bullScore : bearScore, 0, 100);
  const hasFvg = fvgDir === chosenSide;
  const hasOb = obDir === chosenSide;
  const hasNeural = neuralBias === chosenSide;

  const setupTag: ApexSetupTag =
    hasFvg && hasOb
      ? "FVG_OB_SWEEP"
      : hasFvg && hasNeural
        ? "FVG_NEURAL"
        : hasFvg
          ? "FVG_RETEST"
          : hasOb
            ? "OB_GRAB"
            : "NEURAL_STRIKE";

  // 6. Check Mistake-Memory Guard — NEVER repeat losing (Symbol|Side|Setup|Session|Regime) patterns!
  const patternKey = buildMistakePatternKey({
    symbol,
    side: chosenSide,
    setupTag,
    session,
    regime,
  });

  const guard = evaluateMistakeMemoryGuard({
    ledger,
    patternKey,
    currentBarTime: lastBar.time,
  });

  if (guard.decision === "BLOCKED_MISTAKE") {
    return {
      action: "HOLD",
      side: null,
      setupTag,
      patternKey,
      convictionScorePct: rawConviction,
      riskPct: 0,
      leverage: 1,
      stopPrice: null,
      takeProfitPrice: null,
      riskRewardRatio: null,
      blockedByMistakeMemory: true,
      blockedPatternKey: patternKey,
      telemetry: {
        setupTag,
        convictionScorePct: rawConviction,
        fvgSignal: fvgDir,
        obGrabSignal: obDir,
        liquiditySweepDetected: recentSweep,
        neuralBias,
        neuralConfidencePct: neuralConfPct,
        activeRiskPct: 0,
        activeLeverage: 1,
        memoryDecision: "BLOCKED_MISTAKE",
        matchedPatternKey: patternKey,
        blockedPatternsCount,
        provenPatternsCount,
        mistakesPreventedTotal: mistakesPreventedTotal + 1,
        reasonEn: guard.reasonEn,
        reasonFa: guard.reasonFa,
      },
    };
  }

  // Under CAUTION, require strictly stronger conviction before re-entering that pattern
  const minRequired = 46 + guard.minConvictionBoost;
  if (rawConviction < minRequired) {
    return {
      action: "HOLD",
      side: null,
      setupTag,
      patternKey,
      convictionScorePct: rawConviction,
      riskPct: 0,
      leverage: 1,
      stopPrice: null,
      takeProfitPrice: null,
      riskRewardRatio: null,
      blockedByMistakeMemory: true,
      blockedPatternKey: patternKey,
      telemetry: {
        setupTag,
        convictionScorePct: rawConviction,
        fvgSignal: fvgDir,
        obGrabSignal: obDir,
        liquiditySweepDetected: recentSweep,
        neuralBias,
        neuralConfidencePct: neuralConfPct,
        activeRiskPct: 0,
        activeLeverage: 1,
        memoryDecision: "CAUTION_HALF_SIZE",
        matchedPatternKey: patternKey,
        blockedPatternsCount,
        provenPatternsCount,
        mistakesPreventedTotal: mistakesPreventedTotal + 1,
        reasonEn: `Skipped ${setupTag} under CAUTION (${rawConviction}% < ${minRequired}% required).`,
        reasonFa: `ورود ${setupTag} به دلیل وضعیت احتیاطی رد شد (${rawConviction}٪ کمتر از ${minRequired}٪).`,
      },
    };
  }

  // 7. Compute Structural Stop-Loss & Asymmetric Take-Profit (minimum 2.2R, up to 3.4R on A+ sweeps)
  const entryRef = lastBar.close;
  let structuralStop: number | null = null;
  if (hasOb && tappedOb) {
    structuralStop = tappedOb.stopPrice;
  } else if (hasFvg && fvgEval.stopPrice !== null) {
    structuralStop = fvgEval.stopPrice;
  }

  const minSlDist = Math.max(atr * 0.85, entryRef * 0.0028);
  const maxSlDist = Math.max(atr * 2.4, entryRef * 0.025);
  let slDist =
    structuralStop !== null
      ? clamp(Math.abs(entryRef - structuralStop), minSlDist, maxSlDist)
      : clamp(atr * 1.25, minSlDist, maxSlDist);

  // Ensure stop direction is valid relative to entryRef
  const stopPrice = chosenSide === "LONG" ? entryRef - slDist : entryRef + slDist;
  const rrTarget =
    setupTag === "FVG_OB_SWEEP" || guard.decision === "BOOSTED_PROVEN"
      ? 3.0
      : rawConviction >= 72
        ? 2.6
        : 2.2;
  const takeProfitPrice =
    chosenSide === "LONG" ? entryRef + slDist * rrTarget : entryRef - slDist * rrTarget;

  // 8. Smart Aggressive Sizing (3.0%–5.0% risk, up to 5.0x leverage — liquidation-safe!)
  const convictionNorm = clamp((rawConviction - 46) / 48, 0, 1); // 0..1
  const baseRiskPct = 3.0 + convictionNorm * 1.7; // 3.0% -> 4.7% (up to 5.0% with PROVEN boost)
  const cbRiskMult =
    circuitBreaker === "DEFENSIVE" ? 0.55 : circuitBreaker === "HALF_SIZE" ? 0.78 : 1.0;
  const riskPct = round2(clamp(baseRiskPct * guard.riskMultiplier * cbRiskMult, 1.5, 5.0));

  const baseLeverage = 3.0 + convictionNorm * 1.8 + guard.leverageBonus; // up to 5.0x
  const cbLevCap = circuitBreaker === "DEFENSIVE" ? 2.5 : circuitBreaker === "HALF_SIZE" ? 3.8 : 5.0;

  // Hard Liquidation Safety Governor: stopDistancePct must stay strictly inside (1 / lev - 0.005)
  const stopDistPct = slDist / Math.max(1e-9, entryRef);
  const liqSafeMaxLev = stopDistPct > 0.001 ? Math.floor((0.68 / stopDistPct) * 10) / 10 : 5.0;
  const leverage = round2(clamp(Math.min(baseLeverage, cbLevCap, liqSafeMaxLev), 1.0, 5.0));

  const pillarsEn: string[] = [];
  if (hasFvg) pillarsEn.push("FVG");
  if (hasOb) pillarsEn.push(tappedOb?.idmSwept || tappedOb?.mode === "X_CHOCH_SWEEP" ? "OB+Grab" : "OB");
  if (hasNeural) pillarsEn.push(`AI(${neuralConfPct.toFixed(0)}%)`);
  const pillarStr = pillarsEn.join("+") || "Neural";

  return {
    action: chosenSide,
    side: chosenSide,
    setupTag,
    patternKey,
    convictionScorePct: rawConviction,
    riskPct,
    leverage,
    stopPrice,
    takeProfitPrice,
    riskRewardRatio: rrTarget,
    blockedByMistakeMemory: false,
    blockedPatternKey: null,
    telemetry: {
      setupTag,
      convictionScorePct: rawConviction,
      fvgSignal: fvgDir,
      obGrabSignal: obDir,
      liquiditySweepDetected: recentSweep,
      neuralBias,
      neuralConfidencePct: neuralConfPct,
      activeRiskPct: riskPct,
      activeLeverage: leverage,
      memoryDecision: guard.decision,
      matchedPatternKey: patternKey,
      blockedPatternsCount,
      provenPatternsCount,
      mistakesPreventedTotal,
      reasonEn: `Fearless ${chosenSide} [${setupTag}] via ${pillarStr} · Risk ${riskPct}% @ ${leverage}x (${rrTarget}R).`,
      reasonFa: `ورود بی‌باک ${chosenSide} [${setupTag}] با ${pillarStr} · ریسک ${riskPct}٪ با اهرم ${leverage}x (تارگت ${rrTarget}R).`,
    },
  };
}
