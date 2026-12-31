/**
 * Unified All-Bot Consensus Engine.
 *
 * Synthesizes every independent live intelligence engine in Radar Market into ONE
 * clear, auditable, executable trade decision for the currently selected symbol:
 *   1. Core Quant & Structure Verdict (SMC + IFVG + MTF + ML/RL + Macro/News)
 *   2. AI Trading Arena 8-Bot Swarm (all 8 agents + Champion + Apex Fearless FVG+OB+Neural)
 *   3. 24/7 FVG Liquidity-Void Bot (triggered/active plans + HTF 4H/1D bias + open trades)
 *   4. Mirza 1H Order Block Bot (causal OB zone analysis + live Mirza paper trades)
 *   5. AAT Autonomous Spot Agent (live decisions + open spot positions)
 *
 * Strictly deterministic, zero fabricated scores, zero NaN levels.
 */

import type { AatStatusPayload } from "../aat/types";
import type { FvgStateDto } from "../lib/fvgApi";
import type { MirzaBotLiveSummary } from "../components/MirzaBotView";
import type { ArenaProfileId, ArenaStatePayload } from "./arenaTypes";
import type { ExecutiveVerdict } from "./executiveVerdict";
import { analyzeLiquidityGrabSetup } from "./liquidityGrab";
import { classifyAssetClass } from "./multiAssetQuant";
import {
  calculatePositionRisk,
  type PositionRiskOutput,
  type RiskCalcSettings,
} from "./paperAndRisk";
import type { AnalysisSnapshot, ConfluenceVerdict } from "./types";
import type { WatchlistRadarRow } from "./watchlistRadar";
import { computeAlphaFactorZoo, type AlphaFactorBias } from "./alphaFactorZoo";
import {
  computeCorrelationRegime,
  computeDeflatedSharpeRatio,
  computeRiskParityAllocation,
} from "./quantValidation";

export type BotVoteId = "CORE" | "ARENA" | "FVG" | "MIRZA" | "AAT" | "ALPHA_ZOO";
export type VoteDirection = "BUY" | "SELL" | "WAIT";

export type UnifiedConsensusStrength =
  | "STRONG_BUY"
  | "BUY"
  | "STRONG_SELL"
  | "SELL"
  | "WAIT_CONFLICT"
  | "WAIT_HAZARD";

export interface BotConsensusVote {
  id: BotVoteId;
  tabTarget: "overview" | "arena" | "fvg" | "mirza" | "aat" | "research";
  labelEn: string;
  labelFa: string;
  direction: VoteDirection;
  /** Signed directional conviction in [-1, +1] (+1 = strong BUY, -1 = strong SELL, 0 = WAIT). */
  signedScore: number;
  /** Base importance weight before active-engine renormalization. */
  baseWeight: number;
  /** True if this engine actually monitors or evaluated the selected symbol. */
  available: boolean;
  /** True when the engine holds a live/paper open position on this symbol. */
  hasOpenPosition: boolean;
  /** Short 1-line proof text (no filler). */
  proofEn: string;
  proofFa: string;
}

export interface UnifiedTradePlan {
  side: "BUY" | "SELL";
  sourceLabelEn: string;
  sourceLabelFa: string;
  entry: number;
  zoneLow: number;
  zoneHigh: number;
  stopLoss: number;
  tp1: number;
  tp2: number;
  rr1: number;
  rr2: number;
  stopDistancePct: number;
  recommendedRiskPct: number;
  positionRisk: PositionRiskOutput | null;
}

export interface QuantRiskGuard {
  alphaAvailable: boolean;
  alphaScore: number; // -100..+100
  alphaBias: AlphaFactorBias;
  correlationState: "FUSED" | "DISPERSED" | "UNKNOWN";
  edgeDensityPct: number;
  ercWeightPct: number | null;
  equalWeightPct: number | null;
  diversificationRatio: number | null;
  watchlistSymbolCount: number;
  dsrPct: number | null;
  dsrSamples: number;
  baseRiskPct: number;
  effectiveRiskPct: number;
  riskMultiplier: number; // 0.35..1.0
  trimmed: boolean;
  trimPct: number; // 0..65
  alertsEn: string[];
  alertsFa: string[];
}

export interface UnifiedBotConsensus {
  symbol: string;
  timeframe: string;
  spotPrice: number;
  action: VoteDirection;
  strength: UnifiedConsensusStrength;
  /** Weighted directional consensus score in [-100, +100]. */
  netScore: number;
  /** Absolute conviction intensity 0..100 for display/meter. */
  convictionPct: number;
  buyVotes: number;
  sellVotes: number;
  waitVotes: number;
  activeEnginesCount: number;
  alignedVotesCount: number;
  agreementPct: number;
  isHardHazard: boolean;
  headlineEn: string;
  headlineFa: string;
  reasonEn: string;
  reasonFa: string;
  invalidationEn: string;
  invalidationFa: string;
  votes: BotConsensusVote[];
  tradePlan: UnifiedTradePlan | null;
  quantGuard: QuantRiskGuard;
  checklistDoneCount: number;
  checklistTotalCount: number;
}

const GOLD_EQUIVALENTS = new Set(["XAUUSD", "PAXGUSDT", "XAUTUSDT"]);

export function symbolsMatchForConsensus(a: string, b: string): boolean {
  const na = a.trim().toUpperCase();
  const nb = b.trim().toUpperCase();
  if (!na || !nb) return false;
  if (na === nb) return true;
  if (GOLD_EQUIVALENTS.has(na) && GOLD_EQUIVALENTS.has(nb)) return true;
  // Match BTC / BTCUSDT / BTC-USD prefixes cleanly
  const stripQuote = (s: string) => s.replace(/(USDT|USDC|USD|PERP|-USD)$/i, "");
  return stripQuote(na).length >= 3 && stripQuote(na) === stripQuote(nb);
}

export function resolveArenaProfileForSymbol(symbol: string): ArenaProfileId {
  const cls = classifyAssetClass(symbol);
  if (cls === "CRYPTO") return "crypto";
  if (cls === "FOREX") return "forex";
  return "gold";
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function fmtPrice(v: number): string {
  if (!Number.isFinite(v)) return "—";
  const d = v >= 1000 ? 2 : v >= 10 ? 3 : 5;
  return v.toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d });
}

