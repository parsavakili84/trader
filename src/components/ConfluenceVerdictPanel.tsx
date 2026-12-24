import React from "react";
import {
  ShieldCheck,
  AlertTriangle,
  CheckCircle2,
  XCircle,
  TrendingUp,
  TrendingDown,
  MinusCircle,
  Clock,
} from "lucide-react";
import type { ConfluenceTier, ConfluenceVerdict } from "../quant/types";

interface ConfluenceVerdictPanelProps {
  symbol: string;
  timeframe: string;
  verdict: ConfluenceVerdict;
  lang: "en" | "fa";
}

function fmtUsd(v: number): string {
  const d = v >= 1000 ? 2 : v >= 10 ? 3 : 4;
  return `$${v.toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d })}`;
}

function tierBadgeMeta(tier: ConfluenceTier, isFa: boolean) {
  switch (tier) {
    case "TIER_1_HIGH":
      return {
        cls: "border-rm-jade/60 bg-rm-jade/15 text-rm-jade-ink",
        label: isFa ? "سطح ۱ · هم‌گرایی بالا (TIER 1)" : "TIER 1 · HIGH CONFLUENCE",
      };
    case "TIER_2_MODERATE":
      return {
        cls: "border-rm-accent/60 bg-rm-accent/15 text-rm-accent-hover",
        label: isFa ? "سطح ۲ · هم‌گرایی متوسط (TIER 2)" : "TIER 2 · MODERATE",
      };
    case "WATCHLIST":
      return {
        cls: "border-rm-amber/50 bg-rm-amber/15 text-rm-amber-ink",
        label: isFa ? "زیر نظر (WATCHLIST)" : "WATCHLIST",
      };
    default:
      return {
        cls: "border-rm-border bg-rm-elevated text-rm-muted",
        label: isFa ? "بدون سیگنال (NO ALERT)" : "NO ALERT · WAIT",
      };
  }
}

