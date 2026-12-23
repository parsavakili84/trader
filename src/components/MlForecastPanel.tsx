import React, { useState } from "react";
import {
  Cpu,
  AlertTriangle,
  TrendingUp,
  TrendingDown,
  MinusCircle,
  Network,
  RotateCcw,
  ShieldCheck,
  Target,
  Sparkles,
  Sliders,
  ArrowUpRight,
  Activity,
} from "lucide-react";
import type { MlDirectionalForecast, RlPolicyAction } from "../quant/types";

export interface MlPipelinePanelInfo {
  status: "warmup" | "calibrated" | "degraded" | "none";
  modelVersion: number | null;
  sampleCount: number;
  oosAccuracyPct: number;
  oosBrier: number;
  storageBackend: "firestore" | "local-fallback" | "unknown";
  busy: boolean;
  lastMessage: string | null;
}

interface MlForecastPanelProps {
  symbol: string;
  forecast: MlDirectionalForecast;
  lang: "en" | "fa";
  onResetRlMemory?: () => void;
  /** Durable Firestore pipeline status + controls (server-trusted). */
  mlPipeline?: MlPipelinePanelInfo | null;
  onMlRetrain?: () => void;
  onMlRollback?: () => void;
  onMlExport?: () => void;
}

function fmtUsd(v: number): string {
  const d = v >= 1000 ? 2 : v >= 10 ? 3 : 4;
  return `$${v.toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d })}`;
}

