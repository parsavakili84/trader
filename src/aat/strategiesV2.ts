/**
 * Quantitative Strategy Registry & Independent Backtest Lab (AAT v2.0).
 *
 * Extends the 5 core AAT v1.0 strategies with 3 institutional strategy families
 * (Bollinger-Keltner Squeeze Breakout, VWAP / Volume Profile Value Area, Relative Strength Rotation)
 * plus a strictly causal, net-of-cost chronological backtest runner.
 */

import type { OhlcBar } from "../quant/types";
import { buildAdvancedMarketContext, type AatAdvancedMarketContext, type AatDetailedRegime } from "./marketContext";
import type { AatStrategyId } from "./types";

export type StrategyV2Id =
  | AatStrategyId
  | "BOLLINGER_KELTNER_SQUEEZE"
  | "VWAP_PROFILE"
  | "RELATIVE_STRENGTH_ROTATION";

export type StrategyTier = "CORE" | "ADVANCED" | "EXPERIMENTAL";

export interface StrategyRegistryEntry {
  id: StrategyV2Id;
  tier: StrategyTier;
  version: string;
  labelEn: string;
  labelFa: string;
  suitableRegimes: AatDetailedRegime[];
  avoidRegimes: AatDetailedRegime[];
  holdingHorizon: "1h" | "4h" | "24h";
  riskProfile: "CONSERVATIVE" | "MODERATE" | "TACTICAL";
  description: string;
}

export const STRATEGY_REGISTRY_V2: StrategyRegistryEntry[] = [
  {
    id: "TREND_FOLLOWING",
    tier: "CORE",
    version: "2.0.0",
    labelEn: "Trend Following (EMA Stack)",
    labelFa: "دنباله‌روی روند (میانگین‌ها)",
    suitableRegimes: ["STRONG_BULL_TREND", "WEAK_BULL_TREND"],
    avoidRegimes: ["SIDEWAYS_RANGE", "STRONG_BEAR_TREND", "ABNORMAL_MARKET_CONDITIONS"],
    holdingHorizon: "24h",
    riskProfile: "MODERATE",
    description: "Follows aligned EMA12/26 > SMA50 structure in verified bullish regimes.",
  },
  {
    id: "MOMENTUM",
    tier: "CORE",
    version: "2.0.0",
    labelEn: "Cross-Bar Momentum",
    labelFa: "مومنتوم چندکندلی",
    suitableRegimes: ["STRONG_BULL_TREND", "VOLATILITY_EXPANSION"],
    avoidRegimes: ["STRONG_BEAR_TREND", "HIGH_VOLATILITY", "ABNORMAL_MARKET_CONDITIONS"],
    holdingHorizon: "4h",
    riskProfile: "MODERATE",
    description: "Captures persistent 10-bar velocity while avoiding overbought exhaustion.",
  },
  {
    id: "MEAN_REVERSION",
    tier: "CORE",
    version: "2.0.0",
    labelEn: "Bollinger Mean Reversion",
    labelFa: "بازگشت به میانگین بولینگر",
    suitableRegimes: ["SIDEWAYS_RANGE", "LOW_VOLATILITY"],
    avoidRegimes: ["STRONG_BEAR_TREND", "VOLATILITY_EXPANSION", "ABNORMAL_MARKET_CONDITIONS"],
    holdingHorizon: "4h",
    riskProfile: "CONSERVATIVE",
    description: "Buys extreme negative deviations only outside strong bearish trends.",
  },
  {
    id: "BREAKOUT",
    tier: "CORE",
    version: "2.0.0",
    labelEn: "Volume-Confirmed Breakout",
    labelFa: "شکست با تایید حجم",
    suitableRegimes: ["VOLATILITY_EXPANSION", "STRONG_BULL_TREND", "VOLATILITY_CONTRACTION"],
    avoidRegimes: ["LOW_VOLATILITY", "STRONG_BEAR_TREND", "ABNORMAL_MARKET_CONDITIONS"],
    holdingHorizon: "4h",
    riskProfile: "TACTICAL",
    description: "Requires 20-bar high clearance supported by >=1.25x relative volume.",
  },
  {
    id: "VOLATILITY_ADAPTIVE",
    tier: "CORE",
    version: "2.0.0",
    labelEn: "Volatility Adaptive Filter",
    labelFa: "فیلتر تطبیقی نوسان",
    suitableRegimes: ["VOLATILITY_CONTRACTION", "LOW_VOLATILITY", "WEAK_BULL_TREND"],
    avoidRegimes: ["HIGH_VOLATILITY", "ABNORMAL_MARKET_CONDITIONS"],
    holdingHorizon: "4h",
    riskProfile: "CONSERVATIVE",
    description: "Stands aside during volatility shocks and participates on calm transitions.",
  },
  {
    id: "BOLLINGER_KELTNER_SQUEEZE",
    tier: "ADVANCED",
    version: "2.0.0",
    labelEn: "BB-KC Volatility Squeeze",
    labelFa: "فشردگی بولینگر-کلتنر",
    suitableRegimes: ["VOLATILITY_CONTRACTION", "VOLATILITY_EXPANSION"],
    avoidRegimes: ["STRONG_BEAR_TREND", "ABNORMAL_MARKET_CONDITIONS"],
    holdingHorizon: "4h",
    riskProfile: "TACTICAL",
    description: "Targets directional releases when Bollinger Bands compress inside Keltner Channels.",
  },
  {
    id: "VWAP_PROFILE",
    tier: "ADVANCED",
    version: "2.0.0",
    labelEn: "VWAP & OHLCV Value Area",
    labelFa: "VWAP و پروفایل حجم تقریبی",
    suitableRegimes: ["SIDEWAYS_RANGE", "WEAK_BULL_TREND", "STRONG_BULL_TREND"],
    avoidRegimes: ["STRONG_BEAR_TREND", "ABNORMAL_MARKET_CONDITIONS"],
    holdingHorizon: "4h",
    riskProfile: "CONSERVATIVE",
    description: "Reclaims OHLCV-approximated VAL/POC with VWAP alignment (proxy, not true L2).",
  },
  {
    id: "RELATIVE_STRENGTH_ROTATION",
    tier: "EXPERIMENTAL",
    version: "2.0.0",
    labelEn: "Cross-Asset RS Rotation",
    labelFa: "چرخش قدرت نسبی دارایی‌ها",
    suitableRegimes: ["STRONG_BULL_TREND", "WEAK_BULL_TREND", "VOLATILITY_EXPANSION"],
    avoidRegimes: ["STRONG_BEAR_TREND", "ABNORMAL_MARKET_CONDITIONS"],
    holdingHorizon: "24h",
    riskProfile: "TACTICAL",
    description: "Favors the highest risk-adjusted momentum leader across the spot watchlist.",
  },
];

