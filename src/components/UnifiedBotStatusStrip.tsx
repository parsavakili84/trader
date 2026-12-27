import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  AlertTriangle,
  Bot,
  Crosshair,
  Layers,
  Pause,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
  Trophy,
} from "lucide-react";
import type { AatStatusPayload } from "../aat/types";
import type { ArenaStatePayload } from "../quant/arenaTypes";
import type { FvgStateDto } from "../lib/fvgApi";
import type { MirzaBotLiveSummary } from "./MirzaBotView";
import {
  DEFAULT_PORTFOLIO_RISK_GUARD_CONFIG,
  PORTFOLIO_RISK_GUARD_KEY,
  computeFvgDailyDrawdownPct,
  computePortfolioRiskSnapshot,
  sanitizePortfolioRiskGuardConfig,
  type PortfolioRiskGuardConfig,
  type UnifiedPositionItem,
} from "../quant/portfolioRiskGuard";

interface UnifiedBotStatusStripProps {
  aatStatus: AatStatusPayload | null;
  arenaState: ArenaStatePayload | null;
  fvgState: FvgStateDto | null;
  mirzaSummary?: MirzaBotLiveSummary | null;
  lang: "en" | "fa";
  onNavigate: (tab: "aat" | "arena" | "fvg" | "mirza") => void;
  onOpenAnalytics?: () => void;
  onPauseFvgAll?: () => void;
}

function loadGuardConfig(): PortfolioRiskGuardConfig {
  if (typeof window === "undefined") return { ...DEFAULT_PORTFOLIO_RISK_GUARD_CONFIG };
  try {
    const raw = window.localStorage.getItem(PORTFOLIO_RISK_GUARD_KEY);
    return raw
      ? sanitizePortfolioRiskGuardConfig(JSON.parse(raw) as Partial<PortfolioRiskGuardConfig>)
      : { ...DEFAULT_PORTFOLIO_RISK_GUARD_CONFIG };
  } catch {
    return { ...DEFAULT_PORTFOLIO_RISK_GUARD_CONFIG };
  }
}

