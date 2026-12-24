/**
 * Market Intelligence & Regime Detection Service for AAT v1.0.0.
 * Pure causal calculations over validated OHLCV candles.
 */

import type { OhlcBar } from "../quant/types";
import type { AatMarketRegime, AatRegimeAssessment } from "./types";

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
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

export function detectAatMarketRegime(
  symbol: string,
  bars: OhlcBar[],
  nowMs = Date.now()
): AatRegimeAssessment {
  const observedAtUtc = new Date(nowMs).toISOString();
  if (bars.length < 30) {
    return {
      symbol,
      regime: "SIDEWAYS_RANGE",
      trendStrength: 0,
      volatilityPercentile: 0.5,
      momentumScore: 0,
      abnormalVolumeRatio: 1,
      description: "Insufficient history for full regime classification (defaulting to range-safe mode).",
      descriptionFa: "تاریخچه کافی برای تشخیص کامل رژیم بازار وجود ندارد.",
      observedAtUtc,
    };
  }

  const closes = bars.map((b) => b.close);
  const vols = bars.map((b) => b.volume);
  const last = closes[closes.length - 1];

  const ema12 = calcEma(closes.slice(-60), 12);
  const ema26 = calcEma(closes.slice(-80), 26);
  const ema50 = calcEma(closes.slice(-100), 50);

  const returns: number[] = [];
  for (let i = Math.max(1, bars.length - 120); i < bars.length; i++) {
    if (bars[i - 1].close > 0 && bars[i].close > 0) {
      returns.push(Math.log(bars[i].close / bars[i - 1].close));
    }
  }

  const recentRets = returns.slice(-24);
  const meanRecent = recentRets.reduce((s, r) => s + r, 0) / Math.max(1, recentRets.length);
  const realizedVol = Math.sqrt(
    recentRets.reduce((s, r) => s + (r - meanRecent) ** 2, 0) / Math.max(1, recentRets.length)
  );

  // Rolling historical volatility percentiles (causal)
  const rollingVols: number[] = [];
  for (let i = 24; i <= returns.length; i++) {
    const slice = returns.slice(i - 24, i);
    const m = slice.reduce((s, r) => s + r, 0) / slice.length;
    const v = Math.sqrt(slice.reduce((s, r) => s + (r - m) ** 2, 0) / slice.length);
    rollingVols.push(v);
  }
  const belowCount = rollingVols.filter((v) => v <= realizedVol).length;
  const volPct = rollingVols.length > 0 ? belowCount / rollingVols.length : 0.5;

  const emaSpread = ema26 > 0 ? (ema12 - ema26) / ema26 : 0;
  const macroSpread = ema50 > 0 ? (last - ema50) / ema50 : 0;
  const trendStrength = clamp(Math.abs(emaSpread) / 0.018, 0, 1);
  const momentumScore = clamp((emaSpread * 0.6 + macroSpread * 0.4) / 0.03, -1, 1);

  const volSlice = vols.slice(-25, -1);
  const avgVol = volSlice.reduce((s, v) => s + v, 0) / Math.max(1, volSlice.length);
  const abnormalVolumeRatio = avgVol > 0 ? Math.round((vols[vols.length - 1] / avgVol) * 100) / 100 : 1;

  let regime: AatMarketRegime;
  let description: string;
  let descriptionFa: string;

  if (volPct >= 0.88 && realizedVol >= 0.012) {
    regime = "HIGH_VOLATILITY";
    description = `High volatility expansion (${Math.round(volPct * 100)}th pct); tighter risk sizing active.`;
    descriptionFa = `نوسان بالا (صدک ${Math.round(volPct * 100)})؛ کنترل ریسک سخت‌گیرانه‌تر فعال است.`;
  } else if (volPct <= 0.16 && trendStrength < 0.35) {
    regime = "LOW_VOLATILITY_SQUEEZE";
    description = `Low-volatility compression (${Math.round(volPct * 100)}th pct); breakout watch.`;
    descriptionFa = `فشردگی نوسان (صدک ${Math.round(volPct * 100)})؛ احتمال شکست محدوده.`;
  } else if (emaSpread > 0.0025 && macroSpread > 0.003) {
    regime = "TRENDING_BULL";
    description = `Bullish trend alignment (EMA12>EMA26, strength ${Math.round(trendStrength * 100)}%).`;
    descriptionFa = `روند صعودی تاییدشده (قدرت ${Math.round(trendStrength * 100)}%).`;
  } else if (emaSpread < -0.0025 && macroSpread < -0.003) {
    regime = "TRENDING_BEAR";
    description = `Bearish trend pressure (EMA12<EMA26, strength ${Math.round(trendStrength * 100)}%).`;
    descriptionFa = `فشار روند نزولی (قدرت ${Math.round(trendStrength * 100)}%).`;
  } else {
    regime = "SIDEWAYS_RANGE";
    description = `Sideways / mean-reverting regime (trend strength ${Math.round(trendStrength * 100)}%).`;
    descriptionFa = `بازار رنج و نوسانی خنثی (قدرت روند ${Math.round(trendStrength * 100)}%).`;
  }

  return {
    symbol,
    regime,
    trendStrength: Math.round(trendStrength * 1000) / 1000,
    volatilityPercentile: Math.round(volPct * 1000) / 1000,
    momentumScore: Math.round(momentumScore * 1000) / 1000,
    abnormalVolumeRatio,
    description,
    descriptionFa,
    observedAtUtc,
  };
}