export interface ExtendedStrategySignal {
  strategyId: StrategyV2Id;
  symbol: string;
  action: "BUY" | "SELL" | "HOLD" | "NO_TRADE";
  strength: number;
  suggestedStopPct: number;
  suggestedTakeProfitPct: number;
  reason: string;
  regimeCompatible: boolean;
}

export interface RelativeStrengthRankItem {
  symbol: string;
  roc10Pct: number;
  roc24Pct: number;
  realizedVolPct: number;
  riskAdjustedScore: number;
  rank: number;
}

export function computeRelativeStrengthRanking(
  seriesMap: Record<string, OhlcBar[]>
): RelativeStrengthRankItem[] {
  const items: Omit<RelativeStrengthRankItem, "rank">[] = [];
  for (const [symbol, bars] of Object.entries(seriesMap)) {
    if (bars.length < 26) continue;
    const last = bars[bars.length - 1].close;
    const c10 = bars[bars.length - 11].close;
    const c24 = bars[bars.length - 25].close;
    const roc10Pct = c10 > 0 ? ((last - c10) / c10) * 100 : 0;
    const roc24Pct = c24 > 0 ? ((last - c24) / c24) * 100 : 0;
    const rets: number[] = [];
    for (let i = bars.length - 24; i < bars.length; i++) {
      if (bars[i - 1].close > 0) rets.push((bars[i].close - bars[i - 1].close) / bars[i - 1].close);
    }
    const mean = rets.reduce((s, r) => s + r, 0) / Math.max(1, rets.length);
    const std = Math.sqrt(rets.reduce((s, r) => s + (r - mean) ** 2, 0) / Math.max(1, rets.length));
    const realizedVolPct = Math.max(0.25, std * 100 * Math.sqrt(24));
    const composite = 0.55 * roc10Pct + 0.45 * roc24Pct;
    const riskAdjustedScore = Math.round((composite / realizedVolPct) * 100) / 100;
    items.push({
      symbol,
      roc10Pct: Math.round(roc10Pct * 100) / 100,
      roc24Pct: Math.round(roc24Pct * 100) / 100,
      realizedVolPct: Math.round(realizedVolPct * 100) / 100,
      riskAdjustedScore,
    });
  }
  items.sort((a, b) => b.riskAdjustedScore - a.riskAdjustedScore);
  return items.map((it, idx) => ({ ...it, rank: idx + 1 }));
}

