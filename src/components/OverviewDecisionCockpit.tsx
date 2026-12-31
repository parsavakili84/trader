import React, { useState } from "react";
import {
  AlertTriangle,
  ArrowDownRight,
  ArrowUpRight,
  Check,
  Copy,
  Minus,
  PauseCircle,
  PlayCircle,
  Share2,
  ShieldAlert,
  SlidersHorizontal,
  TrendingDown,
  TrendingUp,
} from "lucide-react";
import {
  formatTradePlanClipboardText,
  type BotConsensusVote,
  type UnifiedBotConsensus,
} from "../quant/unifiedBotConsensus";
import type { RiskCalcSettings } from "../quant/paperAndRisk";
import { classifyAssetClass } from "../quant/multiAssetQuant";
import {
  shareOrCopyText,
  supportsNativeMobileShare,
  triggerHaptic,
} from "../lib/mobileExperience";

interface OverviewDecisionCockpitProps {
  consensus: UnifiedBotConsensus;
  lang: "fa" | "en";
  riskSettings: RiskCalcSettings;
  onUpdateRiskSettings: (next: RiskCalcSettings) => void;
  onNavigateBot: (tab: "overview" | "arena" | "fvg" | "mirza" | "aat" | "research") => void;
  onOpenDeepDive?: (section: "decision" | "bots" | "mtf" | "quant") => void;
  onQuickPaperEntry?: () => void;
  hasActivePaperTrade?: boolean;
}

function fmtPrice(v: number, symbol: string): string {
  if (!Number.isFinite(v)) return "—";
  const prefix = classifyAssetClass(symbol) === "FOREX" ? "" : "$";
  const d = v >= 1000 ? 2 : v >= 10 ? 3 : 5;
  return `${prefix}${v.toLocaleString("en-US", {
    minimumFractionDigits: d,
    maximumFractionDigits: d,
  })}`;
}

