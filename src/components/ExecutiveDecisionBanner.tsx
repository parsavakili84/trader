import React from "react";
import {
  TrendingUp,
  TrendingDown,
  PauseCircle,
  ShieldCheck,
  Layers,
  Sliders,
  Target,
  Sparkles,
  Info,
} from "lucide-react";
import type {
  AnalysisSnapshot,
  ConfluenceVerdict,
  CrossAssetRiskMetrics,
  GoldMacroSnapshot,
} from "../quant/types";
import {
  synthesizeExecutiveVerdict,
  type ExecutiveVerdict,
} from "../quant/executiveVerdict";
import { formatTehranClock } from "../quant/tehranTime";
import {
  calculatePositionRisk,
  type PaperTrade,
  type PaperTradeSummary,
  type RiskCalcSettings,
} from "../quant/paperAndRisk";
import { ExecutiveToolsDrawer } from "./ExecutiveToolsDrawer";
import type { ArenaPosition } from "../quant/arenaTypes";

export interface ArenaChampionAdvisoryInfo {
  agentName: string;
  agentNameFa: string;
  generation: number;
  returnPct: number;
  symbol: string;
  activePosition: ArenaPosition | null;
  lastAction: string | null;
  ruinRiskPct: number | null;
  agreesWithVerdict: boolean | null;
}

interface ExecutiveDecisionBannerProps {
  snapshot: AnalysisSnapshot;
  confluence: ConfluenceVerdict | null;
  macro: GoldMacroSnapshot | null;
  lang: "en" | "fa";
  riskSettings?: RiskCalcSettings;
  onUpdateRiskSettings?: (next: RiskCalcSettings) => void;
  paperTrades?: PaperTrade[];
  paperSummary?: PaperTradeSummary;
  onClosePaperTrade?: (tradeId: string) => void;
  onClearClosedTrades?: () => void;
  crossRisk?: CrossAssetRiskMetrics | null;
  arenaChampion?: ArenaChampionAdvisoryInfo | null;
  onOpenArena?: () => void;
  onInspectChampionPosition?: (pos: ArenaPosition) => void;
}

