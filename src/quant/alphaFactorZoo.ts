/**
 * Formulaic Alpha Factor Zoo (Single-Asset Rolling OHLCV Factors)
 *
 * Inspired directly by HKUDS/Vibe-Trading's Alpha Zoo (`agent/src/factors/zoo/`):
 *  1. Amihud ILLIQ (Amihud 2002)         — |r_t| / (close * volume) liquidity stress gauge
 *  2. Jegadeesh STREV (Jegadeesh 1990)   — Inverse 21-bar return exhaustion / snap-back
 *  3. Harvey-Siddique RETSKEW (2000)     — Inverse 60-bar rolling return skewness premium
 *  4. Kakushadze Alpha #1 (Alpha101)     — Volatility/Close SignedPower ArgMax rolling rank
 *  5. Qlib158 Trend Linearity (RSQR20)   — Rolling 20-bar OLS R^2 * sign(slope) trend purity
 *  6. Qlib158 Price-Volume Coupling      — Rolling 20-bar corr(close, log1p(volume))
 *
 * Pure, deterministic TypeScript running on real closed OHLCV bars.
 */

import type { OhlcBar } from "./types";

export type AlphaFactorFamily = "ACADEMIC" | "ALPHA101" | "QLIB158";
export type AlphaFactorBias = "BULLISH" | "BEARISH" | "NEUTRAL";

export interface AlphaFactorReading {
  id: string;
  code: string;
  family: AlphaFactorFamily;
  nameEn: string;
  nameFa: string;
  citation: string;
  formula: string;
  /** Standardized signal score in [-3, +3] (positive = bullish pressure, negative = bearish) */
  zScore: number;
  rawValue: number;
  bias: AlphaFactorBias;
  summaryEn: string;
  summaryFa: string;
  /** Trailing standardized values for inline sparkline */
  history: number[];
}

export interface AlphaZooSnapshot {
  available: boolean;
  barsCount: number;
  /** Composite factor consensus in [-100, +100] */
  compositeScore: number;
  compositeBias: AlphaFactorBias;
  bullishCount: number;
  bearishCount: number;
  neutralCount: number;
  factors: AlphaFactorReading[];
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function round2(v: number): number {
  return Number.isFinite(v) ? Math.round(v * 100) / 100 : 0;
}

function round4(v: number): number {
  return Number.isFinite(v) ? Math.round(v * 10000) / 10000 : 0;
}

function rollingMean(values: number[], window: number): number[] {
  const out = new Array<number>(values.length).fill(NaN);
  let sum = 0;
  let valid = 0;
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (Number.isFinite(v)) {
      sum += v;
      valid++;
    }
    if (i >= window) {
      const old = values[i - window];
      if (Number.isFinite(old)) {
        sum -= old;
        valid--;
      }
    }
    if (i >= window - 1 && valid === window) {
      out[i] = sum / window;
    }
  }
  return out;
}

function rollingStd(values: number[], window: number): number[] {
  const out = new Array<number>(values.length).fill(NaN);
  for (let i = window - 1; i < values.length; i++) {
    let sum = 0;
    let ok = true;
    for (let k = i - window + 1; k <= i; k++) {
      if (!Number.isFinite(values[k])) {
        ok = false;
        break;
      }
      sum += values[k];
    }
    if (!ok) continue;
    const m = sum / window;
    let sq = 0;
    for (let k = i - window + 1; k <= i; k++) {
      const d = values[k] - m;
      sq += d * d;
    }
    out[i] = Math.sqrt(sq / Math.max(1, window - 1));
  }
  return out;
}

function rollingZScore(values: number[], window: number): number[] {
  const out = new Array<number>(values.length).fill(NaN);
  for (let i = window - 1; i < values.length; i++) {
    let sum = 0;
    let count = 0;
    for (let k = i - window + 1; k <= i; k++) {
      if (Number.isFinite(values[k])) {
        sum += values[k];
        count++;
      }
    }
    if (count < Math.max(5, Math.floor(window * 0.6)) || !Number.isFinite(values[i])) continue;
    const m = sum / count;
    let sq = 0;
    for (let k = i - window + 1; k <= i; k++) {
      if (Number.isFinite(values[k])) {
        const d = values[k] - m;
        sq += d * d;
      }
    }
    const std = Math.sqrt(sq / Math.max(1, count - 1));
    out[i] = std > 1e-12 ? clamp((values[i] - m) / std, -3, 3) : 0;
  }
  return out;
}