export function isStrategyRegimeCompatible(strategyId: StrategyV2Id, regime: AatDetailedRegime): boolean {
  const entry = STRATEGY_REGISTRY_V2.find((s) => s.id === strategyId);
  if (!entry) return true;
  if (entry.avoidRegimes.includes(regime)) return false;
  return true;
}

export function evaluateExtendedStrategies(params: {
  symbol: string;
  context: AatAdvancedMarketContext;
  rsRankItem?: RelativeStrengthRankItem | null;
}): ExtendedStrategySignal[] {
  const { symbol, context, rsRankItem } = params;
  const volAtr = Math.min(0.06, Math.max(0.008, context.volatility.atrPct / 100));
  const px = context.lastPrice;

  // 1. BB-KC Squeeze
  const squeezeMeta = STRATEGY_REGISTRY_V2.find((s) => s.id === "BOLLINGER_KELTNER_SQUEEZE")!;
  const squeezeCompat = !squeezeMeta.avoidRegimes.includes(context.detailedRegime);
  const squeezeSig: ExtendedStrategySignal = (() => {
    if (
      context.volatility.squeezeActive &&
      context.momentum.macdHistPct > 0.015 &&
      context.momentum.acceleration > 0 &&
      squeezeCompat
    ) {
      return {
        strategyId: "BOLLINGER_KELTNER_SQUEEZE",
        symbol,
        action: "BUY",
        strength: 0.68,
        suggestedStopPct: volAtr * 1.7,
        suggestedTakeProfitPct: volAtr * 3.8,
        reason: `BB-KC squeeze tilting bullish (MACD hist +${context.momentum.macdHistPct.toFixed(3)}%, accel +${context.momentum.acceleration.toFixed(2)}).`,
        regimeCompatible: squeezeCompat,
      };
    }
    if (context.volatility.squeezeActive && context.momentum.macdHistPct < -0.02) {
      return {
        strategyId: "BOLLINGER_KELTNER_SQUEEZE",
        symbol,
        action: "SELL",
        strength: 0.62,
        suggestedStopPct: volAtr * 1.6,
        suggestedTakeProfitPct: volAtr * 3.2,
        reason: `BB-KC squeeze breaking downward (MACD hist ${context.momentum.macdHistPct.toFixed(3)}%).`,
        regimeCompatible: squeezeCompat,
      };
    }
    return {
      strategyId: "BOLLINGER_KELTNER_SQUEEZE",
      symbol,
      action: "NO_TRADE",
      strength: 0.1,
      suggestedStopPct: volAtr * 1.8,
      suggestedTakeProfitPct: volAtr * 3.6,
      reason: context.volatility.squeezeActive ? "Squeeze active; awaiting directional ignition." : "No active BB-KC squeeze.",
      regimeCompatible: squeezeCompat,
    };
  })();

  // 2. VWAP & OHLCV-approximated Value Area
  const vwapMeta = STRATEGY_REGISTRY_V2.find((s) => s.id === "VWAP_PROFILE")!;
  const vwapCompat = !vwapMeta.avoidRegimes.includes(context.detailedRegime);
  const vwapSig: ExtendedStrategySignal = (() => {
    const aboveVwap = px >= context.volume.vwap24h * 0.999;
    const nearVal = context.volume.valPriceApprox > 0 && px <= context.volume.pocPriceApprox && px >= context.volume.valPriceApprox * 0.995;
    if (aboveVwap && nearVal && context.volume.mfi14 >= 42 && context.volume.mfi14 <= 72 && vwapCompat) {
      return {
        strategyId: "VWAP_PROFILE",
        symbol,
        action: "BUY",
        strength: 0.61,
        suggestedStopPct: volAtr * 1.6,
        suggestedTakeProfitPct: volAtr * 3.1,
        reason: `Price reclaiming VWAP ($${context.volume.vwap24h.toFixed(2)}) near OHLCV-approx VAL/POC ($${context.volume.pocPriceApprox.toFixed(2)}).`,
        regimeCompatible: vwapCompat,
      };
    }
    if (context.volume.vahPriceApprox > 0 && px > context.volume.vahPriceApprox * 1.008 && context.momentum.rsi14 > 70) {
      return {
        strategyId: "VWAP_PROFILE",
        symbol,
        action: "SELL",
        strength: 0.58,
        suggestedStopPct: volAtr * 1.5,
        suggestedTakeProfitPct: volAtr * 2.8,
        reason: `Extended above OHLCV-approx VAH ($${context.volume.vahPriceApprox.toFixed(2)}) with RSI ${context.momentum.rsi14.toFixed(1)}.`,
        regimeCompatible: vwapCompat,
      };
    }
    return {
      strategyId: "VWAP_PROFILE",
      symbol,
      action: "NO_TRADE",
      strength: 0.1,
      suggestedStopPct: volAtr * 1.7,
      suggestedTakeProfitPct: volAtr * 3.0,
      reason: `Neutral vs VWAP ($${context.volume.vwap24h.toFixed(2)}) & approx POC ($${context.volume.pocPriceApprox.toFixed(2)}).`,
      regimeCompatible: vwapCompat,
    };
  })();

  // 3. Relative Strength Rotation (Experimental)
  const rsMeta = STRATEGY_REGISTRY_V2.find((s) => s.id === "RELATIVE_STRENGTH_ROTATION")!;
  const rsCompat = !rsMeta.avoidRegimes.includes(context.detailedRegime);
  const rsSig: ExtendedStrategySignal = (() => {
    if (rsRankItem && rsRankItem.rank === 1 && rsRankItem.riskAdjustedScore >= 0.45 && context.trend.direction === "BULL" && rsCompat) {
      return {
        strategyId: "RELATIVE_STRENGTH_ROTATION",
        symbol,
        action: "BUY",
        strength: 0.57,
        suggestedStopPct: volAtr * 2.0,
        suggestedTakeProfitPct: volAtr * 3.8,
        reason: `Watchlist #1 RS leader (score ${rsRankItem.riskAdjustedScore.toFixed(2)}, 24h ROC ${rsRankItem.roc24Pct.toFixed(2)}%).`,
        regimeCompatible: rsCompat,
      };
    }
    if (rsRankItem && rsRankItem.riskAdjustedScore <= -0.6) {
      return {
        strategyId: "RELATIVE_STRENGTH_ROTATION",
        symbol,
        action: "SELL",
        strength: 0.54,
        suggestedStopPct: volAtr * 1.7,
        suggestedTakeProfitPct: volAtr * 3.0,
        reason: `Laggard RS score (${rsRankItem.riskAdjustedScore.toFixed(2)}); favoring cash rotation.`,
        regimeCompatible: rsCompat,
      };
    }
    return {
      strategyId: "RELATIVE_STRENGTH_ROTATION",
      symbol,
      action: "NO_TRADE",
      strength: 0.1,
      suggestedStopPct: volAtr * 1.9,
      suggestedTakeProfitPct: volAtr * 3.5,
      reason: rsRankItem ? `RS rank #${rsRankItem.rank} (score ${rsRankItem.riskAdjustedScore.toFixed(2)}).` : "Single-asset mode; RS unavailable.",
      regimeCompatible: rsCompat,
    };
  })();

  return [squeezeSig, vwapSig, rsSig];
}

