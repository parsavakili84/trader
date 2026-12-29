import React, { useState, useMemo, useEffect, useCallback, useRef } from "react";
import {
  Crosshair,
  Play,
  Pause,
  Settings,
  RefreshCw,
  Copy,
  Check,
  TrendingUp,
  TrendingDown,
  Target,
  ShieldAlert,
  BarChart2,
  Trash2,
  Plus,
  X,
  StickyNote,
  ZoomIn,
  ZoomOut,
  RotateCcw,
  Maximize2,
  Minimize2,
  ChevronLeft,
  ChevronRight,
  ChevronsRight,
} from "lucide-react";
import type { DataMode, OhlcBar, Timeframe, Venue } from "../quant/types";
import { calculatePositionRisk } from "../quant/paperAndRisk";
import { FvgBacktestPanel } from "./FvgBacktestPanel";
import { PaperJournalAnalyticsPanel } from "./PaperJournalAnalyticsPanel";
import { fromFvgPaperTrades } from "../quant/paperPerformanceAnalytics";
import { runFvgBacktestReport, type FvgBacktestTargetLevel } from "../quant/fvgBacktester";
import {
  analyzeLiquidityGrabSetup,
  buildChartPositionBox,
  type ChartPositionBox,
} from "../quant/liquidityGrab";
import {
  MIN_VISIBLE_BARS,
  applyVerticalPriceTransform,
  clampViewport,
  zoomViewportAtAnchor,
} from "../quant/chartViewport";
import {
  DEFAULT_FVG_BOT_CONFIG,
  aggregateBarsToHigherTf,
  buildFvgTradePlan,
  combineHtfTrends,
  computeHtfTrendFromBars,
  loadFvgBotConfig,
  loadFvgPaperTrades,
  markToMarketFvgTrades,
  runStandaloneFvgBacktest,
  sanitizeFvgBotConfig,
  saveFvgBotConfig,
  saveFvgPaperTrades,
  scanPureFvgZonesWithConfig,
  type FvgBotConfig,
  type FvgEntryMode,
  type FvgHtfAlignmentFilter,
  type FvgPaperTrade,
  type FvgStopMode,
  type FvgTpMode,
  type FvgTradePlan,
  type PureFvgZone,
} from "../quant/fvgBotStrategy";
import {
  clearFvgServerTrades,
  closeFvgServerTrade,
  fetchFvgServerState,
  openFvgServerTrade,
  runFvgServerTick,
  saveFvgServerConfig,
  saveFvgServerTradeNotes,
  type FvgStateDto,
} from "../lib/fvgApi";

const PRESET_FVG_TAGS = [
  "HTF_ALIGNED",
  "A+_DISPLACEMENT",
  "NY_SESSION",
  "COUNTER_TREND",
  "REVENGE_AVOID",
] as const;

function computeQuickEmaBias(bars: OhlcBar[]): { bias: "BULLISH" | "BEARISH" | "NEUTRAL" } | null {
  if (bars.length < 25) return null;
  const ema = (period: number): number => {
    const k = 2 / (period + 1);
    let val = bars[0].close;
    for (let i = 1; i < bars.length; i++) {
      val = bars[i].close * k + val * (1 - k);
    }
    return val;
  };
  const fast = ema(20);
  const slow = ema(50);
  const last = bars[bars.length - 1].close;
  if (fast > slow && last >= fast * 0.998) return { bias: "BULLISH" };
  if (fast < slow && last <= fast * 1.002) return { bias: "BEARISH" };
  return { bias: "NEUTRAL" };
}

interface FvgBotViewProps {
  symbol: string;
  timeframe: Timeframe;
  bars: OhlcBar[];
  availableSymbols: string[];
  onChangeSymbol: (symbol: string) => void;
  onChangeTimeframe: (tf: Timeframe) => void;
  onRefreshData: () => void;
  isRefreshing: boolean;
  primaryVenue?: Venue;
  dataMode?: DataMode;
  onFvgStateSync?: (state: FvgStateDto) => void;
  lang: "en" | "fa";
}

function fmtPrice(v: number | null | undefined): string {
  if (typeof v !== "number" || !Number.isFinite(v)) return "—";
  if (v >= 1000) return v.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  if (v >= 10) return v.toLocaleString("en-US", { minimumFractionDigits: 3, maximumFractionDigits: 3 });
  return v.toLocaleString("en-US", { minimumFractionDigits: 5, maximumFractionDigits: 5 });
}

