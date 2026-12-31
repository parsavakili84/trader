import React from "react";
import {
  AlertTriangle,
  Check,
  TrendingDown,
  TrendingUp,
  Wallet,
  X,
} from "lucide-react";
import type { UnifiedBotConsensus } from "../quant/unifiedBotConsensus";
import type { RiskCalcSettings } from "../quant/paperAndRisk";
import { classifyAssetClass } from "../quant/multiAssetQuant";
import { triggerHaptic } from "../lib/mobileExperience";
import { DraggableBottomSheet } from "./DraggableBottomSheet";
import { SwipeToConfirmSlider } from "./SwipeToConfirmSlider";

interface MobileQuickTradeSheetProps {
  open: boolean;
  onClose: () => void;
  consensus: UnifiedBotConsensus | null;
  riskSettings: RiskCalcSettings;
  onUpdateRiskSettings: (next: RiskCalcSettings) => void;
  hasActivePaperTrade: boolean;
  onConfirmPaperEntry: () => void;
  lang: "fa" | "en";
}

function fmtPrice(v: number, sym: string): string {
  if (!Number.isFinite(v)) return "—";
  const prefix = classifyAssetClass(sym) === "FOREX" ? "" : "$";
  const d = v >= 1000 ? 2 : v >= 10 ? 3 : 5;
  return `${prefix}${v.toLocaleString("en-US", {
    minimumFractionDigits: d,
    maximumFractionDigits: d,
  })}`;
}

const RISK_PRESETS = [0.5, 1, 1.5, 2];