export const ExecutiveDecisionBanner: React.FC<ExecutiveDecisionBannerProps> = ({
  snapshot,
  confluence,
  macro,
  lang,
  riskSettings,
  onUpdateRiskSettings,
  paperTrades,
  paperSummary,
  onClosePaperTrade,
  onClearClosedTrades,
  crossRisk,
  arenaChampion,
  onOpenArena,
  onInspectChampionPosition,
}) => {
  const isFa = lang === "fa";
  const verdict: ExecutiveVerdict = synthesizeExecutiveVerdict({
    snapshot,
    confluence,
    macro,
  });
  const tehranClock = formatTehranClock(snapshot.scannedAtUtc);
  const riskOutput =
    riskSettings && verdict.numericLevels
      ? calculatePositionRisk({
          symbol: snapshot.symbol,
          accountBalanceUsd: riskSettings.accountBalanceUsd,
          riskPct:
            riskSettings.riskPctOverride ??
            (verdict.recommendedRiskPct > 0 ? verdict.recommendedRiskPct : 0.5),
          entryPrice: verdict.numericLevels.entryAnchor,
          stopLossPrice: verdict.numericLevels.invalidationLevel,
          target1_5R: verdict.numericLevels.target1_5R,
          target2R: verdict.numericLevels.target2R,
        })
      : null;

  const isBuy = verdict.action === "BUY";
  const isSell = verdict.action === "SELL";
  const isHold = verdict.action === "HOLD";
  const isLean = verdict.strength === "LEAN_BUY" || verdict.strength === "LEAN_SELL";

  const theme = isBuy
    ? isLean
      ? {
          border: "border-rm-jade/40",
          bg: "bg-gradient-to-r from-rm-jade/12 via-rm-surface to-rm-surface",
          glow: "",
          badgeBg: "bg-rm-jade/20 text-rm-jade-ink border-rm-jade/60 font-bold",
          badgeSub: "border-rm-jade/40 bg-rm-jade/10 text-rm-jade-ink",
          textColor: "text-rm-jade-ink",
          icon: <TrendingUp className="h-7 w-7 text-rm-jade" />,
        }
      : {
          border: "border-rm-jade/65",
          bg: "bg-gradient-to-r from-rm-jade/18 via-rm-surface to-rm-surface",
          glow: "",
          badgeBg: "bg-rm-jade/25 text-rm-jade-ink border-2 border-rm-jade font-extrabold",
          badgeSub: "border-rm-jade/60 bg-rm-jade/20 text-rm-jade-ink",
          textColor: "text-rm-jade-ink",
          icon: <TrendingUp className="h-7 w-7 text-rm-jade-ink" />,
        }
    : isSell
      ? isLean
        ? {
            border: "border-rm-crimson/45",
            bg: "bg-gradient-to-r from-rm-crimson/12 via-rm-surface to-rm-surface",
            glow: "",
            badgeBg: "bg-rm-crimson/20 text-rm-crimson-ink border-rm-crimson/60 font-bold",
            badgeSub: "border-rm-crimson/40 bg-rm-crimson/10 text-rm-crimson-ink",
            textColor: "text-rm-crimson-ink",
            icon: <TrendingDown className="h-7 w-7 text-rm-crimson" />,
          }
        : {
            border: "border-rm-crimson/65",
            bg: "bg-gradient-to-r from-rm-crimson/18 via-rm-surface to-rm-surface",
            glow: "",
            badgeBg: "bg-rm-crimson/25 text-rm-crimson-ink border-2 border-rm-crimson font-extrabold",
            badgeSub: "border-rm-crimson/60 bg-rm-crimson/20 text-rm-crimson-ink",
            textColor: "text-rm-crimson-ink",
            icon: <TrendingDown className="h-7 w-7 text-rm-crimson-ink" />,
          }
      : {
          border: "border-rm-accent/45",
          bg: "bg-gradient-to-r from-rm-accent/14 via-rm-surface to-rm-surface",
          glow: "",
          badgeBg: "bg-rm-accent text-rm-accent-contrast border-rm-accent-hover font-extrabold",
          badgeSub: "border-rm-accent/50 bg-rm-accent/15 text-rm-accent-hover",
          textColor: "text-rm-accent-hover",
          icon: <PauseCircle className="h-7 w-7 text-rm-accent" />,
        };

  return (
    <section
      data-testid="executive-decision-banner"
      className={`rounded-xl border ${theme.border} ${theme.bg} p-4 sm:p-5 text-rm-ink transition-colors`}
    >
      {/* 1. Header Label Strip */}
      <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-rm-border">
        <div className="flex items-center gap-2.5">
          <div className="p-1.5 rounded bg-rm-accent/12 border border-rm-accent/35">
            <Sparkles className="h-4 w-4 text-rm-accent" />
          </div>
          <div>
            <h2 className="font-display text-base sm:text-lg text-rm-ink flex flex-wrap items-center gap-2">
              <span>
                {isFa
                  ? "نتیجه و تصمیم نهایی سیستم"
                  : "Executive Decision & Multi-Engine Verdict"}
              </span>
              <span dir="ltr" className="font-mono text-rm-accent text-xs font-semibold">
                [{snapshot.symbol} · {snapshot.timeframe.toUpperCase()}]
              </span>
            </h2>
            <p className="text-[11px] text-rm-muted">
              {isFa
                ? "برآیند کل تحلیل‌های ساختار بازار، یادگیری ماشین، اخبار کلان و RL"
                : "Deterministic synthesis: Structure, IFVG, Experience-Gated ML/RL & Macro"}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 font-mono text-xs">
          <span
            data-testid="banner-tehran-clock"
            dir="ltr"
            className="text-[10.5px] text-rm-muted tabular-nums whitespace-nowrap"
          >
            {isFa ? tehranClock.combinedFa : tehranClock.combinedEn}
          </span>
          <span className="hidden sm:inline text-rm-subtle" aria-hidden="true">|</span>
          <span className="text-[11px] font-sans text-rm-muted">
            {isFa ? "همگرایی:" : "Score:"}
          </span>
          <span
            dir="ltr"
            className="rounded bg-rm-elevated px-2 py-0.5 text-xs font-bold text-rm-accent border border-rm-border tabular-nums"
          >
            {verdict.confidenceScore}/100
          </span>
        </div>
      </div>

      {/* 2. Core Decision Showcase */}
      <div className="py-4 grid grid-cols-1 lg:grid-cols-12 gap-4 items-center">
        {/* Decision Action Card */}
        <div className="lg:col-span-5 flex items-start gap-3.5">
          <div className="p-2.5 rounded-lg border border-rm-border bg-rm-canvas shrink-0">
            {theme.icon}
          </div>
          <div className="space-y-1 min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span
                data-testid="executive-action-badge"
                className={`rounded-md px-3 py-1 text-sm sm:text-base tracking-wide border whitespace-nowrap ${theme.badgeBg}`}
              >
                {isFa ? verdict.badgeLabelFa : verdict.badgeLabelEn}
              </span>
              <span
                dir="ltr"
                className={`rounded-md px-2 py-0.5 text-[10px] font-mono font-semibold border whitespace-nowrap ${theme.badgeSub}`}
              >
                {verdict.strength}
              </span>
            </div>
            <h3 className="text-sm font-semibold text-rm-ink pt-0.5">
              {isFa ? verdict.headlineFa : verdict.headlineEn}
            </h3>
            <p className="text-xs text-rm-body leading-relaxed pt-0.5">
              {isFa ? verdict.summaryFa : verdict.summaryEn}
            </p>
          </div>
        </div>

        {/* Key Decision Metrics (Action, Sizing, Entry POI, Invalidation SL) */}
        <div className="lg:col-span-7 grid grid-cols-2 sm:grid-cols-[0.9fr_0.85fr_1.4fr_0.9fr] gap-2 font-mono tabular-nums text-xs">
          {/* Operational Action */}
          <div className="rounded-lg border border-rm-border bg-rm-canvas p-2.5 space-y-1 min-w-0">
            <div className="text-[10px] font-sans text-rm-muted">
              {isFa ? "توصیه نهایی" : "Final Action"}
            </div>
            <div className={`text-sm font-bold whitespace-nowrap ${theme.textColor}`}>
              {isFa
                ? isBuy
                  ? isLean
                    ? "سوگیری خرید"
                    : "خرید (BUY)"
                  : isSell
                    ? isLean
                      ? "سوگیری فروش"
                      : "فروش (SELL)"
                    : "هولد (HOLD)"
                : isLean
                  ? isBuy
                    ? "LEAN BUY"
                    : "LEAN SELL"
                  : verdict.action}
            </div>
            <div className="text-[9.5px] font-sans text-rm-subtle leading-snug">
              {isHold
                ? isFa
                  ? "صبر تا موقعیت مطمئن"
                  : "Wait for clean setup"
                : isLean
                  ? isFa
                    ? "ورود دفاعی با حد ضرر"
                    : "Defensive sizing"
                  : isFa
                    ? "با حد ابطال قطعی"
                    : "Strict stop loss"}
            </div>
          </div>

          {/* Position Sizing & Risk */}
          <div className="rounded-lg border border-rm-border bg-rm-canvas p-2.5 space-y-1 min-w-0">
            <div className="text-[10px] font-sans text-rm-muted flex items-center justify-between gap-1">
              <span>{isFa ? "حجم پیشنهادی" : "Position Size"}</span>
              <Sliders className="h-3 w-3 text-rm-accent shrink-0" />
            </div>
            <div dir="ltr" className="text-sm font-bold text-rm-accent text-start whitespace-nowrap">
              {verdict.sizeMultiplier > 0
                ? `${verdict.sizeMultiplier.toFixed(2)}x`
                : "0.00x"}
            </div>
            <div className="text-[9.5px] font-sans text-rm-subtle leading-snug">
              {verdict.recommendedRiskPct > 0
                ? isFa
                  ? `${verdict.recommendedRiskPct}٪ ریسک حساب`
                  : `${verdict.recommendedRiskPct}% equity risk`
                : isFa
                  ? "حفظ سرمایه"
                  : "Capital preserved"}
            </div>
          </div>

          {/* Entry POI */}
          <div className="rounded-lg border border-rm-border bg-rm-canvas p-2.5 space-y-1 min-w-0">
            <div className="text-[10px] font-sans text-rm-muted flex items-center justify-between gap-1">
              <span>{isFa ? "محدوده ورود" : "Entry POI"}</span>
              <Target className="h-3 w-3 text-rm-jade shrink-0" />
            </div>
            <div
              dir="ltr"
              className="text-[11px] font-semibold text-rm-ink leading-tight whitespace-nowrap text-start"
            >
              {verdict.entryZoneText}
            </div>
            <div className="text-[9.5px] font-sans text-rm-subtle leading-snug">
              {isHold
                ? isFa
                  ? "تا رفع ریسک بیرونی"
                  : "Pending clear feed"
                : isFa
                  ? "ناحیه فعال نزدیک قیمت"
                  : "Active Spot / OB / IFVG"}
            </div>
          </div>

          {/* Invalidation SL */}
          <div className="rounded-lg border border-rm-border bg-rm-canvas p-2.5 space-y-1 min-w-0">
            <div className="text-[10px] font-sans text-rm-muted flex items-center justify-between gap-1">
              <span>{isFa ? "حد ابطال (SL)" : "Invalidation SL"}</span>
              <ShieldCheck className="h-3 w-3 text-rm-crimson shrink-0" />
            </div>
            <div
              dir="ltr"
              className="text-sm font-semibold text-rm-crimson-ink leading-tight text-start whitespace-nowrap"
            >
              {verdict.invalidationText}
            </div>
            <div className="text-[9.5px] font-sans text-rm-subtle leading-snug">
              {isHold
                ? isFa
                  ? "توقف موقت"
                  : "Paused"
                : isFa
                  ? `کلوز کندل ${snapshot.timeframe.toUpperCase()} ${isBuy ? "زیر" : "بالای"}`
                  : `Close ${isBuy ? "below" : "above"} (${snapshot.timeframe.toUpperCase()})`}
            </div>
          </div>
        </div>
      </div>

      {/* 3. 5-Pillar Consensus Strip */}
      <div className="pt-2.5 border-t border-rm-border">
        <div className="flex flex-wrap items-center justify-between gap-1 text-[11px] text-rm-muted pb-2 font-sans">
          <span className="font-semibold text-rm-body flex items-center gap-1.5">
            <Layers className="h-3.5 w-3.5 text-rm-accent" />
            {isFa ? "اجماع وضعیت ارکان پنج‌گانه سیستم:" : "5-Pillar System Consensus Breakdown:"}
          </span>
          <span className="text-[10px] font-mono text-rm-subtle">
            {isFa
              ? "بررسی هم‌زمان تکنیکال، مدل‌های یادگیری عمیق، رویدادهای فاندامنتال و RL"
              : "Multi-layered causal validation"}
          </span>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 font-mono text-[11px]">
          {verdict.pillarsConsensus.map((p) => {
            const badgeColor =
              p.state === "BULLISH"
                ? "border-rm-jade/45 bg-rm-jade/12 text-rm-jade-ink"
                : p.state === "BEARISH"
                  ? "border-rm-crimson/45 bg-rm-crimson/12 text-rm-crimson-ink"
                  : p.state === "WARNING"
                    ? "border-rm-amber/45 bg-rm-amber/12 text-rm-accent-hover"
                    : "border-rm-border bg-rm-elevated text-rm-body";

            return (
              <div
                key={p.id}
                className="rounded border border-rm-border bg-rm-header p-2 space-y-0.5"
              >
                <div className="text-[10px] font-sans text-rm-muted truncate">
                  {isFa ? p.nameFa : p.nameEn}
                </div>
                <div className="flex items-center justify-between">
                  <span className={`px-1.5 py-0.5 rounded text-[10px] font-semibold border ${badgeColor}`}>
                    {isFa ? p.scoreTextFa : p.scoreTextEn}
                  </span>
                </div>
                <div className="text-[9.5px] text-rm-subtle font-sans truncate pt-0.5">
                  {isFa ? p.detailFa : p.detailEn}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* 4. Top Reversal / Invalidation Watch Callout */}
      <div className="mt-2.5 rounded-lg border border-rm-border bg-rm-canvas px-3 py-2 text-xs flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-rm-body">
          <Info className="h-4 w-4 text-rm-accent shrink-0" />
          <span className="font-semibold text-rm-ink">
            {isFa ? "شرط اصلی لغو یا تغییر این تصمیم:" : "Top Reversal / Invalidation Condition:"}
          </span>
          <span className="text-rm-body">
            {isFa ? verdict.topConditionToWatchFa : verdict.topConditionToWatchEn}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[10.5px] font-mono text-rm-muted">
          {!isHold && (
            <span dir="ltr" className="text-rm-accent font-semibold tabular-nums">
              {verdict.targetsText}
            </span>
          )}
          <span className="flex items-center gap-1.5">
            <span>{isFa ? "تریلینگ:" : "Trailing:"}</span>
            <span dir="ltr" className="text-rm-jade font-semibold tabular-nums">
              {isFa ? verdict.trailingStopTextFa : verdict.trailingStopText}
            </span>
          </span>
        </div>
      </div>

      {/* 4.5. Advisory-Only Arena Champion Cross-Check Strip (does not alter deterministic verdict) */}
      {arenaChampion && (
        <div
          data-testid="arena-champion-advisory-badge"
          className="mt-2 rounded-lg border border-rm-accent/30 bg-rm-accent/8 px-3 py-2 text-xs flex flex-wrap items-center justify-between gap-2"
        >
          <div className="flex flex-wrap items-center gap-2 text-rm-ink min-w-0">
            <Sparkles className="h-3.5 w-3.5 text-rm-accent shrink-0" />
            <span className="font-semibold text-rm-accent-hover">
              {isFa
                ? `قهرمان آرنا (نسل #${arenaChampion.generation} · ${arenaChampion.agentNameFa}):`
                : `Arena Champion (Gen #${arenaChampion.generation} · ${arenaChampion.agentName}):`}
            </span>
            {arenaChampion.activePosition ? (
              <span dir="ltr" className="font-mono tabular-nums text-[11px] flex flex-wrap items-center gap-1.5">
                <span
                  className={`font-semibold ${
                    arenaChampion.activePosition.side === "LONG" ? "text-rm-jade-ink" : "text-rm-crimson-ink"
                  }`}
                >
                  {arenaChampion.activePosition.side} {arenaChampion.activePosition.symbol}
                </span>
                <span className="text-rm-muted">
                  @ {arenaChampion.activePosition.entryPrice.toLocaleString("en-US", { maximumFractionDigits: 5 })}
                </span>
                <span
                  className={
                    arenaChampion.activePosition.unrealizedR >= 0 ? "text-rm-jade" : "text-rm-crimson"
                  }
                >
                  {arenaChampion.activePosition.unrealizedR >= 0 ? "+" : ""}
                  {arenaChampion.activePosition.unrealizedR.toFixed(2)}R
                </span>
                <span className="text-rm-subtle">· {arenaChampion.activePosition.leverage}x</span>
              </span>
            ) : (
              <span dir="ltr" className="font-mono text-[11px] text-rm-body">
                {arenaChampion.lastAction ?? "FLAT"}
                {arenaChampion.ruinRiskPct !== null ? ` · Ruin ${arenaChampion.ruinRiskPct.toFixed(0)}%` : ""}
              </span>
            )}
            {arenaChampion.agreesWithVerdict !== null && (
              <span
                className={`rounded border px-1.5 py-0.5 text-[10px] font-semibold ${
                  arenaChampion.agreesWithVerdict
                    ? "border-rm-jade/45 bg-rm-jade/12 text-rm-jade-ink"
                    : "border-rm-amber/45 bg-rm-amber/12 text-rm-accent-hover"
                }`}
              >
                {arenaChampion.agreesWithVerdict
                  ? isFa
                    ? "هم‌جهت (مشورتی)"
                    : "Agrees · Advisory"
                  : isFa
                    ? "خلاف جهت (مشورتی)"
                    : "Diverges · Advisory"}
              </span>
            )}
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {arenaChampion.activePosition && onInspectChampionPosition && (
              <button
                type="button"
                onClick={() => onInspectChampionPosition(arenaChampion.activePosition!)}
                className="rounded border border-rm-accent/45 bg-rm-accent/12 px-2 py-0.5 text-[11px] font-medium text-rm-accent-hover hover:bg-rm-accent/22 transition-colors whitespace-nowrap"
              >
                {isFa ? "نمایش روی چارت" : "Plot on Chart"}
              </button>
            )}
            {onOpenArena && (
              <button
                type="button"
                onClick={onOpenArena}
                className="rounded border border-rm-border bg-rm-surface px-2 py-0.5 text-[11px] font-medium text-rm-body hover:border-rm-accent/50 hover:text-rm-ink transition-colors whitespace-nowrap"
              >
                {isFa ? "ورود به آرنا" : "Open Arena"}
              </button>
            )}
          </div>
        </div>
      )}

      {/* 5. Collapsible Risk/Lot Calculator & Auto Paper Positions Drawer */}
      {riskSettings && onUpdateRiskSettings && paperTrades && paperSummary && onClosePaperTrade && onClearClosedTrades && (
        <ExecutiveToolsDrawer
          lang={lang}
          symbol={snapshot.symbol}
          isHold={isHold}
          recommendedRiskPct={verdict.recommendedRiskPct}
          riskSettings={riskSettings}
          onUpdateRiskSettings={onUpdateRiskSettings}
          riskOutput={riskOutput}
          paperTrades={paperTrades}
          paperSummary={paperSummary}
          onClosePaperTrade={onClosePaperTrade}
          onClearClosedTrades={onClearClosedTrades}
          crossRisk={crossRisk ?? snapshot.multiAssetQuant?.risk ?? null}
        />
      )}
    </section>
  );
};