function evaluateCoreVote(
  snapshot: AnalysisSnapshot,
  executiveVerdict: ExecutiveVerdict | null,
  confluence: ConfluenceVerdict | null
): { vote: BotConsensusVote; isHardHazard: boolean; hazardReasonEn: string; hazardReasonFa: string } {
  const isBlackout = Boolean(confluence?.blackout?.inCautionWindow);
  const isWeekend = Boolean(confluence?.weekendGapRisk);
  const isDegraded = snapshot.hygiene.status !== "HEALTHY";
  const isHardHazard = isBlackout || isWeekend || isDegraded;

  const hazardReasonEn = isBlackout
    ? "High-impact USD news blackout active — stay flat until volatility clears."
    : isWeekend
      ? "Forex/Metals weekend market closure — wait for Monday liquidity open."
      : isDegraded
        ? "Market data feed is degraded or stale — wait for healthy candles."
        : "";
  const hazardReasonFa = isBlackout
    ? "پنجره خبر مهم دلاری فعال است — تا آرام شدن نوسان از ورود خودداری کنید."
    : isWeekend
      ? "بازار در تعطیلات آخر هفته بسته است — تا بازگشایی نقدینگی صبر کنید."
      : isDegraded
        ? "کیفیت فید داده ناقص است — تا دریافت کندل سالم صبر کنید."
        : "";

  if (!executiveVerdict) {
    return {
      vote: {
        id: "CORE",
        tabTarget: "overview",
        labelEn: "Core Quant",
        labelFa: "تحلیل هسته",
        direction: "WAIT",
        signedScore: 0,
        baseWeight: 0.3,
        available: false,
        hasOpenPosition: false,
        proofEn: "Scanning structure & ML",
        proofFa: "در حال اسکن ساختار",
      },
      isHardHazard,
      hazardReasonEn,
      hazardReasonFa,
    };
  }

  let direction: VoteDirection = "WAIT";
  let signedScore = 0;

  if (!isHardHazard) {
    const confFactor = clamp((executiveVerdict.confidenceScore - 35) / 55, 0.3, 1.0);
    if (executiveVerdict.action === "BUY") {
      direction = "BUY";
      const mult =
        executiveVerdict.strength === "STRONG_BUY"
          ? 1.0
          : executiveVerdict.strength === "MODERATE_BUY"
            ? 0.78
            : 0.48;
      signedScore = clamp(mult * (0.65 + 0.35 * confFactor), 0.35, 1.0);
    } else if (executiveVerdict.action === "SELL") {
      direction = "SELL";
      const mult =
        executiveVerdict.strength === "STRONG_SELL"
          ? 1.0
          : executiveVerdict.strength === "MODERATE_SELL"
            ? 0.78
            : 0.48;
      signedScore = -clamp(mult * (0.65 + 0.35 * confFactor), 0.35, 1.0);
    }
  }

  const proofEn = isHardHazard
    ? isBlackout
      ? "News blackout"
      : isWeekend
        ? "Weekend closed"
        : "Feed degraded"
    : `${executiveVerdict.badgeLabelEn} · ${executiveVerdict.confidenceScore}%`;
  const proofFa = isHardHazard
    ? isBlackout
      ? "بلک‌اوت خبری"
      : isWeekend
        ? "تعطیلی بازار"
        : "فید ناقص"
    : `${executiveVerdict.badgeLabelFa} · ${executiveVerdict.confidenceScore}٪`;

  return {
    vote: {
      id: "CORE",
      tabTarget: "overview",
      labelEn: "Core Quant",
      labelFa: "تحلیل هسته",
      direction,
      signedScore,
      baseWeight: 0.3,
      available: true,
      hasOpenPosition: false,
      proofEn,
      proofFa,
    },
    isHardHazard,
    hazardReasonEn,
    hazardReasonFa,
  };
}

function evaluateArenaVote(
  symbol: string,
  arenaState: ArenaStatePayload | null
): {
  vote: BotConsensusVote;
  championLevels: { side: "BUY" | "SELL"; entry: number; sl: number; tp: number } | null;
} {
  if (!arenaState || !Array.isArray(arenaState.agents) || arenaState.agents.length === 0) {
    return {
      vote: {
        id: "ARENA",
        tabTarget: "arena",
        labelEn: "AI Arena (8)",
        labelFa: "آرنا (۸ بات)",
        direction: "WAIT",
        signedScore: 0,
        baseWeight: 0.25,
        available: false,
        hasOpenPosition: false,
        proofEn: "Syncing Arena swarm",
        proofFa: "در حال همگام‌سازی",
      },
      championLevels: null,
    };
  }

  // Verify this Arena profile actually tracks the selected symbol
  const arenaSymbols = arenaState.config?.symbols ?? [];
  const profileLabel = (arenaState.profileId ?? "gold").toUpperCase();
  const tracksSymbol =
    arenaSymbols.some((s) => symbolsMatchForConsensus(s, symbol)) ||
    arenaState.agents.some(
      (a) =>
        a.openPositions.some((p) => symbolsMatchForConsensus(p.symbol, symbol)) ||
        (a.lastInspection?.lastSymbol
          ? symbolsMatchForConsensus(a.lastInspection.lastSymbol, symbol)
          : false)
    );

  if (!tracksSymbol) {
    return {
      vote: {
        id: "ARENA",
        tabTarget: "arena",
        labelEn: "AI Arena (8)",
        labelFa: "آرنا (۸ بات)",
        direction: "WAIT",
        signedScore: 0,
        baseWeight: 0.25,
        available: false,
        hasOpenPosition: false,
        proofEn: `Profile on ${profileLabel}`,
        proofFa: `پروفایل ${profileLabel}`,
      },
      championLevels: null,
    };
  }

  let longAgents = 0;
  let shortAgents = 0;
  let flatAgents = 0;
  let weightedSum = 0;
  let weightTotal = 0;
  let hasOpenPosition = false;
  let championTagEn = "";
  let championTagFa = "";
  let championLevels: { side: "BUY" | "SELL"; entry: number; sl: number; tp: number } | null = null;

  for (const agent of arenaState.agents) {
    if (agent.status === "BANKRUPT") continue;
    const isChamp = agent.id === arenaState.championId || agent.isChampion;
    const isApex = agent.genome.styleTag === "APEX_FEARLESS" || agent.id.includes("apex");
    const agentWeight = isChamp ? 1.6 : isApex ? 1.35 : 1.0;

    const openPos = agent.openPositions.find(
      (p) =>
        symbolsMatchForConsensus(p.symbol, symbol) ||
        symbolsMatchForConsensus(p.executionSymbol, symbol)
    );

    let agentDir: VoteDirection = "WAIT";
    let agentConv = 0;

    if (openPos) {
      hasOpenPosition = true;
      agentDir = openPos.side === "LONG" ? "BUY" : "SELL";
      agentConv = openPos.side === "LONG" ? 0.92 : -0.92;
      if (isChamp) {
        championTagEn = `Champ ${openPos.side}`;
        championTagFa = openPos.side === "LONG" ? "قهرمان خرید" : "قهرمان فروش";
        championLevels = {
          side: openPos.side === "LONG" ? "BUY" : "SELL",
          entry: openPos.entryPrice,
          sl: openPos.stopPrice,
          tp: openPos.takeProfitPrice,
        };
      }
    } else if (
      agent.lastInspection &&
      symbolsMatchForConsensus(agent.lastInspection.lastSymbol, symbol)
    ) {
      const act = agent.lastInspection.lastAction;
      if (act === "OPEN_LONG_STD" || act === "OPEN_LONG_SMALL") {
        agentDir = "BUY";
        agentConv = act === "OPEN_LONG_STD" ? 0.74 : 0.56;
      } else if (act === "OPEN_SHORT_STD" || act === "OPEN_SHORT_SMALL") {
        agentDir = "SELL";
        agentConv = act === "OPEN_SHORT_STD" ? -0.74 : -0.56;
      } else if (
        agent.lastInspection.apexTelemetry?.neuralBias === "LONG" &&
        agent.lastInspection.apexTelemetry.neuralConfidencePct >= 62
      ) {
        agentDir = "BUY";
        agentConv = 0.45;
      } else if (
        agent.lastInspection.apexTelemetry?.neuralBias === "SHORT" &&
        agent.lastInspection.apexTelemetry.neuralConfidencePct >= 62
      ) {
        agentDir = "SELL";
        agentConv = -0.45;
      }
    }

    if (agentDir === "BUY") longAgents++;
    else if (agentDir === "SELL") shortAgents++;
    else flatAgents++;

    weightedSum += agentConv * agentWeight;
    weightTotal += agentWeight;
  }

  const rawSigned = weightTotal > 0 ? clamp(weightedSum / weightTotal, -1, 1) : 0;
  // Boost slightly when multiple agents hold live positions without opposition
  const boostedSigned =
    longAgents >= 2 && shortAgents === 0
      ? clamp(rawSigned * 1.35, 0.35, 1.0)
      : shortAgents >= 2 && longAgents === 0
        ? clamp(rawSigned * 1.35, -1.0, -0.35)
        : rawSigned;

  const direction: VoteDirection =
    boostedSigned >= 0.16 ? "BUY" : boostedSigned <= -0.16 ? "SELL" : "WAIT";

  const tally = `${longAgents}L / ${shortAgents}S / ${flatAgents}F`;
  const proofEn = championTagEn ? `${tally} · ${championTagEn}` : `${tally} · Gen ${arenaState.generation}`;
  const proofFa = championTagFa ? `${tally} · ${championTagFa}` : `${tally} · نسل ${arenaState.generation}`;

  return {
    vote: {
      id: "ARENA",
      tabTarget: "arena",
      labelEn: "AI Arena (8)",
      labelFa: "آرنا (۸ بات)",
      direction,
      signedScore: direction === "WAIT" ? 0 : boostedSigned,
      baseWeight: 0.25,
      available: true,
      hasOpenPosition,
      proofEn,
      proofFa,
    },
    championLevels,
  };
}