function fmtUsd(v: number): string {
  const sign = v < 0 ? "-" : "";
  return `${sign}$${Math.abs(v).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function fmtBarTime(sec: number): string {
  const d = new Date(sec * 1000);
  const mm = String(d.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(d.getUTCDate()).padStart(2, "0");
  const hh = String(d.getUTCHours()).padStart(2, "0");
  const mi = String(d.getUTCMinutes()).padStart(2, "0");
  return `${mm}-${dd} ${hh}:${mi}`;
}

export const FvgBotView: React.FC<FvgBotViewProps> = ({
  symbol,
  timeframe,
  bars,
  availableSymbols,
  onChangeSymbol,
  onChangeTimeframe,
  onRefreshData,
  isRefreshing,
  primaryVenue = "binance",
  dataMode = "live",
  onFvgStateSync,
  lang,
}) => {
  const isFa = lang === "fa";
  const [config, setConfig] = useState<FvgBotConfig>(() => loadFvgBotConfig());
  const [activeSubView, setActiveSubView] = useState<"live" | "backtest">("live");
  const [showSettings, setShowSettings] = useState(false);
  const [zoneFilter, setZoneFilter] = useState<"ACTIVE" | "BULLISH" | "BEARISH" | "INVALIDATED">("ACTIVE");
  const [selectedZoneId, setSelectedZoneId] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [paperTrades, setPaperTrades] = useState<FvgPaperTrade[]>(() => loadFvgPaperTrades());
  const [lastAutoBarKey, setLastAutoBarKey] = useState<string>("");
  const [backtestSeed, setBacktestSeed] = useState(0);
  const [serverState, setServerState] = useState<FvgStateDto | null>(null);
  const [serverHydrated, setServerHydrated] = useState(false);
  const [serverTicking, setServerTicking] = useState(false);
  const [syncBadge, setSyncBadge] = useState<"idle" | "syncing" | "synced" | "local">("idle");
  const [editingNoteTradeId, setEditingNoteTradeId] = useState<string | null>(null);
  const [draftNote, setDraftNote] = useState("");
  const [draftTags, setDraftTags] = useState<string[]>([]);
  const [savingNote, setSavingNote] = useState(false);
  const [chartVisibleBars, setChartVisibleBars] = useState<number>(64);
  const [fvgPanOffset, setFvgPanOffset] = useState<number>(0);
  const [fvgAutoScale, setFvgAutoScale] = useState<boolean>(true);
  const [fvgYScale, setFvgYScale] = useState<number>(1);
  const [fvgYPanFrac, setFvgYPanFrac] = useState<number>(0);
  const [fvgFullscreen, setFvgFullscreen] = useState<boolean>(false);
  const [fvgHoverIdx, setFvgHoverIdx] = useState<number | null>(null);
  const [fvgHoverY, setFvgHoverY] = useState<number | null>(null);
  const [fvgHoverZone, setFvgHoverZone] = useState<"plot" | "yaxis" | "none">("none");
  const [fvgIsDragging, setFvgIsDragging] = useState<boolean>(false);
  const [showTradeBox, setShowTradeBox] = useState(true);
  const [showLiquidityGrabs, setShowLiquidityGrabs] = useState(true);

  const fvgSvgRef = useRef<SVGSVGElement | null>(null);
  const fvgViewportRef = useRef({
    visibleCount: 64,
    panOffset: 0,
    totalBars: bars.length,
    autoScale: true,
    yScale: 1,
    yPanFrac: 0,
  });
  const fvgDragRef = useRef<{
    mode: "pan" | "yaxis";
    startX: number;
    startY: number;
    startPanOffset: number;
    startYScale: number;
    startYPanFrac: number;
    visibleAtStart: number;
    plotWidthPx: number;
    plotHeightPx: number;
    moved: boolean;
  } | null>(null);
  const fvgPinchRef = useRef<{
    dist: number;
    visibleAtStart: number;
    panOffsetAtStart: number;
    anchorFraction: number;
  } | null>(null);

  useEffect(() => {
    fvgViewportRef.current = {
      visibleCount: chartVisibleBars,
      panOffset: fvgPanOffset,
      totalBars: bars.length,
      autoScale: fvgAutoScale,
      yScale: fvgYScale,
      yPanFrac: fvgYPanFrac,
    };
  }, [chartVisibleBars, fvgPanOffset, bars.length, fvgAutoScale, fvgYScale, fvgYPanFrac]);

  // Reset pan/scale cleanly when switching symbol or timeframe
  useEffect(() => {
    setFvgPanOffset(0);
    setFvgAutoScale(true);
    setFvgYScale(1);
    setFvgYPanFrac(0);
    setFvgHoverIdx(null);
    setFvgHoverY(null);
  }, [symbol, timeframe]);

  // Escape key closes FVG chart fullscreen
  useEffect(() => {
    if (!fvgFullscreen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setFvgFullscreen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [fvgFullscreen]);

  // Non-passive native wheel listener for smooth cursor-anchored zoom & trackpad horizontal pan
  const hasFvgBars = bars.length >= 5;
  useEffect(() => {
    const el = fvgSvgRef.current;
    if (!el || !hasFvgBars) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const vp = fvgViewportRef.current;
      if (vp.totalBars <= 0) return;

      const isHorizontalPan = Math.abs(e.deltaX) > Math.abs(e.deltaY) || e.shiftKey;
      if (isHorizontalPan) {
        const delta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
        const step = Math.max(1, Math.round(vp.visibleCount * 0.08));
        const nextPan = vp.panOffset + (delta > 0 ? -step : step);
        const clamped = clampViewport(vp.visibleCount, nextPan, vp.totalBars, MIN_VISIBLE_BARS);
        setFvgPanOffset(clamped.panOffset);
        return;
      }

      const rect = el.getBoundingClientRect();
      const svgW = 820;
      const padL = 10;
      const padR = 84;
      const innerW = svgW - padL - padR;
      const svgX = rect.width > 0 ? ((e.clientX - rect.left) / rect.width) * svgW : padL + innerW * 0.5;
      const anchorFraction = Math.max(0, Math.min(1, (svgX - padL) / Math.max(1, innerW)));
      const zoomFactor = Math.exp(e.deltaY * 0.0016);
      const next = zoomViewportAtAnchor({
        visibleCount: vp.visibleCount,
        panOffset: vp.panOffset,
        totalBars: vp.totalBars,
        zoomFactor,
        anchorFraction,
        minBars: MIN_VISIBLE_BARS,
      });
      setChartVisibleBars(next.visibleCount);
      setFvgPanOffset(next.panOffset);
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [hasFvgBars, fvgFullscreen, activeSubView]);

  const handleFvgZoom = useCallback((factor: number, anchorFraction = 0.5) => {
    const vp = fvgViewportRef.current;
    if (vp.totalBars <= 0) return;
    const next = zoomViewportAtAnchor({
      visibleCount: vp.visibleCount,
      panOffset: vp.panOffset,
      totalBars: vp.totalBars,
      zoomFactor: factor,
      anchorFraction,
      minBars: MIN_VISIBLE_BARS,
    });
    setChartVisibleBars(next.visibleCount);
    setFvgPanOffset(next.panOffset);
  }, []);

  const handleFvgPanStep = useCallback((direction: -1 | 1) => {
    const vp = fvgViewportRef.current;
    if (vp.totalBars <= 0) return;
    const step = Math.max(3, Math.round(vp.visibleCount * 0.22));
    const nextPan = vp.panOffset + (direction === -1 ? step : -step);
    const clamped = clampViewport(vp.visibleCount, nextPan, vp.totalBars, MIN_VISIBLE_BARS);
    setFvgPanOffset(clamped.panOffset);
  }, []);

  const handleFvgResetAutoScale = useCallback(() => {
    setFvgAutoScale(true);
    setFvgYScale(1);
    setFvgYPanFrac(0);
  }, []);

  const handleFvgResetView = useCallback(() => {
    setChartVisibleBars(64);
    setFvgPanOffset(0);
    setFvgAutoScale(true);
    setFvgYScale(1);
    setFvgYPanFrac(0);
  }, []);

  const handleFvgPresetBars = useCallback((count: number) => {
    const total = fvgViewportRef.current.totalBars;
    const target = total > 0 ? Math.min(total, count) : count;
    const clamped = clampViewport(target, 0, Math.max(total, target), MIN_VISIBLE_BARS);
    setChartVisibleBars(clamped.visibleCount);
    setFvgPanOffset(0);
  }, []);

  // Hydrate 24/7 server state (Turso) on mount
  useEffect(() => {
    let active = true;
    fetchFvgServerState()
      .then((st) => {
        if (!active) return;
        setServerState(st);
        setConfig(sanitizeFvgBotConfig(st.config));
        if (st.paperTrades.length > 0) setPaperTrades(st.paperTrades);
        setSyncBadge("synced");
        setServerHydrated(true);
        onFvgStateSync?.(st);
      })
      .catch(() => {
        if (!active) return;
        setSyncBadge("local");
        setServerHydrated(true);
      });
    return () => {
      active = false;
    };
  }, [onFvgStateSync]);

  // Persist bot config cleanly to localStorage + debounced sync to Turso server
  useEffect(() => {
    saveFvgBotConfig(config);
    if (!serverHydrated) return;
    const timer = window.setTimeout(() => {
      setSyncBadge("syncing");
      saveFvgServerConfig({
        config,
        watchlistSymbols: availableSymbols,
        timeframe: timeframe === "15m" || timeframe === "4h" ? timeframe : "1h",
        flushNow: true,
      })
        .then((st) => {
          setServerState(st);
          setSyncBadge("synced");
        })
        .catch(() => {
          setSyncBadge("local");
        });
    }, 600);
    return () => window.clearTimeout(timer);
  }, [config, serverHydrated, availableSymbols, timeframe]);

  // Persist standalone FVG paper trades locally as cache
  useEffect(() => {
    saveFvgPaperTrades(paperTrades);
  }, [paperTrades]);

  const handleServerTick = useCallback(async () => {
    setServerTicking(true);
    try {
      const st = await runFvgServerTick();
      setServerState(st);
      if (st.paperTrades.length > 0) setPaperTrades(st.paperTrades);
      setSyncBadge("synced");
      onFvgStateSync?.(st);
    } catch {
      setSyncBadge("local");
    } finally {
      setServerTicking(false);
    }
  }, [onFvgStateSync]);

  // Mark-to-market open FVG paper trades strictly on closed bars
  useEffect(() => {
    if (bars.length === 0) return;
    setPaperTrades((prev) => {
      const next = markToMarketFvgTrades(prev, symbol, bars);
      const changed = next.some((t, i) => t !== prev[i]);
      return changed ? next : prev;
    });
  }, [bars, symbol]);

  const allZones = useMemo(() => scanPureFvgZonesWithConfig(bars, config), [bars, config]);

  const activeZones = useMemo(
    () =>
      allZones
        .filter((z) => z.lifecycle !== "INVALIDATED" && z.barsSinceFormed <= config.maxAgeBars)
        .filter((z) => {
          if (config.directionFilter === "LONG_ONLY" && z.direction !== "BULLISH") return false;
          if (config.directionFilter === "SHORT_ONLY" && z.direction !== "BEARISH") return false;
          return true;
        })
        .sort((a, b) => a.barsSinceFormed - b.barsSinceFormed),
    [allZones, config.maxAgeBars, config.directionFilter]
  );

  const activeBullCount = activeZones.filter((z) => z.direction === "BULLISH").length;
  const activeBearCount = activeZones.filter((z) => z.direction === "BEARISH").length;

  const displayedZones = useMemo(() => {
    if (zoneFilter === "INVALIDATED") {
      return allZones.filter((z) => z.lifecycle === "INVALIDATED").slice(-20).reverse();
    }
    if (zoneFilter === "BULLISH") return activeZones.filter((z) => z.direction === "BULLISH");
    if (zoneFilter === "BEARISH") return activeZones.filter((z) => z.direction === "BEARISH");
    return activeZones;
  }, [activeZones, allZones, zoneFilter]);

  const currentPrice = bars.length > 0 ? bars[bars.length - 1].close : 0;

  // Higher-timeframe 4H & 1D trend alignment + compact MTF context strip (15M / 1H / 4H / 1D)
  const serverSymSummary = serverState?.symbolSummaries?.[symbol];
  const localHtf = useMemo(() => {
    const b1h = timeframe === "1h" ? bars : aggregateBarsToHigherTf(bars, 3600);
    const b4h = timeframe === "4h" ? bars : aggregateBarsToHigherTf(bars, 4 * 3600);
    const b1d = timeframe === "1d" ? bars : aggregateBarsToHigherTf(bars, 86400);
    const htf15m = timeframe === "15m" ? computeQuickEmaBias(bars) : null;
    const htf1h = timeframe === "1h" || timeframe === "15m" || timeframe === "5m"
      ? computeQuickEmaBias(b1h)
      : null;
    const htf4h = serverSymSummary?.htf4h ?? computeHtfTrendFromBars(b4h, "4h");
    const htf1d = serverSymSummary?.htf1d ?? computeHtfTrendFromBars(b1d, "1d");
    return { htf15m, htf1h, htf4h, htf1d, combined: combineHtfTrends(htf4h, htf1d) };
  }, [bars, timeframe, serverSymSummary]);

  // Build exact trade plans for all active zones
  const plansByZoneId = useMemo(() => {
    const map = new Map<string, FvgTradePlan>();
    for (const z of activeZones) {
      const p = buildFvgTradePlan({
        bars,
        zone: z,
        allActiveZones: activeZones,
        config,
        htfBias: localHtf.combined,
      });
      if (p) map.set(z.id, p);
    }
    return map;
  }, [activeZones, bars, config, localHtf.combined]);

  // Primary live triggered plan (if any), else closest active zone to current price
  const liveTriggeredPlan = useMemo(() => {
    const triggered = activeZones
      .map((z) => plansByZoneId.get(z.id))
      .filter((p): p is FvgTradePlan => Boolean(p && p.triggeredNow))
      .sort((a, b) => b.displacementRatio - a.displacementRatio);
    return triggered[0] ?? null;
  }, [activeZones, plansByZoneId]);

  const selectedPlan = useMemo<FvgTradePlan | null>(() => {
    if (selectedZoneId) {
      const manual = plansByZoneId.get(selectedZoneId);
      if (manual) return manual;
      const fromAll = allZones.find((z) => z.id === selectedZoneId);
      if (fromAll) {
        return buildFvgTradePlan({
          bars,
          zone: fromAll,
          allActiveZones: activeZones,
          config,
          htfBias: localHtf.combined,
        });
      }
    }
    if (liveTriggeredPlan) return liveTriggeredPlan;
    if (activeZones.length === 0) return null;
    const closest = [...activeZones].sort(
      (a, b) => Math.abs(currentPrice - a.ce) - Math.abs(currentPrice - b.ce)
    )[0];
    return closest ? plansByZoneId.get(closest.id) ?? null : null;
  }, [selectedZoneId, plansByZoneId, allZones, bars, activeZones, config, localHtf.combined, liveTriggeredPlan, currentPrice]);

  const riskSizing = useMemo(() => {
    if (!selectedPlan) return null;
    return calculatePositionRisk({
      symbol,
      accountBalanceUsd: config.accountBalanceUsd,
      riskPct: config.riskPct,
      entryPrice: selectedPlan.entryPrice,
      stopLossPrice: selectedPlan.stopPrice,
      target1_5R: selectedPlan.tp1Price,
      target2R: selectedPlan.tp2Price,
    });
  }, [selectedPlan, symbol, config.accountBalanceUsd, config.riskPct]);

  const openPaperTrade = useCallback(
    (plan: FvgTradePlan) => {
      if (bars.length === 0) return;
      const lastBar = bars[bars.length - 1];
      const sizing = calculatePositionRisk({
        symbol,
        accountBalanceUsd: config.accountBalanceUsd,
        riskPct: config.riskPct,
        entryPrice: plan.entryPrice,
        stopLossPrice: plan.stopPrice,
        target1_5R: plan.tp1Price,
        target2R: plan.tp2Price,
      });
      const newTrade: FvgPaperTrade = {
        id: `fvg_${symbol}_${Date.now()}_${Math.floor(Math.random() * 999)}`,
        symbol,
        timeframe,
        zoneId: plan.zoneId,
        side: plan.side,
        entryMode: plan.entryMode,
        entryPrice: plan.entryPrice,
        stopPrice: plan.stopPrice,
        tp1Price: plan.tp1Price,
        tp2Price: plan.tp2Price,
        tp3Price: plan.tp3Price,
        currentPrice: lastBar.close,
        riskUsd: sizing.riskUsd,
        lotSize: sizing.lotSize,
        unitLabel: sizing.unitLabel,
        openedAtUtc: new Date().toISOString(),
        openedBarTime: lastBar.time,
        closedAtUtc: null,
        status: "OPEN",
        tp1Taken: false,
        unrealizedR: 0,
        realizedR: null,
        realizedUsd: null,
      };
      setPaperTrades((prev) => {
        const dup = prev.some(
          (t) =>
            (t.status === "OPEN" || t.status === "HIT_TP1_OPEN") &&
            t.symbol === symbol &&
            t.zoneId === plan.zoneId
        );
        if (dup) return prev;
        return [newTrade, ...prev].slice(0, 80);
      });
      void openFvgServerTrade(newTrade)
        .then((st) => {
          setServerState(st);
          setSyncBadge("synced");
        })
        .catch(() => setSyncBadge("local"));
    },
    [bars, symbol, timeframe, config.accountBalanceUsd, config.riskPct]
  );

  // Auto-open paper trade when bot is enabled + autoPaperTrade is on + live trigger fires
  useEffect(() => {
    if (!config.enabled || !config.autoPaperTrade || !liveTriggeredPlan || bars.length === 0) return;
    const barKey = `${symbol}:${timeframe}:${bars[bars.length - 1].time}:${liveTriggeredPlan.zoneId}`;
    if (barKey === lastAutoBarKey) return;
    setLastAutoBarKey(barKey);
    openPaperTrade(liveTriggeredPlan);
  }, [config.enabled, config.autoPaperTrade, liveTriggeredPlan, bars, symbol, timeframe, lastAutoBarKey, openPaperTrade]);

  const backtest = useMemo(() => {
    void backtestSeed;
    return runStandaloneFvgBacktest(bars, config);
  }, [bars, config, backtestSeed]);

  const btSummary = useMemo(() => {
    void backtestSeed;
    return runFvgBacktestReport(bars, config);
  }, [bars, config, backtestSeed]);

  const handleApplyBtPreset = useCallback(
    (patch: { entryMode: FvgEntryMode; stopMode: FvgStopMode }, _targetLevel: FvgBacktestTargetLevel) => {
      setConfig((prev) => sanitizeFvgBotConfig({ ...prev, ...patch }));
    },
    []
  );

  const paperSummary = useMemo(() => {
    const closed = paperTrades.filter((t) => t.status !== "OPEN" && t.status !== "HIT_TP1_OPEN");
    const open = paperTrades.filter((t) => t.status === "OPEN" || t.status === "HIT_TP1_OPEN");
    const wins = closed.filter((t) => (t.realizedR ?? 0) > 0);
    const netUsd = closed.reduce((s, t) => s + (t.realizedUsd ?? 0), 0);
    const netR = closed.reduce((s, t) => s + (t.realizedR ?? 0), 0);
    return {
      openCount: open.length,
      closedCount: closed.length,
      winRatePct: closed.length > 0 ? Math.round((wins.length / closed.length) * 1000) / 10 : 0,
      netUsd: Math.round(netUsd * 100) / 100,
      netR: Math.round(netR * 100) / 100,
    };
  }, [paperTrades]);

  const handleCopy = (key: string, val: number) => {
    if (typeof navigator !== "undefined" && navigator.clipboard) {
      navigator.clipboard.writeText(String(val)).catch(() => {});
    }
    setCopiedKey(key);
    window.setTimeout(() => setCopiedKey((prev) => (prev === key ? null : prev)), 1400);
  };

  const handleCloseManual = (id: string) => {
    const existing = paperTrades.find((t) => t.id === id);
    const px = existing && existing.symbol === symbol && currentPrice > 0 ? currentPrice : existing?.currentPrice;
    setPaperTrades((prev) =>
      prev.map((t) => {
        if (t.id !== id || (t.status !== "OPEN" && t.status !== "HIT_TP1_OPEN")) return t;
        const closePx = px ?? t.currentPrice;
        const slDist = Math.max(1e-8, Math.abs(t.entryPrice - t.stopPrice));
        const r = Math.round((((t.side === "LONG" ? closePx - t.entryPrice : t.entryPrice - closePx) / slDist) * 100)) / 100;
        return {
          ...t,
          status: "CLOSED_MANUAL",
          currentPrice: closePx,
          unrealizedR: r,
          realizedR: r,
          realizedUsd: Math.round(t.riskUsd * r * 100) / 100,
          closedAtUtc: new Date().toISOString(),
        };
      })
    );
    void closeFvgServerTrade(id, px)
      .then((st) => {
        setServerState(st);
        setSyncBadge("synced");
      })
      .catch(() => setSyncBadge("local"));
  };

  const openNoteEditor = (trade: FvgPaperTrade) => {
    setEditingNoteTradeId(trade.id);
    setDraftNote(trade.note ?? "");
    setDraftTags(Array.isArray(trade.tags) ? [...trade.tags] : []);
  };

  const toggleDraftTag = (tag: string) => {
    setDraftTags((prev) =>
      prev.includes(tag)
        ? prev.filter((x) => x !== tag)
        : prev.length < 6
          ? [...prev, tag]
          : prev
    );
  };

  const handleSaveTradeNotes = async (tradeId: string) => {
    const cleanNote = draftNote.trim().slice(0, 400);
    const cleanTags = draftTags.slice(0, 6);
    setSavingNote(true);
    setPaperTrades((prev) =>
      prev.map((t) => (t.id === tradeId ? { ...t, note: cleanNote, tags: cleanTags } : t))
    );
    try {
      const st = await saveFvgServerTradeNotes(tradeId, { note: cleanNote, tags: cleanTags });
      setServerState(st);
      setSyncBadge("synced");
    } catch {
      setSyncBadge("local");
    } finally {
      setSavingNote(false);
      setEditingNoteTradeId(null);
    }
  };

  // Liquidity Grab ("گرب سقف و کف") + BOS + FVG setup analysis
  const lgAnalysis = useMemo(() => analyzeLiquidityGrabSetup(bars), [bars]);

  const fvgPositionBox = useMemo<ChartPositionBox | null>(() => {
    if (selectedPlan) {
      const matchedZone = activeZones.find((z) => z.id === selectedPlan.zoneId);
      const anchorIndex = matchedZone ? matchedZone.confirmedIndex : Math.max(0, bars.length - 12);
      return buildChartPositionBox({
        id: `fvg-box-${selectedPlan.zoneId}`,
        side: selectedPlan.side,
        anchorIndex,
        entryPrice: selectedPlan.entryPrice,
        stopPrice: selectedPlan.stopPrice,
        sourceLabelFa: "باکس ورود FVG و هدف tp1.5",
        sourceLabelEn: "FVG Entry Box & tp1.5",
      });
    }
    return lgAnalysis.setupBox;
  }, [selectedPlan, activeZones, bars.length, lgAnalysis.setupBox]);

  // Interactive SVG Chart Data (zoom/pan viewport + vertical scaling + FVG boxes + TradingView Position Box & tp1.5 + Liquidity Grabs)
  const chartGeom = useMemo(() => {
    if (bars.length < 5) return null;
    const clamped = clampViewport(chartVisibleBars, fvgPanOffset, bars.length, MIN_VISIBLE_BARS);
    const endIdx = bars.length - clamped.panOffset;
    const startIdx = Math.max(0, endIdx - clamped.visibleCount);
    const viewBars = bars.slice(startIdx, endIdx);
    if (viewBars.length === 0) return null;

    let baseMinP = Infinity;
    let baseMaxP = -Infinity;
    for (const b of viewBars) {
      if (b.low < baseMinP) baseMinP = b.low;
      if (b.high > baseMaxP) baseMaxP = b.high;
    }
    const extraLevels: number[] = [];
    if (selectedPlan && clamped.panOffset === 0) {
      extraLevels.push(
        selectedPlan.entryPrice,
        selectedPlan.stopPrice,
        selectedPlan.tp1Price,
        selectedPlan.tp2Price,
        selectedPlan.zoneBottom,
        selectedPlan.zoneTop
      );
    }
    if (fvgPositionBox && clamped.panOffset === 0) {
      extraLevels.push(
        fvgPositionBox.entryPrice,
        fvgPositionBox.stopPrice,
        fvgPositionBox.tp1Price,
        fvgPositionBox.tp1_5Price
      );
    }
    for (const lv of extraLevels) {
      if (Number.isFinite(lv) && lv > 0) {
        if (lv < baseMinP) baseMinP = lv;
        if (lv > baseMaxP) baseMaxP = lv;
      }
    }
    const pad = Math.max((baseMaxP - baseMinP) * 0.1, baseMaxP * 0.002);
    baseMinP -= pad;
    baseMaxP += pad;

    const { minP, maxP } = applyVerticalPriceTransform({
      baseMinP,
      baseMaxP,
      yScale: fvgAutoScale ? 1 : fvgYScale,
      yPanFrac: fvgAutoScale ? 0 : fvgYPanFrac,
    });

    const W = 820;
    const H = 380;
    const padL = 10;
    const padR = 84;
    const padT = 18;
    const padB = 26;
    const innerW = W - padL - padR;
    const innerH = H - padT - padB;
    const xOf = (localIdx: number) => padL + ((localIdx + 0.5) / viewBars.length) * innerW;
    const yOf = (price: number) => padT + (1 - (price - minP) / Math.max(1e-8, maxP - minP)) * innerH;
    const priceOfY = (y: number) =>
      maxP - ((y - padT) / Math.max(1, innerH)) * Math.max(1e-8, maxP - minP);
    const candleW = Math.max(2.2, Math.min(14, (innerW / viewBars.length) * 0.68));

    const lastBar = bars[bars.length - 1];
    const livePrice = lastBar.close;
    const liveY = yOf(livePrice);
    const liveUp = lastBar.close >= lastBar.open;

    const formatBarUtc = (rawTime: number) => {
      const ms = rawTime > 1e12 ? rawTime : rawTime * 1000;
      const d = new Date(ms);
      if (Number.isNaN(d.getTime())) return "";
      const mon = String(d.getUTCMonth() + 1).padStart(2, "0");
      const day = String(d.getUTCDate()).padStart(2, "0");
      const hh = String(d.getUTCHours()).padStart(2, "0");
      const mm = String(d.getUTCMinutes()).padStart(2, "0");
      return `${mon}/${day} ${hh}:${mm}`;
    };

    const tickIndices = Array.from(
      new Set([
        0,
        Math.round((viewBars.length - 1) * 0.25),
        Math.round((viewBars.length - 1) * 0.5),
        Math.round((viewBars.length - 1) * 0.75),
        viewBars.length - 1,
      ])
    ).sort((a, b) => a - b);

    const timeTicks = tickIndices.map((idx) => ({
      idx,
      x: xOf(idx),
      label: formatBarUtc(viewBars[idx].time),
    }));

    const overlayLevels = selectedPlan
      ? (() => {
          const raw = [
            { label: "ENTRY", price: selectedPlan.entryPrice, color: "var(--accent-primary)", dash: "4 2" },
            { label: "SL", price: selectedPlan.stopPrice, color: "var(--accent-crimson)", dash: "2 2" },
            { label: "TP1", price: selectedPlan.tp1Price, color: "var(--accent-jade)", dash: "3 3" },
            { label: "TP2", price: selectedPlan.tp2Price, color: "var(--accent-jade-ink)", dash: "" },
          ]
            .filter((lv) => Number.isFinite(lv.price) && lv.price > 0)
            .map((lv) => ({ ...lv, y: yOf(lv.price), labelY: yOf(lv.price) }))
            .sort((a, b) => a.y - b.y);

          const minGap = 15;
          const minY = padT + 8;
          const maxY = H - padB - 8;
          for (let i = 0; i < raw.length; i++) {
            if (raw[i].labelY < minY) raw[i].labelY = minY;
            if (i > 0 && raw[i].labelY - raw[i - 1].labelY < minGap) {
              raw[i].labelY = raw[i - 1].labelY + minGap;
            }
          }
          for (let i = raw.length - 1; i >= 0; i--) {
            if (raw[i].labelY > maxY) raw[i].labelY = maxY;
            if (i < raw.length - 1 && raw[i + 1].labelY - raw[i].labelY < minGap) {
              raw[i].labelY = raw[i + 1].labelY - minGap;
            }
          }
          return raw;
        })()
      : [];

    const visibleZones = activeZones.filter(
      (z) => z.confirmedIndex >= startIdx - 12 && z.middleIndex < endIdx
    );
    const visibleSwings = lgAnalysis.swingMarkers.filter(
      (s) => s.index >= startIdx && s.index < endIdx
    );
    const visibleGrabs = lgAnalysis.grabs
      .filter((g) => g.sweepIndex >= startIdx && g.pivotIndex < endIdx)
      .slice(-3);

    return {
      W,
      H,
      padL,
      padR,
      padT,
      padB,
      innerW,
      innerH,
      minP,
      maxP,
      xOf,
      yOf,
      priceOfY,
      candleW,
      viewBars,
      startIdx,
      endIdx,
      visibleCount: clamped.visibleCount,
      panOffset: clamped.panOffset,
      visibleZones,
      visibleSwings,
      visibleGrabs,
      livePrice,
      liveY,
      liveUp,
      timeTicks,
      overlayLevels,
      formatBarUtc,
    };
  }, [
    bars,
    activeZones,
    selectedPlan,
    fvgPositionBox,
    lgAnalysis,
    chartVisibleBars,
    fvgPanOffset,
    fvgAutoScale,
    fvgYScale,
    fvgYPanFrac,
  ]);

  // Mini SVG Equity Curve for Backtest
  const btCurvePath = useMemo(() => {
    const pts = backtest.equityCurve;
    if (pts.length < 2) return null;
    const W = 420;
    const H = 96;
    const pad = 8;
    const vals = pts.map((p) => p.equity);
    const minV = Math.min(...vals, config.accountBalanceUsd);
    const maxV = Math.max(...vals, config.accountBalanceUsd);
    const span = Math.max(10, maxV - minV);
    const xOf = (i: number) => pad + (i / (pts.length - 1)) * (W - pad * 2);
    const yOf = (v: number) => pad + (1 - (v - minV) / span) * (H - pad * 2);
    const d = pts.map((p, i) => `${i === 0 ? "M" : "L"}${xOf(i).toFixed(1)},${yOf(p.equity).toFixed(1)}`).join(" ");
    const baseY = yOf(config.accountBalanceUsd);
    return { W, H, d, baseY };
  }, [backtest.equityCurve, config.accountBalanceUsd]);

  const updateCfg = <K extends keyof FvgBotConfig>(key: K, value: FvgBotConfig[K]) => {
    setConfig((prev) => sanitizeFvgBotConfig({ ...prev, [key]: value }));
  };

  return (
    <div data-testid="workspace-fvg" className="space-y-4">
      {/* 1. Header Command Strip */}
      <section className="rounded-lg border border-rm-border bg-rm-surface p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <Crosshair className="h-5 w-5 text-rm-accent shrink-0" />
              <h2 className="font-display text-xl text-rm-ink">
                {isFa ? "ربات مستقل FVG (خلاء نقدینگی)" : "Standalone FVG Liquidity-Void Bot"}
              </h2>
              <span
                className={`inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] font-mono font-semibold ${
                  config.enabled
                    ? "bg-rm-jade/15 text-rm-jade"
                    : "bg-rm-amber/15 text-rm-amber-ink"
                }`}
              >
                {config.enabled ? (isFa ? "فعال" : "ACTIVE") : isFa ? "متوقف" : "PAUSED"}
              </span>
              <span className="text-[11px] font-mono text-rm-muted">
                {symbol} · {timeframe.toUpperCase()}
              </span>
            </div>
            <p className="text-xs text-rm-muted">
              {isFa
                ? "استراتژی مستقل ۱۰۰٪ بر پایه گپ ارزش منصفانه ۳کندلی (FVG) با تعیین دقیق نقطه ورود، حد ضرر ساختاری و تیک‌پرافیت سه‌پله‌ای."
                : "Dedicated pure 3-candle Fair Value Gap engine with exact Entry, structural Stop-Loss, and multi-target Take-Profit planning."}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <select
              value={symbol}
              onChange={(e) => {
                setSelectedZoneId(null);
                onChangeSymbol(e.target.value);
              }}
              aria-label="FVG Bot Symbol"
              className="rounded-md border border-rm-border bg-rm-header px-2.5 py-1.5 text-xs font-mono text-rm-ink"
            >
              {availableSymbols.map((s) => (
                <option key={s} value={s}>{s}</option>
              ))}
            </select>

            <select
              value={timeframe}
              onChange={(e) => {
                setSelectedZoneId(null);
                onChangeTimeframe(e.target.value as Timeframe);
              }}
              aria-label="FVG Bot Timeframe"
              className="rounded-md border border-rm-border bg-rm-header px-2.5 py-1.5 text-xs font-mono text-rm-ink"
            >
              {(["5m", "15m", "1h", "4h", "1d"] as Timeframe[]).map((tf) => (
                <option key={tf} value={tf}>{tf.toUpperCase()}</option>
              ))}
            </select>

            <button
              type="button"
              onClick={() => updateCfg("enabled", !config.enabled)}
              data-testid="fvg-bot-toggle-enabled"
              className="inline-flex items-center gap-1.5 rounded-md border border-rm-border bg-rm-header px-3 py-1.5 text-xs font-medium text-rm-body hover:border-rm-border-strong transition-colors"
            >
              {config.enabled ? <Pause className="h-3.5 w-3.5 text-rm-amber" /> : <Play className="h-3.5 w-3.5 text-rm-jade" />}
              {config.enabled ? (isFa ? "توقف" : "Pause") : isFa ? "فعال‌سازی" : "Resume"}
            </button>

            <button
              type="button"
              onClick={onRefreshData}
              disabled={isRefreshing}
              className="inline-flex items-center gap-1.5 rounded-md border border-rm-border bg-rm-header px-3 py-1.5 text-xs font-medium text-rm-body hover:border-rm-accent/50 disabled:opacity-50 transition-colors"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${isRefreshing ? "animate-spin" : ""}`} />
              {isFa ? "اسکن مجدد" : "Rescan"}
            </button>

            <button
              type="button"
              onClick={() => void handleServerTick()}
              disabled={serverTicking}
              data-testid="fvg-server-scan-btn"
              className="inline-flex items-center gap-1.5 rounded-md border border-rm-accent/40 bg-rm-accent/15 px-3 py-1.5 text-xs font-medium text-rm-accent-hover hover:bg-rm-accent/25 disabled:opacity-50 transition-colors"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${serverTicking ? "animate-spin" : ""}`} />
              {isFa ? "اسکن سرور ۲۴/۷" : "Server Scan"}
            </button>

            <button
              type="button"
              onClick={() => setShowSettings((v) => !v)}
              data-testid="fvg-bot-settings-btn"
              className={`inline-flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-xs font-medium transition-colors ${
                showSettings
                  ? "border-rm-accent bg-rm-accent/15 text-rm-accent-hover"
                  : "border-rm-border bg-rm-header text-rm-muted hover:text-rm-ink"
              }`}
            >
              <Settings className="h-3.5 w-3.5" />
              {isFa ? "تنظیمات استراتژی" : "Strategy Settings"}
            </button>
          </div>
        </div>

        {/* KPI Strip */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 border-t border-rm-border/80 pt-3">
          <div>
            <div className="text-[11px] text-rm-muted">{isFa ? "قیمت لحظه‌ای" : "Spot Price"}</div>
            <div dir="ltr" className="text-lg font-mono font-semibold tabular-nums text-rm-ink">
              {fmtPrice(currentPrice)}
            </div>
          </div>
          <div>
            <div className="text-[11px] text-rm-muted">{isFa ? "خلاء نقدینگی فعال (FVG)" : "Active FVG Zones"}</div>
            <div dir="ltr" className="text-lg font-mono font-semibold tabular-nums text-rm-ink">
              <span className="text-rm-jade">{activeBullCount}↑</span>
              <span className="mx-1.5 text-rm-subtle">/</span>
              <span className="text-rm-crimson">{activeBearCount}↓</span>
            </div>
          </div>
          <div>
            <div className="text-[11px] text-rm-muted">{isFa ? "وضعیت سیگنال زنده" : "Live Signal Status"}</div>
            <div
              className={`text-sm sm:text-base font-mono font-semibold mt-0.5 ${
                liveTriggeredPlan
                  ? liveTriggeredPlan.side === "LONG"
                    ? "text-rm-jade"
                    : "text-rm-crimson"
                  : "text-rm-amber-ink"
              }`}
            >
              {liveTriggeredPlan
                ? `${liveTriggeredPlan.side} TRIGGERED`
                : isFa
                  ? "در انتظار ریتست"
                  : "WAIT RETEST"}
            </div>
          </div>
          <button
            type="button"
            onClick={() => setActiveSubView("backtest")}
            className="text-start group"
          >
            <div className="text-[11px] text-rm-muted group-hover:text-rm-accent transition-colors">
              {isFa ? "نرخ برد / R:R بکتست FVG" : "Backtest WR / Realized R:R"}
            </div>
            <div
              dir="ltr"
              className={`text-lg font-mono font-semibold tabular-nums ${
                btSummary.overall.expectancyR >= 0 ? "text-rm-jade" : "text-rm-crimson"
              }`}
            >
              {btSummary.overall.winRatePct.toFixed(0)}%{" "}
              <span className="text-xs font-normal text-rm-accent-hover">
                ({btSummary.overall.realizedRrRatio.toFixed(2)}:1)
              </span>
            </div>
          </button>
        </div>

        {/* Dedicated Sub-View Switcher: Live Bot vs. Backtesting Module */}
        <div className="flex items-center gap-1 rounded-md border border-rm-border bg-rm-canvas p-1 w-fit">
          <button
            type="button"
            data-testid="fvg-subtab-live"
            onClick={() => setActiveSubView("live")}
            className={`inline-flex items-center gap-1.5 rounded px-3 py-1.5 text-xs font-medium transition-colors ${
              activeSubView === "live"
                ? "bg-rm-elevated text-rm-ink shadow-sm"
                : "text-rm-muted hover:text-rm-ink"
            }`}
          >
            <Crosshair className="h-3.5 w-3.5" />
            {isFa ? "اسکنر زنده و طرح معامله" : "Live Scanner & Plan"}
          </button>
          <button
            type="button"
            data-testid="fvg-subtab-backtest"
            onClick={() => setActiveSubView("backtest")}
            className={`inline-flex items-center gap-1.5 rounded px-3 py-1.5 text-xs font-medium transition-colors ${
              activeSubView === "backtest"
                ? "bg-rm-accent/20 text-rm-accent-hover"
                : "text-rm-muted hover:text-rm-ink"
            }`}
          >
            <BarChart2 className="h-3.5 w-3.5" />
            {isFa ? "بکتست و ریسک به ریوارد" : "Backtest & Risk-Reward"}
          </button>
        </div>

        {/* HTF 4H/1D Alignment & 24/7 Turso Sync Strip */}
        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono border-t border-rm-border/60 pt-2">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-rm-muted font-sans">{isFa ? "روند تایم بالا:" : "HTF Trend:"}</span>
            <span
              className={`rounded border px-1.5 py-0.5 ${
                localHtf.htf4h.bias === "BULLISH"
                  ? "border-rm-jade/40 bg-rm-jade/10 text-rm-jade"
                  : localHtf.htf4h.bias === "BEARISH"
                    ? "border-rm-crimson/40 bg-rm-crimson/10 text-rm-crimson"
                    : "border-rm-border bg-rm-canvas text-rm-muted"
              }`}
            >
              4H: {localHtf.htf4h.bias}
            </span>
            <span
              className={`rounded border px-1.5 py-0.5 ${
                localHtf.htf1d.bias === "BULLISH"
                  ? "border-rm-jade/40 bg-rm-jade/10 text-rm-jade"
                  : localHtf.htf1d.bias === "BEARISH"
                    ? "border-rm-crimson/40 bg-rm-crimson/10 text-rm-crimson"
                    : "border-rm-border bg-rm-canvas text-rm-muted"
              }`}
            >
              1D: {localHtf.htf1d.bias}
            </span>
            <span className="text-rm-subtle font-sans">
              ({isFa ? "فیلتر" : "Filter"}: {config.htfAlignmentFilter})
            </span>
          </div>
          <div dir="ltr" className="text-rm-muted flex items-center gap-2">
            <span>
              Sync:{" "}
              <strong className={syncBadge === "synced" ? "text-rm-jade" : syncBadge === "syncing" ? "text-rm-accent-hover" : "text-rm-amber-ink"}>
                {syncBadge === "synced"
                  ? (serverState?.storageBackend ?? "server").toUpperCase()
                  : syncBadge === "syncing"
                    ? "SAVING..."
                    : "LOCAL"}
              </strong>
            </span>
            {serverState?.lastTickAtUtc && (
              <span className="text-rm-subtle">
                · 24/7 ticks: {serverState.totalTicks}
              </span>
            )}
          </div>
        </div>
      </section>

      {/* Collapsible Strategy Parameters */}
      {showSettings && (
        <section
          data-testid="fvg-bot-settings-panel"
          className="rounded-lg border border-rm-accent/40 bg-rm-surface p-4 space-y-3"
        >
          <div className="flex items-center justify-between gap-2 border-b border-rm-border/80 pb-2">
            <h3 className="text-sm font-semibold text-rm-ink">
              {isFa ? "تنظیمات دقیق ورود، حد ضرر و تیک‌پرافیت FVG" : "Exact Entry, Stop-Loss & Take-Profit Parameters"}
            </h3>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setConfig({ ...DEFAULT_FVG_BOT_CONFIG })}
                className="text-xs text-rm-muted hover:text-rm-ink underline"
              >
                {isFa ? "بازنشانی پیش‌فرض" : "Reset defaults"}
              </button>
              <button
                type="button"
                onClick={() => setShowSettings(false)}
                aria-label="Close Settings"
                className="text-rm-muted hover:text-rm-ink"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3 text-xs">
            <label className="space-y-1">
              <span className="text-rm-muted block">{isFa ? "نحوه نقطه ورود" : "Entry Mode"}</span>
              <select
                value={config.entryMode}
                onChange={(e) => updateCfg("entryMode", e.target.value as FvgEntryMode)}
                className="w-full rounded border border-rm-border bg-rm-header px-2 py-1.5 text-rm-ink font-mono text-[11px]"
              >
                <option value="CE_50">{isFa ? "میانه گپ (CE 50%)" : "CE 50% Midpoint"}</option>
                <option value="PROXIMAL_EDGE">{isFa ? "لبه نزدیک (Proximal)" : "Proximal Edge"}</option>
                <option value="MARKET_RETEST">{isFa ? "تایید ریتست (Market)" : "Market Retest"}</option>
              </select>
            </label>

            <label className="space-y-1">
              <span className="text-rm-muted block">{isFa ? "محل حد ضرر (SL)" : "Stop-Loss Mode"}</span>
              <select
                value={config.stopMode}
                onChange={(e) => updateCfg("stopMode", e.target.value as FvgStopMode)}
                className="w-full rounded border border-rm-border bg-rm-header px-2 py-1.5 text-rm-ink font-mono text-[11px]"
              >
                <option value="FAR_EDGE_BUFFER">{isFa ? "پشت لبه دور + بافر" : "Far Edge + Buffer"}</option>
                <option value="CE_TIGHT">{isFa ? "فشرده (نزدیک CE)" : "Tight (Near CE)"}</option>
                <option value="ORIGIN_CANDLE">{isFa ? "پشت کندل منشا" : "Origin Candle"}</option>
              </select>
            </label>

            <label className="space-y-1">
              <span className="text-rm-muted block">{isFa ? "روش تیک‌پرافیت" : "Take-Profit Mode"}</span>
              <select
                value={config.tpMode}
                onChange={(e) => updateCfg("tpMode", e.target.value as FvgTpMode)}
                className="w-full rounded border border-rm-border bg-rm-header px-2 py-1.5 text-rm-ink font-mono text-[11px]"
              >
                <option value="MULTI_TARGET">{isFa ? "سه‌پله‌ای (TP1/2/3)" : "Multi-Target (TP1-3)"}</option>
                <option value="OPPOSING_FVG">{isFa ? "FVG مقابل" : "Opposing FVG"}</option>
                <option value="FIXED_RR">{isFa ? "ریسک به ریوارد ثابت" : "Fixed R:R"}</option>
              </select>
            </label>

            <label className="space-y-1">
              <span className="text-rm-muted block">{isFa ? "جهت مجاز" : "Direction Filter"}</span>
              <select
                value={config.directionFilter}
                onChange={(e) => updateCfg("directionFilter", e.target.value as FvgBotConfig["directionFilter"])}
                className="w-full rounded border border-rm-border bg-rm-header px-2 py-1.5 text-rm-ink font-mono text-[11px]"
              >
                <option value="BOTH">{isFa ? "خرید و فروش" : "LONG & SHORT"}</option>
                <option value="LONG_ONLY">{isFa ? "فقط خرید (LONG)" : "LONG ONLY"}</option>
                <option value="SHORT_ONLY">{isFa ? "فقط فروش (SHORT)" : "SHORT ONLY"}</option>
              </select>
            </label>

            <label className="space-y-1">
              <span className="text-rm-muted block">{isFa ? "فیلتر روند 4H / 1D" : "HTF 4H/1D Alignment"}</span>
              <select
                value={config.htfAlignmentFilter}
                onChange={(e) => updateCfg("htfAlignmentFilter", e.target.value as FvgHtfAlignmentFilter)}
                className="w-full rounded border border-rm-border bg-rm-header px-2 py-1.5 text-rm-ink font-mono text-[11px]"
              >
                <option value="OFF">{isFa ? "خاموش (Pure FVG)" : "OFF (Pure FVG)"}</option>
                <option value="PREFER_HTF">{isFa ? "ترجیح همسو با 4H/1D" : "Prefer HTF Alignment"}</option>
                <option value="STRICT_HTF">{isFa ? "فقط همسو با 4H/1D" : "Strict HTF Only"}</option>
              </select>
            </label>

            <label className="space-y-1">
              <span className="text-rm-muted block">{isFa ? "حداقل قدرت گپ (x)" : "Min Displacement (x)"}</span>
              <input
                type="number"
                step="0.05"
                min="0.15"
                max="1.5"
                value={config.minDisplacementRatio}
                onChange={(e) => updateCfg("minDisplacementRatio", Number(e.target.value))}
                className="w-full rounded border border-rm-border bg-rm-header px-2 py-1.5 font-mono text-rm-ink"
              />
            </label>

            <label className="space-y-1">
              <span className="text-rm-muted block">{isFa ? "بافر حد ضرر (%)" : "SL Buffer (%)"}</span>
              <input
                type="number"
                step="0.02"
                min="0.02"
                max="1.0"
                value={config.slBufferPct}
                onChange={(e) => updateCfg("slBufferPct", Number(e.target.value))}
                className="w-full rounded border border-rm-border bg-rm-header px-2 py-1.5 font-mono text-rm-ink"
              />
            </label>

            <label className="space-y-1">
              <span className="text-rm-muted block">TP1 / TP2 / TP3 (R)</span>
              <div dir="ltr" className="flex gap-1">
                <input
                  type="number"
                  step="0.1"
                  value={config.tp1Rr}
                  onChange={(e) => updateCfg("tp1Rr", Number(e.target.value))}
                  aria-label="TP1 R"
                  className="w-1/3 rounded border border-rm-border bg-rm-header px-1.5 py-1.5 font-mono text-rm-ink text-[11px]"
                />
                <input
                  type="number"
                  step="0.1"
                  value={config.tp2Rr}
                  onChange={(e) => updateCfg("tp2Rr", Number(e.target.value))}
                  aria-label="TP2 R"
                  className="w-1/3 rounded border border-rm-border bg-rm-header px-1.5 py-1.5 font-mono text-rm-ink text-[11px]"
                />
                <input
                  type="number"
                  step="0.1"
                  value={config.tp3Rr}
                  onChange={(e) => updateCfg("tp3Rr", Number(e.target.value))}
                  aria-label="TP3 R"
                  className="w-1/3 rounded border border-rm-border bg-rm-header px-1.5 py-1.5 font-mono text-rm-ink text-[11px]"
                />
              </div>
            </label>

            <label className="space-y-1">
              <span className="text-rm-muted block">{isFa ? "موجودی حساب ($)" : "Account Balance ($)"}</span>
              <input
                type="number"
                step="100"
                min="100"
                value={config.accountBalanceUsd}
                onChange={(e) => updateCfg("accountBalanceUsd", Number(e.target.value))}
                className="w-full rounded border border-rm-border bg-rm-header px-2 py-1.5 font-mono text-rm-ink"
              />
            </label>

            <label className="space-y-1">
              <span className="text-rm-muted block">{isFa ? "ریسک هر معامله (%)" : "Risk / Trade (%)"}</span>
              <input
                type="number"
                step="0.1"
                min="0.1"
                max="5"
                value={config.riskPct}
                onChange={(e) => updateCfg("riskPct", Number(e.target.value))}
                className="w-full rounded border border-rm-border bg-rm-header px-2 py-1.5 font-mono text-rm-ink"
              />
            </label>

            <label className="space-y-1">
              <span className="text-rm-muted block">{isFa ? "سقف ضرر روزانه (٪)" : "Daily Loss Limit (%)"}</span>
              <input
                type="number"
                step="0.5"
                min="0.5"
                max="15"
                value={config.dailyLossLimitPct}
                onChange={(e) => updateCfg("dailyLossLimitPct", Number(e.target.value))}
                data-testid="fvg-daily-loss-limit-input"
                className="w-full rounded border border-rm-border bg-rm-header px-2 py-1.5 font-mono text-rm-ink"
              />
            </label>

            <label className="space-y-1">
              <span className="text-rm-muted block">{isFa ? "حداقل اطمینان هشدار بیرونی (٪)" : "Min Alert Conf. (%)"}</span>
              <input
                type="number"
                step="5"
                min="50"
                max="95"
                value={config.minAlertConfidencePct}
                onChange={(e) => updateCfg("minAlertConfidencePct", Number(e.target.value))}
                data-testid="fvg-min-alert-conf-input"
                className="w-full rounded border border-rm-border bg-rm-header px-2 py-1.5 font-mono text-rm-ink"
              />
            </label>

            <label className="flex items-center gap-2 pt-4 cursor-pointer">
              <input
                type="checkbox"
                checked={config.externalAlertsEnabled}
                onChange={(e) => updateCfg("externalAlertsEnabled", e.target.checked)}
                className="rounded border-rm-border-strong"
              />
              <span className="text-rm-body text-[11px]">
                {isFa ? "هشدار بیرونی فقط برای ورود مطمئن" : "External alerts (high-conf entries only)"}
              </span>
            </label>

            <label className="flex items-center gap-2 pt-4 cursor-pointer">
              <input
                type="checkbox"
                checked={config.autoPaperTrade}
                onChange={(e) => updateCfg("autoPaperTrade", e.target.checked)}
                className="rounded border-rm-border-strong"
              />
              <span className="text-rm-body text-[11px]">
                {isFa ? "ثبت خودکار معامله مجازی" : "Auto paper-trade triggers"}
              </span>
            </label>
          </div>
        </section>
      )}

      {activeSubView === "backtest" ? (
        <FvgBacktestPanel
          symbol={symbol}
          timeframe={timeframe}
          bars={bars}
          availableSymbols={availableSymbols}
          config={config}
          primaryVenue={primaryVenue}
          dataMode={dataMode}
          lang={lang}
          onSelectSymbol={onChangeSymbol}
          onApplyPreset={handleApplyBtPreset}
        />
      ) : (
      <>
      {/* Live Multi-Timeframe Context Strip (15M / 1H / 4H / 1D) */}
      <section
        data-testid="fvg-mtf-context-strip"
        className="rounded-lg border border-rm-border bg-rm-surface px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs"
      >
        <span className="text-[11px] font-semibold text-rm-muted">
          {isFa ? "زمینه زنده چندتایم‌فریمی (EMA20/50):" : "Live MTF Context (EMA20/50):"}
        </span>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 flex-1 max-w-2xl">
          {(
            [
              { tf: "15m" as Timeframe, label: "15M", trend: localHtf.htf15m },
              { tf: "1h" as Timeframe, label: "1H", trend: localHtf.htf1h },
              { tf: "4h" as Timeframe, label: "4H", trend: localHtf.htf4h },
              { tf: "1d" as Timeframe, label: "1D", trend: localHtf.htf1d },
            ] as const
          ).map((item) => {
            const bias = item.trend?.bias ?? null;
            const isActiveTf = timeframe === item.tf;
            return (
              <button
                key={item.tf}
                type="button"
                onClick={() => {
                  setSelectedZoneId(null);
                  onChangeTimeframe(item.tf);
                }}
                className={`flex items-center justify-between gap-1.5 rounded border px-2.5 py-1 text-[11px] font-mono transition-colors ${
                  isActiveTf
                    ? "border-rm-accent bg-rm-accent/15 text-rm-ink"
                    : "border-rm-border bg-rm-header text-rm-muted hover:border-rm-border-strong"
                }`}
              >
                <span className="font-semibold">{item.label}</span>
                <span
                  className={
                    bias === "BULLISH"
                      ? "text-rm-jade font-semibold"
                      : bias === "BEARISH"
                        ? "text-rm-crimson font-semibold"
                        : bias === "NEUTRAL"
                          ? "text-rm-amber-ink"
                          : "text-rm-subtle"
                  }
                >
                  {bias === "BULLISH"
                    ? "BULL ↑"
                    : bias === "BEARISH"
                      ? "BEAR ↓"
                      : bias === "NEUTRAL"
                        ? "FLAT"
                        : "—"}
                </span>
              </button>
            );
          })}
        </div>
      </section>

      {/* 2. Exact Entry / SL / TP Trade Plan Card + Interactive FVG Chart */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-stretch">
        {/* Exact Trade Plan */}
        <section className="xl:col-span-5 rounded-lg border border-rm-border bg-rm-surface p-4 flex flex-col justify-between space-y-3">
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-rm-border/80">
              <h3 className="text-sm font-semibold text-rm-ink flex items-center gap-1.5">
                <Target className="h-4 w-4 text-rm-accent" />
                {isFa ? "طرح دقیق معامله (Entry / SL / TP)" : "Exact FVG Trade Plan"}
              </h3>
              {selectedPlan && (
                <span
                  className={`inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] font-mono font-semibold ${
                    selectedPlan.side === "LONG"
                      ? "bg-rm-jade/15 text-rm-jade"
                      : "bg-rm-crimson/15 text-rm-crimson"
                  }`}
                >
                  {selectedPlan.side === "LONG" ? (
                    <TrendingUp className="h-3 w-3" />
                  ) : (
                    <TrendingDown className="h-3 w-3" />
                  )}
                  {selectedPlan.side} · {selectedPlan.lifecycle}
                </span>
              )}
            </div>

            {!selectedPlan ? (
              <div className="py-10 text-center text-xs text-rm-muted border border-dashed border-rm-border rounded-md p-4">
                {isFa
                  ? "در حال حاضر هیچ ناحیه خلاء نقدینگی (FVG) فعالی با فیلتر فعلی یافت نشد. می‌توانید حداقل قدرت گپ یا تایم‌فریم را تغییر دهید."
                  : "No unmitigated FVG zones match the current filter. Lower Min Displacement or switch timeframe."}
              </div>
            ) : (
              <>
                <div className="text-[11px] text-rm-muted flex flex-wrap items-center justify-between gap-2">
                  <span>
                    {isFa ? "محدوده گپ:" : "FVG Zone:"}{" "}
                    <strong dir="ltr" className="font-mono text-rm-ink">
                      {fmtPrice(selectedPlan.zoneBottom)} – {fmtPrice(selectedPlan.zoneTop)}
                    </strong>
                  </span>
                  <span dir="ltr" className="font-mono text-rm-accent-hover">
                    CE {fmtPrice(selectedPlan.zoneCe)} · {selectedPlan.displacementRatio.toFixed(2)}x
                  </span>
                </div>

                {/* Exact Copyable Price Levels */}
                <div className="space-y-1.5 font-mono text-xs">
                  {[
                    {
                      key: "entry",
                      label: isFa ? "نقطه ورود دقیق (Entry)" : "Exact Entry",
                      sub: selectedPlan.entryMode,
                      price: selectedPlan.entryPrice,
                      tone: "text-rm-ink",
                      bg: "border-rm-accent/40 bg-rm-header",
                    },
                    {
                      key: "sl",
                      label: isFa ? "حد ضرر ساختاری (SL)" : "Stop-Loss (SL)",
                      sub: `-${selectedPlan.stopDistPct.toFixed(2)}% · -${fmtUsd(selectedPlan.riskUsd)}`,
                      price: selectedPlan.stopPrice,
                      tone: "text-rm-crimson",
                      bg: "border-rm-crimson/30 bg-rm-crimson/10",
                    },
                    {
                      key: "tp1",
                      label: isFa ? "تیک‌پرافیت ۱ (TP1)" : "Take-Profit 1 (TP1)",
                      sub: `${selectedPlan.tp1Rr}R · +${fmtUsd(selectedPlan.rewardTp1Usd)}`,
                      price: selectedPlan.tp1Price,
                      tone: "text-rm-jade",
                      bg: "border-rm-jade/25 bg-rm-jade/8",
                    },
                    {
                      key: "tp2",
                      label: isFa ? "تیک‌پرافیت ۲ (TP2)" : "Take-Profit 2 (TP2)",
                      sub: `${selectedPlan.tp2Rr}R · +${fmtUsd(selectedPlan.rewardTp2Usd)}${selectedPlan.tpSource === "OPPOSING_FVG" ? " · Opp FVG" : ""}`,
                      price: selectedPlan.tp2Price,
                      tone: "text-rm-jade",
                      bg: "border-rm-jade/35 bg-rm-jade/12",
                    },
                    {
                      key: "tp3",
                      label: isFa ? "تیک‌پرافیت ۳ (TP3)" : "Take-Profit 3 (TP3)",
                      sub: `${selectedPlan.tp3Rr}R · +${fmtUsd(selectedPlan.rewardTp3Usd)}`,
                      price: selectedPlan.tp3Price,
                      tone: "text-rm-jade-ink",
                      bg: "border-rm-jade/25 bg-rm-jade/8",
                    },
                  ].map((row) => (
                    <div
                      key={row.key}
                      className={`flex items-center justify-between gap-2 rounded-md border px-3 py-2 ${row.bg}`}
                    >
                      <div className="min-w-0">
                        <div className="text-[11px] font-sans font-medium text-rm-body">{row.label}</div>
                        <div dir="ltr" className="text-[10px] text-rm-muted">{row.sub}</div>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <span dir="ltr" className={`text-sm font-semibold tabular-nums ${row.tone}`}>
                          {fmtPrice(row.price)}
                        </span>
                        <button
                          type="button"
                          onClick={() => handleCopy(row.key, row.price)}
                          aria-label={`Copy ${row.label}`}
                          className="rounded p-1 text-rm-muted hover:bg-rm-elevated hover:text-rm-ink"
                        >
                          {copiedKey === row.key ? (
                            <Check className="h-3.5 w-3.5 text-rm-jade" />
                          ) : (
                            <Copy className="h-3.5 w-3.5" />
                          )}
                        </button>
                      </div>
                    </div>
                  ))}
                </div>

                {/* Risk & Lot Size */}
                {riskSizing && (
                  <div className="grid grid-cols-3 gap-2 rounded-md border border-rm-border bg-rm-header p-2.5 text-[11px] font-mono tabular-nums">
                    <div>
                      <div className="text-rm-muted font-sans">{isFa ? "حجم پیشنهادی" : "Position Size"}</div>
                      <div dir="ltr" className="font-semibold text-rm-ink">
                        {riskSizing.lotSize} {riskSizing.unitLabel}
                      </div>
                    </div>
                    <div>
                      <div className="text-rm-muted font-sans">{isFa ? "ریسک دلاری" : "Risk USD"}</div>
                      <div dir="ltr" className="font-semibold text-rm-crimson-ink">
                        {fmtUsd(riskSizing.riskUsd)}
                      </div>
                    </div>
                    <div>
                      <div className="text-rm-muted font-sans">{isFa ? "اطمینان ساختار" : "Confidence"}</div>
                      <div dir="ltr" className="font-semibold text-rm-accent-hover">
                        {Math.round(selectedPlan.confidence * 100)}%
                      </div>
                    </div>
                  </div>
                )}

                <div className="flex items-start gap-1.5 text-[11px] text-rm-amber-ink">
                  <ShieldAlert className="h-3.5 w-3.5 shrink-0 mt-0.5" />
                  <span>{isFa ? selectedPlan.invalidationFa : selectedPlan.invalidationEn}</span>
                </div>
              </>
            )}
          </div>

          {selectedPlan && (
            <button
              type="button"
              onClick={() => openPaperTrade(selectedPlan)}
              data-testid="fvg-open-paper-trade-btn"
              className={`w-full inline-flex items-center justify-center gap-1.5 rounded-md px-3 py-2 text-xs font-semibold transition-colors ${
                selectedPlan.side === "LONG"
                  ? "bg-rm-jade text-rm-accent-contrast hover:opacity-90"
                  : "bg-rm-crimson text-white hover:opacity-90"
              }`}
            >
              <Plus className="h-3.5 w-3.5" />
              {isFa
                ? `ثبت معامله مجازی ${selectedPlan.side === "LONG" ? "خرید" : "فروش"} (${fmtPrice(selectedPlan.entryPrice)})`
                : `Open FVG ${selectedPlan.side} Paper Trade @ ${fmtPrice(selectedPlan.entryPrice)}`}
            </button>
          )}
        </section>

        {/* Interactive FVG Zone Candlestick SVG Chart */}
        <section
          className={
            fvgFullscreen
              ? "fixed inset-0 z-50 flex flex-col space-y-2.5 bg-rm-surface p-4 overflow-y-auto"
              : "xl:col-span-7 rounded-lg border border-rm-border bg-rm-surface p-4 flex flex-col space-y-2.5"
          }
        >
          <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-rm-border/80">
            <h3 className="text-sm font-semibold text-rm-ink">
              {isFa ? "نمودار FVG، باکس ورود/خروج (tp1.5) و گرب سقف و کف" : "FVG Chart, Position Box (tp1.5) & Liquidity Grabs"}
            </h3>
            <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-rm-muted">
              <button
                type="button"
                data-testid="fvg-toggle-trade-box"
                onClick={() => setShowTradeBox((v) => !v)}
                className={`rounded border px-2 py-0.5 text-[10.5px] font-medium whitespace-nowrap transition-colors ${
                  showTradeBox
                    ? "border-rm-accent/60 bg-rm-accent/15 text-rm-accent-hover"
                    : "border-rm-border bg-rm-canvas text-rm-subtle hover:text-rm-ink"
                }`}
              >
                {isFa ? "باکس معامله و tp1.5" : "Box & tp1.5"}
              </button>
              <button
                type="button"
                data-testid="fvg-toggle-liquidity-grabs"
                onClick={() => setShowLiquidityGrabs((v) => !v)}
                className={`rounded border px-2 py-0.5 text-[10.5px] font-medium whitespace-nowrap transition-colors ${
                  showLiquidityGrabs
                    ? "border-rm-accent/60 bg-rm-accent/15 text-rm-accent-hover"
                    : "border-rm-border bg-rm-canvas text-rm-subtle hover:text-rm-ink"
                }`}
              >
                {isFa ? "گرب سقف و کف" : "Liquidity Grabs"}
              </button>
              <div className="flex items-center gap-0.5 rounded border border-rm-border bg-rm-canvas p-0.5 text-[10px] font-mono tabular-nums">
                {([
                  { label: "30", count: 30 },
                  { label: "64", count: 64 },
                  { label: "100", count: 100 },
                  { label: isFa ? "همه" : "All", count: Math.max(bars.length, 200) },
                ] as const).map((preset) => {
                  const isActive =
                    preset.count >= bars.length && bars.length > 0
                      ? chartGeom !== null && chartGeom.visibleCount >= bars.length && chartGeom.panOffset === 0
                      : chartGeom !== null &&
                        Math.abs(chartGeom.visibleCount - preset.count) <= 1 &&
                        chartGeom.panOffset === 0;
                  return (
                    <button
                      key={preset.label}
                      type="button"
                      onClick={() => handleFvgPresetBars(preset.count)}
                      className={`rounded px-1.5 py-0.5 whitespace-nowrap transition-colors ${
                        isActive
                          ? "bg-rm-accent/20 text-rm-accent-hover font-semibold"
                          : "text-rm-subtle hover:text-rm-ink"
                      }`}
                      title={
                        preset.count >= bars.length
                          ? isFa
                            ? "نمایش تمام کندل‌ها"
                            : "Fit all bars"
                          : isFa
                          ? `نمایش ${preset.count} کندل آخر`
                          : `Show last ${preset.count} bars`
                      }
                    >
                      {preset.label}
                    </button>
                  );
                })}
              </div>
              <div className="flex items-center gap-0.5 rounded border border-rm-border bg-rm-canvas p-0.5">
                <button
                  type="button"
                  onClick={() => handleFvgZoom(0.75)}
                  className="rounded p-1 text-rm-subtle hover:bg-rm-surface hover:text-rm-ink transition-colors"
                  title={isFa ? "بزرگ‌نمایی (Zoom In)" : "Zoom In"}
                  aria-label={isFa ? "بزرگ‌نمایی" : "Zoom In"}
                >
                  <ZoomIn className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => handleFvgZoom(1.33)}
                  className="rounded p-1 text-rm-subtle hover:bg-rm-surface hover:text-rm-ink transition-colors"
                  title={isFa ? "کوچک‌نمایی (Zoom Out)" : "Zoom Out"}
                  aria-label={isFa ? "کوچک‌نمایی" : "Zoom Out"}
                >
                  <ZoomOut className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  onClick={handleFvgResetAutoScale}
                  className={`rounded px-1.5 py-0.5 text-[10px] font-mono tabular-nums whitespace-nowrap transition-colors ${
                    fvgAutoScale
                      ? "bg-rm-accent/15 text-rm-accent-hover font-semibold"
                      : "text-rm-amber hover:bg-rm-surface"
                  }`}
                  title={
                    isFa
                      ? "تنظیم خودکار مقیاس عمودی (یا کشیدن محور قیمت)"
                      : "Auto-fit vertical price scale (or drag price axis)"
                  }
                >
                  {fvgAutoScale ? "Auto" : `${fvgYScale.toFixed(1)}x`}
                </button>
                <button
                  type="button"
                  onClick={() => setFvgFullscreen((v) => !v)}
                  className="rounded p-1 text-rm-subtle hover:bg-rm-surface hover:text-rm-ink transition-colors"
                  title={
                    fvgFullscreen
                      ? isFa
                        ? "خروج از تمام‌صفحه (Esc)"
                        : "Exit Fullscreen (Esc)"
                      : isFa
                      ? "نمایش تمام‌صفحه"
                      : "Fullscreen Chart"
                  }
                  aria-label={fvgFullscreen ? "Exit Fullscreen" : "Fullscreen Chart"}
                >
                  {fvgFullscreen ? <Minimize2 className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />}
                </button>
              </div>
            </div>
          </div>

          {!chartGeom ? (
            <div className="flex-1 flex items-center justify-center min-h-[260px] text-xs text-rm-muted border border-dashed border-rm-border rounded-md">
              {isFa ? "در انتظار بارگذاری کندل‌های واقعی..." : "Waiting for closed real-market bars..."}
            </div>
          ) : (() => {
            const inspectedIdx =
              fvgHoverIdx !== null && fvgHoverIdx >= 0 && fvgHoverIdx < chartGeom.viewBars.length
                ? fvgHoverIdx
                : chartGeom.viewBars.length - 1;
            const bar = chartGeom.viewBars[inspectedIdx];
            const barUp = bar.close >= bar.open;
            const barPct = bar.open > 0 ? ((bar.close - bar.open) / bar.open) * 100 : 0;
            const hoverClampedY =
              fvgHoverY !== null
                ? Math.max(chartGeom.padT, Math.min(chartGeom.H - chartGeom.padB, fvgHoverY))
                : null;
            const hoverPrice = hoverClampedY !== null ? chartGeom.priceOfY(hoverClampedY) : null;
            const hoverX =
              fvgHoverIdx !== null && fvgHoverIdx >= 0 && fvgHoverIdx < chartGeom.viewBars.length
                ? chartGeom.xOf(fvgHoverIdx)
                : null;
            const liveYInPlot =
              chartGeom.liveY >= chartGeom.padT && chartGeom.liveY <= chartGeom.H - chartGeom.padB;
            const svgCursorClass = fvgIsDragging
              ? fvgHoverZone === "yaxis"
                ? "cursor-ns-resize"
                : "cursor-grabbing"
              : fvgHoverZone === "yaxis"
              ? "cursor-ns-resize"
              : "cursor-crosshair";

            return (
              <div dir="ltr" className={`w-full flex flex-col space-y-1.5 ${fvgFullscreen ? "flex-1 min-h-0" : ""}`}>
                {/* OHLC Inspection Strip */}
                <div className="flex flex-wrap items-center justify-between gap-2 rounded border border-rm-border/70 bg-rm-canvas/70 px-2.5 py-1 text-[10.5px] font-mono tabular-nums">
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5">
                    <span className="text-rm-subtle">
                      O <span className="text-rm-ink">{fmtPrice(bar.open)}</span>
                    </span>
                    <span className="text-rm-subtle">
                      H <span className="text-rm-ink">{fmtPrice(bar.high)}</span>
                    </span>
                    <span className="text-rm-subtle">
                      L <span className="text-rm-ink">{fmtPrice(bar.low)}</span>
                    </span>
                    <span className="text-rm-subtle">
                      C <span className={barUp ? "text-rm-jade" : "text-rm-crimson"}>{fmtPrice(bar.close)}</span>
                    </span>
                    <span className={barPct >= 0 ? "text-rm-jade" : "text-rm-crimson"}>
                      ({barPct >= 0 ? "+" : ""}
                      {barPct.toFixed(2)}%)
                    </span>
                  </div>
                  <div className="flex items-center gap-2 text-rm-subtle text-[10px]">
                    <span>
                      {chartGeom.visibleCount}/{bars.length}
                      {chartGeom.panOffset > 0 ? ` · -${chartGeom.panOffset}` : ""}
                    </span>
                    <span>·</span>
                    <span>{chartGeom.formatBarUtc(bar.time)} UTC</span>
                  </div>
                </div>

                <div className={`relative w-full overflow-hidden rounded border border-rm-border/40 bg-rm-canvas/30 ${fvgFullscreen ? "flex-1 min-h-[380px]" : ""}`}>
                  <svg
                    ref={fvgSvgRef}
                    viewBox={`0 0 ${chartGeom.W} ${chartGeom.H}`}
                    preserveAspectRatio={fvgFullscreen ? "xMidYMid meet" : undefined}
                    className={`w-full ${fvgFullscreen ? "h-full min-h-[420px]" : "h-[380px]"} ${svgCursorClass} select-none touch-none`}
                    role="img"
                    aria-label="FVG candlestick chart with shaded liquidity gaps and exact entry, stop-loss, and take-profit levels"
                    onMouseDown={(e) => {
                      if (e.button !== 0) return;
                      const rect = e.currentTarget.getBoundingClientRect();
                      if (rect.width <= 0 || rect.height <= 0) return;
                      const svgX = ((e.clientX - rect.left) / rect.width) * chartGeom.W;
                      const isYAxis = svgX >= chartGeom.W - chartGeom.padR;
                      const vp = fvgViewportRef.current;
                      fvgDragRef.current = {
                        mode: isYAxis ? "yaxis" : "pan",
                        startX: e.clientX,
                        startY: e.clientY,
                        startPanOffset: vp.panOffset,
                        startYScale: vp.autoScale ? 1 : vp.yScale,
                        startYPanFrac: vp.autoScale ? 0 : vp.yPanFrac,
                        visibleAtStart: chartGeom.visibleCount,
                        plotWidthPx: (chartGeom.innerW / chartGeom.W) * rect.width,
                        plotHeightPx: (chartGeom.innerH / chartGeom.H) * rect.height,
                        moved: false,
                      };
                      setFvgHoverZone(isYAxis ? "yaxis" : "plot");
                      setFvgIsDragging(true);
                    }}
                    onMouseMove={(e) => {
                      const rect = e.currentTarget.getBoundingClientRect();
                      if (rect.width <= 0 || rect.height <= 0) return;
                      const drag = fvgDragRef.current;
                      if (drag) {
                        const dx = e.clientX - drag.startX;
                        const dy = e.clientY - drag.startY;
                        if (Math.abs(dx) > 2 || Math.abs(dy) > 2) {
                          drag.moved = true;
                        }
                        if (drag.mode === "yaxis") {
                          const nextScale = Math.max(
                            0.35,
                            Math.min(3.5, drag.startYScale * Math.exp(dy * 0.008))
                          );
                          setFvgAutoScale(false);
                          setFvgYScale(nextScale);
                          return;
                        }
                        const pxPerBar = Math.max(1, drag.plotWidthPx / Math.max(1, drag.visibleAtStart));
                        const deltaBars = Math.round(dx / pxPerBar);
                        const clamped = clampViewport(
                          drag.visibleAtStart,
                          drag.startPanOffset + deltaBars,
                          bars.length,
                          MIN_VISIBLE_BARS
                        );
                        setFvgPanOffset(clamped.panOffset);
                        if (!fvgViewportRef.current.autoScale && drag.plotHeightPx > 0) {
                          const nextYPan = Math.max(
                            -1.5,
                            Math.min(1.5, drag.startYPanFrac + dy / drag.plotHeightPx)
                          );
                          setFvgYPanFrac(nextYPan);
                        }
                        return;
                      }

                      const svgX = ((e.clientX - rect.left) / rect.width) * chartGeom.W;
                      const svgY = ((e.clientY - rect.top) / rect.height) * chartGeom.H;
                      if (svgX >= chartGeom.W - chartGeom.padR) {
                        setFvgHoverZone("yaxis");
                        setFvgHoverIdx(null);
                        setFvgHoverY(null);
                        return;
                      }
                      setFvgHoverZone("plot");
                      const ratio = (svgX - chartGeom.padL) / Math.max(1, chartGeom.innerW);
                      const idx = Math.floor(ratio * chartGeom.viewBars.length);
                      if (idx >= 0 && idx < chartGeom.viewBars.length) {
                        setFvgHoverIdx(idx);
                        setFvgHoverY(svgY);
                      } else {
                        setFvgHoverIdx(null);
                        setFvgHoverY(null);
                      }
                    }}
                    onMouseUp={() => {
                      fvgDragRef.current = null;
                      setFvgIsDragging(false);
                    }}
                    onMouseLeave={() => {
                      fvgDragRef.current = null;
                      setFvgIsDragging(false);
                      setFvgHoverZone("none");
                      setFvgHoverIdx(null);
                      setFvgHoverY(null);
                    }}
                    onDoubleClick={(e) => {
                      const rect = e.currentTarget.getBoundingClientRect();
                      if (rect.width <= 0) return;
                      const svgX = ((e.clientX - rect.left) / rect.width) * chartGeom.W;
                      if (svgX >= chartGeom.W - chartGeom.padR) {
                        handleFvgResetAutoScale();
                      } else {
                        handleFvgResetView();
                      }
                    }}
                    onTouchStart={(e) => {
                      const rect = e.currentTarget.getBoundingClientRect();
                      if (rect.width <= 0 || rect.height <= 0) return;
                      const vp = fvgViewportRef.current;
                      if (e.touches.length === 2) {
                        fvgDragRef.current = null;
                        const t0 = e.touches[0];
                        const t1 = e.touches[1];
                        const dist = Math.hypot(t1.clientX - t0.clientX, t1.clientY - t0.clientY);
                        const midX = (t0.clientX + t1.clientX) / 2;
                        const svgX = ((midX - rect.left) / rect.width) * chartGeom.W;
                        const anchorFraction = Math.max(
                          0,
                          Math.min(1, (svgX - chartGeom.padL) / Math.max(1, chartGeom.innerW))
                        );
                        fvgPinchRef.current = {
                          dist: Math.max(10, dist),
                          visibleAtStart: chartGeom.visibleCount,
                          panOffsetAtStart: vp.panOffset,
                          anchorFraction,
                        };
                        return;
                      }
                      if (e.touches.length === 1) {
                        const t = e.touches[0];
                        const svgX = ((t.clientX - rect.left) / rect.width) * chartGeom.W;
                        const isYAxis = svgX >= chartGeom.W - chartGeom.padR;
                        fvgPinchRef.current = null;
                        fvgDragRef.current = {
                          mode: isYAxis ? "yaxis" : "pan",
                          startX: t.clientX,
                          startY: t.clientY,
                          startPanOffset: vp.panOffset,
                          startYScale: vp.autoScale ? 1 : vp.yScale,
                          startYPanFrac: vp.autoScale ? 0 : vp.yPanFrac,
                          visibleAtStart: chartGeom.visibleCount,
                          plotWidthPx: (chartGeom.innerW / chartGeom.W) * rect.width,
                          plotHeightPx: (chartGeom.innerH / chartGeom.H) * rect.height,
                          moved: false,
                        };
                      }
                    }}
                    onTouchMove={(e) => {
                      if (e.touches.length === 2 && fvgPinchRef.current) {
                        const t0 = e.touches[0];
                        const t1 = e.touches[1];
                        const dist = Math.max(10, Math.hypot(t1.clientX - t0.clientX, t1.clientY - t0.clientY));
                        const pinch = fvgPinchRef.current;
                        const zoomFactor = pinch.dist / dist;
                        const next = zoomViewportAtAnchor({
                          visibleCount: pinch.visibleAtStart,
                          panOffset: pinch.panOffsetAtStart,
                          totalBars: bars.length,
                          zoomFactor,
                          anchorFraction: pinch.anchorFraction,
                          minBars: MIN_VISIBLE_BARS,
                        });
                        setChartVisibleBars(next.visibleCount);
                        setFvgPanOffset(next.panOffset);
                        return;
                      }
                      if (e.touches.length === 1 && fvgDragRef.current) {
                        const t = e.touches[0];
                        const drag = fvgDragRef.current;
                        const dx = t.clientX - drag.startX;
                        const dy = t.clientY - drag.startY;
                        if (drag.mode === "yaxis") {
                          const nextScale = Math.max(
                            0.35,
                            Math.min(3.5, drag.startYScale * Math.exp(dy * 0.008))
                          );
                          setFvgAutoScale(false);
                          setFvgYScale(nextScale);
                          return;
                        }
                        const pxPerBar = Math.max(1, drag.plotWidthPx / Math.max(1, drag.visibleAtStart));
                        const deltaBars = Math.round(dx / pxPerBar);
                        const clamped = clampViewport(
                          drag.visibleAtStart,
                          drag.startPanOffset + deltaBars,
                          bars.length,
                          MIN_VISIBLE_BARS
                        );
                        setFvgPanOffset(clamped.panOffset);
                      }
                    }}
                    onTouchEnd={() => {
                      fvgDragRef.current = null;
                      fvgPinchRef.current = null;
                      setFvgIsDragging(false);
                    }}
                  >
                    <defs>
                      <clipPath id="fvg-plot-clip">
                        <rect
                          x={chartGeom.padL}
                          y={chartGeom.padT}
                          width={chartGeom.innerW}
                          height={chartGeom.innerH}
                        />
                      </clipPath>
                    </defs>

                    {/* Axis dividers */}
                    <line
                      x1={chartGeom.W - chartGeom.padR}
                      x2={chartGeom.W - chartGeom.padR}
                      y1={chartGeom.padT}
                      y2={chartGeom.H - chartGeom.padB}
                      stroke="var(--border-hairline)"
                      strokeWidth={1}
                    />
                    <line
                      x1={chartGeom.padL}
                      x2={chartGeom.W - chartGeom.padR}
                      y1={chartGeom.H - chartGeom.padB}
                      y2={chartGeom.H - chartGeom.padB}
                      stroke="var(--border-hairline)"
                      strokeWidth={1}
                    />

                    {/* Vertical time gridlines & UTC labels */}
                    {chartGeom.timeTicks.map((tk, i) => (
                      <g key={tk.idx}>
                        <line
                          x1={tk.x}
                          x2={tk.x}
                          y1={chartGeom.padT}
                          y2={chartGeom.H - chartGeom.padB}
                          stroke="var(--border-hairline)"
                          strokeDasharray="2 5"
                          strokeWidth={0.8}
                          opacity={0.45}
                        />
                        <text
                          x={tk.x}
                          y={chartGeom.H - 8}
                          textAnchor={
                            i === 0 ? "start" : i === chartGeom.timeTicks.length - 1 ? "end" : "middle"
                          }
                          fill="var(--text-subtle)"
                          fontSize={9}
                          fontFamily="var(--font-mono)"
                        >
                          {tk.label}
                        </text>
                      </g>
                    ))}

                    {/* Horizontal grid (with collision guard against live/hover pills) */}
                    {[0, 0.25, 0.5, 0.75, 1].map((t) => {
                      const p = chartGeom.minP + (chartGeom.maxP - chartGeom.minP) * t;
                      const y = chartGeom.yOf(p);
                      const collideLive = liveYInPlot && Math.abs(y - chartGeom.liveY) < 12;
                      const collideHover = hoverClampedY !== null && Math.abs(y - hoverClampedY) < 12;
                      return (
                        <g key={t}>
                          <line
                            x1={chartGeom.padL}
                            x2={chartGeom.W - chartGeom.padR}
                            y1={y}
                            y2={y}
                            stroke="var(--border-hairline)"
                            strokeWidth={1}
                            opacity={0.55}
                          />
                          {!collideLive && !collideHover && (
                            <text
                              x={chartGeom.W - chartGeom.padR + 6}
                              y={y + 3}
                              fill="var(--text-subtle)"
                              fontSize={9.5}
                              fontFamily="var(--font-mono)"
                            >
                              {fmtPrice(p)}
                            </text>
                          )}
                        </g>
                      );
                    })}

                    {/* Clipped plot area: FVG zones, Candles, Live Line */}
                    <g clipPath="url(#fvg-plot-clip)">
                      {/* Shaded FVG zones */}
                      {chartGeom.visibleZones.map((z) => {
                        const localStart = Math.max(0, z.middleIndex - chartGeom.startIdx);
                        const x1 = chartGeom.xOf(localStart);
                        const x2 = chartGeom.W - chartGeom.padR;
                        const yTop = chartGeom.yOf(z.top);
                        const yBot = chartGeom.yOf(z.bottom);
                        const yCe = chartGeom.yOf(z.ce);
                        const isBull = z.direction === "BULLISH";
                        const isSel = selectedPlan?.zoneId === z.id;
                        const color = isBull ? "var(--accent-jade)" : "var(--accent-crimson)";
                        return (
                          <g
                            key={z.id}
                            onClick={() => {
                              if (!fvgDragRef.current?.moved) setSelectedZoneId(z.id);
                            }}
                            style={{ cursor: "pointer" }}
                          >
                            <rect
                              x={x1}
                              y={Math.min(yTop, yBot)}
                              width={Math.max(4, x2 - x1)}
                              height={Math.max(2, Math.abs(yBot - yTop))}
                              fill={color}
                              fillOpacity={isSel ? 0.28 : 0.13}
                              stroke={color}
                              strokeWidth={isSel ? 1.4 : 0.6}
                              strokeOpacity={isSel ? 0.95 : 0.5}
                            />
                            <line
                              x1={x1}
                              x2={x2}
                              y1={yCe}
                              y2={yCe}
                              stroke={color}
                              strokeDasharray="3 3"
                              strokeWidth={0.8}
                              opacity={isSel ? 0.9 : 0.4}
                            />
                          </g>
                        );
                      })}

                      {/* Candles */}
                      {chartGeom.viewBars.map((b, i) => {
                        const x = chartGeom.xOf(i);
                        const up = b.close >= b.open;
                        const col = up ? "var(--accent-jade)" : "var(--accent-crimson)";
                        const yH = chartGeom.yOf(b.high);
                        const yL = chartGeom.yOf(b.low);
                        const yO = chartGeom.yOf(b.open);
                        const yC = chartGeom.yOf(b.close);
                        const bodyTop = Math.min(yO, yC);
                        const bodyH = Math.max(1.5, Math.abs(yC - yO));
                        return (
                          <g key={b.time}>
                            <line x1={x} x2={x} y1={yH} y2={yL} stroke={col} strokeWidth={1.1} />
                            <rect
                              x={x - chartGeom.candleW / 2}
                              y={bodyTop}
                              width={chartGeom.candleW}
                              height={bodyH}
                              fill={col}
                              rx={0.8}
                            />
                          </g>
                        );
                      })}

                      {/* Live spot price horizontal line */}
                      {liveYInPlot && (
                        <line
                          x1={chartGeom.padL}
                          x2={chartGeom.W - chartGeom.padR}
                          y1={chartGeom.liveY}
                          y2={chartGeom.liveY}
                          stroke={chartGeom.liveUp ? "var(--accent-jade)" : "var(--accent-crimson)"}
                          strokeDasharray="3 3"
                          strokeWidth={1}
                          opacity={0.75}
                          pointerEvents="none"
                        />
                      )}
                    </g>

                    {/* Live spot price right-axis pill */}
                    {liveYInPlot && (
                      <g pointerEvents="none">
                        <rect
                          x={chartGeom.W - chartGeom.padR + 2}
                          y={chartGeom.liveY - 8}
                          width={chartGeom.padR - 4}
                          height={16}
                          rx={3}
                          fill={chartGeom.liveUp ? "var(--accent-jade)" : "var(--accent-crimson)"}
                        />
                        <text
                          x={chartGeom.W - chartGeom.padR + 6}
                          y={chartGeom.liveY + 3.2}
                          fill="var(--bg-canvas)"
                          fontSize={9}
                          fontWeight={700}
                          fontFamily="var(--font-mono)"
                        >
                          {fmtPrice(chartGeom.livePrice)}
                        </text>
                      </g>
                    )}

                    {/* Swing Triangles (▲ cyan / ▼ coral) & Horizontal Sky-Blue Liquidity Grab Lines ("گرب سقف و کف") */}
                    {showLiquidityGrabs && (
                      <g pointerEvents="none" clipPath="url(#fvg-plot-clip)">
                        {chartGeom.visibleSwings.map((sm) => {
                          const x = chartGeom.xOf(sm.index - chartGeom.startIdx);
                          const y = chartGeom.yOf(sm.price);
                          const pts =
                            sm.kind === "LOW"
                              ? `${x},${y + 5} ${x - 3.5},${y + 10.5} ${x + 3.5},${y + 10.5}`
                              : `${x},${y - 5} ${x - 3.5},${y - 10.5} ${x + 3.5},${y - 10.5}`;
                          return (
                            <polygon
                              key={`sw-${sm.kind}-${sm.index}`}
                              points={pts}
                              fill={sm.kind === "LOW" ? "#2DD4BF" : "#FB7185"}
                            />
                          );
                        })}
                        {chartGeom.visibleGrabs.map((g, gIdx) => {
                          const x1 = Math.max(chartGeom.padL, chartGeom.xOf(Math.max(0, g.pivotIndex - chartGeom.startIdx)));
                          const x2 = Math.min(
                            chartGeom.W - chartGeom.padR,
                            chartGeom.xOf(Math.min(chartGeom.viewBars.length - 1, g.sweepIndex - chartGeom.startIdx + 2))
                          );
                          const sx = Math.min(
                            chartGeom.W - chartGeom.padR,
                            chartGeom.xOf(Math.max(0, g.sweepIndex - chartGeom.startIdx))
                          );
                          const y = chartGeom.yOf(g.levelPrice);
                          const showLbl = gIdx >= chartGeom.visibleGrabs.length - 2;
                          const labelY = g.kind === "HIGH_GRAB" ? Math.max(chartGeom.padT + 10, y - 5) : Math.min(chartGeom.H - chartGeom.padB - 4, y + 12);
                          return (
                            <g key={g.id}>
                              <line x1={x1} x2={x2} y1={y} y2={y} stroke="#38BDF8" strokeWidth={1.6} />
                              <circle cx={sx} cy={y} r={2.4} fill="#38BDF8" />
                              {showLbl && (
                                <text
                                  x={(x1 + x2) / 2}
                                  y={labelY}
                                  textAnchor="middle"
                                  fill="#38BDF8"
                                  fontSize={9.5}
                                  fontWeight={600}
                                >
                                  {isFa ? g.labelFa : g.labelEn}
                                </text>
                              )}
                            </g>
                          );
                        })}
                      </g>
                    )}

                    {/* TradingView-style Long/Short Risk-Reward Position Box + Bright-Blue `tp1.5` Line */}
                    {showTradeBox && fvgPositionBox && (() => {
                      const box = fvgPositionBox;
                      const entryY = Math.max(chartGeom.padT, Math.min(chartGeom.H - chartGeom.padB, chartGeom.yOf(box.entryPrice)));
                      const slY = Math.max(chartGeom.padT, Math.min(chartGeom.H - chartGeom.padB, chartGeom.yOf(box.stopPrice)));
                      const tp1Y = Math.max(chartGeom.padT, Math.min(chartGeom.H - chartGeom.padB, chartGeom.yOf(box.tp1Price)));
                      const tp15Y = Math.max(chartGeom.padT + 6, Math.min(chartGeom.H - chartGeom.padB - 6, chartGeom.yOf(box.tp1_5Price)));
                      const localAnchor = Math.max(
                        2,
                        Math.min(chartGeom.viewBars.length - 6, box.anchorIndex - chartGeom.startIdx)
                      );
                      const rightEdge = chartGeom.W - chartGeom.padR - 4;
                      const leftEdge = Math.max(chartGeom.padL + 12, Math.min(chartGeom.xOf(localAnchor), rightEdge - 130));
                      const boxW = Math.max(84, rightEdge - leftEdge);
                      const riskTop = Math.min(entryY, slY);
                      const riskH = Math.max(3, Math.abs(slY - entryY));
                      const rewardTop = Math.min(entryY, tp1Y);
                      const rewardH = Math.max(3, Math.abs(tp1Y - entryY));
                      const tp15LabelY = box.side === "LONG" ? Math.max(chartGeom.padT + 12, tp15Y - 6) : Math.min(chartGeom.H - chartGeom.padB - 4, tp15Y + 13);

                      return (
                        <g pointerEvents="none" data-testid="fvg-tv-position-box">
                          {/* Crimson Stop-Loss Risk Box */}
                          <rect
                            x={leftEdge}
                            y={riskTop}
                            width={boxW}
                            height={riskH}
                            fill="#EF4444"
                            fillOpacity={0.27}
                            stroke="#F43F5E"
                            strokeOpacity={0.55}
                            strokeWidth={0.9}
                          />
                          {/* Emerald/Teal 1.0R Reward Box */}
                          <rect
                            x={leftEdge}
                            y={rewardTop}
                            width={boxW}
                            height={rewardH}
                            fill="#14B8A6"
                            fillOpacity={0.29}
                            stroke="#2DD4BF"
                            strokeOpacity={0.6}
                            strokeWidth={0.9}
                          />
                          {/* Crisp White Horizontal Entry Divider */}
                          <line
                            x1={leftEdge}
                            x2={leftEdge + boxW}
                            y1={entryY}
                            y2={entryY}
                            stroke="#F8FAFC"
                            strokeWidth={1.4}
                          />
                          {/* Diagonal White Dashed Projection Line */}
                          <line
                            x1={leftEdge}
                            x2={leftEdge + boxW}
                            y1={entryY}
                            y2={tp1Y}
                            stroke="#F8FAFC"
                            strokeOpacity={0.78}
                            strokeDasharray="4 3"
                            strokeWidth={1.1}
                          />
                          {/* Bright-Blue Horizontal tp1.5 Target Line */}
                          <line
                            x1={leftEdge}
                            x2={leftEdge + boxW}
                            y1={tp15Y}
                            y2={tp15Y}
                            stroke="#60A5FA"
                            strokeWidth={2.2}
                          />
                          <text
                            x={leftEdge + 2}
                            y={tp15LabelY}
                            fill="#60A5FA"
                            fontSize={11.5}
                            fontWeight={700}
                          >
                            tp1.5
                          </text>
                          <text
                            x={leftEdge + boxW - 2}
                            y={tp15LabelY}
                            textAnchor="end"
                            fill="#93C5FD"
                            fontSize={9}
                            fontWeight={600}
                            fontFamily="var(--font-mono)"
                          >
                            {fmtPrice(box.tp1_5Price)}
                          </text>
                          <text
                            x={leftEdge + boxW - 4}
                            y={entryY - 3}
                            textAnchor="end"
                            fill="#F8FAFC"
                            fontSize={8.5}
                            fontWeight={600}
                            fontFamily="var(--font-mono)"
                          >
                            {box.side} {fmtPrice(box.entryPrice)}
                          </text>
                          <text
                            x={leftEdge + boxW - 4}
                            y={box.side === "LONG" ? riskTop + riskH - 4 : riskTop + 10}
                            textAnchor="end"
                            fill="#FDA4AF"
                            fontSize={8.5}
                            fontWeight={600}
                            fontFamily="var(--font-mono)"
                          >
                            SL {fmtPrice(box.stopPrice)}
                          </text>
                        </g>
                      );
                    })()}

                    {/* Exact Entry / SL / TP1 / TP2 overlay lines (shown when Position Box is hidden) */}
                    {!showTradeBox && chartGeom.overlayLevels.map((lv) => {
                      const nudged = Math.abs(lv.labelY - lv.y) > 2;
                      return (
                        <g key={lv.label} pointerEvents="none">
                          <line
                            x1={chartGeom.padL}
                            x2={chartGeom.W - chartGeom.padR}
                            y1={lv.y}
                            y2={lv.y}
                            stroke={lv.color}
                            strokeWidth={1.3}
                            strokeDasharray={lv.dash || undefined}
                          />
                          {nudged && (
                            <line
                              x1={chartGeom.padL + 44}
                              x2={chartGeom.padL + 50}
                              y1={lv.labelY}
                              y2={lv.y}
                              stroke={lv.color}
                              strokeWidth={0.8}
                              opacity={0.75}
                            />
                          )}
                          <rect
                            x={chartGeom.padL + 4}
                            y={lv.labelY - 6.5}
                            width={40}
                            height={13}
                            rx={2}
                            fill="var(--bg-canvas)"
                            stroke={lv.color}
                            strokeWidth={0.9}
                          />
                          <text
                            x={chartGeom.padL + 24}
                            y={lv.labelY + 3}
                            textAnchor="middle"
                            fill={lv.color}
                            fontSize={8.5}
                            fontWeight={600}
                            fontFamily="var(--font-mono)"
                          >
                            {lv.label}
                          </text>
                        </g>
                      );
                    })}

                    {/* Hover crosshair + right-axis price pill + bottom UTC pill */}
                    {hoverX !== null && hoverClampedY !== null && hoverPrice !== null && (
                      <g pointerEvents="none">
                        <line
                          x1={hoverX}
                          x2={hoverX}
                          y1={chartGeom.padT}
                          y2={chartGeom.H - chartGeom.padB}
                          stroke="var(--text-muted)"
                          strokeDasharray="3 3"
                          strokeWidth={1}
                        />
                        <line
                          x1={chartGeom.padL}
                          x2={chartGeom.W - chartGeom.padR}
                          y1={hoverClampedY}
                          y2={hoverClampedY}
                          stroke="var(--text-muted)"
                          strokeDasharray="3 3"
                          strokeWidth={1}
                        />
                        <rect
                          x={chartGeom.W - chartGeom.padR + 2}
                          y={hoverClampedY - 8}
                          width={chartGeom.padR - 4}
                          height={16}
                          rx={3}
                          fill="var(--bg-surface-elevated)"
                          stroke="var(--border-strong)"
                          strokeWidth={1}
                        />
                        <text
                          x={chartGeom.W - chartGeom.padR + 6}
                          y={hoverClampedY + 3.2}
                          fill="var(--text-primary)"
                          fontSize={9}
                          fontWeight={600}
                          fontFamily="var(--font-mono)"
                        >
                          {fmtPrice(hoverPrice)}
                        </text>
                        <rect
                          x={Math.max(
                            chartGeom.padL,
                            Math.min(chartGeom.W - chartGeom.padR - 86, hoverX - 43)
                          )}
                          y={chartGeom.H - chartGeom.padB + 3}
                          width={86}
                          height={17}
                          rx={3}
                          fill="var(--bg-surface-elevated)"
                          stroke="var(--border-strong)"
                          strokeWidth={1}
                        />
                        <text
                          x={
                            Math.max(
                              chartGeom.padL,
                              Math.min(chartGeom.W - chartGeom.padR - 86, hoverX - 43)
                            ) + 43
                          }
                          y={chartGeom.H - chartGeom.padB + 14.5}
                          textAnchor="middle"
                          fill="var(--text-primary)"
                          fontSize={8.8}
                          fontWeight={600}
                          fontFamily="var(--font-mono)"
                        >
                          {chartGeom.formatBarUtc(bar.time)}
                        </text>
                      </g>
                    )}
                  </svg>

                  {/* Floating TradingView-style Bottom Navigation Dock */}
                  <div className="pointer-events-none absolute bottom-7 left-1/2 -translate-x-1/2 flex items-center gap-1 rounded-md border border-rm-border/80 bg-rm-surface/90 px-1.5 py-1 shadow-sm backdrop-blur-sm">
                    <button
                      type="button"
                      onClick={() => handleFvgZoom(1.33)}
                      className="pointer-events-auto rounded p-1 text-rm-muted hover:bg-rm-canvas hover:text-rm-ink transition-colors"
                      title={isFa ? "کوچک‌نمایی" : "Zoom Out"}
                      aria-label={isFa ? "کوچک‌نمایی" : "Zoom Out"}
                    >
                      <ZoomOut className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => handleFvgZoom(0.75)}
                      className="pointer-events-auto rounded p-1 text-rm-muted hover:bg-rm-canvas hover:text-rm-ink transition-colors"
                      title={isFa ? "بزرگ‌نمایی" : "Zoom In"}
                      aria-label={isFa ? "بزرگ‌نمایی" : "Zoom In"}
                    >
                      <ZoomIn className="h-3.5 w-3.5" />
                    </button>
                    <span className="h-3.5 w-px bg-rm-border/80" />
                    <button
                      type="button"
                      onClick={() => handleFvgPanStep(-1)}
                      className="pointer-events-auto rounded p-1 text-rm-muted hover:bg-rm-canvas hover:text-rm-ink transition-colors"
                      title={isFa ? "حرکت به کندل‌های قدیمی‌تر" : "Pan Earlier"}
                      aria-label={isFa ? "حرکت به چپ" : "Pan Earlier"}
                    >
                      <ChevronLeft className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => handleFvgPanStep(1)}
                      disabled={chartGeom.panOffset <= 0}
                      className="pointer-events-auto rounded p-1 text-rm-muted hover:bg-rm-canvas hover:text-rm-ink disabled:opacity-35 transition-colors"
                      title={isFa ? "حرکت به کندل‌های جدیدتر" : "Pan Newer"}
                      aria-label={isFa ? "حرکت به راست" : "Pan Newer"}
                    >
                      <ChevronRight className="h-3.5 w-3.5" />
                    </button>
                    {chartGeom.panOffset > 0 && (
                      <button
                        type="button"
                        onClick={() => setFvgPanOffset(0)}
                        className="pointer-events-auto inline-flex items-center gap-0.5 rounded bg-rm-accent/15 px-1.5 py-0.5 text-[10px] font-medium text-rm-accent-hover hover:bg-rm-accent/25 whitespace-nowrap transition-colors"
                        title={isFa ? "پرش به آخرین کندل زنده" : "Jump to Latest"}
                      >
                        <ChevronsRight className="h-3.5 w-3.5" />
                        <span>{isFa ? "آخرین" : "Live"}</span>
                      </button>
                    )}
                    <span className="h-3.5 w-px bg-rm-border/80" />
                    <button
                      type="button"
                      onClick={handleFvgResetView}
                      className="pointer-events-auto rounded p-1 text-rm-muted hover:bg-rm-canvas hover:text-rm-ink transition-colors"
                      title={isFa ? "بازنشانی نما و مقیاس" : "Reset View"}
                      aria-label={isFa ? "بازنشانی نما" : "Reset View"}
                    >
                      <RotateCcw className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>

                {/* Clean Unboxed Interaction Hint */}
                <div
                  dir={isFa ? "rtl" : "ltr"}
                  className="flex flex-wrap items-center justify-between gap-2 text-[10.5px] text-rm-subtle"
                >
                  <span>
                    {isFa
                      ? "اسکرول موس: زوم روی نشانگر · کشیدن: جابجایی نمودار · کشیدن محور قیمت: تغییر مقیاس عمودی · دابل‌کلیک: بازنشانی"
                      : "Wheel: Zoom at cursor · Drag: Pan chart · Drag right axis: Scale price · Pinch: Touch zoom · Double-click: Reset"}
                  </span>
                  {!fvgAutoScale && (
                    <button
                      type="button"
                      onClick={handleFvgResetAutoScale}
                      className="text-rm-accent-hover hover:underline whitespace-nowrap"
                    >
                      {isFa ? "بازگشت به مقیاس خودکار" : "Reset Auto Scale"}
                    </button>
                  )}
                </div>
              </div>
            );
          })()}

          {/* 3-Step Liquidity Grab -> BOS -> FVG & tp1.5 Confluence Strip */}
          <div
            data-testid="fvg-lg-checklist"
            className="grid grid-cols-1 sm:grid-cols-3 gap-2 border-t border-rm-border/70 pt-2.5"
          >
            {lgAnalysis.checklist.map((step) => (
              <div
                key={step.id}
                className="flex items-start gap-2 rounded-md border border-rm-border/70 bg-rm-canvas px-2.5 py-2 text-[11px]"
              >
                <span
                  className={`mt-0.5 inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full text-[10px] font-bold ${
                    step.done
                      ? "bg-rm-jade/20 text-rm-jade"
                      : "bg-rm-elevated text-rm-subtle"
                  }`}
                >
                  {step.done ? "✓" : "•"}
                </span>
                <div className="min-w-0">
                  <div className="font-semibold text-rm-ink truncate">
                    {isFa ? step.titleFa : step.titleEn}
                  </div>
                  <div className="text-[10.5px] text-rm-muted font-mono tabular-nums truncate">
                    {isFa ? step.detailFa : step.detailEn}
                  </div>
                </div>
              </div>
            ))}
          </div>

          {selectedPlan && (
            <div className="text-[11px] text-rm-muted border-t border-rm-border/70 pt-2">
              {isFa ? selectedPlan.rationaleFa : selectedPlan.rationaleEn}
            </div>
          )}
        </section>
      </div>

      {/* 3. Active FVG Zones Scanner Table */}
      <section className="rounded-lg border border-rm-border bg-rm-surface p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-semibold text-rm-ink">
            {isFa ? "لیست نواحی FVG شناسایی‌شده (برای محاسبه دقیق روی ردیف کلیک کنید)" : "Detected FVG Liquidity Voids (Click row to load exact levels)"}
          </h3>
          <div className="flex items-center gap-1 rounded-md border border-rm-border bg-rm-canvas p-0.5 text-[11px]">
            {(["ACTIVE", "BULLISH", "BEARISH", "INVALIDATED"] as const).map((f) => (
              <button
                key={f}
                type="button"
                onClick={() => setZoneFilter(f)}
                className={`rounded px-2 py-1 font-medium transition-colors ${
                  zoneFilter === f
                    ? "bg-rm-accent/20 text-rm-accent-hover"
                    : "text-rm-muted hover:text-rm-ink"
                }`}
              >
                {f}
              </button>
            ))}
          </div>
        </div>

        <div className="overflow-x-auto max-h-60 overflow-y-auto">
          <table className="w-full text-xs border-collapse font-mono tabular-nums">
            <thead className="sticky top-0 bg-rm-surface border-b border-rm-border text-rm-muted font-sans">
              <tr>
                <th className="py-2 text-start font-medium">{isFa ? "جهت" : "Direction"}</th>
                <th className="py-2 text-start font-medium">{isFa ? "وضعیت" : "Lifecycle"}</th>
                <th className="py-2 text-end font-medium">{isFa ? "محدوده (Bottom–Top)" : "Zone Range"}</th>
                <th className="py-2 text-end font-medium">CE 50%</th>
                <th className="py-2 text-end font-medium">{isFa ? "عرض گپ" : "Gap %"}</th>
                <th className="py-2 text-end font-medium">{isFa ? "قدرت" : "Disp."}</th>
                <th className="py-2 text-end font-medium">{isFa ? "سن (کندل)" : "Age"}</th>
                <th className="py-2 text-end font-medium">{isFa ? "ورود / SL" : "Entry / SL"}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-rm-border/60">
              {displayedZones.length === 0 ? (
                <tr>
                  <td colSpan={8} className="py-6 text-center text-rm-muted font-sans">
                    {isFa ? "ناحیه‌ای در این فیلتر یافت نشد." : "No FVG zones in this filter."}
                  </td>
                </tr>
              ) : (
                displayedZones.map((z: PureFvgZone) => {
                  const p = plansByZoneId.get(z.id);
                  const isSel = selectedPlan?.zoneId === z.id;
                  return (
                    <tr
                      key={z.id}
                      onClick={() => setSelectedZoneId(z.id)}
                      className={`cursor-pointer transition-colors ${
                        isSel ? "bg-rm-elevated" : "hover:bg-rm-elevated/50"
                      }`}
                    >
                      <td className={`py-2 font-semibold ${z.direction === "BULLISH" ? "text-rm-jade" : "text-rm-crimson"}`}>
                        {z.direction}
                      </td>
                      <td className="py-2 text-rm-body">{z.lifecycle}</td>
                      <td dir="ltr" className="py-2 text-end text-rm-ink">
                        {fmtPrice(z.bottom)} – {fmtPrice(z.top)}
                      </td>
                      <td dir="ltr" className="py-2 text-end text-rm-accent-hover">{fmtPrice(z.ce)}</td>
                      <td dir="ltr" className="py-2 text-end text-rm-body">{z.gapPct.toFixed(2)}%</td>
                      <td dir="ltr" className="py-2 text-end text-rm-body">{z.displacementRatio.toFixed(2)}x</td>
                      <td dir="ltr" className="py-2 text-end text-rm-muted">{z.barsSinceFormed}b</td>
                      <td dir="ltr" className="py-2 text-end text-rm-muted">
                        {p ? `${fmtPrice(p.entryPrice)} / ${fmtPrice(p.stopPrice)}` : "—"}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* 4. Independent Causal Backtest + Standalone Paper Trades Journal */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4">
        {/* Backtest Panel */}
        <section className="xl:col-span-5 rounded-lg border border-rm-border bg-rm-surface p-4 space-y-3">
          <div className="flex items-center justify-between gap-2 pb-2 border-b border-rm-border/80">
            <h3 className="text-sm font-semibold text-rm-ink flex items-center gap-1.5">
              <BarChart2 className="h-4 w-4 text-rm-accent" />
              {isFa ? "خلاصه بکتست و R:R استراتژی FVG" : "FVG Backtest & R:R Snapshot"}
            </h3>
            <div className="flex items-center gap-2.5">
              <button
                type="button"
                onClick={() => setBacktestSeed((s) => s + 1)}
                className="text-[11px] font-medium text-rm-muted hover:text-rm-ink"
              >
                {isFa ? "بازمحاسبه" : "Re-run"}
              </button>
              <button
                type="button"
                onClick={() => setActiveSubView("backtest")}
                className="text-[11px] font-semibold text-rm-accent hover:underline"
              >
                {isFa ? "ماژول کامل بکتست →" : "Full Backtest →"}
              </button>
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs font-mono tabular-nums">
            <div className="rounded border border-rm-border bg-rm-header p-2">
              <div className="text-[10px] text-rm-muted font-sans">Win Rate</div>
              <div className="font-semibold text-rm-ink">{backtest.winRatePct.toFixed(1)}%</div>
            </div>
            <div className="rounded border border-rm-border bg-rm-header p-2">
              <div className="text-[10px] text-rm-muted font-sans">Net Return</div>
              <div className={`font-semibold ${backtest.netReturnPct >= 0 ? "text-rm-jade" : "text-rm-crimson"}`}>
                {backtest.netReturnPct >= 0 ? "+" : ""}{backtest.netReturnPct.toFixed(2)}%
              </div>
            </div>
            <div className="rounded border border-rm-border bg-rm-header p-2">
              <div className="text-[10px] text-rm-muted font-sans">Profit Factor</div>
              <div className="font-semibold text-rm-accent-hover">{backtest.profitFactor.toFixed(2)}x</div>
            </div>
            <div className="rounded border border-rm-border bg-rm-header p-2">
              <div className="text-[10px] text-rm-muted font-sans">Max DD</div>
              <div className="font-semibold text-rm-crimson-ink">-{backtest.maxDrawdownPct.toFixed(2)}%</div>
            </div>
          </div>

          {btCurvePath ? (
            <div dir="ltr" className="rounded border border-rm-border bg-rm-canvas p-2">
              <svg viewBox={`0 0 ${btCurvePath.W} ${btCurvePath.H}`} className="w-full h-24">
                <line
                  x1={0}
                  x2={btCurvePath.W}
                  y1={btCurvePath.baseY}
                  y2={btCurvePath.baseY}
                  stroke="var(--border-strong)"
                  strokeDasharray="3 3"
                  strokeWidth={1}
                />
                <path
                  d={btCurvePath.d}
                  fill="none"
                  stroke={backtest.netReturnPct >= 0 ? "var(--accent-jade)" : "var(--accent-crimson)"}
                  strokeWidth={2}
                />
              </svg>
            </div>
          ) : (
            <div className="text-xs text-rm-muted py-6 text-center">
              {isFa ? "داده کافی برای منحنی بکتست وجود ندارد." : "Insufficient closed bars for equity curve."}
            </div>
          )}

          <div className="text-[11px] text-rm-muted flex justify-between font-mono">
            <span>{backtest.tradesCount} trades ({backtest.winsCount}W / {backtest.lossesCount}L)</span>
            <span>{backtest.barsEvaluated} bars · adverse-first + 8bps/side</span>
          </div>
        </section>

        {/* Standalone Paper Trades Journal */}
        <section className="xl:col-span-7 rounded-lg border border-rm-border bg-rm-surface p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-rm-border/80">
            <div>
              <h3 className="text-sm font-semibold text-rm-ink">
                {isFa ? "ژورنال معاملات مجازی مستقل FVG" : "Standalone FVG Paper Trades"}
              </h3>
              <p dir="ltr" className="text-[11px] font-mono text-rm-muted">
                Open {paperSummary.openCount} · Closed {paperSummary.closedCount} · WR {paperSummary.winRatePct}% · Net{" "}
                <span className={paperSummary.netUsd >= 0 ? "text-rm-jade" : "text-rm-crimson"}>
                  {fmtUsd(paperSummary.netUsd)} ({paperSummary.netR >= 0 ? "+" : ""}{paperSummary.netR}R)
                </span>
              </p>
            </div>
            {paperTrades.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  setPaperTrades([]);
                  void clearFvgServerTrades()
                    .then((st) => {
                      setServerState(st);
                      setSyncBadge("synced");
                    })
                    .catch(() => setSyncBadge("local"));
                }}
                className="inline-flex items-center gap-1 rounded border border-rm-border px-2 py-1 text-[11px] text-rm-muted hover:text-rm-crimson"
              >
                <Trash2 className="h-3 w-3" />
                {isFa ? "پاک کردن" : "Clear"}
              </button>
            )}
          </div>

          <PaperJournalAnalyticsPanel
            trades={fromFvgPaperTrades(paperTrades)}
            lang={lang}
            compact
            testIdPrefix="fvg-paper-analytics"
          />

          <div className="overflow-x-auto max-h-56 overflow-y-auto">
            <table className="w-full text-[11px] font-mono tabular-nums border-collapse">
              <thead className="sticky top-0 bg-rm-surface border-b border-rm-border text-rm-muted font-sans">
                <tr>
                  <th className="py-1.5 text-start font-medium">{isFa ? "نماد" : "Symbol"}</th>
                  <th className="py-1.5 text-start font-medium">{isFa ? "جهت" : "Side"}</th>
                  <th className="py-1.5 text-end font-medium">Entry</th>
                  <th className="py-1.5 text-end font-medium">SL</th>
                  <th className="py-1.5 text-end font-medium">TP1 / TP2</th>
                  <th className="py-1.5 text-end font-medium">R</th>
                  <th className="py-1.5 text-end font-medium">{isFa ? "وضعیت" : "Status"}</th>
                  <th className="py-1.5 text-end font-medium" />
                </tr>
              </thead>
              <tbody className="divide-y divide-rm-border/50">
                {paperTrades.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="py-6 text-center text-rm-muted font-sans">
                      {isFa
                        ? "هنوز معامله‌ای ثبت نشده است. از طرح معامله بالا دکمه ثبت معامله مجازی را بزنید."
                        : "No standalone FVG trades logged yet. Click Open Paper Trade on any FVG plan above."}
                    </td>
                  </tr>
                ) : (
                  paperTrades.map((t) => {
                    const isOpen = t.status === "OPEN" || t.status === "HIT_TP1_OPEN";
                    const rVal = isOpen ? t.unrealizedR : (t.realizedR ?? 0);
                    const isEditing = editingNoteTradeId === t.id;
                    const hasNoteOrTags = Boolean(t.note || (t.tags && t.tags.length > 0));
                    return (
                      <React.Fragment key={t.id}>
                        <tr>
                          <td className="py-1.5 text-rm-ink font-semibold">
                            <div>
                              {t.symbol} <span className="text-rm-subtle font-normal">{t.timeframe}</span>
                            </div>
                            {hasNoteOrTags && !isEditing && (
                              <div className="flex flex-wrap gap-1 mt-0.5 font-sans">
                                {(t.tags ?? []).map((tag) => (
                                  <span
                                    key={tag}
                                    className="rounded bg-rm-accent/12 border border-rm-accent/30 px-1 py-0 text-[9px] font-mono text-rm-accent-hover"
                                  >
                                    {tag}
                                  </span>
                                ))}
                                {t.note && (
                                  <span className="text-[9.5px] text-rm-muted truncate max-w-[160px]" title={t.note}>
                                    {t.note}
                                  </span>
                                )}
                              </div>
                            )}
                          </td>
                          <td className={`py-1.5 font-semibold ${t.side === "LONG" ? "text-rm-jade" : "text-rm-crimson"}`}>
                            {t.side}
                          </td>
                          <td dir="ltr" className="py-1.5 text-end text-rm-ink">{fmtPrice(t.entryPrice)}</td>
                          <td dir="ltr" className="py-1.5 text-end text-rm-crimson-ink">{fmtPrice(t.stopPrice)}</td>
                          <td dir="ltr" className="py-1.5 text-end text-rm-jade-ink">
                            {fmtPrice(t.tp1Price)} / {fmtPrice(t.tp2Price)}
                          </td>
                          <td dir="ltr" className={`py-1.5 text-end font-semibold ${rVal >= 0 ? "text-rm-jade" : "text-rm-crimson"}`}>
                            {rVal >= 0 ? "+" : ""}{rVal.toFixed(2)}R
                          </td>
                          <td className="py-1.5 text-end text-rm-muted">{t.status}</td>
                          <td className="py-1.5 text-end whitespace-nowrap">
                            <div className="inline-flex items-center gap-2">
                              <button
                                type="button"
                                onClick={() => (isEditing ? setEditingNoteTradeId(null) : openNoteEditor(t))}
                                title={isFa ? "یادداشت و برچسب" : "Edit note & tags"}
                                data-testid={`fvg-note-btn-${t.id}`}
                                className={`hover:text-rm-accent ${hasNoteOrTags ? "text-rm-accent" : "text-rm-muted"}`}
                              >
                                <StickyNote className="h-3.5 w-3.5" />
                              </button>
                              {isOpen && (
                                <button
                                  type="button"
                                  onClick={() => handleCloseManual(t.id)}
                                  className="text-rm-amber-ink hover:underline"
                                >
                                  {isFa ? "بستن" : "Close"}
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                        {isEditing && (
                          <tr className="bg-rm-canvas/80">
                            <td colSpan={8} className="p-2.5 space-y-2 font-sans">
                              <div className="flex flex-wrap items-center gap-1.5">
                                {PRESET_FVG_TAGS.map((tag) => {
                                  const active = draftTags.includes(tag);
                                  return (
                                    <button
                                      key={tag}
                                      type="button"
                                      onClick={() => toggleDraftTag(tag)}
                                      className={`rounded border px-1.5 py-0.5 text-[10px] font-mono transition-colors ${
                                        active
                                          ? "border-rm-accent bg-rm-accent/20 text-rm-accent-hover font-semibold"
                                          : "border-rm-border bg-rm-surface text-rm-muted hover:text-rm-ink"
                                      }`}
                                    >
                                      {tag}
                                    </button>
                                  );
                                })}
                              </div>
                              <div className="flex flex-wrap items-center gap-2">
                                <input
                                  type="text"
                                  value={draftNote}
                                  maxLength={400}
                                  onChange={(e) => setDraftNote(e.target.value)}
                                  placeholder={
                                    isFa
                                      ? "یادداشت معامله (مثلاً: دلیل ورود، کیفیت جابه‌جایی...)"
                                      : "Trade note (setup quality, session context, lessons...)"
                                  }
                                  className="flex-1 min-w-[200px] rounded border border-rm-border bg-rm-surface px-2 py-1 text-[11px] text-rm-ink"
                                />
                                <button
                                  type="button"
                                  disabled={savingNote}
                                  onClick={() => void handleSaveTradeNotes(t.id)}
                                  className="rounded border border-rm-accent/50 bg-rm-accent/20 px-2.5 py-1 text-[11px] font-semibold text-rm-accent-hover hover:bg-rm-accent/30 disabled:opacity-50"
                                >
                                  {savingNote ? "..." : isFa ? "ذخیره" : "Save"}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setEditingNoteTradeId(null)}
                                  className="rounded border border-rm-border px-2 py-1 text-[11px] text-rm-muted hover:text-rm-ink"
                                >
                                  {isFa ? "انصراف" : "Cancel"}
                                </button>
                              </div>
                            </td>
                          </tr>
                        )}
                      </React.Fragment>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </section>
      </div>

      {/* Backtest recent trades tiny footer */}
      {backtest.trades.length > 0 && (
        <section className="rounded-lg border border-rm-border bg-rm-surface p-4 space-y-2">
          <h4 className="text-xs font-semibold text-rm-ink">
            {isFa ? "آخرین معاملات شبیه‌سازی‌شده بکتست FVG" : "Recent Standalone FVG Backtest Trades"}
          </h4>
          <div className="overflow-x-auto max-h-40 overflow-y-auto">
            <table className="w-full text-[11px] font-mono tabular-nums">
              <thead className="border-b border-rm-border text-rm-muted font-sans">
                <tr>
                  <th className="py-1 text-start">Time (UTC)</th>
                  <th className="py-1 text-start">Side</th>
                  <th className="py-1 text-end">Entry</th>
                  <th className="py-1 text-end">SL</th>
                  <th className="py-1 text-end">TP</th>
                  <th className="py-1 text-end">Exit</th>
                  <th className="py-1 text-end">Outcome</th>
                  <th className="py-1 text-end">R</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-rm-border/40">
                {backtest.trades.slice(0, 12).map((bt) => (
                  <tr key={bt.id}>
                    <td dir="ltr" className="py-1 text-rm-muted">{fmtBarTime(bt.entryTime)}</td>
                    <td className={`py-1 font-semibold ${bt.side === "LONG" ? "text-rm-jade" : "text-rm-crimson"}`}>
                      {bt.side}
                    </td>
                    <td dir="ltr" className="py-1 text-end text-rm-ink">{fmtPrice(bt.entryPrice)}</td>
                    <td dir="ltr" className="py-1 text-end text-rm-crimson-ink">{fmtPrice(bt.stopPrice)}</td>
                    <td dir="ltr" className="py-1 text-end text-rm-jade-ink">{fmtPrice(bt.takeProfitPrice)}</td>
                    <td dir="ltr" className="py-1 text-end text-rm-body">{fmtPrice(bt.exitPrice)}</td>
                    <td className="py-1 text-end text-rm-muted">{bt.outcome}</td>
                    <td dir="ltr" className={`py-1 text-end font-semibold ${bt.realizedR >= 0 ? "text-rm-jade" : "text-rm-crimson"}`}>
                      {bt.realizedR >= 0 ? "+" : ""}{bt.realizedR.toFixed(2)}R
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
      </>
      )}
    </div>
  );
};