export const ConfluenceVerdictPanel: React.FC<ConfluenceVerdictPanelProps> = ({
  symbol,
  timeframe,
  verdict,
  lang,
}) => {
  const isFa = lang === "fa";
  const badge = tierBadgeMeta(verdict.tier, isFa);

  const dirMeta =
    verdict.direction === "BULLISH"
      ? {
          icon: <TrendingUp className="h-4 w-4 text-rm-jade" />,
          color: "text-rm-jade",
          label: isFa ? "سوگیری صعودی (BULLISH)" : "BULLISH VERDICT",
        }
      : verdict.direction === "BEARISH"
        ? {
            icon: <TrendingDown className="h-4 w-4 text-rm-crimson" />,
            color: "text-rm-crimson",
            label: isFa ? "سوگیری نزولی (BEARISH)" : "BEARISH VERDICT",
          }
        : {
            icon: <MinusCircle className="h-4 w-4 text-rm-amber" />,
            color: "text-rm-amber-ink",
            label: isFa ? "خنثی / بدون برآیند قطعی" : "NEUTRAL / MIXED",
          };

  const supporting = isFa ? verdict.supportingFactorsFa : verdict.supportingFactorsEn;
  const conflicts = isFa ? verdict.conflictsFa : verdict.conflictsEn;

  return (
    <section
      className="rounded-xl border border-rm-border bg-rm-surface p-4 space-y-3.5"
      data-testid="confluence-verdict-panel"
    >
      {/* Header Row */}
      <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b border-rm-border">
        <div className="flex items-center gap-2">
          <ShieldCheck className="h-4 w-4 text-rm-accent shrink-0" />
          <h2 className="text-sm font-semibold text-rm-ink">
            {isFa
              ? `برآیند یکپارچه ۴ ستون طلا (${symbol} · ${timeframe.toUpperCase()})`
              : `Unified 4-Pillar Gold Confluence Verdict (${symbol} · ${timeframe.toUpperCase()})`}
          </h2>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <span
            data-testid="confluence-tier-badge"
            className={`rounded-md border px-2.5 py-0.5 text-[11px] font-semibold font-mono ${badge.cls}`}
          >
            {badge.label}
          </span>
          <span
            dir="ltr"
            className="rounded-md border border-rm-border bg-rm-header px-2 py-0.5 text-xs font-mono tabular-nums text-rm-ink"
          >
            Score {verdict.score}/100
          </span>
        </div>
      </div>

      {/* USD News Blackout Caution Banner */}
      {verdict.blackout.inCautionWindow && verdict.blackout.activeEvent && (
        <div
          data-testid="usd-blackout-warning"
          className="flex items-start gap-2.5 rounded-md border border-rm-amber/50 bg-rm-amber/12 px-3.5 py-2.5 text-xs text-rm-ink"
        >
          <Clock className="h-4 w-4 mt-0.5 shrink-0 text-rm-amber" />
          <div className="space-y-0.5">
            <div className="font-semibold text-rm-amber-ink">
              {isFa
                ? "هشدار پنجره احتیاط خبر مهم دلار (USD Blackout Filter)"
                : "High-Impact USD Event Caution Window Active"}
              {verdict.downgradedByNews && (
                <span dir="ltr" className="ml-2 font-mono text-[11px] text-rm-crimson-ink">
                  ({verdict.baseTierBeforeNews} → {verdict.tier})
                </span>
              )}
            </div>
            <div className="text-[11px] text-rm-body">
              {verdict.blackout.activeEvent.title} ·{" "}
              <span dir="ltr" className="font-mono tabular-nums">
                {verdict.blackout.minutesToEvent !== null
                  ? `${verdict.blackout.minutesToEvent >= 0 ? "T-" : "T+"}${Math.abs(verdict.blackout.minutesToEvent)}m`
                  : ""}
              </span>{" "}
              ·{" "}
              {isFa
                ? "سطح هشدار به‌صورت خودکار ۱ پله کاهش داده شد."
                : "Alert priority automatically downgraded by 1 tier due to event volatility risk."}
            </div>
          </div>
        </div>
      )}

      {/* Structure-Linked FVG Retest Alert Strip */}
      {verdict.structureLinkedFvgAlert && (
        <div
          data-testid="structure-linked-fvg-alert"
          className={`flex flex-wrap items-center justify-between gap-2 rounded-md border px-3.5 py-2 text-xs ${
            verdict.structureLinkedFvgAlert.direction === "BULLISH"
              ? "border-rm-jade/40 bg-rm-jade/10 text-rm-body"
              : "border-rm-crimson/40 bg-rm-crimson/10 text-rm-crimson-ink"
          }`}
        >
          <div className="flex flex-wrap items-center gap-2">
            <span
              dir="ltr"
              className={`rounded px-1.5 py-0.5 text-[10px] font-mono font-semibold ${
                verdict.structureLinkedFvgAlert.lifecycle === "FRESH"
                  ? "bg-rm-accent/20 text-rm-accent-hover border border-rm-accent/40"
                  : "bg-rm-jade/20 text-rm-jade-ink border border-rm-jade/40"
              }`}
            >
              {verdict.structureLinkedFvgAlert.lifecycle} {verdict.structureLinkedFvgAlert.parentType}·FVG
            </span>
            <span className="font-medium">
              {isFa
                ? `ناحیه FVG متصل به ساختار (${verdict.structureLinkedFvgAlert.direction === "BULLISH" ? "صعودی" : "نزولی"})`
                : `Structure-Linked ${verdict.structureLinkedFvgAlert.direction} FVG`}
            </span>
            <span dir="ltr" className="font-mono tabular-nums text-rm-ink">
              [{fmtUsd(verdict.structureLinkedFvgAlert.zoneLow)} – {fmtUsd(verdict.structureLinkedFvgAlert.zoneHigh)}]
            </span>
          </div>
          <div className="flex items-center gap-2 text-[11px] text-rm-muted">
            <span>
              {isFa ? "ابطال: " : "Inval: "}
              {isFa
                ? verdict.structureLinkedFvgAlert.invalidationConditionFa
                : verdict.structureLinkedFvgAlert.invalidationConditionEn}
            </span>
            {verdict.weekendGapRisk && (
              <span
                dir="ltr"
                data-testid="weekend-gap-risk-badge"
                className="rounded border border-rm-amber/50 bg-rm-amber/15 px-1.5 py-0.5 text-[10px] font-mono font-semibold text-rm-amber-ink"
              >
                WEEKEND_GAP_RISK
              </span>
            )}
          </div>
        </div>
      )}

      {/* Verdict Summary + Actionable Levels */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 pb-3 border-b border-rm-border text-xs">
        <div>
          <span className="block text-[11px] text-rm-subtle">
            {isFa ? "جهت برآیند" : "Net Direction"}
          </span>
          <div className={`mt-1 inline-flex items-center gap-1.5 font-semibold ${dirMeta.color}`}>
            {dirMeta.icon}
            <span>{dirMeta.label}</span>
          </div>
        </div>

        <div>
          <span className="block text-[11px] text-rm-subtle">
            {isFa ? "محدوده فرضی ورود (POI)" : "Hypothetical Zone of Interest"}
          </span>
          <span dir="ltr" className="mt-1 inline-block font-mono tabular-nums font-semibold text-rm-accent-hover">
            {fmtUsd(verdict.zoneLow)} – {fmtUsd(verdict.zoneHigh)}
          </span>
        </div>

        <div>
          <span className="block text-[11px] text-rm-subtle">
            {isFa ? "سطح و شرط ابطال قطعی" : "Exact Invalidation Condition"}
          </span>
          <span dir="ltr" className="mt-1 inline-block font-mono tabular-nums font-semibold text-rm-crimson-ink">
            {fmtUsd(verdict.invalidationLevel)}
          </span>
          <span className="block text-[10px] text-rm-subtle">
            {isFa ? verdict.invalidationConditionFa : verdict.invalidationConditionEn}
          </span>
        </div>

        <div>
          <span className="block text-[11px] text-rm-subtle">
            {isFa ? "اهداف پله‌ای تحقیقاتی" : "Research R-Multiple Targets"}
          </span>
          <div dir="ltr" className="mt-1 font-mono tabular-nums text-[11px] text-rm-jade-ink space-y-0.5">
            <div>
              1.5R {fmtUsd(verdict.target1_5R)} · 2R {fmtUsd(verdict.target2R)}
            </div>
            <div className="text-rm-jade">3R {fmtUsd(verdict.target3R)}</div>
          </div>
        </div>
      </div>

      {/* 4 Pillar Breakdown */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
        {verdict.pillars.map((p) => {
          const pColor =
            p.direction === "BULLISH"
              ? "text-rm-jade"
              : p.direction === "BEARISH"
                ? "text-rm-crimson"
                : "text-rm-subtle";
          return (
            <div
              key={p.id}
              className="rounded-md border border-rm-border bg-rm-header p-2.5 space-y-1 text-xs"
            >
              <div className="flex items-center justify-between gap-1">
                <span className="font-medium text-rm-ink truncate">
                  {isFa ? p.labelFa : p.labelEn}
                </span>
                <span dir="ltr" className={`font-mono tabular-nums text-[11px] font-semibold ${pColor}`}>
                  {p.score > 0 ? `+${p.score}` : p.score}/{p.maxScore}
                </span>
              </div>
              <div className="text-[11px] text-rm-subtle leading-snug">
                {isFa ? p.statusTextFa : p.statusTextEn}
              </div>
            </div>
          );
        })}
      </div>

      {/* Supporting Factors vs Explicit Contradictions / Conflicts */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-1 text-xs">
        <div className="rounded-md border border-rm-jade/30 bg-rm-jade/8 p-3 space-y-1.5">
          <div className="flex items-center gap-1.5 font-semibold text-rm-jade-ink">
            <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
            <span>{isFa ? "عوامل تاییدکننده (Supporting Factors)" : "Supporting Factors"}</span>
          </div>
          <ul className="space-y-1 text-[11px] text-rm-body">
            {supporting.map((item, idx) => (
              <li key={idx} className="leading-relaxed">
                • {item}
              </li>
            ))}
          </ul>
        </div>

        <div className="rounded-md border border-rm-crimson/30 bg-rm-crimson/8 p-3 space-y-1.5">
          <div className="flex items-center gap-1.5 font-semibold text-rm-crimson-ink">
            {conflicts.length > 0 ? (
              <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-rm-amber" />
            ) : (
              <XCircle className="h-3.5 w-3.5 shrink-0 text-rm-subtle" />
            )}
            <span>
              {isFa
                ? `تضادها و ریسک‌های صریح (${conflicts.length})`
                : `Explicit Contradictions & Conflicts (${conflicts.length})`}
            </span>
          </div>
          {conflicts.length === 0 ? (
            <p className="text-[11px] text-rm-subtle">
              {isFa
                ? "هیچ تضاد مهمی بین ستون‌های ۴گانه یا تقویم خبری مشاهده نشد."
                : "No major cross-pillar conflicts or macro event warnings detected."}
            </p>
          ) : (
            <ul className="space-y-1 text-[11px] text-rm-crimson-ink">
              {conflicts.map((item, idx) => (
                <li key={idx} className="leading-relaxed">
                  • {item}
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>

      <p className="text-[10px] text-rm-subtle">
        {isFa
          ? "معیارهای پژوهشی فرضی فقط‌خواندنی — توصیه مالی یا تضمین سود نیست."
          : "Hypothetical read-only research metrics — not financial advice or guaranteed profit."}
      </p>
    </section>
  );
};
