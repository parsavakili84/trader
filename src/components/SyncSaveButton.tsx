/**
 * Manual "Save Data" Header Button Component.
 *
 * Displays live sync state (Saved, Unsaved changes, Saving..., or Retry Save)
 * and triggers immediate consolidated flush of browser buffer + server RAM learning state.
 */

import React from "react";

export interface SyncSaveButtonProps {
  lang: "fa" | "en";
  hasUnsavedChanges: boolean;
  isSaving: boolean;
  saveError: string | null;
  lastSyncedAtUtc: string | null;
  onSave: () => void | Promise<void>;
  className?: string;
}

function formatSyncTime(utcString: string | null, lang: "fa" | "en"): string {
  if (!utcString) {
    return lang === "fa" ? "هنوز همگام نشده" : "Not yet synced";
  }
  const date = new Date(utcString);
  if (Number.isNaN(date.getTime())) return "";

  const diffMs = Date.now() - date.getTime();
  if (diffMs < 60_000) {
    return lang === "fa" ? "همین الان" : "Just now";
  }
  if (diffMs < 3_600_000) {
    const mins = Math.floor(diffMs / 60_000);
    return lang === "fa" ? `${mins} دقیقه پیش` : `${mins}m ago`;
  }
  return date.toLocaleTimeString(lang === "fa" ? "fa-IR" : "en-US", {
    hour: "2-digit",
    minute: "2-digit",
  });
}

export const SyncSaveButton: React.FC<SyncSaveButtonProps> = ({
  lang,
  hasUnsavedChanges,
  isSaving,
  saveError,
  lastSyncedAtUtc,
  onSave,
  className = "",
}) => {
  const isRtl = lang === "fa";
  const formattedTime = formatSyncTime(lastSyncedAtUtc, lang);

  let label = "";
  let badgeColor = "";
  let icon: React.ReactNode = null;

  if (isSaving) {
    label = lang === "fa" ? "در حال ذخیره..." : "Saving...";
    badgeColor = "border-sky-500/40 bg-sky-500/10 text-sky-300 hover:bg-sky-500/20";
    icon = (
      <svg className="w-3.5 h-3.5 animate-spin text-sky-400 shrink-0" viewBox="0 0 24 24" fill="none">
        <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
        <path
          className="opacity-75"
          fill="currentColor"
          d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"
        />
      </svg>
    );
  } else if (saveError) {
    label = lang === "fa" ? "تلاش مجدد ذخیره" : "Retry Save";
    badgeColor = "border-rose-500/40 bg-rose-500/10 text-rose-300 hover:bg-rose-500/20 animate-pulse";
    icon = (
      <span className="w-2 h-2 rounded-full bg-rose-400 shrink-0 shadow-[0_0_8px_rgba(244,63,94,0.6)]" />
    );
  } else if (hasUnsavedChanges) {
    label = lang === "fa" ? "ذخیره داده‌ها" : "Save Data";
    badgeColor =
      "border-amber-500/50 bg-amber-500/15 text-amber-200 hover:bg-amber-500/25 shadow-[0_0_12px_rgba(245,158,11,0.2)]";
    icon = (
      <span className="relative flex h-2 w-2 shrink-0">
        <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-amber-400 opacity-75" />
        <span className="relative inline-flex rounded-full h-2 w-2 bg-amber-500" />
      </span>
    );
  } else {
    label = lang === "fa" ? "ذخیره شد" : "Saved";
    badgeColor = "border-emerald-500/30 bg-emerald-500/10 text-emerald-300 hover:bg-emerald-500/15";
    icon = (
      <svg className="w-3.5 h-3.5 text-emerald-400 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor">
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M5 13l4 4L19 7" />
      </svg>
    );
  }

  const tooltipTitle =
    saveError
      ? `${lang === "fa" ? "خطا در ذخیره" : "Save error"}: ${saveError}`
      : hasUnsavedChanges
        ? lang === "fa"
          ? "تغییرات ذخیره‌نشده در حافظه مرورگر و سرور موجود است — برای ارسال به پایگاه داده ابری کلیک کنید."
          : "Unsaved local & server changes buffered — click to flush to Firestore."
        : lang === "fa"
          ? `همه تغییرات در پایگاه داده ابری ذخیره شده‌اند (${formattedTime})`
          : `All changes synced to cloud storage (${formattedTime})`;

  return (
    <button
      type="button"
      data-testid="save-data-btn"
      onClick={onSave}
      disabled={isSaving}
      title={tooltipTitle}
      aria-label={tooltipTitle}
      className={`inline-flex items-center gap-1.5 px-2.5 min-h-[38px] sm:min-h-[34px] py-1.5 text-xs font-medium rounded-lg border transition-all whitespace-nowrap shrink-0 cursor-pointer disabled:cursor-not-allowed ${badgeColor} ${className}`}
      dir={isRtl ? "rtl" : "ltr"}
    >
      {icon}
      <span>{label}</span>
      {lastSyncedAtUtc && !hasUnsavedChanges && !saveError && (
        <span className="text-[10px] opacity-70 tabular-nums border-s border-current/20 ps-1.5 ms-0.5">
          {formattedTime}
        </span>
      )}
    </button>
  );
};
