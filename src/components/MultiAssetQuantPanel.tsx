import React from "react";
import { Activity, Cpu, ShieldAlert, TrendingUp } from "lucide-react";
import type { MultiAssetQuantSummary } from "../quant/types";

interface MultiAssetQuantPanelProps {
  symbol: string;
  quant: MultiAssetQuantSummary;
  lang: "en" | "fa";
}

export const MultiAssetQuantPanel: React.FC<MultiAssetQuantPanelProps> = ({
  symbol,
  quant,
  lang,
}) => {
  const isFa = lang === "fa";
  const { assetClass, compositeBias, compositeScore, forex, gold, crypto, risk } = quant;

  const engineTitle =
    assetClass === "FOREX"
      ? isFa
        ? "موتور کمی فارکس: بازگشت به میانگین OU و نوسان HAR-RV"
        : "Forex Quant Engine: Ornstein-Uhlenbeck & HAR-RV"
      : assetClass === "GOLD"
        ? isFa
          ? "موتور کمی طلا: فیلتر کالمن چندمتغیره (نرخ بهره + شاخص دلار)"
          : "Gold Quant Engine: Multivariate State-Space Kalman Filter"
        : isFa
          ? "موتور کمی رمزارز: مومنتوم CTA و میکروساختار پرپچوال"
          : "Crypto Quant Engine: Adaptive CTA & Perp Microstructure";

  const biasColor =
    compositeBias === "BULLISH"
      ? "text-emerald-400"
      : compositeBias === "BEARISH"
        ? "text-rose-400"
        : "text-amber-300";

  const biasLabel =
    compositeBias === "BULLISH"
      ? isFa
        ? "سوگیری صعودی"
        : "Bullish Edge"
      : compositeBias === "BEARISH"
        ? isFa
          ? "سوگیری نزولی"
          : "Bearish Edge"
        : isFa
          ? "خنثی / بی‌طرف"
          : "Neutral";

  return (
    <section
      data-testid="multi-asset-quant-panel"
      className="rounded-lg border border-slate-800 bg-[#111722] p-4 space-y-3.5"
    >
      {/* Header Row — unboxed metadata with subtle typographic separators */}
      <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b border-slate-800/80">
        <div className="flex items-start gap-2 min-w-0">
          <Cpu className="h-4 w-4 text-sky-400 shrink-0 mt-0.5" />
          <h3 className="text-sm font-semibold text-slate-100 leading-snug">{engineTitle}</h3>
        </div>

        <div
          dir="ltr"
          className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs font-mono tabular-nums text-slate-400"
        >
          <span className="text-slate-300 font-semibold">{symbol}</span>
          <span aria-hidden="true" className="text-slate-600">·</span>
          <span>{assetClass}</span>
          <span aria-hidden="true" className="text-slate-600">·</span>
          <span className={`font-semibold ${biasColor}`}>
            {biasLabel} ({compositeScore >= 0 ? `+${compositeScore}` : compositeScore})
          </span>
        </div>
      </div>

      {/* Asset-Class Specific Signal Metrics */}
      {assetClass === "FOREX" && forex && (
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5">
          <div className="rounded-md border border-slate-800 bg-[#0D131D] p-2.5 space-y-1">
            <div className="text-[11px] text-slate-400">
              {isFa ? "نیمه‌عمر OU (t½)" : "OU Half-Life (t½)"}
            </div>
            <div
              dir="ltr"
              className={`text-sm font-semibold font-mono tabular-nums ${
                forex.meanRevertingValid ? "text-emerald-400" : "text-amber-300"
              }`}
            >
              {forex.halfLifeBars >= 999 ? ">999 bars" : `${forex.halfLifeBars.toFixed(1)} bars`}
            </div>
            <div className="text-[11px] text-slate-500">
              {forex.meanRevertingValid
                ? isFa
                  ? "معتبر برای بازگشت به میانگین (۳ تا ۳۰)"
                  : "Mean-reverting admissible (3–30)"
                : isFa
                  ? "رونددار / نامناسب برای Mean-Rev"
                  : "Trending / unsuitable for OU"}
            </div>
          </div>

          <div className="rounded-md border border-slate-800 bg-[#0D131D] p-2.5 space-y-1">
            <div className="text-[11px] text-slate-400">
              {isFa ? "نمره انحراف Z (OU)" : "OU Rolling Z-Score"}
            </div>
            <div
              dir="ltr"
              className={`text-sm font-semibold font-mono tabular-nums ${
                forex.zScore <= -1.5
                  ? "text-emerald-400"
                  : forex.zScore >= 1.5
                    ? "text-rose-400"
                    : "text-slate-100"
              }`}
            >
              {forex.zScore >= 0 ? `+${forex.zScore.toFixed(2)}σ` : `${forex.zScore.toFixed(2)}σ`}
            </div>
            <div dir="ltr" className="text-[11px] text-slate-500 font-mono tabular-nums">
              AR(1) β={forex.beta.toFixed(4)} · θ={forex.theta.toFixed(4)}
            </div>
          </div>

          <div className="rounded-md border border-slate-800 bg-[#0D131D] p-2.5 space-y-1">
            <div className="text-[11px] text-slate-400">
              {isFa ? "پیش‌بینی نوسان HAR-RV" : "HAR-RV Ann. Vol Forecast"}
            </div>
            <div dir="ltr" className="text-sm font-semibold font-mono tabular-nums text-sky-300">
              {forex.harRvForecastAnnualPct.toFixed(2)}%{" "}
              <span className="text-[11px] font-sans text-slate-400">({forex.volRegime})</span>
            </div>
            <div dir="ltr" className="text-[11px] text-slate-500 font-mono tabular-nums">
              D {forex.harRvDailyPct.toFixed(1)}% · W {forex.harRvWeeklyPct.toFixed(1)}% · M{" "}
              {forex.harRvMonthlyPct.toFixed(1)}%
            </div>
          </div>

          <div className="rounded-md border border-slate-800 bg-[#0D131D] p-2.5 space-y-1">
            <div className="text-[11px] text-slate-400">
              {isFa ? "پنجره فصلی نقدینگی FX" : "FX Liquidity Window"}
            </div>
            <div dir="ltr" className="text-sm font-semibold font-mono text-slate-100">
              {forex.sessionWindow.replace(/_/g, " ")}
            </div>
            <div className="text-[11px] text-slate-500">
              {forex.sessionWindow === "ASIA_RANGE"
                ? isFa
                  ? "فشردگی محدوده آسیایی"
                  : "Compressed range regime"
                : isFa
                  ? "نقدینگی اصلی لندن / نیویورک"
                  : "Active institutional session"}
            </div>
          </div>
        </div>
      )}

      {assetClass === "GOLD" && gold && (
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5">
          <div className="rounded-md border border-slate-800 bg-[#0D131D] p-2.5 space-y-1">
            <div className="text-[11px] text-slate-400">
              {isFa ? "انحراف Z کالمن (Kalman Z)" : "Kalman Innovation Z-Score"}
            </div>
            <div
              dir="ltr"
              className={`text-sm font-semibold font-mono tabular-nums ${
                gold.kalmanZ <= -1.2
                  ? "text-emerald-400"
                  : gold.kalmanZ >= 1.2
                    ? "text-rose-400"
                    : "text-slate-100"
              }`}
            >
              {gold.kalmanZ >= 0 ? `+${gold.kalmanZ.toFixed(2)}σ` : `${gold.kalmanZ.toFixed(2)}σ`}
            </div>
            <div dir="ltr" className="text-[11px] text-slate-500 font-mono tabular-nums">
              {gold.fairValueDiffPct >= 0 ? "+" : ""}
              {gold.fairValueDiffPct.toFixed(2)}% vs Fair Value
            </div>
          </div>

          <div className="rounded-md border border-slate-800 bg-[#0D131D] p-2.5 space-y-1">
            <div className="text-[11px] text-slate-400">
              {isFa ? "رژیم همبستگی کلان" : "Kalman Macro Regime"}
            </div>
            <div
              dir="ltr"
              className={`text-xs sm:text-sm font-semibold font-mono ${
                gold.macroRegime === "MACRO_RATES_ANCHORED" ? "text-sky-300" : "text-amber-300"
              }`}
            >
              {gold.macroRegime === "MACRO_RATES_ANCHORED" ? "RATES ANCHORED" : "SAFE-HAVEN BREAK"}
            </div>
            <div className="text-[11px] text-slate-500">
              {gold.macroRegime === "MACRO_RATES_ANCHORED"
                ? isFa
                  ? "همبستگی معکوس با بازده و دلار فعال"
                  : "Normal real-yield / DXY inverse link"
                : isFa
                  ? "جدایی از نرخ بهره (تقاضای پناهگاه امن)"
                  : "Decoupled from yields (central bank / haven)"}
            </div>
          </div>

          <div className="rounded-md border border-slate-800 bg-[#0D131D] p-2.5 space-y-1">
            <div className="text-[11px] text-slate-400">
              {isFa ? "ضرایب پویا (β Rates / β DXY)" : "Adaptive Betas (US10Y / DXY)"}
            </div>
            <div dir="ltr" className="text-sm font-semibold font-mono tabular-nums text-slate-100">
              {gold.betaRates.toFixed(3)} / {gold.betaDxy.toFixed(3)}
            </div>
            <div className="text-[11px] text-slate-500">
              {gold.dataSource === "live_macro_series"
                ? isFa
                  ? `${gold.observationsUsed} روز هم‌تراز زنده`
                  : `${gold.observationsUsed}d live aligned series`
                : isFa
                  ? "پراکسی دمو هم‌تراز"
                  : "Synthetic aligned proxy"}
            </div>
          </div>

          <div className="rounded-md border border-slate-800 bg-[#0D131D] p-2.5 space-y-1">
            <div className="text-[11px] text-slate-400">
              {isFa ? "ارزش منصفانه کالمن و نسبت نقره" : "Kalman Fair Value & XAU/XAG"}
            </div>
            <div dir="ltr" className="text-sm font-semibold font-mono tabular-nums text-amber-300">
              ${gold.fairValuePrice.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
            </div>
            <div dir="ltr" className="text-[11px] text-slate-500 font-mono tabular-nums">
              {gold.goldSilverRatio !== null ? `Gold/Silver: ${gold.goldSilverRatio.toFixed(1)}x` : "XAU macro state-space"}
            </div>
          </div>
        </div>
      )}

      {assetClass === "CRYPTO" && crypto && (
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5">
          <div className="rounded-md border border-slate-800 bg-[#0D131D] p-2.5 space-y-1">
            <div className="text-[11px] text-slate-400">
              {isFa ? "مومنتوم CTA تعدیل‌شده با نوسان" : "Vol-Scaled CTA Trend"}
            </div>
            <div
              dir="ltr"
              className={`text-sm font-semibold font-mono tabular-nums ${
                crypto.ctaTrendScore > 0.15
                  ? "text-emerald-400"
                  : crypto.ctaTrendScore < -0.15
                    ? "text-rose-400"
                    : "text-slate-100"
              }`}
            >
              {crypto.ctaTrendScore >= 0 ? "+" : ""}
              {(crypto.ctaTrendScore * 100).toFixed(0)} / 100
            </div>
            <div dir="ltr" className="text-[11px] text-slate-500 font-mono tabular-nums">
              Mom14 {crypto.mom14Z.toFixed(2)}σ · Mom45 {crypto.mom45Z.toFixed(2)}σ
            </div>
          </div>

          <div className="rounded-md border border-slate-800 bg-[#0D131D] p-2.5 space-y-1">
            <div className="text-[11px] text-slate-400">
              {isFa ? "فاندینگ پرپچوال و Z-Score" : "Perp Funding APR & Z"}
            </div>
            <div
              dir="ltr"
              className={`text-sm font-semibold font-mono tabular-nums ${
                Math.abs(crypto.fundingZ) >= 1.65 ? "text-amber-300" : "text-slate-100"
              }`}
            >
              {crypto.fundingAprPct >= 0 ? "+" : ""}
              {crypto.fundingAprPct.toFixed(1)}% APR
            </div>
            <div dir="ltr" className="text-[11px] text-slate-500 font-mono tabular-nums">
              8h {crypto.fundingRate8hPct.toFixed(4)}% · Z={crypto.fundingZ.toFixed(2)}σ
            </div>
          </div>

          <div className="rounded-md border border-slate-800 bg-[#0D131D] p-2.5 space-y-1">
            <div className="text-[11px] text-slate-400">
              {isFa ? "تغییر Open Interest و بیسیس" : "Open Interest & Perp Basis"}
            </div>
            <div dir="ltr" className="text-sm font-semibold font-mono tabular-nums text-sky-300">
              {crypto.oiChangePct >= 0 ? "+" : ""}
              {crypto.oiChangePct.toFixed(2)}%{" "}
              <span className="text-[11px] font-normal text-slate-400">
                (Z={crypto.oiZ.toFixed(2)})
              </span>
            </div>
            <div dir="ltr" className="text-[11px] text-slate-500 font-mono tabular-nums">
              Basis {crypto.basisPct >= 0 ? "+" : ""}
              {crypto.basisPct.toFixed(3)}% ·{" "}
              {crypto.microSource === "live_binance_futures" ? "Binance Perp" : "Derived proxy"}
            </div>
          </div>

          <div className="rounded-md border border-slate-800 bg-[#0D131D] p-2.5 space-y-1">
            <div className="text-[11px] text-slate-400">
              {isFa ? "واگرایی Spot vs Perp و ریسک اسکوئیز" : "Spot vs Perp CVD & Squeeze Risk"}
            </div>
            <div
              dir="ltr"
              className={`text-xs sm:text-sm font-semibold font-mono ${
                crypto.squeezeRisk === "LONG_SQUEEZE_RISK"
                  ? "text-rose-400"
                  : crypto.squeezeRisk === "SHORT_SQUEEZE_RISK"
                    ? "text-emerald-400"
                    : "text-slate-100"
              }`}
            >
              {crypto.squeezeRisk === "LONG_SQUEEZE_RISK"
                ? "LONG SQUEEZE RISK"
                : crypto.squeezeRisk === "SHORT_SQUEEZE_RISK"
                  ? "SHORT SQUEEZE RISK"
                  : "BALANCED FLOW"}
            </div>
            <div dir="ltr" className="text-[11px] text-slate-500 font-mono tabular-nums">
              Spot {crypto.spotCvdNorm.toFixed(2)} vs Perp {crypto.perpCvdNorm.toFixed(2)}
            </div>
          </div>
        </div>
      )}

      {/* Cross-Market Risk Parity, CVaR Tail Risk & Stationarity Footer Strip */}
      <div className="pt-2.5 border-t border-slate-800/80 grid grid-cols-2 lg:grid-cols-4 gap-2.5 text-xs">
        <div className="flex items-start gap-2">
          <TrendingUp className="h-3.5 w-3.5 text-sky-400 mt-0.5 shrink-0" />
          <div className="min-w-0">
            <div className="text-[11px] text-slate-400">
              {isFa ? "وزن برابری نوسان (Vol Parity)" : "Volatility Parity Size"}
            </div>
            <div dir="ltr" className="font-mono tabular-nums font-semibold text-slate-100">
              {risk.volParityWeight.toFixed(2)}x{" "}
              <span className="text-[11px] font-normal text-slate-400">
                (Ann. {risk.annualizedVolPct.toFixed(1)}% / {risk.targetAnnualVolPct}%)
              </span>
            </div>
          </div>
        </div>

        <div className="flex items-start gap-2">
          <ShieldAlert className="h-3.5 w-3.5 text-rose-400 mt-0.5 shrink-0" />
          <div className="min-w-0">
            <div className="text-[11px] text-slate-400">
              {isFa ? "ریزش دنباله‌دار (CVaR 95%)" : "Tail Risk (95% CVaR / Kurt)"}
            </div>
            <div dir="ltr" className="font-mono tabular-nums font-semibold text-rose-300">
              -{risk.cvar95BarPct.toFixed(2)}%/bar{" "}
              <span className="text-[11px] font-normal text-slate-400">
                · ExKurt {risk.excessKurtosis.toFixed(1)}
              </span>
            </div>
          </div>
        </div>

        <div className="flex items-start gap-2">
          <Activity className="h-3.5 w-3.5 text-amber-400 mt-0.5 shrink-0" />
          <div className="min-w-0">
            <div className="text-[11px] text-slate-400">
              {isFa ? "ایستایی و نسبت واریانس (VR)" : "Variance Ratio Stationarity"}
            </div>
            <div dir="ltr" className="font-mono tabular-nums font-semibold text-slate-100">
              VR={risk.varianceRatio.toFixed(2)}{" "}
              <span className="text-[11px] font-normal text-slate-400">
                ({risk.stationarityState.replace(/_/g, " ")})
              </span>
            </div>
          </div>
        </div>

        <div className="flex items-start gap-2">
          <Cpu className="h-3.5 w-3.5 text-emerald-400 mt-0.5 shrink-0" />
          <div className="min-w-0">
            <div className="text-[11px] text-slate-400">
              {isFa ? "سه‌مانع + کلی کسری (25%)" : "Triple-Barrier & 25% Kelly"}
            </div>
            <div dir="ltr" className="font-mono tabular-nums font-semibold text-emerald-300">
              {risk.tripleBarrierWinRatePct.toFixed(1)}% (N={risk.tripleBarrierSamples}){" "}
              <span className="text-[11px] font-normal text-slate-300">
                · Kelly {risk.fractionalKellyPct.toFixed(2)}%
              </span>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
};