export const MlForecastPanel: React.FC<MlForecastPanelProps> = ({
  symbol,
  forecast,
  lang,
  onResetRlMemory,
  mlPipeline,
  onMlRetrain,
  onMlRollback,
  onMlExport,
}) => {
  const isFa = lang === "fa";
  const bear = forecast.bearishReversal;
  const dl = forecast.deepLearning;
  const rl = forecast.reinforcementLearning;
  const preds = forecast.predictions ?? [];
  const [resetConfirming, setResetConfirming] = useState(false);

  const signalMeta =
    forecast.signal === "BEARISH_REVERSAL_ALERT"
      ? {
          icon: <TrendingDown className="h-4 w-4 text-rose-400" />,
          label: isFa ? "هشدار نزولی / بازگشت بازار" : "Bearish Reversal Alert",
          color: "text-rose-400",
        }
      : forecast.signal === "BULLISH_ENTRY_WATCH"
        ? {
            icon: <TrendingUp className="h-4 w-4 text-emerald-400" />,
            label: isFa ? "زیر نظر برای ورود صعودی" : "Bullish Entry Zone Watch",
            color: "text-emerald-400",
          }
        : {
            icon: <MinusCircle className="h-4 w-4 text-amber-300" />,
            label: isFa ? "خنثی / انتظار برای تایید" : "Neutral — Wait for Confirmation",
            color: "text-amber-300",
          };

  const bearRiskColor =
    bear.riskLevel === "HIGH_WARNING"
      ? "border-rose-500/50 bg-rose-950/25 text-rose-200"
      : bear.riskLevel === "ELEVATED"
        ? "border-amber-500/40 bg-amber-950/20 text-amber-200"
        : "border-slate-800 bg-[#0D131D] text-slate-300";

  const getRlActionBadge = (action: RlPolicyAction) => {
    switch (action) {
      case "STRONG_BULL":
        return {
          label: isFa ? "خرید قدرتمند (Strong Bull)" : "STRONG BULL",
          cls: "border-emerald-500/70 bg-emerald-500/20 text-emerald-300",
        };
      case "CAUTIOUS_LONG":
        return {
          label: isFa ? "خرید محتاطانه (Cautious Long)" : "CAUTIOUS LONG",
          cls: "border-sky-500/70 bg-sky-500/20 text-sky-200",
        };
      case "WAIT_PRESERVE":
        return {
          label: isFa ? "صبر و حفظ سرمایه (Wait & Preserve)" : "WAIT PRESERVE",
          cls: "border-amber-500/70 bg-amber-500/20 text-amber-200",
        };
      case "CAUTIOUS_SHORT":
        return {
          label: isFa ? "فروش محتاطانه (Cautious Short)" : "CAUTIOUS SHORT",
          cls: "border-orange-500/70 bg-orange-500/20 text-orange-200",
        };
      case "STRONG_BEAR":
        return {
          label: isFa ? "فروش قدرتمند (Strong Bear)" : "STRONG BEAR",
          cls: "border-rose-500/70 bg-rose-500/20 text-rose-300",
        };
    }
  };

  const rlBadge = rl ? getRlActionBadge(rl.recommendedAction) : null;

  const handleResetClick = () => {
    if (!resetConfirming) {
      setResetConfirming(true);
      return;
    }
    setResetConfirming(false);
    onResetRlMemory?.();
  };

  return (
    <section
      className="rounded-lg border border-slate-800 bg-[#111722] p-4 space-y-3.5"
      data-testid="ml-forecast-panel"
    >
      {/* 1. Header */}
      <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b border-slate-800/80">
        <div className="flex items-center gap-2">
          <div className="p-1 rounded bg-sky-500/10 border border-sky-500/30">
            <Cpu className="h-4 w-4 text-sky-400" />
          </div>
          <div>
            <h3 className="text-sm font-semibold text-slate-100 flex items-center gap-1.5">
              <span>
                {isFa
                  ? `موتور هوش مصنوعی، یادگیری عمیق و RL طلا (${symbol})`
                  : `Gold AI Engine: Deep Learning, Predict & RL (${symbol})`}
              </span>
              <Sparkles className="h-3.5 w-3.5 text-amber-400 inline" />
            </h3>
            <div className="text-[10.5px] text-slate-400">
              {isFa
                ? "مدل ترکیبی علّی (Residual MLP + رگرسیون لجستیک + یادگیری تقویتی)"
                : "Causal Ensemble: 2-Layer Residual MLP + Calibrated Logistic + Q-Learning Policy"}
            </div>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span
            data-testid="ml-guardrail-badge"
            className={`rounded border px-2 py-0.5 text-[10px] font-mono font-semibold ${
              forecast.skillValidated
                ? "border-emerald-500/50 bg-emerald-500/15 text-emerald-300"
                : forecast.validationTier === "MARGINAL_EDGE"
                  ? "border-sky-500/50 bg-sky-500/15 text-sky-200"
                  : "border-amber-500/50 bg-amber-500/15 text-amber-200"
            }`}
          >
            {forecast.skillValidated
              ? "OOS VALIDATED"
              : forecast.validationTier === "MARGINAL_EDGE"
                ? "SOFT EDGE / ADVISORY"
                : "UNVALIDATED / NO EDGE"}
          </span>
          <span className="text-[11px] font-mono tabular-nums text-slate-400">
            OOS Acc {forecast.oosAccuracyPct.toFixed(1)}% · Brier {forecast.oosBrierScore.toFixed(3)} · N=
            {forecast.trainingSamples}
          </span>
        </div>
      </div>

      {forecast.experience && (
        <div
          data-testid="ml-experience-strip"
          className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 border-b border-slate-800/70 pb-2 text-[11px]"
        >
          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
            <span className="text-slate-400">
              {isFa ? "سطح تجربه و اختیار مدل:" : "AI Experience & Authority:"}
            </span>
            <span
              className={`font-semibold ${
                forecast.experience.tier === "VETERAN"
                  ? "text-emerald-300"
                  : forecast.experience.tier === "EXPERIENCED"
                    ? "text-sky-300"
                    : forecast.experience.tier === "APPRENTICE"
                      ? "text-amber-200"
                      : "text-slate-300"
              }`}
            >
              {isFa ? forecast.experience.labelFa : forecast.experience.labelEn}
            </span>
          </div>
          <div
            dir="ltr"
            className="flex flex-wrap items-center gap-x-2 gap-y-0.5 font-mono tabular-nums text-slate-300"
          >
            <span
              className={
                (forecast.effectiveVoteWeightPct ?? forecast.experience.authorityPct) > 0
                  ? forecast.validationTier === "MARGINAL_EDGE"
                    ? "text-sky-300 font-semibold"
                    : "text-emerald-300 font-semibold"
                  : "text-slate-400 font-semibold"
              }
            >
              {isFa ? "وزن رای" : "Voice"}{" "}
              {forecast.effectiveVoteWeightPct ?? forecast.experience.authorityPct}%
            </span>
            <span aria-hidden="true" className="text-slate-600">·</span>
            <span>
              {forecast.experience.episodesLearned.toLocaleString("en-US")} ep
            </span>
            <span aria-hidden="true" className="text-slate-600">·</span>
            <span>
              {forecast.experience.totalBarsTrained.toLocaleString("en-US")} bars
            </span>
          </div>
        </div>
      )}

      {forecast.multiYearActive && (
        <div
          data-testid="ml-multiyear-prior-strip"
          className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 border-b border-slate-800/70 pb-2.5 text-[11px]"
        >
          <span className="font-medium text-emerald-300">
            {isFa
              ? "وزن‌های یادگیری چندساله در پیش‌بینی زنده فعال است"
              : "Persisted Multi-Year ML Weights Active"}
          </span>
          <div
            dir="ltr"
            className="flex flex-wrap items-center gap-x-2 gap-y-0.5 font-mono tabular-nums text-slate-300"
          >
            <span>
              N={(forecast.multiYearSamples ?? 0).toLocaleString("en-US")}
            </span>
            <span aria-hidden="true" className="text-slate-600">·</span>
            <span>
              {isFa ? "وزن" : "Prior Wt"} {forecast.multiYearWeightPct ?? 0}%
            </span>
            <span aria-hidden="true" className="text-slate-600">·</span>
            <span className="text-sky-300">
              {forecast.multiYearBullishProbPct ?? 50}% Bull
            </span>
            <span aria-hidden="true" className="text-slate-600">·</span>
            <span>
              OOS {(forecast.multiYearOosAccuracyPct ?? 50).toFixed(1)}% / Brier{" "}
              {(forecast.multiYearOosBrierScore ?? 0.25).toFixed(3)}
            </span>
          </div>
        </div>
      )}

      {(forecast.regimeConditioned || forecast.htfContextApplied || forecast.macroContextApplied) && (
        <div
          data-testid="ml-context-strip"
          className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 border-b border-slate-800/70 pb-2 text-[11px]"
        >
          <span className="text-slate-400">
            {isFa ? "کانتکست علّی فعال در مدل:" : "Active Causal Context:"}
          </span>
          <div
            dir="ltr"
            className="flex flex-wrap items-center gap-x-2 gap-y-0.5 font-mono tabular-nums text-sky-300"
          >
            {forecast.regimeConditioned && (
              <span>
                Regime Prior ({(forecast.regimePriorShiftPct ?? 0) >= 0 ? "+" : ""}
                {(forecast.regimePriorShiftPct ?? 0).toFixed(1)}%)
              </span>
            )}
            {forecast.regimeConditioned && (forecast.htfContextApplied || forecast.macroContextApplied) && (
              <span aria-hidden="true" className="text-slate-600">·</span>
            )}
            {forecast.htfContextApplied && (
              <span>
                4H HTF ({(forecast.htfContextShiftPct ?? 0) >= 0 ? "+" : ""}
                {(forecast.htfContextShiftPct ?? 0).toFixed(1)}%)
              </span>
            )}
            {forecast.htfContextApplied && forecast.macroContextApplied && (
              <span aria-hidden="true" className="text-slate-600">·</span>
            )}
            {forecast.macroContextApplied && (
              <span className="text-amber-300">Macro Bias</span>
            )}
          </div>
        </div>
      )}

      {!forecast.skillValidated && forecast.guardrailReason && (
        <div
          data-testid="ml-guardrail-notice"
          className={`rounded-md border px-3 py-2 text-[11px] ${
            forecast.validationTier === "MARGINAL_EDGE"
              ? "border-sky-500/35 bg-sky-950/20 text-sky-200"
              : "border-amber-500/35 bg-amber-950/20 text-amber-200"
          }`}
        >
          {isFa
            ? forecast.validationTier === "MARGINAL_EDGE"
              ? `لبه آماری مرزی (دقت ${forecast.oosAccuracyPct.toFixed(1)}% / Brier ${forecast.oosBrierScore.toFixed(3)}) — مدل با وزن مشورتی نرم (${forecast.effectiveVoteWeightPct ?? 0}%) در برآیند مشارکت دارد.`
              : "دقت خارج‌نمونه مدل کمتر از آستانه آماری است — وزن جهت‌دهی AI در برآیند خنثی (۰) لحاظ می‌شود."
            : forecast.guardrailReason}
        </div>
      )}

      {/* Durable ML pipeline status + controls (server-trusted Firestore/local state) */}
      {(mlPipeline || onMlRetrain || onMlRollback || onMlExport) && (
        <div
          data-testid="ml-pipeline-card"
          className="rounded-md border border-slate-800 bg-[#0D131D] p-3 text-xs space-y-2"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800/70 pb-2">
            <span className="font-semibold text-amber-300 flex items-center gap-1.5">
              <Cpu className="h-3.5 w-3.5 text-amber-400" />
              {isFa ? "پیش‌ساز پایدار یادگیری ماشین:" : "Durable ML Pipeline:"}
            </span>
            <span
              data-testid="ml-pipeline-status"
              className={`rounded border px-2 py-0.5 text-[10px] font-mono font-semibold ${
                mlPipeline?.status === "calibrated"
                  ? "border-emerald-500/50 bg-emerald-500/15 text-emerald-300"
                  : mlPipeline?.status === "degraded"
                    ? "border-rose-500/50 bg-rose-500/15 text-rose-300"
                    : "border-slate-600 bg-slate-800/40 text-slate-300"
              }`}
            >
              {isFa
                ? mlPipeline?.status === "calibrated"
                  ? "کالیبره‌شده"
                  : mlPipeline?.status === "degraded"
                    ? "تجزیه‌یافته"
                    : mlPipeline?.status === "warmup"
                      ? "دوره گرم‌شدن"
                      : "مدل ثبت‌شده ندارد"
                : (mlPipeline?.status ?? "none").toUpperCase()}
            </span>
          </div>

          <div
            dir="ltr"
            className="flex flex-wrap items-center gap-x-3 gap-y-1 font-mono tabular-nums text-[11px] text-slate-300"
          >
            <span>
              {isFa ? "نمونه‌ها" : "Samples"}{" "}
              {(mlPipeline?.sampleCount ?? 0).toLocaleString("en-US")}
            </span>
            <span aria-hidden="true" className="text-slate-600">·</span>
            <span>
              OOS {Number(mlPipeline?.oosAccuracyPct ?? 0).toFixed(1)}% / Brier{" "}
              {Number(mlPipeline?.oosBrier ?? 0.25).toFixed(3)}
            </span>
            <span aria-hidden="true" className="text-slate-600">·</span>
            <span
              data-testid="ml-pipeline-storage"
              className={
                mlPipeline?.storageBackend === "firestore"
                  ? "text-emerald-300"
                  : "text-amber-300"
              }
            >
              {mlPipeline?.storageBackend === "firestore"
                ? "Firestore"
                : isFa
                  ? "پشتیبان محلی"
                  : "Local fallback"}
            </span>
            {(mlPipeline?.modelVersion ?? 0) > 0 && (
              <>
                <span aria-hidden="true" className="text-slate-600">·</span>
                <span>v{mlPipeline?.modelVersion}</span>
              </>
            )}
          </div>

          {mlPipeline?.lastMessage && (
            <div className="rounded bg-slate-900/60 px-2 py-1 text-[10.5px] text-slate-400" dir="auto">
              {mlPipeline.lastMessage}
            </div>
          )}

          <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
            {onMlRetrain && (
              <button
                type="button"
                data-testid="ml-retrain-btn"
                disabled={mlPipeline?.busy}
                onClick={onMlRetrain}
                className="rounded border border-sky-600/60 bg-sky-500/15 px-2 py-0.5 text-[10px] font-semibold text-sky-300 hover:bg-sky-500/25 disabled:opacity-40 transition-colors"
              >
                {isFa ? "بازآموزی مدل" : "Retrain"}
              </button>
            )}
            {onMlRollback && (
              <button
                type="button"
                data-testid="ml-rollback-btn"
                disabled={mlPipeline?.busy}
                onClick={onMlRollback}
                className="rounded border border-amber-600/60 bg-amber-500/15 px-2 py-0.5 text-[10px] font-semibold text-amber-300 hover:bg-amber-500/25 disabled:opacity-40 transition-colors flex items-center gap-1"
              >
                <RotateCcw className="h-3 w-3" />
                {isFa ? "بازگشت نسخه" : "Rollback"}
              </button>
            )}
            {onMlExport && (
              <button
                type="button"
                data-testid="ml-export-btn"
                onClick={onMlExport}
                className="rounded border border-slate-700 bg-slate-800/60 px-2 py-0.5 text-[10px] font-semibold text-slate-300 hover:bg-slate-800 transition-colors"
              >
                {isFa ? "خروجی نسخه" : "Export"}
              </button>
            )}
          </div>
        </div>
      )}

      {/* 2. Deep Learning Neural Net & Meta-Ensemble Breakdown */}
      {dl && (
        <div
          data-testid="deep-learning-card"
          className="rounded-md border border-slate-800 bg-[#0D131D] p-3 text-xs space-y-2"
        >
          <div className="flex flex-wrap items-center justify-between gap-1.5 text-[11px]">
            <span className="font-semibold text-sky-300 flex items-center gap-1.5">
              <Network className="h-3.5 w-3.5 text-sky-400" />
              {isFa ? "شبکه عصبی عمیق (Deep Residual MLP):" : "Deep Neural Network Architecture:"}
            </span>
            <span className="font-mono text-slate-400">
              12 In → 16 SiLU → 8 SiLU → 1 Sigmoid + Linear Skip (AdamW)
            </span>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-1 font-mono text-center">
            <div className="rounded border border-slate-800/80 bg-[#111722] p-1.5">
              <div className="text-[10px] text-slate-400 font-sans">
                {isFa ? "احتمال صعود عمیق" : "Deep MLP Bull"}
              </div>
              <div className="text-xs font-semibold text-sky-300 mt-0.5">
                {dl.dlBullishProbPct}%
              </div>
              <div className="text-[9.5px] text-slate-500">
                {isFa ? `وزن ${dl.dlWeightPct}%` : `Weight ${dl.dlWeightPct}%`}
              </div>
            </div>

            <div className="rounded border border-slate-800/80 bg-[#111722] p-1.5">
              <div className="text-[10px] text-slate-400 font-sans">
                {isFa ? "احتمال لجستیک" : "Logistic Bull"}
              </div>
              <div className="text-xs font-semibold text-slate-200 mt-0.5">
                {dl.logisticBullishProbPct}%
              </div>
              <div className="text-[9.5px] text-slate-500">
                {isFa ? `وزن ${dl.logisticWeightPct}%` : `Weight ${dl.logisticWeightPct}%`}
              </div>
            </div>

            <div className="rounded border border-slate-800/80 bg-[#111722] p-1.5">
              <div className="text-[10px] text-slate-400 font-sans">
                {isFa ? "دقت OOS شبکه" : "Deep MLP OOS Acc"}
              </div>
              <div className="text-xs font-semibold text-emerald-400 mt-0.5">
                {dl.dlOosAccuracyPct.toFixed(1)}%
              </div>
              <div className="text-[9.5px] text-slate-500">
                Brier {dl.dlOosBrierScore.toFixed(3)}
              </div>
            </div>

            <div className="rounded border border-slate-800/80 bg-[#111722] p-1.5">
              <div className="text-[10px] text-slate-400 font-sans">
                {isFa ? "ترکیب هوشمند" : "Meta-Learner"}
              </div>
              <div className="text-xs font-semibold text-amber-300 mt-0.5">
                Inverse-Brier
              </div>
              <div className="text-[9.5px] text-slate-500">
                Hedge EMA
              </div>
            </div>
          </div>
        </div>
      )}

      {/* 3. Signal & Hypothetical Entry Zone */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pb-3 border-b border-slate-800/80">
        <div>
          <div className="text-[11px] text-slate-400">
            {isFa
              ? `خروجی مدل ترکیبی (${forecast.horizonBars} کندل آینده)`
              : `Ensemble Signal (${forecast.horizonBars}-Bar Horizon)`}
          </div>
          <div className={`mt-1 flex items-center gap-1.5 text-sm font-semibold ${signalMeta.color}`}>
            {signalMeta.icon}
            <span>{signalMeta.label}</span>
          </div>
          <div className="mt-1 text-[11px] text-slate-400">
            {forecast.modelName}
          </div>
        </div>

        <div className="font-mono tabular-nums">
          <div className="text-[11px] font-sans text-slate-400">
            {isFa ? "محدوده فرضی نقطه ورود (Entry Zone)" : "Hypothetical Entry Zone (ATR/EMA Pocket)"}
          </div>
          <div dir="ltr" className="mt-1 text-sm font-semibold text-sky-300 inline-block">
            {fmtUsd(forecast.entryZoneLow)} – {fmtUsd(forecast.entryZoneHigh)}
          </div>
          <div className="mt-0.5 text-[11px] font-sans text-slate-400">
            {isFa
              ? "مقیاس پژوهشی — همیشه با حد ابطال کندل بسته بررسی شود"
              : "Research zone only — validate with closed-candle invalidation"}
          </div>
        </div>
      </div>

      {/* 4. Bullish vs Bearish Probability Bar */}
      <div className="space-y-1.5">
        <div className="flex items-center justify-between text-xs font-mono tabular-nums">
          <span className="text-emerald-400 font-semibold">
            {isFa ? "احتمال صعودی انسمبل" : "Ensemble Bullish"} {forecast.bullishProbPct}%
          </span>
          <span className="text-rose-400 font-semibold">
            {isFa ? "احتمال نزولی انسمبل" : "Ensemble Bearish"} {forecast.bearishProbPct}%
          </span>
        </div>
        <div className="flex h-2 w-full overflow-hidden rounded-xs bg-slate-800">
          <div
            className="bg-emerald-500 transition-all"
            style={{ width: `${forecast.bullishProbPct}%` }}
          />
          <div
            className="bg-rose-500 transition-all"
            style={{ width: `${forecast.bearishProbPct}%` }}
          />
        </div>
      </div>

      {/* 5. Multi-Horizon Price & Probability Predictions Table (+4b, +8b, +12b) */}
      {preds.length > 0 && (
        <div
          data-testid="multi-horizon-predict-section"
          className="rounded-md border border-slate-800 bg-[#0D131D] p-3 space-y-2"
        >
          <div className="flex flex-wrap items-center justify-between gap-1.5">
            <span className="text-xs font-semibold text-slate-200 flex items-center gap-1.5">
              <Target className="h-3.5 w-3.5 text-sky-400" />
              {isFa
                ? "پیش‌بینی افق چندگانه قیمت و احتمال (+۴، +۸، +۱۲ کندل):"
                : "Multi-Horizon Price & Probability Predictions:"}
            </span>
            <span className="text-[10.5px] font-mono text-slate-400">
              {isFa ? "کانال تلورانس ATR" : "Trailing ATR Cones"}
            </span>
          </div>

          <div className="overflow-x-auto">
            <table
              dir="ltr"
              className="w-full text-left font-mono tabular-nums text-[11px] border-collapse"
            >
              <thead>
                <tr className="border-b border-slate-800 text-[10px] text-slate-400 uppercase font-sans">
                  <th className="py-1 px-2">{isFa ? "افق" : "Horizon"}</th>
                  <th className="py-1 px-2">{isFa ? "صعود / نزول" : "Bull / Bear"}</th>
                  <th className="py-1 px-2">{isFa ? "تارگت میانه" : "Mid Target"}</th>
                  <th className="py-1 px-2">{isFa ? "دامنه پایین – بالا" : "Low – High Range"}</th>
                  <th className="py-1 px-2 text-right">{isFa ? "تغییر انتظاری" : "Exp. Move"}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60">
                {preds.map((p) => {
                  const isBull = p.bullishProbPct >= 50;
                  const movePos = p.expectedMovePct >= 0;
                  return (
                    <tr key={p.horizonBars} className="hover:bg-slate-800/30 transition-colors">
                      <td className="py-1.5 px-2 font-semibold text-slate-300">
                        +{p.horizonBars} Bars
                      </td>
                      <td className="py-1.5 px-2">
                        <span className={isBull ? "text-emerald-400 font-semibold" : "text-rose-400 font-semibold"}>
                          {p.bullishProbPct}% Bull
                        </span>
                        <span className="text-slate-500 text-[10px] ml-1">
                          / {p.bearishProbPct}% Bear
                        </span>
                      </td>
                      <td className="py-1.5 px-2 font-semibold text-sky-300">
                        {fmtUsd(p.predictedPriceMid)}
                      </td>
                      <td className="py-1.5 px-2 text-slate-300 text-[10.5px]">
                        {fmtUsd(p.predictedPriceLow)} – {fmtUsd(p.predictedPriceHigh)}
                      </td>
                      <td className="py-1.5 px-2 text-right font-semibold">
                        <span className={movePos ? "text-emerald-400" : "text-rose-400"}>
                          {movePos ? "+" : ""}
                          {p.expectedMovePct.toFixed(2)}%
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* 6. Self-Learning Reinforcement Learning (Loss-Averse Q-Learning) Policy Card */}
      {rl && (
        <div
          data-testid="reinforcement-learning-card"
          className="rounded-md border border-slate-800 bg-[#0D131D] p-3 text-xs space-y-2.5"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800/70 pb-2">
            <div className="flex items-center gap-1.5">
              <ShieldCheck className="h-4 w-4 text-emerald-400" />
              <span className="font-semibold text-slate-200">
                {isFa
                  ? "عامل یادگیری تقویتی خود-آموز (Self-Learning RL Policy):"
                  : "Self-Learning Loss-Averse RL Policy:"}
              </span>
            </div>

            <div className="flex items-center gap-2">
              {rlBadge && (
                <span
                  data-testid="rl-action-badge"
                  className={`rounded border px-2 py-0.5 text-[10.5px] font-mono font-bold ${rlBadge.cls}`}
                >
                  {rlBadge.label}
                </span>
              )}
              {onResetRlMemory && (
                <button
                  type="button"
                  onClick={handleResetClick}
                  data-testid="reset-rl-memory-btn"
                  title={isFa ? "بازنشانی حافظه یادگیری تقویتی" : "Reset RL policy memory and replay"}
                  className="rounded border border-slate-700 bg-slate-800/80 px-2 py-0.5 text-[10px] text-slate-300 hover:border-rose-400 hover:text-rose-300 transition-colors flex items-center gap-1"
                >
                  <RotateCcw className="h-3 w-3" />
                  {resetConfirming
                    ? isFa
                      ? "تایید ریست؟"
                      : "Confirm Reset?"
                    : isFa
                      ? "ریست حافظه RL"
                      : "Reset RL"}
                </button>
              )}
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 font-mono text-center">
            <div className="rounded border border-slate-800/80 bg-[#111722] p-1.5">
              <div className="text-[10px] text-slate-400 font-sans">
                {isFa ? "سود خالص RL" : "RL Net Return"}
              </div>
              <div
                className={`text-xs font-semibold mt-0.5 ${
                  rl.rlCumulativeNetR >= 0 ? "text-emerald-400" : "text-rose-400"
                }`}
              >
                {rl.rlCumulativeNetR >= 0 ? "+" : ""}
                {rl.rlCumulativeNetR.toFixed(2)}R
              </div>
              <div className="text-[9.5px] text-slate-500">
                {isFa ? `پایه: ${rl.baselineCumulativeNetR.toFixed(1)}R` : `Base: ${rl.baselineCumulativeNetR.toFixed(1)}R`}
              </div>
            </div>

            <div className="rounded border border-slate-800/80 bg-[#111722] p-1.5">
              <div className="text-[10px] text-slate-400 font-sans">
                {isFa ? "حداکثر افت سرمایه" : "Max Drawdown"}
              </div>
              <div className="text-xs font-semibold text-amber-300 mt-0.5">
                {rl.rlMaxDrawdownR.toFixed(2)}R
              </div>
              <div className="text-[9.5px] text-slate-500">
                {isFa ? `پایه: ${rl.baselineMaxDrawdownR.toFixed(1)}R` : `Base: ${rl.baselineMaxDrawdownR.toFixed(1)}R`}
              </div>
            </div>

            <div className="rounded border border-slate-800/80 bg-[#111722] p-1.5">
              <div className="text-[10px] text-slate-400 font-sans">
                {isFa ? "ضررهای فیلترشده" : "Losses Skipped"}
              </div>
              <div className="text-xs font-semibold text-emerald-300 mt-0.5">
                {rl.skippedLossesCount}
              </div>
              <div className="text-[9.5px] text-slate-500">
                {isFa ? "حفظ سرمایه در رِنج" : "Saved in chop"}
              </div>
            </div>

            <div className="rounded border border-slate-800/80 bg-[#111722] p-1.5">
              <div className="text-[10px] text-slate-400 font-sans">
                {isFa ? "اپیزودهای آموزش" : "Episodes Trained"}
              </div>
              <div className="text-xs font-semibold text-sky-300 mt-0.5">
                {rl.episodesLearned}
              </div>
              <div className="text-[9.5px] text-slate-500">
                Q={rl.qValue.toFixed(2)}
              </div>
            </div>
          </div>

          {/* Dynamic Position Sizing & Realized R Stop Trailing Breakdown */}
          {(rl.positionSizing || rl.trailingStop) && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-0.5 text-[11px] font-mono tabular-nums">
              {/* Position Sizing */}
              {rl.positionSizing && (
                <div
                  data-testid="rl-position-sizing-card"
                  className="rounded border border-slate-800 bg-[#111722] p-2 space-y-1"
                >
                  <div className="flex items-center justify-between font-sans">
                    <span className="text-slate-300 font-semibold flex items-center gap-1.5 text-[10.5px]">
                      <Sliders className="h-3 w-3 text-sky-400" />
                      {isFa ? "بهینه‌سازی حجم پوزیشن:" : "Position Sizing:"}
                    </span>
                    <span
                      className={`px-1.5 py-0.2 rounded text-[9.5px] font-bold ${
                        rl.positionSizing.sizingTier === "AGGRESSIVE"
                          ? "bg-purple-500/20 text-purple-300 border border-purple-500/40"
                          : rl.positionSizing.sizingTier === "MODERATE"
                            ? "bg-emerald-500/20 text-emerald-300 border border-emerald-500/40"
                            : rl.positionSizing.sizingTier === "CONSERVATIVE"
                              ? "bg-sky-500/20 text-sky-300 border border-sky-500/40"
                              : "bg-slate-800 text-slate-400 border border-slate-700"
                      }`}
                    >
                      {rl.positionSizing.sizingTier}
                    </span>
                  </div>
                  <div className="flex items-baseline justify-between text-xs">
                    <span className="text-slate-400 text-[10px] font-sans">
                      {isFa ? "ضریب حجم پیشنهادی" : "Size Multiplier"}
                    </span>
                    <span className="font-bold text-sky-300">
                      {rl.positionSizing.sizeMultiplier.toFixed(2)}x
                      <span className="text-slate-400 font-normal ml-1">
                        ({rl.positionSizing.recommendedRiskPct}% risk)
                      </span>
                    </span>
                  </div>
                  <div className="flex items-center justify-between text-[10px] text-slate-500">
                    <span>{isFa ? "مقیاس نوسان (Vol Scale)" : "Vol Target Scale"}</span>
                    <span>{rl.positionSizing.volatilityScale.toFixed(2)}x</span>
                  </div>
                </div>
              )}

              {/* Stop-Loss Trailing */}
              {rl.trailingStop && (
                <div
                  data-testid="rl-trailing-stop-card"
                  className="rounded border border-slate-800 bg-[#111722] p-2 space-y-1"
                >
                  <div className="flex items-center justify-between font-sans">
                    <span className="text-slate-300 font-semibold flex items-center gap-1.5 text-[10.5px]">
                      <ArrowUpRight className="h-3 w-3 text-emerald-400" />
                      {isFa ? "تریل حد ضرر بر مبنای R:" : "Stop-Loss Trailing:"}
                    </span>
                    <span className="text-[10px] text-emerald-300 font-bold">
                      {rl.trailingStop.enabled ? (isFa ? "فعال" : "ACTIVE") : (isFa ? "غیرفعال" : "OFF")}
                    </span>
                  </div>
                  <div className="flex items-baseline justify-between text-xs">
                    <span className="text-slate-400 text-[10px] font-sans">
                      {isFa ? "نقطه سر‌به‌سر (BE)" : "Breakeven Lock"}
                    </span>
                    <span className="text-emerald-300">
                      +1.0R{" "}
                      {rl.trailingStop.enabled && (
                        <span className="text-slate-400 text-[10px]">
                          ({fmtUsd(rl.trailingStop.breakevenTriggerPrice)})
                        </span>
                      )}
                    </span>
                  </div>
                  <div className="flex items-center justify-between text-[10px] text-slate-500">
                    <span>{isFa ? "تریل داینامیک" : "Dynamic Trail"}</span>
                    <span>
                      +1.5R ({rl.trailingStop.trailDistanceAtr} ATR) · {rl.trailingStop.trailedExitsCount} trailed
                    </span>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Realized Risk-Adjusted R & MAE Reward Shaping Summary Strip */}
          {rl.rewardShaping && (
            <div
              data-testid="rl-reward-shaping-strip"
              className="rounded bg-slate-950/40 px-2.5 py-1.5 border border-slate-800/60 text-[10.5px] font-mono text-slate-400 flex flex-wrap items-center justify-between gap-1.5"
            >
              <span className="flex items-center gap-1 text-slate-300 font-sans">
                <Activity className="h-3 w-3 text-amber-400" />
                {isFa ? "شکل‌دهی پاداش (ریسک تعدیل‌شده و جریمه MAE):" : "Reward Shaping (Risk-Adjusted R & MAE):"}
              </span>
              <span>
                Avg Reward:{" "}
                <span className="text-emerald-300 font-semibold">
                  {rl.rewardShaping.avgShapedReward >= 0 ? "+" : ""}
                  {rl.rewardShaping.avgShapedReward.toFixed(3)}
                </span>{" "}
                · MFE Eff:{" "}
                <span className="text-sky-300">{rl.rewardShaping.mfeEfficiencyPct.toFixed(1)}%</span> ·
                Downside:{" "}
                <span className="text-rose-300">{rl.rewardShaping.downsideAversionRatio}x</span>
                {rl.rewardShaping.avgMaeR !== undefined && (
                  <>
                    {" "}· MAE:{" "}
                    <span className="text-amber-300 font-semibold">
                      {rl.rewardShaping.avgMaeR.toFixed(2)}R
                    </span>
                  </>
                )}
              </span>
            </div>
          )}

          <div className="rounded bg-slate-900/60 p-2 text-[11px] text-slate-300 border border-slate-800/60">
            <span className="font-semibold text-slate-200">
              {isFa ? "منطق تصمیم‌گیری RL:" : "RL Decision Rationale:"}{" "}
            </span>
            <span>{isFa ? rl.rationaleFa : rl.rationaleEn}</span>
          </div>
        </div>
      )}

      {/* 7. Dedicated Bearish Reversal / Market Downturn Alert Box */}
      <div className={`rounded-md border px-3.5 py-2.5 text-xs space-y-1.5 ${bearRiskColor}`}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1.5 font-semibold">
            <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
            {isFa ? "تشخیص نزولی شدن بازار:" : "Bearish Downturn Risk:"}{" "}
            <span className="font-mono uppercase">{bear.riskLevel.replace("_", " ")}</span>
          </span>
          <span className="font-mono tabular-nums font-semibold">
            {isFa ? "شدت ریسک نزول" : "Bearish Score"} {bear.scorePct}/100
          </span>
        </div>
        <ul dir="ltr" className="list-disc pl-4 space-y-0.5 text-[11px] opacity-90 text-left">
          {bear.triggers.slice(0, 3).map((t, idx) => (
            <li key={idx}>{t}</li>
          ))}
        </ul>
      </div>

      {/* 8. Top ML Feature Drivers (12 Stationary Causal Features) */}
      <div className="space-y-1.5 pt-1">
        <div className="text-[11px] font-semibold text-slate-300">
          {isFa
            ? "مهم‌ترین ویژگی‌های اثرگذار در مدل ML (۱۲ متغیر ایستا)"
            : "Top ML Feature Drivers (12 Stationary Causal Inputs)"}
        </div>
        <div dir="ltr" className="space-y-1">
          {forecast.topDrivers.map((drv) => {
            const positive = drv.impact >= 0;
            const contrarianWt = drv.weight < -0.001;
            return (
              <div
                key={drv.name}
                className="flex items-center justify-between gap-2 text-[11px] font-mono tabular-nums"
              >
                <span className="font-sans text-slate-300 truncate">
                  {drv.name}
                  {contrarianWt && (
                    <span className="ml-1 text-[10px] text-slate-500">(mean-rev wt)</span>
                  )}
                </span>
                <span className={positive ? "text-emerald-400" : "text-rose-400"}>
                  {positive ? "+" : ""}
                  {drv.impact.toFixed(3)} ({positive ? "Bull" : "Bear"})
                </span>
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
};