export interface StrategyBacktestResult {
  strategyId: StrategyV2Id;
  barsEvaluated: number;
  trades: number;
  winRatePct: number;
  netReturnPct: number;
  maxDrawdownPct: number;
  profitFactor: number | null;
  sharpeApprox: number | null;
  sampleSufficient: boolean;
  note: string;
}

function r2(v: number): number {
  return Math.round((Number.isFinite(v) ? v : 0) * 100) / 100;
}

function computeSimpleSignal(strategyId: StrategyV2Id, window: OhlcBar[]): "BUY" | "SELL" | "NONE" {
  const n = window.length;
  if (n < 52) return "NONE";
  const closes = window.map((b) => b.close);
  const last = closes[n - 1];
  const s20 = closes.slice(-20).reduce((s, x) => s + x, 0) / 20;
  const s50 = closes.slice(-50).reduce((s, x) => s + x, 0) / 50;
  const bbStd = Math.sqrt(closes.slice(-20).reduce((s, x) => s + (x - s20) ** 2, 0) / 20);
  const z = bbStd > 1e-12 ? (last - s20) / bbStd : 0;
  const mom10 = closes[n - 11] > 0 ? (last - closes[n - 11]) / closes[n - 11] : 0;

  let gains = 0;
  let losses = 0;
  for (let i = n - 14; i < n; i++) {
    const d = closes[i] - closes[i - 1];
    if (d >= 0) gains += d;
    else losses -= d;
  }
  const rsi14 = losses <= 1e-12 ? 100 : 100 - 100 / (1 + gains / losses);

  switch (strategyId) {
    case "TREND_FOLLOWING":
      return s20 > s50 * 1.002 && last > s20 ? "BUY" : s20 < s50 * 0.998 ? "SELL" : "NONE";
    case "MOMENTUM":
      return mom10 > 0.015 && rsi14 > 52 && rsi14 < 74 ? "BUY" : mom10 < -0.018 || rsi14 > 78 ? "SELL" : "NONE";
    case "MEAN_REVERSION":
      return z < -1.8 && rsi14 < 36 ? "BUY" : z > 1.8 && rsi14 > 66 ? "SELL" : "NONE";
    case "BREAKOUT": {
      const prevHi = Math.max(...window.slice(-21, -1).map((b) => b.high));
      const prevLo = Math.min(...window.slice(-21, -1).map((b) => b.low));
      return last > prevHi ? "BUY" : last < prevLo ? "SELL" : "NONE";
    }
    case "VOLATILITY_ADAPTIVE": {
      const atr = window.slice(-14).reduce((s, b) => s + (b.high - b.low), 0) / 14 / last;
      if (atr > 0.032) return "NONE";
      return last > s20 && s20 > s50 ? "BUY" : last < s20 ? "SELL" : "NONE";
    }
    case "BOLLINGER_KELTNER_SQUEEZE": {
      const atr = window.slice(-20).reduce((s, b) => s + (b.high - b.low), 0) / 20;
      const squeezed = 4 * bbStd < 3.0 * atr;
      return squeezed && mom10 > 0.008 ? "BUY" : mom10 < -0.015 ? "SELL" : "NONE";
    }
    case "VWAP_PROFILE": {
      const vSlice = window.slice(-24);
      const pv = vSlice.reduce((s, b) => s + ((b.high + b.low + b.close) / 3) * b.volume, 0);
      const vs = vSlice.reduce((s, b) => s + b.volume, 0);
      const vwap = vs > 0 ? pv / vs : last;
      return last > vwap && rsi14 > 45 && rsi14 < 68 ? "BUY" : last < vwap * 0.992 ? "SELL" : "NONE";
    }
    case "RELATIVE_STRENGTH_ROTATION": {
      const ctx = buildAdvancedMarketContext({ symbol: "BT", bars1h: window.slice(-80) });
      return ctx.trend.direction === "BULL" && ctx.momentum.roc10Pct > 1.2
        ? "BUY"
        : ctx.trend.direction === "BEAR"
          ? "SELL"
          : "NONE";
    }
    default:
      return "NONE";
  }
}

