import React, { useState } from "react";
import {
  History,
  Play,
  Square,
  LogIn,
  LogOut,
  RotateCcw,
  AlertCircle,
  CheckCircle2,
  Cloud,
} from "lucide-react";
import type { PersistedRlMemory } from "../quant/deepRlModel";
import type {
  HistoricalTrainingProgress,
  HistoricalTrainingRunRecord,
} from "../quant/types";

interface HistoricalTrainingPanelProps {
  symbol: string;
  lang: "en" | "fa";
  memory: PersistedRlMemory;
  progress: HistoricalTrainingProgress;
  runs: HistoricalTrainingRunRecord[];
  cloudLoading: boolean;
  cloudError: string | null;
  authReady: boolean;
  userDisplayName: string | null;
  isSignedIn: boolean;
  authBusy: boolean;
  onSignIn: () => void;
  onSignOut: () => void;
  onStartTraining: () => void;
  onCancelTraining: () => void;
  onResetMemory: () => void;
  onRetryCloudSync: () => void;
}

function formatYearSpan(earliestUtc: string, latestUtc: string, isFa: boolean): string {
  if (!earliestUtc || !latestUtc) {
    return isFa ? "هنوز آموزش ندیده" : "Not trained yet";
  }
  const startYear = earliestUtc.slice(0, 4);
  const endYear = latestUtc.slice(0, 4);
  const startMonth = earliestUtc.slice(0, 7);
  const endMonth = latestUtc.slice(0, 7);
  if (startYear === endYear) {
    return `${startMonth} – ${endMonth}`;
  }
  return `${startYear} – ${endYear}`;
}

function formatShortDate(iso: string): string {
  if (!iso || iso.length < 10) return "—";
  return iso.slice(0, 10);
}