function evaluateFvgVote(
  symbol: string,
  fvgState: FvgStateDto | null
): {
  vote: BotConsensusVote;
  planLevels: { side: "BUY" | "SELL"; entry: number; sl: number; tp1: number; tp2: number } | null;
} {
  if (!fvgState) {
    return {
      vote: {
        id: "FVG",
        tabTarget: "fvg",
        labelEn: "24/7 FVG Bot",
        labelFa: "ربات FVG",
        direction: "WAIT",
        signedScore: 0,
        baseWeight: 0.2,
        available: false,
        hasOpenPosition: false,
        proofEn: "Syncing FVG scanner",
        proofFa: "در حال همگام‌سازی",
      },
      planLevels: null,
    };
  }

  const summaryKey = Object.keys(fvgState.symbolSummaries ?? {}).find((k) =>
    symbolsMatchForConsensus(k, symbol)
  );
  const summary = summaryKey ? fvgState.symbolSummaries[summaryKey] : null;
  const openTrade = (fvgState.paperTrades ?? []).find(
    (t) =>
      (t.status === "OPEN" || t.status === "HIT_TP1_OPEN") &&
      symbolsMatchForConsensus(t.symbol, symbol)
  );

  if (!summary && !openTrade) {
    return {
      vote: {
        id: "FVG",
        tabTarget: "fvg",
        labelEn: "24/7 FVG Bot",
        labelFa: "ربات FVG",
        direction: "WAIT",
        signedScore: 0,
        baseWeight: 0.2,
        available: false,
        hasOpenPosition: false,
        proofEn: "Not in FVG watchlist",
        proofFa: "خارج از واچ‌لیست FVG",
      },
      planLevels: null,
    };
  }

  const triggered = summary?.triggeredPlan ?? null;
  const topPlan = summary?.topActivePlan ?? null;
  const activePlan = triggered ?? topPlan;

  let direction: VoteDirection = "WAIT";
  let signedScore = 0;
  let proofEn = "Waiting for FVG retest";
  let proofFa = "منتظر ری‌تست FVG";
  let planLevels: { side: "BUY" | "SELL"; entry: number; sl: number; tp1: number; tp2: number } | null = null;

  if (triggered) {
    direction = triggered.side === "LONG" ? "BUY" : "SELL";
    signedScore = triggered.side === "LONG" ? 0.95 : -0.95;
    const rrDenom = Math.max(Math.abs(triggered.entryPrice - triggered.stopPrice), 1e-8);
    const rr2 = Math.abs(triggered.tp2Price - triggered.entryPrice) / rrDenom;
    proofEn = `Triggered ${triggered.side} · ${rr2.toFixed(1)}R`;
    proofFa =
      triggered.side === "LONG"
        ? `تریگر خرید فعال · ${rr2.toFixed(1)}R`
        : `تریگر فروش فعال · ${rr2.toFixed(1)}R`;
    planLevels = {
      side: direction,
      entry: triggered.entryPrice,
      sl: triggered.stopPrice,
      tp1: triggered.tp1Price,
      tp2: triggered.tp2Price,
    };
  } else if (openTrade) {
    direction = openTrade.side === "LONG" ? "BUY" : "SELL";
    signedScore = openTrade.side === "LONG" ? 0.85 : -0.85;
    proofEn = `Open ${openTrade.side} (${openTrade.unrealizedR >= 0 ? "+" : ""}${openTrade.unrealizedR.toFixed(2)}R)`;
    proofFa = `${openTrade.side === "LONG" ? "پوزیشن خرید باز" : "پوزیشن فروش باز"} (${openTrade.unrealizedR >= 0 ? "+" : ""}${openTrade.unrealizedR.toFixed(2)}R)`;
    planLevels = {
      side: direction,
      entry: openTrade.entryPrice,
      sl: openTrade.stopPrice,
      tp1: openTrade.tp1Price,
      tp2: openTrade.tp2Price,
    };
  } else if (topPlan) {
    direction = topPlan.side === "LONG" ? "BUY" : "SELL";
    signedScore = topPlan.side === "LONG" ? 0.62 : -0.62;
    proofEn = `Active ${topPlan.side} FVG · HTF ${summary?.combinedHtfBias ?? "NEUTRAL"}`;
    proofFa = topPlan.side === "LONG" ? "ناحیه FVG صعودی فعال" : "ناحیه FVG نزولی فعال";
    planLevels = {
      side: direction,
      entry: topPlan.entryPrice,
      sl: topPlan.stopPrice,
      tp1: topPlan.tp1Price,
      tp2: topPlan.tp2Price,
    };
  } else if (summary) {
    if (summary.combinedHtfBias === "BULLISH" && summary.activeBullZones > summary.activeBearZones) {
      direction = "BUY";
      signedScore = 0.36;
      proofEn = `HTF Bullish · ${summary.activeBullZones} bull zones`;
      proofFa = `روند بالا صعودی · ${summary.activeBullZones} ناحیه`;
    } else if (summary.combinedHtfBias === "BEARISH" && summary.activeBearZones > summary.activeBullZones) {
      direction = "SELL";
      signedScore = -0.36;
      proofEn = `HTF Bearish · ${summary.activeBearZones} bear zones`;
      proofFa = `روند بالا نزولی · ${summary.activeBearZones} ناحیه`;
    } else {
      proofEn = `${summary.activeBullZones}B / ${summary.activeBearZones}S zones · Neutral`;
      proofFa = `${summary.activeBullZones} صعودی / ${summary.activeBearZones} نزولی · خنثی`;
    }
  }

  return {
    vote: {
      id: "FVG",
      tabTarget: "fvg",
      labelEn: "24/7 FVG Bot",
      labelFa: "ربات FVG",
      direction,
      signedScore,
      baseWeight: 0.2,
      available: true,
      hasOpenPosition: Boolean(openTrade),
      proofEn,
      proofFa,
    },
    planLevels,
  };
}

