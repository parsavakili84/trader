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
          icon: <TrendingDown className="h-4 w-4 text-[#C85A4E]" />,
          label: isFa ? "هشدار نزولی / بازگشت بازار" : "Bearish Reversal Alert",
          color: "text-[#C85A4E]",
        }
      : forecast.signal === "BULLISH_ENTRY_WATCH"
        ? {
            icon: <TrendingUp className="h-4 w-4 text-[#2F9E7F]" />,
            label: isFa ? "زیر نظر برای ورود صعودی" : "Bullish Entry Zone Watch",
            color: "text-[#2F9E7F]",
          }
        : {
            icon: <MinusCircle className="h-4 w-4 text-[#E5B87A]" />,
            label: isFa ? "خنثی / انتظار برای تایید" : "Neutral — Wait for Confirmation",
            color: "text-[#E5B87A]",
          };

  const bearRiskColor =
    bear.riskLevel === "HIGH_WARNING"
      ? "border-[#C85A4E]/50 bg-[#C85A4E]/15 text-[#E59288]"
      : bear.riskLevel === "ELEVATED"
        ? "border-[#D18A3B]/40 bg-[#D18A3B]/15 text-[#E5B87A]"
        : "border-[#2F2A24] bg-[#141210] text-[#E7E0D3]";

  const getRlActionBadge = (action: RlPolicyAction) => {
    switch (action) {
      case "STRONG_BULL":
        return {
          label: isFa ? "خرید قدرتمند (Strong Bull)" : "STRONG BULL",
          cls: "border-[#2F9E7F]/70 bg-[#2F9E7F]/20 text-[#6FD4B8]",
        };
      case "CAUTIOUS_LONG":
        return {
          label: isFa ? "خرید محتاطانه (Cautious Long)" : "CAUTIOUS LONG",
          cls: "border-[#D4A44A]/70 bg-[#D4A44A]/20 text-[#E2B862]",
        };
      case "WAIT_PRESERVE":
        return {
          label: isFa ? "صبر و حفظ سرمایه (Wait & Preserve)" : "WAIT PRESERVE",
          cls: "border-[#D18A3B]/70 bg-[#D18A3B]/20 text-[#E5B87A]",
        };
      case "CAUTIOUS_SHORT":
        return {
          label: isFa ? "فروش محتاطانه (Cautious Short)" : "CAUTIOUS SHORT",
          cls: "border-[#D18A3B]/70 bg-[#D18A3B]/20 text-[#E5B87A]",
        };
      case "STRONG_BEAR":
        return {
          label: isFa ? "فروش قدرتمند (Strong Bear)" : "STRONG BEAR",
          cls: "border-[#C85A4E]/70 bg-[#C85A4E]/20 text-[#E59288]",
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
      className="rounded-lg border border-[#2F2A24] bg-[#1A1816] p-4 space-y-3.5"
      data-testid="ml-forecast-panel"
    >
      {/* 1. Header */}
      <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b border-[#2F2A24]/80">
        <div className="flex items-center gap-2">
          <div className="p-1 rounded bg-[#D4A44A]/10 border border-[#D4A44A]/30">
            <Cpu className="h-4 w-4 text-[#D4A44A]" />
          </div>
          <div>
            <h3 className="text-sm font-semibold text-[#F2ECE1] flex items-center gap-1.5">
              <span>
                {isFa
                  ? `موتور هوش مصنوعی، یادگیری عمیق و RL طلا (${symbol})`
                  : `Gold AI Engine: Deep Learning, Predict & RL (${symbol})`}
              </span>
              <Sparkles className="h-3.5 w-3.5 text-[#D4A44A] inline" />
            </h3>
            <div className="text-[10.5px] text-[#A69B8A]">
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
                ? "border-[#2F9E7F]/50 bg-[#2F9E7F]/15 text-[#6FD4B8]"
                : forecast.validationTier === "MARGINAL_EDGE"
                  ? "border-[#D4A44A]/50 bg-[#D4A44A]/15 text-[#E2B862]"
                  : "border-[#D18A3B]/50 bg-[#D18A3B]/15 text-[#E5B87A]"
            }`}
          >
            {forecast.skillValidated
              ? "OOS VALIDATED"
              : forecast.validationTier === "MARGINAL_EDGE"
                ? "SOFT EDGE / ADVISORY"
                : "UNVALIDATED / NO EDGE"}
          </span>
          <span className="text-[11px] font-mono tabular-nums text-[#A69B8A]">
            OOS Acc {forecast.oosAccuracyPct.toFixed(1)}% · Brier {forecast.oosBrierScore.toFixed(3)} · N=
            {forecast.trainingSamples}
          </span>
        </div>
      </div>

      {forecast.experience && (
        <div
          data-testid="ml-experience-strip"
          className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 border-b border-[#2F2A24]/70 pb-2 text-[11px]"
        >
          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
            <span className="text-[#A69B8A]">
              {isFa ? "سطح تجربه و اختیار مدل:" : "AI Experience & Authority:"}
            </span>
            <span
              className={`font-semibold ${
                forecast.experience.tier === "VETERAN"
                  ? "text-[#6FD4B8]"
                  : forecast.experience.tier === "EXPERIENCED"
                    ? "text-[#E2B862]"
                    : forecast.experience.tier === "APPRENTICE"
                      ? "text-[#E5B87A]"
                      : "text-[#E7E0D3]"
              }`}
            >
              {isFa ? forecast.experience.labelFa : forecast.experience.labelEn}
            </span>
          </div>
          <div
            dir="ltr"
            className="flex flex-wrap items-center gap-x-2 gap-y-0.5 font-mono tabular-nums text-[#E7E0D3]"
          >
            <span
              className={
                (forecast.effectiveVoteWeightPct ?? forecast.experience.authorityPct) > 0
                  ? forecast.validationTier === "MARGINAL_EDGE"
                    ? "text-[#E2B862] font-semibold"
                    : "text-[#6FD4B8] font-semibold"
                  : "text-[#A69B8A] font-semibold"
              }
            >
              {isFa ? "وزن رای" : "Voice"}{" "}
              {forecast.effectiveVoteWeightPct ?? forecast.experience.authorityPct}%
            </span>
            <span aria-hidden="true" className="text-[#5A5045]">·</span>
            <span>
              {forecast.experience.episodesLearned.toLocaleString("en-US")} ep
            </span>
            <span aria-hidden="true" className="text-[#5A5045]">·</span>
            <span>
              {forecast.experience.totalBarsTrained.toLocaleString("en-US")} bars
            </span>
          </div>
        </div>
      )}

      {forecast.multiYearActive && (
        <div
          data-testid="ml-multiyear-prior-strip"
          className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 border-b border-[#2F2A24]/70 pb-2.5 text-[11px]"
        >
          <span className="font-medium text-[#6FD4B8]">
            {isFa
              ? "وزن‌های یادگیری چندساله در پیش‌بینی زنده فعال است"
              : "Persisted Multi-Year ML Weights Active"}
          </span>
          <div
            dir="ltr"
            className="flex flex-wrap items-center gap-x-2 gap-y-0.5 font-mono tabular-nums text-[#E7E0D3]"
          >
            <span>
              N={(forecast.multiYearSamples ?? 0).toLocaleString("en-US")}
            </span>
            <span aria-hidden="true" className="text-[#5A5045]">·</span>
            <span>
              {isFa ? "وزن" : "Prior Wt"} {forecast.multiYearWeightPct ?? 0}%
            </span>
            <span aria-hidden="true" className="text-[#5A5045]">·</span>
            <span className="text-[#E2B862]">
              {forecast.multiYearBullishProbPct ?? 50}% Bull
            </span>
            <span aria-hidden="true" className="text-[#5A5045]">·</span>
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
          className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 border-b border-[#2F2A24]/70 pb-2 text-[11px]"
        >
          <span className="text-[#A69B8A]">
            {isFa ? "کانتکست علّی فعال در مدل:" : "Active Causal Context:"}
          </span>
          <div
            dir="ltr"
            className="flex flex-wrap items-center gap-x-2 gap-y-0.5 font-mono tabular-nums text-[#E2B862]"
          >
            {forecast.regimeConditioned && (
              <span>
                Regime Prior ({(forecast.regimePriorShiftPct ?? 0) >= 0 ? "+" : ""}
                {(forecast.regimePriorShiftPct ?? 0).toFixed(1)}%)
              </span>
            )}
            {forecast.regimeConditioned && (forecast.htfContextApplied || forecast.macroContextApplied) && (
              <span aria-hidden="true" className="text-[#5A5045]">·</span>
            )}
            {forecast.htfContextApplied && (
              <span>
                4H HTF ({(forecast.htfContextShiftPct ?? 0) >= 0 ? "+" : ""}
                {(forecast.htfContextShiftPct ?? 0).toFixed(1)}%)
              </span>
            )}
            {forecast.htfContextApplied && forecast.macroContextApplied && (
              <span aria-hidden="true" className="text-[#5A5045]">·</span>
            )}
            {forecast.macroContextApplied && (
              <span className="text-[#E5B87A]">Macro Bias</span>
            )}
          </div>
        </div>
      )}

      {!forecast.skillValidated && forecast.guardrailReason && (
        <div
          data-testid="ml-guardrail-notice"
          className={`rounded-md border px-3 py-2 text-[11px] ${
            forecast.validationTier === "MARGINAL_EDGE"
              ? "border-[#D4A44A]/35 bg-[#D4A44A]/10 text-[#E2B862]"
              : "border-[#D18A3B]/35 bg-[#D18A3B]/10 text-[#E5B87A]"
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
          className="rounded-md border border-[#2F2A24] bg-[#141210] p-3 text-xs space-y-2"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#2F2A24]/70 pb-2">
            <span className="font-semibold text-[#E5B87A] flex items-center gap-1.5">
              <Cpu className="h-3.5 w-3.5 text-[#D4A44A]" />
              {isFa ? "پیش‌ساز پایدار یادگیری ماشین:" : "Durable ML Pipeline:"}
            </span>
            <span
              data-testid="ml-pipeline-status"
              className={`rounded border px-2 py-0.5 text-[10px] font-mono font-semibold ${
                mlPipeline?.status === "calibrated"
                  ? "border-[#2F9E7F]/50 bg-[#2F9E7F]/15 text-[#6FD4B8]"
                  : mlPipeline?.status === "degraded"
                    ? "border-[#C85A4E]/50 bg-[#C85A4E]/15 text-[#E59288]"
                    : "border-[#3D362E] bg-[#221F1C]/60 text-[#E7E0D3]"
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
            className="flex flex-wrap items-center gap-x-3 gap-y-1 font-mono tabular-nums text-[11px] text-[#E7E0D3]"
          >
            <span>
              {isFa ? "نمونه‌ها" : "Samples"}{" "}
              {(mlPipeline?.sampleCount ?? 0).toLocaleString("en-US")}
            </span>
            <span aria-hidden="true" className="text-[#5A5045]">·</span>
            <span>
              OOS {Number(mlPipeline?.oosAccuracyPct ?? 0).toFixed(1)}% / Brier{" "}
              {Number(mlPipeline?.oosBrier ?? 0.25).toFixed(3)}
            </span>
            <span aria-hidden="true" className="text-[#5A5045]">·</span>
            <span
              data-testid="ml-pipeline-storage"
              className={
                mlPipeline?.storageBackend === "firestore"
                  ? "text-[#6FD4B8]"
                  : "text-[#E5B87A]"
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
                <span aria-hidden="true" className="text-[#5A5045]">·</span>
                <span>v{mlPipeline?.modelVersion}</span>
              </>
            )}
          </div>

          {mlPipeline?.lastMessage && (
            <div className="rounded bg-[#221F1C]/70 px-2 py-1 text-[10.5px] text-[#A69B8A]" dir="auto">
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
                className="rounded border border-[#D4A44A]/60 bg-[#D4A44A]/15 px-2 py-0.5 text-[10px] font-semibold text-[#E2B862] hover:bg-[#D4A44A]/25 disabled:opacity-40 transition-colors"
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
                className="rounded border border-[#D18A3B]/60 bg-[#D18A3B]/15 px-2 py-0.5 text-[10px] font-semibold text-[#E5B87A] hover:bg-[#D18A3B]/25 disabled:opacity-40 transition-colors flex items-center gap-1"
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
                className="rounded border border-[#3D362E] bg-[#221F1C]/70 px-2 py-0.5 text-[10px] font-semibold text-[#E7E0D3] hover:bg-[#221F1C] transition-colors"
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
          className="rounded-md border border-[#2F2A24] bg-[#141210] p-3 text-xs space-y-2"
        >
          <div className="flex flex-wrap items-center justify-between gap-1.5 text-[11px]">
            <span className="font-semibold text-[#E2B862] flex items-center gap-1.5">
              <Network className="h-3.5 w-3.5 text-[#D4A44A]" />
              {isFa ? "شبکه عصبی عمیق (Deep Residual MLP):" : "Deep Neural Network Architecture:"}
            </span>
            <span className="font-mono text-[#A69B8A]">
              12 In → 16 SiLU → 8 SiLU → 1 Sigmoid + Linear Skip (AdamW)
            </span>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-1 font-mono text-center">
            <div className="rounded border border-[#2F2A24]/80 bg-[#1A1816] p-1.5">
              <div className="text-[10px] text-[#A69B8A] font-sans">
                {isFa ? "احتمال صعود عمیق" : "Deep MLP Bull"}
              </div>
              <div className="text-xs font-semibold text-[#E2B862] mt-0.5">
                {dl.dlBullishProbPct}%
              </div>
              <div className="text-[9.5px] text-[#847A6C]">
                {isFa ? `وزن ${dl.dlWeightPct}%` : `Weight ${dl.dlWeightPct}%`}
              </div>
            </div>

            <div className="rounded border border-[#2F2A24]/80 bg-[#1A1816] p-1.5">
              <div className="text-[10px] text-[#A69B8A] font-sans">
                {isFa ? "احتمال لجستیک" : "Logistic Bull"}
              </div>
              <div className="text-xs font-semibold text-[#F2ECE1] mt-0.5">
                {dl.logisticBullishProbPct}%
              </div>
              <div className="text-[9.5px] text-[#847A6C]">
                {isFa ? `وزن ${dl.logisticWeightPct}%` : `Weight ${dl.logisticWeightPct}%`}
              </div>
            </div>

            <div className="rounded border border-[#2F2A24]/80 bg-[#1A1816] p-1.5">
              <div className="text-[10px] text-[#A69B8A] font-sans">
                {isFa ? "دقت OOS شبکه" : "Deep MLP OOS Acc"}
              </div>
              <div className="text-xs font-semibold text-[#2F9E7F] mt-0.5">
                {dl.dlOosAccuracyPct.toFixed(1)}%
              </div>
              <div className="text-[9.5px] text-[#847A6C]">
                Brier {dl.dlOosBrierScore.toFixed(3)}
              </div>
            </div>

            <div className="rounded border border-[#2F2A24]/80 bg-[#1A1816] p-1.5">
              <div className="text-[10px] text-[#A69B8A] font-sans">
                {isFa ? "ترکیب هوشمند" : "Meta-Learner"}
              </div>
              <div className="text-xs font-semibold text-[#E5B87A] mt-0.5">
                Inverse-Brier
              </div>
              <div className="text-[9.5px] text-[#847A6C]">
                Hedge EMA
              </div>
            </div>
          </div>
        </div>
      )}

      {/* 3. Signal & Hypothetical Entry Zone */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pb-3 border-b border-[#2F2A24]/80">
        <div>
          <div className="text-[11px] text-[#A69B8A]">
            {isFa
              ? `خروجی مدل ترکیبی (${forecast.horizonBars} کندل آینده)`
              : `Ensemble Signal (${forecast.horizonBars}-Bar Horizon)`}
          </div>
          <div className={`mt-1 flex items-center gap-1.5 text-sm font-semibold ${signalMeta.color}`}>
            {signalMeta.icon}
            <span>{signalMeta.label}</span>
          </div>
          <div className="mt-1 text-[11px] text-[#A69B8A]">
            {forecast.modelName}
          </div>
        </div>

        <div className="font-mono tabular-nums">
          <div className="text-[11px] font-sans text-[#A69B8A]">
            {isFa ? "محدوده فرضی نقطه ورود (Entry Zone)" : "Hypothetical Entry Zone (ATR/EMA Pocket)"}
          </div>
          <div dir="ltr" className="mt-1 text-sm font-semibold text-[#E2B862] inline-block">
            {fmtUsd(forecast.entryZoneLow)} – {fmtUsd(forecast.entryZoneHigh)}
          </div>
          <div className="mt-0.5 text-[11px] font-sans text-[#A69B8A]">
            {isFa
              ? "مقیاس پژوهشی — همیشه با حد ابطال کندل بسته بررسی شود"
              : "Research zone only — validate with closed-candle invalidation"}
          </div>
        </div>
      </div>

      {/* 4. Bullish vs Bearish Probability Bar */}
      <div className="space-y-1.5">
        <div className="flex items-center justify-between text-xs font-mono tabular-nums">
          <span className="text-[#2F9E7F] font-semibold">
            {isFa ? "احتمال صعودی انسمبل" : "Ensemble Bullish"} {forecast.bullishProbPct}%
          </span>
          <span className="text-[#C85A4E] font-semibold">
            {isFa ? "احتمال نزولی انسمبل" : "Ensemble Bearish"} {forecast.bearishProbPct}%
          </span>
        </div>
        <div className="flex h-2 w-full overflow-hidden rounded-xs bg-[#221F1C]">
          <div
            className="bg-[#2F9E7F] transition-all"
            style={{ width: `${forecast.bullishProbPct}%` }}
          />
          <div
            className="bg-[#C85A4E] transition-all"
            style={{ width: `${forecast.bearishProbPct}%` }}
          />
        </div>
      </div>

      {/* 5. Multi-Horizon Price & Probability Predictions Table (+4b, +8b, +12b) */}
      {preds.length > 0 && (
        <div
          data-testid="multi-horizon-predict-section"
          className="rounded-md border border-[#2F2A24] bg-[#141210] p-3 space-y-2"
        >
          <div className="flex flex-wrap items-center justify-between gap-1.5">
            <span className="text-xs font-semibold text-[#E7E0D3] flex items-center gap-1.5">
              <Target className="h-3.5 w-3.5 text-[#D4A44A]" />
              {isFa
                ? "پیش‌بینی افق چندگانه قیمت و احتمال (+۴، +۸، +۱۲ کندل):"
                : "Multi-Horizon Price & Probability Predictions:"}
            </span>
            <span className="text-[10.5px] font-mono text-[#A69B8A]">
              {isFa ? "کانال تلورانس ATR" : "Trailing ATR Cones"}
            </span>
          </div>

          <div className="overflow-x-auto">
            <table
              dir="ltr"
              className="w-full text-left font-mono tabular-nums text-[11px] border-collapse"
            >
              <thead>
                <tr className="border-b border-[#2F2A24] text-[10px] text-[#A69B8A] uppercase font-sans">
                  <th className="py-1 px-2">{isFa ? "افق" : "Horizon"}</th>
                  <th className="py-1 px-2">{isFa ? "صعود / نزول" : "Bull / Bear"}</th>
                  <th className="py-1 px-2">{isFa ? "تارگت میانه" : "Mid Target"}</th>
                  <th className="py-1 px-2">{isFa ? "دامنه پایین – بالا" : "Low – High Range"}</th>
                  <th className="py-1 px-2 text-right">{isFa ? "تغییر انتظاری" : "Exp. Move"}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#2F2A24]/60">
                {preds.map((p) => {
                  const isBull = p.bullishProbPct >= 50;
                  const movePos = p.expectedMovePct >= 0;
                  return (
                    <tr key={p.horizonBars} className="hover:bg-[#221F1C]/50 transition-colors">
                      <td className="py-1.5 px-2 font-semibold text-[#E7E0D3]">
                        +{p.horizonBars} Bars
                      </td>
                      <td className="py-1.5 px-2">
                        <span className={isBull ? "text-[#2F9E7F] font-semibold" : "text-[#C85A4E] font-semibold"}>
                          {p.bullishProbPct}% Bull
                        </span>
                        <span className="text-[#847A6C] text-[10px] ml-1">
                          / {p.bearishProbPct}% Bear
                        </span>
                      </td>
                      <td className="py-1.5 px-2 font-semibold text-[#E2B862]">
                        {fmtUsd(p.predictedPriceMid)}
                      </td>
                      <td className="py-1.5 px-2 text-[#E7E0D3] text-[10.5px]">
                        {fmtUsd(p.predictedPriceLow)} – {fmtUsd(p.predictedPriceHigh)}
                      </td>
                      <td className="py-1.5 px-2 text-right font-semibold">
                        <span className={movePos ? "text-[#2F9E7F]" : "text-[#C85A4E]"}>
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
          className="rounded-md border border-[#2F2A24] bg-[#141210] p-3 text-xs space-y-2.5"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#2F2A24]/70 pb-2">
            <div className="flex items-center gap-1.5">
              <ShieldCheck className="h-4 w-4 text-[#2F9E7F]" />
              <span className="font-semibold text-[#F2ECE1]">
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
                  className="rounded border border-[#3D362E] bg-[#221F1C]/80 px-2 py-0.5 text-[10px] text-[#E7E0D3] hover:border-[#C85A4E] hover:text-[#E59288] transition-colors flex items-center gap-1"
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
            <div className="rounded border border-[#2F2A24]/80 bg-[#1A1816] p-1.5">
              <div className="text-[10px] text-[#A69B8A] font-sans">
                {isFa ? "سود خالص RL" : "RL Net Return"}
              </div>
              <div
                className={`text-xs font-semibold mt-0.5 ${
                  rl.rlCumulativeNetR >= 0 ? "text-[#2F9E7F]" : "text-[#C85A4E]"
                }`}
              >
                {rl.rlCumulativeNetR >= 0 ? "+" : ""}
                {rl.rlCumulativeNetR.toFixed(2)}R
              </div>
              <div className="text-[9.5px] text-[#847A6C]">
                {isFa ? `پایه: ${rl.baselineCumulativeNetR.toFixed(1)}R` : `Base: ${rl.baselineCumulativeNetR.toFixed(1)}R`}
              </div>
            </div>

            <div className="rounded border border-[#2F2A24]/80 bg-[#1A1816] p-1.5">
              <div className="text-[10px] text-[#A69B8A] font-sans">
                {isFa ? "حداکثر افت سرمایه" : "Max Drawdown"}
              </div>
              <div className="text-xs font-semibold text-[#E5B87A] mt-0.5">
                {rl.rlMaxDrawdownR.toFixed(2)}R
              </div>
              <div className="text-[9.5px] text-[#847A6C]">
                {isFa ? `پایه: ${rl.baselineMaxDrawdownR.toFixed(1)}R` : `Base: ${rl.baselineMaxDrawdownR.toFixed(1)}R`}
              </div>
            </div>

            <div className="rounded border border-[#2F2A24]/80 bg-[#1A1816] p-1.5">
              <div className="text-[10px] text-[#A69B8A] font-sans">
                {isFa ? "ضررهای فیلترشده" : "Losses Skipped"}
              </div>
              <div className="text-xs font-semibold text-[#6FD4B8] mt-0.5">
                {rl.skippedLossesCount}
              </div>
              <div className="text-[9.5px] text-[#847A6C]">
                {isFa ? "حفظ سرمایه در رِنج" : "Saved in chop"}
              </div>
            </div>

            <div className="rounded border border-[#2F2A24]/80 bg-[#1A1816] p-1.5">
              <div className="text-[10px] text-[#A69B8A] font-sans">
                {isFa ? "اپیزودهای آموزش" : "Episodes Trained"}
              </div>
              <div className="text-xs font-semibold text-[#E2B862] mt-0.5">
                {rl.episodesLearned}
              </div>
              <div className="text-[9.5px] text-[#847A6C]">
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
                  className="rounded border border-[#2F2A24] bg-[#1A1816] p-2 space-y-1"
                >
                  <div className="flex items-center justify-between font-sans">
                    <span className="text-[#E7E0D3] font-semibold flex items-center gap-1.5 text-[10.5px]">
                      <Sliders className="h-3 w-3 text-[#D4A44A]" />
                      {isFa ? "بهینه‌سازی حجم پوزیشن:" : "Position Sizing:"}
                    </span>
                    <span
                      className={`px-1.5 py-0.2 rounded text-[9.5px] font-bold ${
                        rl.positionSizing.sizingTier === "AGGRESSIVE"
                          ? "bg-[#D4A44A]/20 text-[#E2B862] border border-[#D4A44A]/40"
                          : rl.positionSizing.sizingTier === "MODERATE"
                            ? "bg-[#2F9E7F]/20 text-[#6FD4B8] border border-[#2F9E7F]/40"
                            : rl.positionSizing.sizingTier === "CONSERVATIVE"
                              ? "bg-[#D18A3B]/20 text-[#E5B87A] border border-[#D18A3B]/40"
                              : "bg-[#221F1C] text-[#A69B8A] border border-[#3D362E]"
                      }`}
                    >
                      {rl.positionSizing.sizingTier}
                    </span>
                  </div>
                  <div className="flex items-baseline justify-between text-xs">
                    <span className="text-[#A69B8A] text-[10px] font-sans">
                      {isFa ? "ضریب حجم پیشنهادی" : "Size Multiplier"}
                    </span>
                    <span className="font-bold text-[#E2B862]">
                      {rl.positionSizing.sizeMultiplier.toFixed(2)}x
                      <span className="text-[#A69B8A] font-normal ml-1">
                        ({rl.positionSizing.recommendedRiskPct}% risk)
                      </span>
                    </span>
                  </div>
                  <div className="flex items-center justify-between text-[10px] text-[#847A6C]">
                    <span>{isFa ? "مقیاس نوسان (Vol Scale)" : "Vol Target Scale"}</span>
                    <span>{rl.positionSizing.volatilityScale.toFixed(2)}x</span>
                  </div>
                </div>
              )}

              {/* Stop-Loss Trailing */}
              {rl.trailingStop && (
                <div
                  data-testid="rl-trailing-stop-card"
                  className="rounded border border-[#2F2A24] bg-[#1A1816] p-2 space-y-1"
                >
                  <div className="flex items-center justify-between font-sans">
                    <span className="text-[#E7E0D3] font-semibold flex items-center gap-1.5 text-[10.5px]">
                      <ArrowUpRight className="h-3 w-3 text-[#2F9E7F]" />
                      {isFa ? "تریل حد ضرر بر مبنای R:" : "Stop-Loss Trailing:"}
                    </span>
                    <span className="text-[10px] text-[#6FD4B8] font-bold">
                      {rl.trailingStop.enabled ? (isFa ? "فعال" : "ACTIVE") : (isFa ? "غیرفعال" : "OFF")}
                    </span>
                  </div>
                  <div className="flex items-baseline justify-between text-xs">
                    <span className="text-[#A69B8A] text-[10px] font-sans">
                      {isFa ? "نقطه سر‌به‌سر (BE)" : "Breakeven Lock"}
                    </span>
                    <span className="text-[#6FD4B8]">
                      +1.0R{" "}
                      {rl.trailingStop.enabled && (
                        <span className="text-[#A69B8A] text-[10px]">
                          ({fmtUsd(rl.trailingStop.breakevenTriggerPrice)})
                        </span>
                      )}
                    </span>
                  </div>
                  <div className="flex items-center justify-between text-[10px] text-[#847A6C]">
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
              className="rounded bg-[#121110]/70 px-2.5 py-1.5 border border-[#2F2A24]/60 text-[10.5px] font-mono text-[#A69B8A] flex flex-wrap items-center justify-between gap-1.5"
            >
              <span className="flex items-center gap-1 text-[#E7E0D3] font-sans">
                <Activity className="h-3 w-3 text-[#D4A44A]" />
                {isFa ? "شکل‌دهی پاداش (ریسک تعدیل‌شده و جریمه MAE):" : "Reward Shaping (Risk-Adjusted R & MAE):"}
              </span>
              <span>
                Avg Reward:{" "}
                <span className="text-[#6FD4B8] font-semibold">
                  {rl.rewardShaping.avgShapedReward >= 0 ? "+" : ""}
                  {rl.rewardShaping.avgShapedReward.toFixed(3)}
                </span>{" "}
                · MFE Eff:{" "}
                <span className="text-[#E2B862]">{rl.rewardShaping.mfeEfficiencyPct.toFixed(1)}%</span> ·
                Downside:{" "}
                <span className="text-[#E59288]">{rl.rewardShaping.downsideAversionRatio}x</span>
                {rl.rewardShaping.avgMaeR !== undefined && (
                  <>
                    {" "}· MAE:{" "}
                    <span className="text-[#E5B87A] font-semibold">
                      {rl.rewardShaping.avgMaeR.toFixed(2)}R
                    </span>
                  </>
                )}
              </span>
            </div>
          )}

          <div className="rounded bg-[#221F1C]/60 p-2 text-[11px] text-[#E7E0D3] border border-[#2F2A24]/60">
            <span className="font-semibold text-[#F2ECE1]">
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
        <div className="text-[11px] font-semibold text-[#E7E0D3]">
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
                <span className="font-sans text-[#E7E0D3] truncate">
                  {drv.name}
                  {contrarianWt && (
                    <span className="ml-1 text-[10px] text-[#847A6C]">(mean-rev wt)</span>
                  )}
                </span>
                <span className={positive ? "text-[#2F9E7F]" : "text-[#C85A4E]"}>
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
