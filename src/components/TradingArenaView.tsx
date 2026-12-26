import React, { useState, useEffect, useCallback, useMemo } from "react";
import {
  Activity,
  Brain,
  ChevronDown,
  ChevronUp,
  Pause,
  Play,
  RefreshCw,
  Settings,
  ShieldAlert,
  Sparkles,
  Trophy,
  X,
  RotateCcw,
} from "lucide-react";
import type { UiMode } from "../lib/uxLabels";
import {
  fetchArenaAlertsStatus,
  fetchArenaState,
  resetArena,
  sendArenaAlertsTest,
  triggerArenaEvolve,
  triggerArenaTick,
  triggerArenaWarmStart,
  updateArenaConfig,
} from "../lib/arenaApi";
import {
  DEFAULT_ARENA_ALERT_CONFIG,
  type ArenaAgentState,
  type ArenaAlertsRuntimeStatus,
  type ArenaConfig,
  type ArenaPosition,
  type ArenaSessionName,
  type ArenaStatePayload,
} from "../quant/arenaTypes";
import type { Timeframe } from "../quant/types";

interface TradingArenaViewProps {
  lang: "en" | "fa";
  uiMode?: UiMode;
  watchlistSymbols: string[];
  onInspectTradeOnChart?: (trade: ArenaPosition) => void;
  onArenaStateSync?: (state: ArenaStatePayload) => void;
  onOpenAatCalibration?: () => void;
}

const AGENT_COLORS: Record<string, string> = {
  agent_sniper: "var(--accent-primary)",
  agent_trend: "var(--accent-jade)",
  agent_meanrev: "var(--accent-amber)",
  agent_guardian: "var(--text-muted)",
  agent_aat_calibrated: "var(--text-primary)",
  agent_fvg_only: "var(--accent-fvg)",
};

const SESSION_LABELS: Record<ArenaSessionName, { en: string; fa: string }> = {
  ASIA: { en: "Asia", fa: "آسیا" },
  LONDON: { en: "London", fa: "لندن" },
  NEW_YORK: { en: "New York", fa: "نیویورک" },
  OVERLAP: { en: "LDN/NY Overlap", fa: "همپوشانی لندن/نیویورک" },
  WEEKEND_CRYPTO: { en: "Weekend 24/7", fa: "آخر هفته ۲۴/۷" },
};