export const OverviewDecisionCockpit: React.FC<OverviewDecisionCockpitProps> = ({
  consensus,
  lang,
  riskSettings,
  onUpdateRiskSettings,
  onNavigateBot,
  onOpenDeepDive,
  onQuickPaperEntry,
  hasActivePaperTrade = false,
}) => {
  const isFa = lang === "fa";
  const [showRiskEditor, setShowRiskEditor] = useState(false);
  const guard = consensus.quantGuard;

  const isBuy = consensus.action === "BUY";
  const isSell = consensus.action === "SELL";
  const isStrong =
    consensus.strength === "STRONG_BUY" || consensus.strength === "STRONG_SELL";
  const isHazard = consensus.strength === "WAIT_HAZARD";

  const verdictColor = isBuy
    ? "text-rm-jade"
    : isSell
      ? "text-rm-crimson"
      : isHazard
        ? "text-rm-amber"
        : "text-rm-ink";

  const verdictLabel = (() => {
    if (isFa) {
      switch (consensus.strength) {
        case "STRONG_BUY":
          return "خرید قوی";
        case "BUY":
          return "خرید";
        case "STRONG_SELL":
          return "فروش قوی";
        case "SELL":
          return "فروش";
        case "WAIT_HAZARD":
          return "توقف (ریسک بازار)";
        default:
          return "صبر کنید";
      }
    }
    switch (consensus.strength) {
      case "STRONG_BUY":
        return "Strong Buy";
      case "BUY":
        return "Buy";
      case "STRONG_SELL":
        return "Strong Sell";
      case "SELL":
        return "Sell";
      case "WAIT_HAZARD":
        return "Stand Aside";
      default:
        return "Wait";
    }
  })();

  const VerdictIcon = isBuy
    ? TrendingUp
    : isSell
      ? TrendingDown
      : isHazard
        ? ShieldAlert
        : PauseCircle;

  const totalActive = Math.max(1, consensus.activeEnginesCount);
  const buyPct = (consensus.buyVotes / totalActive) * 100;
  const waitPct = (consensus.waitVotes / totalActive) * 100;
  const sellPct = (consensus.sellVotes / totalActive) * 100;

  const canNativeShare = supportsNativeMobileShare();
  const [shareFeedback, setShareFeedback] = useState<"copied" | "shared" | null>(null);

  const handleCopyPlan = async () => {
    const text = formatTradePlanClipboardText(consensus, lang);
    const outcome = await shareOrCopyText({
      title: `${consensus.symbol} · ${consensus.timeframe.toUpperCase()} — Radar Market`,
      text,
    });
    if (outcome === "shared" || outcome === "copied") {
      setShareFeedback(outcome);
      window.setTimeout(() => setShareFeedback(null), 2200);
    }
  };

  const renderVoteCell = (vote: BotConsensusVote) => {
    const voteIsBuy = vote.direction === "BUY";
    const voteIsSell = vote.direction === "SELL";
    const dirColor = !vote.available
      ? "text-rm-subtle"
      : voteIsBuy
        ? "text-rm-jade"
        : voteIsSell
          ? "text-rm-crimson"
          : "text-rm-muted";
    const dirText = !vote.available
      ? isFa
        ? "غیرفعال"
        : "Inactive"
      : voteIsBuy
        ? isFa
          ? "خرید"
          : "Buy"
        : voteIsSell
          ? isFa
            ? "فروش"
            : "Sell"
          : isFa
            ? "خنثی"
            : "Wait";

    const VoteDirIcon = voteIsBuy
      ? ArrowUpRight
      : voteIsSell
        ? ArrowDownRight
        : Minus;

    const handleClick = () => {
      if (vote.id === "CORE") {
        onOpenDeepDive?.("decision");
      } else {
        onNavigateBot(vote.tabTarget);
      }
    };

    return (
      <button
        key={vote.id}
        type="button"
        onClick={handleClick}
        data-testid={`consensus-vote-${vote.id.toLowerCase()}`}
        className="group flex flex-col justify-between gap-1 min-h-[54px] px-3 sm:px-3.5 py-2 sm:py-2.5 text-start hover:bg-rm-elevated/70 active:bg-rm-elevated transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-rm-accent"
      >
        <div className="flex items-center justify-between gap-2 w-full">
          <span className="text-[11.5px] font-medium text-rm-body group-hover:text-rm-ink truncate">
            {isFa ? vote.labelFa : vote.labelEn}
          </span>
          <span
            className={`inline-flex items-center gap-0.5 text-xs font-semibold whitespace-nowrap shrink-0 ${dirColor}`}
          >
            <VoteDirIcon className="h-3.5 w-3.5" />
            <span>{dirText}</span>
          </span>
        </div>

        <div className="flex items-center justify-between gap-2 text-[10.5px] text-rm-muted w-full">
          <span className="truncate font-mono tabular-nums">
            {isFa ? vote.proofFa : vote.proofEn}
          </span>
          {vote.hasOpenPosition && (
            <span className="text-[10px] font-medium text-rm-accent shrink-0">
              {isFa ? "باز" : "Live"}
            </span>
          )}
        </div>
      </button>
    );
  };

  const plan = consensus.tradePlan;

  return (
    <section
      data-testid="overview-decision-cockpit"
      aria-label={isFa ? "تصمیم یکپارچه تمام ربات‌ها" : "Unified All-Bot Decision Cockpit"}
      className="rounded-xl border border-rm-border bg-rm-surface text-rm-ink overflow-hidden"
    >
      {/* ZONE 1: 2-Second Instant Verdict + Consensus Tally + Quick Actions */}
      <div className="p-3 sm:px-5 sm:py-4 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3 sm:gap-4">
        <div className="flex items-start gap-2.5 sm:gap-3.5 min-w-0">
          <div className={`mt-0.5 shrink-0 ${verdictColor}`}>
            <VerdictIcon className="h-6 w-6 sm:h-7 sm:w-7" />
          </div>

          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
              <h2
                data-testid="unified-consensus-call"
                className={`text-lg sm:text-2xl font-bold tracking-tight whitespace-nowrap ${verdictColor}`}
              >
                {verdictLabel}
              </h2>
              <span
                dir="ltr"
                className="text-[11px] sm:text-xs font-mono tabular-nums text-rm-muted whitespace-nowrap"
              >
                {consensus.symbol} · {consensus.timeframe.toUpperCase()}
              </span>
              <span aria-hidden="true" className="text-rm-subtle text-xs">
                ·
              </span>
              <span className="text-[11.5px] sm:text-xs font-medium text-rm-body whitespace-nowrap">
                {isFa
                  ? `${consensus.alignedVotesCount} از ${consensus.activeEnginesCount} موتور هم‌رأی`
                  : `${consensus.alignedVotesCount}/${consensus.activeEnginesCount} engines aligned`}
              </span>
              {isStrong && (
                <>
                  <span aria-hidden="true" className="text-rm-subtle text-xs">
                    ·
                  </span>
                  <span className="text-[11.5px] sm:text-xs font-medium text-rm-accent whitespace-nowrap">
                    {isFa ? "همگرایی بالا" : "High conviction"}
                  </span>
                </>
              )}
            </div>

            <p className="text-xs sm:text-[13px] text-rm-body leading-relaxed max-w-2xl">
              {isFa ? consensus.reasonFa : consensus.reasonEn}
            </p>
          </div>
        </div>

        {/* Right: Consensus Distribution Meter + Copy Plan + Risk Settings */}
        <div className="flex items-center justify-between lg:justify-end gap-2.5 sm:gap-3 w-full lg:w-auto shrink-0 pt-2 border-t border-rm-border/60 lg:pt-0 lg:border-t-0">
          <div className="flex-1 sm:flex-none sm:w-40 max-w-[180px] space-y-1">
            <div className="flex items-center justify-between text-[11px] font-mono tabular-nums">
              <span className="text-rm-muted">
                {isFa ? "تراز اجماع" : "Consensus"}
              </span>
              <span
                dir="ltr"
                className={`font-semibold ${
                  consensus.netScore > 0
                    ? "text-rm-jade"
                    : consensus.netScore < 0
                      ? "text-rm-crimson"
                      : "text-rm-muted"
                }`}
              >
                {consensus.netScore > 0 ? "+" : ""}
                {consensus.netScore}
              </span>
            </div>
            <div
              dir="ltr"
              className="flex h-1.5 w-full overflow-hidden rounded-full bg-rm-canvas"
              aria-label={`Buy ${consensus.buyVotes}, Wait ${consensus.waitVotes}, Sell ${consensus.sellVotes}`}
            >
              {buyPct > 0 && (
                <div className="bg-rm-jade transition-all" style={{ width: `${buyPct}%` }} />
              )}
              {waitPct > 0 && (
                <div className="bg-rm-border-strong transition-all" style={{ width: `${waitPct}%` }} />
              )}
              {sellPct > 0 && (
                <div className="bg-rm-crimson transition-all" style={{ width: `${sellPct}%` }} />
              )}
            </div>
            <div
              dir="ltr"
              className="flex items-center justify-between text-[10px] font-mono tabular-nums text-rm-subtle"
            >
              <span className="text-rm-jade">{consensus.buyVotes}B</span>
              <span>{consensus.waitVotes}W</span>
              <span className="text-rm-crimson">{consensus.sellVotes}S</span>
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => setShowRiskEditor((v) => !v)}
              data-testid="cockpit-risk-toggle-btn"
              title={isFa ? "تنظیم موجودی و درصد ریسک" : "Adjust account balance & risk %"}
              className={`inline-flex items-center justify-center gap-1.5 rounded-md border px-2.5 sm:px-3 min-h-[38px] text-xs font-medium whitespace-nowrap shrink-0 transition-colors ${
                showRiskEditor
                  ? "border-rm-accent bg-rm-elevated text-rm-accent"
                  : "border-rm-border bg-rm-canvas text-rm-body hover:border-rm-accent/60 hover:text-rm-ink"
              }`}
            >
              <SlidersHorizontal className="h-3.5 w-3.5" />
              <span>{isFa ? "ریسک" : "Risk"}</span>
            </button>

            <button
              type="button"
              onClick={() => void handleCopyPlan()}
              data-testid="cockpit-copy-plan-btn"
              className="inline-flex items-center justify-center gap-1.5 rounded-md border border-rm-border bg-rm-canvas px-2.5 sm:px-3 min-h-[40px] sm:min-h-[38px] text-xs font-medium text-rm-ink hover:border-rm-accent/60 active:scale-95 whitespace-nowrap shrink-0 transition-all"
            >
              {shareFeedback ? (
                <Check className="h-3.5 w-3.5 text-rm-jade" />
              ) : canNativeShare ? (
                <Share2 className="h-3.5 w-3.5 text-rm-accent" />
              ) : (
                <Copy className="h-3.5 w-3.5" />
              )}
              <span>
                {shareFeedback === "shared"
                  ? isFa
                    ? "ارسال شد"
                    : "Shared"
                  : shareFeedback === "copied"
                    ? isFa
                      ? "کپی شد"
                      : "Copied"
                    : canNativeShare
                      ? isFa
                        ? "اشتراک‌گذاری"
                        : "Share"
                      : isFa
                        ? "کپی پلن"
                        : "Copy"}
              </span>
            </button>

            {plan && onQuickPaperEntry && (
              <button
                type="button"
                onClick={() => {
                  triggerHaptic("success");
                  onQuickPaperEntry();
                }}
                disabled={hasActivePaperTrade}
                data-testid="cockpit-quick-entry-btn"
                className={`inline-flex items-center justify-center gap-1.5 rounded-md px-3 sm:px-3.5 min-h-[40px] sm:min-h-[38px] text-xs font-semibold whitespace-nowrap shrink-0 active:scale-95 transition-all ${
                  hasActivePaperTrade
                    ? "border border-rm-jade/40 bg-rm-jade/12 text-rm-jade cursor-default"
                    : isBuy
                      ? "bg-rm-jade text-rm-accent-contrast hover:opacity-90"
                      : "bg-rm-crimson text-white hover:opacity-90"
                }`}
              >
                {hasActivePaperTrade ? (
                  <Check className="h-3.5 w-3.5" />
                ) : (
                  <PlayCircle className="h-3.5 w-3.5" />
                )}
                <span>
                  {hasActivePaperTrade
                    ? isFa
                      ? "ثبت‌شده"
                      : "Tracked"
                    : isFa
                      ? "ورود آزمایشی"
                      : "Paper Entry"}
                </span>
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Optional Inline Quick Risk Calculator Bar (1 click, no hunting in accordions) */}
      {showRiskEditor && (
        <div
          data-testid="cockpit-risk-editor"
          className="border-t border-rm-border bg-rm-canvas/60 px-4 sm:px-5 py-3 flex flex-wrap items-center gap-4 text-xs"
        >
          <label className="flex items-center gap-2">
            <span className="text-rm-muted whitespace-nowrap">
              {isFa ? "موجودی حساب ($):" : "Account Balance ($):"}
            </span>
            <input
              type="number"
              min={100}
              step={100}
              dir="ltr"
              value={riskSettings.accountBalanceUsd}
              onChange={(e) => {
                const v = Math.max(100, Number(e.target.value) || 1000);
                onUpdateRiskSettings({ ...riskSettings, accountBalanceUsd: v });
              }}
              className="w-28 rounded-md border border-rm-border bg-rm-surface px-2.5 py-1 font-mono tabular-nums text-rm-ink focus:outline-none focus:border-rm-accent"
            />
          </label>

          <div className="flex items-center gap-1.5">
            <span className="text-rm-muted whitespace-nowrap">
              {isFa ? "ریسک هر معامله:" : "Risk / Trade:"}
            </span>
            {[null, 0.5, 1, 2].map((pct) => {
              const active = riskSettings.riskPctOverride === pct;
              return (
                <button
                  key={pct === null ? "auto" : String(pct)}
                  type="button"
                  onClick={() =>
                    onUpdateRiskSettings({ ...riskSettings, riskPctOverride: pct })
                  }
                  className={`rounded-md px-2.5 py-1 text-xs font-mono tabular-nums whitespace-nowrap transition-colors ${
                    active
                      ? "bg-rm-accent text-rm-accent-contrast font-semibold"
                      : "border border-rm-border bg-rm-surface text-rm-body hover:text-rm-ink"
                  }`}
                >
                  {pct === null ? (isFa ? "خودکار" : "Auto") : `${pct}%`}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Auto-Trimmed Quant Risk Guard Banner (shown only when elevated risk actually trims size) */}
      {guard.trimmed && (
        <div
          data-testid="cockpit-quant-risk-alert"
          className="border-t border-rm-amber/35 bg-rm-amber/10 px-3 sm:px-5 py-2 flex flex-wrap items-center justify-between gap-2 text-xs"
        >
          <div className="flex items-start sm:items-center gap-2 min-w-0">
            <AlertTriangle className="h-3.5 w-3.5 text-rm-amber-ink shrink-0 mt-0.5 sm:mt-0" />
            <span className="text-rm-ink leading-snug">
              <strong className="font-mono tabular-nums text-rm-amber-ink">
                {isFa
                  ? `کاهش خودکار حجم -${guard.trimPct}٪ (${guard.baseRiskPct.toFixed(1)}٪ → ${guard.effectiveRiskPct.toFixed(2)}٪): `
                  : `Size auto-trimmed -${guard.trimPct}% (${guard.baseRiskPct.toFixed(1)}% → ${guard.effectiveRiskPct.toFixed(2)}%): `}
              </strong>
              {isFa ? guard.alertsFa[0] : guard.alertsEn[0]}
            </span>
          </div>
          <button
            type="button"
            onClick={() => onNavigateBot("research")}
            className="text-[11px] font-medium text-rm-amber-ink hover:underline whitespace-nowrap shrink-0"
          >
            {isFa ? "آزمایشگاه کوانت ←" : "Quant Lab →"}
          </button>
        </div>
      )}

      {/* ZONE 2: 3-Second Executable Trade Plan Strip (or Calm Stand-Aside Invalidation) */}
      {plan ? (
        <div className="border-t border-rm-border">
          <div
            dir="ltr"
            className="grid grid-cols-2 lg:grid-cols-4 divide-y lg:divide-y-0 divide-x divide-rm-border font-mono tabular-nums"
          >
            {/* Entry */}
            <div className="px-3 sm:px-5 py-2.5 sm:py-3 space-y-0.5 min-w-0">
              <div className="text-[10.5px] sm:text-[11px] font-sans text-rm-muted flex items-center justify-between gap-1.5">
                <span className="truncate">{isFa ? "نقطه ورود" : "Entry"}</span>
                <span className="text-[9.5px] text-rm-subtle hidden sm:inline truncate">
                  {isFa ? plan.sourceLabelFa : plan.sourceLabelEn}
                </span>
              </div>
              <div className="text-sm sm:text-lg font-bold text-rm-ink truncate">
                {fmtPrice(plan.entry, consensus.symbol)}
              </div>
              <div className="text-[10px] sm:text-[11px] text-rm-subtle truncate">
                {fmtPrice(plan.zoneLow, consensus.symbol)} – {fmtPrice(plan.zoneHigh, consensus.symbol)}
              </div>
            </div>

            {/* Stop Loss */}
            <div className="px-3 sm:px-5 py-2.5 sm:py-3 space-y-0.5 min-w-0">
              <div className="text-[10.5px] sm:text-[11px] font-sans text-rm-muted flex items-center justify-between gap-1.5">
                <span className="truncate">{isFa ? "حد ضرر (SL)" : "Stop Loss"}</span>
                <span className="text-[10px] font-mono text-rm-crimson shrink-0">
                  -{plan.stopDistancePct.toFixed(2)}%
                </span>
              </div>
              <div className="text-sm sm:text-lg font-bold text-rm-crimson truncate">
                {fmtPrice(plan.stopLoss, consensus.symbol)}
              </div>
              <div className="text-[10px] sm:text-[11px] font-sans text-rm-subtle truncate">
                {isFa ? `ابطال در کلوز ${consensus.timeframe.toUpperCase()}` : `${consensus.timeframe.toUpperCase()} close invalidation`}
              </div>
            </div>

            {/* Targets TP1 & TP2 */}
            <div className="px-3 sm:px-5 py-2.5 sm:py-3 space-y-0.5 min-w-0">
              <div className="text-[10.5px] sm:text-[11px] font-sans text-rm-muted flex items-center justify-between gap-1.5">
                <span className="truncate">{isFa ? "اهداف (TP1/2)" : "Targets"}</span>
                <span className="text-[10px] font-mono text-rm-jade shrink-0">
                  {plan.rr1.toFixed(1)}R·{plan.rr2.toFixed(1)}R
                </span>
              </div>
              <div className="flex items-baseline gap-1.5 flex-wrap">
                <span className="text-sm sm:text-lg font-bold text-rm-jade">
                  {fmtPrice(plan.tp1, consensus.symbol)}
                </span>
                <span className="text-[11px] text-rm-subtle">/</span>
                <span className="text-xs sm:text-sm font-semibold text-rm-ink">
                  {fmtPrice(plan.tp2, consensus.symbol)}
                </span>
              </div>
              <div className="text-[10px] sm:text-[11px] font-sans text-rm-subtle truncate">
                {isFa ? "۵۰٪ سیو سود در TP1" : "50% at TP1, SL to BE"}
              </div>
            </div>

            {/* Position Size & USD Risk */}
            <div className="px-3 sm:px-5 py-2.5 sm:py-3 space-y-0.5 min-w-0">
              <div className="text-[10.5px] sm:text-[11px] font-sans text-rm-muted flex items-center justify-between gap-1.5">
                <span className="truncate">{isFa ? "حجم پیشنهادی" : "Size"}</span>
                <span
                  className={`text-[10px] font-mono shrink-0 ${
                    guard.trimmed ? "text-rm-amber-ink font-semibold" : "text-rm-accent"
                  }`}
                >
                  {(plan.positionRisk?.riskPct ?? plan.recommendedRiskPct).toFixed(2)}%
                  {guard.trimmed ? ` (-${guard.trimPct}%)` : ""}
                </span>
              </div>
              <div className="text-sm sm:text-lg font-bold text-rm-accent truncate">
                {plan.positionRisk
                  ? `${plan.positionRisk.lotSize.toFixed(2)} ${plan.positionRisk.unitLabel}`
                  : `${plan.recommendedRiskPct.toFixed(2)}% risk`}
              </div>
              <div className="text-[10px] sm:text-[11px] text-rm-subtle truncate">
                {plan.positionRisk
                  ? `$${plan.positionRisk.riskUsd.toFixed(0)} · +$${plan.positionRisk.reward2RUsd.toFixed(0)} TP2`
                  : `$${riskSettings.accountBalanceUsd.toLocaleString("en-US")} acct`}
              </div>
            </div>
          </div>

          <div className="border-t border-rm-border/70 bg-rm-canvas/40 px-3 sm:px-5 py-2 flex flex-wrap items-center justify-between gap-2 text-[11px] sm:text-[11.5px] text-rm-muted">
            <span className="leading-snug">{isFa ? consensus.invalidationFa : consensus.invalidationEn}</span>
            <div
              dir="ltr"
              className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 font-mono tabular-nums text-[10.5px] text-rm-subtle shrink-0"
            >
              {guard.alphaAvailable && (
                <span>
                  Alpha{" "}
                  <strong
                    className={
                      guard.alphaBias === "BULLISH"
                        ? "text-rm-jade"
                        : guard.alphaBias === "BEARISH"
                          ? "text-rm-crimson"
                          : "text-rm-body"
                    }
                  >
                    {guard.alphaScore > 0 ? "+" : ""}
                    {guard.alphaScore}
                  </strong>
                </span>
              )}
              {guard.correlationState !== "UNKNOWN" && (
                <span>
                  · Corr{" "}
                  <strong
                    className={
                      guard.correlationState === "FUSED" ? "text-rm-crimson" : "text-rm-jade"
                    }
                  >
                    {guard.correlationState}
                  </strong>
                </span>
              )}
              {guard.ercWeightPct !== null && (
                <span>· ERC {guard.ercWeightPct.toFixed(0)}%</span>
              )}
              {guard.dsrPct !== null && (
                <span>· DSR {guard.dsrPct}%</span>
              )}
              <span>
                · {consensus.checklistDoneCount}/{consensus.checklistTotalCount}
              </span>
            </div>
          </div>
        </div>
      ) : (
        <div className="border-t border-rm-border bg-rm-canvas/40 px-3 sm:px-5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs text-rm-body">
          <span className="leading-snug">{isFa ? consensus.invalidationFa : consensus.invalidationEn}</span>
          <div
            dir="ltr"
            className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 font-mono tabular-nums text-[10.5px] text-rm-muted shrink-0"
          >
            {guard.alphaAvailable && (
              <span>
                Alpha {guard.alphaScore > 0 ? "+" : ""}
                {guard.alphaScore}
              </span>
            )}
            {guard.correlationState !== "UNKNOWN" && (
              <span className={guard.correlationState === "FUSED" ? "text-rm-crimson" : "text-rm-jade"}>
                · {guard.correlationState}
              </span>
            )}
            {guard.ercWeightPct !== null && <span>· ERC {guard.ercWeightPct.toFixed(0)}%</span>}
            <span>· {isFa ? "ریسک: ۰٪" : "Risk: 0%"}</span>
          </div>
        </div>
      )}

      {/* ZONE 3: 6-Engine Live Vote Strip (5 Bots + Alpha Zoo — click any tile to inspect) */}
      <div className="border-t border-rm-border">
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 divide-y lg:divide-y-0 divide-x divide-rm-border">
          {consensus.votes.map(renderVoteCell)}
        </div>
      </div>
    </section>
  );
};