function evaluateMirzaVote(
  symbol: string,
  snapshot: AnalysisSnapshot,
  mirzaSummary: MirzaBotLiveSummary | null
): BotConsensusVote {
  const openMirza = mirzaSummary?.openTrades?.find((t) =>
    symbolsMatchForConsensus(t.symbol, symbol)
  );
  const mirzaOb = snapshot.smcPlaybook?.mirzaOb;

  if (openMirza) {
    const dir: VoteDirection = openMirza.side === "LONG" ? "BUY" : "SELL";
    return {
      id: "MIRZA",
      tabTarget: "mirza",
      labelEn: "Mirza 1H OB",
      labelFa: "ربات میرزا (OB)",
      direction: dir,
      signedScore: dir === "BUY" ? 0.88 : -0.88,
      baseWeight: 0.15,
      available: true,
      hasOpenPosition: true,
      proofEn: `Open ${openMirza.side} (${openMirza.unrealizedR >= 0 ? "+" : ""}${openMirza.unrealizedR.toFixed(2)}R)`,
      proofFa: `${openMirza.side === "LONG" ? "معامله خرید باز" : "معامله فروش باز"} (${openMirza.unrealizedR >= 0 ? "+" : ""}${openMirza.unrealizedR.toFixed(2)}R)`,
    };
  }

  if (mirzaOb && mirzaOb.active) {
    const dir: VoteDirection = mirzaOb.direction === "BULLISH" ? "BUY" : "SELL";
    const qualityBoost =
      (mirzaOb.idmSwept ? 0.18 : 0) +
      (mirzaOb.chochBroken ? 0.14 : 0) +
      (mirzaOb.thirdCandleRulePassed ? 0.1 : 0);
    const scoreMag = clamp(0.46 + qualityBoost, 0.46, 0.9);
    const hasSweep = Boolean(mirzaOb.idmSwept);
    return {
      id: "MIRZA",
      tabTarget: "mirza",
      labelEn: "Mirza 1H OB",
      labelFa: "ربات میرزا (OB)",
      direction: dir,
      signedScore: dir === "BUY" ? scoreMag : -scoreMag,
      baseWeight: 0.15,
      available: true,
      hasOpenPosition: false,
      proofEn: `${dir === "BUY" ? "Bull" : "Bear"} OB · ${hasSweep ? "IDM swept" : mirzaOb.chochBroken ? "CHoCH broken" : "1H zone active"}`,
      proofFa: `${dir === "BUY" ? "اردربلاک صعودی" : "اردربلاک نزولی"} · ${hasSweep ? "جاروب نقدینگی" : mirzaOb.chochBroken ? "شکست ساختار" : "ناحیه 1H فعال"}`,
    };
  }

  return {
    id: "MIRZA",
    tabTarget: "mirza",
    labelEn: "Mirza 1H OB",
    labelFa: "ربات میرزا (OB)",
    direction: "WAIT",
    signedScore: 0,
    baseWeight: 0.15,
    available: true,
    hasOpenPosition: false,
    proofEn: "No active 1H OB zone",
    proofFa: "اردربلاک فعال ندارد",
  };
}

function evaluateAatVote(
  symbol: string,
  aatStatus: AatStatusPayload | null
): BotConsensusVote {
  if (!aatStatus) {
    return {
      id: "AAT",
      tabTarget: "aat",
      labelEn: "AAT Spot AI",
      labelFa: "ربات اسپات AAT",
      direction: "WAIT",
      signedScore: 0,
      baseWeight: 0.1,
      available: false,
      hasOpenPosition: false,
      proofEn: "Syncing AAT desk",
      proofFa: "در حال همگام‌سازی",
    };
  }

  const openPos = (aatStatus.positions ?? []).find((p) =>
    symbolsMatchForConsensus(p.symbol, symbol)
  );
  const latestDecision = (aatStatus.latestDecisions ?? []).find((d) =>
    symbolsMatchForConsensus(d.symbol, symbol)
  );
  const watchesSymbol =
    Boolean(openPos) ||
    Boolean(latestDecision) ||
    (aatStatus.config?.assets ?? []).some((w) => symbolsMatchForConsensus(w, symbol));

  if (!watchesSymbol) {
    return {
      id: "AAT",
      tabTarget: "aat",
      labelEn: "AAT Spot AI",
      labelFa: "ربات اسپات AAT",
      direction: "WAIT",
      signedScore: 0,
      baseWeight: 0.1,
      available: false,
      hasOpenPosition: false,
      proofEn: "Spot crypto/gold only",
      proofFa: "مخصوص اسپات واچ‌لیست",
    };
  }

  if (openPos) {
    return {
      id: "AAT",
      tabTarget: "aat",
      labelEn: "AAT Spot AI",
      labelFa: "ربات اسپات AAT",
      direction: "BUY",
      signedScore: 0.82,
      baseWeight: 0.1,
      available: true,
      hasOpenPosition: true,
      proofEn: `Holding Spot (${openPos.unrealizedPnlPct >= 0 ? "+" : ""}${openPos.unrealizedPnlPct.toFixed(1)}%)`,
      proofFa: `اسپات باز (${openPos.unrealizedPnlPct >= 0 ? "+" : ""}${openPos.unrealizedPnlPct.toFixed(1)}٪)`,
    };
  }

  if (latestDecision) {
    if (latestDecision.action === "BUY") {
      return {
        id: "AAT",
        tabTarget: "aat",
        labelEn: "AAT Spot AI",
        labelFa: "ربات اسپات AAT",
        direction: "BUY",
        signedScore: 0.72,
        baseWeight: 0.1,
        available: true,
        hasOpenPosition: false,
        proofEn: `Desk BUY · ${latestDecision.strategyId}`,
        proofFa: `سیگنال خرید · ${latestDecision.strategyId}`,
      };
    }
    if (latestDecision.action === "SELL" || latestDecision.action === "REDUCE_POSITION") {
      return {
        id: "AAT",
        tabTarget: "aat",
        labelEn: "AAT Spot AI",
        labelFa: "ربات اسپات AAT",
        direction: "SELL",
        signedScore: -0.62,
        baseWeight: 0.1,
        available: true,
        hasOpenPosition: false,
        proofEn: `Desk ${latestDecision.action}`,
        proofFa: "سیگنال کاهش / فروش اسپات",
      };
    }
  }

  return {
    id: "AAT",
    tabTarget: "aat",
    labelEn: "AAT Spot AI",
    labelFa: "ربات اسپات AAT",
    direction: "WAIT",
    signedScore: 0,
    baseWeight: 0.1,
    available: true,
    hasOpenPosition: false,
    proofEn: aatStatus.agentPaused ? "Paused (Flat)" : "Flat · Waiting edge",
    proofFa: aatStatus.agentPaused ? "متوقف (بدون پوزیشن)" : "خنثی · منتظر لبه آماری",
  };
}

