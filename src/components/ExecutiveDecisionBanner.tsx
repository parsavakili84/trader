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
          border: "border-[#2F9E7F]/40",
          bg: "bg-gradient-to-r from-[#1A2923] via-[#1B1917] to-[#1A1816]",
          glow: "",
          badgeBg: "bg-[#2F9E7F]/20 text-[#8AE0C5] border-[#2F9E7F]/60 font-bold",
          badgeSub: "border-[#2F9E7F]/40 bg-[#2F9E7F]/10 text-[#66D1B0]",
          textColor: "text-[#4CC3A1]",
          icon: <TrendingUp className="h-7 w-7 text-[#2F9E7F]" />,
        }
      : {
          border: "border-[#2F9E7F]/65",
          bg: "bg-gradient-to-r from-[#192F27] via-[#1B1A17] to-[#1A1816]",
          glow: "",
          badgeBg: "bg-[#2F9E7F] text-[#0F1714] border-[#4CC3A1] font-extrabold",
          badgeSub: "border-[#2F9E7F]/60 bg-[#2F9E7F]/20 text-[#66D1B0]",
          textColor: "text-[#2F9E7F]",
          icon: <TrendingUp className="h-7 w-7 text-[#4CC3A1]" />,
        }
    : isSell
      ? isLean
        ? {
            border: "border-[#C85A4E]/45",
            bg: "bg-gradient-to-r from-[#291A18] via-[#1C1917] to-[#1A1816]",
            glow: "",
            badgeBg: "bg-[#C85A4E]/20 text-[#F2B1A9] border-[#C85A4E]/60 font-bold",
            badgeSub: "border-[#C85A4E]/40 bg-[#C85A4E]/10 text-[#E68A80]",
            textColor: "text-[#E07A6E]",
            icon: <TrendingDown className="h-7 w-7 text-[#C85A4E]" />,
          }
        : {
            border: "border-[#C85A4E]/65",
            bg: "bg-gradient-to-r from-[#311A17] via-[#1D1917] to-[#1A1816]",
            glow: "",
            badgeBg: "bg-[#C85A4E] text-[#140E0D] border-[#E07A6E] font-extrabold",
            badgeSub: "border-[#C85A4E]/60 bg-[#C85A4E]/20 text-[#E68A80]",
            textColor: "text-[#E07A6E]",
            icon: <TrendingDown className="h-7 w-7 text-[#E07A6E]" />,
          }
      : {
          border: "border-[#D4A44A]/45",
          bg: "bg-gradient-to-r from-[#262016] via-[#1C1A17] to-[#1A1816]",
          glow: "",
          badgeBg: "bg-[#D4A44A] text-[#141210] border-[#E2B862] font-extrabold",
          badgeSub: "border-[#D4A44A]/50 bg-[#D4A44A]/15 text-[#E2B862]",
          textColor: "text-[#E2B862]",
          icon: <PauseCircle className="h-7 w-7 text-[#D4A44A]" />,
        };

  return (
    <section
      data-testid="executive-decision-banner"
      className={`rounded-xl border ${theme.border} ${theme.bg} p-4 sm:p-5 text-[#F2ECE1] transition-colors`}
    >
      {/* 1. Header Label Strip */}
      <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-[#2F2A24]">
        <div className="flex items-center gap-2.5">
          <div className="p-1.5 rounded bg-[#D4A44A]/12 border border-[#D4A44A]/35">
            <Sparkles className="h-4 w-4 text-[#D4A44A]" />
          </div>
          <div>
            <h2 className="font-display text-base sm:text-lg text-[#F2ECE1] flex flex-wrap items-center gap-2">
              <span>
                {isFa
                  ? "نتیجه و تصمیم نهایی سیستم"
                  : "Executive Decision & Multi-Engine Verdict"}
              </span>
              <span dir="ltr" className="font-mono text-[#D4A44A] text-xs font-semibold">
                [{snapshot.symbol} · {snapshot.timeframe.toUpperCase()}]
              </span>
            </h2>
            <p className="text-[11px] text-[#A69B8A]">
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
            className="text-[10.5px] text-[#A69B8A] tabular-nums whitespace-nowrap"
          >
            {isFa ? tehranClock.combinedFa : tehranClock.combinedEn}
          </span>
          <span className="hidden sm:inline text-[#4D453B]" aria-hidden="true">|</span>
          <span className="text-[11px] font-sans text-[#A69B8A]">
            {isFa ? "همگرایی:" : "Score:"}
          </span>
          <span
            dir="ltr"
            className="rounded bg-[#221F1C] px-2 py-0.5 text-xs font-bold text-[#D4A44A] border border-[#2F2A24] tabular-nums"
          >
            {verdict.confidenceScore}/100
          </span>
        </div>
      </div>

      {/* 2. Core Decision Showcase */}
      <div className="py-4 grid grid-cols-1 lg:grid-cols-12 gap-4 items-center">
        {/* Decision Action Card */}
        <div className="lg:col-span-5 flex items-start gap-3.5">
          <div className="p-2.5 rounded-lg border border-[#2F2A24] bg-[#121110] shrink-0">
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
            <h3 className="text-sm font-semibold text-[#F2ECE1] pt-0.5">
              {isFa ? verdict.headlineFa : verdict.headlineEn}
            </h3>
            <p className="text-xs text-[#D6CCBD] leading-relaxed pt-0.5">
              {isFa ? verdict.summaryFa : verdict.summaryEn}
            </p>
          </div>
        </div>

        {/* Key Decision Metrics (Action, Sizing, Entry POI, Invalidation SL) */}
        <div className="lg:col-span-7 grid grid-cols-2 sm:grid-cols-[0.9fr_0.85fr_1.4fr_0.9fr] gap-2 font-mono tabular-nums text-xs">
          {/* Operational Action */}
          <div className="rounded-lg border border-[#2F2A24] bg-[#121110] p-2.5 space-y-1 min-w-0">
            <div className="text-[10px] font-sans text-[#A69B8A]">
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
            <div className="text-[9.5px] font-sans text-[#847A6C] leading-snug">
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
          <div className="rounded-lg border border-[#2F2A24] bg-[#121110] p-2.5 space-y-1 min-w-0">
            <div className="text-[10px] font-sans text-[#A69B8A] flex items-center justify-between gap-1">
              <span>{isFa ? "حجم پیشنهادی" : "Position Size"}</span>
              <Sliders className="h-3 w-3 text-[#D4A44A] shrink-0" />
            </div>
            <div dir="ltr" className="text-sm font-bold text-[#D4A44A] text-start whitespace-nowrap">
              {verdict.sizeMultiplier > 0
                ? `${verdict.sizeMultiplier.toFixed(2)}x`
                : "0.00x"}
            </div>
            <div className="text-[9.5px] font-sans text-[#847A6C] leading-snug">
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
          <div className="rounded-lg border border-[#2F2A24] bg-[#121110] p-2.5 space-y-1 min-w-0">
            <div className="text-[10px] font-sans text-[#A69B8A] flex items-center justify-between gap-1">
              <span>{isFa ? "محدوده ورود" : "Entry POI"}</span>
              <Target className="h-3 w-3 text-[#2F9E7F] shrink-0" />
            </div>
            <div
              dir="ltr"
              className="text-[11px] font-semibold text-[#F2ECE1] leading-tight whitespace-nowrap text-start"
            >
              {verdict.entryZoneText}
            </div>
            <div className="text-[9.5px] font-sans text-[#847A6C] leading-snug">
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
          <div className="rounded-lg border border-[#2F2A24] bg-[#121110] p-2.5 space-y-1 min-w-0">
            <div className="text-[10px] font-sans text-[#A69B8A] flex items-center justify-between gap-1">
              <span>{isFa ? "حد ابطال (SL)" : "Invalidation SL"}</span>
              <ShieldCheck className="h-3 w-3 text-[#C85A4E] shrink-0" />
            </div>
            <div
              dir="ltr"
              className="text-sm font-semibold text-[#E07A6E] leading-tight text-start whitespace-nowrap"
            >
              {verdict.invalidationText}
            </div>
            <div className="text-[9.5px] font-sans text-[#847A6C] leading-snug">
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
      <div className="pt-2.5 border-t border-[#2F2A24]">
        <div className="flex flex-wrap items-center justify-between gap-1 text-[11px] text-[#A69B8A] pb-2 font-sans">
          <span className="font-semibold text-[#D6CCBD] flex items-center gap-1.5">
            <Layers className="h-3.5 w-3.5 text-[#D4A44A]" />
            {isFa ? "اجماع وضعیت ارکان پنج‌گانه سیستم:" : "5-Pillar System Consensus Breakdown:"}
          </span>
          <span className="text-[10px] font-mono text-[#847A6C]">
            {isFa
              ? "بررسی هم‌زمان تکنیکال، مدل‌های یادگیری عمیق، رویدادهای فاندامنتال و RL"
              : "Multi-layered causal validation"}
          </span>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 font-mono text-[11px]">
          {verdict.pillarsConsensus.map((p) => {
            const badgeColor =
              p.state === "BULLISH"
                ? "border-[#2F9E7F]/45 bg-[#2F9E7F]/12 text-[#66D1B0]"
                : p.state === "BEARISH"
                  ? "border-[#C85A4E]/45 bg-[#C85A4E]/12 text-[#E68A80]"
                  : p.state === "WARNING"
                    ? "border-[#D18A3B]/45 bg-[#D18A3B]/12 text-[#E2B862]"
                    : "border-[#2F2A24] bg-[#221F1C] text-[#D6CCBD]";

            return (
              <div
                key={p.id}
                className="rounded border border-[#2F2A24] bg-[#141210] p-2 space-y-0.5"
              >
                <div className="text-[10px] font-sans text-[#A69B8A] truncate">
                  {isFa ? p.nameFa : p.nameEn}
                </div>
                <div className="flex items-center justify-between">
                  <span className={`px-1.5 py-0.5 rounded text-[10px] font-semibold border ${badgeColor}`}>
                    {isFa ? p.scoreTextFa : p.scoreTextEn}
                  </span>
                </div>
                <div className="text-[9.5px] text-[#847A6C] font-sans truncate pt-0.5">
                  {isFa ? p.detailFa : p.detailEn}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* 4. Top Reversal / Invalidation Watch Callout */}
      <div className="mt-2.5 rounded-lg border border-[#2F2A24] bg-[#121110] px-3 py-2 text-xs flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-[#D6CCBD]">
          <Info className="h-4 w-4 text-[#D4A44A] shrink-0" />
          <span className="font-semibold text-[#F2ECE1]">
            {isFa ? "شرط اصلی لغو یا تغییر این تصمیم:" : "Top Reversal / Invalidation Condition:"}
          </span>
          <span className="text-[#D6CCBD]">
            {isFa ? verdict.topConditionToWatchFa : verdict.topConditionToWatchEn}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[10.5px] font-mono text-[#A69B8A]">
          {!isHold && (
            <span dir="ltr" className="text-[#D4A44A] font-semibold tabular-nums">
              {verdict.targetsText}
            </span>
          )}
          <span className="flex items-center gap-1.5">
            <span>{isFa ? "تریلینگ:" : "Trailing:"}</span>
            <span dir="ltr" className="text-[#2F9E7F] font-semibold tabular-nums">
              {isFa ? verdict.trailingStopTextFa : verdict.trailingStopText}
            </span>
          </span>
        </div>
      </div>

      {/* 4.5. Advisory-Only Arena Champion Cross-Check Strip (does not alter deterministic verdict) */}
      {arenaChampion && (
        <div
          data-testid="arena-champion-advisory-badge"
          className="mt-2 rounded-lg border border-[#D4A44A]/30 bg-[#D4A44A]/8 px-3 py-2 text-xs flex flex-wrap items-center justify-between gap-2"
        >
          <div className="flex flex-wrap items-center gap-2 text-[#F2ECE1] min-w-0">
            <Sparkles className="h-3.5 w-3.5 text-[#D4A44A] shrink-0" />
            <span className="font-semibold text-[#E2B862]">
              {isFa
                ? `قهرمان آرنا (نسل #${arenaChampion.generation} · ${arenaChampion.agentNameFa}):`
                : `Arena Champion (Gen #${arenaChampion.generation} · ${arenaChampion.agentName}):`}
            </span>
            {arenaChampion.activePosition ? (
              <span dir="ltr" className="font-mono tabular-nums text-[11px] flex flex-wrap items-center gap-1.5">
                <span
                  className={`font-semibold ${
                    arenaChampion.activePosition.side === "LONG" ? "text-[#4CC3A1]" : "text-[#E07A6E]"
                  }`}
                >
                  {arenaChampion.activePosition.side} {arenaChampion.activePosition.symbol}
                </span>
                <span className="text-[#A69B8A]">
                  @ {arenaChampion.activePosition.entryPrice.toLocaleString("en-US", { maximumFractionDigits: 5 })}
                </span>
                <span
                  className={
                    arenaChampion.activePosition.unrealizedR >= 0 ? "text-[#2F9E7F]" : "text-[#C85A4E]"
                  }
                >
                  {arenaChampion.activePosition.unrealizedR >= 0 ? "+" : ""}
                  {arenaChampion.activePosition.unrealizedR.toFixed(2)}R
                </span>
                <span className="text-[#847A6C]">· {arenaChampion.activePosition.leverage}x</span>
              </span>
            ) : (
              <span dir="ltr" className="font-mono text-[11px] text-[#D6CCBD]">
                {arenaChampion.lastAction ?? "FLAT"}
                {arenaChampion.ruinRiskPct !== null ? ` · Ruin ${arenaChampion.ruinRiskPct.toFixed(0)}%` : ""}
              </span>
            )}
            {arenaChampion.agreesWithVerdict !== null && (
              <span
                className={`rounded border px-1.5 py-0.5 text-[10px] font-semibold ${
                  arenaChampion.agreesWithVerdict
                    ? "border-[#2F9E7F]/45 bg-[#2F9E7F]/12 text-[#66D1B0]"
                    : "border-[#D18A3B]/45 bg-[#D18A3B]/12 text-[#E2B862]"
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
                className="rounded border border-[#D4A44A]/45 bg-[#D4A44A]/12 px-2 py-0.5 text-[11px] font-medium text-[#E2B862] hover:bg-[#D4A44A]/22 transition-colors whitespace-nowrap"
              >
                {isFa ? "نمایش روی چارت" : "Plot on Chart"}
              </button>
            )}
            {onOpenArena && (
              <button
                type="button"
                onClick={onOpenArena}
                className="rounded border border-[#2F2A24] bg-[#1A1816] px-2 py-0.5 text-[11px] font-medium text-[#D6CCBD] hover:border-[#D4A44A]/50 hover:text-[#F2ECE1] transition-colors whitespace-nowrap"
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