export const MobileQuickTradeSheet: React.FC<MobileQuickTradeSheetProps> = ({
  open,
  onClose,
  consensus,
  riskSettings,
  onUpdateRiskSettings,
  hasActivePaperTrade,
  onConfirmPaperEntry,
  lang,
}) => {
  const isFa = lang === "fa";
  const plan = consensus?.tradePlan ?? null;
  if (!open || !consensus || !plan) return null;

  const isBuy = plan.side === "BUY";
  const pos = plan.positionRisk;
  const guard = consensus.quantGuard;

  const header = (
    <div className="flex items-center justify-between gap-3 px-4 pb-3 border-b border-rm-border">
      <div className="flex items-center gap-2.5 min-w-0">
        <span
          className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border ${
            isBuy
              ? "border-rm-jade/45 bg-rm-jade/12 text-rm-jade"
              : "border-rm-crimson/45 bg-rm-crimson/12 text-rm-crimson"
          }`}
        >
          {isBuy ? (
            <TrendingUp className="h-4.5 w-4.5" />
          ) : (
            <TrendingDown className="h-4.5 w-4.5" />
          )}
        </span>
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <h2 className="text-sm font-semibold text-rm-ink truncate">
              {isBuy
                ? isFa
                  ? "ثبت معامله آزمایشی خرید"
                  : "Paper Buy Ticket"
                : isFa
                  ? "ثبت معامله آزمایشی فروش"
                  : "Paper Sell Ticket"}
            </h2>
            <span
              dir="ltr"
              className="font-mono text-xs font-semibold text-rm-accent shrink-0"
            >
              {consensus.symbol}
            </span>
          </div>
          <p className="text-[11px] text-rm-muted truncate">
            {isFa ? plan.sourceLabelFa : plan.sourceLabelEn}
          </p>
        </div>
      </div>

      <button
        type="button"
        onClick={onClose}
        aria-label={isFa ? "بستن" : "Close"}
        className="inline-flex items-center justify-center min-h-[44px] min-w-[44px] rounded-xl text-rm-muted hover:bg-rm-elevated hover:text-rm-ink active:scale-95 transition-transform"
      >
        <X className="h-5 w-5" />
      </button>
    </div>
  );

  const footer = (
    <div className="p-3.5 space-y-2">
      {hasActivePaperTrade ? (
        <div className="min-h-[50px] rounded-2xl border border-rm-jade/45 bg-rm-jade/12 text-rm-jade flex items-center justify-center gap-2 text-xs font-semibold">
          <Check className="h-4 w-4" />
          <span>
            {isFa
              ? "این معامله آزمایشی هم‌اکنون در ژورنال ثبت و فعال است"
              : "This paper trade is already active in your journal"}
          </span>
        </div>
      ) : (
        <SwipeToConfirmSlider
          dir={isFa ? "rtl" : "ltr"}
          tone={isBuy ? "buy" : "sell"}
          testId="mobile-trade-swipe-confirm"
          label={
            isBuy
              ? isFa
                ? "بکشید برای ثبت خرید آزمایشی"
                : "Slide to Confirm Paper Buy"
              : isFa
                ? "بکشید برای ثبت فروش آزمایشی"
                : "Slide to Confirm Paper Sell"
          }
          confirmedLabel={
            isFa ? "معامله با موفقیت ثبت شد" : "Paper Trade Tracked"
          }
          onConfirm={() => {
            onConfirmPaperEntry();
            window.setTimeout(() => {
              onClose();
            }, 420);
          }}
        />
      )}
    </div>
  );

  return (
    <DraggableBottomSheet
      open={open}
      onClose={onClose}
      ariaLabel={isFa ? "برگه ثبت سریع معامله آزمایشی" : "Quick Paper Trade Order Ticket"}
      testId="mobile-quick-trade-sheet"
      dir={isFa ? "rtl" : "ltr"}
      header={header}
      footer={footer}
      maxHeightRatio={0.85}
    >
      <div className="px-4 py-3.5 space-y-3.5">
        {/* Pinned Account Balance & Live Risk Summary (Prevents Fat-Finger Sizing Mistakes) */}
        <div className="flex items-center justify-between gap-2 rounded-2xl border border-rm-border bg-rm-canvas/60 px-3.5 py-2.5">
          <div className="flex items-center gap-2 text-xs text-rm-muted">
            <Wallet className="h-4 w-4 text-rm-accent shrink-0" />
            <span>{isFa ? "موجودی حساب" : "Account Balance"}</span>
          </div>
          <span
            dir="ltr"
            className="font-mono text-sm font-semibold tabular-nums text-rm-ink"
          >
            ${riskSettings.accountBalanceUsd.toLocaleString("en-US")}
          </span>
        </div>

        {/* Quant Guard Auto-Trim Notice when active */}
        {guard.trimmed && (
          <div className="flex items-start gap-2 rounded-xl border border-rm-amber/45 bg-rm-amber/10 px-3 py-2 text-[11.5px] text-rm-amber leading-relaxed">
            <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
            <span>
              {isFa
                ? `گارد ریسک کوانت فعال است: حجم پیشنهادی به ${Math.round(guard.riskMultiplier * 100)}% کاهش داده شد (−${guard.trimPct}%).`
                : `Quant Risk Guard active: suggested size auto-trimmed to ${Math.round(guard.riskMultiplier * 100)}% (−${guard.trimPct}%).`}
            </span>
          </div>
        )}

        {/* 1-Tap Risk % Presets (Auto + Explicit Risk Override) */}
        <div className="space-y-1.5">
          <div className="flex items-center justify-between text-[11px] text-rm-muted">
            <span>{isFa ? "درصد ریسک معامله" : "Risk per Trade"}</span>
            {pos && (
              <span dir="ltr" className="font-mono tabular-nums text-rm-ink font-medium">
                ${pos.riskUsd.toFixed(0)} ·{" "}
                {pos.lotSize > 0
                  ? `${pos.lotSize.toFixed(2)} Lot`
                  : `${pos.units.toFixed(3)} ${pos.unitLabel}`}
              </span>
            )}
          </div>
          <div dir="ltr" className="grid grid-cols-5 gap-1.5">
            <button
              type="button"
              onClick={() => {
                triggerHaptic("tap");
                onUpdateRiskSettings({ ...riskSettings, riskPctOverride: null });
              }}
              className={`min-h-[42px] rounded-xl font-mono text-[11px] font-semibold transition-colors active:scale-95 ${
                riskSettings.riskPctOverride === null
                  ? "bg-rm-accent text-rm-accent-contrast"
                  : "border border-rm-border bg-rm-canvas text-rm-body hover:text-rm-ink"
              }`}
            >
              {isFa ? "خودکار" : "Auto"}
            </button>
            {RISK_PRESETS.map((pct) => {
              const active =
                riskSettings.riskPctOverride !== null &&
                Math.abs(riskSettings.riskPctOverride - pct) < 0.05;
              return (
                <button
                  key={pct}
                  type="button"
                  onClick={() => {
                    triggerHaptic("tap");
                    onUpdateRiskSettings({ ...riskSettings, riskPctOverride: pct });
                  }}
                  className={`min-h-[42px] rounded-xl font-mono text-xs font-semibold transition-colors active:scale-95 ${
                    active
                      ? "bg-rm-accent text-rm-accent-contrast"
                      : "border border-rm-border bg-rm-canvas text-rm-body hover:text-rm-ink"
                  }`}
                >
                  {pct}%
                </button>
              );
            })}
          </div>
        </div>

        {/* Entry / Stop Loss / TP1 / TP2 Levels Grid */}
        <div className="grid grid-cols-2 gap-2">
          <div className="rounded-xl border border-rm-border bg-rm-canvas/50 p-2.5">
            <div className="text-[10.5px] text-rm-muted">
              {isFa ? "نقطه ورود" : "Entry Anchor"}
            </div>
            <div
              dir="ltr"
              className="mt-0.5 font-mono text-sm font-semibold tabular-nums text-rm-ink"
            >
              {fmtPrice(plan.entry, consensus.symbol)}
            </div>
          </div>

          <div className="rounded-xl border border-rm-crimson/35 bg-rm-crimson/8 p-2.5">
            <div className="text-[10.5px] text-rm-crimson">
              {isFa ? "حد ضرر (SL)" : "Stop Loss (SL)"}
            </div>
            <div
              dir="ltr"
              className="mt-0.5 font-mono text-sm font-semibold tabular-nums text-rm-crimson"
            >
              {fmtPrice(plan.stopLoss, consensus.symbol)}
            </div>
          </div>

          <div className="rounded-xl border border-rm-jade/35 bg-rm-jade/8 p-2.5">
            <div className="flex items-center justify-between text-[10.5px] text-rm-jade">
              <span>{isFa ? "هدف ۱ (TP1)" : "Target 1 (TP1)"}</span>
              <span dir="ltr" className="font-mono">
                {plan.rr1.toFixed(1)}R
              </span>
            </div>
            <div
              dir="ltr"
              className="mt-0.5 font-mono text-sm font-semibold tabular-nums text-rm-jade"
            >
              {fmtPrice(plan.tp1, consensus.symbol)}
            </div>
          </div>

          <div className="rounded-xl border border-rm-jade/45 bg-rm-jade/12 p-2.5">
            <div className="flex items-center justify-between text-[10.5px] text-rm-jade">
              <span>{isFa ? "هدف ۲ (TP2)" : "Target 2 (TP2)"}</span>
              <span dir="ltr" className="font-mono">
                {plan.rr2.toFixed(1)}R
              </span>
            </div>
            <div
              dir="ltr"
              className="mt-0.5 font-mono text-sm font-semibold tabular-nums text-rm-jade"
            >
              {fmtPrice(plan.tp2, consensus.symbol)}
            </div>
          </div>
        </div>
      </div>
    </DraggableBottomSheet>
  );
};