function rollingSkew(values: number[], window: number): number[] {
  const out = new Array<number>(values.length).fill(NaN);
  for (let i = window - 1; i < values.length; i++) {
    let sum = 0;
    let count = 0;
    for (let k = i - window + 1; k <= i; k++) {
      if (Number.isFinite(values[k])) {
        sum += values[k];
        count++;
      }
    }
    if (count < Math.max(10, Math.floor(window * 0.75))) continue;
    const m = sum / count;
    let m2 = 0;
    let m3 = 0;
    for (let k = i - window + 1; k <= i; k++) {
      if (Number.isFinite(values[k])) {
        const d = values[k] - m;
        m2 += d * d;
        m3 += d * d * d;
      }
    }
    const std = Math.sqrt(m2 / count);
    out[i] = std > 1e-12 ? m3 / count / Math.pow(std, 3) : 0;
  }
  return out;
}

function rollingCorr(a: number[], b: number[], window: number): number[] {
  const out = new Array<number>(a.length).fill(NaN);
  for (let i = window - 1; i < a.length; i++) {
    let sA = 0;
    let sB = 0;
    let ok = true;
    for (let k = i - window + 1; k <= i; k++) {
      if (!Number.isFinite(a[k]) || !Number.isFinite(b[k])) {
        ok = false;
        break;
      }
      sA += a[k];
      sB += b[k];
    }
    if (!ok) continue;
    const mA = sA / window;
    const mB = sB / window;
    let cov = 0;
    let vA = 0;
    let vB = 0;
    for (let k = i - window + 1; k <= i; k++) {
      const dA = a[k] - mA;
      const dB = b[k] - mB;
      cov += dA * dB;
      vA += dA * dA;
      vB += dB * dB;
    }
    const denom = Math.sqrt(vA * vB);
    out[i] = denom > 1e-12 ? clamp(cov / denom, -1, 1) : 0;
  }
  return out;
}

function rollingOlsTrend(values: number[], window: number): { r2: number[]; signedR2: number[] } {
  const r2 = new Array<number>(values.length).fill(NaN);
  const signedR2 = new Array<number>(values.length).fill(NaN);
  const xMean = (window - 1) / 2;
  let sxx = 0;
  for (let j = 0; j < window; j++) {
    const dx = j - xMean;
    sxx += dx * dx;
  }

  for (let i = window - 1; i < values.length; i++) {
    let ySum = 0;
    let ok = true;
    for (let j = 0; j < window; j++) {
      const v = values[i - window + 1 + j];
      if (!Number.isFinite(v)) {
        ok = false;
        break;
      }
      ySum += v;
    }
    if (!ok) continue;
    const yMean = ySum / window;
    let sxy = 0;
    let syy = 0;
    for (let j = 0; j < window; j++) {
      const dx = j - xMean;
      const dy = values[i - window + 1 + j] - yMean;
      sxy += dx * dy;
      syy += dy * dy;
    }
    if (syy <= 1e-14 || sxx <= 1e-14) {
      r2[i] = 0;
      signedR2[i] = 0;
    } else {
      const corr = sxy / Math.sqrt(sxx * syy);
      const rSq = clamp(corr * corr, 0, 1);
      r2[i] = rSq;
      signedR2[i] = (sxy >= 0 ? 1 : -1) * rSq;
    }
  }
  return { r2, signedR2 };
}

function biasFromZ(z: number): AlphaFactorBias {
  if (z >= 0.45) return "BULLISH";
  if (z <= -0.45) return "BEARISH";
  return "NEUTRAL";
}

function tailHistory(arr: number[], count = 24): number[] {
  const clean = arr.filter((x) => Number.isFinite(x));
  return clean.slice(-count).map(round2);
}

function lastFinite(arr: number[], fallback = 0): number {
  for (let i = arr.length - 1; i >= 0; i--) {
    if (Number.isFinite(arr[i])) return arr[i];
  }
  return fallback;
}

