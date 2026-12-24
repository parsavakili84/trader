/**
 * Autonomous AI Trader (AAT) v1.0.0 — 9-Page Institutional Paper-Trading Dashboard.
 *
 * Pages:
 *   Overview | Live Market | Paper Trading | AI Brain | Learning Lab |
 *   Strategies | Portfolio Analytics | AI Reports | Settings
 *
 * Strictly labeled as SIMULATED PAPER TRADING ONLY (no real orders, zero brokerage access).
 * Full English LTR and Persian RTL support.
 */

import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  Activity,
  AlertTriangle,
  BarChart3,
  Brain,
  CheckCircle2,
  Cpu,
  FileText,
  FlaskConical,
  Layers,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  Settings,
  ShieldAlert,
  ShieldCheck,
  Terminal,
  BookOpen,
  Users,
  Wallet,
  Zap,
} from "lucide-react";
import { AatDeskPanels, type AatDeskSubTab } from "./AatDeskPanels";
import type {
  AatClosedTradeRecord,
  AatConfig,
  AatLedgerEntry,
  AatModelVersionMeta,
  AatOrderRecord,
  AatPredictionRecord,
  AatPromotionAuditRecord,
  AatStatusPayload,
  AatTrainingRunRecord,
} from "../aat/types";
import {
  fetchAatLearning,
  fetchAatModels,
  fetchAatPredictions,
  fetchAatStatus,
  fetchAatTrades,
  generateAatReport,
  pauseAatAgent,
  resumeAatAgent,
  rollbackAatModel,
  runAatCycle,
  setAatKillSwitch,
  suspendAatSymbol,
  updateAatSettings,
} from "../lib/aatApi";

type AatSubPage =
  | "overview"
  | "market"
  | "trading"
  | "brain"
  | "learning"
  | "strategies"
  | "analytics"
  | "reports"
  | "settings"
  | AatDeskSubTab;