function fmtUsd(v: number): string {
  const sign = v < 0 ? "-" : v > 0 ? "+" : "";
  return `${sign}$${Math.abs(v).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export const UnifiedBotStatusStrip: React.FC<UnifiedBotStatusStripProps> = ({
  aatStatus,
  arenaState,
  fvgState,
  mirzaSummary,
  lang,
  onNavigate,
  onOpenAnalytics,
  onPauseFvgAll,
}) => {
  const isFa = lang === "fa";
  const [guardConfig, setGuardConfig] = useState<PortfolioRiskGuardConfig>(() => loadGuardConfig());
  const [showControls, setShowControls] = useState(false);
  const [resetDateUtc, setResetDateUtc] = useState<string | null>(null);
  const autoPausedDateRef = useRef<string | null>(null);

  const todayUtc = new Date().toISOString().slice(0, 10);
  const manualOverrideReset = resetDateUtc === todayUtc;

  useEffect(() => {
    try {
      window.localStorage.setItem(PORTFOLIO_RISK_GUARD_KEY, JSON.stringify(guardConfig));
    } catch {
      // ignore storage errors
    }
  }, [guardConfig]);

  const champion = useMemo(() => {
    if (!arenaState || arenaState.agents.length === 0) return null;
    return arenaState.agents.find((a) => a.id === arenaState.championId) ?? arenaState.agents[0];
  }, [arenaState]);

  const aggregated = useMemo(() => {
    const positions: UnifiedPositionItem[] = [];

    // 1. AAT Bot open positions (spot long-only)
    if (aatStatus?.positions) {
      for (const p of aatStatus.positions) {
        positions.push({
          source: "AAT",
          symbol: p.symbol,
          side: "LONG",
          notionalOrRiskUsd: Math.abs(p.marketValueUsd || p.costBasisUsd || 0),
          unrealizedPnlUsd: p.unrealizedPnlUsd || 0,
        });
      }
    }

    // 2. Arena Champion open positions
    if (champion?.openPositions) {
      for (const p of champion.openPositions) {
        positions.push({
          source: "ARENA",
          symbol: p.symbol,
          side: p.side === "SHORT" ? "SHORT" : "LONG",
          notionalOrRiskUsd: Math.abs(p.riskUsd || p.marginUsd || 0),
          unrealizedPnlUsd: p.unrealizedPnlUsd || 0,
        });
      }
    }

    // 3. 24/7 FVG Bot open paper trades
    const fvgOpenTrades = (fvgState?.paperTrades ?? []).filter(
      (t) => t.status === "OPEN" || t.status === "HIT_TP1_OPEN"
    );
    for (const t of fvgOpenTrades) {
      positions.push({
        source: "FVG",
        symbol: t.symbol,
        side: t.side === "SHORT" ? "SHORT" : "LONG",
        notionalOrRiskUsd: Math.abs(t.riskUsd || 0),
        unrealizedPnlUsd: (Number.isFinite(t.unrealizedR) ? t.unrealizedR : 0) * Math.max(0, t.riskUsd || 0),
      });
    }

    // 4. Mirza 1H OB Bot open paper trades
    if (mirzaSummary?.openTrades) {
      for (const t of mirzaSummary.openTrades) {
        positions.push({
          source: "MIRZA",
          symbol: t.symbol,
          side: t.side === "SHORT" ? "SHORT" : "LONG",
          notionalOrRiskUsd: Math.abs(t.riskUsd || 0),
          unrealizedPnlUsd: (Number.isFinite(t.unrealizedR) ? t.unrealizedR : 0) * Math.max(0, t.riskUsd || 0),
        });
      }
    }

    const aatEq = aatStatus?.account?.totalEquityUsd ?? 0;
    const aatDailyPnl = aatStatus?.account
      ? aatStatus.account.totalEquityUsd - (aatStatus.account.dailyStartEquityUsd || aatStatus.account.totalEquityUsd)
      : 0;
    const aatOpenCount = aatStatus?.positions?.length ?? 0;

    const arenaEq = champion?.equityUsd ?? 0;
    const arenaUnrealized = champion?.unrealizedPnlUsd ?? 0;
    const arenaOpenCount = champion?.openPositions?.length ?? 0;

    const fvgBal = fvgState?.config?.accountBalanceUsd ?? 10_000;
    const fvgDay = fvgState
      ? computeFvgDailyDrawdownPct(fvgState.paperTrades ?? [], fvgBal)
      : { dailyPnlUsd: 0, dailyDrawdownPct: 0 };

    const mirzaBal = mirzaSummary?.accountBalanceUsd ?? 0;
    const mirzaDailyPnl = mirzaSummary?.dailyPnlUsd ?? 0;

    const totalEqRef =
      (aatEq > 0 ? aatEq : 0) +
      (arenaEq > 0 ? arenaEq : 0) +
      (fvgState ? fvgBal : 0) +
      (mirzaBal > 0 ? mirzaBal : 0);

    const dailyRealized = aatDailyPnl + fvgDay.dailyPnlUsd + mirzaDailyPnl;
    const dailyUnrealized = arenaUnrealized;

    const risk = computePortfolioRiskSnapshot({
      positions,
      totalEquityRefUsd: totalEqRef > 0 ? totalEqRef : 10_000,
      dailyRealizedPnlUsd: dailyRealized,
      dailyUnrealizedPnlUsd: dailyUnrealized,
      config: guardConfig,
      manualOverrideReset,
    });

    return {
      aatOpenCount,
      arenaOpenCount,
      fvgOpenCount: fvgOpenTrades.length,
      fvgDay,
      mirzaOpenCount: mirzaSummary?.openCount ?? 0,
      mirzaDailyPnl,
      risk,
    };
  }, [aatStatus, champion, fvgState, mirzaSummary, guardConfig, manualOverrideReset]);

  const { risk } = aggregated;

  // Auto-pause FVG auto-trading once per UTC day if circuit breaker trips
  useEffect(() => {
    if (
      risk.breakerState === "TRIPPED" &&
      guardConfig.autoPauseOnTrip &&
      fvgState?.config?.autoPaperTrade &&
      autoPausedDateRef.current !== todayUtc
    ) {
      autoPausedDateRef.current = todayUtc;
      onPauseFvgAll?.();
    }
  }, [risk.breakerState, guardConfig.autoPauseOnTrip, fvgState?.config?.autoPaperTrade, todayUtc, onPauseFvgAll]);

  const ddFillPct = Math.min(100, (risk.dailyDrawdownPct / Math.max(0.5, risk.dailyLossLimitPct)) * 100);

  const breakerBadge =
    risk.breakerState === "TRIPPED"
      ? {
          icon: ShieldAlert,
          cls: "border-rm-crimson/50 bg-rm-crimson/15 text-rm-crimson",
          label: isFa ? "مدارشکن فعال (توقف)" : "BREAKER TRIPPED",
        }
      : risk.breakerState === "CAUTION"
        ? {
            icon: AlertTriangle,
            cls: "border-rm-amber/50 bg-rm-amber/15 text-rm-amber-ink",
            label: isFa ? "هشدار افت روزانه" : "DD CAUTION",
          }
        : {
            icon: ShieldCheck,
            cls: "border-rm-jade/40 bg-rm-jade/12 text-rm-jade",
            label: isFa ? "محافظ ریسک آماده" : "GUARD ARMED",
          };
  const BreakerIcon = breakerBadge.icon;

  return (
    <section
      data-testid="unified-bot-status-strip"
      className={`rounded-lg border p-3.5 space-y-3 bg-rm-surface ${
        risk.breakerState === "TRIPPED"
          ? "border-rm-crimson/55"
          : risk.hasCorrelationWarning
            ? "border-rm-amber/50"
            : "border-rm-border"
      }`}
    >
      {/* Header Row */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <Activity className="h-4 w-4 text-rm-accent shrink-0" />
          <h3 className="text-xs font-semibold text-rm-ink">
            {isFa
              ? "نمای یکپارچه ربات‌ها و سپر ریسک سبد"
              : "Unified Bot Status & Portfolio Risk Guard"}
          </h3>
          <span
            data-testid="portfolio-breaker-badge"
            className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[10px] font-mono font-semibold ${breakerBadge.cls}`}
          >
            <BreakerIcon className="h-3 w-3" />
            {breakerBadge.label}
          </span>
          {risk.hasCorrelationWarning && risk.correlatedWarningBucket && (
            <span
              data-testid="correlation-warning-badge"
              className="inline-flex items-center gap-1 rounded border border-rm-amber/50 bg-rm-amber/15 px-1.5 py-0.5 text-[10px] font-mono font-semibold text-rm-amber-ink"
            >
              <AlertTriangle className="h-3 w-3" />
              {isFa
                ? `تراکم همبستگی: ${risk.correlatedWarningBucket}`
                : `CORR STACK: ${risk.correlatedWarningBucket}`}
            </span>
          )}
        </div>

        <div className="flex items-center gap-2 text-[11px]">
          <span dir="ltr" className="font-mono text-rm-muted tabular-nums">
            {risk.totalOpenPositions} {isFa ? "موقعیت باز" : "open"} ·{" "}
            <strong className={risk.dailyPnlUsd >= 0 ? "text-rm-jade" : "text-rm-crimson"}>
              {fmtUsd(risk.dailyPnlUsd)}
            </strong>{" "}
            {isFa ? "امروز" : "UTC day"}
          </span>
          {risk.breakerState === "TRIPPED" && (
            <button
              type="button"
              onClick={() => setResetDateUtc(todayUtc)}
              className="inline-flex items-center gap-1 rounded border border-rm-border bg-rm-header px-2 py-0.5 text-[10.5px] font-medium text-rm-ink hover:border-rm-accent"
            >
              <RotateCcw className="h-3 w-3" />
              {isFa ? "بازنشانی امروز" : "Reset Today"}
            </button>
          )}
          <button
            type="button"
            onClick={() => setShowControls((v) => !v)}
            aria-label="Toggle risk guard settings"
            className={`inline-flex items-center gap-1 rounded border px-2 py-0.5 text-[10.5px] transition-colors ${
              showControls
                ? "border-rm-accent bg-rm-accent/15 text-rm-accent-hover"
                : "border-rm-border bg-rm-header text-rm-muted hover:text-rm-ink"
            }`}
          >
            <SlidersHorizontal className="h-3 w-3" />
            {isFa ? "تنظیم سقف" : "Limits"}
          </button>
          {onOpenAnalytics && (
            <button
              type="button"
              onClick={onOpenAnalytics}
              data-testid="open-cross-bot-analytics-btn"
              className="inline-flex items-center gap-1 rounded border border-rm-accent/40 bg-rm-accent/12 px-2 py-0.5 text-[10.5px] font-medium text-rm-accent-hover hover:bg-rm-accent/20"
            >
              <Activity className="h-3 w-3" />
              {isFa ? "مقایسه ربات‌ها" : "Compare Bots"}
            </button>
          )}
        </div>
      </div>

      {/* Tripped / Caution Notice */}
      {(risk.breakerReasonEn || risk.breakerReasonFa) && (
        <div
          className={`flex flex-wrap items-center justify-between gap-2 rounded-md border px-3 py-1.5 text-[11px] ${
            risk.breakerState === "TRIPPED"
              ? "border-rm-crimson/40 bg-rm-crimson/10 text-rm-crimson-ink"
              : "border-rm-amber/40 bg-rm-amber/10 text-rm-amber-ink"
          }`}
        >
          <span>{isFa ? risk.breakerReasonFa : risk.breakerReasonEn}</span>
          {fvgState?.config?.autoPaperTrade && onPauseFvgAll && (
            <button
              type="button"
              onClick={onPauseFvgAll}
              className="inline-flex items-center gap-1 rounded border border-current/40 px-2 py-0.5 font-medium hover:opacity-85"
            >
              <Pause className="h-3 w-3" />
              {isFa ? "توقف خودکار FVG" : "Pause FVG Auto"}
            </button>
          )}
        </div>
      )}

      {/* Optional Inline Risk Guard Limits Editor */}
      {showControls && (
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 rounded-md border border-rm-accent/30 bg-rm-canvas p-2.5 text-[11px]">
          <label className="space-y-1">
            <span className="text-rm-muted block">
              {isFa ? "سقف افت روزانه (٪)" : "Daily Drawdown Limit (%)"}
            </span>
            <input
              type="number"
              min={0.5}
              max={15}
              step={0.5}
              value={guardConfig.dailyLossLimitPct}
              onChange={(e) =>
                setGuardConfig((prev) =>
                  sanitizePortfolioRiskGuardConfig({ ...prev, dailyLossLimitPct: Number(e.target.value) })
                )
              }
              className="w-full rounded border border-rm-border bg-rm-surface px-2 py-1 font-mono text-rm-ink"
            />
          </label>
          <label className="space-y-1">
            <span className="text-rm-muted block">
              {isFa ? "سقف موقعیت هم‌جهت در گروه" : "Max Same-Side / Bucket"}
            </span>
            <input
              type="number"
              min={2}
              max={12}
              step={1}
              value={guardConfig.maxCorrelatedPositions}
              onChange={(e) =>
                setGuardConfig((prev) =>
                  sanitizePortfolioRiskGuardConfig({ ...prev, maxCorrelatedPositions: Number(e.target.value) })
                )
              }
              className="w-full rounded border border-rm-border bg-rm-surface px-2 py-1 font-mono text-rm-ink"
            />
          </label>
          <label className="flex items-center gap-2 pt-4 cursor-pointer">
            <input
              type="checkbox"
              checked={guardConfig.autoPauseOnTrip}
              onChange={(e) =>
                setGuardConfig((prev) =>
                  sanitizePortfolioRiskGuardConfig({ ...prev, autoPauseOnTrip: e.target.checked })
                )
              }
              className="accent-rm-accent"
            />
            <span className="text-rm-body">
              {isFa ? "توقف خودکار در عبور از سقف" : "Auto-pause on limit trip"}
            </span>
          </label>
        </div>
      )}

      {/* 4 Clickable Live Bot Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-2.5">
        {/* Card 1: AAT Bot */}
        <button
          type="button"
          onClick={() => onNavigate("aat")}
          className="text-start rounded-md border border-rm-border bg-rm-header px-3 py-2.5 hover:border-rm-accent/60 transition-colors space-y-1"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-rm-ink">
              <Bot className="h-3.5 w-3.5 text-rm-accent" />
              {isFa ? "ربات معامله‌گر خودکار (AAT)" : "AAT Autonomous Bot"}
            </span>
            <span
              className={`rounded px-1.5 py-0.5 text-[9.5px] font-mono font-semibold ${
                !aatStatus
                  ? "bg-rm-surface text-rm-subtle"
                  : aatStatus.account.killSwitchTriggered
                    ? "bg-rm-crimson/15 text-rm-crimson"
                    : aatStatus.agentPaused
                      ? "bg-rm-amber/15 text-rm-amber-ink"
                      : "bg-rm-jade/15 text-rm-jade"
              }`}
            >
              {!aatStatus
                ? "SYNC"
                : aatStatus.account.killSwitchTriggered
                  ? "KILL-SW"
                  : aatStatus.agentPaused
                    ? "PAUSED"
                    : "ACTIVE"}
            </span>
          </div>
          <div dir="ltr" className="flex items-baseline justify-between text-[11px] font-mono tabular-nums">
            <span className="text-rm-ink font-semibold">
              {aatStatus
                ? `$${aatStatus.account.totalEquityUsd.toLocaleString("en-US", { maximumFractionDigits: 0 })}`
                : "—"}
            </span>
            <span className="text-rm-muted">
              {aggregated.aatOpenCount} open · DD{" "}
              <span className={aatStatus && aatStatus.account.dailyDrawdownPct >= guardConfig.dailyLossLimitPct * 0.7 ? "text-rm-crimson" : "text-rm-body"}>
                {aatStatus ? `${aatStatus.account.dailyDrawdownPct.toFixed(2)}%` : "—"}
              </span>
            </span>
          </div>
        </button>

        {/* Card 2: Trading Arena Champion */}
        <button
          type="button"
          onClick={() => onNavigate("arena")}
          className="text-start rounded-md border border-rm-border bg-rm-header px-3 py-2.5 hover:border-rm-accent/60 transition-colors space-y-1"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-rm-ink">
              <Trophy className="h-3.5 w-3.5 text-rm-amber" />
              {isFa ? "قهرمان آرنا" : "Arena Champion"}
            </span>
            <span className="rounded bg-rm-surface px-1.5 py-0.5 text-[9.5px] font-mono font-semibold text-rm-muted">
              {arenaState ? `GEN ${arenaState.generation}` : "WAIT"}
            </span>
          </div>
          <div dir="ltr" className="flex items-baseline justify-between text-[11px] font-mono tabular-nums">
            <span className="text-rm-ink font-semibold truncate max-w-[120px]">
              {champion
                ? `$${champion.equityUsd.toLocaleString("en-US", { maximumFractionDigits: 0 })}`
                : "—"}
            </span>
            <span className="text-rm-muted">
              {aggregated.arenaOpenCount} open ·{" "}
              <span className={champion && champion.returnPct >= 0 ? "text-rm-jade" : "text-rm-crimson"}>
                {champion ? `${champion.returnPct >= 0 ? "+" : ""}${champion.returnPct.toFixed(1)}%` : "—"}
              </span>
            </span>
          </div>
        </button>

        {/* Card 3: 24/7 FVG Bot */}
        <button
          type="button"
          onClick={() => onNavigate("fvg")}
          className="text-start rounded-md border border-rm-border bg-rm-header px-3 py-2.5 hover:border-rm-accent/60 transition-colors space-y-1"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-rm-ink">
              <Crosshair className="h-3.5 w-3.5 text-rm-jade" />
              {isFa ? "ربات ۲۴/۷ FVG" : "24/7 FVG Bot"}
            </span>
            <span
              className={`rounded px-1.5 py-0.5 text-[9.5px] font-mono font-semibold ${
                !fvgState
                  ? "bg-rm-surface text-rm-subtle"
                  : !fvgState.config.enabled
                    ? "bg-rm-amber/15 text-rm-amber-ink"
                    : fvgState.config.autoPaperTrade
                      ? "bg-rm-jade/15 text-rm-jade"
                      : "bg-rm-accent/15 text-rm-accent-hover"
              }`}
            >
              {!fvgState
                ? "SYNC"
                : !fvgState.config.enabled
                  ? "PAUSED"
                  : fvgState.config.autoPaperTrade
                    ? "AUTO 24/7"
                    : "MANUAL"}
            </span>
          </div>
          <div dir="ltr" className="flex items-baseline justify-between text-[11px] font-mono tabular-nums">
            <span className={aggregated.fvgDay.dailyPnlUsd >= 0 ? "text-rm-jade font-semibold" : "text-rm-crimson font-semibold"}>
              {fvgState ? fmtUsd(aggregated.fvgDay.dailyPnlUsd) : "—"}
            </span>
            <span className="text-rm-muted">
              {aggregated.fvgOpenCount} open · {fvgState ? `${fvgState.totalTicks} ticks` : "—"}
            </span>
          </div>
        </button>

        {/* Card 4: Mirza 1H OB Bot */}
        <button
          type="button"
          onClick={() => onNavigate("mirza")}
          className="text-start rounded-md border border-rm-border bg-rm-header px-3 py-2.5 hover:border-rm-accent/60 transition-colors space-y-1"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-rm-ink">
              <Layers className="h-3.5 w-3.5 text-rm-amber" />
              {isFa ? "ربات میرزا (OB)" : "Mirza OB Bot"}
            </span>
            <span
              className={`rounded px-1.5 py-0.5 text-[9.5px] font-mono font-semibold ${
                !mirzaSummary
                  ? "bg-rm-surface text-rm-subtle"
                  : !mirzaSummary.enabled
                    ? "bg-rm-amber/15 text-rm-amber-ink"
                    : mirzaSummary.autoPaperTrade
                      ? "bg-rm-jade/15 text-rm-jade"
                      : "bg-rm-accent/15 text-rm-accent-hover"
              }`}
            >
              {!mirzaSummary
                ? "READY"
                : !mirzaSummary.enabled
                  ? "PAUSED"
                  : mirzaSummary.autoPaperTrade
                    ? "AUTO"
                    : "MANUAL"}
            </span>
          </div>
          <div dir="ltr" className="flex items-baseline justify-between text-[11px] font-mono tabular-nums">
            <span className={aggregated.mirzaDailyPnl >= 0 ? "text-rm-jade font-semibold" : "text-rm-crimson font-semibold"}>
              {mirzaSummary ? fmtUsd(aggregated.mirzaDailyPnl) : "—"}
            </span>
            <span className="text-rm-muted">
              {aggregated.mirzaOpenCount} open · {mirzaSummary ? `${mirzaSummary.readySignalsCount} ready` : "1H OB"}
            </span>
          </div>
        </button>
      </div>

      {/* Drawdown Meter & Correlation Buckets Row */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-rm-border/70 pt-2.5 text-[10.5px]">
        <div className="flex items-center gap-2.5 flex-1 min-w-[200px]">
          <span className="text-rm-muted shrink-0">
            {isFa ? "افت روزانه / سقف:" : "Daily DD / Limit:"}
          </span>
          <div className="flex-1 h-2 rounded-full bg-rm-canvas border border-rm-border/60 overflow-hidden max-w-[200px]">
            <div
              className={`h-full transition-all ${
                risk.breakerState === "TRIPPED"
                  ? "bg-rm-crimson"
                  : risk.breakerState === "CAUTION"
                    ? "bg-rm-amber"
                    : "bg-rm-jade"
              }`}
              style={{ width: `${Math.max(risk.dailyDrawdownPct > 0 ? 4 : 0, ddFillPct)}%` }}
            />
          </div>
          <span dir="ltr" className="font-mono text-rm-ink tabular-nums shrink-0">
            {risk.dailyDrawdownPct.toFixed(2)}% / {risk.dailyLossLimitPct.toFixed(1)}%
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-1.5 font-mono">
          {risk.buckets.length === 0 ? (
            <span className="text-rm-subtle font-sans">
              {isFa ? "بدون ریسک همبستگی فعال" : "No active correlated exposure"}
            </span>
          ) : (
            risk.buckets.map((b) => (
              <span
                key={b.bucket}
                dir="ltr"
                title={b.symbols.join(", ")}
                className={`rounded border px-1.5 py-0.5 tabular-nums ${
                  b.overLimit
                    ? "border-rm-amber/60 bg-rm-amber/15 text-rm-amber-ink font-semibold"
                    : "border-rm-border bg-rm-canvas text-rm-muted"
                }`}
              >
                {b.bucket}: {b.longCount}L/{b.shortCount}S
              </span>
            ))
          )}
        </div>
      </div>
    </section>
  );
};
