/**
 * Strategy Engine for AAT v1.0.0 — 5 approved spot-only quantitative strategies.
 * Every strategy allows NO_TRADE as a valid decision (never forces trading).
 */

import type { OhlcBar } from "../quant/types";
import type { AatMarketRegime, AatStrategyId, AatStrategySignal } from "./types";

function sma(vals: number[], period: number): number {
  const slice = vals.slice(-period);
  return slice.length > 0 ? slice.reduce((s, v) => s + v, 0) / slice.length : 0;
}

function ema(vals: number[], period: number): number {
  if (vals.length === 0) return 0;
  const k = 2 / (period + 1);
  let out = vals[0];
  for (let i = 1; i < vals.length; i++) out = vals[i] * k + out * (1 - k);
  return out;
}

function rsi(closes: number[], period = 14): number {
  if (closes.length < period + 1) return 50;
  let g = 0;
  let l = 0;
  for (let i = closes.length - period; i < closes.length; i++) {
    const d = closes[i] - closes[i - 1];
    if (d >= 0) g += d;
    else l -= d;
  }
  if (l <= 1e-12) return g > 0 ? 100 : 50;
  return 100 - 100 / (1 + g / l);
}

function atrPct(bars: OhlcBar[], period = 14): number {
  if (bars.length < period + 1) return 0.015;
  let sum = 0;
  for (let i = bars.length - period; i < bars.length; i++) {
    const h = bars[i].high;
    const l = bars[i].low;
    const pc = bars[i - 1].close;
    sum += Math.max(h - l, Math.abs(h - pc), Math.abs(l - pc));
  }
  const last = bars[bars.length - 1].close;
  return last > 0 ? sum / period / last : 0.015;
}