function fmtUsd(v: number, signed = false): string {
  const n = Number.isFinite(v) ? v : 0;
  const s = n < 0 ? "-" : signed && n > 0 ? "+" : "";
  return `${s}$${Math.abs(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function fmtPct(v: number, signed = false): string {
  const n = Number.isFinite(v) ? v : 0;
  const s = signed && n > 0 ? "+" : "";
  return `${s}${n.toFixed(2)}%`;
}

function maturityColor(state: AatStatusPayload["maturityState"]): string {
  switch (state) {
    case "MATURE_RESEARCH_AGENT":
      return "border-emerald-500/40 bg-emerald-500/10 text-emerald-300";
    case "PROVISIONALLY_VALIDATED":
      return "border-teal-500/40 bg-teal-500/10 text-teal-300";
    case "EVALUATING":
    case "EXPERIMENTING":
      return "border-sky-500/40 bg-sky-500/10 text-sky-300";
    case "LEARNING":
    case "DATA_COLLECTION":
      return "border-indigo-500/40 bg-indigo-500/10 text-indigo-300";
    case "DEGRADED":
    case "ERROR":
      return "border-rose-500/40 bg-rose-500/10 text-rose-300";
    case "PAUSED":
      return "border-amber-500/40 bg-amber-500/10 text-amber-300";
    default:
      return "border-slate-700 bg-slate-800/50 text-slate-300";
  }
}

function MiniLineChart({
  values,
  secondary,
  height = 140,
  color = "#38bdf8",
  secondaryColor = "#64748b",
  label,
}: {
  values: number[];
  secondary?: number[];
  height?: number;
  color?: string;
  secondaryColor?: string;
  label?: string;
}) {
  if (values.length < 2) {
    return (
      <div className="flex items-center justify-center rounded-md border border-slate-800/80 bg-[#0B0F14] text-xs text-slate-500" style={{ height }}>
        {label || "Awaiting more cycle observations..."}
      </div>
    );
  }
  const all = secondary && secondary.length === values.length ? [...values, ...secondary] : values;
  const min = Math.min(...all);
  const max = Math.max(...all);
  const span = Math.max(1e-6, max - min);
  const w = 600;
  const pad = 12;
  const toPts = (arr: number[]) =>
    arr
      .map((v, i) => {
        const x = pad + (i / Math.max(1, arr.length - 1)) * (w - pad * 2);
        const y = height - pad - ((v - min) / span) * (height - pad * 2);
        return `${x.toFixed(1)},${y.toFixed(1)}`;
      })
      .join(" ");

  return (
    <svg viewBox={`0 0 ${w} ${height}`} className="w-full rounded-md border border-slate-800/80 bg-[#0B0F14]" style={{ height }} preserveAspectRatio="none">
      {secondary && secondary.length === values.length && (
        <polyline fill="none" stroke={secondaryColor} strokeWidth="1.5" strokeDasharray="4 4" points={toPts(secondary)} />
      )}
      <polyline fill="none" stroke={color} strokeWidth="2.2" points={toPts(values)} />
    </svg>
  );
}

export const AatDashboardView: React.FC<{ lang: "en" | "fa" }> = ({ lang }) => {
  const isFa = lang === "fa";
  const [page, setPage] = useState<AatSubPage>("overview");
  const [status, setStatus] = useState<AatStatusPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Lazy tab details
  const [trades, setTrades] = useState<{ orders: AatOrderRecord[]; closedTrades: AatClosedTradeRecord[]; ledger: AatLedgerEntry[] } | null>(null);
  const [preds, setPreds] = useState<{ predictions: AatPredictionRecord[]; pendingCount: number; resolvedCount: number } | null>(null);
  const [learning, setLearning] = useState<{ trainingRuns: AatTrainingRunRecord[]; scalerCount: number; championTrainedSamples: number; challengerTrainedSamples: number; sgdTrainedSamples: number } | null>(null);
  const [models, setModels] = useState<{ modelVersions: AatModelVersionMeta[]; promotions: AatPromotionAuditRecord[]; canRollback: boolean } | null>(null);

  // Settings draft
  const [draft, setDraft] = useState<Partial<AatConfig>>({});

  const loadCore = useCallback(async () => {
    try {
      const s = await fetchAatStatus();
      setStatus(s);
      setDraft({
        decisionTimeframe: s.config.decisionTimeframe,
        maxOpenPositions: s.config.maxOpenPositions,
        maxPositionAllocation: s.config.maxPositionAllocation,
        minCashReserve: s.config.minCashReserve,
        maxRiskPerTrade: s.config.maxRiskPerTrade,
        maxDailyDrawdown: s.config.maxDailyDrawdown,
        maxPortfolioDrawdown: s.config.maxPortfolioDrawdown,
        tradingFeeBps: s.config.tradingFeeBps,
        slippageBps: s.config.slippageBps,
        minDecisionConfidence: s.config.minDecisionConfidence,
        newsEnabled: s.config.newsEnabled,
      });
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load AAT status.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadCore();
    const timer = window.setInterval(() => {
      void loadCore();
    }, 30_000);
    return () => window.clearInterval(timer);
  }, [loadCore]);

  useEffect(() => {
    if (!status) return;
    if (page === "trading" && !trades) {
      fetchAatTrades(60).then(setTrades).catch(() => {});
    } else if ((page === "learning" || page === "brain") && !preds) {
      fetchAatPredictions(60).then(setPreds).catch(() => {});
    }
    if (page === "learning" && !learning) {
      fetchAatLearning().then(setLearning).catch(() => {});
    }
    if (page === "brain" && !models) {
      fetchAatModels().then(setModels).catch(() => {});
    }
  }, [page, status, trades, preds, learning, models]);

  const refreshDetails = useCallback(async () => {
    await loadCore();
    const [t, p, l, m] = await Promise.allSettled([
      fetchAatTrades(60),
      fetchAatPredictions(60),
      fetchAatLearning(),
      fetchAatModels(),
    ]);
    if (t.status === "fulfilled") setTrades(t.value);
    if (p.status === "fulfilled") setPreds(p.value);
    if (l.status === "fulfilled") setLearning(l.value);
    if (m.status === "fulfilled") setModels(m.value);
  }, [loadCore]);

  const handleRunCycle = async () => {
    setBusy(true);
    setNotice(null);
    setError(null);
    try {
      const res = await runAatCycle(`manual-${Date.now()}`);
      setStatus(res.status);
      if (res.busy) {
        setNotice(isFa ? "یک چرخه هم‌اکنون در حال اجرا است." : "A cycle is already running.");
      } else if (res.audit) {
        setNotice(
          isFa
            ? `چرخه ${res.audit.status}: ${res.audit.assetsProcessed} نماد، ${res.audit.ordersExecuted} سفارش، ${res.audit.predictionsResolved} پیش‌بینی ارزیابی شد.`
            : `Cycle ${res.audit.status}: ${res.audit.assetsProcessed} assets, ${res.audit.ordersExecuted} order(s), ${res.audit.predictionsResolved} outcome(s) resolved (${res.audit.durationMs}ms).`
        );
      }
      await refreshDetails();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Cycle failed.");
    } finally {
      setBusy(false);
    }
  };

  const handleTogglePause = async () => {
    if (!status) return;
    setBusy(true);
    try {
      const next = status.agentPaused ? await resumeAatAgent() : await pauseAatAgent();
      setStatus(next);
      setNotice(next.agentPaused ? (isFa ? "ایجنت متوقف شد." : "Agent paused safely.") : (isFa ? "ایجنت فعال شد." : "Agent resumed."));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Action failed.");
    } finally {
      setBusy(false);
    }
  };

  const handleKillSwitch = async () => {
    if (!status) return;
    setBusy(true);
    try {
      const action = status.account.killSwitchTriggered ? "CLEAR" : "ENGAGE";
      const res = await setAatKillSwitch(action);
      setStatus(res.status);
      setNotice(res.message);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Kill switch failed.");
    } finally {
      setBusy(false);
    }
  };

  const handleToggleSuspendSymbol = async (symbol: string) => {
    if (!status) return;
    setBusy(true);
    try {
      const currentlySuspended = (status.config.suspendedSymbols ?? []).includes(symbol);
      const res = await suspendAatSymbol(symbol, !currentlySuspended);
      setStatus(res.status);
      setNotice(
        !currentlySuspended
          ? isFa ? `نماد ${symbol} به حالت تعلیق درآمد.` : `Symbol ${symbol} suspended from new entries.`
          : isFa ? `تعلیق نماد ${symbol} برداشته شد.` : `Symbol ${symbol} resumed.`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to update symbol suspension.");
    } finally {
      setBusy(false);
    }
  };

  const handleSaveSettings = async () => {
    setBusy(true);
    try {
      const next = await updateAatSettings(draft);
      setStatus(next);
      setNotice(isFa ? "تنظیمات AAT ذخیره شد." : "AAT settings saved.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save settings.");
    } finally {
      setBusy(false);
    }
  };

  const handleGenerateReport = async (period: "DAILY" | "WEEKLY" | "MATURITY") => {
    setBusy(true);
    try {
      await generateAatReport(period);
      await loadCore();
      setNotice(isFa ? `گزارش ${period} تولید شد.` : `${period} report generated.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Report generation failed.");
    } finally {
      setBusy(false);
    }
  };

  const handleRollback = async () => {
    setBusy(true);
    try {
      const res = await rollbackAatModel();
      setStatus(res.status);
      setNotice(res.message);
      setModels(await fetchAatModels());
    } catch (err) {
      setError(err instanceof Error ? err.message : "Rollback failed.");
    } finally {
      setBusy(false);
    }
  };

  const navPages = useMemo<Array<{ id: AatSubPage; labelEn: string; labelFa: string; icon: React.ReactNode }>>(
    () => [
      { id: "overview", labelEn: "Overview", labelFa: "نمای کلی", icon: <Activity className="h-3.5 w-3.5" /> },
      { id: "terminal", labelEn: "Trading Terminal", labelFa: "ترمینال معاملاتی", icon: <Terminal className="h-3.5 w-3.5" /> },
      { id: "strategy_center", labelEn: "Strategy Center", labelFa: "مرکز استراتژی", icon: <Layers className="h-3.5 w-3.5" /> },
      { id: "risk_control", labelEn: "Risk Control", labelFa: "کنترل ریسک", icon: <ShieldCheck className="h-3.5 w-3.5" /> },
      { id: "execution", labelEn: "Execution", labelFa: "اجرای سفارش", icon: <Zap className="h-3.5 w-3.5" /> },
      { id: "journal", labelEn: "Trade Journal", labelFa: "ژورنال معاملات", icon: <BookOpen className="h-3.5 w-3.5" /> },
      { id: "agent_desk", labelEn: "Agent Desk", labelFa: "میز ۸ ایجنت", icon: <Users className="h-3.5 w-3.5" /> },
      { id: "research_lab", labelEn: "Research Lab", labelFa: "آزمایشگاه تحقیق", icon: <FlaskConical className="h-3.5 w-3.5" /> },
      { id: "market", labelEn: "Live Market", labelFa: "بازار زنده", icon: <BarChart3 className="h-3.5 w-3.5" /> },
      { id: "trading", labelEn: "Paper Trading", labelFa: "معاملات مجازی", icon: <Wallet className="h-3.5 w-3.5" /> },
      { id: "brain", labelEn: "AI Brain", labelFa: "مغز هوش مصنوعی", icon: <Brain className="h-3.5 w-3.5" /> },
      { id: "learning", labelEn: "Learning Lab", labelFa: "آزمایشگاه یادگیری", icon: <FlaskConical className="h-3.5 w-3.5" /> },
      { id: "strategies", labelEn: "Strategies", labelFa: "استراتژی‌ها", icon: <Layers className="h-3.5 w-3.5" /> },
      { id: "analytics", labelEn: "Portfolio Analytics", labelFa: "تحلیل پورتفوی", icon: <Cpu className="h-3.5 w-3.5" /> },
      { id: "reports", labelEn: "AI Reports", labelFa: "گزارش‌ها", icon: <FileText className="h-3.5 w-3.5" /> },
      { id: "settings", labelEn: "Settings", labelFa: "تنظیمات", icon: <Settings className="h-3.5 w-3.5" /> },
    ],
    []
  );

  if (loading && !status) {
    return (
      <div className="rounded-lg border border-slate-800 bg-[#111722] p-8 text-center text-sm text-slate-400">
        {isFa ? "در حال بارگذاری پلتفرم Autonomous AI Trader..." : "Loading Autonomous AI Trader (AAT) v1.0.0..."}
      </div>
    );
  }

  if (!status) {
    return (
      <div className="rounded-lg border border-rose-500/30 bg-rose-950/20 p-6 text-sm text-rose-200">
        <p>{error || "AAT state unavailable."}</p>
        <button type="button" onClick={() => void loadCore()} className="mt-3 rounded-md border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs text-slate-100 hover:bg-slate-700">
          {isFa ? "تلاش مجدد" : "Retry"}
        </button>
      </div>
    );
  }

  const eqVals = status.equityCurve.map((p) => p.equityUsd);
  const benchVals = status.equityCurve.map((p) => p.benchmarkBtcEquityUsd);
  const ddVals = status.equityCurve.map((p) => p.drawdownPct);
  const rewardVals = status.rewardHistory.slice().reverse().map((r) => r.reward);

  return (
    <div className="space-y-4" dir={isFa ? "rtl" : "ltr"}>
      {/* Strict Paper-Only Header */}
      <div className="rounded-lg border border-slate-800 bg-[#111722] p-4">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-base font-semibold text-slate-100">
                {isFa ? "میز معاملاتی کمی هوش مصنوعی (AAT v2.0)" : "Autonomous AI Trader — Quant Desk v2.0"}
              </h2>
              <span className={`rounded border px-2 py-0.5 text-[10px] font-mono uppercase tracking-wide ${maturityColor(status.maturityState)}`}>
                {status.maturityState}
              </span>
              <span className="rounded border border-amber-500/40 bg-amber-500/10 px-2 py-0.5 text-[10px] font-mono uppercase text-amber-300">
                {isFa ? "فقط شبیه‌سازی اسپات (بدون سفارش واقعی)" : "PAPER SPOT ONLY · NO SHORT · NO LEVERAGE"}
              </span>
              {status.recoveryState && (
                <span
                  data-testid="aat-recovery-state"
                  className={`rounded border px-2 py-0.5 text-[10px] font-mono uppercase ${
                    status.recoveryState === "READY"
                      ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-300"
                      : "border-rose-500/40 bg-rose-500/10 text-rose-300"
                  }`}
                >
                  {status.recoveryState}
                </span>
              )}
              {status.accountId && (
                <span className="rounded border border-slate-700 bg-slate-800/70 px-2 py-0.5 text-[10px] font-mono text-slate-300">
                  acct:{status.accountId.slice(0, 12)} · v{status.stateVersion ?? 0}
                </span>
              )}
            </div>
            <p className="text-xs text-slate-400">
              {status.strictSafetyGuarantee} · {isFa ? "آخرین چرخه:" : "Last cycle:"}{" "}
              <span className="font-mono text-slate-300">{status.lastCycleAtUtc ? status.lastCycleAtUtc.slice(0, 19).replace("T", " ") + " UTC" : "Not run yet"}</span>
              {" · "}
              <span className="font-mono text-slate-400">{status.storageBackend}</span>
              {status.schedulerHealth?.globalKillSwitch ? (
                <span className="ml-2 font-mono text-rose-300">· GLOBAL KILL SWITCH ACTIVE</span>
              ) : null}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={busy || status.isCycleRunning || status.agentPaused || (status.recoveryState !== undefined && status.recoveryState !== "READY")}
              onClick={() => void handleRunCycle()}
              data-testid="aat-run-cycle-btn"
              className="flex items-center gap-1.5 rounded-md border border-sky-500/40 bg-sky-500/15 px-3 py-1.5 text-xs font-medium text-sky-200 hover:bg-sky-500/25 disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${busy || status.isCycleRunning ? "animate-spin" : ""}`} />
              {isFa ? "اجرای چرخه واقعی" : "Run Cycle Now"}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleTogglePause()}
              className="flex items-center gap-1.5 rounded-md border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs text-slate-200 hover:bg-slate-700 disabled:opacity-50"
            >
              {status.agentPaused ? <Play className="h-3.5 w-3.5 text-emerald-400" /> : <Pause className="h-3.5 w-3.5 text-amber-400" />}
              {status.agentPaused ? (isFa ? "ادامه" : "Resume") : (isFa ? "توقف موقت" : "Pause")}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleKillSwitch()}
              className={`flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-xs font-medium ${
                status.account.killSwitchTriggered
                  ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-300"
                  : "border-rose-500/40 bg-rose-500/15 text-rose-300 hover:bg-rose-500/25"
              }`}
            >
              <ShieldAlert className="h-3.5 w-3.5" />
              {status.account.killSwitchTriggered ? (isFa ? "رفع توقف اضطراری" : "Clear Kill Switch") : (isFa ? "توقف اضطراری" : "Kill Switch")}
            </button>
          </div>
        </div>

        {status.recoveryState && status.recoveryState !== "READY" && (
          <div className="mt-2 rounded border border-rose-500/40 bg-rose-950/30 px-3 py-2 text-xs text-rose-200">
            {isFa
              ? `حالت بازیابی ایمن فعال است (${status.recoveryState}). اجرای معاملات جدید تا بازیابی کامل حافظه مسدود شده است.`
              : `Fail-closed recovery active (${status.recoveryState}). Autonomous mutations are blocked until storage integrity is restored.`}
          </div>
        )}
        {status.learningDegraded && (
          <div className="mt-2 rounded border border-amber-500/40 bg-amber-950/30 px-3 py-1.5 text-xs text-amber-200">
            {isFa ? "توقف یادگیری آنلاین به‌دلیل انحراف آماری (Drift): " : "Online learning paused due to drift/governance guard: "}
            {status.learningDegradedReason || "PSI threshold exceeded"}
          </div>
        )}
        {status.storageNotice && (
          <div className="mt-2 rounded border border-amber-500/30 bg-amber-500/5 px-3 py-1.5 text-[11px] text-amber-300">
            {status.storageNotice}
          </div>
        )}
        {notice && (
          <div className="mt-2 rounded border border-emerald-500/30 bg-emerald-500/10 px-3 py-1.5 text-xs text-emerald-200">
            {notice}
          </div>
        )}
        {error && (
          <div className="mt-2 rounded border border-rose-500/30 bg-rose-500/10 px-3 py-1.5 text-xs text-rose-200">
            {error}
          </div>
        )}

        {/* 9 Sub-pages */}
        <nav className="mt-3 flex flex-wrap gap-1 border-t border-slate-800 pt-3">
          {navPages.map((p) => (
            <button
              key={p.id}
              type="button"
              onClick={() => setPage(p.id)}
              className={`flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors ${
                page === p.id ? "bg-sky-500/20 text-sky-300 border border-sky-500/40" : "border border-transparent text-slate-400 hover:bg-slate-800 hover:text-slate-200"
              }`}
            >
              {p.icon}
              <span>{isFa ? p.labelFa : p.labelEn}</span>
            </button>
          ))}
        </nav>
      </div>

      {/* v2.0 INSTITUTIONAL QUANT DESK SUB-TABS */}
      {(page === "terminal" ||
        page === "strategy_center" ||
        page === "risk_control" ||
        page === "execution" ||
        page === "journal" ||
        page === "agent_desk" ||
        page === "research_lab") && <AatDeskPanels tab={page} lang={lang} />}

      {/* PAGE 1: OVERVIEW */}
      {page === "overview" && (
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
            {[
              { label: isFa ? "سرمایه اولیه مجازی" : "Starting Capital", val: fmtUsd(status.account.initialBalanceUsd) },
              { label: isFa ? "ارزش کل پورتفوی" : "Current Equity", val: fmtUsd(status.account.totalEquityUsd), cls: status.analytics.totalReturnPct >= 0 ? "text-emerald-300" : "text-rose-300" },
              { label: isFa ? "بازده کل (vs BTC)" : "Total Return (vs BTC)", val: `${fmtPct(status.analytics.totalReturnPct, true)} / ${fmtPct(status.analytics.benchmarkBtcReturnPct, true)}` },
              { label: isFa ? "افت سرمایه فعلی / بیشینه" : "Drawdown (Now / Max)", val: `${fmtPct(status.account.currentDrawdownPct)} / ${fmtPct(status.account.maxDrawdownPct)}`, cls: status.account.currentDrawdownPct > 5 ? "text-rose-300" : "text-slate-100" },
              { label: isFa ? "سود/زیان محقق‌شده" : "Realized PnL", val: fmtUsd(status.account.realizedPnlUsd, true), cls: status.account.realizedPnlUsd >= 0 ? "text-emerald-300" : "text-rose-300" },
              { label: isFa ? "سود/زیان شناور" : "Unrealized PnL", val: fmtUsd(status.account.unrealizedPnlUsd, true), cls: status.account.unrealizedPnlUsd >= 0 ? "text-emerald-300" : "text-rose-300" },
              { label: isFa ? "نرخ برد / معاملات بسته" : "Win Rate / Closed", val: `${fmtPct(status.analytics.winRatePct)} (${status.analytics.closedTrades})` },
              { label: isFa ? "پوزیشن‌های باز / تراز" : "Open Pos / Reconciled", val: `${status.positions.length}/${status.config.maxOpenPositions} · ${status.account.reconciled ? "OK" : "DIFF"}`, cls: status.account.reconciled ? "text-emerald-300" : "text-rose-300" },
            ].map((k) => (
              <div key={k.label} className="rounded-lg border border-slate-800 bg-[#111722] p-3">
                <div className="text-[11px] text-slate-400">{k.label}</div>
                <div className={`mt-1 font-mono tabular-nums text-sm font-semibold ${k.cls || "text-slate-100"}`}>{k.val}</div>
              </div>
            ))}
          </div>

          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <div className="rounded-lg border border-slate-800 bg-[#111722] p-4">
              <div className="mb-2 flex items-center justify-between text-xs">
                <span className="font-semibold text-slate-200">{isFa ? "منحنی سرمایه در برابر BTC Buy & Hold" : "Equity Curve vs BTC Buy & Hold"}</span>
                <span className="font-mono text-[10px] text-slate-400">Solid: AAT · Dashed: BTC</span>
              </div>
              <MiniLineChart values={eqVals} secondary={benchVals} />
            </div>

            <div className="rounded-lg border border-slate-800 bg-[#111722] p-4 space-y-2">
              <div className="text-xs font-semibold text-slate-200">{isFa ? "پیشرفت گیت بلوغ مبتنی بر شواهد" : "Evidence-Based Maturity Gates"}</div>
              {[
                { label: isFa ? "معاملات بسته" : "Closed Trades", cur: status.analytics.closedTrades, target: status.config.minClosedTradesForMaturity },
                { label: isFa ? "روزهای ارزیابی" : "Evaluation Days", cur: status.analytics.evaluationDays, target: status.config.minEvaluationDaysForMaturity },
                { label: isFa ? "رژیم‌های متمایز بازار" : "Distinct Market Regimes", cur: status.analytics.distinctRegimesObserved.length, target: status.config.minDistinctRegimesForMaturity },
              ].map((g) => (
                <div key={g.label} className="space-y-1">
                  <div className="flex justify-between text-[11px]">
                    <span className="text-slate-300">{g.label}</span>
                    <span className="font-mono text-slate-200">{g.cur} / {g.target}</span>
                  </div>
                  <div className="h-1.5 w-full rounded-full bg-slate-800">
                    <div className="h-1.5 rounded-full bg-sky-500" style={{ width: `${Math.min(100, (g.cur / Math.max(1, g.target)) * 100)}%` }} />
                  </div>
                </div>
              ))}
              <p className="pt-2 text-[11px] text-slate-400">
                {isFa ? "بلوغ هرگز صرفاً بر اساس گذشت زمان اعلام نمی‌شود و به عملکرد پس از کسر کارمزد و اسلیپیج وابسته است." : "Maturity is strictly evidence-gated and never implies guaranteed future returns."}
              </p>
            </div>
          </div>

          <div className="rounded-lg border border-slate-800 bg-[#111722] p-4">
            <h3 className="mb-2 text-xs font-semibold text-slate-200">{isFa ? "آخرین تصمیم‌های مستقل ایجنت" : "Latest Autonomous Decisions"}</h3>
            {status.latestDecisions.length === 0 ? (
              <p className="text-xs text-slate-500">{isFa ? "هنوز چرخه‌ای اجرا نشده است. دکمه اجرای چرخه را بزنید." : "No decisions recorded yet. Click 'Run Cycle Now' to fetch live Binance/Bybit data and run bootstrap."}</p>
            ) : (
              <div className="space-y-2">
                {status.latestDecisions.slice(0, 6).map((d) => (
                  <div key={d.id} className="rounded border border-slate-800/80 bg-[#0B0F14] p-2.5 text-xs">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <span className="font-mono font-semibold text-slate-100">{d.symbol}</span>
                        <span className={`rounded px-1.5 py-0.5 font-mono text-[10px] ${d.action === "BUY" ? "bg-emerald-500/20 text-emerald-300" : d.action === "SELL" ? "bg-rose-500/20 text-rose-300" : "bg-slate-800 text-slate-300"}`}>
                          {d.action}
                        </span>
                        <span className="font-mono text-[10px] text-slate-400">{d.strategyId} · {d.modelVersion} · {Math.round(d.confidence * 100)}%</span>
                      </div>
                      <span className="font-mono text-[10px] text-slate-500">{d.timestampUtc.slice(11, 19)} UTC</span>
                    </div>
                    <p className="mt-1 text-[11px] text-slate-300">{d.reason}</p>
                    {!d.riskApproved && d.riskRejectionReason && (
                      <p className="mt-0.5 text-[11px] text-rose-300">Risk Gate: {d.riskRejectionReason}</p>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* PAGE 2: LIVE MARKET */}
      {page === "market" && (
        <div className="space-y-4">
          <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
            {status.marketHealth.length === 0 ? (
              <div className="col-span-3 rounded-lg border border-slate-800 bg-[#111722] p-6 text-center text-xs text-slate-400">
                No market snapshot yet. Run a cycle to fetch validated Binance/Bybit spot candles.
              </div>
            ) : (
              status.marketHealth.map((h) => {
                const reg = status.regimes.find((r) => r.symbol === h.symbol);
                const isSuspended = (status.config.suspendedSymbols ?? []).includes(h.symbol);
                const lastClosedSec = status.lastProcessedClosedBarTimeBySymbol?.[h.symbol];
                return (
                  <div key={h.symbol} className="rounded-lg border border-slate-800 bg-[#111722] p-4 space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono text-sm font-semibold text-slate-100">{h.symbol}</span>
                      <div className="flex items-center gap-1.5">
                        {h.dataClassification && (
                          <span className={`rounded px-1.5 py-0.5 text-[10px] font-mono ${h.dataClassification === "LIVE" || h.dataClassification === "HISTORICAL" ? "bg-sky-500/15 text-sky-300" : "bg-amber-500/15 text-amber-300"}`}>
                            {h.dataClassification}
                          </span>
                        )}
                        <span className={`rounded px-2 py-0.5 text-[10px] font-mono ${h.healthy ? "bg-emerald-500/15 text-emerald-300" : "bg-rose-500/15 text-rose-300"}`}>
                          {h.healthy ? "FRESH" : "STALE/ERR"}
                        </span>
                      </div>
                    </div>
                    <div className="font-mono tabular-nums text-lg font-semibold text-slate-100">{h.lastPrice > 0 ? fmtUsd(h.lastPrice) : "—"}</div>
                    <div className="text-[11px] text-slate-400 space-y-0.5 font-mono">
                      <div>Provider: {h.provider} · Candles: {h.candleCount}</div>
                      <div>Age: {h.freshnessSec >= 0 ? `${h.freshnessSec}s` : "n/a"} · Spread: {h.spreadBpsEstimate.toFixed(1)} bps</div>
                      <div>Filtered: dup={h.duplicatesRemoved}, bad={h.malformedRejected}, gap={h.missingIntervals}, vol0={h.missingVolumeCount ?? 0}</div>
                      {lastClosedSec ? (
                        <div>Last Closed Bar: {new Date(lastClosedSec * 1000).toISOString().slice(0, 16).replace("T", " ")} UTC</div>
                      ) : null}
                    </div>
                    <div className="flex items-center justify-between pt-1">
                      <span className={`text-[10px] font-mono ${isSuspended ? "text-rose-300" : "text-slate-500"}`}>
                        {isSuspended ? (isFa ? "معامله معلق" : "ENTRIES SUSPENDED") : (isFa ? "مجاز" : "ACTIVE")}
                      </span>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleToggleSuspendSymbol(h.symbol)}
                        className={`rounded border px-2 py-0.5 text-[10px] font-mono ${
                          isSuspended
                            ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-300"
                            : "border-rose-500/40 bg-rose-500/10 text-rose-300"
                        }`}
                      >
                        {isSuspended ? (isFa ? "رفع تعلیق" : "Unsuspend") : (isFa ? "تعلیق نماد" : "Suspend")}
                      </button>
                    </div>
                    {reg && (
                      <div className="rounded border border-slate-800 bg-[#0B0F14] p-2 text-[11px] text-slate-300">
                        <div className="font-mono text-sky-300">{reg.regime}</div>
                        <div className="text-slate-400">{isFa ? reg.descriptionFa : reg.description}</div>
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>
          {status.newsItems.length > 0 && (
            <div className="rounded-lg border border-slate-800 bg-[#111722] p-4">
              <h3 className="mb-2 text-xs font-semibold text-slate-200">{isFa ? "اخبار اختیاری و احساسات (بدون نشت آینده)" : "Optional Market Headlines (Anti-Lookahead Filtered)"}</h3>
              <div className="space-y-2">
                {status.newsItems.slice(0, 8).map((n) => (
                  <div key={n.id} className="flex items-start justify-between gap-3 rounded border border-slate-800/80 bg-[#0B0F14] p-2 text-xs">
                    <div>
                      <a href={n.url} target="_blank" rel="noreferrer" className="text-slate-200 hover:text-sky-300">{n.title}</a>
                      <div className="text-[10px] text-slate-500 font-mono">{n.source} · {n.assets.join(", ")} · {n.publishedAtUtc.slice(0, 16).replace("T", " ")} UTC</div>
                    </div>
                    <span className={`font-mono text-[10px] shrink-0 ${n.sentimentScore > 0 ? "text-emerald-300" : n.sentimentScore < 0 ? "text-rose-300" : "text-slate-400"}`}>
                      {n.sentimentScore > 0 ? "+" : ""}{n.sentimentScore.toFixed(2)}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* PAGE 3: PAPER TRADING */}
      {page === "trading" && (
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
            <div className="rounded-lg border border-slate-800 bg-[#111722] p-3">
              <div className="text-[11px] text-slate-400">Cash Available</div>
              <div className="font-mono text-sm font-semibold text-slate-100">{fmtUsd(status.account.availableCashUsd)}</div>
            </div>
            <div className="rounded-lg border border-slate-800 bg-[#111722] p-3">
              <div className="text-[11px] text-slate-400">Positions Value</div>
              <div className="font-mono text-sm font-semibold text-slate-100">{fmtUsd(status.account.positionsValueUsd)}</div>
            </div>
            <div className="rounded-lg border border-slate-800 bg-[#111722] p-3">
              <div className="text-[11px] text-slate-400">Fees + Slippage</div>
              <div className="font-mono text-sm font-semibold text-amber-300">{fmtUsd(status.account.totalFeesUsd + status.account.totalSlippageUsd)}</div>
            </div>
            <div className="rounded-lg border border-slate-800 bg-[#111722] p-3">
              <div className="text-[11px] text-slate-400">Ledger Reconciliation</div>
              <div className={`font-mono text-sm font-semibold flex items-center gap-1 ${status.account.reconciled ? "text-emerald-300" : "text-rose-300"}`}>
                {status.account.reconciled ? <CheckCircle2 className="h-3.5 w-3.5" /> : <AlertTriangle className="h-3.5 w-3.5" />}
                {status.account.reconciled ? "Balanced" : `Diff $${status.account.reconciliationDiffUsd.toFixed(2)}`}
              </div>
            </div>
          </div>

          <div className="rounded-lg border border-slate-800 bg-[#111722] p-4 overflow-x-auto">
            <h3 className="mb-2 text-xs font-semibold text-slate-200">{isFa ? "پوزیشن‌های باز اسپات (شبیه‌سازی)" : "Open Spot Positions (Simulated)"}</h3>
            {status.positions.length === 0 ? (
              <p className="text-xs text-slate-500">No open virtual positions.</p>
            ) : (
              <table className="w-full text-left text-xs font-mono tabular-nums">
                <thead className="border-b border-slate-800 text-[10px] uppercase text-slate-400">
                  <tr><th className="py-1.5">Symbol</th><th>Qty</th><th>Entry</th><th>Current</th><th>SL / TP</th><th>Unrealized</th></tr>
                </thead>
                <tbody>
                  {status.positions.map((p) => (
                    <tr key={p.symbol} className="border-b border-slate-800/60">
                      <td className="py-1.5 font-semibold text-slate-100">{p.symbol}</td>
                      <td>{p.quantity.toFixed(5)}</td>
                      <td>{fmtUsd(p.avgEntryPrice)}</td>
                      <td>{fmtUsd(p.currentPrice)}</td>
                      <td className="text-slate-400">{fmtUsd(Math.max(p.stopLossPrice, p.trailingStopPrice))} / {fmtUsd(p.takeProfitPrice)}</td>
                      <td className={p.unrealizedPnlUsd >= 0 ? "text-emerald-300" : "text-rose-300"}>{fmtUsd(p.unrealizedPnlUsd, true)} ({fmtPct(p.unrealizedPnlPct, true)})</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>

          <div className="rounded-lg border border-slate-800 bg-[#111722] p-4 overflow-x-auto">
            <h3 className="mb-2 text-xs font-semibold text-slate-200">{isFa ? "تاریخچه معاملات بسته‌شده" : "Closed Trades & Immutable Orders"}</h3>
            {!trades ? (
              <p className="text-xs text-slate-500">Loading ledger...</p>
            ) : trades.closedTrades.length === 0 ? (
              <p className="text-xs text-slate-500">No closed trades yet. ({trades.orders.length} orders logged, {trades.ledger.length} ledger entries)</p>
            ) : (
              <table className="w-full text-left text-xs font-mono tabular-nums">
                <thead className="border-b border-slate-800 text-[10px] uppercase text-slate-400">
                  <tr><th className="py-1.5">Symbol</th><th>Strategy</th><th>Entry</th><th>Exit</th><th>Costs</th><th>Net PnL</th></tr>
                </thead>
                <tbody>
                  {trades.closedTrades.slice(0, 25).map((t) => (
                    <tr key={t.id} className="border-b border-slate-800/60">
                      <td className="py-1.5 text-slate-100">{t.symbol}</td>
                      <td className="text-slate-400">{t.strategyId}</td>
                      <td>{fmtUsd(t.entryPrice)}</td>
                      <td>{fmtUsd(t.exitPrice)}</td>
                      <td className="text-amber-300">{fmtUsd(t.feesUsd + t.slippageUsd)}</td>
                      <td className={t.netPnlUsd >= 0 ? "text-emerald-300" : "text-rose-300"}>{fmtUsd(t.netPnlUsd, true)} ({fmtPct(t.returnPct, true)})</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </div>
      )}

      {/* PAGE 4: AI BRAIN */}
      {page === "brain" && (
        <div className="space-y-4">
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <div className="rounded-lg border border-slate-800 bg-[#111722] p-4 space-y-2 text-xs">
              <div className="flex items-center justify-between">
                <h3 className="font-semibold text-slate-200">{isFa ? "معماری شبکه عصبی" : "Neural Network Architecture"}</h3>
                <span className="font-mono text-[10px] text-sky-300">CPU-Only · &lt;512MB RAM</span>
              </div>
              <div className="rounded border border-slate-800 bg-[#0B0F14] p-3 font-mono text-[11px] space-y-1 text-slate-300">
                <div>Primary: MLP [20 → 32 → 16] ReLU · AdamW · L2</div>
                <div>Heads: Direction (DOWN/NEUTRAL/UP) + Return + Risk/Vol</div>
                <div>Baseline: Online Linear SGD (partial_fit)</div>
                <div>Bandit: Conservative LinUCB (5 strategies)</div>
                <div>Ensemble Weights: MLP {Math.round(status.ensembleWeights.mlp * 100)}% · SGD {Math.round(status.ensembleWeights.sgd * 100)}% · Strat {Math.round(status.ensembleWeights.strategy * 100)}%</div>
              </div>
              {models?.canRollback && (
                <button type="button" onClick={() => void handleRollback()} className="flex items-center gap-1.5 rounded border border-amber-500/40 bg-amber-500/10 px-3 py-1.5 text-xs text-amber-200 hover:bg-amber-500/20">
                  <RotateCcw className="h-3.5 w-3.5" />
                  Rollback to Previous Champion
                </button>
              )}
            </div>

            <div className="rounded-lg border border-slate-800 bg-[#111722] p-4 space-y-2 text-xs">
              <h3 className="font-semibold text-slate-200">Champion vs Baseline Accuracy</h3>
              <div className="grid grid-cols-2 gap-2 font-mono">
                <div className="rounded border border-slate-800 bg-[#0B0F14] p-2.5">
                  <div className="text-[10px] text-slate-400">MLP Directional Acc</div>
                  <div className="text-base font-semibold text-sky-300">{fmtPct(status.analytics.directionalAccuracyPct)}</div>
                </div>
                <div className="rounded border border-slate-800 bg-[#0B0F14] p-2.5">
                  <div className="text-[10px] text-slate-400">SGD Baseline Acc</div>
                  <div className="text-base font-semibold text-slate-200">{fmtPct(status.analytics.sgdDirectionalAccuracyPct)}</div>
                </div>
                <div className="rounded border border-slate-800 bg-[#0B0F14] p-2.5">
                  <div className="text-[10px] text-slate-400">Brier Score (lower=better)</div>
                  <div className="text-base font-semibold text-slate-100">{status.analytics.brierScore?.toFixed(3) ?? "n/a"}</div>
                </div>
                <div className="rounded border border-slate-800 bg-[#0B0F14] p-2.5">
                  <div className="text-[10px] text-slate-400">Calibration Error</div>
                  <div className="text-base font-semibold text-slate-100">{status.analytics.calibrationError?.toFixed(3) ?? "n/a"}</div>
                </div>
              </div>
            </div>
          </div>

          <div className="rounded-lg border border-slate-800 bg-[#111722] p-4 overflow-x-auto">
            <h3 className="mb-2 text-xs font-semibold text-slate-200">Model Versions & Roles</h3>
            <table className="w-full text-left text-xs font-mono">
              <thead className="border-b border-slate-800 text-[10px] uppercase text-slate-400">
                <tr><th className="py-1.5">Version</th><th>Role</th><th>Samples</th><th>Resolved</th><th>Brier</th><th>Note</th></tr>
              </thead>
              <tbody>
                {(models?.modelVersions ?? [status.activeChampion, status.activeChallenger].filter(Boolean) as AatModelVersionMeta[]).map((v) => (
                  <tr key={v.version} className="border-b border-slate-800/60">
                    <td className="py-1.5 text-slate-100">{v.version}</td>
                    <td><span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px]">{v.role}</span></td>
                    <td>{v.trainedSamples}</td>
                    <td>{v.resolvedPredictions}</td>
                    <td>{v.brierScore.toFixed(3)}</td>
                    <td className="font-sans text-[11px] text-slate-400">{v.statusNote}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* PAGE 5: LEARNING LAB */}
      {page === "learning" && (
        <div className="space-y-4">
          <div className="rounded-lg border border-slate-800 bg-[#111722] p-4">
            <div className="mb-2 flex items-center justify-between text-xs">
              <span className="font-semibold text-slate-200">Delayed Outcome Reward History</span>
              <span className="font-mono text-[11px] text-slate-400">
                Scaler obs: {learning?.scalerCount ?? 0} · Champ samples: {learning?.championTrainedSamples ?? 0}
              </span>
            </div>
            <MiniLineChart values={rewardVals} color="#34d399" height={130} label="No resolved horizons yet (1h/4h/24h labels resolve strictly after close)." />
          </div>

          <div className="rounded-lg border border-slate-800 bg-[#111722] p-4 overflow-x-auto">
            <h3 className="mb-2 text-xs font-semibold text-slate-200">Training Runs Audit</h3>
            {!learning || learning.trainingRuns.length === 0 ? (
              <p className="text-xs text-slate-500">No training runs yet.</p>
            ) : (
              <table className="w-full text-left text-xs font-mono">
                <thead className="border-b border-slate-800 text-[10px] uppercase text-slate-400">
                  <tr><th className="py-1.5">Time UTC</th><th>Kind</th><th>Samples</th><th>Loss</th><th>Duration</th></tr>
                </thead>
                <tbody>
                  {learning.trainingRuns.slice(0, 15).map((r) => (
                    <tr key={r.id} className="border-b border-slate-800/60">
                      <td className="py-1.5 text-slate-400">{r.timestampUtc.slice(0, 19).replace("T", " ")}</td>
                      <td>{r.kind}</td>
                      <td>{r.samplesUsed}</td>
                      <td>{r.lossBefore.toFixed(3)} → {r.lossAfter.toFixed(3)}</td>
                      <td>{r.durationMs}ms</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>

          <div className="rounded-lg border border-slate-800 bg-[#111722] p-4 overflow-x-auto">
            <h3 className="mb-2 text-xs font-semibold text-slate-200">
              Predictions vs Actual Outcomes ({preds?.resolvedCount ?? 0} resolved / {preds?.pendingCount ?? 0} pending)
            </h3>
            {!preds || preds.predictions.length === 0 ? (
              <p className="text-xs text-slate-500">No predictions stored yet.</p>
            ) : (
              <table className="w-full text-left text-xs font-mono">
                <thead className="border-b border-slate-800 text-[10px] uppercase text-slate-400">
                  <tr><th className="py-1.5">Symbol</th><th>Horizon</th><th>MLP Pred</th><th>Actual</th><th>Status</th><th>Reward</th></tr>
                </thead>
                <tbody>
                  {preds.predictions.slice(0, 20).map((p) => (
                    <tr key={p.id} className="border-b border-slate-800/60">
                      <td className="py-1.5 text-slate-100">{p.symbol}</td>
                      <td>{p.horizon}</td>
                      <td>{p.predictedDirection} ({Math.round(p.confidence * 100)}%)</td>
                      <td>{p.actualDirection ?? "—"}</td>
                      <td className={p.status === "RESOLVED" ? (p.directionCorrect ? "text-emerald-300" : "text-rose-300") : "text-amber-300"}>{p.status}</td>
                      <td>{p.rewardScore !== null ? p.rewardScore.toFixed(3) : "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </div>
      )}

      {/* PAGE 6: STRATEGIES */}
      {page === "strategies" && (
        <div className="rounded-lg border border-slate-800 bg-[#111722] p-4 overflow-x-auto">
          <div className="mb-3 flex items-center justify-between">
            <h3 className="text-xs font-semibold text-slate-200">Approved Spot Strategies + LinUCB Bandit Pulls</h3>
            <span className="font-mono text-[11px] text-slate-400">NO_TRADE rate: {fmtPct(status.analytics.noTradeRatePct)}</span>
          </div>
          <table className="w-full text-left text-xs font-mono">
            <thead className="border-b border-slate-800 text-[10px] uppercase text-slate-400">
              <tr><th className="py-1.5">Strategy</th><th>Signals</th><th>Trades</th><th>Win Rate</th><th>Net PnL</th><th>Bandit Pulls</th><th>Avg Reward</th></tr>
            </thead>
            <tbody>
              {status.strategyStats.map((st) => {
                const b = status.banditSummary.find((x) => x.strategyId === st.strategyId);
                return (
                  <tr key={st.strategyId} className="border-b border-slate-800/60">
                    <td className="py-2 font-semibold text-slate-100">{st.strategyId}</td>
                    <td>{st.signalsGenerated}</td>
                    <td>{st.tradesExecuted}</td>
                    <td>{fmtPct(st.winRatePct)}</td>
                    <td className={st.totalPnlUsd >= 0 ? "text-emerald-300" : "text-rose-300"}>{fmtUsd(st.totalPnlUsd, true)}</td>
                    <td>{b?.pulls ?? 0}</td>
                    <td>{(b?.avgReward ?? 0).toFixed(3)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {/* PAGE 7: PORTFOLIO ANALYTICS */}
      {page === "analytics" && (
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
            {[
              { label: "Sharpe Ratio", val: status.analytics.sharpeRatio?.toFixed(2) ?? "n/a" },
              { label: "Sortino Ratio", val: status.analytics.sortinoRatio?.toFixed(2) ?? "n/a" },
              { label: "Calmar Ratio", val: status.analytics.calmarRatio?.toFixed(2) ?? "n/a" },
              { label: "Profit Factor", val: status.analytics.profitFactor?.toFixed(2) ?? "n/a" },
              { label: "Expectancy / Trade", val: fmtUsd(status.analytics.expectancyUsd, true) },
              { label: "Turnover Ratio", val: `${status.analytics.turnoverRatio.toFixed(2)}x` },
              { label: "Avg Win / Loss", val: `${fmtUsd(status.analytics.avgProfitUsd)} / ${fmtUsd(status.analytics.avgLossUsd)}` },
              { label: "Total Friction Costs", val: fmtUsd(status.analytics.totalCostsUsd) },
            ].map((m) => (
              <div key={m.label} className="rounded-lg border border-slate-800 bg-[#111722] p-3">
                <div className="text-[11px] text-slate-400">{m.label}</div>
                <div className="mt-1 font-mono text-sm font-semibold text-slate-100">{m.val}</div>
              </div>
            ))}
          </div>
          <div className="rounded-lg border border-slate-800 bg-[#111722] p-4">
            <h3 className="mb-2 text-xs font-semibold text-slate-200">Drawdown Curve (%)</h3>
            <MiniLineChart values={ddVals} color="#fb7185" height={130} label="Awaiting drawdown curve data." />
          </div>
        </div>
      )}

      {/* PAGE 8: AI REPORTS */}
      {page === "reports" && (
        <div className="space-y-4">
          <div className="flex flex-wrap gap-2">
            {(["DAILY", "WEEKLY", "MATURITY"] as const).map((p) => (
              <button key={p} type="button" disabled={busy} onClick={() => void handleGenerateReport(p)} className="rounded-md border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs text-slate-200 hover:bg-slate-700 disabled:opacity-50">
                Generate {p} Report
              </button>
            ))}
          </div>
          {status.reports.length === 0 ? (
            <div className="rounded-lg border border-slate-800 bg-[#111722] p-6 text-center text-xs text-slate-400">
              No reports generated yet.
            </div>
          ) : (
            <div className="space-y-3">
              {status.reports.map((rep) => (
                <div key={rep.id} className="rounded-lg border border-slate-800 bg-[#111722] p-4 space-y-2 text-xs">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-slate-100">{isFa ? rep.titleFa : rep.titleEn}</span>
                    <span className="font-mono text-[10px] text-slate-400">{rep.createdAtUtc.slice(0, 16).replace("T", " ")} UTC</span>
                  </div>
                  <p className="text-slate-300">{isFa ? rep.summaryFa : rep.summaryEn}</p>
                  <div className="grid grid-cols-1 gap-2 md:grid-cols-2 text-[11px]">
                    <div className="rounded border border-emerald-500/20 bg-emerald-500/5 p-2 text-emerald-200">Bullish: {rep.bullishScenario}</div>
                    <div className="rounded border border-rose-500/20 bg-rose-500/5 p-2 text-rose-200">Bearish: {rep.bearishScenario}</div>
                  </div>
                  {rep.riskAlerts.length > 0 && (
                    <div className="text-[11px] text-amber-300">Risk Notes: {rep.riskAlerts.join(" · ")}</div>
                  )}
                  <div className="text-[10px] text-slate-500 italic">{rep.disclaimer}</div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* PAGE 9: SETTINGS */}
      {page === "settings" && (
        <div className="rounded-lg border border-slate-800 bg-[#111722] p-4 space-y-4 text-xs">
          <div className="flex items-center gap-2 text-emerald-300">
            <ShieldCheck className="h-4 w-4" />
            <span>Hardlocked invariants: PAPER_TRADING only · Spot long-only · Zero leverage · Zero real orders</span>
          </div>
          <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
            <label className="space-y-1">
              <span className="text-slate-400">Decision Timeframe</span>
              <select value={draft.decisionTimeframe ?? "1h"} onChange={(e) => setDraft({ ...draft, decisionTimeframe: e.target.value as AatConfig["decisionTimeframe"] })} className="w-full rounded border border-slate-700 bg-[#0B0F14] px-2.5 py-1.5 font-mono text-slate-100">
                <option value="15m">15m</option>
                <option value="1h">1h</option>
                <option value="4h">4h</option>
                <option value="1d">1d</option>
              </select>
            </label>
            <label className="space-y-1">
              <span className="text-slate-400">Max Position Allocation (%)</span>
              <input type="number" step="0.01" min="0.05" max="0.25" value={draft.maxPositionAllocation ?? 0.15} onChange={(e) => setDraft({ ...draft, maxPositionAllocation: Number(e.target.value) })} className="w-full rounded border border-slate-700 bg-[#0B0F14] px-2.5 py-1.5 font-mono text-slate-100" />
            </label>
            <label className="space-y-1">
              <span className="text-slate-400">Min Cash Reserve (%)</span>
              <input type="number" step="0.05" min="0.10" max="0.60" value={draft.minCashReserve ?? 0.20} onChange={(e) => setDraft({ ...draft, minCashReserve: Number(e.target.value) })} className="w-full rounded border border-slate-700 bg-[#0B0F14] px-2.5 py-1.5 font-mono text-slate-100" />
            </label>
            <label className="space-y-1">
              <span className="text-slate-400">Max Risk / Trade (fraction)</span>
              <input type="number" step="0.001" min="0.001" max="0.02" value={draft.maxRiskPerTrade ?? 0.005} onChange={(e) => setDraft({ ...draft, maxRiskPerTrade: Number(e.target.value) })} className="w-full rounded border border-slate-700 bg-[#0B0F14] px-2.5 py-1.5 font-mono text-slate-100" />
            </label>
            <label className="space-y-1">
              <span className="text-slate-400">Trading Fee (bps)</span>
              <input type="number" min="0" max="50" value={draft.tradingFeeBps ?? 10} onChange={(e) => setDraft({ ...draft, tradingFeeBps: Number(e.target.value) })} className="w-full rounded border border-slate-700 bg-[#0B0F14] px-2.5 py-1.5 font-mono text-slate-100" />
            </label>
            <label className="space-y-1">
              <span className="text-slate-400">Slippage (bps)</span>
              <input type="number" min="0" max="50" value={draft.slippageBps ?? 5} onChange={(e) => setDraft({ ...draft, slippageBps: Number(e.target.value) })} className="w-full rounded border border-slate-700 bg-[#0B0F14] px-2.5 py-1.5 font-mono text-slate-100" />
            </label>
          </div>
          <label className="flex items-center gap-2 text-slate-300">
            <input type="checkbox" checked={Boolean(draft.newsEnabled)} onChange={(e) => setDraft({ ...draft, newsEnabled: e.target.checked })} />
            <span>Enable optional RSS headline sentiment baseline (never blocks trading)</span>
          </label>
          <button type="button" disabled={busy} onClick={() => void handleSaveSettings()} className="rounded-md border border-sky-500/40 bg-sky-500/15 px-4 py-1.5 text-xs font-medium text-sky-200 hover:bg-sky-500/25 disabled:opacity-50">
            Save AAT Settings
          </button>
        </div>
      )}
    </div>
  );
};