export const HistoricalTrainingPanel: React.FC<HistoricalTrainingPanelProps> = ({
  symbol,
  lang,
  memory,
  progress,
  runs,
  cloudLoading,
  cloudError,
  authReady,
  userDisplayName,
  isSignedIn,
  authBusy,
  onSignIn,
  onSignOut,
  onStartTraining,
  onCancelTraining,
  onResetMemory,
  onRetryCloudSync,
}) => {
  const isFa = lang === "fa";
  const [confirmReset, setConfirmReset] = useState(false);

  const spanText = formatYearSpan(memory.earliestBarUtc, memory.latestBarUtc, isFa);
  const trainedTfsText =
    memory.trainedTimeframes.length > 0
      ? memory.trainedTimeframes.map((t) => t.toUpperCase()).join(" / ")
      : "—";

  const handleReset = () => {
    if (!confirmReset) {
      setConfirmReset(true);
      return;
    }
    setConfirmReset(false);
    onResetMemory();
  };

  return (
    <section
      data-testid="historical-training-panel"
      aria-label={
        isFa ? "یادگیری تاریخی چندساله و حافظه دائمی" : "Deep Historical Learning and Saved Memory"
      }
      className="rounded-lg border border-slate-800 bg-[#111722] p-4 space-y-3.5"
    >
      {/* Header Row */}
      <div className="flex flex-wrap items-center justify-between gap-3 pb-2.5 border-b border-slate-800/80">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <History className="h-4 w-4 text-sky-400 shrink-0" />
            <h3 className="text-sm font-semibold text-slate-100">
              {isFa
                ? `یادگیری تاریخی چندساله و حافظه دائمی (${symbol})`
                : `Deep Historical Learning & Saved Memory (${symbol})`}
            </h3>
          </div>
          <p className="mt-0.5 text-xs text-slate-400">
            {isFa
              ? "آموزش علّی از قدیمی‌ترین تاریخچه تا امروز با ذخیره دائمی مدل در دیتابیس"
              : "Chronological walk-forward training from oldest available history to today"}
          </p>
        </div>

        {/* Account Sync Control & Storage Scope */}
        <div className="flex flex-wrap items-center justify-between gap-2 w-full sm:w-auto shrink-0">
          {!authReady ? (
            <span className="text-xs text-slate-500">
              {isFa ? "بررسی حساب..." : "Checking account..."}
            </span>
          ) : isSignedIn ? (
            <div className="flex items-center gap-2.5">
              <span
                data-testid="cloud-account-label"
                className="inline-flex items-center gap-1.5 text-xs text-emerald-300 font-medium whitespace-nowrap"
              >
                <Cloud className="h-3.5 w-3.5 shrink-0" />
                <span className="max-w-[140px] truncate">{userDisplayName || "Google Account"}</span>
              </span>
              <button
                type="button"
                onClick={onSignOut}
                disabled={authBusy}
                data-testid="sign-out-btn"
                className="inline-flex items-center gap-1 rounded-md border border-slate-700 bg-[#0D131D] px-2.5 py-1 text-xs font-medium text-slate-300 hover:border-slate-500 hover:text-white disabled:opacity-60 whitespace-nowrap shrink-0 transition-colors"
              >
                <LogOut className="h-3.5 w-3.5" />
                {isFa ? "خروج" : "Sign out"}
              </button>
            </div>
          ) : (
            <div className="flex items-center gap-2.5">
              <span className="text-[11.5px] text-slate-400 whitespace-nowrap">
                {isFa ? "ذخیره محلی فعال" : "Local Memory"}
              </span>
              <button
                type="button"
                onClick={onSignIn}
                disabled={authBusy}
                data-testid="google-signin-btn"
                className="inline-flex items-center gap-1.5 rounded-md border border-sky-500/50 bg-sky-500/15 px-3 py-1.5 text-xs font-medium text-sky-200 hover:bg-sky-500/25 disabled:opacity-60 whitespace-nowrap shrink-0 transition-colors"
              >
                <LogIn className="h-3.5 w-3.5" />
                {authBusy
                  ? isFa
                    ? "در حال ورود..."
                    : "Signing in..."
                  : isFa
                    ? "ورود با گوگل برای ذخیره ابری"
                    : "Sign in with Google"}
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Unboxed Learned Memory Metadata Summary Strip (Zero Pills, Tabular Numerals) */}
      <div
        data-testid="historical-memory-summary"
        className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-slate-300 font-mono tabular-nums"
      >
        <span>
          <span className="font-sans text-slate-400">{isFa ? "بازه تاریخی: " : "Span: "}</span>
          <strong dir="ltr" className="text-slate-100 font-semibold">
            {spanText}
          </strong>
        </span>
        <span aria-hidden="true" className="text-slate-600">
          ·
        </span>
        <span>
          <span className="font-sans text-slate-400">{isFa ? "کندل‌ها: " : "Bars: "}</span>
          <strong className="text-sky-300 font-semibold">
            {memory.totalBarsTrained.toLocaleString("en-US")}
          </strong>
        </span>
        <span aria-hidden="true" className="text-slate-600">
          ·
        </span>
        <span>
          <span className="font-sans text-slate-400">{isFa ? "اپیزودها: " : "Episodes: "}</span>
          <strong data-testid="memory-episodes-count" className="text-emerald-300 font-semibold">
            {memory.episodesLearned.toLocaleString("en-US")}
          </strong>
        </span>
        <span aria-hidden="true" className="text-slate-600">
          ·
        </span>
        <span>
          <span className="font-sans text-slate-400">{isFa ? "تایم‌فریم: " : "TFs: "}</span>
          <span dir="ltr" className="text-slate-200">
            {trainedTfsText}
          </span>
        </span>
      </div>

      {/* Primary Action Controls */}
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-2">
          {!progress.running ? (
            <button
              type="button"
              onClick={onStartTraining}
              data-testid="train-full-history-btn"
              className="inline-flex items-center gap-1.5 rounded-md bg-sky-500 px-3.5 py-1.5 text-xs font-semibold text-slate-950 hover:bg-sky-400 whitespace-nowrap shrink-0 transition-colors"
            >
              <Play className="h-3.5 w-3.5" />
              {memory.deepTrainingCompleted
                ? isFa
                  ? "آموزش مجدد تاریخچه کامل"
                  : "Re-Train Full History"
                : isFa
                  ? "آموزش تاریخچه کامل"
                  : "Train Full History"}
            </button>
          ) : (
            <button
              type="button"
              onClick={onCancelTraining}
              data-testid="cancel-history-training-btn"
              className="inline-flex items-center gap-1.5 rounded-md border border-rose-500/60 bg-rose-950/30 px-3.5 py-1.5 text-xs font-semibold text-rose-200 hover:bg-rose-950/50 whitespace-nowrap shrink-0 transition-colors"
            >
              <Square className="h-3.5 w-3.5" />
              {isFa ? "توقف آموزش" : "Cancel Training"}
            </button>
          )}

          <button
            type="button"
            onClick={handleReset}
            disabled={progress.running}
            data-testid="reset-saved-memory-btn"
            className={`inline-flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-xs font-medium disabled:opacity-50 whitespace-nowrap shrink-0 transition-colors ${
              confirmReset
                ? "border-rose-500/70 bg-rose-950/40 text-rose-200 hover:bg-rose-950/60"
                : "border-slate-700 bg-[#0D131D] text-slate-300 hover:border-rose-400 hover:text-rose-200"
            }`}
          >
            <RotateCcw className="h-3.5 w-3.5" />
            {confirmReset
              ? isFa
                ? "تایید پاکسازی حافظه؟"
                : "Confirm Reset?"
              : isFa
                ? "پاکسازی حافظه"
                : "Reset Memory"}
          </button>

          {confirmReset && !progress.running && (
            <button
              type="button"
              onClick={() => setConfirmReset(false)}
              data-testid="cancel-reset-memory-btn"
              className="inline-flex items-center rounded-md border border-slate-700 bg-[#0D131D] px-2.5 py-1.5 text-xs font-medium text-slate-300 hover:border-slate-500 hover:text-white whitespace-nowrap shrink-0 transition-colors"
            >
              {isFa ? "لغو" : "Cancel"}
            </button>
          )}
        </div>

        {memory.deepTrainingCompleted && !progress.running && (
          <span className="inline-flex items-center gap-1.5 text-xs text-emerald-300">
            <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
            <span>
              {isFa ? "تاریخچه چندساله در مدل اعمال شد" : "Multi-year history loaded into policy"}
            </span>
          </span>
        )}
      </div>

      {isSignedIn ? (
        <p data-testid="cloud-sync-scope-note" className="text-[11.5px] text-slate-400">
          {isFa
            ? "همگام‌سازی ابری فعال: حافظه مدل ML/RL، تاریخچه آموزش‌ها، ژورنال هشدارها، ترسیم‌های چارت و تنظیمات شما در همه دستگاه‌ها ذخیره می‌شوند."
            : "Cloud sync active: ML/RL weights, training runs, alert journal, chart drawings, and workspace settings stay synced across devices."}
        </p>
      ) : (
        <p className="text-[11.5px] text-slate-400">
          {isFa
            ? "دیتا فعلاً در مرورگر ذخیره می‌شود؛ برای ذخیره دائمی مدل، ژورنال، ترسیم‌های چارت و تنظیمات در دیتابیس ابری با گوگل وارد شوید."
            : "Saved locally in this browser; sign in with Google to sync learned ML/RL weights, alert journal, chart drawings, and settings across devices."}
        </p>
      )}

      {/* Live Multi-Stage Training Progress */}
      {progress.running && (
        <div
          data-testid="historical-training-progress"
          className="border-t border-slate-800/80 pt-3 space-y-2"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="text-sky-300 font-medium">
              {isFa ? progress.stageLabelFa : progress.stageLabelEn}
            </span>
            <span className="font-mono tabular-nums text-slate-200 font-semibold">
              {progress.percent}%
            </span>
          </div>

          <div dir="ltr" className="h-2 w-full overflow-hidden rounded-xs bg-slate-800">
            <div
              className="h-full w-full origin-left bg-sky-400 transition-transform duration-150"
              style={{ transform: `scaleX(${Math.max(0.02, Math.min(1, progress.percent / 100))})` }}
            />
          </div>

          <div
            dir="ltr"
            className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono tabular-nums text-slate-400"
          >
            <span>
              {progress.barsProcessedSoFar.toLocaleString("en-US")} bars · +
              {progress.episodesAddedSoFar.toLocaleString("en-US")} episodes
            </span>
            {progress.earliestSeenUtc && (
              <span>
                Span: {formatShortDate(progress.earliestSeenUtc)} →{" "}
                {formatShortDate(progress.latestSeenUtc)}
              </span>
            )}
          </div>
        </div>
      )}

      {/* Error Recovery Banner */}
      {(progress.error || cloudError) && (
        <div
          role="alert"
          data-testid="historical-training-error"
          className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-rose-500/40 bg-rose-950/25 px-3 py-2 text-xs text-rose-200"
        >
          <div className="flex items-center gap-2">
            <AlertCircle className="h-4 w-4 shrink-0 text-rose-400" />
            <span>{progress.error || cloudError}</span>
          </div>
          <button
            type="button"
            onClick={progress.error ? onStartTraining : onRetryCloudSync}
            className="rounded border border-rose-400/50 px-2.5 py-1 text-[11px] font-medium text-rose-100 hover:bg-rose-500/20 whitespace-nowrap shrink-0 transition-colors"
          >
            {isFa ? "تلاش مجدد" : "Retry"}
          </button>
        </div>
      )}

      {/* Historical Training Runs Ledger Table */}
      <div className="border-t border-slate-800/80 pt-3 space-y-2">
        <div className="flex items-center justify-between text-xs">
          <h4 className="font-semibold text-slate-200">
            {isFa ? "تاریخچه جلسات آموزش مدل" : "Saved Historical Training Runs"}
          </h4>
          <span className="font-mono tabular-nums text-[11px] text-slate-400">
            {runs.length} {isFa ? "رکورد" : runs.length === 1 ? "run" : "runs"}
          </span>
        </div>

        {cloudLoading ? (
          <div className="space-y-1.5" aria-busy="true">
            <div className="h-7 w-full rounded bg-slate-800/60" />
            <div className="h-7 w-full rounded bg-slate-800/40" />
          </div>
        ) : runs.length === 0 ? (
          <div
            data-testid="historical-runs-empty"
            className="py-3 text-xs text-slate-400"
          >
            {isFa
              ? "هنوز هیچ جلسه آموزش تاریخی چندساله‌ای ثبت نشده است. با دکمه «آموزش تاریخچه کامل» یادگیری از گذشته را آغاز کنید."
              : "No multi-year historical training runs saved yet. Start full-history training to build cumulative policy memory."}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table
              dir="ltr"
              data-testid="historical-runs-table"
              className="w-full text-left font-mono tabular-nums text-[11px] border-collapse"
            >
              <thead>
                <tr className="border-b border-slate-800 text-[10px] font-sans text-slate-400">
                  <th className="py-1.5 px-2">{isFa ? "بازه تاریخی" : "History Span"}</th>
                  <th className="py-1.5 px-2">{isFa ? "تایم‌فریم" : "TFs"}</th>
                  <th className="py-1.5 px-2 text-right">{isFa ? "کندل" : "Bars"}</th>
                  <th className="py-1.5 px-2 text-right">{isFa ? "اپیزود" : "Episodes"}</th>
                  <th className="py-1.5 px-2 text-right">{isFa ? "سود RL" : "RL Net R"}</th>
                  <th className="py-1.5 px-2 text-right">{isFa ? "دقت OOS" : "OOS Acc"}</th>
                  <th className="py-1.5 px-2 text-right">MAE</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60">
                {runs.slice(0, 5).map((run) => (
                  <tr key={run.id} className="hover:bg-slate-800/30 transition-colors">
                    <td className="py-1.5 px-2 text-slate-200 whitespace-nowrap">
                      {formatYearSpan(run.earliestBarUtc, run.latestBarUtc, false)}
                    </td>
                    <td className="py-1.5 px-2 text-slate-400 uppercase whitespace-nowrap">
                      {run.timeframes.join("/")}
                    </td>
                    <td className="py-1.5 px-2 text-right text-slate-300">
                      {run.totalBarsTrained.toLocaleString("en-US")}
                    </td>
                    <td className="py-1.5 px-2 text-right text-sky-300">
                      +{run.episodesAdded.toLocaleString("en-US")}
                    </td>
                    <td
                      className={`py-1.5 px-2 text-right font-semibold ${
                        run.rlCumulativeNetR >= 0 ? "text-emerald-400" : "text-rose-400"
                      }`}
                    >
                      {run.rlCumulativeNetR >= 0 ? "+" : ""}
                      {run.rlCumulativeNetR.toFixed(1)}R
                    </td>
                    <td className="py-1.5 px-2 text-right text-slate-200">
                      {run.oosAccuracyPct.toFixed(1)}%
                    </td>
                    <td className="py-1.5 px-2 text-right text-amber-300">
                      {run.avgMaeR.toFixed(2)}R
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </section>
  );
};
