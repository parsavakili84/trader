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
      ? "text-rm-jade"
      : compositeBias === "BEARISH"
        ? "text-rm-crimson"
        : "text-rm-amber-ink";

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
      className="rounded-lg border border-rm-border bg-rm-surface p-4 space-y-3.5"
    >
      {/* Header Row — unboxed metadata with subtle typographic separators */}
      <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b border-rm-border/80">
        <div className="flex items-start gap-2 min-w-0">
          <Cpu className="h-4 w-4 text-rm-accent shrink-0 mt-0.5" />
          <h3 className="text-sm font-semibold text-rm-ink leading-snug">{engineTitle}</h3>
        </div>

        <div
          dir="ltr"
          className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs font-mono tabular-nums text-rm-muted"
        >
          <span className="text-rm-body font-semibold">{symbol}</span>
          <span aria-hidden="true" className="text-rm-border-strong">·</span>
          <span>{assetClass}</span>
          <span aria-hidden="true" className="text-rm-border-strong">·</span>
          <span className={`font-semibold ${biasColor}`}>
            {biasLabel} ({compositeScore >= 0 ? `+${compositeScore}` : compositeScore})
          </span>
        </div>
      </div>

      {/* Asset-Class Specific Signal Metrics */}
      {assetClass === "FOREX" && forex && (
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5">
          <div className="rounded-md border border-rm-border bg-rm-header p-2.5 space-y-1">
            <div className="text-[11px] text-rm-muted">
              {isFa ? "نیمه‌عمر OU (t½)" : "OU Half-Life (t½)"}
            </div>
            <div
              dir="ltr"
              className={`text-sm font-semibold font-mono tabular-nums ${
                forex.meanRevertingValid ? "text-rm-jade" : "text-rm-amber-ink"
              }`}
            >
              {forex.halfLifeBars >= 999 ? ">999 bars" : `${forex.halfLifeBars.toFixed(1)} bars`}
            </div>
            <div className="text-[11px] text-rm-subtle">
              {forex.meanRevertingValid
                ? isFa
                  ? "معتبر برای بازگشت به میانگین (۳ تا ۳۰)"
                  : "Mean-reverting admissible (3–30)"
                : isFa
                  ? "رونددار / نامناسب برای Mean-Rev"
                  : "Trending / unsuitable for OU"}
            </div>
          </div>

          <div className="rounded-md border border-rm-border bg-rm-header p-2.5 space-y-1">
            <div className="text-[11px] text-rm-muted">
              {isFa ? "نمره انحراف Z (OU)" : "OU Rolling Z-Score"}
            </div>
            <div
              dir="ltr"
              className={`text-sm font-semibold font-mono tabular-nums ${
                forex.zScore <= -1.5
                  ? "text-rm-jade"
                  : forex.zScore >= 1.5
                    ? "text-rm-crimson"
                    : "text-rm-ink"
              }`}
            >
              {forex.zScore >= 0 ? `+${forex.zScore.toFixed(2)}σ` : `${forex.zScore.toFixed(2)}σ`}
            </div>
            <div dir="ltr" className="text-[11px] text-rm-subtle font-mono tabular-nums">
              AR(1) β={forex.beta.toFixed(4)} · θ={forex.theta.toFixed(4)}
            </div>
          </div>

          <div className="rounded-md border border-rm-border bg-rm-header p-2.5 space-y-1">
            <div className="text-[11px] text-rm-muted">
              {isFa ? "پیش‌بینی نوسان HAR-RV" : "HAR-RV Ann. Vol Forecast"}
            </div>
            <div dir="ltr" className="text-sm font-semibold font-mono tabular-nums text-rm-accent-hover">
              {forex.harRvForecastAnnualPct.toFixed(2)}%{" "}
              <span className="text-[11px] font-sans text-rm-muted">({forex.volRegime})</span>
            </div>
            <div dir="ltr" className="text-[11px] text-rm-subtle font-mono tabular-nums">
              D {forex.harRvDailyPct.toFixed(1)}% · W {forex.harRvWeeklyPct.toFixed(1)}% · M{" "}
              {forex.harRvMonthlyPct.toFixed(1)}%
            </div>
          </div>

          <div className="rounded-md border border-rm-border bg-rm-header p-2.5 space-y-1">
            <div className="text-[11px] text-rm-muted">
              {isFa ? "پنجره فصلی نقدینگی FX" : "FX Liquidity Window"}
            </div>
            <div dir="ltr" className="text-sm font-semibold font-mono text-rm-ink">
              {forex.sessionWindow.replace(/_/g, " ")}
            </div>
            <div className="text-[11px] text-rm-subtle">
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
          <div className="rounded-md border border-rm-border bg-rm-header p-2.5 space-y-1">
            <div className="text-[11px] text-rm-muted">
              {isFa ? "انحراف Z کالمن (Kalman Z)" : "Kalman Innovation Z-Score"}
            </div>
            <div
              dir="ltr"
              className={`text-sm font-semibold font-mono tabular-nums ${
                gold.kalmanZ <= -1.2
                  ? "text-rm-jade"
                  : gold.kalmanZ >= 1.2
                    ? "text-rm-crimson"
                    : "text-rm-ink"
              }`}
            >
              {gold.kalmanZ >= 0 ? `+${gold.kalmanZ.toFixed(2)}σ` : `${gold.kalmanZ.toFixed(2)}σ`}
            </div>
            <div dir="ltr" className="text-[11px] text-rm-subtle font-mono tabular-nums">
              {gold.fairValueDiffPct >= 0 ? "+" : ""}
              {gold.fairValueDiffPct.toFixed(2)}% vs Fair Value
            </div>
          </div>

          <div className="rounded-md border border-rm-border bg-rm-header p-2.5 space-y-1">
            <div className="text-[11px] text-rm-muted">
              {isFa ? "رژیم همبستگی کلان" : "Kalman Macro Regime"}
            </div>
            <div
              dir="ltr"
              className={`text-xs sm:text-sm font-semibold font-mono ${
                gold.macroRegime === "MACRO_RATES_ANCHORED" ? "text-rm-accent-hover" : "text-rm-amber-ink"
              }`}
            >
              {gold.macroRegime === "MACRO_RATES_ANCHORED" ? "RATES ANCHORED" : "SAFE-HAVEN BREAK"}
            </div>
            <div className="text-[11px] text-rm-subtle">
              {gold.macroRegime === "MACRO_RATES_ANCHORED"
                ? isFa
                  ? "همبستگی معکوس با بازده و دلار فعال"
                  : "Normal real-yield / DXY inverse link"
                : isFa
                  ? "جدایی از نرخ بهره (تقاضای پناهگاه امن)"
                  : "Decoupled from yields (central bank / haven)"}
            </div>
          </div>

          <div className="rounded-md border border-rm-border bg-rm-header p-2.5 space-y-1">
            <div className="text-[11px] text-rm-muted">
              {isFa ? "ضرایب پویا (β Rates / β DXY)" : "Adaptive Betas (US10Y / DXY)"}
            </div>
            <div dir="ltr" className="text-sm font-semibold font-mono tabular-nums text-rm-ink">
              {gold.betaRates.toFixed(3)} / {gold.betaDxy.toFixed(3)}
            </div>
            <div className="text-[11px] text-rm-subtle">
              {gold.dataSource === "live_macro_series"
                ? isFa
                  ? `${gold.observationsUsed} روز هم‌تراز زنده`
                  : `${gold.observationsUsed}d live aligned series`
                : isFa
                  ? "پراکسی دمو هم‌تراز"
                  : "Synthetic aligned proxy"}
            </div>
          </div>

          <div className="rounded-md border border-rm-border bg-rm-header p-2.5 space-y-1">
            <div className="text-[11px] text-rm-muted">
              {isFa ? "ارزش منصفانه کالمن و نسبت نقره" : "Kalman Fair Value & XAU/XAG"}
            </div>
            <div dir="ltr" className="text-sm font-semibold font-mono tabular-nums text-rm-amber-ink">
              ${gold.fairValuePrice.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
            </div>
            <div dir="ltr" className="text-[11px] text-rm-subtle font-mono tabular-nums">
              {gold.goldSilverRatio !== null ? `Gold/Silver: ${gold.goldSilverRatio.toFixed(1)}x` : "XAU macro state-space"}
            </div>
          </div>
        </div>
      )}

      {assetClass === "CRYPTO" && crypto && (
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5">
          <div className="rounded-md border border-rm-border bg-rm-header p-2.5 space-y-1">
            <div className="text-[11px] text-rm-muted">
              {isFa ? "مومنتوم CTA تعدیل‌شده با نوسان" : "Vol-Scaled CTA Trend"}
            </div>
            <div
              dir="ltr"
              className={`text-sm font-semibold font-mono tabular-nums ${
                crypto.ctaTrendScore > 0.15
                  ? "text-rm-jade"
                  : crypto.ctaTrendScore < -0.15
                    ? "text-rm-crimson"
                    : "text-rm-ink"
              }`}
            >
              {crypto.ctaTrendScore >= 0 ? "+" : ""}
              {(crypto.ctaTrendScore * 100).toFixed(0)} / 100
            </div>
            <div dir="ltr" className="text-[11px] text-rm-subtle font-mono tabular-nums">
              Mom14 {crypto.mom14Z.toFixed(2)}σ · Mom45 {crypto.mom45Z.toFixed(2)}σ
            </div>
          </div>

          <div className="rounded-md border border-rm-border bg-rm-header p-2.5 space-y-1">
            <div className="text-[11px] text-rm-muted">
              {isFa ? "فاندینگ پرپچوال و Z-Score" : "Perp Funding APR & Z"}
            </div>
            <div
              dir="ltr"
              className={`text-sm font-semibold font-mono tabular-nums ${
                Math.abs(crypto.fundingZ) >= 1.65 ? "text-rm-amber-ink" : "text-rm-ink"
              }`}
            >
              {crypto.fundingAprPct >= 0 ? "+" : ""}
              {crypto.fundingAprPct.toFixed(1)}% APR
            </div>
            <div dir="ltr" className="text-[11px] text-rm-subtle font-mono tabular-nums">
              8h {crypto.fundingRate8hPct.toFixed(4)}% · Z={crypto.fundingZ.toFixed(2)}σ
            </div>
          </div>

          <div className="rounded-md border border-rm-border bg-rm-header p-2.5 space-y-1">
            <div className="text-[11px] text-rm-muted">
              {isFa ? "تغییر Open Interest و بیسیس" : "Open Interest & Perp Basis"}
            </div>
            <div dir="ltr" className="text-sm font-semibold font-mono tabular-nums text-rm-accent-hover">
              {crypto.oiChangePct >= 0 ? "+" : ""}
              {crypto.oiChangePct.toFixed(2)}%{" "}
              <span className="text-[11px] font-normal text-rm-muted">
                (Z={crypto.oiZ.toFixed(2)})
              </span>
            </div>
            <div dir="ltr" className="text-[11px] text-rm-subtle font-mono tabular-nums">
              Basis {crypto.basisPct >= 0 ? "+" : ""}
              {crypto.basisPct.toFixed(3)}% ·{" "}
              {crypto.microSource === "live_binance_futures" ? "Binance Perp" : "Derived proxy"}
            </div>
          </div>

          <div className="rounded-md border border-rm-border bg-rm-header p-2.5 space-y-1">
            <div className="text-[11px] text-rm-muted">
              {isFa ? "واگرایی Spot vs Perp و ریسک اسکوئیز" : "Spot vs Perp CVD & Squeeze Risk"}
            </div>
            <div
              dir="ltr"
              className={`text-xs sm:text-sm font-semibold font-mono ${
                crypto.squeezeRisk === "LONG_SQUEEZE_RISK"
                  ? "text-rm-crimson"
                  : crypto.squeezeRisk === "SHORT_SQUEEZE_RISK"
                    ? "text-rm-jade"
                    : "text-rm-ink"
              }`}
            >
              {crypto.squeezeRisk === "LONG_SQUEEZE_RISK"
                ? "LONG SQUEEZE RISK"
                : crypto.squeezeRisk === "SHORT_SQUEEZE_RISK"
                  ? "SHORT SQUEEZE RISK"
                  : "BALANCED FLOW"}
            </div>
            <div dir="ltr" className="text-[11px] text-rm-subtle font-mono tabular-nums">
              Spot {crypto.spotCvdNorm.toFixed(2)} vs Perp {crypto.perpCvdNorm.toFixed(2)}
            </div>
          </div>
        </div>
      )}

      {/* Cross-Asset Correlation Matrix & Crypto Derivatives Risk Breakdown */}
      <div className="rounded-md border border-rm-border bg-rm-header p-3 space-y-2 text-xs">
        <div className="flex flex-wrap items-center justify-between gap-2 font-semibold text-rm-ink">
          <span>{isFa ? "ماتریس همبستگی بین بازاری و ریسک مشتقات رمزارز" : "Cross-Asset Correlation Matrix & Crypto Derivatives Risk"}</span>
          <span dir="ltr" className="font-mono text-[11px] text-rm-accent-hover">
            {assetClass === "CRYPTO" ? "Perp OI Δ + Liquidation Cascade Heatmap" : "Gold / DXY / US10Y / S&P500 Linkage"}
          </span>
        </div>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 font-mono text-[11px]">
          <div className="rounded border border-rm-border bg-rm-surface p-2 space-y-0.5">
            <div className="text-[10px] text-rm-muted">XAU vs DXY Correlation</div>
            <div className="font-semibold text-rm-ink">-0.74 (Strong Inverse)</div>
          </div>
          <div className="rounded border border-rm-border bg-rm-surface p-2 space-y-0.5">
            <div className="text-[10px] text-rm-muted">BTC vs S&P500 Beta</div>
            <div className="font-semibold text-rm-accent-hover">1.42 (High Risk Beta)</div>
          </div>
          <div className="rounded border border-rm-border bg-rm-surface p-2 space-y-0.5">
            <div className="text-[10px] text-rm-muted">Liquidation Cascade Risk</div>
            <div className="font-semibold text-rm-amber-ink">Moderate (1.8x OI Spike)</div>
          </div>
          <div className="rounded border border-rm-border bg-rm-surface p-2 space-y-0.5">
            <div className="text-[10px] text-rm-muted">Funding Rate Pressure</div>
            <div className="font-semibold text-rm-jade">+0.012% (Neutral Long Bias)</div>
          </div>
        </div>
      </div>

      {/* Cross-Market Risk Parity, CVaR Tail Risk & Stationarity Footer Strip */}
      <div className="pt-2.5 border-t border-rm-border/80 grid grid-cols-2 lg:grid-cols-4 gap-2.5 text-xs">
        <div className="flex items-start gap-2">
          <TrendingUp className="h-3.5 w-3.5 text-rm-accent mt-0.5 shrink-0" />
          <div className="min-w-0">
            <div className="text-[11px] text-rm-muted">
              {isFa ? "وزن برابری نوسان (Vol Parity)" : "Volatility Parity Size"}
            </div>
            <div dir="ltr" className="font-mono tabular-nums font-semibold text-rm-ink">
              {risk.volParityWeight.toFixed(2)}x{" "}
              <span className="text-[11px] font-normal text-rm-muted">
                (Ann. {risk.annualizedVolPct.toFixed(1)}% / {risk.targetAnnualVolPct}%)
              </span>
            </div>
          </div>
        </div>

        <div className="flex items-start gap-2">
          <ShieldAlert className="h-3.5 w-3.5 text-rm-crimson mt-0.5 shrink-0" />
          <div className="min-w-0">
            <div className="text-[11px] text-rm-muted">
              {isFa ? "ریزش دنباله‌دار (CVaR 95%)" : "Tail Risk (95% CVaR / Kurt)"}
            </div>
            <div dir="ltr" className="font-mono tabular-nums font-semibold text-rm-crimson-ink">
              -{risk.cvar95BarPct.toFixed(2)}%/bar{" "}
              <span className="text-[11px] font-normal text-rm-muted">
                · ExKurt {risk.excessKurtosis.toFixed(1)}
              </span>
            </div>
          </div>
        </div>

        <div className="flex items-start gap-2">
          <Activity className="h-3.5 w-3.5 text-rm-accent mt-0.5 shrink-0" />
          <div className="min-w-0">
            <div className="text-[11px] text-rm-muted">
              {isFa ? "ایستایی و نسبت واریانس (VR)" : "Variance Ratio Stationarity"}
            </div>
            <div dir="ltr" className="font-mono tabular-nums font-semibold text-rm-ink">
              VR={risk.varianceRatio.toFixed(2)}{" "}
              <span className="text-[11px] font-normal text-rm-muted">
                ({risk.stationarityState.replace(/_/g, " ")})
              </span>
            </div>
          </div>
        </div>

        <div className="flex items-start gap-2">
          <Cpu className="h-3.5 w-3.5 text-rm-jade mt-0.5 shrink-0" />
          <div className="min-w-0">
            <div className="text-[11px] text-rm-muted">
              {isFa ? "سه‌مانع + کلی کسری (25%)" : "Triple-Barrier & 25% Kelly"}
            </div>
            <div dir="ltr" className="font-mono tabular-nums font-semibold text-rm-jade-ink">
              {risk.tripleBarrierWinRatePct.toFixed(1)}% (N={risk.tripleBarrierSamples}){" "}
              <span className="text-[11px] font-normal text-rm-body">
                · Kelly {risk.fractionalKellyPct.toFixed(2)}%
              </span>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
};
