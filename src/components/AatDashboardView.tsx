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
  AlertTriangle,
  BarChart3,
  Brain,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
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
  SlidersHorizontal,
  Terminal,
  BookOpen,
  Users,
  Zap,
} from "lucide-react";
import { AatDeskPanels, type AatDeskSubTab } from "./AatDeskPanels";
import { AatCalibrationPanel } from "./AatCalibrationPanel";
import {
  DEFAULT_AAT_LEARNING_CALIBRATION,
  type AatClosedTradeRecord,
  type AatConfig,
  type AatLedgerEntry,
  type AatModelVersionMeta,
  type AatOrderRecord,
  type AatPredictionRecord,
  type AatPromotionAuditRecord,
  type AatStatusPayload,
  type AatTrainingRunRecord,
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
import {
  labelAction,
  labelMaturity,
  labelRecovery,
  labelStrategy,
  type UiMode,
} from "../lib/uxLabels";

type AatSubPage =
  | "overview"
  | "market"
  | "trading"
  | "brain"
  | "learning"
  | "strategies"
  | "analytics"
  | "reports"
  | "calibration"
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

function maturityTextTone(state: AatStatusPayload["maturityState"]): string {
  switch (state) {
    case "MATURE_RESEARCH_AGENT":
    case "PROVISIONALLY_VALIDATED":
      return "text-rm-jade-ink";
    case "EVALUATING":
    case "EXPERIMENTING":
    case "LEARNING":
    case "DATA_COLLECTION":
      return "text-rm-accent";
    case "DEGRADED":
    case "ERROR":
      return "text-rm-crimson-ink";
    case "PAUSED":
      return "text-rm-amber-ink";
    default:
      return "text-rm-body";
  }
}

function MiniLineChart({
  values,
  secondary,
  height = 140,
  color = "var(--accent-primary)",
  secondaryColor = "var(--text-subtle)",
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
      <div className="flex items-center justify-center rounded-md border border-rm-border/80 bg-rm-canvas text-xs text-rm-subtle" style={{ height }}>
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
    <svg viewBox={`0 0 ${w} ${height}`} className="w-full rounded-md border border-rm-border/80 bg-rm-canvas" style={{ height }} preserveAspectRatio="none">
      {secondary && secondary.length === values.length && (
        <polyline fill="none" stroke={secondaryColor} strokeWidth="1.5" strokeDasharray="4 4" points={toPts(secondary)} />
      )}
      <polyline fill="none" stroke={color} strokeWidth="2.2" points={toPts(values)} />
    </svg>
  );
}

export interface AatDashboardViewProps {
  lang: "en" | "fa";
  uiMode?: UiMode;
  onOpenTechDrawer?: () => void;
  onStatusLoaded?: (status: AatStatusPayload | null) => void;
  openDeskRequestNonce?: number;
  openCalibrationRequestNonce?: number;
  onOpenArena?: () => void;
}

export const AatDashboardView: React.FC<AatDashboardViewProps> = ({
  lang,
  uiMode = "simple",
  onOpenTechDrawer,
  onStatusLoaded,
  openDeskRequestNonce = 0,
  openCalibrationRequestNonce = 0,
  onOpenArena,
}) => {
  const isFa = lang === "fa";
  const isAdvanced = uiMode === "advanced";
  const [page, setPage] = useState<AatSubPage>("overview");
  const [showAdvancedTools, setShowAdvancedTools] = useState<boolean>(false);
  const [status, setStatus] = useState<AatStatusPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    if (openDeskRequestNonce > 0) {
      setShowAdvancedTools(true);
      setPage("agent_desk");
    }
  }, [openDeskRequestNonce]);

  useEffect(() => {
    if (openCalibrationRequestNonce > 0) {
      setPage("calibration");
    }
  }, [openCalibrationRequestNonce]);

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
      onStatusLoaded?.(s);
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
  }, [onStatusLoaded]);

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

  const handleManualResumeLearning = async () => {
    if (!status) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const currentCal = status.config.learningCalibration ?? DEFAULT_AAT_LEARNING_CALIBRATION;
      const next = await updateAatSettings({
        learningCalibration: {
          ...currentCal,
          learningControlMode: "MANUAL",
          manualLearningEnabled: true,
        },
      });
      setStatus(next);
      onStatusLoaded?.(next);
      setNotice(
        isFa
          ? "حالت کنترل دستی فعال شد و یادگیری آنلاین بدون توقف خودکار ادامه می‌یابد."
          : "Manual learning control enabled; online learning will continue without auto-pauses."
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to resume learning manually.");
    } finally {
      setBusy(false);
    }
  };

  const primaryPages = useMemo<Array<{ id: AatSubPage; labelEn: string; labelFa: string }>>(
    () => [
      { id: "overview", labelEn: "Summary", labelFa: "خلاصه" },
      { id: "trading", labelEn: "Trades", labelFa: "معاملات" },
      { id: "learning", labelEn: "Performance & Learning", labelFa: "عملکرد و یادگیری" },
      { id: "calibration", labelEn: "Calibration & Control", labelFa: "کالیبراسیون و کنترل یادگیری" },
      { id: "settings", labelEn: "Settings", labelFa: "تنظیمات" },
    ],
    []
  );

  const advancedPages = useMemo<Array<{ id: AatSubPage; labelEn: string; labelFa: string; icon: React.ReactNode }>>(
    () => [
      { id: "terminal", labelEn: "Trading Terminal", labelFa: "ترمینال معاملاتی", icon: <Terminal className="h-3.5 w-3.5" /> },
      { id: "agent_desk", labelEn: "8-Agent Desk", labelFa: "میز ۸ ایجنت", icon: <Users className="h-3.5 w-3.5" /> },
      { id: "strategy_center", labelEn: "Strategy Center", labelFa: "مرکز استراتژی", icon: <Layers className="h-3.5 w-3.5" /> },
      { id: "risk_control", labelEn: "Risk Control", labelFa: "کنترل ریسک", icon: <ShieldCheck className="h-3.5 w-3.5" /> },
      { id: "execution", labelEn: "Execution", labelFa: "عمق اجرای سفارش", icon: <Zap className="h-3.5 w-3.5" /> },
      { id: "journal", labelEn: "Trade Journal", labelFa: "ژورنال معاملات", icon: <BookOpen className="h-3.5 w-3.5" /> },
      { id: "research_lab", labelEn: "Validation Lab", labelFa: "آزمایشگاه اعتبارسنجی", icon: <FlaskConical className="h-3.5 w-3.5" /> },
      { id: "market", labelEn: "Live Market & Feeds", labelFa: "سلامت بازار و نمادها", icon: <BarChart3 className="h-3.5 w-3.5" /> },
      { id: "brain", labelEn: "AI Brain", labelFa: "مغز هوش مصنوعی", icon: <Brain className="h-3.5 w-3.5" /> },
      { id: "strategies", labelEn: "Strategies & Bandit", labelFa: "استراتژی‌ها", icon: <Layers className="h-3.5 w-3.5" /> },
      { id: "analytics", labelEn: "Portfolio Analytics", labelFa: "تحلیل ریسک پورتفوی", icon: <Cpu className="h-3.5 w-3.5" /> },
      { id: "reports", labelEn: "Reports", labelFa: "گزارش‌ها", icon: <FileText className="h-3.5 w-3.5" /> },
    ],
    []
  );

  const isAdvancedSubPage = advancedPages.some((p) => p.id === page);
  const toolsExpanded = isAdvanced || showAdvancedTools || isAdvancedSubPage;

  if (loading && !status) {
    return (
      <div className="rounded-lg border border-rm-border bg-rm-surface p-8 text-center text-sm text-rm-muted">
        {isFa ? "در حال بارگذاری پلتفرم Autonomous AI Trader..." : "Loading Autonomous AI Trader (AAT) v1.0.0..."}
      </div>
    );
  }

  if (!status) {
    return (
      <div className="rounded-lg border border-rm-crimson/35 bg-rm-crimson/15 p-6 text-sm text-rm-crimson-ink">
        <p>{error || "AAT state unavailable."}</p>
        <button type="button" onClick={() => void loadCore()} className="mt-3 rounded-md border border-rm-border bg-rm-elevated px-3 py-1.5 text-xs text-rm-ink hover:bg-rm-border">
          {isFa ? "تلاش مجدد" : "Retry"}
        </button>
      </div>
    );
  }

  const eqVals = status.equityCurve.map((p) => p.equityUsd);
  const benchVals = status.equityCurve.map((p) => p.benchmarkBtcEquityUsd);
  const ddVals = status.equityCurve.map((p) => p.drawdownPct);
  const rewardVals = status.rewardHistory.slice().reverse().map((r) => r.reward);

  const maturityInfo = labelMaturity(status.maturityState, lang);
  const recoveryInfo = labelRecovery(status.recoveryState, lang);

  return (
    <div className="space-y-4" dir={isFa ? "rtl" : "ltr"}>
      {/* Clean Calm Header (Zero Pill Spam, Plain Language) */}
      <div className="rounded-lg border border-rm-border bg-rm-surface p-4 space-y-3">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <div className="space-y-1">
            <h2 className="font-display text-xl text-rm-ink">
              {isFa ? "ربات معامله‌گر مجازی (AAT)" : "Autonomous Virtual Trader (AAT)"}
            </h2>
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-rm-muted">
              <span className="text-rm-amber-ink">
                {isFa ? "فقط شبیه‌سازی (بدون پول واقعی)" : "Paper simulation only"}
              </span>
              <span aria-hidden="true" className="text-rm-subtle">·</span>
              <span className={maturityTextTone(status.maturityState)}>
                {maturityInfo.text}
              </span>
              <span aria-hidden="true" className="text-rm-subtle">·</span>
              <span
                data-testid="aat-recovery-state"
                className={recoveryInfo.tone === "ok" ? "text-rm-jade-ink" : "text-rm-crimson-ink"}
              >
                {recoveryInfo.text}
              </span>
              {status.lastCycleAtUtc && (
                <>
                  <span aria-hidden="true" className="text-rm-subtle">·</span>
                  <span>
                    {isFa ? "آخرین بررسی:" : "Last run:"}{" "}
                    <span dir="ltr" className="font-mono tabular-nums text-rm-body">
                      {status.lastCycleAtUtc.slice(11, 16)} UTC
                    </span>
                  </span>
                </>
              )}
            </div>
            {isAdvanced && (
              <div dir="ltr" className="text-[11px] font-mono tabular-nums text-rm-subtle">
                {status.accountId ? `acct:${status.accountId.slice(0, 12)}` : "default"} · v{status.stateVersion ?? 0} · {status.storageBackend} · {status.recoveryState ?? "READY"}
                {status.schedulerHealth?.globalKillSwitch ? " · GLOBAL KILL SWITCH ACTIVE" : ""}
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={busy || status.isCycleRunning || status.agentPaused || (status.recoveryState !== undefined && status.recoveryState !== "READY")}
              onClick={() => void handleRunCycle()}
              data-testid="aat-run-cycle-btn"
              className="inline-flex items-center gap-1.5 rounded-md bg-rm-accent px-3.5 py-1.5 text-xs font-semibold text-rm-accent-contrast hover:bg-rm-accent-hover disabled:opacity-50 whitespace-nowrap shrink-0 transition-colors"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${busy || status.isCycleRunning ? "animate-spin" : ""}`} />
              <span>{isFa ? "اجرای چرخه جدید" : "Run Cycle Now"}</span>
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleTogglePause()}
              className="inline-flex items-center gap-1.5 rounded-md border border-rm-border bg-rm-header px-3 py-1.5 text-xs text-rm-body hover:bg-rm-elevated disabled:opacity-50 whitespace-nowrap shrink-0 transition-colors"
            >
              {status.agentPaused ? <Play className="h-3.5 w-3.5 text-rm-jade" /> : <Pause className="h-3.5 w-3.5 text-rm-amber" />}
              <span>{status.agentPaused ? (isFa ? "ادامه فعالیت" : "Resume") : (isFa ? "توقف موقت" : "Pause")}</span>
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleKillSwitch()}
              className={`inline-flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-xs font-medium whitespace-nowrap shrink-0 transition-colors ${
                status.account.killSwitchTriggered
                  ? "border-rm-jade/40 bg-rm-jade/15 text-rm-jade-ink"
                  : "border-rm-crimson/40 bg-rm-crimson/12 text-rm-crimson-ink hover:bg-rm-crimson/20"
              }`}
            >
              <ShieldAlert className="h-3.5 w-3.5" />
              <span>{status.account.killSwitchTriggered ? (isFa ? "رفع توقف اضطراری" : "Clear Kill Switch") : (isFa ? "توقف اضطراری" : "Kill Switch")}</span>
            </button>
          </div>
        </div>

        {/* Plain-Language Actionable Alerts */}
        {status.recoveryState && status.recoveryState !== "READY" && (
          <div className="rounded-md border border-rm-crimson/35 bg-rm-crimson/15 px-3 py-2 text-xs text-rm-crimson-ink flex items-center justify-between gap-2">
            <span>
              {isFa
                ? "حالت ایمن فعال است و معاملات جدید تا بازیابی کامل حافظه متوقف شده‌اند."
                : "Safe mode is active. New trades are paused until storage integrity is restored."}
            </span>
            {onOpenTechDrawer && (
              <button
                type="button"
                onClick={onOpenTechDrawer}
                className="text-[11px] font-medium text-rm-ink underline whitespace-nowrap shrink-0"
              >
                {isFa ? "مشاهده جزئیات فنی" : "Tech details"}
              </button>
            )}
          </div>
        )}
        {status.learningDegraded && (
          <div
            data-testid="aat-drift-paused-banner"
            className="rounded-md border border-rm-amber/35 bg-rm-amber/15 px-3 py-2 text-xs text-rm-amber-ink flex flex-wrap items-center justify-between gap-2"
          >
            <span>
              {status.config.learningCalibration?.learningControlMode === "MANUAL"
                ? isFa
                  ? "یادگیری آنلاین به صورت دستی توسط شما متوقف شده است."
                  : "Online learning is paused by your manual control setting."
                : isFa
                  ? "یادگیری خودکار موقتاً متوقف شده تا مدل در شرایط جدید بازار بررسی شود."
                  : "Auto-learning is temporarily paused to protect against market shift."}
            </span>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleManualResumeLearning()}
                data-testid="aat-manual-resume-learning-btn"
                className="rounded border border-rm-amber/50 bg-rm-surface px-2.5 py-1 text-[11px] font-semibold text-rm-ink hover:border-rm-accent hover:text-rm-accent disabled:opacity-50 whitespace-nowrap"
              >
                {isFa ? "ادامه دستی یادگیری" : "Resume Learning Manually"}
              </button>
              <button
                type="button"
                onClick={() => setPage("calibration")}
                data-testid="aat-open-calibration-banner-btn"
                className="rounded border border-rm-border bg-rm-header px-2.5 py-1 text-[11px] font-medium text-rm-ink hover:border-rm-accent whitespace-nowrap"
              >
                {isFa ? "تنظیم و کالیبراسیون" : "Calibrate Controls"}
              </button>
              {onOpenTechDrawer && (
                <button
                  type="button"
                  onClick={onOpenTechDrawer}
                  className="text-[11px] font-medium text-rm-ink underline whitespace-nowrap shrink-0"
                >
                  {isFa ? "جزئیات فنی" : "Details"}
                </button>
              )}
            </div>
          </div>
        )}
        {isAdvanced && status.storageNotice && (
          <div className="rounded-md border border-rm-amber/30 bg-rm-amber/10 px-3 py-1.5 text-[11px] text-rm-amber-ink">
            {status.storageNotice}
          </div>
        )}
        {notice && (
          <div className="rounded-md border border-rm-jade/35 bg-rm-jade/12 px-3 py-1.5 text-xs text-rm-jade-ink">
            {notice}
          </div>
        )}
        {error && (
          <div className="rounded-md border border-rm-crimson/35 bg-rm-crimson/12 px-3 py-1.5 text-xs text-rm-crimson-ink">
            {error}
          </div>
        )}

        {/* Primary Navigation: Collapsed from 16 tabs → 4 clear tabs + Optional Advanced Tools toggle */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-rm-border pt-3">
          <nav className="flex flex-wrap items-center gap-1" aria-label={isFa ? "بخش‌های ربات مجازی" : "AAT sections"}>
            {primaryPages.map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => setPage(p.id)}
                className={`rounded-md px-3 py-1.5 text-xs font-medium whitespace-nowrap shrink-0 transition-colors ${
                  page === p.id
                    ? "bg-rm-elevated text-rm-accent"
                    : "text-rm-muted hover:bg-rm-elevated/60 hover:text-rm-body"
                }`}
              >
                {isFa ? p.labelFa : p.labelEn}
              </button>
            ))}
          </nav>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setShowAdvancedTools((v) => !v)}
              data-testid="aat-toggle-advanced-tools-btn"
              className="inline-flex items-center gap-1.5 rounded-md border border-rm-border bg-rm-header px-2.5 py-1.5 text-xs text-rm-body hover:border-rm-border-strong hover:text-rm-ink whitespace-nowrap shrink-0 transition-colors"
            >
              <SlidersHorizontal className="h-3.5 w-3.5" />
              <span>{isFa ? "ابزارهای تخصصی و فنی" : "Advanced Tools"}</span>
              {toolsExpanded ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
            </button>
          </div>
        </div>

        {/* Expandable Advanced & Institutional Quant Desk Navigation (Zero Feature Loss) */}
        {toolsExpanded && (
          <nav
            className="flex flex-wrap gap-1 rounded-md border border-rm-border/80 bg-rm-header p-2"
            aria-label={isFa ? "ابزارهای تخصصی ربات" : "Advanced AAT tools"}
          >
            {advancedPages.map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => setPage(p.id)}
                className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-medium whitespace-nowrap shrink-0 transition-colors ${
                  page === p.id
                    ? "bg-rm-accent/18 text-rm-accent"
                    : "text-rm-muted hover:bg-rm-elevated hover:text-rm-body"
                }`}
              >
                {p.icon}
                <span>{isFa ? p.labelFa : p.labelEn}</span>
              </button>
            ))}
          </nav>
        )}
      </div>

      {/* Institutional Quant Desk Sub-Panels */}
      {(page === "terminal" ||
        page === "strategy_center" ||
        page === "risk_control" ||
        page === "execution" ||
        page === "journal" ||
        page === "agent_desk" ||
        page === "research_lab") && <AatDeskPanels tab={page} lang={lang} />}

      {/* TAB 1: SUMMARY (Calm & Easy to Understand) */}
      {page === "overview" && (
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            {[
              {
                label: isFa ? "سرمایه اولیه مجازی" : "Starting Capital",
                val: fmtUsd(status.account.initialBalanceUsd),
                sub: isFa ? "پول مجازی شبیه‌سازی" : "Virtual balance",
              },
              {
                label: isFa ? "ارزش فعلی حساب" : "Current Equity",
                val: fmtUsd(status.account.totalEquityUsd),
                cls: status.analytics.totalReturnPct >= 0 ? "text-rm-jade-ink" : "text-rm-crimson-ink",
                sub: `${fmtPct(status.analytics.totalReturnPct, true)} ${isFa ? "سود/زیان کل" : "total return"}`,
              },
              {
                label: isFa ? "سود و زیان معاملات" : "Realized / Open PnL",
                val: fmtUsd(status.account.realizedPnlUsd + status.account.unrealizedPnlUsd, true),
                cls: status.account.realizedPnlUsd + status.account.unrealizedPnlUsd >= 0 ? "text-rm-jade-ink" : "text-rm-crimson-ink",
                sub: `${status.analytics.closedTrades} ${isFa ? "بسته" : "closed"} · ${fmtPct(status.analytics.winRatePct)} ${isFa ? "نرخ برد" : "win"}`,
              },
              {
                label: isFa ? "معاملات باز" : "Open Positions",
                val: `${status.positions.length} / ${status.config.maxOpenPositions}`,
                cls: status.account.currentDrawdownPct > 5 ? "text-rm-amber-ink" : "text-rm-ink",
                sub: `${isFa ? "بیشترین افت:" : "Max DD:"} ${fmtPct(status.account.maxDrawdownPct)}`,
              },
            ].map((k) => (
              <div key={k.label} className="rounded-lg border border-rm-border bg-rm-surface p-4 space-y-1">
                <div className="text-xs text-rm-muted">{k.label}</div>
                <div dir="ltr" className={`font-mono tabular-nums text-lg font-semibold ${k.cls || "text-rm-ink"}`}>{k.val}</div>
                <div className="text-[11px] text-rm-subtle">{k.sub}</div>
              </div>
            ))}
          </div>

          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <div className="rounded-lg border border-rm-border bg-rm-surface p-4 space-y-2">
              <div className="flex items-center justify-between text-xs">
                <span className="font-semibold text-rm-ink">{isFa ? "روند تغییر سرمایه در برابر بیت‌کوین" : "Equity Curve vs Bitcoin"}</span>
                <span className="text-[11px] text-rm-muted">
                  {isFa ? "طلایی: ربات · خط‌چین: BTC" : "Gold: Bot · Dashed: BTC"}
                </span>
              </div>
              <MiniLineChart
                values={eqVals}
                secondary={benchVals}
                label={isFa ? "با اجرای چند چرخه، نمودار رشد سرمایه اینجا نمایش داده می‌شود." : "Run a few cycles to plot the equity curve."}
              />
            </div>

            <div className="rounded-lg border border-rm-border bg-rm-surface p-4 space-y-3">
              <div>
                <div className="text-xs font-semibold text-rm-ink">{isFa ? "پیشرفت آمادگی و یادگیری ربات" : "Readiness & Learning Progress"}</div>
                <p className="text-[11px] text-rm-muted mt-0.5">{maturityInfo.hint || (isFa ? "ربات پس از تکمیل شواهد کافی آماده ارزیابی نهایی می‌شود." : "Progress is strictly evidence-based.")}</p>
              </div>
              {[
                { label: isFa ? "معاملات بسته‌شده" : "Closed Trades", cur: status.analytics.closedTrades, target: status.config.minClosedTradesForMaturity },
                { label: isFa ? "روزهای فعالیت و ارزیابی" : "Evaluation Days", cur: status.analytics.evaluationDays, target: status.config.minEvaluationDaysForMaturity },
                { label: isFa ? "تنوع شرایط بازار دیده‌شده" : "Market Conditions Observed", cur: status.analytics.distinctRegimesObserved.length, target: status.config.minDistinctRegimesForMaturity },
              ].map((g) => (
                <div key={g.label} className="space-y-1">
                  <div className="flex justify-between text-xs">
                    <span className="text-rm-body">{g.label}</span>
                    <span dir="ltr" className="font-mono tabular-nums text-rm-ink">{g.cur} / {g.target}</span>
                  </div>
                  <div className="h-1.5 w-full rounded-full bg-rm-elevated">
                    <div className="h-1.5 rounded-full bg-rm-accent transition-all" style={{ width: `${Math.min(100, (g.cur / Math.max(1, g.target)) * 100)}%` }} />
                  </div>
                </div>
              ))}
            </div>
          </div>

          <div className="rounded-lg border border-rm-border bg-rm-surface p-4 space-y-3">
            <h3 className="text-xs font-semibold text-rm-ink">{isFa ? "آخرین تصمیم‌های ربات" : "Latest Decisions"}</h3>
            {status.latestDecisions.length === 0 ? (
              <div className="rounded-md border border-dashed border-rm-border bg-rm-canvas p-6 text-center space-y-2.5">
                <p className="text-xs text-rm-muted">
                  {isFa
                    ? "هنوز چرخه‌ای اجرا نشده است. با دکمه زیر اولین بررسی زنده را شروع کنید تا ربات بازار را تحلیل کند."
                    : "No cycles have been run yet. Start the first live check so the bot can evaluate the market."}
                </p>
                <button
                  type="button"
                  disabled={busy || status.isCycleRunning || status.agentPaused}
                  onClick={() => void handleRunCycle()}
                  className="rounded-md bg-rm-accent px-3.5 py-1.5 text-xs font-semibold text-rm-accent-contrast hover:bg-rm-accent-hover disabled:opacity-50"
                >
                  {isFa ? "اجرای اولین چرخه" : "Run First Cycle"}
                </button>
              </div>
            ) : (
              <div className="divide-y divide-rm-border/70">
                {status.latestDecisions.slice(0, 6).map((d) => {
                  const act = labelAction(d.action, lang);
                  return (
                    <div key={d.id} className="py-2.5 first:pt-0 last:pb-0 text-xs space-y-1">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                          <span dir="ltr" className="font-mono font-semibold text-rm-ink">{d.symbol}</span>
                          <span className={act.tone === "buy" ? "text-rm-jade-ink font-medium" : act.tone === "sell" ? "text-rm-crimson-ink font-medium" : "text-rm-body font-medium"}>
                            {act.text}
                          </span>
                          <span aria-hidden="true" className="text-rm-subtle">·</span>
                          <span className="text-rm-muted">{labelStrategy(d.strategyId, lang)}</span>
                          <span aria-hidden="true" className="text-rm-subtle">·</span>
                          <span dir="ltr" className="font-mono tabular-nums text-rm-muted">{Math.round(d.confidence * 100)}%</span>
                        </div>
                        <span dir="ltr" className="font-mono text-[11px] text-rm-subtle">{d.timestampUtc.slice(11, 16)} UTC</span>
                      </div>
                      <p className="text-[11px] text-rm-muted leading-relaxed">{d.reason}</p>
                      {!d.riskApproved && d.riskRejectionReason && (
                        <p className="text-[11px] text-rm-amber-ink">
                          {isFa ? "فیلتر ایمنی:" : "Risk check:"} {d.riskRejectionReason}
                        </p>
                      )}
                    </div>
                  );
                })}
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
              <div className="col-span-3 rounded-lg border border-rm-border bg-rm-surface p-6 text-center text-xs text-rm-muted">
                No market snapshot yet. Run a cycle to fetch validated Binance/Bybit spot candles.
              </div>
            ) : (
              status.marketHealth.map((h) => {
                const reg = status.regimes.find((r) => r.symbol === h.symbol);
                const isSuspended = (status.config.suspendedSymbols ?? []).includes(h.symbol);
                const lastClosedSec = status.lastProcessedClosedBarTimeBySymbol?.[h.symbol];
                return (
                  <div key={h.symbol} className="rounded-lg border border-rm-border bg-rm-surface p-4 space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono text-sm font-semibold text-rm-ink">{h.symbol}</span>
                      <div className="flex items-center gap-1.5">
                        {h.dataClassification && (
                          <span className={`rounded px-1.5 py-0.5 text-[10px] font-mono ${h.dataClassification === "LIVE" || h.dataClassification === "HISTORICAL" ? "bg-rm-accent/15 text-rm-accent" : "bg-rm-amber/15 text-rm-amber-ink"}`}>
                            {h.dataClassification}
                          </span>
                        )}
                        <span className={`rounded px-2 py-0.5 text-[10px] font-mono ${h.healthy ? "bg-rm-jade/15 text-rm-jade-ink" : "bg-rm-crimson/15 text-rm-crimson-ink"}`}>
                          {h.healthy ? "FRESH" : "STALE/ERR"}
                        </span>
                      </div>
                    </div>
                    <div className="font-mono tabular-nums text-lg font-semibold text-rm-ink">{h.lastPrice > 0 ? fmtUsd(h.lastPrice) : "—"}</div>
                    <div className="text-[11px] text-rm-muted space-y-0.5 font-mono">
                      <div>Provider: {h.provider} · Candles: {h.candleCount}</div>
                      <div>Age: {h.freshnessSec >= 0 ? `${h.freshnessSec}s` : "n/a"} · Spread: {h.spreadBpsEstimate.toFixed(1)} bps</div>
                      <div>Filtered: dup={h.duplicatesRemoved}, bad={h.malformedRejected}, gap={h.missingIntervals}, vol0={h.missingVolumeCount ?? 0}</div>
                      {lastClosedSec ? (
                        <div>Last Closed Bar: {new Date(lastClosedSec * 1000).toISOString().slice(0, 16).replace("T", " ")} UTC</div>
                      ) : null}
                    </div>
                    <div className="flex items-center justify-between pt-1">
                      <span className={`text-[10px] font-mono ${isSuspended ? "text-rm-crimson-ink" : "text-rm-subtle"}`}>
                        {isSuspended ? (isFa ? "معامله معلق" : "ENTRIES SUSPENDED") : (isFa ? "مجاز" : "ACTIVE")}
                      </span>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleToggleSuspendSymbol(h.symbol)}
                        className={`rounded border px-2 py-0.5 text-[10px] font-mono ${
                          isSuspended
                            ? "border-rm-jade/40 bg-rm-jade/12 text-rm-jade-ink"
                            : "border-rm-crimson/40 bg-rm-crimson/12 text-rm-crimson-ink"
                        }`}
                      >
                        {isSuspended ? (isFa ? "رفع تعلیق" : "Unsuspend") : (isFa ? "تعلیق نماد" : "Suspend")}
                      </button>
                    </div>
                    {reg && (
                      <div className="rounded border border-rm-border bg-rm-canvas p-2 text-[11px] text-rm-body">
                        <div className="font-mono text-rm-accent">{reg.regime}</div>
                        <div className="text-rm-muted">{isFa ? reg.descriptionFa : reg.description}</div>
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>
          {status.newsItems.length > 0 && (
            <div className="rounded-lg border border-rm-border bg-rm-surface p-4">
              <h3 className="mb-2 text-xs font-semibold text-rm-ink">{isFa ? "اخبار اختیاری و احساسات (بدون نشت آینده)" : "Optional Market Headlines (Anti-Lookahead Filtered)"}</h3>
              <div className="space-y-2">
                {status.newsItems.slice(0, 8).map((n) => (
                  <div key={n.id} className="flex items-start justify-between gap-3 rounded border border-rm-border/80 bg-rm-canvas p-2 text-xs">
                    <div>
                      <a href={n.url} target="_blank" rel="noreferrer" className="text-rm-body hover:text-rm-accent">{n.title}</a>
                      <div className="text-[10px] text-rm-subtle font-mono">{n.source} · {n.assets.join(", ")} · {n.publishedAtUtc.slice(0, 16).replace("T", " ")} UTC</div>
                    </div>
                    <span className={`font-mono text-[10px] shrink-0 ${n.sentimentScore > 0 ? "text-rm-jade-ink" : n.sentimentScore < 0 ? "text-rm-crimson-ink" : "text-rm-muted"}`}>
                      {n.sentimentScore > 0 ? "+" : ""}{n.sentimentScore.toFixed(2)}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* TAB 2: TRADES */}
      {page === "trading" && (
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
            <div className="rounded-lg border border-rm-border bg-rm-surface p-3">
              <div className="text-[11px] text-rm-muted">{isFa ? "موجودی نقد آزاد" : "Cash Available"}</div>
              <div dir="ltr" className="mt-1 font-mono tabular-nums text-sm font-semibold text-rm-ink">{fmtUsd(status.account.availableCashUsd)}</div>
            </div>
            <div className="rounded-lg border border-rm-border bg-rm-surface p-3">
              <div className="text-[11px] text-rm-muted">{isFa ? "ارزش پوزیشن‌های باز" : "Positions Value"}</div>
              <div dir="ltr" className="mt-1 font-mono tabular-nums text-sm font-semibold text-rm-ink">{fmtUsd(status.account.positionsValueUsd)}</div>
            </div>
            <div className="rounded-lg border border-rm-border bg-rm-surface p-3">
              <div className="text-[11px] text-rm-muted">{isFa ? "کارمزد و لغزش قیمت" : "Fees + Slippage"}</div>
              <div dir="ltr" className="mt-1 font-mono tabular-nums text-sm font-semibold text-rm-amber-ink">{fmtUsd(status.account.totalFeesUsd + status.account.totalSlippageUsd)}</div>
            </div>
            <div className="rounded-lg border border-rm-border bg-rm-surface p-3">
              <div className="text-[11px] text-rm-muted">{isFa ? "تراز حسابداری" : "Ledger Status"}</div>
              <div className={`mt-1 text-sm font-semibold flex items-center gap-1.5 ${status.account.reconciled ? "text-rm-jade-ink" : "text-rm-crimson-ink"}`}>
                {status.account.reconciled ? <CheckCircle2 className="h-3.5 w-3.5 shrink-0" /> : <AlertTriangle className="h-3.5 w-3.5 shrink-0" />}
                <span>{status.account.reconciled ? (isFa ? "تراز و سالم" : "Balanced") : `${isFa ? "اختلاف" : "Diff"} $${status.account.reconciliationDiffUsd.toFixed(2)}`}</span>
              </div>
            </div>
          </div>

          <div className="rounded-lg border border-rm-border bg-rm-surface p-4 overflow-x-auto">
            <h3 className="mb-2 text-xs font-semibold text-rm-ink">{isFa ? "معاملات باز (شبیه‌سازی اسپات)" : "Open Spot Positions (Simulated)"}</h3>
            {status.positions.length === 0 ? (
              <p className="text-xs text-rm-subtle">{isFa ? "در حال حاضر معامله بازی وجود ندارد." : "No open virtual positions."}</p>
            ) : (
              <table dir="ltr" className="w-full text-left text-xs font-mono tabular-nums">
                <thead className="border-b border-rm-border text-[10px] uppercase text-rm-muted">
                  <tr><th className="py-1.5">Symbol</th><th>Qty</th><th>Entry</th><th>Current</th><th>SL / TP</th><th>Unrealized</th></tr>
                </thead>
                <tbody>
                  {status.positions.map((p) => (
                    <tr key={p.symbol} className="border-b border-rm-border/60">
                      <td className="py-1.5 font-semibold text-rm-ink">{p.symbol}</td>
                      <td>{p.quantity.toFixed(5)}</td>
                      <td>{fmtUsd(p.avgEntryPrice)}</td>
                      <td>{fmtUsd(p.currentPrice)}</td>
                      <td className="text-rm-muted">{fmtUsd(Math.max(p.stopLossPrice, p.trailingStopPrice))} / {fmtUsd(p.takeProfitPrice)}</td>
                      <td className={p.unrealizedPnlUsd >= 0 ? "text-rm-jade-ink" : "text-rm-crimson-ink"}>{fmtUsd(p.unrealizedPnlUsd, true)} ({fmtPct(p.unrealizedPnlPct, true)})</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>

          <div className="rounded-lg border border-rm-border bg-rm-surface p-4 overflow-x-auto">
            <h3 className="mb-2 text-xs font-semibold text-rm-ink">{isFa ? "تاریخچه معاملات بسته‌شده" : "Closed Trades"}</h3>
            {!trades ? (
              <p className="text-xs text-rm-subtle">{isFa ? "در حال بارگذاری تاریخچه..." : "Loading ledger..."}</p>
            ) : trades.closedTrades.length === 0 ? (
              <p className="text-xs text-rm-subtle">
                {isFa
                  ? `هنوز معامله بسته‌شده‌ای ثبت نشده است (${trades.orders.length} سفارش ثبت‌شده).`
                  : `No closed trades yet. (${trades.orders.length} orders logged, ${trades.ledger.length} ledger entries)`}
              </p>
            ) : (
              <table dir="ltr" className="w-full text-left text-xs font-mono tabular-nums">
                <thead className="border-b border-rm-border text-[10px] uppercase text-rm-muted">
                  <tr><th className="py-1.5">Symbol</th><th>Strategy</th><th>Entry</th><th>Exit</th><th>Costs</th><th>Net PnL</th></tr>
                </thead>
                <tbody>
                  {trades.closedTrades.slice(0, 25).map((t) => (
                    <tr key={t.id} className="border-b border-rm-border/60">
                      <td className="py-1.5 text-rm-ink">{t.symbol}</td>
                      <td className="text-rm-muted font-sans">{labelStrategy(t.strategyId, lang)}</td>
                      <td>{fmtUsd(t.entryPrice)}</td>
                      <td>{fmtUsd(t.exitPrice)}</td>
                      <td className="text-rm-amber-ink">{fmtUsd(t.feesUsd + t.slippageUsd)}</td>
                      <td className={t.netPnlUsd >= 0 ? "text-rm-jade-ink" : "text-rm-crimson-ink"}>{fmtUsd(t.netPnlUsd, true)} ({fmtPct(t.returnPct, true)})</td>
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
            <div className="rounded-lg border border-rm-border bg-rm-surface p-4 space-y-2 text-xs">
              <div className="flex items-center justify-between">
                <h3 className="font-semibold text-rm-ink">{isFa ? "معماری شبکه عصبی" : "Neural Network Architecture"}</h3>
                <span className="font-mono text-[10px] text-rm-accent">CPU-Only · &lt;512MB RAM</span>
              </div>
              <div className="rounded border border-rm-border bg-rm-canvas p-3 font-mono text-[11px] space-y-1 text-rm-body">
                <div>Primary: MLP [20 → 32 → 16] ReLU · AdamW · L2</div>
                <div>Heads: Direction (DOWN/NEUTRAL/UP) + Return + Risk/Vol</div>
                <div>Baseline: Online Linear SGD (partial_fit)</div>
                <div>Bandit: Conservative LinUCB (5 strategies)</div>
                <div>Ensemble Weights: MLP {Math.round(status.ensembleWeights.mlp * 100)}% · SGD {Math.round(status.ensembleWeights.sgd * 100)}% · Strat {Math.round(status.ensembleWeights.strategy * 100)}%</div>
              </div>
              {models?.canRollback && (
                <button type="button" onClick={() => void handleRollback()} className="flex items-center gap-1.5 rounded border border-rm-amber/40 bg-rm-amber/12 px-3 py-1.5 text-xs text-rm-amber-ink hover:bg-rm-amber/20">
                  <RotateCcw className="h-3.5 w-3.5" />
                  Rollback to Previous Champion
                </button>
              )}
            </div>

            <div className="rounded-lg border border-rm-border bg-rm-surface p-4 space-y-2 text-xs">
              <h3 className="font-semibold text-rm-ink">Champion vs Baseline Accuracy</h3>
              <div className="grid grid-cols-2 gap-2 font-mono">
                <div className="rounded border border-rm-border bg-rm-canvas p-2.5">
                  <div className="text-[10px] text-rm-muted">MLP Directional Acc</div>
                  <div className="text-base font-semibold text-rm-accent">{fmtPct(status.analytics.directionalAccuracyPct)}</div>
                </div>
                <div className="rounded border border-rm-border bg-rm-canvas p-2.5">
                  <div className="text-[10px] text-rm-muted">SGD Baseline Acc</div>
                  <div className="text-base font-semibold text-rm-body">{fmtPct(status.analytics.sgdDirectionalAccuracyPct)}</div>
                </div>
                <div className="rounded border border-rm-border bg-rm-canvas p-2.5">
                  <div className="text-[10px] text-rm-muted">Brier Score (lower=better)</div>
                  <div className="text-base font-semibold text-rm-ink">{status.analytics.brierScore?.toFixed(3) ?? "n/a"}</div>
                </div>
                <div className="rounded border border-rm-border bg-rm-canvas p-2.5">
                  <div className="text-[10px] text-rm-muted">Calibration Error</div>
                  <div className="text-base font-semibold text-rm-ink">{status.analytics.calibrationError?.toFixed(3) ?? "n/a"}</div>
                </div>
              </div>
            </div>
          </div>

          <div className="rounded-lg border border-rm-border bg-rm-surface p-4 overflow-x-auto">
            <h3 className="mb-2 text-xs font-semibold text-rm-ink">Model Versions & Roles</h3>
            <table className="w-full text-left text-xs font-mono">
              <thead className="border-b border-rm-border text-[10px] uppercase text-rm-muted">
                <tr><th className="py-1.5">Version</th><th>Role</th><th>Samples</th><th>Resolved</th><th>Brier</th><th>Note</th></tr>
              </thead>
              <tbody>
                {(models?.modelVersions ?? [status.activeChampion, status.activeChallenger].filter(Boolean) as AatModelVersionMeta[]).map((v) => (
                  <tr key={v.version} className="border-b border-rm-border/60">
                    <td className="py-1.5 text-rm-ink">{v.version}</td>
                    <td><span className="rounded bg-rm-elevated px-1.5 py-0.5 text-[10px] text-rm-body">{v.role}</span></td>
                    <td>{v.trainedSamples}</td>
                    <td>{v.resolvedPredictions}</td>
                    <td>{v.brierScore.toFixed(3)}</td>
                    <td className="font-sans text-[11px] text-rm-muted">{v.statusNote}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB 3: PERFORMANCE & LEARNING */}
      {page === "learning" && (
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <div className="rounded-lg border border-rm-border bg-rm-surface p-3">
              <div className="text-[11px] text-rm-muted">{isFa ? "دقت پیش‌بینی جهت" : "Directional Accuracy"}</div>
              <div dir="ltr" className="mt-1 font-mono tabular-nums text-base font-semibold text-rm-accent">{fmtPct(status.analytics.directionalAccuracyPct)}</div>
            </div>
            <div className="rounded-lg border border-rm-border bg-rm-surface p-3">
              <div className="text-[11px] text-rm-muted">{isFa ? "نرخ برد معاملات" : "Win Rate"}</div>
              <div dir="ltr" className="mt-1 font-mono tabular-nums text-base font-semibold text-rm-ink">{fmtPct(status.analytics.winRatePct)}</div>
            </div>
            <div className="rounded-lg border border-rm-border bg-rm-surface p-3">
              <div className="text-[11px] text-rm-muted">{isFa ? "نمونه‌های بررسی‌شده" : "Evaluated Predictions"}</div>
              <div dir="ltr" className="mt-1 font-mono tabular-nums text-base font-semibold text-rm-ink">{preds?.resolvedCount ?? 0}</div>
            </div>
            <div className="rounded-lg border border-rm-border bg-rm-surface p-3">
              <div className="text-[11px] text-rm-muted">{isFa ? "درصد صبر و عدم ورود" : "Patience (No-Trade Rate)"}</div>
              <div dir="ltr" className="mt-1 font-mono tabular-nums text-base font-semibold text-rm-ink">{fmtPct(status.analytics.noTradeRatePct)}</div>
            </div>
          </div>

          <div className="rounded-lg border border-rm-border bg-rm-surface p-4 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <span className="font-semibold text-rm-ink">{isFa ? "روند یادگیری از نتایج واقعی" : "Learning Reward Trend"}</span>
              {isAdvanced && (
                <span dir="ltr" className="font-mono text-[11px] text-rm-muted">
                  Scaler: {learning?.scalerCount ?? 0} · Samples: {learning?.championTrainedSamples ?? 0}
                </span>
              )}
            </div>
            <MiniLineChart
              values={rewardVals}
              color="var(--accent-jade)"
              height={130}
              label={isFa ? "پس از بسته شدن بازه‌های ۱، ۴ و ۲۴ ساعته، نتیجه یادگیری اینجا نمایش داده می‌شود." : "No resolved horizons yet (1h/4h/24h labels resolve strictly after close)."}
            />
          </div>

          <div className="rounded-lg border border-rm-border bg-rm-surface p-4 overflow-x-auto">
            <h3 className="mb-2 text-xs font-semibold text-rm-ink">{isFa ? "عملکرد استراتژی‌های ربات" : "Strategy Summary"}</h3>
            <table className="w-full text-xs">
              <thead className="border-b border-rm-border text-[11px] text-rm-muted">
                <tr>
                  <th className="py-1.5 text-start font-medium">{isFa ? "استراتژی" : "Strategy"}</th>
                  <th className="text-end font-medium">{isFa ? "معامله" : "Trades"}</th>
                  <th className="text-end font-medium">{isFa ? "نرخ برد" : "Win Rate"}</th>
                  <th className="text-end font-medium">{isFa ? "سود/زیان خالص" : "Net PnL"}</th>
                </tr>
              </thead>
              <tbody>
                {status.strategyStats.map((st) => (
                  <tr key={st.strategyId} className="border-b border-rm-border/60">
                    <td className="py-2 font-medium text-rm-body">{labelStrategy(st.strategyId, lang)}</td>
                    <td dir="ltr" className="text-end font-mono tabular-nums text-rm-body">{st.tradesExecuted}</td>
                    <td dir="ltr" className="text-end font-mono tabular-nums text-rm-body">{fmtPct(st.winRatePct)}</td>
                    <td dir="ltr" className={`text-end font-mono tabular-nums ${st.totalPnlUsd >= 0 ? "text-rm-jade-ink" : "text-rm-crimson-ink"}`}>{fmtUsd(st.totalPnlUsd, true)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {isAdvanced && (
            <>
              <div className="rounded-lg border border-rm-border bg-rm-surface p-4 overflow-x-auto">
                <h3 className="mb-2 text-xs font-semibold text-rm-ink">{isFa ? "سابقه اجراهای آموزشی (فنی)" : "Training Runs Audit"}</h3>
                {!learning || learning.trainingRuns.length === 0 ? (
                  <p className="text-xs text-rm-subtle">{isFa ? "هنوز جلسه آموزشی ثبت نشده است." : "No training runs yet."}</p>
                ) : (
                  <table dir="ltr" className="w-full text-left text-xs font-mono tabular-nums">
                    <thead className="border-b border-rm-border text-[10px] uppercase text-rm-muted">
                      <tr><th className="py-1.5">Time UTC</th><th>Kind</th><th>Samples</th><th>Loss</th><th>Duration</th></tr>
                    </thead>
                    <tbody>
                      {learning.trainingRuns.slice(0, 15).map((r) => (
                        <tr key={r.id} className="border-b border-rm-border/60">
                          <td className="py-1.5 text-rm-muted">{r.timestampUtc.slice(0, 19).replace("T", " ")}</td>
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

              <div className="rounded-lg border border-rm-border bg-rm-surface p-4 overflow-x-auto">
                <h3 className="mb-2 text-xs font-semibold text-rm-ink">
                  {isFa
                    ? `پیش‌بینی‌ها در برابر نتیجه واقعی (${preds?.resolvedCount ?? 0} ارزیابی‌شده / ${preds?.pendingCount ?? 0} در انتظار)`
                    : `Predictions vs Actual Outcomes (${preds?.resolvedCount ?? 0} resolved / ${preds?.pendingCount ?? 0} pending)`}
                </h3>
                {!preds || preds.predictions.length === 0 ? (
                  <p className="text-xs text-rm-subtle">{isFa ? "هنوز پیش‌بینی ثبت نشده است." : "No predictions stored yet."}</p>
                ) : (
                  <table dir="ltr" className="w-full text-left text-xs font-mono tabular-nums">
                    <thead className="border-b border-rm-border text-[10px] uppercase text-rm-muted">
                      <tr><th className="py-1.5">Symbol</th><th>Horizon</th><th>MLP Pred</th><th>Actual</th><th>Status</th><th>Reward</th></tr>
                    </thead>
                    <tbody>
                      {preds.predictions.slice(0, 20).map((p) => (
                        <tr key={p.id} className="border-b border-rm-border/60">
                          <td className="py-1.5 text-rm-ink">{p.symbol}</td>
                          <td>{p.horizon}</td>
                          <td>{p.predictedDirection} ({Math.round(p.confidence * 100)}%)</td>
                          <td>{p.actualDirection ?? "—"}</td>
                          <td className={p.status === "RESOLVED" ? (p.directionCorrect ? "text-rm-jade-ink" : "text-rm-crimson-ink") : "text-rm-amber-ink"}>{p.status}</td>
                          <td>{p.rewardScore !== null ? p.rewardScore.toFixed(3) : "—"}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>
            </>
          )}
        </div>
      )}

      {/* PAGE 6: STRATEGIES */}
      {page === "strategies" && (
        <div className="rounded-lg border border-rm-border bg-rm-surface p-4 overflow-x-auto">
          <div className="mb-3 flex items-center justify-between">
            <h3 className="text-xs font-semibold text-rm-ink">Approved Spot Strategies + LinUCB Bandit Pulls</h3>
            <span className="font-mono text-[11px] text-rm-muted">NO_TRADE rate: {fmtPct(status.analytics.noTradeRatePct)}</span>
          </div>
          <table className="w-full text-left text-xs font-mono">
            <thead className="border-b border-rm-border text-[10px] uppercase text-rm-muted">
              <tr><th className="py-1.5">Strategy</th><th>Signals</th><th>Trades</th><th>Win Rate</th><th>Net PnL</th><th>Bandit Pulls</th><th>Avg Reward</th></tr>
            </thead>
            <tbody>
              {status.strategyStats.map((st) => {
                const b = status.banditSummary.find((x) => x.strategyId === st.strategyId);
                return (
                  <tr key={st.strategyId} className="border-b border-rm-border/60">
                    <td className="py-2 font-semibold text-rm-ink">{st.strategyId}</td>
                    <td>{st.signalsGenerated}</td>
                    <td>{st.tradesExecuted}</td>
                    <td>{fmtPct(st.winRatePct)}</td>
                    <td className={st.totalPnlUsd >= 0 ? "text-rm-jade-ink" : "text-rm-crimson-ink"}>{fmtUsd(st.totalPnlUsd, true)}</td>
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
              <div key={m.label} className="rounded-lg border border-rm-border bg-rm-surface p-3">
                <div className="text-[11px] text-rm-muted">{m.label}</div>
                <div className="mt-1 font-mono text-sm font-semibold text-rm-ink">{m.val}</div>
              </div>
            ))}
          </div>
          <div className="rounded-lg border border-rm-border bg-rm-surface p-4">
            <h3 className="mb-2 text-xs font-semibold text-rm-ink">Drawdown Curve (%)</h3>
            <MiniLineChart values={ddVals} color="var(--accent-crimson)" height={130} label="Awaiting drawdown curve data." />
          </div>
        </div>
      )}

      {/* PAGE 8: AI REPORTS */}
      {page === "reports" && (
        <div className="space-y-4">
          <div className="flex flex-wrap gap-2">
            {(["DAILY", "WEEKLY", "MATURITY"] as const).map((p) => (
              <button key={p} type="button" disabled={busy} onClick={() => void handleGenerateReport(p)} className="rounded-md border border-rm-border bg-rm-elevated px-3 py-1.5 text-xs text-rm-body hover:bg-rm-border disabled:opacity-50">
                Generate {p} Report
              </button>
            ))}
          </div>
          {status.reports.length === 0 ? (
            <div className="rounded-lg border border-rm-border bg-rm-surface p-6 text-center text-xs text-rm-muted">
              No reports generated yet.
            </div>
          ) : (
            <div className="space-y-3">
              {status.reports.map((rep) => (
                <div key={rep.id} className="rounded-lg border border-rm-border bg-rm-surface p-4 space-y-2 text-xs">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-rm-ink">{isFa ? rep.titleFa : rep.titleEn}</span>
                    <span className="font-mono text-[10px] text-rm-muted">{rep.createdAtUtc.slice(0, 16).replace("T", " ")} UTC</span>
                  </div>
                  <p className="text-rm-body">{isFa ? rep.summaryFa : rep.summaryEn}</p>
                  <div className="grid grid-cols-1 gap-2 md:grid-cols-2 text-[11px]">
                    <div className="rounded border border-rm-jade/25 bg-rm-jade/10 p-2 text-rm-jade-ink">Bullish: {rep.bullishScenario}</div>
                    <div className="rounded border border-rm-crimson/25 bg-rm-crimson/10 p-2 text-rm-crimson-ink">Bearish: {rep.bearishScenario}</div>
                  </div>
                  {rep.riskAlerts.length > 0 && (
                    <div className="text-[11px] text-rm-amber-ink">Risk Notes: {rep.riskAlerts.join(" · ")}</div>
                  )}
                  <div className="text-[10px] text-rm-subtle italic">{rep.disclaimer}</div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* TAB: CALIBRATION & LEARNING CONTROL STUDIO */}
      {page === "calibration" && (
        <AatCalibrationPanel
          status={status}
          lang={lang}
          onStatusChange={(next) => {
            setStatus(next);
            onStatusLoaded?.(next);
          }}
          onOpenArena={onOpenArena}
        />
      )}

      {/* TAB 4: SETTINGS (Plain Persian Controls) */}
      {page === "settings" && (
        <div className="rounded-lg border border-rm-border bg-rm-surface p-4 space-y-4 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-rm-jade-ink">
              <ShieldCheck className="h-4 w-4 shrink-0" />
              <span>
                {isFa
                  ? "محدودیت ایمنی فعال است: فقط معامله مجازی اسپات، بدون اهرم و بدون سفارش واقعی."
                  : "Safety lock active: Paper spot only, zero leverage, zero real orders."}
              </span>
            </div>
            <button
              type="button"
              onClick={() => setPage("calibration")}
              className="rounded border border-rm-border bg-rm-header px-2.5 py-1 text-[11px] font-medium text-rm-ink hover:border-rm-accent"
            >
              {isFa ? "رفتن به کالیبراسیون پارامترهای یادگیری" : "Open Learning Calibration Studio"}
            </button>
          </div>
          <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
            <label className="space-y-1">
              <span className="text-rm-muted">{isFa ? "بازه زمانی تصمیم‌گیری" : "Decision Timeframe"}</span>
              <select value={draft.decisionTimeframe ?? "1h"} onChange={(e) => setDraft({ ...draft, decisionTimeframe: e.target.value as AatConfig["decisionTimeframe"] })} className="w-full rounded border border-rm-border bg-rm-canvas px-2.5 py-1.5 font-mono text-rm-ink">
                <option value="15m">15m</option>
                <option value="1h">1h</option>
                <option value="4h">4h</option>
                <option value="1d">1d</option>
              </select>
            </label>
            <label className="space-y-1">
              <span className="text-rm-muted">{isFa ? "سقف سهم هر معامله (نسبت)" : "Max Position Allocation"}</span>
              <input dir="ltr" type="number" step="0.01" min="0.05" max="0.25" value={draft.maxPositionAllocation ?? 0.15} onChange={(e) => setDraft({ ...draft, maxPositionAllocation: Number(e.target.value) })} className="w-full rounded border border-rm-border bg-rm-canvas px-2.5 py-1.5 font-mono text-rm-ink" />
            </label>
            <label className="space-y-1">
              <span className="text-rm-muted">{isFa ? "حداقل ذخیره نقدی (نسبت)" : "Min Cash Reserve"}</span>
              <input dir="ltr" type="number" step="0.05" min="0.10" max="0.60" value={draft.minCashReserve ?? 0.20} onChange={(e) => setDraft({ ...draft, minCashReserve: Number(e.target.value) })} className="w-full rounded border border-rm-border bg-rm-canvas px-2.5 py-1.5 font-mono text-rm-ink" />
            </label>
            <label className="space-y-1">
              <span className="text-rm-muted">{isFa ? "حداکثر ریسک هر معامله" : "Max Risk / Trade"}</span>
              <input dir="ltr" type="number" step="0.001" min="0.001" max="0.02" value={draft.maxRiskPerTrade ?? 0.005} onChange={(e) => setDraft({ ...draft, maxRiskPerTrade: Number(e.target.value) })} className="w-full rounded border border-rm-border bg-rm-canvas px-2.5 py-1.5 font-mono text-rm-ink" />
            </label>
            <label className="space-y-1">
              <span className="text-rm-muted">{isFa ? "کارمزد شبیه‌سازی (bps)" : "Trading Fee (bps)"}</span>
              <input dir="ltr" type="number" min="0" max="50" value={draft.tradingFeeBps ?? 10} onChange={(e) => setDraft({ ...draft, tradingFeeBps: Number(e.target.value) })} className="w-full rounded border border-rm-border bg-rm-canvas px-2.5 py-1.5 font-mono text-rm-ink" />
            </label>
            <label className="space-y-1">
              <span className="text-rm-muted">{isFa ? "لغزش قیمت فرضی (bps)" : "Slippage (bps)"}</span>
              <input dir="ltr" type="number" min="0" max="50" value={draft.slippageBps ?? 5} onChange={(e) => setDraft({ ...draft, slippageBps: Number(e.target.value) })} className="w-full rounded border border-rm-border bg-rm-canvas px-2.5 py-1.5 font-mono text-rm-ink" />
            </label>
          </div>
          <label className="flex items-center gap-2 text-rm-body">
            <input type="checkbox" checked={Boolean(draft.newsEnabled)} onChange={(e) => setDraft({ ...draft, newsEnabled: e.target.checked })} className="accent-rm-accent" />
            <span>
              {isFa
                ? "بررسی تیتر اخبار اختیاری در تحلیل (مانع معامله نمی‌شود)"
                : "Include optional news headline sentiment"}
            </span>
          </label>
          <button type="button" disabled={busy} onClick={() => void handleSaveSettings()} className="rounded-md bg-rm-accent px-4 py-1.5 text-xs font-semibold text-rm-accent-contrast hover:bg-rm-accent-hover disabled:opacity-50">
            {isFa ? "ذخیره تنظیمات" : "Save Settings"}
          </button>
        </div>
      )}
    </div>
  );
};
