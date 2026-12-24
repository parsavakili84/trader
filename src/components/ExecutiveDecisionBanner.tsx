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
          border: "border-emerald-500/40",
          bg: "bg-gradient-to-r from-emerald-950/25 via-[#0F1722] to-[#0D131D]",
          glow: "shadow-[0_0_20px_rgba(16,185,129,0.08)]",
          badgeBg: "bg-emerald-500/20 text-emerald-200 border-emerald-400/60 font-bold",
          badgeSub: "border-emerald-500/40 bg-emerald-500/10 text-emerald-300",
          textColor: "text-emerald-300",
          icon: <TrendingUp className="h-7 w-7 text-emerald-400/90" />,
        }
      : {
          border: "border-emerald-500/60",
          bg: "bg-gradient-to-r from-emerald-950/40 via-[#101923] to-[#0D131D]",
          glow: "shadow-[0_0_25px_rgba(16,185,129,0.15)]",
          badgeBg: "bg-emerald-500 text-slate-950 border-emerald-400 font-extrabold",
          badgeSub: "border-emerald-500/60 bg-emerald-500/20 text-emerald-300",
          textColor: "text-emerald-400",
          icon: <TrendingUp className="h-7 w-7 text-emerald-300" />,
        }
    : isSell
      ? isLean
        ? {
            border: "border-rose-500/40",
            bg: "bg-gradient-to-r from-rose-950/25 via-[#17111A] to-[#0D131D]",
            glow: "shadow-[0_0_20px_rgba(244,63,94,0.08)]",
            badgeBg: "bg-rose-500/20 text-rose-200 border-rose-400/60 font-bold",
            badgeSub: "border-rose-500/40 bg-rose-500/10 text-rose-300",
            textColor: "text-rose-300",
            icon: <TrendingDown className="h-7 w-7 text-rose-400/90" />,
          }
        : {
            border: "border-rose-500/60",
            bg: "bg-gradient-to-r from-rose-950/40 via-[#191118] to-[#0D131D]",
            glow: "shadow-[0_0_25px_rgba(244,63,94,0.15)]",
            badgeBg: "bg-rose-500 text-slate-950 border-rose-400 font-extrabold",
            badgeSub: "border-rose-500/60 bg-rose-500/20 text-rose-300",
            textColor: "text-rose-400",
            icon: <TrendingDown className="h-7 w-7 text-rose-300" />,
          }
      : {
          border: "border-amber-500/50",
          bg: "bg-gradient-to-r from-amber-950/30 via-[#17151D] to-[#0D131D]",
          glow: "shadow-[0_0_25px_rgba(245,158,11,0.12)]",
          badgeBg: "bg-amber-400 text-slate-950 border-amber-300 font-extrabold",
          badgeSub: "border-amber-500/60 bg-amber-500/20 text-amber-300",
          textColor: "text-amber-300",
          icon: <PauseCircle className="h-7 w-7 text-amber-300" />,
        };

  return (
    <section
      data-testid="executive-decision-banner"
      className={`rounded-xl border ${theme.border} ${theme.bg} ${theme.glow} p-4 sm:p-5 text-slate-100 transition-all`}
    >
      {/* 1. Header Label Strip */}
      <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-800/80">
        <div className="flex items-center gap-2">
          <div className="p-1 rounded bg-amber-500/10 border border-amber-500/30">
            <Sparkles className="h-4 w-4 text-amber-400" />
          </div>
          <div>
            <h2 className="text-xs sm:text-sm font-bold tracking-tight text-slate-100 flex flex-wrap items-center gap-1.5">
              <span>
                {isFa
                  ? "نتیجه و تصمیم نهایی سیستم (برآیند کل تحلیل‌ها و مدل‌ها)"
                  : "Executive Decision & Final Multi-Engine Verdict"}
              </span>
              <span dir="ltr" className="font-mono text-amber-300 text-xs font-semibold">
                [{snapshot.symbol} · {snapshot.timeframe.toUpperCase()}]
              </span>
            </h2>
            <p className="text-[10.5px] text-slate-400">
              {isFa
                ? "سنتز نهایی اوردربلاک 1H، اسکنر IFVG، هوش مصنوعی (بر اساس تجربه)، کلان و RL"
                : "Deterministic synthesis: Mirza 1H OB, IFVG V2, Experience-Gated ML/RL & Macro News"}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 font-mono text-xs">
          <span
            data-testid="banner-tehran-clock"
            dir="ltr"
            className="text-[10.5px] text-slate-400 tabular-nums whitespace-nowrap"
          >
            {isFa ? tehranClock.combinedFa : tehranClock.combinedEn}
          </span>
          <span className="hidden sm:inline text-slate-700" aria-hidden="true">|</span>
          <span className="text-[11px] font-sans text-slate-400">
            {isFa ? "همگرایی:" : "Score:"}
          </span>
          <span
            dir="ltr"
            className="rounded bg-slate-800 px-2 py-0.5 text-xs font-bold text-sky-300 border border-slate-700 tabular-nums"
          >
            {verdict.confidenceScore}/100
          </span>
        </div>
      </div>

      {/* 2. Core Decision Showcase */}
      <div className="py-4 grid grid-cols-1 lg:grid-cols-12 gap-4 items-center">
        {/* Decision Action Card */}
        <div className="lg:col-span-5 flex items-start gap-3.5">
          <div className="p-2.5 rounded-lg border border-slate-800 bg-[#0A0E15] shrink-0">
            {theme.icon}
          </div>
          <div className="space-y-1 min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span
                data-testid="executive-action-badge"
                className={`rounded-md px-3 py-1 text-sm sm:text-base tracking-wide border shadow-xs whitespace-nowrap ${theme.badgeBg}`}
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
            <h3 className="text-sm font-semibold text-slate-200 pt-0.5">
              {isFa ? verdict.headlineFa : verdict.headlineEn}
            </h3>
            <p className="text-xs text-slate-300 leading-relaxed pt-0.5">
              {isFa ? verdict.summaryFa : verdict.summaryEn}
            </p>
          </div>
        </div>

        {/* Key Decision Metrics (Action, Sizing, Entry POI, Invalidation SL) */}
        <div className="lg:col-span-7 grid grid-cols-2 sm:grid-cols-[0.9fr_0.85fr_1.4fr_0.9fr] gap-2 font-mono tabular-nums text-xs">
          {/* Operational Action */}
          <div className="rounded-lg border border-slate-800/90 bg-[#0B0F17] p-2.5 space-y-1 min-w-0">
            <div className="text-[10px] font-sans text-slate-400">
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
            <div className="text-[9.5px] font-sans text-slate-500 leading-snug">
              {isHold
                ? isFa
                  ? "فقط در ریسک بیرونی"
                  : "External hazard only"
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
          <div className="rounded-lg border border-slate-800/90 bg-[#0B0F17] p-2.5 space-y-1 min-w-0">
            <div className="text-[10px] font-sans text-slate-400 flex items-center justify-between gap-1">
              <span>{isFa ? "حجم پیشنهادی" : "Position Size"}</span>
              <Sliders className="h-3 w-3 text-sky-400 shrink-0" />
            </div>
            <div dir="ltr" className="text-sm font-bold text-sky-300 text-start whitespace-nowrap">
              {verdict.sizeMultiplier > 0
                ? `${verdict.sizeMultiplier.toFixed(2)}x`
                : isFa
                  ? "0.00x"
                  : "0.00x"}
            </div>
            <div className="text-[9.5px] font-sans text-slate-500 leading-snug">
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
          <div className="rounded-lg border border-slate-800/90 bg-[#0B0F17] p-2.5 space-y-1 min-w-0">
            <div className="text-[10px] font-sans text-slate-400 flex items-center justify-between gap-1">
              <span>{isFa ? "محدوده ورود" : "Entry POI"}</span>
              <Target className="h-3 w-3 text-emerald-400 shrink-0" />
            </div>
            <div
              dir="ltr"
              className="text-[11px] font-semibold text-slate-100 leading-tight whitespace-nowrap text-start"
            >
              {verdict.entryZoneText}
            </div>
            <div className="text-[9.5px] font-sans text-slate-500 leading-snug">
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
          <div className="rounded-lg border border-slate-800/90 bg-[#0B0F17] p-2.5 space-y-1 min-w-0">
            <div className="text-[10px] font-sans text-slate-400 flex items-center justify-between gap-1">
              <span>{isFa ? "حد ابطال (SL)" : "Invalidation SL"}</span>
              <ShieldCheck className="h-3 w-3 text-rose-400 shrink-0" />
            </div>
            <div
              dir="ltr"
              className="text-sm font-semibold text-rose-300 leading-tight text-start whitespace-nowrap"
            >
              {verdict.invalidationText}
            </div>
            <div className="text-[9.5px] font-sans text-slate-500 leading-snug">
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
      <div className="pt-2 border-t border-slate-800/70">
        <div className="flex flex-wrap items-center justify-between gap-1 text-[11px] text-slate-400 pb-1.5 font-sans">
          <span className="font-semibold text-slate-300 flex items-center gap-1.5">
            <Layers className="h-3.5 w-3.5 text-sky-400" />
            {isFa ? "اجماع وضعیت ارکان پنج‌گانه سیستم:" : "5-Pillar System Consensus Breakdown:"}
          </span>
          <span className="text-[10px] font-mono text-slate-500">
            {isFa
              ? "بررسی هم‌زمان تکنیکال، مدل‌های یادگیری عمیق، رویدادهای فاندامنتال و RL"
              : "Multi-layered causal validation"}
          </span>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 font-mono text-[11px]">
          {verdict.pillarsConsensus.map((p) => {
            const badgeColor =
              p.state === "BULLISH"
                ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-300"
                : p.state === "BEARISH"
                  ? "border-rose-500/40 bg-rose-500/10 text-rose-300"
                  : p.state === "WARNING"
                    ? "border-amber-500/40 bg-amber-500/10 text-amber-200"
                    : "border-slate-800 bg-slate-900/60 text-slate-300";

            return (
              <div
                key={p.id}
                className="rounded border border-slate-800 bg-[#0D131D] p-2 space-y-0.5"
              >
                <div className="text-[10px] font-sans text-slate-400 truncate">
                  {isFa ? p.nameFa : p.nameEn}
                </div>
                <div className="flex items-center justify-between">
                  <span className={`px-1.5 py-0.5 rounded text-[10px] font-semibold border ${badgeColor}`}>
                    {isFa ? p.scoreTextFa : p.scoreTextEn}
                  </span>
                </div>
                <div className="text-[9.5px] text-slate-500 font-sans truncate pt-0.5">
                  {isFa ? p.detailFa : p.detailEn}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* 4. Top Reversal / Invalidation Watch Callout */}
      <div className="mt-2.5 rounded-lg border border-slate-800/80 bg-slate-950/60 px-3 py-2 text-xs flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-slate-300">
          <Info className="h-4 w-4 text-sky-400 shrink-0" />
          <span className="font-semibold text-slate-200">
            {isFa ? "شرط اصلی لغو یا تغییر این تصمیم:" : "Top Reversal / Invalidation Condition:"}
          </span>
          <span className="text-slate-300">
            {isFa ? verdict.topConditionToWatchFa : verdict.topConditionToWatchEn}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[10.5px] font-mono text-slate-400">
          {!isHold && (
            <span dir="ltr" className="text-sky-300 font-semibold tabular-nums">
              {verdict.targetsText}
            </span>
          )}
          <span className="flex items-center gap-1.5">
            <span>{isFa ? "تریلینگ:" : "Trailing:"}</span>
            <span dir="ltr" className="text-emerald-300 font-semibold tabular-nums">
              {isFa ? verdict.trailingStopTextFa : verdict.trailingStopText}
            </span>
          </span>
        </div>
      </div>

      {/* 4.5. Advisory-Only Arena Champion Cross-Check Strip (does not alter deterministic verdict) */}
      {arenaChampion && (
        <div
          data-testid="arena-champion-advisory-badge"
          className="mt-2 rounded-lg border border-sky-500/25 bg-sky-950/15 px-3 py-2 text-xs flex flex-wrap items-center justify-between gap-2"
        >
          <div className="flex flex-wrap items-center gap-2 text-slate-200 min-w-0">
            <Sparkles className="h-3.5 w-3.5 text-sky-400 shrink-0" />
            <span className="font-semibold text-sky-200">
              {isFa
                ? `قهرمان آرنا (نسل #${arenaChampion.generation} · ${arenaChampion.agentNameFa}):`
                : `Arena Champion (Gen #${arenaChampion.generation} · ${arenaChampion.agentName}):`}
            </span>
            {arenaChampion.activePosition ? (
              <span dir="ltr" className="font-mono tabular-nums text-[11px] flex flex-wrap items-center gap-1.5">
                <span
                  className={`font-semibold ${
                    arenaChampion.activePosition.side === "LONG" ? "text-emerald-300" : "text-rose-300"
                  }`}
                >
                  {arenaChampion.activePosition.side} {arenaChampion.activePosition.symbol}
                </span>
                <span className="text-slate-400">
                  @ {arenaChampion.activePosition.entryPrice.toLocaleString("en-US", { maximumFractionDigits: 5 })}
                </span>
                <span
                  className={
                    arenaChampion.activePosition.unrealizedR >= 0 ? "text-emerald-400" : "text-rose-400"
                  }
                >
                  {arenaChampion.activePosition.unrealizedR >= 0 ? "+" : ""}
                  {arenaChampion.activePosition.unrealizedR.toFixed(2)}R
                </span>
                <span className="text-slate-500">· {arenaChampion.activePosition.leverage}x</span>
              </span>
            ) : (
              <span dir="ltr" className="font-mono text-[11px] text-slate-300">
                {arenaChampion.lastAction ?? "FLAT"}
                {arenaChampion.ruinRiskPct !== null ? ` · Ruin ${arenaChampion.ruinRiskPct.toFixed(0)}%` : ""}
              </span>
            )}
            {arenaChampion.agreesWithVerdict !== null && (
              <span
                className={`rounded border px-1.5 py-0.5 text-[10px] font-semibold ${
                  arenaChampion.agreesWithVerdict
                    ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-300"
                    : "border-amber-500/40 bg-amber-500/10 text-amber-200"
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
                className="rounded border border-sky-500/40 bg-sky-500/10 px-2 py-0.5 text-[11px] font-medium text-sky-200 hover:bg-sky-500/20 transition-colors whitespace-nowrap"
              >
                {isFa ? "نمایش روی چارت" : "Plot on Chart"}
              </button>
            )}
            {onOpenArena && (
              <button
                type="button"
                onClick={onOpenArena}
                className="rounded border border-slate-700 bg-[#0D131D] px-2 py-0.5 text-[11px] font-medium text-slate-300 hover:border-slate-500 hover:text-white transition-colors whitespace-nowrap"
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