export function computeAlphaFactorZoo(bars: OhlcBar[]): AlphaZooSnapshot {
  const cleanBars = bars.filter(
    (b) => Number.isFinite(b.close) && b.close > 0 && Number.isFinite(b.volume)
  );
  const n = cleanBars.length;
  if (n < 30) {
    return {
      available: false,
      barsCount: n,
      compositeScore: 0,
      compositeBias: "NEUTRAL",
      bullishCount: 0,
      bearishCount: 0,
      neutralCount: 0,
      factors: [],
    };
  }

  const closes = cleanBars.map((b) => b.close);
  const logVolumes = cleanBars.map((b) => Math.log1p(Math.max(0, b.volume)));
  const returns = closes.map((c, i) => (i > 0 ? (c - closes[i - 1]) / closes[i - 1] : 0));

  // 1. Amihud (2002) ILLIQ: rolling 21-bar |r_t| / (close * volume)
  // Low liquidity impact (falling ILLIQ z-score) supports healthier trend continuation; spikes warn of fragile thin books
  const rawIlliq = returns.map((r, i) => {
    const dv = closes[i] * Math.max(1e-6, cleanBars[i].volume);
    return Math.abs(r) / dv;
  });
  const illiq21 = rollingMean(rawIlliq, 21);
  // Negated z-score so deep liquidity = positive (+), thin illiquid shock = negative (-)
  const illiqZ = rollingZScore(illiq21, Math.min(40, Math.max(15, n - 21))).map((z) =>
    Number.isFinite(z) ? -z : NaN
  );
  const illiqVal = lastFinite(illiqZ, 0);

  // 2. Jegadeesh (1990) Short-Term Reversal (STREV): inverse trailing 21-bar return
  const ret21 = closes.map((c, i) => (i >= 21 ? -((c - closes[i - 21]) / closes[i - 21]) : NaN));
  const strevZ = rollingZScore(ret21, Math.min(40, Math.max(15, n - 21)));
  const strevVal = lastFinite(strevZ, 0);

  // 3. Harvey & Siddique (2000) Return Skewness (RETSKEW): inverse rolling skewness
  const skewWin = Math.min(60, Math.max(20, Math.floor(n * 0.5)));
  const skewSeries = rollingSkew(returns, skewWin).map((s) => (Number.isFinite(s) ? -s : NaN));
  const retSkewZ = skewSeries.map((s) => (Number.isFinite(s) ? clamp(s * 1.25, -3, 3) : NaN));
  const retSkewVal = lastFinite(retSkewZ, 0);

  // 4. Kakushadze Alpha #1 (Alpha101): ts_rank(ts_argmax(SignedPower(r < 0 ? std20(r) : close, 2), 5), 20) - 0.5
  const std20 = rollingStd(returns, 20);
  const signedPow = closes.map((c, i) => {
    const base = returns[i] < 0 && Number.isFinite(std20[i]) ? std20[i] : c;
    return Math.sign(base) * base * base;
  });
  const argmax5 = signedPow.map((_, i) => {
    if (i < 4) return NaN;
    let bestIdx = 0;
    let bestVal = -Infinity;
    for (let k = 0; k < 5; k++) {
      const v = signedPow[i - 4 + k];
      if (v >= bestVal) {
        bestVal = v;
        bestIdx = k;
      }
    }
    return bestIdx / 4; // [0, 1]
  });
  const alpha001Series = argmax5.map((val, i) => {
    if (i < 24 || !Number.isFinite(val)) return NaN;
    let less = 0;
    let eq = 0;
    let total = 0;
    for (let k = i - 19; k <= i; k++) {
      if (!Number.isFinite(argmax5[k])) continue;
      total++;
      if (argmax5[k] < val) less++;
      else if (argmax5[k] === val) eq++;
    }
    if (total === 0) return NaN;
    const rankPct = (less + 0.5 * eq) / total; // [0, 1]
    return clamp((rankPct - 0.5) * 4, -2.5, 2.5);
  });
  const alpha001Val = lastFinite(alpha001Series, 0);

  // 5. Qlib158 Trend Linearity (RSQR20): OLS R^2 * sign(slope), scaled to [-2.5, +2.5]
  const { r2, signedR2 } = rollingOlsTrend(closes, 20);
  const rsqrSeries = signedR2.map((v) => (Number.isFinite(v) ? clamp(v * 2.5, -2.5, 2.5) : NaN));
  const rsqrVal = lastFinite(rsqrSeries, 0);
  const rawR2 = lastFinite(r2, 0);

  // 6. Qlib158 Price-Volume Coupling (CORR20): corr(close, log1p(volume)) scaled to [-2.5, +2.5]
  const corr20 = rollingCorr(closes, logVolumes, 20);
  const corrSeries = corr20.map((c) => (Number.isFinite(c) ? clamp(c * 2.5, -2.5, 2.5) : NaN));
  const corrVal = lastFinite(corrSeries, 0);
  const rawCorr = lastFinite(corr20, 0);

  const factors: AlphaFactorReading[] = [
    {
      id: "qlib158_rsqr20",
      code: "RSQR20",
      family: "QLIB158",
      nameEn: "Trend Linearity (OLS R²)",
      nameFa: "خطی‌بودن روند (R² رگرسیون)",
      citation: "Qlib Alpha158",
      formula: "sign(β₂₀) · R²(close, t, 20)",
      zScore: round2(rsqrVal),
      rawValue: round4(rawR2),
      bias: biasFromZ(rsqrVal),
      summaryEn:
        rawR2 >= 0.65
          ? `Clean directional structure (R² ${(rawR2 * 100).toFixed(0)}%)`
          : `Choppy / non-linear path (R² ${(rawR2 * 100).toFixed(0)}%)`,
      summaryFa:
        rawR2 >= 0.65
          ? `ساختار روند شفاف و خطی (R² معادل ${(rawR2 * 100).toFixed(0)}٪)`
          : `حرکت نوسانی و غیرخطی (R² معادل ${(rawR2 * 100).toFixed(0)}٪)`,
      history: tailHistory(rsqrSeries),
    },
    {
      id: "alpha101_001",
      code: "ALPHA#001",
      family: "ALPHA101",
      nameEn: "Volatility-Close Momentum Rank",
      nameFa: "رتبه شتاب نوسان-قیمت (آلفا ۱)",
      citation: "Kakushadze (2015)",
      formula: "ts_rank(argmax₅(SignedPower(r<0 ? σ₂₀ : C, 2)), 20)",
      zScore: round2(alpha001Val),
      rawValue: round4(lastFinite(argmax5, 0)),
      bias: biasFromZ(alpha001Val),
      summaryEn:
        alpha001Val >= 0.45
          ? "Recent upside acceleration dominant in 5-bar window"
          : alpha001Val <= -0.45
            ? "Downside volatility regime dominating recent bars"
            : "Balanced short-horizon momentum rank",
      summaryFa:
        alpha001Val >= 0.45
          ? "شتاب صعودی تازه در پنجره ۵ کندلی غالب است"
          : alpha001Val <= -0.45
            ? "رژیم نوسان نزولی در کندل‌های اخیر غالب است"
            : "تعادل در رتبه مومنتوم کوتاه‌مدت",
      history: tailHistory(alpha001Series),
    },
    {
      id: "qlib158_corr20",
      code: "CORR20",
      family: "QLIB158",
      nameEn: "Price-Volume Coupling",
      nameFa: "همبستگی قیمت و حجم (۲۰ کندلی)",
      citation: "Qlib Alpha158",
      formula: "corr₂₀(close, ln(1 + volume))",
      zScore: round2(corrVal),
      rawValue: round4(rawCorr),
      bias: biasFromZ(corrVal),
      summaryEn:
        rawCorr >= 0.25
          ? "Volume expands with higher prices (accumulation)"
          : rawCorr <= -0.25
            ? "Volume spikes on pullbacks (distribution pressure)"
            : "Weak price-volume coupling",
      summaryFa:
        rawCorr >= 0.25
          ? "افزایش حجم همسو با رشد قیمت (تجمع تقاضا)"
          : rawCorr <= -0.25
            ? "جهش حجم در افت قیمت (فشار عرضه)"
            : "همبستگی ضعیف بین قیمت و حجم",
      history: tailHistory(corrSeries),
    },
    {
      id: "academic_strev",
      code: "STREV",
      family: "ACADEMIC",
      nameEn: "Short-Term Reversal",
      nameFa: "بازگشت کوتاه‌مدت (فرسایش ۲۱ کندلی)",
      citation: "Jegadeesh (1990)",
      formula: "zscore(-(C_t - C_{t-21}) / C_{t-21})",
      zScore: round2(strevVal),
      rawValue: round4(lastFinite(ret21, 0)),
      bias: biasFromZ(strevVal),
      summaryEn:
        strevVal >= 0.45
          ? "Oversold pullback favoring mean-reversion bounce"
          : strevVal <= -0.45
            ? "Stretched rally carrying short-term pullback risk"
            : "Return extension within normal range",
      summaryFa:
        strevVal >= 0.45
          ? "اشباع فروش کوتاه‌مدت و پتانسیل بازگشت به میانگین"
          : strevVal <= -0.45
            ? "کشیدگی صعودی با ریسک اصلاح کوتاه‌مدت"
            : "بازده ۲۱ کندلی در محدوده متعادل",
      history: tailHistory(strevZ),
    },
    {
      id: "academic_retskew",
      code: "RETSKEW",
      family: "ACADEMIC",
      nameEn: "Return Skewness Premium",
      nameFa: "پریمیوم چولگی بازده (Skew)",
      citation: "Harvey & Siddique (2000)",
      formula: "-skew₆₀(r_t)",
      zScore: round2(retSkewVal),
      rawValue: round4(-lastFinite(skewSeries, 0)),
      bias: biasFromZ(retSkewVal),
      summaryEn:
        retSkewVal >= 0.45
          ? "Negative skew premium (steady grind, non-lottery)"
          : retSkewVal <= -0.45
            ? "Positive lottery-like spike skew (mean-revert caution)"
            : "Symmetric return distribution",
      summaryFa:
        retSkewVal >= 0.45
          ? "چولگی منفی با پریمیوم بازده پایدار"
          : retSkewVal <= -0.45
            ? "چولگی مثبت جهشی (هشدار تخلیه هیجان)"
            : "توزیع متقارن بازده‌های اخیر",
      history: tailHistory(retSkewZ),
    },
    {
      id: "academic_illiq",
      code: "ILLIQ",
      family: "ACADEMIC",
      nameEn: "Amihud Liquidity Depth",
      nameFa: "عمق نقدشوندگی آمیهود (ILLIQ)",
      citation: "Amihud (2002)",
      formula: "-zscore(mean₂₁(|r_t| / (C_t · V_t)))",
      zScore: round2(illiqVal),
      rawValue: round4(lastFinite(illiq21, 0) * 1e6),
      bias: biasFromZ(illiqVal),
      summaryEn:
        illiqVal >= 0.45
          ? "Lower price impact per dollar volume (deep book)"
          : illiqVal <= -0.45
            ? "Elevated price impact / thin liquidity caution"
            : "Normal execution liquidity impact",
      summaryFa:
        illiqVal >= 0.45
          ? "اثر قیمتی پایین به ازای حجم (نقدشوندگی عمیق)"
          : illiqVal <= -0.45
            ? "افزایش شوک قیمتی و افت عمق نقدشوندگی (احتیاط)"
            : "عمق نقدشوندگی در سطح عادی",
      history: tailHistory(illiqZ),
    },
  ];

  // Weighted composite consensus normalized to [-100, +100]
  const weights = [0.24, 0.2, 0.18, 0.14, 0.12, 0.12];
  let weightedSum = 0;
  for (let i = 0; i < factors.length; i++) {
    weightedSum += clamp(factors[i].zScore / 2, -1, 1) * weights[i];
  }
  const compositeScore = Math.round(clamp(weightedSum * 100, -100, 100));
  const compositeBias: AlphaFactorBias =
    compositeScore >= 18 ? "BULLISH" : compositeScore <= -18 ? "BEARISH" : "NEUTRAL";

  return {
    available: true,
    barsCount: n,
    compositeScore,
    compositeBias,
    bullishCount: factors.filter((f) => f.bias === "BULLISH").length,
    bearishCount: factors.filter((f) => f.bias === "BEARISH").length,
    neutralCount: factors.filter((f) => f.bias === "NEUTRAL").length,
    factors,
  };
}
