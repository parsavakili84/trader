import React, { useEffect } from "react";
import { X, SlidersHorizontal, ArrowUpRight, ShieldCheck, Activity, Brain, Database } from "lucide-react";
import type { AnalysisSnapshot } from "../quant/types";
import type { AatStatusPayload } from "../aat/types";
import type { MlPipelinePanelInfo } from "./MlForecastPanel";
import type { UiMode } from "../lib/uxLabels";
import { labelHygiene, labelRecovery, labelRegime, labelDataClass } from "../lib/uxLabels";

interface AdvancedTechDrawerProps {
  open: boolean;
  onClose: () => void;
  lang: "fa" | "en";
  uiMode: UiMode;
  onChangeUiMode: (mode: UiMode) => void;
  snapshot: AnalysisSnapshot | null;
  mlPipeline: MlPipelinePanelInfo | null;
  aatStatus: AatStatusPayload | null;
  onJumpToAatDesk: () => void;
  onJumpToTools: (section: "ai_history" | "smc_macro" | "research") => void;
}

export const AdvancedTechDrawer: React.FC<AdvancedTechDrawerProps> = ({
  open,
  onClose,
  lang,
  uiMode,
  onChangeUiMode,
  snapshot,
  mlPipeline,
  aatStatus,
  onJumpToAatDesk,
  onJumpToTools,
}) => {
  const isFa = lang === "fa";

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const regime = labelRegime(snapshot?.regime.current, lang);
  const hygiene = labelHygiene(snapshot?.hygiene.status, lang);
  const recovery = labelRecovery(aatStatus?.recoveryState, lang);

  return (
    <div
      className="fixed inset-0 z-50 flex"
      dir={isFa ? "rtl" : "ltr"}
      role="dialog"
      aria-modal="true"
      aria-label={isFa ? "کشوی جزئیات فنی و پیشرفته" : "Advanced technical details"}
      data-testid="advanced-tech-drawer"
    >
      {/* Backdrop */}
      <button
        type="button"
        onClick={onClose}
        aria-label={isFa ? "بستن کشوی فنی" : "Close technical drawer"}
        className="flex-1 bg-black/60 backdrop-blur-[1px] transition-opacity"
      />

      {/* Slide-over Panel */}
      <aside className="relative flex h-full w-full max-w-md flex-col border-s border-[#2F2A24] bg-[#1A1816] text-[#F2ECE1] shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-[#2F2A24] px-5 py-4">
          <div className="flex items-center gap-2.5 min-w-0">
            <SlidersHorizontal className="h-4 w-4 text-[#D4A44A] shrink-0" />
            <div className="min-w-0">
              <h2 className="font-display text-lg text-[#F2ECE1] truncate">
                {isFa ? "جزئیات فنی و پیشرفته" : "Technical & Advanced Details"}
              </h2>
              <p className="text-[11px] text-[#A69B8A] truncate">
                {isFa
                  ? "شاخص‌های تخصصی، کالیبراسیون مدل و وضعیت داخلی سیستم"
                  : "Quant diagnostics, model calibration & runtime state"}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            data-testid="close-tech-drawer-btn"
            className="rounded-md p-1.5 text-[#A69B8A] hover:bg-[#221F1C] hover:text-[#F2ECE1] transition-colors"
            aria-label={isFa ? "بستن" : "Close"}
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-5 text-xs">
          {/* Global Display Mode Switch */}
          <section className="space-y-2 pb-4 border-b border-[#2F2A24]">
            <div className="text-xs font-medium text-[#D6CCBD]">
              {isFa ? "حالت نمایش برنامه" : "Interface Complexity"}
            </div>
            <div className="grid grid-cols-2 gap-1 rounded-md bg-[#121110] p-1 border border-[#2F2A24]">
              <button
                type="button"
                onClick={() => onChangeUiMode("simple")}
                className={`rounded-sm px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
                  uiMode === "simple" ? "bg-[#D4A44A] text-[#141210]" : "text-[#A69B8A] hover:text-[#F2ECE1]"
                }`}
              >
                {isFa ? "ساده (پیشنهادی)" : "Simple (Default)"}
              </button>
              <button
                type="button"
                onClick={() => onChangeUiMode("advanced")}
                className={`rounded-sm px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
                  uiMode === "advanced" ? "bg-[#D4A44A] text-[#141210]" : "text-[#A69B8A] hover:text-[#F2ECE1]"
                }`}
              >
                {isFa ? "پیشرفته (کامل)" : "Advanced (Full)"}
              </button>
            </div>
            <p className="text-[11px] text-[#A69B8A] leading-relaxed">
              {isFa
                ? "در حالت ساده فقط اطلاعات ضروری و فارسی روان نمایش داده می‌شود. در حالت پیشرفته همه ابزارهای کمی، میز ۸ ایجنت و آمارهای مهندسی در صفحه اصلی باز می‌شوند."
                : "Simple mode highlights plain insights. Advanced mode surfaces all quant metrics, 8-agent desk panels, and diagnostics inline."}
            </p>
          </section>

          {/* Market Quant Telemetry */}
          <section className="space-y-2.5 pb-4 border-b border-[#2F2A24]">
            <div className="flex items-center gap-2 text-xs font-semibold text-[#F2ECE1]">
              <Activity className="h-3.5 w-3.5 text-[#D4A44A]" />
              <span>{isFa ? "شاخص‌های کمی نماد انتخابی" : "Active Symbol Quant Metrics"}</span>
            </div>
            {!snapshot ? (
              <p className="text-[11px] text-[#847A6C]">
                {isFa ? "هنوز اسکن بازار انجام نشده است." : "No market snapshot loaded yet."}
              </p>
            ) : (
              <div className="rounded-md border border-[#2F2A24] bg-[#221F1C] divide-y divide-[#2F2A24]">
                <div className="flex items-center justify-between px-3 py-2">
                  <span className="text-[#A69B8A]">{isFa ? "نماد و منبع" : "Symbol & feed"}</span>
                  <span dir="ltr" className="font-mono tabular-nums text-[#F2ECE1]">
                    {snapshot.symbol} · {snapshot.timeframe.toUpperCase()} · {snapshot.dataSource}
                  </span>
                </div>
                <div className="flex items-center justify-between px-3 py-2">
                  <span className="text-[#A69B8A]">{isFa ? "سلامت فید" : "Feed hygiene"}</span>
                  <span className={hygiene.tone === "ok" ? "text-[#2F9E7F]" : hygiene.tone === "warn" ? "text-[#D18A3B]" : "text-[#C85A4E]"}>
                    {hygiene.text} <span dir="ltr" className="font-mono text-[11px] text-[#847A6C]">({snapshot.hygiene.status} · {snapshot.hygiene.cleanCount} bars)</span>
                  </span>
                </div>
                <div className="flex items-center justify-between px-3 py-2">
                  <span className="text-[#A69B8A]">{isFa ? "رژیم بازار" : "Market regime"}</span>
                  <span className="text-[#F2ECE1]">
                    {regime.text} <span dir="ltr" className="font-mono text-[11px] text-[#847A6C]">({snapshot.regime.current})</span>
                  </span>
                </div>
                <div className="flex items-center justify-between px-3 py-2">
                  <span className="text-[#A69B8A]">{isFa ? "قدرت روند (ADX)" : "Trend strength (ADX)"}</span>
                  <span dir="ltr" className="font-mono tabular-nums text-[#F2ECE1]">
                    {snapshot.regime.adx.toFixed(1)}
                  </span>
                </div>
                <div className="flex items-center justify-between px-3 py-2">
                  <span className="text-[#A69B8A]">{isFa ? "حجم نسبی (RVOL)" : "Relative volume (RVOL)"}</span>
                  <span dir="ltr" className="font-mono tabular-nums text-[#F2ECE1]">
                    {snapshot.regime.rvol.toFixed(2)}x
                  </span>
                </div>
                <div className="flex items-center justify-between px-3 py-2">
                  <span className="text-[#A69B8A]">{isFa ? "نقطه کنترل حجم (POC)" : "Volume Profile POC"}</span>
                  <span dir="ltr" className="font-mono tabular-nums text-[#F2ECE1]">
                    {snapshot.volumeProfile.poc.toLocaleString("en-US", { maximumFractionDigits: 4 })}
                  </span>
                </div>
                {snapshot.regime.lowLiqChop && (
                  <div className="flex items-center justify-between px-3 py-2 text-[#D18A3B]">
                    <span>{isFa ? "هشدار نقدینگی" : "Liquidity flag"}</span>
                    <span dir="ltr" className="font-mono text-[11px]">LOW_LIQ_CHOP</span>
                  </div>
                )}
              </div>
            )}
          </section>

          {/* ML Model Calibration (Brier / Samples / Version) */}
          <section className="space-y-2.5 pb-4 border-b border-[#2F2A24]">
            <div className="flex items-center gap-2 text-xs font-semibold text-[#F2ECE1]">
              <Brain className="h-3.5 w-3.5 text-[#D4A44A]" />
              <span>{isFa ? "وضعیت مدل یادگیری ماشین (ML)" : "ML Model Diagnostics"}</span>
            </div>
            {!mlPipeline ? (
              <p className="text-[11px] text-[#847A6C]">
                {isFa ? "اطلاعات مدل هنوز دریافت نشده است." : "ML status not loaded yet."}
              </p>
            ) : (
              <div className="rounded-md border border-[#2F2A24] bg-[#221F1C] divide-y divide-[#2F2A24]">
                <div className="flex items-center justify-between px-3 py-2">
                  <span className="text-[#A69B8A]">{isFa ? "نسخه مدل" : "Model version"}</span>
                  <span dir="ltr" className="font-mono text-[#F2ECE1]">
                    {mlPipeline.modelVersion ?? "—"}
                  </span>
                </div>
                <div className="flex items-center justify-between px-3 py-2">
                  <span className="text-[#A69B8A]">{isFa ? "نمونه‌های آموزشی" : "Training samples"}</span>
                  <span dir="ltr" className="font-mono tabular-nums text-[#F2ECE1]">
                    {mlPipeline.sampleCount}
                  </span>
                </div>
                <div className="flex items-center justify-between px-3 py-2">
                  <span className="text-[#A69B8A]">{isFa ? "دقت خارج از نمونه" : "OOS accuracy"}</span>
                  <span dir="ltr" className="font-mono tabular-nums text-[#F2ECE1]">
                    {mlPipeline.oosAccuracyPct.toFixed(1)}%
                  </span>
                </div>
                <div className="flex items-center justify-between px-3 py-2">
                  <span className="text-[#A69B8A]">
                    {isFa ? "خطای کالیبراسیون (Brier)" : "Calibration (Brier)"}
                  </span>
                  <span dir="ltr" className="font-mono tabular-nums text-[#F2ECE1]">
                    {mlPipeline.oosBrier.toFixed(3)}
                  </span>
                </div>
                <div className="px-3 py-2 text-[11px] text-[#A69B8A]">
                  {isFa
                    ? "هرچه عدد Brier کوچک‌تر باشد (نزدیک‌تر به صفر)، پیش‌بینی احتمال مدل دقیق‌تر است."
                    : "Lower Brier score indicates better probability calibration (0 is perfect)."}
                </div>
              </div>
            )}
          </section>

          {/* AAT Diagnostics & Recovery State */}
          <section className="space-y-2.5 pb-4 border-b border-[#2F2A24]">
            <div className="flex items-center gap-2 text-xs font-semibold text-[#F2ECE1]">
              <Database className="h-3.5 w-3.5 text-[#D4A44A]" />
              <span>{isFa ? "وضعیت فنی ربات مجازی (AAT)" : "AAT Runtime & Recovery"}</span>
            </div>
            {!aatStatus ? (
              <p className="text-[11px] text-[#847A6C]">
                {isFa
                  ? "برای دیدن وضعیت فنی ربات مجازی، یک‌بار وارد بخش «ربات مجازی» شوید."
                  : "Open the AAT tab once to load live runtime diagnostics."}
              </p>
            ) : (
              <div className="rounded-md border border-[#2F2A24] bg-[#221F1C] divide-y divide-[#2F2A24]">
                <div className="flex items-center justify-between px-3 py-2">
                  <span className="text-[#A69B8A]">{isFa ? "وضعیت بازیابی" : "Recovery state"}</span>
                  <span className={recovery.tone === "ok" ? "text-[#2F9E7F]" : "text-[#C85A4E]"}>
                    {recovery.text}
                    <span dir="ltr" className="ms-1 font-mono text-[10px] text-[#847A6C]">
                      ({aatStatus.recoveryState ?? "READY"})
                    </span>
                  </span>
                </div>
                <div className="flex items-center justify-between px-3 py-2">
                  <span className="text-[#A69B8A]">{isFa ? "شناسه حساب / نسخه" : "Account / version"}</span>
                  <span dir="ltr" className="font-mono tabular-nums text-[#F2ECE1]">
                    {aatStatus.accountId ? aatStatus.accountId.slice(0, 12) : "default"} · v{aatStatus.stateVersion ?? 0}
                  </span>
                </div>
                <div className="flex items-center justify-between px-3 py-2">
                  <span className="text-[#A69B8A]">{isFa ? "بستر ذخیره‌سازی" : "Storage backend"}</span>
                  <span dir="ltr" className="font-mono text-[#F2ECE1]">
                    {aatStatus.storageBackend}
                  </span>
                </div>
                <div className="flex items-center justify-between px-3 py-2">
                  <span className="text-[#A69B8A]">{isFa ? "قفل ایمنی معاملات" : "Execution boundary"}</span>
                  <span dir="ltr" className="font-mono text-[11px] text-[#D4A44A]">
                    PAPER_SPOT_LONG_ONLY
                  </span>
                </div>
                {aatStatus.learningDegraded && (
                  <div className="px-3 py-2 text-[11px] text-[#D18A3B]">
                    {isFa ? "انحراف آماری (Drift / PSI): " : "Drift guard active: "}
                    <span dir="ltr" className="font-mono">
                      {aatStatus.learningDegradedReason || "PSI threshold exceeded"}
                    </span>
                  </div>
                )}
                {aatStatus.schedulerHealth?.globalKillSwitch && (
                  <div className="px-3 py-2 text-[11px] text-[#C85A4E]">
                    {isFa ? "توقف اضطراری سراسری فعال است." : "GLOBAL KILL SWITCH ACTIVE"}
                  </div>
                )}
                {aatStatus.marketHealth.length > 0 && (
                  <div className="px-3 py-2 space-y-1.5">
                    <div className="text-[11px] text-[#A69B8A]">
                      {isFa ? "کیفیت کندل‌های دریافتی" : "Candle hygiene counters"}
                    </div>
                    {aatStatus.marketHealth.map((h) => (
                      <div key={h.symbol} dir="ltr" className="flex items-center justify-between font-mono text-[10px] text-[#D6CCBD]">
                        <span>{h.symbol} ({labelDataClass(h.dataClassification, "en")})</span>
                        <span className="text-[#A69B8A]">
                          dup={h.duplicatesRemoved} · bad={h.malformedRejected} · gap={h.missingIntervals} · vol0={h.missingVolumeCount ?? 0}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </section>

          {/* Quick Links to Deep Tools */}
          <section className="space-y-2">
            <div className="text-xs font-semibold text-[#F2ECE1]">
              {isFa ? "دسترسی سریع به ابزارهای تخصصی" : "Jump to Advanced Tools"}
            </div>
            <div className="grid grid-cols-1 gap-1.5">
              <button
                type="button"
                onClick={() => {
                  onChangeUiMode("advanced");
                  onJumpToAatDesk();
                  onClose();
                }}
                className="flex items-center justify-between rounded-md border border-[#2F2A24] bg-[#221F1C] px-3 py-2 text-xs text-[#F2ECE1] hover:border-[#D4A44A]/60 hover:text-[#E2B862] transition-colors"
              >
                <span>{isFa ? "میز ۸ ایجنت، آزمایشگاه و ریسک AAT" : "AAT 8-Agent Desk & Risk Lab"}</span>
                <ArrowUpRight className="h-3.5 w-3.5 shrink-0" />
              </button>
              <button
                type="button"
                onClick={() => {
                  onJumpToTools("smc_macro");
                  onClose();
                }}
                className="flex items-center justify-between rounded-md border border-[#2F2A24] bg-[#221F1C] px-3 py-2 text-xs text-[#F2ECE1] hover:border-[#D4A44A]/60 hover:text-[#E2B862] transition-colors"
              >
                <span>{isFa ? "ساختار بازار و اخبار کلان (SMC / Macro)" : "Market Structure & Macro"}</span>
                <ArrowUpRight className="h-3.5 w-3.5 shrink-0" />
              </button>
              <button
                type="button"
                onClick={() => {
                  onJumpToTools("ai_history");
                  onClose();
                }}
                className="flex items-center justify-between rounded-md border border-[#2F2A24] bg-[#221F1C] px-3 py-2 text-xs text-[#F2ECE1] hover:border-[#D4A44A]/60 hover:text-[#E2B862] transition-colors"
              >
                <span>{isFa ? "آموزش هوش مصنوعی و تاریخچه مدل" : "AI Training & Model History"}</span>
                <ArrowUpRight className="h-3.5 w-3.5 shrink-0" />
              </button>
              <button
                type="button"
                onClick={() => {
                  onJumpToTools("research");
                  onClose();
                }}
                className="flex items-center justify-between rounded-md border border-[#2F2A24] bg-[#221F1C] px-3 py-2 text-xs text-[#F2ECE1] hover:border-[#D4A44A]/60 hover:text-[#E2B862] transition-colors"
              >
                <span>{isFa ? "ممیزی سیگنال‌ها، اعلان‌ها و گزارش‌ها" : "Signal Audit, Alerts & Reports"}</span>
                <ArrowUpRight className="h-3.5 w-3.5 shrink-0" />
              </button>
            </div>
          </section>
        </div>

        {/* Footer Safety Note */}
        <div className="border-t border-[#2F2A24] px-5 py-3 flex items-center gap-2 text-[11px] text-[#A69B8A]">
          <ShieldCheck className="h-3.5 w-3.5 text-[#2F9E7F] shrink-0" />
          <span>
            {isFa
              ? "فقط شبیه‌سازی و تحلیل — هیچ سفارش واقعی ثبت نمی‌شود."
              : "Simulation & read-only analysis only — zero real orders."}
          </span>
        </div>
      </aside>
    </div>
  );
};