function evaluateAlphaZooVote(snapshot: AnalysisSnapshot): {
  vote: BotConsensusVote;
  alphaAvailable: boolean;
  alphaScore: number;
  alphaBias: AlphaFactorBias;
} {
  const zoo = computeAlphaFactorZoo(snapshot.bars);
  if (!zoo.available) {
    return {
      vote: {
        id: "ALPHA_ZOO",
        tabTarget: "research",
        labelEn: "Alpha Zoo (6)",
        labelFa: "آلفا زو (۶ فاکتور)",
        direction: "WAIT",
        signedScore: 0,
        baseWeight: 0.14,
        available: false,
        hasOpenPosition: false,
        proofEn: "Need 30+ closed bars",
        proofFa: "نیازمند حداقل ۳۰ کندل",
      },
      alphaAvailable: false,
      alphaScore: 0,
      alphaBias: "NEUTRAL",
    };
  }

  const direction: VoteDirection =
    zoo.compositeBias === "BULLISH"
      ? "BUY"
      : zoo.compositeBias === "BEARISH"
        ? "SELL"
        : "WAIT";
  const signedScore =
    direction === "WAIT" ? 0 : clamp(zoo.compositeScore / 70, -1, 1);
  const signPrefix = zoo.compositeScore > 0 ? "+" : "";

  return {
    vote: {
      id: "ALPHA_ZOO",
      tabTarget: "research",
      labelEn: "Alpha Zoo (6)",
      labelFa: "آلفا زو (۶ فاکتور)",
      direction,
      signedScore,
      baseWeight: 0.14,
      available: true,
      hasOpenPosition: false,
      proofEn: `${signPrefix}${zoo.compositeScore} · ${zoo.bullishCount}B/${zoo.bearishCount}S/${zoo.neutralCount}N`,
      proofFa: `${signPrefix}${zoo.compositeScore} · ${zoo.bullishCount}ص/${zoo.bearishCount}ن/${zoo.neutralCount}خ`,
    },
    alphaAvailable: true,
    alphaScore: zoo.compositeScore,
    alphaBias: zoo.compositeBias,
  };
}

function buildQuantRiskGuard(params: {
  snapshot: AnalysisSnapshot;
  action: VoteDirection;
  baseRiskPct: number;
  alphaAvailable: boolean;
  alphaScore: number;
  alphaBias: AlphaFactorBias;
  watchlistRows?: Record<string, WatchlistRadarRow>;
}): QuantRiskGuard {
  const {
    snapshot,
    action,
    baseRiskPct,
    alphaAvailable,
    alphaScore,
    alphaBias,
    watchlistRows,
  } = params;

  // 1. Cross-asset return matrix from scanned watchlist rows + active symbol
  const returnsBySymbol: Record<string, number[]> = {};
  if (watchlistRows) {
    for (const row of Object.values(watchlistRows)) {
      if (row && !row.error && Array.isArray(row.recentReturns) && row.recentReturns.length >= 6) {
        returnsBySymbol[row.symbol] = row.recentReturns;
      }
    }
  }
  const activeReturns: number[] = [];
  const startRetIdx = Math.max(1, snapshot.bars.length - 60);
  for (let i = startRetIdx; i < snapshot.bars.length; i++) {
    const prev = snapshot.bars[i - 1]?.close;
    const curr = snapshot.bars[i]?.close;
    if (Number.isFinite(prev) && prev > 0 && Number.isFinite(curr)) {
      activeReturns.push(Math.round(((curr - prev) / prev) * 1e6) / 1e6);
    }
  }
  if (activeReturns.length >= 6) {
    returnsBySymbol[snapshot.symbol] = activeReturns;
  }

  const watchlistSymbolCount = Object.keys(returnsBySymbol).length;
  const corrRegime =
    watchlistSymbolCount >= 2
      ? computeCorrelationRegime({
          returnsBySymbol,
          corrWindow: 20,
          edgeThreshold: 0.5,
          smoothWindow: 5,
          enterThreshold: 0.65,
          exitThreshold: 0.45,
        })
      : null;

  const riskParity =
    watchlistSymbolCount >= 2
      ? computeRiskParityAllocation({ returnsBySymbol })
      : null;

  const correlationState: QuantRiskGuard["correlationState"] =
    corrRegime && corrRegime.available ? corrRegime.state : "UNKNOWN";
  const edgeDensityPct =
    corrRegime && corrRegime.available ? Math.round(corrRegime.edgeDensity * 100) : 0;

  const activeErc = riskParity?.available
    ? riskParity.assets.find((a) => a.symbol === snapshot.symbol) ?? null
    : null;
  const ercWeightPct = activeErc ? Math.round(activeErc.weight * 1000) / 10 : null;
  const equalWeightPct =
    riskParity?.available && riskParity.assets.length >= 2
      ? Math.round((100 / riskParity.assets.length) * 10) / 10
      : null;
  const diversificationRatio =
    riskParity?.available ? riskParity.diversificationRatio : null;

  // 2. Deflated Sharpe Ratio on resolved 12-bar historical signal outcomes
  const resolved12 = (snapshot.research?.outcomes ?? []).filter(
    (row) =>
      row.horizonBars === 12 &&
      row.status !== "PENDING" &&
      row.status !== "INCOMPLETE_GAP"
  );
  const signalReturnsR = resolved12.map((row) =>
    row.status === "WIN_2R"
      ? 2.0
      : row.status === "WIN_1R"
        ? 1.0
        : row.status === "LOSS_INVALIDATED"
          ? -1.0
          : 0
  );
  const dsrSamples = signalReturnsR.length;
  const dsrRes =
    dsrSamples >= 5
      ? computeDeflatedSharpeRatio({ returns: signalReturnsR, nTrials: 10 })
      : null;
  const dsrPct = dsrRes ? Math.round(dsrRes.dsr * 100) : null;

  // 3. Deterministic auto-trimming guardrails
  let multiplier = 1.0;
  const alertsEn: string[] = [];
  const alertsFa: string[] = [];

  if (correlationState === "FUSED") {
    multiplier *= 0.65;
    alertsEn.push(
      `FUSED correlation (${edgeDensityPct}% edge density): size auto-trimmed 35% to curb overlapping market risk.`
    );
    alertsFa.push(
      `رژیم همبستگی قفل‌شده FUSED (چگالی ${edgeDensityPct}٪): حجم پیشنهادی ۳۵٪ کاهش یافت تا ریسک هم‌جهت کنترل شود.`
    );
  }

  if (dsrPct !== null && dsrSamples >= 8 && dsrPct < 50) {
    multiplier *= 0.7;
    alertsEn.push(
      `Weak statistical edge (DSR ${dsrPct}% across ${dsrSamples} signals): size auto-trimmed 30%.`
    );
    alertsFa.push(
      `لبه آماری ضعیف (DSR معادل ${dsrPct}٪ روی ${dsrSamples} سیگنال): حجم پیشنهادی ۳۰٪ کاهش یافت.`
    );
  }

  if (
    alphaAvailable &&
    ((action === "BUY" && alphaScore <= -25) || (action === "SELL" && alphaScore >= 25))
  ) {
    multiplier *= 0.8;
    alertsEn.push(
      `Alpha Zoo diverges (${alphaScore > 0 ? "+" : ""}${alphaScore}) against consensus: size auto-trimmed 20%.`
    );
    alertsFa.push(
      `واگرایی آلفا زو (${alphaScore > 0 ? "+" : ""}${alphaScore}) با اجماع بات‌ها: حجم پیشنهادی ۲۰٪ کاهش یافت.`
    );
  }

  if (
    ercWeightPct !== null &&
    equalWeightPct !== null &&
    equalWeightPct > 0 &&
    ercWeightPct < equalWeightPct * 0.7
  ) {
    multiplier *= 0.8;
    alertsEn.push(
      `Risk-Parity volatility cap (ERC ${ercWeightPct.toFixed(0)}% vs ${equalWeightPct.toFixed(0)}% eq): size trimmed 20%.`
    );
    alertsFa.push(
      `سقف نوسان ریسک‌پاریتی (وزن ERC ${ercWeightPct.toFixed(0)}٪ در برابر ${equalWeightPct.toFixed(0)}٪): حجم ۲۰٪ کاهش یافت.`
    );
  }

  const clampedMult = Math.round(clamp(multiplier, 0.35, 1.0) * 100) / 100;
  const trimmed = clampedMult < 0.99 && baseRiskPct > 0;
  const effectiveRiskPct =
    baseRiskPct > 0
      ? Math.round(Math.max(0.15, baseRiskPct * clampedMult) * 100) / 100
      : 0;

  return {
    alphaAvailable,
    alphaScore,
    alphaBias,
    correlationState,
    edgeDensityPct,
    ercWeightPct,
    equalWeightPct,
    diversificationRatio,
    watchlistSymbolCount,
    dsrPct,
    dsrSamples,
    baseRiskPct: Math.round(baseRiskPct * 100) / 100,
    effectiveRiskPct,
    riskMultiplier: clampedMult,
    trimmed,
    trimPct: trimmed ? Math.round((1 - clampedMult) * 100) : 0,
    alertsEn,
    alertsFa,
  };
}