function fmtUsd(v: number): string {
  const sign = v < 0 ? "-" : "";
  return `${sign}$${Math.abs(v).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function fmtPrice(v: number): string {
  if (!Number.isFinite(v)) return "—";
  if (v >= 1000) return v.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  if (v >= 10) return v.toLocaleString("en-US", { minimumFractionDigits: 3, maximumFractionDigits: 3 });
  return v.toLocaleString("en-US", { minimumFractionDigits: 5, maximumFractionDigits: 5 });
}

function fmtShortTime(iso: string | null): string {
  if (!iso) return "—";
  try {
    return new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
  } catch {
    return "—";
  }
}

export const TradingArenaView: React.FC<TradingArenaViewProps> = ({
  lang,
  uiMode = "simple",
  watchlistSymbols,
  onInspectTradeOnChart,
  onArenaStateSync,
  onOpenAatCalibration,
}) => {
  const isFa = lang === "fa";
  const isAdvanced = uiMode === "advanced";
  const [showArenaTech, setShowArenaTech] = useState(false);
  const [arena, setArena] = useState<ArenaStatePayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [selectedAgentId, setSelectedAgentId] = useState<string>("agent_sniper");
  const [alertsStatus, setAlertsStatus] = useState<ArenaAlertsRuntimeStatus>({
    emailConfigured: false,
    telegramConfigured: false,
  });
  const [testAlertSummary, setTestAlertSummary] = useState<string | null>(null);

  // Ledger filters
  const [ledgerFilter, setLedgerFilter] = useState<"ALL" | "OPEN" | "CLOSED" | "LONG" | "SHORT">("ALL");
  const [ledgerSearch, setLedgerSearch] = useState("");
  const [onlySelectedAgentTrades, setOnlySelectedAgentTrades] = useState(false);

  // Equity chart hover index
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  // Settings modal state
  const [showConfig, setShowConfig] = useState(false);
  const [draftConfig, setDraftConfig] = useState<ArenaConfig | null>(null);

  const loadState = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const state = await fetchArenaState();
      setArena(state);
      onArenaStateSync?.(state);
      setError(null);
      setSelectedAgentId((prev) =>
        state.agents.some((a) => a.id === prev) ? prev : state.championId || state.agents[0]?.id || "agent_sniper"
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load arena.");
    } finally {
      if (!silent) setLoading(false);
    }
  }, [onArenaStateSync]);

  useEffect(() => {
    void loadState(false);
    void fetchArenaAlertsStatus().then(setAlertsStatus).catch(() => {});
    const id = window.setInterval(() => {
      void loadState(true);
    }, 30_000);
    return () => window.clearInterval(id);
  }, [loadState]);

  const handleRunTick = async () => {
    setBusyAction("tick");
    setNotice(null);
    setError(null);
    try {
      const res = await triggerArenaTick();
      if (res.state) setArena(res.state);
      if (res.busy) {
        setNotice(isFa ? "یک تیک هم‌اکنون در حال اجرا است." : "A live tick is already running.");
      } else if (res.skippedCooldown) {
        setNotice(isFa ? "به دلیل کول‌داون محافظتی رد شد." : "Skipped due to safety cooldown.");
      } else {
        setNotice(
          isFa
            ? `تیک بازار واقعی اجرا شد: ${res.tradesOpened ?? 0} ورود، ${res.tradesClosed ?? 0} خروج${res.evolved ? " · تکامل نسل جدید انجام شد!" : ""} (${res.durationMs ?? 0}ms)`
            : `Real-market tick done: ${res.tradesOpened ?? 0} opened, ${res.tradesClosed ?? 0} closed${res.evolved ? " · Evolved new generation!" : ""} (${res.durationMs ?? 0}ms)`
        );
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Tick failed.");
    } finally {
      setBusyAction(null);
    }
  };

  const handleWarmStart = async () => {
    setBusyAction("warm");
    setNotice(null);
    setError(null);
    try {
      const res = await triggerArenaWarmStart();
      setArena(res.state);
      setNotice(
        isFa
          ? `پیش‌آموزش روی ${res.barsProcessed} کندل واقعی تکمیل شد (${res.transitionsLearned} تجربه جدید).`
          : `Real-history warm-start completed: ${res.barsProcessed} real bars (${res.transitionsLearned} experiences learned).`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Warm-start failed.");
    } finally {
      setBusyAction(null);
    }
  };

  const handleToggleEnabled = async () => {
    if (!arena) return;
    setBusyAction("toggle");
    setError(null);
    try {
      const next = await updateArenaConfig({ enabled: !arena.config.enabled });
      setArena(next);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to update arena.");
    } finally {
      setBusyAction(null);
    }
  };

  const handleEvolve = async () => {
    setBusyAction("evolve");
    setNotice(null);
    setError(null);
    try {
      const next = await triggerArenaEvolve();
      setArena(next);
      setNotice(
        isFa
          ? `تکامل نسل انجام شد — نسل ${next.generation} با وراثت وزن‌های قهرمان آغاز شد.`
          : `Evolution complete — Generation ${next.generation} spawned from Champion weights.`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Evolution failed.");
    } finally {
      setBusyAction(null);
    }
  };

  const handleOpenSettings = () => {
    if (!arena) return;
    setTestAlertSummary(null);
    setDraftConfig({
      ...arena.config,
      symbols: [...arena.config.symbols],
      alerts: { ...(arena.config.alerts ?? DEFAULT_ARENA_ALERT_CONFIG) },
    });
    setShowConfig(true);
  };

  const handleSaveConfig = async () => {
    if (!draftConfig) return;
    setBusyAction("config");
    setError(null);
    try {
      const next = await updateArenaConfig(draftConfig);
      setArena(next);
      onArenaStateSync?.(next);
      setShowConfig(false);
      setNotice(isFa ? "تنظیمات آرنا ذخیره شد." : "Arena settings saved.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save config.");
    } finally {
      setBusyAction(null);
    }
  };

  const handleTestArenaAlerts = async () => {
    setBusyAction("alert-test");
    setTestAlertSummary(null);
    try {
      const res = await sendArenaAlertsTest();
      const emailPart = res.email.attempted
        ? res.email.ok
          ? "Email OK"
          : `Email err: ${res.email.error ?? "failed"}`
        : "Email off/not configured";
      const tgPart = res.telegram.attempted
        ? res.telegram.ok
          ? "Telegram OK"
          : `TG err: ${res.telegram.error ?? "failed"}`
        : "Telegram off/not configured";
      setTestAlertSummary(`${emailPart} · ${tgPart}`);
    } catch (err) {
      setTestAlertSummary(err instanceof Error ? err.message : "Alert test failed.");
    } finally {
      setBusyAction(null);
    }
  };

  const handleReset = async (keepBrains: boolean) => {
    setBusyAction("reset");
    setError(null);
    setNotice(null);
    try {
      const next = await resetArena(keepBrains);
      setArena(next);
      setShowConfig(false);
      setNotice(
        keepBrains
          ? isFa
            ? "سرمایه‌ها بازنشانی شدند و حافظه شبکه‌های عصبی حفظ شد."
            : "Portfolios reset while preserving learned neural brains."
          : isFa
            ? "آرنا و تمام شبکه‌های عصبی از صفر بازنشانی شدند."
            : "Arena and all neural brains fully reset."
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Reset failed.");
    } finally {
      setBusyAction(null);
    }
  };

  const champion: ArenaAgentState | null = useMemo(() => {
    if (!arena) return null;
    return arena.agents.find((a) => a.id === arena.championId) ?? arena.agents[0] ?? null;
  }, [arena]);

  const selectedAgent: ArenaAgentState | null = useMemo(() => {
    if (!arena) return null;
    return arena.agents.find((a) => a.id === selectedAgentId) ?? champion;
  }, [arena, selectedAgentId, champion]);

  const combinedTrades = useMemo(() => {
    if (!arena) return [];
    const openAll: ArenaPosition[] = arena.agents.flatMap((a) => a.openPositions);
    const all = [...openAll, ...arena.recentClosedTrades];
    const q = ledgerSearch.trim().toUpperCase();
    return all.filter((t) => {
      if (onlySelectedAgentTrades && selectedAgent && t.agentId !== selectedAgent.id) return false;
      if (ledgerFilter === "OPEN" && t.status !== "OPEN") return false;
      if (ledgerFilter === "CLOSED" && t.status === "OPEN") return false;
      if (ledgerFilter === "LONG" && t.side !== "LONG") return false;
      if (ledgerFilter === "SHORT" && t.side !== "SHORT") return false;
      if (q && !t.symbol.includes(q) && !t.executionSymbol.includes(q)) return false;
      return true;
    });
  }, [arena, ledgerFilter, ledgerSearch, onlySelectedAgentTrades, selectedAgent]);

  const agentNameById = useMemo(() => {
    const map: Record<string, string> = {};
    if (!arena) return map;
    for (const a of arena.agents) map[a.id] = isFa ? a.genome.nameFa : a.genome.name;
    return map;
  }, [arena, isFa]);

  // SVG Equity Curve Geometry
  const equityChart = useMemo(() => {
    if (!arena || arena.equityCurve.length < 2) return null;
    const pts = arena.equityCurve;
    const W = 760;
    const H = 220;
    const padL = 62;
    const padR = 16;
    const padT = 16;
    const padB = 26;
    let minY = arena.config.initialCapitalUsd;
    let maxY = arena.config.initialCapitalUsd;
    for (const p of pts) {
      for (const a of arena.agents) {
        const val = p.equities[a.id];
        if (typeof val === "number") {
          if (val < minY) minY = val;
          if (val > maxY) maxY = val;
        }
      }
    }
    const span = Math.max(50, maxY - minY);
    minY -= span * 0.1;
    maxY += span * 0.1;

    const xOf = (i: number) => padL + (i / Math.max(1, pts.length - 1)) * (W - padL - padR);
    const yOf = (val: number) => padT + (1 - (val - minY) / (maxY - minY)) * (H - padT - padB);

    const paths = arena.agents.map((a) => {
      const d = pts
        .map((p, i) => {
          const val = p.equities[a.id] ?? arena.config.initialCapitalUsd;
          return `${i === 0 ? "M" : "L"}${xOf(i).toFixed(1)},${yOf(val).toFixed(1)}`;
        })
        .join(" ");
      return { id: a.id, name: isFa ? a.genome.nameFa : a.genome.name, color: AGENT_COLORS[a.id] || "var(--text-muted)", isChamp: a.isChampion, d };
    });

    return { W, H, padL, padR, padT, padB, minY, maxY, xOf, yOf, paths, pts };
  }, [arena, isFa]);

  // Available symbol pool for config modal
  const symbolPool = useMemo(() => {
    const base = [
      "XAUUSD",
      "BTCUSDT",
      "ETHUSDT",
      "SOLUSDT",
      "PAXGUSDT",
      "EURUSD",
      "GBPUSD",
      "USDJPY",
      ...watchlistSymbols,
    ];
    return Array.from(new Set(base.map((s) => s.toUpperCase())));
  }, [watchlistSymbols]);

  if (loading && !arena) {
    return (
      <div className="space-y-4">
        <div className="h-24 rounded-lg border border-rm-border bg-rm-surface animate-pulse" />
        <div className="h-52 rounded-lg border border-rm-border bg-rm-surface animate-pulse" />
      </div>
    );
  }

  if (!arena) {
    return (
      <div className="rounded-lg border border-rm-crimson/40 bg-rm-crimson/15 p-6 text-sm text-rm-crimson-ink flex items-center justify-between gap-4">
        <span>{error || (isFa ? "خطا در بارگذاری آرنای معامله‌گری." : "Unable to load Trading Arena.")}</span>
        <button
          type="button"
          onClick={() => void loadState(false)}
          className="rounded-md border border-rm-crimson/50 px-3 py-1.5 text-xs font-medium hover:bg-rm-crimson/15"
        >
          {isFa ? "تلاش مجدد" : "Retry"}
        </button>
      </div>
    );
  }

  const floorUsd = arena.config.initialCapitalUsd * (arena.config.bankruptcyFloorPct / 100);

  return (
    <div data-testid="workspace-arena" className="space-y-4">
      {/* 1. Command Strip */}
      <section className="rounded-lg border border-rm-border bg-rm-surface p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="font-display text-xl text-rm-ink">
                {isFa ? "رقابت مدل‌های هوش مصنوعی (آرنا)" : "AI Trading Arena"}
              </h2>
              <span className="text-xs text-rm-muted">
                {isFa ? `نسل ${arena.generation}` : `Gen ${arena.generation}`}
              </span>
              <span aria-hidden="true" className="text-rm-subtle">·</span>
              <span className="text-xs text-rm-jade">
                {isFa ? "فقط داده واقعی زنده" : "Real market feeds only"}
              </span>
            </div>
            {(isAdvanced || showArenaTech) && (
              <div dir="ltr" className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-rm-muted font-mono tabular-nums">
                <span>{arena.storageBackend === "firestore" ? "Firestore Sync" : "Local Store"}</span>
                <span aria-hidden="true" className="text-rm-subtle">·</span>
                <span>Ticks {arena.totalTicks}</span>
                <span aria-hidden="true" className="text-rm-subtle">·</span>
                <span>PER {arena.replayBufferSize}/512</span>
                <span aria-hidden="true" className="text-rm-subtle">·</span>
                <span>Last tick {fmtShortTime(arena.lastTickAtUtc)} ({arena.lastTickDurationMs}ms)</span>
                <span aria-hidden="true" className="text-rm-subtle">·</span>
                <span>~{arena.estimatedRamMb.toFixed(1)} MB RAM</span>
                <span aria-hidden="true" className="text-rm-subtle">·</span>
                <span>~{arena.approxFirestoreKb} KB DB</span>
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void handleRunTick()}
              disabled={busyAction !== null || arena.isTickRunning}
              data-testid="arena-run-tick-btn"
              className="inline-flex items-center gap-1.5 rounded-md bg-rm-accent px-3 py-1.5 text-xs font-semibold text-rm-accent-contrast hover:bg-rm-accent-hover disabled:opacity-50 whitespace-nowrap shrink-0 transition-colors"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${busyAction === "tick" || arena.isTickRunning ? "animate-spin" : ""}`} />
              {isFa ? "اجرای تیک زنده" : "Run Live Tick"}
            </button>

            <button
              type="button"
              onClick={() => void handleWarmStart()}
              disabled={busyAction !== null || arena.isTickRunning}
              data-testid="arena-warmstart-btn"
              className="inline-flex items-center gap-1.5 rounded-md border border-rm-border bg-rm-header px-3 py-1.5 text-xs font-medium text-rm-body hover:border-rm-accent/50 hover:text-rm-accent-hover disabled:opacity-50 whitespace-nowrap shrink-0 transition-colors"
            >
              <Brain className={`h-3.5 w-3.5 ${busyAction === "warm" ? "animate-pulse text-rm-accent-hover" : ""}`} />
              {isFa ? "پیش‌آموزش تاریخچه واقعی" : "Warm-Start History"}
            </button>

            <button
              type="button"
              onClick={() => void handleEvolve()}
              disabled={busyAction !== null}
              className="inline-flex items-center gap-1.5 rounded-md border border-rm-border bg-rm-header px-3 py-1.5 text-xs font-medium text-rm-body hover:border-rm-jade/50 hover:text-rm-jade-ink disabled:opacity-50 whitespace-nowrap shrink-0 transition-colors"
            >
              <Sparkles className="h-3.5 w-3.5" />
              {isFa ? "تکامل نسل" : "Evolve"}
            </button>

            <button
              type="button"
              onClick={() => void handleToggleEnabled()}
              disabled={busyAction !== null}
              className="inline-flex items-center gap-1.5 rounded-md border border-rm-border bg-rm-header px-3 py-1.5 text-xs font-medium text-rm-body hover:border-rm-border-strong disabled:opacity-50 whitespace-nowrap shrink-0 transition-colors"
            >
              {arena.config.enabled ? <Pause className="h-3.5 w-3.5 text-rm-amber" /> : <Play className="h-3.5 w-3.5 text-rm-jade" />}
              {arena.config.enabled ? (isFa ? "توقف خودکار" : "Pause") : isFa ? "ادامه خودکار" : "Resume"}
            </button>

            <button
              type="button"
              onClick={handleOpenSettings}
              className="inline-flex items-center gap-1.5 rounded-md border border-rm-border bg-rm-header px-3 py-1.5 text-xs font-medium text-rm-muted hover:border-rm-border-strong hover:text-rm-ink whitespace-nowrap shrink-0 transition-colors"
            >
              <Settings className="h-3.5 w-3.5" />
              {isFa ? "تنظیمات" : "Settings"}
            </button>
          </div>
        </div>

        {/* Champion KPI strip */}
        {champion && (
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 border-t border-rm-border/80 pt-3">
            <div>
              <p className="text-xs text-rm-muted">{isFa ? "سرمایه قهرمان" : "Champion Equity"}</p>
              <p className="text-lg font-mono font-semibold tabular-nums text-rm-ink mt-0.5">
                <span dir="ltr" className="inline-block">{fmtUsd(champion.equityUsd)}</span>
              </p>
              <p className="text-[11px] text-rm-subtle font-mono tabular-nums">
                {isFa ? "کف ورشکستگی" : "Bankrupt floor"}{" "}
                <span dir="ltr" className="inline-block">{fmtUsd(floorUsd)}</span>
              </p>
            </div>
            <div>
              <p className="text-xs text-rm-muted">{isFa ? "بازده خالص قهرمان" : "Net Return"}</p>
              <p
                className={`text-lg font-mono font-semibold tabular-nums mt-0.5 ${
                  champion.returnPct >= 0 ? "text-rm-jade" : "text-rm-crimson"
                }`}
              >
                <span dir="ltr" className="inline-block">
                  {champion.returnPct >= 0 ? "+" : ""}
                  {champion.returnPct.toFixed(2)}%
                </span>
              </p>
              <p className="text-[11px] text-rm-subtle font-mono tabular-nums">
                <span dir="ltr" className="inline-block">
                  {fmtUsd(champion.equityUsd - arena.config.initialCapitalUsd)}
                </span>
              </p>
            </div>
            <div>
              <p className="text-xs text-rm-muted">{isFa ? "حداکثر افت سرمایه" : "Max Drawdown"}</p>
              <p
                className={`text-lg font-mono font-semibold tabular-nums mt-0.5 ${
                  champion.maxDrawdownPct >= 20 ? "text-rm-crimson" : champion.maxDrawdownPct >= 10 ? "text-rm-amber-ink" : "text-rm-ink"
                }`}
              >
                <span dir="ltr" className="inline-block">-{champion.maxDrawdownPct.toFixed(2)}%</span>
              </p>
              <p className="text-[11px] text-rm-subtle font-mono tabular-nums">
                <span dir="ltr" className="inline-block">
                  Sortino {champion.sortinoProxy.toFixed(2)} · PF {champion.profitFactor.toFixed(2)}
                </span>
              </p>
            </div>
            <div>
              <p className="text-xs text-rm-muted">{isFa ? "بازارهای واقعی فعال" : "Active Real Markets"}</p>
              <p className="text-lg font-mono font-semibold tabular-nums text-rm-ink mt-0.5">
                <span dir="ltr" className="inline-block">
                  {arena.activeMarkets.length} / {arena.config.symbols.length}
                </span>
              </p>
              <p className="text-[11px] text-rm-subtle font-mono tabular-nums">
                <span dir="ltr" className="inline-block">
                  {arena.config.timeframe.toUpperCase()} · Max {arena.config.maxLeverage}x · Fee {arena.config.takerFeeBps} bps
                </span>
              </p>
            </div>
          </div>
        )}

        {error && (
          <div className="flex items-start gap-2 border-t border-rm-crimson/35 pt-2.5 text-xs text-rm-crimson-ink">
            <ShieldAlert className="h-4 w-4 shrink-0 mt-0.5" />
            <span>{error}</span>
          </div>
        )}
        {notice && (
          <div className="flex items-start gap-2 border-t border-rm-accent/30 pt-2.5 text-xs text-rm-accent">
            <Activity className="h-4 w-4 shrink-0 mt-0.5" />
            <span>{notice}</span>
          </div>
        )}
        {arena.lastTickError && (
          <div className="border-t border-rm-amber/35 pt-2 text-xs text-rm-amber-ink">
            {arena.lastTickError}
          </div>
        )}
        {arena.storageNotice && (
          <div className="border-t border-rm-border/80 pt-2 text-[11px] text-rm-amber-ink/90">
            {arena.storageNotice}
          </div>
        )}
      </section>

      {/* 2. Leaderboard + Multi-Agent Equity Curve */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-stretch">
        {/* Evolutionary & AAT Leaderboard */}
        <section className="xl:col-span-6 rounded-lg border border-rm-border bg-rm-surface p-4 flex flex-col">
          <div className="flex items-center justify-between gap-2 mb-3">
            <h3 className="text-sm font-semibold text-rm-ink flex items-center gap-2">
              <Trophy className="h-4 w-4 text-rm-accent" />
              {isFa
                ? `جدول رقابت ${arena.agents.length} مدل (RL + AAT + FVG)`
                : `${arena.agents.length}-Contender AI, AAT & FVG Leaderboard`}
            </h3>
            <span className="text-xs text-rm-muted">
              {isFa ? "برای بازرسی کلیک کنید" : "Click row to inspect"}
            </span>
          </div>

          <div className="overflow-x-auto flex-1">
            <table className="w-full text-xs border-collapse">
              <thead>
                <tr className="border-b border-rm-border text-rm-muted">
                  <th className="py-2 text-start font-medium">{isFa ? "ایجنت" : "Agent"}</th>
                  <th className="py-2 text-end font-medium">{isFa ? "سرمایه" : "Equity"}</th>
                  <th className="py-2 text-end font-medium">{isFa ? "بازده" : "Return"}</th>
                  <th className="py-2 text-end font-medium">{isFa ? "افت" : "Max DD"}</th>
                  <th className="py-2 text-end font-medium">{isFa ? "معامله" : "Trades"}</th>
                  <th className="py-2 text-end font-medium">{isFa ? "وضعیت" : "Status"}</th>
                </tr>
              </thead>
              <tbody>
                {[...arena.agents]
                  .sort((a, b) => b.fitnessScore - a.fitnessScore)
                  .map((a) => {
                    const selected = a.id === selectedAgent?.id;
                    const color = AGENT_COLORS[a.id] || "var(--text-muted)";
                    return (
                      <tr
                        key={a.id}
                        onClick={() => setSelectedAgentId(a.id)}
                        className={`border-b border-rm-border/60 cursor-pointer transition-colors ${
                          selected ? "bg-rm-elevated" : "hover:bg-rm-elevated/50"
                        }`}
                      >
                        <td className="py-2.5 pe-2">
                          <div className="flex items-center gap-2">
                            <span
                              className="inline-block h-2.5 w-2.5 rounded-xs shrink-0"
                              style={{ backgroundColor: color }}
                            />
                            <div className="min-w-0">
                              <div className="font-medium text-rm-ink whitespace-nowrap">
                                {isFa ? a.genome.nameFa : a.genome.name}
                                {a.isChampion && (
                                  <span className="ms-1.5 text-[10px] text-rm-accent-hover font-normal">
                                    {isFa ? "قهرمان" : "Champion"}
                                  </span>
                                )}
                              </div>
                              <div dir="ltr" className="text-[10px] text-rm-muted font-mono">
                                {a.genome.styleTag} · Fitness {a.fitnessScore.toFixed(1)} · Risk x{a.genome.riskMultiplier}
                                {(a.correlationBlockedCount ?? 0) > 0 ? ` · CorrVeto ${a.correlationBlockedCount}` : ""}
                                {Math.abs(a.totalCarryUsd ?? 0) > 0.01 ? ` · Carry ${fmtUsd(-(a.totalCarryUsd ?? 0))}` : ""}
                              </div>
                            </div>
                          </div>
                        </td>
                        <td dir="ltr" className="py-2.5 text-end font-mono tabular-nums text-rm-ink whitespace-nowrap">
                          {fmtUsd(a.equityUsd)}
                        </td>
                        <td
                          dir="ltr"
                          className={`py-2.5 text-end font-mono tabular-nums whitespace-nowrap ${
                            a.returnPct >= 0 ? "text-rm-jade" : "text-rm-crimson"
                          }`}
                        >
                          {a.returnPct >= 0 ? "+" : ""}
                          {a.returnPct.toFixed(2)}%
                        </td>
                        <td dir="ltr" className="py-2.5 text-end font-mono tabular-nums text-rm-body whitespace-nowrap">
                          -{a.maxDrawdownPct.toFixed(1)}%
                        </td>
                        <td dir="ltr" className="py-2.5 text-end font-mono tabular-nums text-rm-body whitespace-nowrap">
                          {a.totalTrades} ({a.winRatePct.toFixed(0)}%)
                        </td>
                        <td className="py-2.5 text-end whitespace-nowrap">
                          <span
                            className={`text-[11px] font-medium ${
                              a.status === "BANKRUPT"
                                ? "text-rm-crimson"
                                : a.status === "DEFENSIVE"
                                  ? "text-rm-amber-ink"
                                  : "text-rm-jade"
                            }`}
                          >
                            {a.status === "BANKRUPT"
                              ? isFa
                                ? "ورشکسته"
                                : "Bankrupt"
                              : a.status === "DEFENSIVE"
                                ? isFa
                                  ? "دفاعی"
                                  : "Defensive"
                                : a.circuitBreaker === "HALF_SIZE"
                                  ? isFa
                                    ? "نصف‌حجم"
                                    : "Half-Size"
                                  : isFa
                                    ? "فعال"
                                    : "Active"}
                          </span>
                        </td>
                      </tr>
                    );
                  })}
              </tbody>
            </table>
          </div>
        </section>

        {/* Multi-Agent Equity Curve SVG */}
        <section className="xl:col-span-6 rounded-lg border border-rm-border bg-rm-surface p-4 flex flex-col">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
            <h3 className="text-sm font-semibold text-rm-ink">
              {isFa ? "منحنی مقایسه سرمایه ایجنت‌ها" : "Multi-Agent Equity Curve"}
            </h3>
            <div className="flex flex-wrap items-center gap-3 text-[11px] text-rm-muted">
              {arena.agents.map((a) => (
                <span key={a.id} className="inline-flex items-center gap-1 whitespace-nowrap">
                  <span className="h-2 w-2 rounded-xs" style={{ backgroundColor: AGENT_COLORS[a.id] }} />
                  {isFa ? a.genome.nameFa : a.genome.name.split(" ")[0]}
                </span>
              ))}
            </div>
          </div>

          {!equityChart ? (
            <div className="flex-1 flex flex-col items-center justify-center min-h-[200px] text-center gap-2 text-xs text-rm-muted border border-dashed border-rm-border rounded-md p-6">
              <p>
                {isFa
                  ? "هنوز حداقل ۲ تیک زنده ثبت نشده است. با دکمه زیر اولین تیک بازار واقعی را اجرا کنید."
                  : "At least 2 real-market ticks are needed to plot equity curves."}
              </p>
              <button
                type="button"
                onClick={() => void handleRunTick()}
                disabled={busyAction !== null}
                className="rounded-md bg-rm-accent px-3 py-1.5 text-xs font-semibold text-rm-accent-contrast hover:bg-rm-accent-hover disabled:opacity-50"
              >
                {isFa ? "اجرای تیک زنده" : "Run Live Tick"}
              </button>
            </div>
          ) : (
            <div dir="ltr" className="relative flex-1 min-h-[220px]">
              <svg
                viewBox={`0 0 ${equityChart.W} ${equityChart.H}`}
                className="w-full h-full max-h-[240px]"
                onMouseMove={(e) => {
                  const rect = e.currentTarget.getBoundingClientRect();
                  const relX = ((e.clientX - rect.left) / Math.max(1, rect.width)) * equityChart.W;
                  const frac = (relX - equityChart.padL) / Math.max(1, equityChart.W - equityChart.padL - equityChart.padR);
                  const idx = Math.round(Math.max(0, Math.min(1, frac)) * (equityChart.pts.length - 1));
                  setHoverIdx(idx);
                }}
                onMouseLeave={() => setHoverIdx(null)}
              >
                {/* Baseline initial capital */}
                <line
                  x1={equityChart.padL}
                  x2={equityChart.W - equityChart.padR}
                  y1={equityChart.yOf(arena.config.initialCapitalUsd)}
                  y2={equityChart.yOf(arena.config.initialCapitalUsd)}
                  stroke="var(--border-strong)"
                  strokeDasharray="4 4"
                  strokeWidth={1}
                />
                {/* Y axis labels */}
                {[equityChart.maxY, arena.config.initialCapitalUsd, equityChart.minY].map((yv, idx) => (
                  <text
                    key={idx}
                    x={equityChart.padL - 8}
                    y={equityChart.yOf(yv) + 4}
                    textAnchor="end"
                    fill="var(--text-muted)"
                    fontSize={10}
                    fontFamily="var(--font-mono)"
                  >
                    ${Math.round(yv).toLocaleString("en-US")}
                  </text>
                ))}
                {/* Agent lines */}
                {equityChart.paths.map((p) => (
                  <path
                    key={p.id}
                    d={p.d}
                    fill="none"
                    stroke={p.color}
                    strokeWidth={p.isChamp ? 2.4 : p.id === "agent_aat_calibrated" || p.id === "agent_fvg_only" ? 2.0 : 1.5}
                    strokeDasharray={
                      p.isChamp
                        ? undefined
                        : p.id === "agent_aat_calibrated"
                          ? "5 3"
                          : p.id === "agent_fvg_only"
                            ? "2 2"
                            : undefined
                    }
                    opacity={p.isChamp || p.id === "agent_aat_calibrated" || p.id === "agent_fvg_only" ? 1 : 0.78}
                  />
                ))}
                {/* Crosshair */}
                {hoverIdx !== null && equityChart.pts[hoverIdx] && (
                  <line
                    x1={equityChart.xOf(hoverIdx)}
                    x2={equityChart.xOf(hoverIdx)}
                    y1={equityChart.padT}
                    y2={equityChart.H - equityChart.padB}
                    stroke="var(--text-subtle)"
                    strokeWidth={1}
                  />
                )}
              </svg>
              {hoverIdx !== null && equityChart.pts[hoverIdx] && (
                <div className="mt-1 flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono tabular-nums text-rm-body border-t border-rm-border/80 pt-1.5">
                  <span>
                    Tick {equityChart.pts[hoverIdx].tick} · Gen {equityChart.pts[hoverIdx].generation} · {fmtShortTime(equityChart.pts[hoverIdx].ts)}
                  </span>
                  <div className="flex flex-wrap gap-3">
                    {arena.agents.map((a) => (
                      <span key={a.id} style={{ color: AGENT_COLORS[a.id] }}>
                        {a.genome.styleTag}: {fmtUsd(equityChart.pts[hoverIdx].equities[a.id] ?? 0)}
                      </span>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
        </section>
      </div>

      {/* Collapsible Technical Arena Details (Neural Brain Inspector & Raw Feeds) */}
      <div className="rounded-lg border border-rm-border bg-rm-sidebar">
        <button
          type="button"
          onClick={() => setShowArenaTech((v) => !v)}
          data-testid="arena-toggle-tech-btn"
          className="w-full flex items-center justify-between gap-2 px-4 py-3 text-xs font-semibold text-rm-ink hover:bg-rm-elevated/60 transition-colors"
        >
          <span>
            {isFa
              ? "جزئیات فنی آرنا (مغز شبکه عصبی، فیدهای بازار و لاگ)"
              : "Arena Technical Details (Neural Brain Inspector & Feeds)"}
          </span>
          {isAdvanced || showArenaTech ? (
            <ChevronUp className="h-4 w-4 text-rm-muted shrink-0" />
          ) : (
            <ChevronDown className="h-4 w-4 text-rm-muted shrink-0" />
          )}
        </button>

        {(isAdvanced || showArenaTech) && (
          <div className="space-y-4 p-4 pt-1 border-t border-rm-border/80">
            {/* Active & Skipped Real Market Feeds Strip */}
            {(arena.activeMarkets.length > 0 || arena.skippedMarkets.length > 0) && (
              <section className="rounded-lg border border-rm-border bg-rm-surface px-4 py-3 flex flex-wrap items-center gap-x-4 gap-y-2 text-xs">
                {arena.activeMarkets.map((m) => (
                  <div key={m.symbol} dir="ltr" className="flex items-center gap-1.5 font-mono tabular-nums whitespace-nowrap">
                    <span className="font-semibold text-rm-ink">{m.symbol}</span>
                    <span className="text-rm-muted">{fmtPrice(m.closePrice)}</span>
                    <span className="text-[10px] text-rm-subtle">
                      {m.regime} · {m.session}
                      {m.executionSymbol !== m.symbol ? ` · via ${m.executionSymbol}` : ""}
                    </span>
                  </div>
                ))}
                {arena.skippedMarkets.map((sk) => (
                  <div key={sk.symbol} className="text-[11px] text-rm-amber-ink/85 whitespace-nowrap">
                    <span className="font-mono font-medium">{sk.symbol}</span> · {sk.reason}
                  </div>
                ))}
              </section>
            )}

            {/* Neural Brain Inspector */}
            {selectedAgent && (
              <section className="rounded-lg border border-rm-border bg-rm-surface p-4 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-rm-border/80 pb-3">
            <div>
              <h3 className="text-sm font-semibold text-rm-ink">
                {selectedAgent.genome.styleTag === "AAT_SYSTEM"
                  ? isFa
                    ? "بازرس سیستم کالیبره‌شده ربات (AAT)"
                    : "Calibrated AAT System Inspector"
                  : selectedAgent.genome.styleTag === "FVG_ONLY"
                    ? isFa
                      ? "بازرس ربات اختصاصی FVG"
                      : "Pure FVG Strategy Inspector"
                    : isFa
                      ? "بازرس مغز شبکه عصبی"
                      : "Neural Brain Inspector"}{" "}
                ·{" "}
                <span style={{ color: AGENT_COLORS[selectedAgent.id] }}>
                  {isFa ? selectedAgent.genome.nameFa : selectedAgent.genome.name}
                </span>
              </h3>
              {selectedAgent.genome.styleTag === "AAT_SYSTEM" ? (
                <p className="text-xs text-rm-muted mt-0.5 font-mono tabular-nums">
                  {isFa ? "اسپات 1x کالیبره‌شده · محافظه‌کاری غیرجهشی" : "1x Spot Calibrated Pipeline · Immune to RL Mutation"}
                </p>
              ) : selectedAgent.genome.styleTag === "FVG_ONLY" ? (
                <p className="text-xs text-rm-muted mt-0.5">
                  {isFa
                    ? "فقط پرایس‌اکشن گپ ارزش منصفانه (FVG سه‌کندلی) · بدون اندیکاتور یا جهش شبکه عصبی"
                    : "Pure 3-Candle Fair Value Gap Strategy · Zero Indicators · Zero RL Mutation"}
                </p>
              ) : (
                <p className="text-xs text-rm-muted mt-0.5 font-mono tabular-nums">
                  Steps {selectedAgent.trainMetrics.stepsTotal} · PolicyLoss {selectedAgent.trainMetrics.policyLoss.toFixed(4)} · CriticLoss {selectedAgent.trainMetrics.criticLoss.toFixed(4)} · RuinLoss {selectedAgent.trainMetrics.ruinLoss.toFixed(4)} · Entropy {selectedAgent.trainMetrics.entropy.toFixed(3)} · CumReward {selectedAgent.cumulativeReward.toFixed(2)}
                </p>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {selectedAgent.genome.styleTag === "AAT_SYSTEM" && onOpenAatCalibration && (
                <button
                  type="button"
                  onClick={onOpenAatCalibration}
                  data-testid="arena-configure-aat-btn"
                  className="rounded border border-rm-accent/50 bg-rm-accent/15 px-2.5 py-1 text-xs font-medium text-rm-accent hover:bg-rm-accent/25 whitespace-nowrap"
                >
                  {isFa ? "ویرایش کالیبراسیون AAT" : "Configure AAT Calibration"}
                </button>
              )}
              {selectedAgent.lastInspection && (
                <div dir="ltr" className="text-xs text-rm-body font-mono tabular-nums">
                  Last: {selectedAgent.lastInspection.lastSymbol} ({selectedAgent.lastInspection.lastVenue}) · {selectedAgent.lastInspection.lastAction}
                </div>
              )}
            </div>
          </div>

          {selectedAgent.lastInspection?.aatTelemetry && (
            <div
              data-testid="arena-aat-telemetry"
              className="rounded-md border border-rm-border bg-rm-canvas p-3 grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3 text-xs"
            >
              <div>
                <div className="text-[11px] text-rm-muted">{isFa ? "حالت یادگیری" : "Learning Mode"}</div>
                <div className="font-mono text-rm-ink font-medium">
                  <span dir="ltr" className="inline-block">{selectedAgent.lastInspection.aatTelemetry.learningMode}</span>
                </div>
              </div>
              <div>
                <div className="text-[11px] text-rm-muted">{isFa ? "استراتژی منتخب" : "Strategy"}</div>
                <div className="font-mono text-rm-accent font-medium">
                  <span dir="ltr" className="inline-block">{selectedAgent.lastInspection.aatTelemetry.selectedStrategyId}</span>
                </div>
              </div>
              <div>
                <div className="text-[11px] text-rm-muted">{isFa ? "امتیاز Ensemble" : "Ensemble Score"}</div>
                <div className="font-mono tabular-nums text-rm-ink font-medium">
                  <span dir="ltr" className="inline-block">{selectedAgent.lastInspection.aatTelemetry.ensembleScore.toFixed(3)}</span>
                </div>
              </div>
              <div>
                <div className="text-[11px] text-rm-muted">{isFa ? "احتمال Meta-Label" : "Meta-Label Prob"}</div>
                <div className="font-mono tabular-nums text-rm-ink font-medium">
                  <span dir="ltr" className="inline-block">{selectedAgent.lastInspection.aatTelemetry.metaLabelProbPct.toFixed(1)}%</span>
                </div>
              </div>
              <div>
                <div className="text-[11px] text-rm-muted">{isFa ? "انحراف بازار (PSI)" : "Drift PSI"}</div>
                <div className="font-mono tabular-nums text-rm-ink font-medium">
                  <span dir="ltr" className="inline-block">{selectedAgent.lastInspection.aatTelemetry.driftPsi.toFixed(3)}</span>
                </div>
              </div>
              <div>
                <div className="text-[11px] text-rm-muted">{isFa ? "وضعیت ریسک (بدون وتو)" : "Risk Status (No Veto)"}</div>
                <div className={selectedAgent.lastInspection.aatTelemetry.croVetoReason ? "font-mono text-rm-amber-ink font-medium" : "font-mono text-rm-jade-ink font-medium"}>
                  {selectedAgent.lastInspection.aatTelemetry.croVetoReason
                    ? isFa ? "هشدار ریسک" : "ADVISORY"
                    : isFa ? "عادی" : "CLEAR"}
                </div>
              </div>
              {selectedAgent.lastInspection.aatTelemetry.croVetoReason && (
                <div className="col-span-full text-[11px] text-rm-amber-ink border-t border-rm-border/60 pt-1.5">
                  {selectedAgent.lastInspection.aatTelemetry.croVetoReason}
                </div>
              )}
            </div>
          )}

          {selectedAgent.lastInspection?.fvgTelemetry && (() => {
            const ft = selectedAgent.lastInspection.fvgTelemetry;
            const sigTone =
              ft.signal === "LONG"
                ? "text-rm-jade"
                : ft.signal === "SHORT"
                  ? "text-rm-crimson"
                  : ft.signal === "CLOSE" || ft.signal === "TRAIL_PARTIAL"
                    ? "text-rm-amber-ink"
                    : "text-rm-ink";
            return (
              <div
                data-testid="arena-fvg-telemetry"
                className="rounded-md border border-rm-border bg-rm-canvas p-3 space-y-2.5 text-xs"
              >
                <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
                  <div>
                    <div className="text-[11px] text-rm-muted">{isFa ? "سیگنال FVG" : "FVG Signal"}</div>
                    <div className={`font-mono font-semibold ${sigTone}`}>
                      <span dir="ltr" className="inline-block">{ft.signal}</span>
                    </div>
                  </div>
                  <div>
                    <div className="text-[11px] text-rm-muted">{isFa ? "تعداد FVG فعال" : "Active FVGs"}</div>
                    <div className="font-mono tabular-nums text-rm-ink font-medium">
                      <span dir="ltr" className="inline-block">
                        <span className="text-rm-jade">{ft.activeBullishCount}↑</span> /{" "}
                        <span className="text-rm-crimson">{ft.activeBearishCount}↓</span>
                      </span>
                    </div>
                  </div>
                  <div>
                    <div className="text-[11px] text-rm-muted">{isFa ? "محدوده FVG منتخب" : "Active Zone"}</div>
                    <div className="font-mono tabular-nums text-rm-ink font-medium">
                      <span dir="ltr" className="inline-block">
                        {ft.tappedZone ? `${fmtPrice(ft.tappedZone.bottom)}–${fmtPrice(ft.tappedZone.top)}` : "—"}
                      </span>
                    </div>
                  </div>
                  <div>
                    <div className="text-[11px] text-rm-muted">{isFa ? "میانه CE (50%)" : "CE Midpoint"}</div>
                    <div className="font-mono tabular-nums text-rm-ink font-medium">
                      <span dir="ltr" className="inline-block">
                        {ft.tappedZone ? fmtPrice(ft.tappedZone.ce) : "—"}
                      </span>
                    </div>
                  </div>
                  <div>
                    <div className="text-[11px] text-rm-muted">{isFa ? "قدرت / عرض گپ" : "Disp. / Width"}</div>
                    <div className="font-mono tabular-nums text-rm-ink font-medium">
                      <span dir="ltr" className="inline-block">
                        {ft.tappedZone
                          ? `${ft.tappedZone.displacementRatio.toFixed(2)}x · ${ft.tappedZone.gapPct.toFixed(2)}%`
                          : "—"}
                      </span>
                    </div>
                  </div>
                  <div>
                    <div className="text-[11px] text-rm-muted">{isFa ? "SL / TP ساختاری" : "SL / TP"}</div>
                    <div className="font-mono tabular-nums text-rm-ink font-medium">
                      <span dir="ltr" className="inline-block">
                        {ft.structuralStopPrice ? fmtPrice(ft.structuralStopPrice) : "—"} /{" "}
                        {ft.targetPrice ? fmtPrice(ft.targetPrice) : "—"}
                      </span>
                    </div>
                  </div>
                </div>
                <div className="border-t border-rm-border/60 pt-1.5 text-[11px] text-rm-body">
                  {isFa ? ft.reasonFa : ft.reasonEn}
                </div>
              </div>
            );
          })()}

          {!selectedAgent.lastInspection ? (
            <p className="text-xs text-rm-muted py-4 text-center">
              {isFa
                ? "پس از اولین تیک زنده، توزیع تصمیمات، توجه زمانی و مهم‌ترین ویژگی‌های این شبکه اینجا نمایش داده می‌شوند."
                : "Run a live tick to inspect this neural network's action policy, temporal attention, and learned parameters."}
            </p>
          ) : (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
              {/* Policy Probabilities (7 Actions) */}
              <div className="lg:col-span-4 space-y-2">
                <p className="text-xs font-medium text-rm-body">
                  {isFa ? "توزیع احتمال ۷ اقدام (Actor Policy)" : "7-Action Actor Policy & Q-Values"}
                </p>
                <div dir="ltr" className="space-y-1.5">
                  {selectedAgent.lastInspection.actionProbs.map((ap) => (
                    <div key={ap.action} className="space-y-0.5">
                      <div className="flex justify-between text-[11px] font-mono tabular-nums">
                        <span className="text-rm-body">{ap.action}</span>
                        <span className="text-rm-muted">
                          {ap.probPct.toFixed(1)}% · Q {ap.qMin.toFixed(2)}
                        </span>
                      </div>
                      <div className="h-1.5 w-full rounded-xs bg-rm-elevated overflow-hidden">
                        <div
                          className="h-full rounded-xs bg-rm-accent transition-all"
                          style={{ width: `${Math.min(100, Math.max(0, ap.probPct))}%` }}
                        />
                      </div>
                    </div>
                  ))}
                </div>
                <p className="text-[11px] text-rm-muted pt-1">
                  {selectedAgent.lastInspection.lastDecisionNote}
                </p>
              </div>

              {/* Continuous Exec Params + Temporal Attention */}
              <div className="lg:col-span-4 space-y-4">
                <div className="space-y-2">
                  <p className="text-xs font-medium text-rm-body">
                    {isFa ? "پارامترهای اجرایی آموخته‌شده" : "Learned Execution Control"}
                  </p>
                  <div dir="ltr" className="grid grid-cols-2 gap-x-4 gap-y-2 text-xs font-mono tabular-nums">
                    <div className="flex justify-between border-b border-rm-border/70 pb-1">
                      <span className="text-rm-muted">Leverage</span>
                      <span className="text-rm-ink">{selectedAgent.lastInspection.learnedLeverage}x</span>
                    </div>
                    <div className="flex justify-between border-b border-rm-border/70 pb-1">
                      <span className="text-rm-muted">Risk/Trade</span>
                      <span className="text-rm-ink">{selectedAgent.lastInspection.learnedRiskPct}%</span>
                    </div>
                    <div className="flex justify-between border-b border-rm-border/70 pb-1">
                      <span className="text-rm-muted">SL Mult</span>
                      <span className="text-rm-ink">{selectedAgent.lastInspection.learnedSlAtr} ATR</span>
                    </div>
                    <div className="flex justify-between border-b border-rm-border/70 pb-1">
                      <span className="text-rm-muted">TP Target</span>
                      <span className="text-rm-ink">{selectedAgent.lastInspection.learnedTpR} R</span>
                    </div>
                    <div className="flex justify-between border-b border-rm-border/70 pb-1">
                      <span className="text-rm-muted">State V(s)</span>
                      <span className="text-rm-ink">{selectedAgent.lastInspection.stateValue.toFixed(3)}</span>
                    </div>
                    <div className="flex justify-between border-b border-rm-border/70 pb-1">
                      <span className="text-rm-muted">Ruin Risk</span>
                      <span
                        className={
                          selectedAgent.lastInspection.ruinRiskPct >= selectedAgent.genome.ruinVetoThreshold * 100
                            ? "text-rm-crimson"
                            : selectedAgent.lastInspection.ruinRiskPct >= 35
                              ? "text-rm-amber-ink"
                              : "text-rm-jade"
                        }
                      >
                        {selectedAgent.lastInspection.ruinRiskPct.toFixed(1)}%
                      </span>
                    </div>
                  </div>
                </div>

                {/* 8-Bar Temporal Self-Attention */}
                <div className="space-y-1.5">
                  <p className="text-xs font-medium text-rm-body">
                    {isFa ? "وزن توجه زمانی روی ۸ کندل اخیر" : "8-Bar Temporal Self-Attention"}
                  </p>
                  <div dir="ltr" className="grid grid-cols-8 gap-1.5 items-end h-16 pt-2">
                    {selectedAgent.lastInspection.temporalAttention.map((w, idx) => (
                      <div key={idx} className="flex flex-col items-center gap-1 h-full justify-end">
                        <div
                          className="w-full rounded-t-xs bg-rm-accent/85"
                          style={{ height: `${Math.max(8, Math.min(100, w * 280))}%` }}
                          title={`Bar t-${7 - idx}: ${(w * 100).toFixed(1)}%`}
                        />
                        <span className="text-[9px] font-mono text-rm-subtle">
                          {idx === 7 ? "t" : `-${7 - idx}`}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              </div>

              {/* Top Features + Session Breakdown */}
              <div className="lg:col-span-4 space-y-4">
                <div className="space-y-1.5">
                  <p className="text-xs font-medium text-rm-body">
                    {isFa ? "مهم‌ترین ویژگی‌های اثرگذار بر تصمیم" : "Top Influential Input Features"}
                  </p>
                  <div dir="ltr" className="space-y-1 text-[11px] font-mono tabular-nums">
                    {selectedAgent.lastInspection.topFeatures.slice(0, 6).map((f) => (
                      <div key={f.index} className="flex justify-between border-b border-rm-border/50 pb-0.5">
                        <span className="text-rm-body truncate">{f.label}</span>
                        <span className="text-rm-accent shrink-0">{f.score.toFixed(3)}</span>
                      </div>
                    ))}
                  </div>
                </div>

                <div className="space-y-1.5">
                  <p className="text-xs font-medium text-rm-body">
                    {isFa ? "عملکرد به تفکیک سشن زمانی" : "Performance by Trading Session"}
                  </p>
                  <div className="space-y-1 text-[11px] font-mono tabular-nums">
                    {(Object.keys(SESSION_LABELS) as ArenaSessionName[]).map((sKey) => {
                      const b = selectedAgent.sessionStats[sKey];
                      return (
                        <div key={sKey} className="flex justify-between border-b border-rm-border/50 pb-0.5">
                          <span className="text-rm-muted">
                            {isFa ? SESSION_LABELS[sKey].fa : SESSION_LABELS[sKey].en}
                          </span>
                          <span className={b.netPnlUsd > 0 ? "text-rm-jade" : b.netPnlUsd < 0 ? "text-rm-crimson" : "text-rm-muted"}>
                            {b.trades}t · {fmtUsd(b.netPnlUsd)}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                </div>
              </div>
            </div>
          )}
              </section>
            )}
          </div>
        )}
      </div>

      {/* 5. Live & Closed Simulated Trades Ledger */}
      <section className="rounded-lg border border-rm-border bg-rm-surface p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-3">
            <h3 className="text-sm font-semibold text-rm-ink">
              {isFa ? "دفتر معاملات بازار واقعی (باز و بسته)" : "Simulated Real-Market Trade Ledger"}
            </h3>
            <span className="text-xs text-rm-subtle font-mono tabular-nums">{combinedTrades.length}</span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center gap-1 rounded-md border border-rm-border bg-rm-canvas p-0.5">
              {(["ALL", "OPEN", "CLOSED", "LONG", "SHORT"] as const).map((f) => (
                <button
                  key={f}
                  type="button"
                  onClick={() => setLedgerFilter(f)}
                  className={`rounded-sm px-2.5 py-1 text-[11px] font-medium transition-colors whitespace-nowrap ${
                    ledgerFilter === f ? "bg-rm-elevated text-rm-ink" : "text-rm-muted hover:text-rm-body"
                  }`}
                >
                  {f}
                </button>
              ))}
            </div>

            <button
              type="button"
              onClick={() => setOnlySelectedAgentTrades((v) => !v)}
              className={`rounded-md border px-2.5 py-1 text-[11px] font-medium transition-colors whitespace-nowrap ${
                onlySelectedAgentTrades
                  ? "border-rm-accent/60 bg-rm-accent/15 text-rm-accent"
                  : "border-rm-border bg-rm-canvas text-rm-muted hover:text-rm-body"
              }`}
            >
              {isFa ? "فقط ایجنت انتخابی" : "Selected Agent Only"}
            </button>

            <input
              type="text"
              value={ledgerSearch}
              onChange={(e) => setLedgerSearch(e.target.value)}
              placeholder={isFa ? "جستجوی نماد..." : "Filter symbol..."}
              className="w-32 rounded-md border border-rm-border bg-rm-canvas px-2.5 py-1 text-xs text-rm-ink placeholder:text-rm-subtle focus:border-rm-accent focus:outline-none"
            />
          </div>
        </div>

        {combinedTrades.length === 0 ? (
          <div className="py-8 text-center text-xs text-rm-muted border border-dashed border-rm-border rounded-md">
            {isFa
              ? "هنوز معامله‌ای مطابق این فیلتر ثبت نشده است. با اجرای تیک زنده یا پیش‌آموزش تاریخچه واقعی، معاملات این‌جا ثبت می‌شوند."
              : "No simulated real-market trades match this filter yet."}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table dir="ltr" className="w-full text-xs border-collapse font-mono tabular-nums">
              <thead>
                <tr className="border-b border-rm-border text-rm-muted text-[11px]">
                  <th className="py-2 text-left font-medium">Agent</th>
                  <th className="py-2 text-left font-medium">Symbol / Feed</th>
                  <th className="py-2 text-left font-medium">Side</th>
                  <th className="py-2 text-right font-medium">Entry</th>
                  <th className="py-2 text-right font-medium">Mark / Exit</th>
                  <th className="py-2 text-right font-medium">SL / TP</th>
                  <th className="py-2 text-right font-medium">Lev</th>
                  <th className="py-2 text-right font-medium">Carry</th>
                  <th className="py-2 text-right font-medium">PnL ($)</th>
                  <th className="py-2 text-right font-medium">Status</th>
                  {onInspectTradeOnChart && <th className="py-2 text-right font-medium">Chart</th>}
                </tr>
              </thead>
              <tbody>
                {combinedTrades.slice(0, 60).map((t) => {
                  const pnl = t.status === "OPEN" ? t.unrealizedPnlUsd : t.realizedPnlUsd;
                  const rVal = t.status === "OPEN" ? t.unrealizedR : t.realizedR;
                  const carryCost = t.carryFeesUsd ?? 0;
                  return (
                    <tr
                      key={t.id}
                      onClick={() => onInspectTradeOnChart?.(t)}
                      title={`${t.entryReason}${t.exitReason ? ` | Exit: ${t.exitReason}` : ""}`}
                      className={`border-b border-rm-border/50 transition-colors ${
                        onInspectTradeOnChart ? "cursor-pointer hover:bg-rm-elevated/60" : "hover:bg-rm-elevated/35"
                      }`}
                    >
                      <td className="py-2 pr-2 font-sans text-rm-body whitespace-nowrap">
                        {agentNameById[t.agentId] ?? t.agentId}
                      </td>
                      <td className="py-2 pr-2 whitespace-nowrap">
                        <span className="text-rm-ink font-medium">{t.symbol}</span>
                        <span className="block text-[10px] text-rm-subtle font-sans truncate max-w-[160px]">
                          {t.venueUsed}
                        </span>
                      </td>
                      <td className={`py-2 pr-2 font-semibold ${t.side === "LONG" ? "text-rm-jade" : "text-rm-crimson"}`}>
                        {t.side}
                      </td>
                      <td className="py-2 text-right text-rm-body">{fmtPrice(t.entryPrice)}</td>
                      <td className="py-2 text-right text-rm-body">
                        {fmtPrice(t.status === "OPEN" ? t.currentPrice : t.exitPrice ?? t.currentPrice)}
                      </td>
                      <td className="py-2 text-right text-[11px] text-rm-muted">
                        {fmtPrice(t.stopPrice)} / {fmtPrice(t.takeProfitPrice)}
                        {t.trailingActive ? " (Trail)" : ""}
                      </td>
                      <td className="py-2 text-right text-rm-body">{t.leverage}x</td>
                      <td
                        className={`py-2 text-right text-[11px] ${
                          carryCost < 0 ? "text-rm-jade" : carryCost > 0 ? "text-rm-amber-ink" : "text-rm-subtle"
                        }`}
                      >
                        {Math.abs(carryCost) > 0.005 ? fmtUsd(-carryCost) : "$0.00"}
                      </td>
                      <td className={`py-2 text-right font-medium ${pnl >= 0 ? "text-rm-jade" : "text-rm-crimson"}`}>
                        {fmtUsd(pnl)}
                        <span className="block text-[10px] opacity-80">
                          {rVal >= 0 ? "+" : ""}
                          {rVal.toFixed(2)}R
                        </span>
                      </td>
                      <td className="py-2 pl-2 text-right text-[11px] whitespace-nowrap text-rm-body">
                        {t.status}
                      </td>
                      {onInspectTradeOnChart && (
                        <td className="py-2 pl-2 text-right whitespace-nowrap">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              onInspectTradeOnChart(t);
                            }}
                            aria-label={`Inspect ${t.side} ${t.symbol} on chart`}
                            className="rounded border border-rm-accent/40 bg-rm-accent/12 px-2 py-0.5 text-[10px] font-sans font-medium text-rm-accent-hover hover:bg-rm-accent/20"
                          >
                            {isFa ? "چارت" : "Chart"}
                          </button>
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* 6. Generation Hall of Fame */}
      {arena.generationHistory.length > 0 && (
        <section className="rounded-lg border border-rm-border bg-rm-surface p-4 space-y-2.5">
          <h3 className="text-sm font-semibold text-rm-ink">
            {isFa ? "تاریخچه تکامل نسل‌ها (Hall of Fame)" : "Generation Evolution History"}
          </h3>
          <div className="overflow-x-auto">
            <table dir="ltr" className="w-full text-xs border-collapse font-mono tabular-nums">
              <thead>
                <tr className="border-b border-rm-border text-rm-muted text-[11px]">
                  <th className="py-1.5 text-left font-medium">Gen</th>
                  <th className="py-1.5 text-left font-medium">Champion</th>
                  <th className="py-1.5 text-left font-medium">Trigger</th>
                  <th className="py-1.5 text-right font-medium">Return</th>
                  <th className="py-1.5 text-right font-medium">Max DD</th>
                  <th className="py-1.5 text-right font-medium">Win%</th>
                  <th className="py-1.5 text-right font-medium">Bankrupt</th>
                  <th className="py-1.5 text-right font-medium">Fitness</th>
                </tr>
              </thead>
              <tbody>
                {arena.generationHistory.slice(0, 12).map((g) => (
                  <tr key={`${g.generation}-${g.endedAtUtc}`} className="border-b border-rm-border/50">
                    <td className="py-1.5 text-rm-body">#{g.generation}</td>
                    <td className="py-1.5 font-sans text-rm-accent-hover">{g.championName}</td>
                    <td className="py-1.5 text-rm-muted">{g.reason}</td>
                    <td className={`py-1.5 text-right ${g.championReturnPct >= 0 ? "text-rm-jade" : "text-rm-crimson"}`}>
                      {g.championReturnPct >= 0 ? "+" : ""}
                      {g.championReturnPct.toFixed(2)}%
                    </td>
                    <td className="py-1.5 text-right text-rm-body">-{g.championMaxDdPct.toFixed(1)}%</td>
                    <td className="py-1.5 text-right text-rm-body">{g.championWinRatePct.toFixed(0)}%</td>
                    <td className="py-1.5 text-right text-rm-muted">{g.bankruptCount}</td>
                    <td className="py-1.5 text-right text-rm-accent">{g.championFitness.toFixed(1)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* Configuration Modal */}
      {showConfig && draftConfig && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
          <div className="w-full max-w-lg rounded-lg border border-rm-border bg-rm-surface p-5 space-y-4">
            <div className="flex items-center justify-between border-b border-rm-border pb-3">
              <h3 className="text-sm font-semibold text-rm-ink">
                {isFa ? "تنظیمات آرنای معامله‌گری" : "Arena Configuration"}
              </h3>
              <button
                type="button"
                onClick={() => setShowConfig(false)}
                className="text-rm-muted hover:text-rm-ink"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="grid grid-cols-2 gap-3 text-xs">
              <label className="space-y-1">
                <span className="text-rm-muted">{isFa ? "سرمایه اولیه ($)" : "Initial Capital ($)"}</span>
                <input
                  type="number"
                  min={100}
                  max={1000000}
                  step={500}
                  value={draftConfig.initialCapitalUsd}
                  onChange={(e) =>
                    setDraftConfig({ ...draftConfig, initialCapitalUsd: Number(e.target.value) || 10000 })
                  }
                  className="w-full rounded-md border border-rm-border bg-rm-canvas px-2.5 py-1.5 font-mono text-rm-ink"
                />
              </label>

              <label className="space-y-1">
                <span className="text-rm-muted">{isFa ? "سقف اهرم (1x–5x)" : "Max Leverage (1x–5x)"}</span>
                <input
                  type="number"
                  min={1}
                  max={5}
                  step={0.5}
                  value={draftConfig.maxLeverage}
                  onChange={(e) =>
                    setDraftConfig({ ...draftConfig, maxLeverage: Number(e.target.value) || 3 })
                  }
                  className="w-full rounded-md border border-rm-border bg-rm-canvas px-2.5 py-1.5 font-mono text-rm-ink"
                />
              </label>

              <label className="space-y-1">
                <span className="text-rm-muted">{isFa ? "آستانه ورشکستگی (%)" : "Bankruptcy Floor (%)"}</span>
                <input
                  type="number"
                  min={15}
                  max={65}
                  value={draftConfig.bankruptcyFloorPct}
                  onChange={(e) =>
                    setDraftConfig({ ...draftConfig, bankruptcyFloorPct: Number(e.target.value) || 35 })
                  }
                  className="w-full rounded-md border border-rm-border bg-rm-canvas px-2.5 py-1.5 font-mono text-rm-ink"
                />
              </label>

              <label className="space-y-1">
                <span className="text-rm-muted">{isFa ? "کول‌داون تیک (ثانیه)" : "Tick Cooldown (sec)"}</span>
                <input
                  type="number"
                  min={120}
                  max={3600}
                  step={60}
                  value={draftConfig.tickCooldownSec}
                  onChange={(e) =>
                    setDraftConfig({ ...draftConfig, tickCooldownSec: Number(e.target.value) || 300 })
                  }
                  className="w-full rounded-md border border-rm-border bg-rm-canvas px-2.5 py-1.5 font-mono text-rm-ink"
                />
              </label>

              <label className="space-y-1">
                <span className="text-rm-muted">{isFa ? "تایم‌فریم تصمیم" : "Decision Timeframe"}</span>
                <select
                  value={draftConfig.timeframe}
                  onChange={(e) => setDraftConfig({ ...draftConfig, timeframe: e.target.value as Timeframe })}
                  className="w-full rounded-md border border-rm-border bg-rm-canvas px-2.5 py-1.5 font-mono text-rm-ink"
                >
                  {(["5m", "15m", "1h", "4h", "1d"] as Timeframe[]).map((tf) => (
                    <option key={tf} value={tf}>
                      {tf}
                    </option>
                  ))}
                </select>
              </label>

              <label className="space-y-1">
                <span className="text-rm-muted">{isFa ? "معامله تا تکامل خودکار" : "Trades per Generation"}</span>
                <input
                  type="number"
                  min={12}
                  max={120}
                  value={draftConfig.generationMaxTrades}
                  onChange={(e) =>
                    setDraftConfig({ ...draftConfig, generationMaxTrades: Number(e.target.value) || 35 })
                  }
                  className="w-full rounded-md border border-rm-border bg-rm-canvas px-2.5 py-1.5 font-mono text-rm-ink"
                />
              </label>
            </div>

            <div className="space-y-1.5">
              <span className="text-xs text-rm-muted">
                {isFa ? "نمادهای واقعی فعال در آرنا (حداکثر ۱۰):" : "Active Real-Market Symbols (max 10):"}
              </span>
              <div dir="ltr" className="flex flex-wrap gap-1.5">
                {symbolPool.map((sym) => {
                  const active = draftConfig.symbols.includes(sym);
                  return (
                    <button
                      key={sym}
                      type="button"
                      onClick={() => {
                        const nextSyms = active
                          ? draftConfig.symbols.filter((s) => s !== sym)
                          : draftConfig.symbols.length < 10
                            ? [...draftConfig.symbols, sym]
                            : draftConfig.symbols;
                        if (nextSyms.length > 0) setDraftConfig({ ...draftConfig, symbols: nextSyms });
                      }}
                      className={`rounded-md border px-2.5 py-1 text-xs font-mono transition-colors ${
                        active
                          ? "border-rm-accent bg-rm-accent/20 text-rm-accent-hover"
                          : "border-rm-border bg-rm-canvas text-rm-muted hover:text-rm-body"
                      }`}
                    >
                      {sym}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Realism Guardrails & Remote Alert Channels */}
            <div className="space-y-2 border-t border-rm-border pt-3 text-xs">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <label className="flex items-center gap-2 text-rm-body cursor-pointer">
                  <input
                    type="checkbox"
                    checked={draftConfig.correlationGuardEnabled ?? true}
                    onChange={(e) =>
                      setDraftConfig({ ...draftConfig, correlationGuardEnabled: e.target.checked })
                    }
                    className="accent-rm-accent"
                  />
                  <span>{isFa ? "محافظ همبستگی پورتفو" : "Correlation Guard"}</span>
                </label>
                <label className="flex items-center gap-2 text-rm-body cursor-pointer">
                  <input
                    type="checkbox"
                    checked={draftConfig.carryFeesEnabled ?? true}
                    onChange={(e) =>
                      setDraftConfig({ ...draftConfig, carryFeesEnabled: e.target.checked })
                    }
                    className="accent-rm-accent"
                  />
                  <span>{isFa ? "فاندینگ کریپتو و سواپ فارکس" : "Perp Funding & FX Swap"}</span>
                </label>
              </div>

              <div className="rounded-md border border-rm-border bg-rm-canvas p-2.5 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-medium text-rm-ink">
                    {isFa ? "هشدارهای ۲۴/۷ ایمیل و تلگرام" : "24/7 Email & Telegram Alerts"}
                  </span>
                  <span dir="ltr" className="text-[10px] font-mono text-rm-muted">
                    Email: {alertsStatus.emailConfigured ? "READY" : "NOT SET"} · TG:{" "}
                    {alertsStatus.telegramConfigured ? "READY" : "NOT SET"}
                  </span>
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-1.5 text-[11px] text-rm-body">
                  <label className="flex items-center gap-1.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={draftConfig.alerts?.emailEnabled ?? true}
                      onChange={(e) =>
                        setDraftConfig({
                          ...draftConfig,
                          alerts: { ...(draftConfig.alerts ?? DEFAULT_ARENA_ALERT_CONFIG), emailEnabled: e.target.checked },
                        })
                      }
                      className="accent-rm-jade"
                    />
                    <span>Email</span>
                  </label>
                  <label className="flex items-center gap-1.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={draftConfig.alerts?.telegramEnabled ?? true}
                      onChange={(e) =>
                        setDraftConfig({
                          ...draftConfig,
                          alerts: { ...(draftConfig.alerts ?? DEFAULT_ARENA_ALERT_CONFIG), telegramEnabled: e.target.checked },
                        })
                      }
                      className="accent-rm-accent"
                    />
                    <span>Telegram</span>
                  </label>
                  <label className="flex items-center gap-1.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={draftConfig.alerts?.notifyChampionOnly ?? true}
                      onChange={(e) =>
                        setDraftConfig({
                          ...draftConfig,
                          alerts: { ...(draftConfig.alerts ?? DEFAULT_ARENA_ALERT_CONFIG), notifyChampionOnly: e.target.checked },
                        })
                      }
                      className="accent-rm-amber"
                    />
                    <span>{isFa ? "فقط قهرمان" : "Champ Only"}</span>
                  </label>
                  <label className="flex items-center gap-1.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={draftConfig.alerts?.notifyOnOpen ?? true}
                      onChange={(e) =>
                        setDraftConfig({
                          ...draftConfig,
                          alerts: { ...(draftConfig.alerts ?? DEFAULT_ARENA_ALERT_CONFIG), notifyOnOpen: e.target.checked },
                        })
                      }
                      className="accent-rm-jade"
                    />
                    <span>{isFa ? "ورود" : "On Open"}</span>
                  </label>
                  <label className="flex items-center gap-1.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={draftConfig.alerts?.notifyOnClose ?? true}
                      onChange={(e) =>
                        setDraftConfig({
                          ...draftConfig,
                          alerts: { ...(draftConfig.alerts ?? DEFAULT_ARENA_ALERT_CONFIG), notifyOnClose: e.target.checked },
                        })
                      }
                      className="accent-rm-crimson"
                    />
                    <span>{isFa ? "خروج / لیکویید" : "Close / Liq"}</span>
                  </label>
                  <label className="flex items-center gap-1.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={draftConfig.alerts?.notifyOnEvolution ?? true}
                      onChange={(e) =>
                        setDraftConfig({
                          ...draftConfig,
                          alerts: { ...(draftConfig.alerts ?? DEFAULT_ARENA_ALERT_CONFIG), notifyOnEvolution: e.target.checked },
                        })
                      }
                      className="accent-rm-amber"
                    />
                    <span>{isFa ? "تکامل نسل" : "Evolution"}</span>
                  </label>
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => void handleTestArenaAlerts()}
                    disabled={busyAction !== null}
                    className="rounded border border-rm-accent/40 bg-rm-accent/12 px-2.5 py-1 text-[11px] font-medium text-rm-accent-hover hover:bg-rm-accent/20 disabled:opacity-50"
                  >
                    {isFa ? "تست ارسال ایمیل / تلگرام" : "Test Email / Telegram"}
                  </button>
                  {testAlertSummary && (
                    <span dir="ltr" className="text-[10.5px] font-mono text-rm-body">
                      {testAlertSummary}
                    </span>
                  )}
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-rm-border pt-3">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => void handleReset(true)}
                  disabled={busyAction !== null}
                  className="inline-flex items-center gap-1 rounded-md border border-rm-amber/50 px-2.5 py-1.5 text-xs text-rm-amber-ink hover:bg-rm-amber/10"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  {isFa ? "ریست سرمایه (حفظ مغز)" : "Reset Capital (Keep AI)"}
                </button>
                <button
                  type="button"
                  onClick={() => void handleReset(false)}
                  disabled={busyAction !== null}
                  className="rounded-md border border-rm-crimson/50 px-2.5 py-1.5 text-xs text-rm-crimson-ink hover:bg-rm-crimson/10"
                >
                  {isFa ? "ریست کامل" : "Full Reset"}
                </button>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setShowConfig(false)}
                  className="rounded-md border border-rm-border px-3 py-1.5 text-xs text-rm-body hover:text-rm-ink"
                >
                  {isFa ? "انصراف" : "Cancel"}
                </button>
                <button
                  type="button"
                  onClick={() => void handleSaveConfig()}
                  disabled={busyAction !== null}
                  className="rounded-md bg-rm-accent px-3.5 py-1.5 text-xs font-semibold text-rm-accent-contrast hover:bg-rm-accent-hover disabled:opacity-50"
                >
                  {isFa ? "ذخیره تنظیمات" : "Save Settings"}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