/**
 * Strictly causal chronological per-strategy backtest (next-bar open execution, costs deducted,
 * adverse-first intra-bar stop evaluation).
 */
export function runIndependentStrategyBacktest(params: {
  strategyId: StrategyV2Id;
  bars: OhlcBar[];
  feeBps?: number;
  slippageBps?: number;
}): StrategyBacktestResult {
  const { strategyId, bars } = params;
  const costFrac = ((params.feeBps ?? 10) + (params.slippageBps ?? 5)) / 10_000;
  if (bars.length < 70) {
    return {
      strategyId,
      barsEvaluated: bars.length,
      trades: 0,
      winRatePct: 0,
      netReturnPct: 0,
      maxDrawdownPct: 0,
      profitFactor: null,
      sharpeApprox: null,
      sampleSufficient: false,
      note: "Insufficient OHLCV bars (<70) for independent backtest.",
    };
  }

  let eq = 1.0;
  let peak = 1.0;
  let maxDd = 0;
  let inPos = false;
  let entryPx = 0;
  let stopPx = 0;
  let tpPx = 0;
  const tradeRets: number[] = [];

  for (let i = 55; i < bars.length - 1; i++) {
    const cur = bars[i];
    const nextBar = bars[i + 1];

    if (inPos) {
      // Adverse-first intrabar SL/TP check with realistic gap-through stop fill
      if (cur.low <= stopPx) {
        const execStop = Math.min(cur.open > 0 ? cur.open : stopPx, stopPx);
        const ret = (execStop * (1 - costFrac) - entryPx) / entryPx;
        eq *= Math.max(0.5, 1 + ret);
        tradeRets.push(ret);
        inPos = false;
      } else if (cur.high >= tpPx) {
        const ret = (tpPx * (1 - costFrac) - entryPx) / entryPx;
        eq *= Math.max(0.5, 1 + ret);
        tradeRets.push(ret);
        inPos = false;
      }
    }

    const sig = computeSimpleSignal(strategyId, bars.slice(Math.max(0, i - 80), i + 1));
    if (!inPos && sig === "BUY" && nextBar.open > 0) {
      entryPx = nextBar.open * (1 + costFrac);
      stopPx = entryPx * 0.97;
      tpPx = entryPx * 1.055;
      inPos = true;
    } else if (inPos && sig === "SELL" && nextBar.open > 0) {
      const exitPx = nextBar.open * (1 - costFrac);
      const ret = (exitPx - entryPx) / entryPx;
      eq *= Math.max(0.5, 1 + ret);
      tradeRets.push(ret);
      inPos = false;
    }

    if (eq > peak) peak = eq;
    const dd = (peak - eq) / peak;
    if (dd > maxDd) maxDd = dd;
  }

  // Close open mark at final bar
  if (inPos) {
    const lastPx = bars[bars.length - 1].close * (1 - costFrac);
    const ret = (lastPx - entryPx) / entryPx;
    eq *= Math.max(0.5, 1 + ret);
    tradeRets.push(ret);
  }

  const wins = tradeRets.filter((r) => r > 0);
  const losses = tradeRets.filter((r) => r <= 0);
  const grossWin = wins.reduce((s, r) => s + r, 0);
  const grossLoss = Math.abs(losses.reduce((s, r) => s + r, 0));
  const pf = grossLoss > 1e-6 ? r2(grossWin / grossLoss) : grossWin > 0 ? 99 : null;
  const mean = tradeRets.reduce((s, r) => s + r, 0) / Math.max(1, tradeRets.length);
  const std = Math.sqrt(tradeRets.reduce((s, r) => s + (r - mean) ** 2, 0) / Math.max(1, tradeRets.length));
  const sharpe = tradeRets.length >= 6 && std > 1e-6 ? r2((mean / std) * Math.sqrt(tradeRets.length)) : null;

  return {
    strategyId,
    barsEvaluated: bars.length - 55,
    trades: tradeRets.length,
    winRatePct: tradeRets.length > 0 ? r2((wins.length / tradeRets.length) * 100) : 0,
    netReturnPct: r2((eq - 1) * 100),
    maxDrawdownPct: r2(maxDd * 100),
    profitFactor: pf,
    sharpeApprox: sharpe,
    sampleSufficient: tradeRets.length >= 8,
    note: `Next-bar open fills with ${(costFrac * 10_000).toFixed(0)} bps fee+slippage per side.`,
  };
}
