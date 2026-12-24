import React, { useState } from "react";
import {
  History,
  Play,
  Square,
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
      className="rounded-lg border border-[#2F2A24] bg-[#1A1816] p-4 space-y-3.5"
    >
      {/* Header Row */}
      <div className="flex flex-wrap items-center justify-between gap-3 pb-2.5 border-b border-[#2F2A24]/80">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <History className="h-4 w-4 text-[#D4A44A] shrink-0" />
            <h3 className="text-sm font-semibold text-[#F2ECE1]">
              {isFa
                ? `یادگیری تاریخی چندساله و حافظه دائمی (${symbol})`
                : `Deep Historical Learning & Saved Memory (${symbol})`}
            </h3>
          </div>
          <p className="mt-0.5 text-xs text-[#A69B8A]">
            {isFa
              ? "آموزش علّی از قدیمی‌ترین تاریخچه تا امروز با ذخیره دائمی مدل در دیتابیس"
              : "Chronological walk-forward training from oldest available history to today"}
          </p>
        </div>

        {/* Account Sync Control & Storage Scope */}
        <div className="flex flex-wrap items-center justify-between gap-2 w-full sm:w-auto shrink-0">
          {!authReady ? (
            <span className="text-xs text-[#847A6C]">
              {isFa ? "بررسی حساب..." : "Checking account..."}
            </span>
          ) : isSignedIn ? (
            <div className="flex items-center gap-2.5">
              <span
                data-testid="cloud-account-label"
                className="inline-flex items-center gap-1.5 text-xs text-[#6FD4B8] font-medium whitespace-nowrap"
              >
                <Cloud className="h-3.5 w-3.5 shrink-0" />
                <span className="max-w-[160px] truncate">
                  {userDisplayName || (isFa ? "اکانت گوگل متصل" : "Google Account")}
                </span>
              </span>
              <button
                type="button"
                onClick={onSignOut}
                disabled={authBusy}
                data-testid="sign-out-btn"
                className="inline-flex items-center gap-1 rounded-md border border-[#3D362E] bg-[#141210] px-2.5 py-1 text-xs font-medium text-[#E7E0D3] hover:border-[#D4A44A]/50 hover:text-[#F2ECE1] disabled:opacity-60 whitespace-nowrap shrink-0 transition-colors"
              >
                <LogOut className="h-3.5 w-3.5" />
                {isFa ? "خروج / قفل" : "Lock"}
              </button>
            </div>
          ) : (
            <span className="text-[11.5px] text-[#A69B8A] whitespace-nowrap">
              {isFa ? "ذخیره محلی فعال" : "Local Memory"}
            </span>
          )}
        </div>
      </div>

      {/* Unboxed Learned Memory Metadata Summary Strip (Zero Pills, Tabular Numerals) */}
      <div
        data-testid="historical-memory-summary"
        className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-[#E7E0D3] font-mono tabular-nums"
      >
        <span>
          <span className="font-sans text-[#A69B8A]">{isFa ? "بازه تاریخی: " : "Span: "}</span>
          <strong dir="ltr" className="text-[#F2ECE1] font-semibold">
            {spanText}
          </strong>
        </span>
        <span aria-hidden="true" className="text-[#5A5045]">
          ·
        </span>
        <span>
          <span className="font-sans text-[#A69B8A]">{isFa ? "کندل‌ها: " : "Bars: "}</span>
          <strong className="text-[#E2B862] font-semibold">
            {memory.totalBarsTrained.toLocaleString("en-US")}
          </strong>
        </span>
        <span aria-hidden="true" className="text-[#5A5045]">
          ·
        </span>
        <span>
          <span className="font-sans text-[#A69B8A]">{isFa ? "اپیزودها: " : "Episodes: "}</span>
          <strong data-testid="memory-episodes-count" className="text-[#6FD4B8] font-semibold">
            {memory.episodesLearned.toLocaleString("en-US")}
          </strong>
        </span>
        <span aria-hidden="true" className="text-[#5A5045]">
          ·
        </span>
        <span>
          <span className="font-sans text-[#A69B8A]">{isFa ? "تایم‌فریم: " : "TFs: "}</span>
          <span dir="ltr" className="text-[#E7E0D3]">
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
              className="inline-flex items-center gap-1.5 rounded-md bg-[#D4A44A] px-3.5 py-1.5 text-xs font-semibold text-[#121110] hover:bg-[#E2B862] whitespace-nowrap shrink-0 transition-colors"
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
              className="inline-flex items-center gap-1.5 rounded-md border border-[#C85A4E]/60 bg-[#C85A4E]/15 px-3.5 py-1.5 text-xs font-semibold text-[#E59288] hover:bg-[#C85A4E]/25 whitespace-nowrap shrink-0 transition-colors"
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
                ? "border-[#C85A4E]/70 bg-[#C85A4E]/20 text-[#E59288] hover:bg-[#C85A4E]/30"
                : "border-[#3D362E] bg-[#141210] text-[#E7E0D3] hover:border-[#C85A4E] hover:text-[#E59288]"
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
              className="inline-flex items-center rounded-md border border-[#3D362E] bg-[#141210] px-2.5 py-1.5 text-xs font-medium text-[#E7E0D3] hover:border-[#D4A44A]/50 hover:text-[#F2ECE1] whitespace-nowrap shrink-0 transition-colors"
            >
              {isFa ? "لغو" : "Cancel"}
            </button>
          )}
        </div>

        {memory.deepTrainingCompleted && !progress.running && (
          <span className="inline-flex items-center gap-1.5 text-xs text-[#6FD4B8]">
            <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
            <span>
              {isFa ? "تاریخچه چندساله در مدل اعمال شد" : "Multi-year history loaded into policy"}
            </span>
          </span>
        )}
      </div>

      {isSignedIn ? (
        <p data-testid="cloud-sync-scope-note" className="text-[11.5px] text-[#A69B8A]">
          {isFa
            ? "همگام‌سازی ابری فعال: حافظه مدل ML/RL، تاریخچه آموزش‌ها، ژورنال هشدارها، ترسیم‌های چارت و تنظیمات شما در همه دستگاه‌ها ذخیره می‌شوند."
            : "Cloud sync active: ML/RL weights, training runs, alert journal, chart drawings, and workspace settings stay synced across devices."}
        </p>
      ) : (
        <p className="text-[11.5px] text-[#A69B8A]">
          {isFa
            ? "داده هوش مصنوعی به‌صورت محلی ذخیره می‌شود."
            : "Saved locally in this browser."}
        </p>
      )}

      {/* Live Multi-Stage Training Progress */}
      {progress.running && (
        <div
          data-testid="historical-training-progress"
          className="border-t border-[#2F2A24]/80 pt-3 space-y-2"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="text-[#E2B862] font-medium">
              {isFa ? progress.stageLabelFa : progress.stageLabelEn}
            </span>
            <span className="font-mono tabular-nums text-[#F2ECE1] font-semibold">
              {progress.percent}%
            </span>
          </div>

          <div dir="ltr" className="h-2 w-full overflow-hidden rounded-xs bg-[#221F1C]">
            <div
              className="h-full w-full origin-left bg-[#D4A44A] transition-transform duration-150"
              style={{ transform: `scaleX(${Math.max(0.02, Math.min(1, progress.percent / 100))})` }}
            />
          </div>

          <div
            dir="ltr"
            className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono tabular-nums text-[#A69B8A]"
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
          className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-[#C85A4E]/40 bg-[#C85A4E]/15 px-3 py-2 text-xs text-[#E59288]"
        >
          <div className="flex items-center gap-2">
            <AlertCircle className="h-4 w-4 shrink-0 text-[#C85A4E]" />
            <span>{progress.error || cloudError}</span>
          </div>
          <button
            type="button"
            onClick={progress.error ? onStartTraining : onRetryCloudSync}
            className="rounded border border-[#C85A4E]/50 px-2.5 py-1 text-[11px] font-medium text-[#E59288] hover:bg-[#C85A4E]/20 whitespace-nowrap shrink-0 transition-colors"
          >
            {isFa ? "تلاش مجدد" : "Retry"}
          </button>
        </div>
      )}

      {/* Historical Training Runs Ledger Table */}
      <div className="border-t border-[#2F2A24]/80 pt-3 space-y-2">
        <div className="flex items-center justify-between text-xs">
          <h4 className="font-semibold text-[#F2ECE1]">
            {isFa ? "تاریخچه جلسات آموزش مدل" : "Saved Historical Training Runs"}
          </h4>
          <span className="font-mono tabular-nums text-[11px] text-[#A69B8A]">
            {runs.length} {isFa ? "رکورد" : runs.length === 1 ? "run" : "runs"}
          </span>
        </div>

        {cloudLoading ? (
          <div className="space-y-1.5" aria-busy="true">
            <div className="h-7 w-full rounded bg-[#221F1C]/60" />
            <div className="h-7 w-full rounded bg-[#221F1C]/40" />
          </div>
        ) : runs.length === 0 ? (
          <div
            data-testid="historical-runs-empty"
            className="py-3 text-xs text-[#A69B8A]"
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
                <tr className="border-b border-[#2F2A24] text-[10px] font-sans text-[#A69B8A]">
                  <th className="py-1.5 px-2">{isFa ? "بازه تاریخی" : "History Span"}</th>
                  <th className="py-1.5 px-2">{isFa ? "تایم‌فریم" : "TFs"}</th>
                  <th className="py-1.5 px-2 text-right">{isFa ? "کندل" : "Bars"}</th>
                  <th className="py-1.5 px-2 text-right">{isFa ? "اپیزود" : "Episodes"}</th>
                  <th className="py-1.5 px-2 text-right">{isFa ? "سود RL" : "RL Net R"}</th>
                  <th className="py-1.5 px-2 text-right">{isFa ? "دقت OOS" : "OOS Acc"}</th>
                  <th className="py-1.5 px-2 text-right">MAE</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#2F2A24]/60">
                {runs.slice(0, 5).map((run) => (
                  <tr key={run.id} className="hover:bg-[#221F1C]/50 transition-colors">
                    <td className="py-1.5 px-2 text-[#E7E0D3] whitespace-nowrap">
                      {formatYearSpan(run.earliestBarUtc, run.latestBarUtc, false)}
                    </td>
                    <td className="py-1.5 px-2 text-[#A69B8A] uppercase whitespace-nowrap">
                      {run.timeframes.join("/")}
                    </td>
                    <td className="py-1.5 px-2 text-right text-[#E7E0D3]">
                      {run.totalBarsTrained.toLocaleString("en-US")}
                    </td>
                    <td className="py-1.5 px-2 text-right text-[#E2B862]">
                      +{run.episodesAdded.toLocaleString("en-US")}
                    </td>
                    <td
                      className={`py-1.5 px-2 text-right font-semibold ${
                        run.rlCumulativeNetR >= 0 ? "text-[#2F9E7F]" : "text-[#C85A4E]"
                      }`}
                    >
                      {run.rlCumulativeNetR >= 0 ? "+" : ""}
                      {run.rlCumulativeNetR.toFixed(1)}R
                    </td>
                    <td className="py-1.5 px-2 text-right text-[#E7E0D3]">
                      {run.oosAccuracyPct.toFixed(1)}%
                    </td>
                    <td className="py-1.5 px-2 text-right text-[#E5B87A]">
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