function buildValidTradePlan(params: {
  symbol: string;
  side: "BUY" | "SELL";
  spotPrice: number;
  atr: number;
  recommendedRiskPct: number;
  riskSettings?: RiskCalcSettings;
  fvgLevels: { side: "BUY" | "SELL"; entry: number; sl: number; tp1: number; tp2: number } | null;
  championLevels: { side: "BUY" | "SELL"; entry: number; sl: number; tp: number } | null;
  executiveVerdict: ExecutiveVerdict | null;
  lgSetupBox: { entryPrice: number; stopPrice: number; tp1_5Price: number } | null;
}): UnifiedTradePlan {
  const {
    symbol,
    side,
    spotPrice,
    atr,
    recommendedRiskPct,
    riskSettings,
    fvgLevels,
    championLevels,
    executiveVerdict,
    lgSetupBox,
  } = params;

  const safeAtr = Number.isFinite(atr) && atr > 0 ? atr : Math.max(spotPrice * 0.005, 0.0005);

  const isCoherent = (entry: number, sl: number, tp1: number, tp2: number): boolean => {
    if (![entry, sl, tp1, tp2].every((x) => Number.isFinite(x) && x > 0)) return false;
    if (side === "BUY") return sl < entry && entry < tp1 && tp1 < tp2;
    return sl > entry && entry > tp1 && tp1 > tp2;
  };

  let entry = spotPrice;
  let stopLoss = side === "BUY" ? spotPrice - safeAtr * 1.4 : spotPrice + safeAtr * 1.4;
  let tp1 = side === "BUY" ? spotPrice + safeAtr * 2.1 : spotPrice - safeAtr * 2.1;
  let tp2 = side === "BUY" ? spotPrice + safeAtr * 3.1 : spotPrice - safeAtr * 3.1;
  let zoneLow = Math.min(entry, entry - safeAtr * 0.25);
  let zoneHigh = Math.max(entry, entry + safeAtr * 0.25);
  let sourceLabelEn = "ATR Structure Plan";
  let sourceLabelFa = "پلن ساختار و ATR";

  // Priority 1: Aligned FVG Bot live plan (most surgical institutional entry/SL/TP)
  if (
    fvgLevels &&
    fvgLevels.side === side &&
    isCoherent(fvgLevels.entry, fvgLevels.sl, fvgLevels.tp1, fvgLevels.tp2)
  ) {
    entry = fvgLevels.entry;
    stopLoss = fvgLevels.sl;
    tp1 = fvgLevels.tp1;
    tp2 = fvgLevels.tp2;
    zoneLow = entry - safeAtr * 0.18;
    zoneHigh = entry + safeAtr * 0.18;
    sourceLabelEn = "FVG + Consensus Plan";
    sourceLabelFa = "پلن اجماع و FVG";
  } else if (
    // Priority 2: Aligned Executive Verdict numeric levels
    executiveVerdict?.numericLevels &&
    executiveVerdict.action === side &&
    isCoherent(
      executiveVerdict.numericLevels.entryAnchor,
      executiveVerdict.numericLevels.invalidationLevel,
      executiveVerdict.numericLevels.target1_5R,
      executiveVerdict.numericLevels.target2R
    )
  ) {
    const lv = executiveVerdict.numericLevels;
    entry = lv.entryAnchor;
    stopLoss = lv.invalidationLevel;
    tp1 = lv.target1_5R;
    tp2 = lv.target2R;
    zoneLow = Math.min(lv.zoneLow, lv.zoneHigh);
    zoneHigh = Math.max(lv.zoneLow, lv.zoneHigh);
    sourceLabelEn = "Core Structure + Bot Consensus";
    sourceLabelFa = "پلن ساختار و اجماع بات‌ها";
  } else if (
    // Priority 3: Aligned Arena Champion live position levels
    championLevels &&
    championLevels.side === side
  ) {
    const riskDist = Math.abs(championLevels.entry - championLevels.sl);
    const derivedTp1 =
      riskDist > 0
        ? side === "BUY"
          ? championLevels.entry + riskDist * 1.5
          : championLevels.entry - riskDist * 1.5
        : championLevels.tp;
    const derivedTp2 =
      side === "BUY"
        ? Math.max(championLevels.tp, derivedTp1 + riskDist * 0.5)
        : Math.min(championLevels.tp, derivedTp1 - riskDist * 0.5);
    if (isCoherent(championLevels.entry, championLevels.sl, derivedTp1, derivedTp2)) {
      entry = championLevels.entry;
      stopLoss = championLevels.sl;
      tp1 = derivedTp1;
      tp2 = derivedTp2;
      zoneLow = entry - safeAtr * 0.2;
      zoneHigh = entry + safeAtr * 0.2;
      sourceLabelEn = "Arena Champion Levels";
      sourceLabelFa = "سطوح قهرمان آرنا";
    }
  } else if (lgSetupBox) {
    const riskDist = Math.abs(lgSetupBox.entryPrice - lgSetupBox.stopPrice);
    const derivedTp2 =
      side === "BUY"
        ? lgSetupBox.entryPrice + riskDist * 2.2
        : lgSetupBox.entryPrice - riskDist * 2.2;
    if (isCoherent(lgSetupBox.entryPrice, lgSetupBox.stopPrice, lgSetupBox.tp1_5Price, derivedTp2)) {
      entry = lgSetupBox.entryPrice;
      stopLoss = lgSetupBox.stopPrice;
      tp1 = lgSetupBox.tp1_5Price;
      tp2 = derivedTp2;
      zoneLow = entry - safeAtr * 0.2;
      zoneHigh = entry + safeAtr * 0.2;
      sourceLabelEn = "Liquidity Grab Setup";
      sourceLabelFa = "ستاپ گرب نقدینگی";
    }
  }

  const riskDist = Math.max(Math.abs(entry - stopLoss), safeAtr * 0.2);
  const rr1 = Math.abs(tp1 - entry) / riskDist;
  const rr2 = Math.abs(tp2 - entry) / riskDist;
  const stopDistancePct = entry > 0 ? (riskDist / entry) * 100 : 0;

  const positionRisk = riskSettings
    ? calculatePositionRisk({
        symbol,
        accountBalanceUsd: riskSettings.accountBalanceUsd,
        riskPct: recommendedRiskPct,
        entryPrice: entry,
        stopLossPrice: stopLoss,
        target1_5R: tp1,
        target2R: tp2,
      })
    : null;

  return {
    side,
    sourceLabelEn,
    sourceLabelFa,
    entry,
    zoneLow,
    zoneHigh,
    stopLoss,
    tp1,
    tp2,
    rr1,
    rr2,
    stopDistancePct,
    recommendedRiskPct,
    positionRisk,
  };
}