export function evaluateAllStrategies(
  symbol: string,
  bars: OhlcBar[],
  regime: AatMarketRegime
): AatStrategySignal[] {
  if (bars.length < 52) {
    return (
      ["MOMENTUM", "MEAN_REVERSION", "TREND_FOLLOWING", "BREAKOUT", "VOLATILITY_ADAPTIVE"] as AatStrategyId[]
    ).map((strategyId) => ({
      strategyId,
      symbol,
      action: "NO_TRADE",
      strength: 0,
      suggestedStopPct: 0.025,
      suggestedTakeProfitPct: 0.05,
      reason: "Insufficient validated bars (<52).",
    }));
  }

  const closes = bars.map((b) => b.close);
  const highs = bars.map((b) => b.high);
  const lows = bars.map((b) => b.low);
  const vols = bars.map((b) => b.volume);
  const last = closes[closes.length - 1];
  const volAtr = Math.min(0.06, Math.max(0.008, atrPct(bars, 14)));
  const r = rsi(closes, 14);
  const e12 = ema(closes.slice(-60), 12);
  const e26 = ema(closes.slice(-80), 26);
  const s20 = sma(closes, 20);
  const s50 = sma(closes, 50);
  const mom10 = closes[closes.length - 11] > 0 ? (last - closes[closes.length - 11]) / closes[closes.length - 11] : 0;
  const volMa20 = sma(vols.slice(0, -1), 20);
  const volRatio = volMa20 > 0 ? vols[vols.length - 1] / volMa20 : 1;

  // Bollinger Band z-score
  const bbSlice = closes.slice(-20);
  const bbStd = Math.sqrt(bbSlice.reduce((s, v) => s + (v - s20) ** 2, 0) / 20);
  const zScore = bbStd > 1e-12 ? (last - s20) / bbStd : 0;

  // 1. Momentum
  const momentum: AatStrategySignal = (() => {
    if (mom10 > 0.015 && r > 52 && r < 74) {
      return {
        strategyId: "MOMENTUM",
        symbol,
        action: "BUY",
        strength: Math.min(1, 0.45 + mom10 * 10),
        suggestedStopPct: volAtr * 1.8,
        suggestedTakeProfitPct: volAtr * 3.6,
        reason: `Positive 10-bar momentum (+${(mom10 * 100).toFixed(2)}%) with healthy RSI ${r.toFixed(1)}.`,
      };
    }
    if (mom10 < -0.02 || r > 78) {
      return {
        strategyId: "MOMENTUM",
        symbol,
        action: "SELL",
        strength: Math.min(1, 0.55 + Math.abs(mom10) * 6),
        suggestedStopPct: volAtr * 1.6,
        suggestedTakeProfitPct: volAtr * 3.0,
        reason: mom10 < -0.02 ? `Momentum deterioration (${(mom10 * 100).toFixed(2)}%).` : `Overbought RSI ${r.toFixed(1)}.`,
      };
    }
    return {
      strategyId: "MOMENTUM",
      symbol,
      action: "NO_TRADE",
      strength: 0.1,
      suggestedStopPct: volAtr * 1.8,
      suggestedTakeProfitPct: volAtr * 3.4,
      reason: `Neutral momentum (${(mom10 * 100).toFixed(2)}%, RSI ${r.toFixed(1)}).`,
    };
  })();

  // 2. Mean Reversion (best in SIDEWAYS_RANGE)
  const meanReversion: AatStrategySignal = (() => {
    if (zScore < -1.85 && r < 34 && regime !== "TRENDING_BEAR") {
      return {
        strategyId: "MEAN_REVERSION",
        symbol,
        action: "BUY",
        strength: Math.min(1, 0.5 + Math.abs(zScore + 1.5) * 0.25),
        suggestedStopPct: volAtr * 1.6,
        suggestedTakeProfitPct: volAtr * 2.8,
        reason: `Oversold deviation (BB z=${zScore.toFixed(2)}, RSI ${r.toFixed(1)}) in ${regime}.`,
      };
    }
    if (zScore > 1.95 && r > 68) {
      return {
        strategyId: "MEAN_REVERSION",
        symbol,
        action: "SELL",
        strength: Math.min(1, 0.5 + (zScore - 1.5) * 0.25),
        suggestedStopPct: volAtr * 1.5,
        suggestedTakeProfitPct: volAtr * 2.5,
        reason: `Extended above mean (BB z=${zScore.toFixed(2)}, RSI ${r.toFixed(1)}).`,
      };
    }
    return {
      strategyId: "MEAN_REVERSION",
      symbol,
      action: "NO_TRADE",
      strength: 0.1,
      suggestedStopPct: volAtr * 1.6,
      suggestedTakeProfitPct: volAtr * 2.6,
      reason: `Price within normal band (z=${zScore.toFixed(2)}).`,
    };
  })();

  // 3. Trend Following
  const trendFollowing: AatStrategySignal = (() => {
    if (e12 > e26 && last > s50 && regime === "TRENDING_BULL") {
      return {
        strategyId: "TREND_FOLLOWING",
        symbol,
        action: "BUY",
        strength: Math.min(1, 0.55 + ((e12 - e26) / e26) * 20),
        suggestedStopPct: volAtr * 2.2,
        suggestedTakeProfitPct: volAtr * 4.2,
        reason: `Bullish EMA12>EMA26 above SMA50 in TRENDING_BULL regime.`,
      };
    }
    if (e12 < e26 && last < s50) {
      return {
        strategyId: "TREND_FOLLOWING",
        symbol,
        action: "SELL",
        strength: Math.min(1, 0.55 + ((e26 - e12) / e26) * 20),
        suggestedStopPct: volAtr * 2.0,
        suggestedTakeProfitPct: volAtr * 3.5,
        reason: `Bearish trend structure (EMA12<EMA26, price<SMA50).`,
      };
    }
    return {
      strategyId: "TREND_FOLLOWING",
      symbol,
      action: "HOLD",
      strength: 0.2,
      suggestedStopPct: volAtr * 2.0,
      suggestedTakeProfitPct: volAtr * 3.8,
      reason: `Mixed MA alignment; waiting for clear trend confirmation.`,
    };
  })();

  // 4. Breakout
  const prevHigh20 = Math.max(...highs.slice(-21, -1));
  const prevLow20 = Math.min(...lows.slice(-21, -1));
  const breakout: AatStrategySignal = (() => {
    if (last > prevHigh20 && volRatio >= 1.25) {
      return {
        strategyId: "BREAKOUT",
        symbol,
        action: "BUY",
        strength: Math.min(1, 0.6 + (volRatio - 1) * 0.25),
        suggestedStopPct: volAtr * 1.9,
        suggestedTakeProfitPct: volAtr * 4.0,
        reason: `20-bar high breakout confirmed with ${volRatio.toFixed(2)}x relative volume.`,
      };
    }
    if (last < prevLow20 && volRatio >= 1.15) {
      return {
        strategyId: "BREAKOUT",
        symbol,
        action: "SELL",
        strength: Math.min(1, 0.55 + (volRatio - 1) * 0.2),
        suggestedStopPct: volAtr * 1.7,
        suggestedTakeProfitPct: volAtr * 3.2,
        reason: `20-bar breakdown on ${volRatio.toFixed(2)}x volume.`,
      };
    }
    return {
      strategyId: "BREAKOUT",
      symbol,
      action: "NO_TRADE",
      strength: 0.1,
      suggestedStopPct: volAtr * 1.9,
      suggestedTakeProfitPct: volAtr * 3.8,
      reason: `Inside 20-bar range (vol ratio ${volRatio.toFixed(2)}x).`,
    };
  })();

  // 5. Volatility Adaptive
  const volAdaptive: AatStrategySignal = (() => {
    if (regime === "HIGH_VOLATILITY") {
      return {
        strategyId: "VOLATILITY_ADAPTIVE",
        symbol,
        action: "NO_TRADE",
        strength: 0.05,
        suggestedStopPct: volAtr * 2.5,
        suggestedTakeProfitPct: volAtr * 4.5,
        reason: `High-volatility shock active (ATR ${(volAtr * 100).toFixed(2)}%); standing aside to preserve capital.`,
      };
    }
    if (regime === "LOW_VOLATILITY_SQUEEZE" && e12 > e26 && last > s20) {
      return {
        strategyId: "VOLATILITY_ADAPTIVE",
        symbol,
        action: "BUY",
        strength: 0.58,
        suggestedStopPct: volAtr * 1.7,
        suggestedTakeProfitPct: volAtr * 3.8,
        reason: `Early upward tilt exiting low-volatility squeeze (ATR ${(volAtr * 100).toFixed(2)}%).`,
      };
    }
    return {
      strategyId: "VOLATILITY_ADAPTIVE",
      symbol,
      action: "HOLD",
      strength: 0.2,
      suggestedStopPct: volAtr * 2.0,
      suggestedTakeProfitPct: volAtr * 3.6,
      reason: `Volatility normal (ATR ${(volAtr * 100).toFixed(2)}%); adaptive filter neutral.`,
    };
  })();

  return [momentum, meanReversion, trendFollowing, breakout, volAdaptive];
}