export function synthesizeUnifiedBotConsensus(params: {
  snapshot: AnalysisSnapshot;
  executiveVerdict: ExecutiveVerdict | null;
  confluence: ConfluenceVerdict | null;
  arenaState: ArenaStatePayload | null;
  fvgState: FvgStateDto | null;
  mirzaSummary: MirzaBotLiveSummary | null;
  aatStatus: AatStatusPayload | null;
  riskSettings?: RiskCalcSettings;
  watchlistRows?: Record<string, WatchlistRadarRow>;
}): UnifiedBotConsensus {
  const {
    snapshot,
    executiveVerdict,
    confluence,
    arenaState,
    fvgState,
    mirzaSummary,
    aatStatus,
    riskSettings,
    watchlistRows,
  } = params;

  const symbol = snapshot.symbol;
  const timeframe = snapshot.timeframe;
  const latestBar = snapshot.bars[snapshot.bars.length - 1];
  const spotPrice = latestBar?.close ?? 0;
  const atr =
    snapshot.indicators.atr14[snapshot.bars.length - 1] ?? Math.max(spotPrice * 0.005, 0.0005);

  const lg = analyzeLiquidityGrabSetup(snapshot.bars);
  const checklistDoneCount = lg.checklist.filter((c) => c.done).length;
  const checklistTotalCount = lg.checklist.length;

  const coreEval = evaluateCoreVote(snapshot, executiveVerdict, confluence);
  const arenaEval = evaluateArenaVote(symbol, arenaState);
  const fvgEval = evaluateFvgVote(symbol, fvgState);
  const mirzaVote = evaluateMirzaVote(symbol, snapshot, mirzaSummary);
  const aatVote = evaluateAatVote(symbol, aatStatus);
  const alphaEval = evaluateAlphaZooVote(snapshot);

  const votes: BotConsensusVote[] = [
    coreEval.vote,
    arenaEval.vote,
    fvgEval.vote,
    mirzaVote,
    aatVote,
    alphaEval.vote,
  ];

  const activeVotes = votes.filter((v) => v.available);
  const activeWeightSum = activeVotes.reduce((acc, v) => acc + v.baseWeight, 0);

  let weightedScore = 0;
  if (activeWeightSum > 0) {
    for (const v of activeVotes) {
      weightedScore += (v.signedScore * v.baseWeight) / activeWeightSum;
    }
  }

  const netScore = Math.round(clamp(weightedScore * 100, -100, 100));
  const buyVotes = activeVotes.filter((v) => v.direction === "BUY").length;
  const sellVotes = activeVotes.filter((v) => v.direction === "SELL").length;
  const waitVotes = activeVotes.filter((v) => v.direction === "WAIT").length;
  const directionalTotal = buyVotes + sellVotes;

  let action: VoteDirection = "WAIT";
  let strength: UnifiedConsensusStrength = "WAIT_CONFLICT";

  if (coreEval.isHardHazard) {
    action = "WAIT";
    strength = "WAIT_HAZARD";
  } else if (netScore >= 46 && buyVotes >= 2 && buyVotes > sellVotes && (sellVotes === 0 || buyVotes / Math.max(1, directionalTotal) >= 0.75)) {
    action = "BUY";
    strength = "STRONG_BUY";
  } else if (netScore <= -46 && sellVotes >= 2 && sellVotes > buyVotes && (buyVotes === 0 || sellVotes / Math.max(1, directionalTotal) >= 0.75)) {
    action = "SELL";
    strength = "STRONG_SELL";
  } else if (netScore >= 20 && buyVotes > sellVotes) {
    action = "BUY";
    strength = "BUY";
  } else if (netScore <= -20 && sellVotes > buyVotes) {
    action = "SELL";
    strength = "SELL";
  } else {
    action = "WAIT";
    strength = "WAIT_CONFLICT";
  }

  const alignedVotesCount =
    action === "BUY" ? buyVotes : action === "SELL" ? sellVotes : waitVotes;
  const agreementPct =
    activeVotes.length > 0 ? Math.round((alignedVotesCount / activeVotes.length) * 100) : 0;
  const convictionPct = coreEval.isHardHazard
    ? 0
    : action === "WAIT"
      ? Math.max(15, 100 - Math.abs(netScore))
      : clamp(Math.abs(netScore), 25, 99);

  const rawRecommendedRiskPct =
    strength === "STRONG_BUY" || strength === "STRONG_SELL"
      ? 1.0
      : strength === "BUY" || strength === "SELL"
        ? 0.5
        : 0;

  const baseRiskPct =
    action === "BUY" || action === "SELL"
      ? (riskSettings?.riskPctOverride ?? rawRecommendedRiskPct)
      : 0;

  const quantGuard = buildQuantRiskGuard({
    snapshot,
    action,
    baseRiskPct,
    alphaAvailable: alphaEval.alphaAvailable,
    alphaScore: alphaEval.alphaScore,
    alphaBias: alphaEval.alphaBias,
    watchlistRows,
  });

  const effectiveRiskPct = quantGuard.effectiveRiskPct;

  const tradePlan =
    action === "BUY" || action === "SELL"
      ? buildValidTradePlan({
          symbol,
          side: action,
          spotPrice,
          atr,
          recommendedRiskPct: effectiveRiskPct,
          riskSettings,
          fvgLevels: fvgEval.planLevels,
          championLevels: arenaEval.championLevels,
          executiveVerdict,
          lgSetupBox: lg.setupBox,
        })
      : null;

  const alignedNamesEn = activeVotes
    .filter((v) => v.direction === action)
    .map((v) => v.labelEn);
  const alignedNamesFa = activeVotes
    .filter((v) => v.direction === action)
    .map((v) => v.labelFa);

  let headlineEn = "Stay Flat — Wait for Bot Agreement";
  let headlineFa = "صبر کنید — اجماع بات‌ها کامل نیست";
  let reasonEn = `${buyVotes} Buy vs ${sellVotes} Sell (${waitVotes} Wait) across ${activeVotes.length} active engines.`;
  let reasonFa = `از ${activeVotes.length} موتور فعال: ${buyVotes} خرید، ${sellVotes} فروش و ${waitVotes} خنثی.`;

  if (strength === "WAIT_HAZARD") {
    headlineEn = "Stand Aside — External Market Hazard";
    headlineFa = "توقف ورود — ریسک بیرونی بازار فعال است";
    reasonEn = coreEval.hazardReasonEn;
    reasonFa = coreEval.hazardReasonFa;
  } else if (strength === "STRONG_BUY") {
    headlineEn = `High-Conviction Buy Consensus (${buyVotes}/${activeVotes.length} Aligned)`;
    headlineFa = `اجماع قوی خرید (${buyVotes} از ${activeVotes.length} موتور هم‌جهت)`;
    reasonEn = `Aligned bullish conviction from ${alignedNamesEn.join(", ")}.`;
    reasonFa = `هم‌رأیی صعودی بین ${alignedNamesFa.join("، ")}.`;
  } else if (strength === "BUY") {
    headlineEn = `Buy Bias (${buyVotes}/${activeVotes.length} Bullish · Defensive Risk)`;
    headlineFa = `سوگیری خرید (${buyVotes} از ${activeVotes.length} موتور · ریسک کنترل‌شده)`;
    reasonEn = `Bullish lean led by ${alignedNamesEn.join(", ")}${sellVotes > 0 ? ` (${sellVotes} dissenting)` : ""}.`;
    reasonFa = `برتری خرید از سمت ${alignedNamesFa.join("، ")}${sellVotes > 0 ? ` (${sellVotes} موتور مخالف)` : ""}.`;
  } else if (strength === "STRONG_SELL") {
    headlineEn = `High-Conviction Sell Consensus (${sellVotes}/${activeVotes.length} Aligned)`;
    headlineFa = `اجماع قوی فروش (${sellVotes} از ${activeVotes.length} موتور هم‌جهت)`;
    reasonEn = `Aligned bearish conviction from ${alignedNamesEn.join(", ")}.`;
    reasonFa = `هم‌رأیی نزولی بین ${alignedNamesFa.join("، ")}.`;
  } else if (strength === "SELL") {
    headlineEn = `Sell Bias (${sellVotes}/${activeVotes.length} Bearish · Defensive Risk)`;
    headlineFa = `سوگیری فروش (${sellVotes} از ${activeVotes.length} موتور · ریسک کنترل‌شده)`;
    reasonEn = `Bearish lean led by ${alignedNamesEn.join(", ")}${buyVotes > 0 ? ` (${buyVotes} dissenting)` : ""}.`;
    reasonFa = `برتری فروش از سمت ${alignedNamesFa.join("، ")}${buyVotes > 0 ? ` (${buyVotes} موتور مخالف)` : ""}.`;
  }

  const invalidationEn = tradePlan
    ? `Plan invalidated on ${timeframe.toUpperCase()} candle close ${tradePlan.side === "BUY" ? "below" : "above"} ${fmtPrice(tradePlan.stopLoss)}.`
    : executiveVerdict?.topConditionToWatchEn ||
      "Wait for at least 2 bots to align cleanly in the same direction.";
  const invalidationFa = tradePlan
    ? `ابطال پلن با کلوز کندل ${timeframe.toUpperCase()} ${tradePlan.side === "BUY" ? "زیر" : "بالای"} ${fmtPrice(tradePlan.stopLoss)}.`
    : executiveVerdict?.topConditionToWatchFa ||
      "منتظر هم‌جهت شدن حداقل ۲ ربات در یک جهت مشخص بمانید.";

  return {
    symbol,
    timeframe,
    spotPrice,
    action,
    strength,
    netScore,
    convictionPct,
    buyVotes,
    sellVotes,
    waitVotes,
    activeEnginesCount: activeVotes.length,
    alignedVotesCount,
    agreementPct,
    isHardHazard: coreEval.isHardHazard,
    headlineEn,
    headlineFa,
    reasonEn,
    reasonFa,
    invalidationEn,
    invalidationFa,
    votes,
    tradePlan,
    quantGuard,
    checklistDoneCount,
    checklistTotalCount,
  };
}

export function formatTradePlanClipboardText(
  consensus: UnifiedBotConsensus,
  lang: "fa" | "en"
): string {
  const tf = consensus.timeframe.toUpperCase();
  if (!consensus.tradePlan) {
    return lang === "fa"
      ? `رادار مارکت | ${consensus.symbol} (${tf})\nتصمیم اجماع: صبر (WAIT)\nدلیل: ${consensus.reasonFa}`
      : `Radar Market | ${consensus.symbol} (${tf})\nUnified Consensus: WAIT\nReason: ${consensus.reasonEn}`;
  }
  const p = consensus.tradePlan;
  const g = consensus.quantGuard;
  const sideLabel =
    lang === "fa"
      ? p.side === "BUY"
        ? "خرید (BUY)"
        : "فروش (SELL)"
      : p.side;
  const sizeStr = p.positionRisk
    ? `${p.positionRisk.lotSize.toFixed(2)} ${p.positionRisk.unitLabel} ($${p.positionRisk.riskUsd.toFixed(0)} / ${p.positionRisk.riskPct.toFixed(2)}%)`
    : `${p.recommendedRiskPct}% risk`;

  if (lang === "fa") {
    const lines = [
      `رادار مارکت | پلن اجماع بات‌ها — ${consensus.symbol} (${tf})`,
      `تصمیم: ${sideLabel} (${consensus.alignedVotesCount}/${consensus.activeEnginesCount} موتور هم‌رأی · امتیاز ${consensus.netScore > 0 ? "+" : ""}${consensus.netScore})`,
      `ورود (Entry): ${fmtPrice(p.entry)}`,
      `حد ضرر (SL): ${fmtPrice(p.stopLoss)} (${p.stopDistancePct.toFixed(2)}%)`,
      `هدف ۱ (TP1): ${fmtPrice(p.tp1)} (${p.rr1.toFixed(1)}R)`,
      `هدف ۲ (TP2): ${fmtPrice(p.tp2)} (${p.rr2.toFixed(1)}R)`,
      `حجم پیشنهادی: ${sizeStr}`,
    ];
    if (g.trimmed && g.alertsFa[0]) {
      lines.push(`گارد ریسک کوانت (-${g.trimPct}٪): ${g.alertsFa[0]}`);
    }
    lines.push(`شرط ابطال: ${consensus.invalidationFa}`);
    return lines.join("\n");
  }

  const lines = [
    `Radar Market | Unified Bot Plan — ${consensus.symbol} (${tf})`,
    `Call: ${sideLabel} (${consensus.alignedVotesCount}/${consensus.activeEnginesCount} engines aligned · Score ${consensus.netScore > 0 ? "+" : ""}${consensus.netScore})`,
    `Entry: ${fmtPrice(p.entry)}`,
    `Stop Loss: ${fmtPrice(p.stopLoss)} (${p.stopDistancePct.toFixed(2)}%)`,
    `TP1: ${fmtPrice(p.tp1)} (${p.rr1.toFixed(1)}R)`,
    `TP2: ${fmtPrice(p.tp2)} (${p.rr2.toFixed(1)}R)`,
    `Size: ${sizeStr}`,
  ];
  if (g.trimmed && g.alertsEn[0]) {
    lines.push(`Quant Risk Guard (-${g.trimPct}%): ${g.alertsEn[0]}`);
  }
  lines.push(`Invalidation: ${consensus.invalidationEn}`);
  return lines.join("\n");
}
