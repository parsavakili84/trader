import React, { useState, useMemo, useEffect, useCallback, useRef } from "react";
import {
  Layers,
  Play,
  Pause,
  Settings,
  RefreshCw,
  Copy,
  Check,
  TrendingUp,
  TrendingDown,
  Target,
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
  AlertTriangle,
  CheckCircle2,
  Clock,
} from "lucide-react";
import type { OhlcBar, Timeframe } from "../quant/types";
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
  buildMirzaTradePlan,
  loadMirzaBotConfig,
  loadMirzaPaperTrades,
  markToMarketMirzaTrades,
  runMirzaBotBacktest,
  sanitizeMirzaBotConfig,
  saveMirzaBotConfig,
  saveMirzaPaperTrades,
  scanMirzaOrderBlocks,
  type MirzaBotConfig,
  type MirzaEntryMode,
  type MirzaObZone,
  type MirzaPaperTrade,
  type MirzaSessionMode,
  type MirzaTpMode,
} from "../quant/mirzaBotStrategy";
import { assessTradingSession } from "../quant/smcPlaybook";
import { PaperJournalAnalyticsPanel } from "./PaperJournalAnalyticsPanel";
import { fromMirzaPaperTrades } from "../quant/paperPerformanceAnalytics";

export interface MirzaBotLiveSummary {
  enabled: boolean;
  autoPaperTrade: boolean;
  accountBalanceUsd: number;
  openCount: number;
  dailyPnlUsd: number;
  realizedPnlUsd: number;
  readySignalsCount: number;
  openTrades: MirzaPaperTrade[];
}

interface MirzaBotViewProps {
  symbol: string;
  timeframe: Timeframe;
  bars: OhlcBar[];
  availableSymbols: string[];
  onChangeSymbol: (symbol: string) => void;
  onChangeTimeframe: (tf: Timeframe) => void;
  onRefreshData: () => void;
  isRefreshing: boolean;
  onMirzaStateSync?: (summary: MirzaBotLiveSummary) => void;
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

function fmtBarUtc(rawTime: number): string {
  const ms = rawTime > 1e12 ? rawTime : rawTime * 1000;
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return "";
  const mm = String(d.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(d.getUTCDate()).padStart(2, "0");
  const hh = String(d.getUTCHours()).padStart(2, "0");
  const mi = String(d.getUTCMinutes()).padStart(2, "0");
  return `${mm}/${dd} ${hh}:${mi}`;
}

function sessionLabel(session: string, isFa: boolean): string {
  switch (session) {
    case "NY_LONDON_OVERLAP":
      return isFa ? "هم‌پوشانی لندن و نیویورک" : "London–NY Overlap";
    case "NEW_YORK":
      return isFa ? "نیویورک" : "New York";
    case "LONDON":
      return isFa ? "لندن" : "London";
    default:
      return isFa ? "آسیا (احتیاط)" : "Asia (Caution)";
  }
}

export const MirzaBotView: React.FC<MirzaBotViewProps> = ({
  symbol,
  timeframe,
  bars,
  availableSymbols,
  onChangeSymbol,
  onChangeTimeframe,
  onRefreshData,
  isRefreshing,
  onMirzaStateSync,
  lang,
}) => {
  const isFa = lang === "fa";
  const [config, setConfig] = useState<MirzaBotConfig>(() => loadMirzaBotConfig());
  const [paperTrades, setPaperTrades] = useState<MirzaPaperTrade[]>(() => loadMirzaPaperTrades());
  const [activeSubView, setActiveSubView] = useState<"live" | "backtest">("live");
  const [showSettings, setShowSettings] = useState(false);
  const [zoneFilter, setZoneFilter] = useState<"ACTIVE" | "READY" | "BULLISH" | "BEARISH" | "INVALIDATED">("ACTIVE");
  const [selectedZoneId, setSelectedZoneId] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [lastAutoZoneKey, setLastAutoZoneKey] = useState<string>("");
  const [editingNoteId, setEditingNoteId] = useState<string | null>(null);
  const [draftNote, setDraftNote] = useState("");

  // Chart overlay toggles
  const [showTradeBox, setShowTradeBox] = useState(true);
  const [showStructureLabels, setShowStructureLabels] = useState(true);
  const [showLiquidityGrabs, setShowLiquidityGrabs] = useState(true);

  // Chart zoom / pan / vertical scale / fullscreen
  const [chartVisibleBars, setChartVisibleBars] = useState<number>(64);
  const [panOffset, setPanOffset] = useState<number>(0);
  const [autoScale, setAutoScale] = useState<boolean>(true);
  const [yScale, setYScale] = useState<number>(1);
  const [yPanFrac, setYPanFrac] = useState<number>(0);
  const [fullscreen, setFullscreen] = useState<boolean>(false);
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const [hoverY, setHoverY] = useState<number | null>(null);
  const [hoverZone, setHoverZone] = useState<"plot" | "yaxis" | "none">("none");
  const [isDragging, setIsDragging] = useState<boolean>(false);

  const svgRef = useRef<SVGSVGElement | null>(null);
  const vpRef = useRef({
    visibleCount: 64,
    panOffset: 0,
    totalBars: bars.length,
    autoScale: true,
    yScale: 1,
    yPanFrac: 0,
  });
  const dragRef = useRef<{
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
  const pinchRef = useRef<{
    dist: number;
    visibleAtStart: number;
    panOffsetAtStart: number;
    anchorFraction: number;
  } | null>(null);

  useEffect(() => {
    vpRef.current = {
      visibleCount: chartVisibleBars,
      panOffset,
      totalBars: bars.length,
      autoScale,
      yScale,
      yPanFrac,
    };
  }, [chartVisibleBars, panOffset, bars.length, autoScale, yScale, yPanFrac]);

  useEffect(() => {
    setPanOffset(0);
    setAutoScale(true);
    setYScale(1);
    setYPanFrac(0);
    setHoverIdx(null);
    setHoverY(null);
    setSelectedZoneId(null);
  }, [symbol, timeframe]);

  useEffect(() => {
    if (!fullscreen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setFullscreen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [fullscreen]);

  // Persist config & paper trades
  useEffect(() => {
    saveMirzaBotConfig(config);
  }, [config]);

  useEffect(() => {
    saveMirzaPaperTrades(paperTrades);
  }, [paperTrades]);

  // Live mark-to-market on incoming candles
  useEffect(() => {
    if (bars.length === 0) return;
    setPaperTrades((prev) => markToMarketMirzaTrades(prev, bars, symbol));
  }, [bars, symbol]);

  // Non-passive native wheel listener for smooth cursor-anchored zoom & horizontal pan
  const hasBars = bars.length >= 5;
  useEffect(() => {
    const el = svgRef.current;
    if (!el || !hasBars) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const vp = vpRef.current;
      if (vp.totalBars <= 0) return;
      const isHorizontal = Math.abs(e.deltaX) > Math.abs(e.deltaY) || e.shiftKey;
      if (isHorizontal) {
        const delta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
        const step = Math.max(1, Math.round(vp.visibleCount * 0.08));
        const clamped = clampViewport(
          vp.visibleCount,
          vp.panOffset + (delta > 0 ? -step : step),
          vp.totalBars,
          MIN_VISIBLE_BARS
        );
        setPanOffset(clamped.panOffset);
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
      setPanOffset(next.panOffset);
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [hasBars, fullscreen, activeSubView]);

  const handleZoom = useCallback((factor: number) => {
    const vp = vpRef.current;
    if (vp.totalBars <= 0) return;
    const next = zoomViewportAtAnchor({
      visibleCount: vp.visibleCount,
      panOffset: vp.panOffset,
      totalBars: vp.totalBars,
      zoomFactor: factor,
      anchorFraction: 0.5,
      minBars: MIN_VISIBLE_BARS,
    });
    setChartVisibleBars(next.visibleCount);
    setPanOffset(next.panOffset);
  }, []);

  const handlePanStep = useCallback((direction: -1 | 1) => {
    const vp = vpRef.current;
    if (vp.totalBars <= 0) return;
    const step = Math.max(3, Math.round(vp.visibleCount * 0.22));
    const clamped = clampViewport(
      vp.visibleCount,
      vp.panOffset + (direction === -1 ? step : -step),
      vp.totalBars,
      MIN_VISIBLE_BARS
    );
    setPanOffset(clamped.panOffset);
  }, []);

  const handleResetAutoScale = useCallback(() => {
    setAutoScale(true);
    setYScale(1);
    setYPanFrac(0);
  }, []);

  const handleResetView = useCallback(() => {
    setChartVisibleBars(64);
    setPanOffset(0);
    setAutoScale(true);
    setYScale(1);
    setYPanFrac(0);
  }, []);

  const handlePresetBars = useCallback((count: number) => {
    const total = vpRef.current.totalBars;
    const target = total > 0 ? Math.min(total, count) : count;
    const clamped = clampViewport(target, 0, Math.max(total, target), MIN_VISIBLE_BARS);
    setChartVisibleBars(clamped.visibleCount);
    setPanOffset(0);
  }, []);

  const updateCfg = <K extends keyof MirzaBotConfig>(key: K, value: MirzaBotConfig[K]) => {
    setConfig((prev) => sanitizeMirzaBotConfig({ ...prev, [key]: value }));
  };

  // Core Mirza Order Block scanning
  const allZones = useMemo(() => scanMirzaOrderBlocks(bars, config), [bars, config]);
  const sessionInfo = useMemo(
    () => assessTradingSession(bars[bars.length - 1]?.time ?? Math.floor(Date.now() / 1000)),
    [bars]
  );

  const zoneStopCounts = useMemo(() => {
    const map = new Map<string, number>();
    for (const t of paperTrades) {
      if (t.status === "HIT_SL") {
        map.set(t.zoneId, (map.get(t.zoneId) ?? 0) + 1);
      }
    }
    return map;
  }, [paperTrades]);

  const activeZones = useMemo(
    () => allZones.filter((z) => z.lifecycle === "ACTIVE" || z.lifecycle === "READY"),
    [allZones]
  );
  const readyZones = useMemo(() => allZones.filter((z) => z.lifecycle === "READY"), [allZones]);

  const filteredZones = useMemo(() => {
    const ordered = [...allZones].reverse();
    if (zoneFilter === "READY") return ordered.filter((z) => z.lifecycle === "READY");
    if (zoneFilter === "BULLISH") {
      return ordered.filter((z) => z.direction === "BULLISH" && z.lifecycle !== "INVALIDATED");
    }
    if (zoneFilter === "BEARISH") {
      return ordered.filter((z) => z.direction === "BEARISH" && z.lifecycle !== "INVALIDATED");
    }
    if (zoneFilter === "INVALIDATED") return ordered.filter((z) => z.lifecycle === "INVALIDATED");
    return ordered.filter((z) => z.lifecycle === "READY" || z.lifecycle === "ACTIVE");
  }, [allZones, zoneFilter]);

  const selectedZone = useMemo<MirzaObZone | null>(() => {
    if (selectedZoneId) {
      const found = allZones.find((z) => z.id === selectedZoneId);
      if (found) return found;
    }
    if (readyZones.length > 0) return readyZones[readyZones.length - 1];
    if (activeZones.length > 0) return activeZones[activeZones.length - 1];
    return allZones.length > 0 ? allZones[allZones.length - 1] : null;
  }, [allZones, activeZones, readyZones, selectedZoneId]);

  const selectedPlan = useMemo(
    () =>
      selectedZone
        ? buildMirzaTradePlan(selectedZone, config, bars, zoneStopCounts.get(selectedZone.id) ?? 0)
        : null,
    [selectedZone, config, bars, zoneStopCounts]
  );

  // Liquidity grabs confluence analysis (shared with Overview & FVG charts)
  const lgAnalysis = useMemo(() => analyzeLiquidityGrabSetup(bars), [bars]);

  const positionBox = useMemo<ChartPositionBox | null>(() => {
    if (selectedPlan && selectedZone) {
      return buildChartPositionBox({
        id: `mirza-box-${selectedPlan.zoneId}`,
        side: selectedPlan.side,
        anchorIndex: selectedZone.confirmedIndex,
        entryPrice: selectedPlan.entryPrice,
        stopPrice: selectedPlan.stopPrice,
        tp1_5Override: selectedPlan.tp1_5Price,
        tp2Override: selectedPlan.tp2Price,
        sourceLabelFa: "باکس ورود میرزا و هدف tp1.5",
        sourceLabelEn: "Mirza OB Box & tp1.5",
      });
    }
    return lgAnalysis.setupBox;
  }, [selectedPlan, selectedZone, lgAnalysis.setupBox]);

  // Backtest report (runs lazily whenever bars or config changes)
  const backtest = useMemo(() => runMirzaBotBacktest(bars, config), [bars, config]);

  // Paper trade stats
  const tradeStats = useMemo(() => {
    const todayUtc = new Date().toISOString().slice(0, 10);
    const open = paperTrades.filter((t) => t.status === "OPEN" || t.status === "HIT_TP1_5");
    const closed = paperTrades.filter((t) => t.status === "HIT_SL" || t.status === "HIT_TP" || t.status === "CLOSED_MANUAL");
    const realizedPnlUsd = closed.reduce((s, t) => s + (t.realizedPnlUsd ?? 0), 0);
    const dailyRealized = closed
      .filter((t) => t.closedAtUtc && t.closedAtUtc.slice(0, 10) === todayUtc)
      .reduce((s, t) => s + (t.realizedPnlUsd ?? 0), 0);
    const openUnrealized = open.reduce((s, t) => s + t.unrealizedR * t.riskUsd, 0);
    return {
      openCount: open.length,
      closedCount: closed.length,
      openTrades: open,
      realizedPnlUsd: Number(realizedPnlUsd.toFixed(2)),
      dailyPnlUsd: Number((dailyRealized + openUnrealized).toFixed(2)),
    };
  }, [paperTrades]);

  // Sync live summary upward to Overview status strip
  useEffect(() => {
    onMirzaStateSync?.({
      enabled: config.enabled,
      autoPaperTrade: config.autoPaperTrade,
      accountBalanceUsd: config.accountBalanceUsd,
      openCount: tradeStats.openCount,
      dailyPnlUsd: tradeStats.dailyPnlUsd,
      realizedPnlUsd: tradeStats.realizedPnlUsd,
      readySignalsCount: readyZones.length,
      openTrades: tradeStats.openTrades,
    });
  }, [
    config.enabled,
    config.autoPaperTrade,
    config.accountBalanceUsd,
    tradeStats,
    readyZones.length,
    onMirzaStateSync,
  ]);

  const openPaperTrade = useCallback(
    (plan: typeof selectedPlan) => {
      if (!plan) return;
      const latestBar = bars[bars.length - 1];
      const openedAtTime = latestBar?.time ?? Math.floor(Date.now() / 1000);
      const newTrade: MirzaPaperTrade = {
        id: `mzt-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
        zoneId: plan.zoneId,
        symbol,
        timeframe,
        side: plan.side,
        mode: plan.mode,
        entryPrice: plan.entryPrice,
        stopPrice: plan.stopPrice,
        stage1StopLoss: plan.stage1StopLoss,
        stopAdjustedByHalfRule: plan.stopAdjustedByHalfRule,
        tp1_5Price: plan.tp1_5Price,
        tp2Price: plan.tp2Price,
        tp3Price: plan.tp3Price,
        targetPrice: plan.targetPrice,
        riskUsd: plan.riskUsd,
        units: plan.positionSizeUnits,
        openedAtTime,
        openedAtUtc: new Date(openedAtTime * 1000).toISOString(),
        status: "OPEN",
        closedAtUtc: null,
        exitPrice: null,
        realizedR: null,
        realizedPnlUsd: null,
        unrealizedR: 0,
        currentPrice: latestBar?.close ?? plan.entryPrice,
        session: plan.session.session,
      };
      setPaperTrades((prev) => [newTrade, ...prev]);
    },
    [bars, symbol, timeframe]
  );

  // Auto-open paper trade when enabled & new READY signal appears
  useEffect(() => {
    if (!config.enabled || !config.autoPaperTrade || !selectedPlan || !selectedPlan.isReadySignal) return;
    if (tradeStats.openCount >= config.maxConcurrentTrades) return;
    const autoKey = `${symbol}:${timeframe}:${selectedPlan.zoneId}`;
    if (lastAutoZoneKey === autoKey) return;
    const alreadyExists = paperTrades.some(
      (t) => t.zoneId === selectedPlan.zoneId && (t.status === "OPEN" || t.status === "HIT_TP1_5")
    );
    if (alreadyExists) return;
    setLastAutoZoneKey(autoKey);
    openPaperTrade(selectedPlan);
  }, [
    config.enabled,
    config.autoPaperTrade,
    config.maxConcurrentTrades,
    selectedPlan,
    tradeStats.openCount,
    symbol,
    timeframe,
    lastAutoZoneKey,
    paperTrades,
    openPaperTrade,
  ]);

  const closeTradeManually = (id: string) => {
    const latestPrice = bars[bars.length - 1]?.close;
    setPaperTrades((prev) =>
      prev.map((t) => {
        if (t.id !== id) return t;
        const exitPx = latestPrice ?? t.currentPrice ?? t.entryPrice;
        const sign = t.side === "LONG" ? 1 : -1;
        const riskDist = Math.max(1e-8, Math.abs(t.entryPrice - t.stopPrice));
        const realizedR = Number(((sign * (exitPx - t.entryPrice)) / riskDist).toFixed(2));
        return {
          ...t,
          status: "CLOSED_MANUAL",
          exitPrice: exitPx,
          realizedR,
          realizedPnlUsd: Number((realizedR * t.riskUsd).toFixed(2)),
          unrealizedR: realizedR,
          closedAtUtc: new Date().toISOString(),
        };
      })
    );
  };

  const deleteTrade = (id: string) => {
    setPaperTrades((prev) => prev.filter((t) => t.id !== id));
  };

  const saveTradeNote = (id: string) => {
    setPaperTrades((prev) =>
      prev.map((t) => (t.id === id ? { ...t, note: draftNote.trim() } : t))
    );
    setEditingNoteId(null);
    setDraftNote("");
  };

  const copyValue = (key: string, value: string) => {
    if (navigator.clipboard) {
      void navigator.clipboard.writeText(value);
    }
    setCopiedKey(key);
    window.setTimeout(() => setCopiedKey((k) => (k === key ? null : k)), 1400);
  };

  // Interactive SVG Chart Geometry
  const chartGeom = useMemo(() => {
    if (bars.length < 5) return null;
    const clamped = clampViewport(chartVisibleBars, panOffset, bars.length, MIN_VISIBLE_BARS);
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
        selectedPlan.stage1StopLoss,
        selectedPlan.tp1_5Price,
        selectedPlan.obTop,
        selectedPlan.obBottom
      );
    }
    if (positionBox && clamped.panOffset === 0) {
      extraLevels.push(positionBox.entryPrice, positionBox.stopPrice, positionBox.tp1_5Price);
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
      yScale: autoScale ? 1 : yScale,
      yPanFrac: autoScale ? 0 : yPanFrac,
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
      label: fmtBarUtc(viewBars[idx].time),
    }));

    const visibleZones = activeZones.filter(
      (z) => z.confirmedIndex >= startIdx - 12 && z.obIndex < endIdx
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
    };
  }, [
    bars,
    activeZones,
    selectedPlan,
    positionBox,
    lgAnalysis,
    chartVisibleBars,
    panOffset,
    autoScale,
    yScale,
    yPanFrac,
  ]);

  // Mini SVG Equity Curve for Backtest
  const btCurve = useMemo(() => {
    const pts = backtest.equityCurve;
    if (pts.length < 2) return null;
    const W = 520;
    const H = 120;
    const pad = 10;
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

  return (
    <div className="space-y-4" data-testid="mirza-bot-view">
      {/* Top Toolbar */}
      <section className="rounded-lg border border-rm-border bg-rm-surface p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-0.5">
            <div className="flex flex-wrap items-center gap-2">
              <Layers className="h-4 w-4 text-rm-amber shrink-0" />
              <h2 className="text-base font-semibold text-rm-ink">
                {isFa ? "ربات میرزا (1H Order Block)" : "Mirza Bot (1H Order Block)"}
              </h2>
            </div>
            <div className="flex flex-wrap items-center gap-2 text-xs text-rm-muted">
              <span>{config.enabled ? (isFa ? "فعال" : "Active") : (isFa ? "متوقف" : "Paused")}</span>
              <span aria-hidden="true">·</span>
              <span>{sessionLabel(sessionInfo.session, isFa)}</span>
              <span aria-hidden="true">·</span>
              <span className="font-mono tabular-nums">
                {readyZones.length} {isFa ? "ستاپ آماده" : "ready"}
              </span>
              <span aria-hidden="true">·</span>
              <span>{isFa ? "بدون وتوی سخت (هشدار نرم)" : "Advisory only (no hard veto)"}</span>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* Symbol selector */}
            <select
              value={symbol}
              onChange={(e) => onChangeSymbol(e.target.value)}
              aria-label={isFa ? "انتخاب نماد" : "Select symbol"}
              className="rounded-md border border-rm-border bg-rm-canvas px-2.5 py-1.5 text-xs font-mono text-rm-ink whitespace-nowrap"
            >
              {availableSymbols.map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </select>

            {/* Timeframe selector */}
            <select
              value={timeframe}
              onChange={(e) => onChangeTimeframe(e.target.value as Timeframe)}
              aria-label={isFa ? "تایم‌فریم" : "Timeframe"}
              className="rounded-md border border-rm-border bg-rm-canvas px-2 py-1.5 text-xs font-mono text-rm-ink whitespace-nowrap"
            >
              {(["15m", "1h", "4h"] as Timeframe[]).map((tf) => (
                <option key={tf} value={tf}>
                  {tf}
                </option>
              ))}
            </select>

            {/* Bot Enable/Pause */}
            <button
              type="button"
              onClick={() => updateCfg("enabled", !config.enabled)}
              className={`inline-flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-xs font-medium whitespace-nowrap transition-colors ${
                config.enabled
                  ? "border-rm-jade/50 bg-rm-jade/15 text-rm-jade hover:bg-rm-jade/25"
                  : "border-rm-border bg-rm-canvas text-rm-muted hover:text-rm-ink"
              }`}
            >
              {config.enabled ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
              {config.enabled ? (isFa ? "توقف" : "Pause") : (isFa ? "فعال‌سازی" : "Enable")}
            </button>

            {/* Auto Paper Toggle */}
            <button
              type="button"
              onClick={() => updateCfg("autoPaperTrade", !config.autoPaperTrade)}
              className={`inline-flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-xs font-medium whitespace-nowrap transition-colors ${
                config.autoPaperTrade
                  ? "border-rm-amber/60 bg-rm-amber/15 text-rm-amber-ink hover:bg-rm-amber/25"
                  : "border-rm-border bg-rm-canvas text-rm-muted hover:text-rm-ink"
              }`}
            >
              <Target className="h-3.5 w-3.5" />
              {config.autoPaperTrade
                ? isFa
                  ? "ورود خودکار روشن"
                  : "Auto Paper On"
                : isFa
                  ? "ورود خودکار خاموش"
                  : "Auto Paper Off"}
            </button>

            {/* Refresh */}
            <button
              type="button"
              onClick={onRefreshData}
              disabled={isRefreshing}
              className="inline-flex items-center justify-center rounded-md border border-rm-border bg-rm-canvas p-1.5 text-rm-muted hover:text-rm-ink disabled:opacity-50"
              title={isFa ? "بروزرسانی داده" : "Refresh bars"}
              aria-label={isFa ? "بروزرسانی داده" : "Refresh bars"}
            >
              <RefreshCw className={`h-3.5 w-3.5 ${isRefreshing ? "animate-spin" : ""}`} />
            </button>

            {/* Settings Toggle */}
            <button
              type="button"
              onClick={() => setShowSettings((v) => !v)}
              className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-xs font-medium whitespace-nowrap transition-colors ${
                showSettings
                  ? "border-rm-accent/60 bg-rm-accent/15 text-rm-accent-hover"
                  : "border-rm-border bg-rm-canvas text-rm-muted hover:text-rm-ink"
              }`}
            >
              <Settings className="h-3.5 w-3.5" />
              {isFa ? "تنظیمات" : "Settings"}
            </button>
          </div>
        </div>

        {/* Sub-tab switch + compact KPI line */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-rm-border/70 pt-3">
          <div className="flex items-center gap-1 rounded-md border border-rm-border bg-rm-canvas p-0.5">
            <button
              type="button"
              onClick={() => setActiveSubView("live")}
              className={`rounded px-3 py-1 text-xs font-medium whitespace-nowrap transition-colors ${
                activeSubView === "live"
                  ? "bg-rm-surface text-rm-ink shadow-sm"
                  : "text-rm-muted hover:text-rm-ink"
              }`}
            >
              {isFa ? "نمای زنده و نمودار" : "Live Chart & Signals"}
            </button>
            <button
              type="button"
              onClick={() => setActiveSubView("backtest")}
              className={`inline-flex items-center gap-1.5 rounded px-3 py-1 text-xs font-medium whitespace-nowrap transition-colors ${
                activeSubView === "backtest"
                  ? "bg-rm-surface text-rm-ink shadow-sm"
                  : "text-rm-muted hover:text-rm-ink"
              }`}
            >
              <BarChart2 className="h-3.5 w-3.5" />
              {isFa ? "بک‌تست" : "Backtest"}
            </button>
          </div>

          <div dir="ltr" className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs font-mono tabular-nums text-rm-muted">
            <span>
              WR <strong className="text-rm-ink">{backtest.winRatePct}%</strong>
            </span>
            <span aria-hidden="true">·</span>
            <span>
              PF <strong className="text-rm-ink">{backtest.profitFactor}</strong>
            </span>
            <span aria-hidden="true">·</span>
            <span>
              Exp <strong className={backtest.expectancyR >= 0 ? "text-rm-jade" : "text-rm-crimson"}>{backtest.expectancyR >= 0 ? "+" : ""}{backtest.expectancyR}R</strong>
            </span>
            <span aria-hidden="true">·</span>
            <span>
              Open <strong className="text-rm-ink">{tradeStats.openCount}</strong>
            </span>
            <span aria-hidden="true">·</span>
            <span>
              PnL <strong className={tradeStats.realizedPnlUsd >= 0 ? "text-rm-jade" : "text-rm-crimson"}>{fmtUsd(tradeStats.realizedPnlUsd)}</strong>
            </span>
          </div>
        </div>

        {/* Collapsible Settings Drawer */}
        {showSettings && (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 border-t border-rm-border/70 pt-3 text-xs">
            <label className="space-y-1">
              <span className="text-rm-muted block">{isFa ? "موجودی حساب ($)" : "Account Balance ($)"}</span>
              <input
                type="number"
                min={100}
                step={500}
                value={config.accountBalanceUsd}
                onChange={(e) => updateCfg("accountBalanceUsd", Number(e.target.value))}
                className="w-full rounded border border-rm-border bg-rm-canvas px-2.5 py-1.5 font-mono tabular-nums text-rm-ink"
              />
            </label>
            <label className="space-y-1">
              <span className="text-rm-muted block">{isFa ? "ریسک هر معامله (٪)" : "Risk / Trade (%)"}</span>
              <input
                type="number"
                min={0.1}
                max={10}
                step={0.1}
                value={config.riskPerTradePct}
                onChange={(e) => updateCfg("riskPerTradePct", Number(e.target.value))}
                className="w-full rounded border border-rm-border bg-rm-canvas px-2.5 py-1.5 font-mono tabular-nums text-rm-ink"
              />
            </label>
            <label className="space-y-1">
              <span className="text-rm-muted block">{isFa ? "نقطه ورود" : "Entry Mode"}</span>
              <select
                value={config.entryMode}
                onChange={(e) => updateCfg("entryMode", e.target.value as MirzaEntryMode)}
                className="w-full rounded border border-rm-border bg-rm-canvas px-2.5 py-1.5 text-rm-ink"
              >
                <option value="OB_EDGE">{isFa ? "لبه اوردربلاک (پیشنهادی)" : "OB Edge (Standard)"}</option>
                <option value="OB_MID">{isFa ? "میانه اوردربلاک (50%)" : "OB Midpoint (50%)"}</option>
              </select>
            </label>
            <label className="space-y-1">
              <span className="text-rm-muted block">{isFa ? "هدف سود پیش‌فرض" : "Default Take-Profit"}</span>
              <select
                value={config.tpMode}
                onChange={(e) => updateCfg("tpMode", e.target.value as MirzaTpMode)}
                className="w-full rounded border border-rm-border bg-rm-canvas px-2.5 py-1.5 text-rm-ink"
              >
                <option value="TP_1_5R">tp1.5 (1.5R)</option>
                <option value="TP_2R">TP 2.0R</option>
                <option value="TP_3R">TP 3.0R</option>
              </select>
            </label>
            <label className="space-y-1">
              <span className="text-rm-muted block">{isFa ? "هشدار سشن معاملاتی" : "Session Advisory"}</span>
              <select
                value={config.sessionFilter}
                onChange={(e) => updateCfg("sessionFilter", e.target.value as MirzaSessionMode)}
                className="w-full rounded border border-rm-border bg-rm-canvas px-2.5 py-1.5 text-rm-ink"
              >
                <option value="ALL">{isFa ? "همه سشن‌ها (با هشدار آسیا)" : "All Sessions (Asia warn)"}</option>
                <option value="LONDON_NY">{isFa ? "اولویت لندن و نیویورک" : "London & NY advisory"}</option>
                <option value="PRIORITY_1_ONLY">{isFa ? "هم‌پوشانی لندن-نیویورک" : "Overlap priority advisory"}</option>
              </select>
            </label>
            <label className="space-y-1">
              <span className="text-rm-muted block">{isFa ? "سقف استاپ در هر ناحیه" : "Max Stops / OB Zone"}</span>
              <input
                type="number"
                min={1}
                max={5}
                value={config.maxStopsPerZone}
                onChange={(e) => updateCfg("maxStopsPerZone", Number(e.target.value))}
                className="w-full rounded border border-rm-border bg-rm-canvas px-2.5 py-1.5 font-mono tabular-nums text-rm-ink"
              />
            </label>
            <label className="flex items-center gap-2 pt-5 cursor-pointer">
              <input
                type="checkbox"
                checked={config.useHalfRuleStop}
                onChange={(e) => updateCfg("useHalfRuleStop", e.target.checked)}
                className="accent-rm-accent"
              />
              <span className="text-rm-body">
                {isFa ? "قانون نصف فاصله استاپ (→ C)" : "Half-Rule Safe SL (→ C)"}
              </span>
            </label>
            <label className="flex items-center gap-2 pt-5 cursor-pointer">
              <input
                type="checkbox"
                checked={config.useGannBoxFilter}
                onChange={(e) => updateCfg("useGannBoxFilter", e.target.checked)}
                className="accent-rm-accent"
              />
              <span className="text-rm-body">
                {isFa ? "فیلتر Gann Box (۰–۱.۵)" : "Gann Box 0–1.5x Filter"}
              </span>
            </label>
          </div>
        )}
      </section>

      {activeSubView === "live" && (
        <>
          {/* Main Split: Plan & Checklist (left) + Interactive Chart (right) */}
          <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-stretch">
            {/* Left Panel: Active Mirza Plan + 4-Step Checklist + OB List */}
            <section className="xl:col-span-5 rounded-lg border border-rm-border bg-rm-surface p-4 flex flex-col space-y-3.5">
              <div className="flex items-center justify-between gap-2 border-b border-rm-border/80 pb-2.5">
                <h3 className="text-sm font-semibold text-rm-ink">
                  {isFa ? "برنامه معامله و چک‌لیست ۴ مرحله‌ای" : "Mirza Trade Plan & 4-Step Checklist"}
                </h3>
                {selectedPlan && (
                  <span
                    className={`inline-flex items-center gap-1 text-xs font-semibold font-mono ${
                      selectedPlan.side === "LONG" ? "text-rm-jade" : "text-rm-crimson"
                    }`}
                  >
                    {selectedPlan.side === "LONG" ? (
                      <TrendingUp className="h-3.5 w-3.5" />
                    ) : (
                      <TrendingDown className="h-3.5 w-3.5" />
                    )}
                    {selectedPlan.side}
                  </span>
                )}
              </div>

              {!selectedPlan ? (
                <div className="flex-1 flex items-center justify-center min-h-[160px] text-xs text-rm-muted border border-dashed border-rm-border rounded-md p-4 text-center">
                  {isFa
                    ? "در این بازه هنوز اوردربلاک فعالی شناسایی نشده است. روی نماد یا تایم‌فریم دیگر بررسی کنید."
                    : "No active Mirza Order Block detected in the current bar window yet."}
                </div>
              ) : (
                <>
                  {/* Mode & Key Metadata */}
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-rm-muted">
                    <span className="font-medium text-rm-ink">
                      {selectedPlan.mode === "X_CHOCH_SWEEP"
                        ? isFa
                          ? "سوئیپ X-CHoCH (بی‌نیاز از IDM)"
                          : "X-CHoCH Wick Sweep"
                        : isFa
                          ? "ساختار استاندارد CHoCH + IDM"
                          : "Standard CHoCH + IDM"}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono tabular-nums">{selectedPlan.checksPassed}/4</span>
                    <span aria-hidden="true">·</span>
                    <span className={selectedPlan.isReadySignal ? "text-rm-jade font-medium" : "text-rm-amber-ink"}>
                      {selectedPlan.isReadySignal
                        ? isFa
                          ? "آماده ورود"
                          : "Ready"
                        : isFa
                          ? "در حال تشکیل"
                          : "Forming"}
                    </span>
                  </div>

                  {/* Exact Price Coordinates Table */}
                  <div dir="ltr" className="divide-y divide-rm-border/70 border-y border-rm-border/70 text-xs font-mono tabular-nums">
                    {[
                      { key: "entry", label: isFa ? "ورود" : "Entry", val: selectedPlan.entryPrice, cls: "text-rm-accent-hover font-semibold" },
                      {
                        key: "sl",
                        label: selectedPlan.stopAdjustedByHalfRule ? "SL (Half→C)" : "SL (Stage 1)",
                        val: selectedPlan.stopPrice,
                        cls: "text-rm-crimson font-semibold",
                      },
                      { key: "tp15", label: "tp1.5 (1.5R)", val: selectedPlan.tp1_5Price, cls: "text-rm-jade font-semibold" },
                      { key: "tp2", label: "TP 2.0R", val: selectedPlan.tp2Price, cls: "text-rm-jade" },
                      { key: "tp3", label: "TP 3.0R", val: selectedPlan.tp3Price, cls: "text-rm-jade" },
                    ].map((row) => (
                      <div key={row.key} className="flex items-center justify-between py-1.5">
                        <span className="text-rm-muted font-sans">{row.label}</span>
                        <div className="flex items-center gap-2">
                          <span className={row.cls}>{fmtPrice(row.val)}</span>
                          <button
                            type="button"
                            onClick={() => copyValue(row.key, String(row.val))}
                            className="rounded p-0.5 text-rm-subtle hover:text-rm-ink"
                            title={isFa ? "کپی" : "Copy"}
                            aria-label={`Copy ${row.label}`}
                          >
                            {copiedKey === row.key ? (
                              <Check className="h-3 w-3 text-rm-jade" />
                            ) : (
                              <Copy className="h-3 w-3" />
                            )}
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>

                  {/* Risk & Sizing Line */}
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono tabular-nums text-rm-muted">
                    <span>
                      Risk: <strong className="text-rm-ink">{fmtUsd(selectedPlan.riskUsd)}</strong> ({selectedPlan.riskPct.toFixed(2)}%)
                    </span>
                    <span>
                      Size: <strong className="text-rm-ink">{selectedPlan.positionSizeUnits.toFixed(3)}</strong> u
                    </span>
                  </div>

                  {/* 4-Step Mirza SMC Checklist */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 text-[11px]">
                    {selectedPlan.checklistSteps.map((st) => (
                      <div
                        key={st.id}
                        className={`flex items-start gap-1.5 rounded border px-2 py-1.5 ${
                          st.passed
                            ? "border-rm-jade/35 bg-rm-jade/10 text-rm-ink"
                            : "border-rm-border/70 bg-rm-canvas text-rm-muted"
                        }`}
                      >
                        {st.passed ? (
                          <CheckCircle2 className="h-3.5 w-3.5 mt-0.5 shrink-0 text-rm-jade" />
                        ) : (
                          <Clock className="h-3.5 w-3.5 mt-0.5 shrink-0 text-rm-subtle" />
                        )}
                        <span className="leading-snug">{isFa ? st.labelFa : st.labelEn}</span>
                      </div>
                    ))}
                  </div>

                  {/* Non-blocking Advisory Warnings */}
                  {(isFa ? selectedPlan.warningsFa : selectedPlan.warningsEn).length > 0 && (
                    <div className="space-y-1 rounded border border-rm-amber/40 bg-rm-amber/10 px-2.5 py-2 text-[11px] text-rm-amber-ink">
                      {(isFa ? selectedPlan.warningsFa : selectedPlan.warningsEn).map((w, idx) => (
                        <div key={idx} className="flex items-start gap-1.5">
                          <AlertTriangle className="h-3.5 w-3.5 mt-0.5 shrink-0" />
                          <span>{w}</span>
                        </div>
                      ))}
                    </div>
                  )}

                  {/* Primary Action: Open Paper Trade */}
                  <button
                    type="button"
                    data-testid="mirza-open-paper-trade-btn"
                    onClick={() => openPaperTrade(selectedPlan)}
                    className={`w-full inline-flex items-center justify-center gap-1.5 rounded-md px-3 py-2 text-xs font-semibold transition-opacity hover:opacity-90 ${
                      selectedPlan.side === "LONG"
                        ? "bg-rm-jade text-rm-accent-contrast"
                        : "bg-rm-crimson text-white"
                    }`}
                  >
                    <Plus className="h-3.5 w-3.5" />
                    {isFa
                      ? `ثبت معامله مجازی ${selectedPlan.side === "LONG" ? "خرید" : "فروش"} (${fmtPrice(selectedPlan.entryPrice)})`
                      : `Open Mirza ${selectedPlan.side} Paper Trade @ ${fmtPrice(selectedPlan.entryPrice)}`}
                  </button>
                </>
              )}

              {/* Zone Filter & Selector List */}
              <div className="pt-2 border-t border-rm-border/70 space-y-2 flex-1 flex flex-col">
                <div className="flex flex-wrap items-center gap-1 text-[10.5px]">
                  {(
                    [
                      { id: "ACTIVE", fa: "فعال", en: "Active" },
                      { id: "READY", fa: "آماده", en: "Ready" },
                      { id: "BULLISH", fa: "صعودی", en: "Bull" },
                      { id: "BEARISH", fa: "نزولی", en: "Bear" },
                      { id: "INVALIDATED", fa: "ابطال", en: "Invalid" },
                    ] as const
                  ).map((f) => (
                    <button
                      key={f.id}
                      type="button"
                      onClick={() => setZoneFilter(f.id)}
                      className={`rounded px-2 py-0.5 font-medium whitespace-nowrap transition-colors ${
                        zoneFilter === f.id
                          ? "bg-rm-accent/20 text-rm-accent-hover"
                          : "text-rm-subtle hover:text-rm-ink"
                      }`}
                    >
                      {isFa ? f.fa : f.en}
                    </button>
                  ))}
                </div>

                <div className="max-h-[168px] overflow-y-auto divide-y divide-rm-border/60 rounded border border-rm-border/70 bg-rm-canvas/40">
                  {filteredZones.length === 0 ? (
                    <div className="px-3 py-3 text-[11px] text-rm-subtle text-center">
                      {isFa ? "ناحیه‌ای با این فیلتر وجود ندارد." : "No Order Blocks match this filter."}
                    </div>
                  ) : (
                    filteredZones.slice(0, 10).map((z) => {
                      const isSel = selectedZone?.id === z.id;
                      const isBull = z.direction === "BULLISH";
                      return (
                        <button
                          key={z.id}
                          type="button"
                          onClick={() => setSelectedZoneId(z.id)}
                          className={`w-full px-2.5 py-2 text-start flex items-center justify-between gap-2 text-[11px] transition-colors ${
                            isSel ? "bg-rm-accent/12" : "hover:bg-rm-surface/70"
                          }`}
                        >
                          <div className="min-w-0">
                            <span className={`font-semibold ${isBull ? "text-rm-jade" : "text-rm-crimson"}`}>
                              {isBull ? (isFa ? "صعودی" : "BULL") : (isFa ? "نزولی" : "BEAR")}
                            </span>
                            <span className="text-rm-subtle mx-1.5">·</span>
                            <span dir="ltr" className="font-mono tabular-nums text-rm-ink">
                              {fmtPrice(z.bottom)}–{fmtPrice(z.top)}
                            </span>
                          </div>
                          <div className="flex items-center gap-1.5 shrink-0 font-mono tabular-nums text-[10px] text-rm-muted">
                            <span>{z.checksPassed}/4</span>
                            {z.gannExtended && <span className="text-rm-amber-ink">Gann</span>}
                          </div>
                        </button>
                      );
                    })
                  )}
                </div>
              </div>
            </section>

            {/* Right Panel: Interactive Mirza OB SVG Chart */}
            <section
              className={
                fullscreen
                  ? "fixed inset-0 z-50 flex flex-col space-y-2.5 bg-rm-surface p-4 overflow-y-auto"
                  : "xl:col-span-7 rounded-lg border border-rm-border bg-rm-surface p-4 flex flex-col space-y-2.5"
              }
            >
              <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-rm-border/80">
                <h3 className="text-sm font-semibold text-rm-ink">
                  {isFa
                    ? "نمودار اوردربلاک میرزا، باکس ورود/خروج (tp1.5) و CHoCH/IDM"
                    : "Mirza OB Chart, Position Box (tp1.5) & CHoCH/IDM"}
                </h3>
                <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-rm-muted">
                  <button
                    type="button"
                    onClick={() => setShowTradeBox((v) => !v)}
                    className={`rounded border px-2 py-0.5 text-[10.5px] font-medium whitespace-nowrap transition-colors ${
                      showTradeBox
                        ? "border-rm-accent/60 bg-rm-accent/15 text-rm-accent-hover"
                        : "border-rm-border bg-rm-canvas text-rm-subtle hover:text-rm-ink"
                    }`}
                  >
                    {isFa ? "باکس و tp1.5" : "Box & tp1.5"}
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowStructureLabels((v) => !v)}
                    className={`rounded border px-2 py-0.5 text-[10.5px] font-medium whitespace-nowrap transition-colors ${
                      showStructureLabels
                        ? "border-rm-accent/60 bg-rm-accent/15 text-rm-accent-hover"
                        : "border-rm-border bg-rm-canvas text-rm-subtle hover:text-rm-ink"
                    }`}
                  >
                    {isFa ? "CHoCH / IDM" : "CHoCH / IDM"}
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowLiquidityGrabs((v) => !v)}
                    className={`rounded border px-2 py-0.5 text-[10.5px] font-medium whitespace-nowrap transition-colors ${
                      showLiquidityGrabs
                        ? "border-rm-accent/60 bg-rm-accent/15 text-rm-accent-hover"
                        : "border-rm-border bg-rm-canvas text-rm-subtle hover:text-rm-ink"
                    }`}
                  >
                    {isFa ? "گرب سقف و کف" : "Grabs"}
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
                          onClick={() => handlePresetBars(preset.count)}
                          className={`rounded px-1.5 py-0.5 whitespace-nowrap transition-colors ${
                            isActive
                              ? "bg-rm-accent/20 text-rm-accent-hover font-semibold"
                              : "text-rm-subtle hover:text-rm-ink"
                          }`}
                        >
                          {preset.label}
                        </button>
                      );
                    })}
                  </div>
                  <div className="flex items-center gap-0.5 rounded border border-rm-border bg-rm-canvas p-0.5">
                    <button
                      type="button"
                      onClick={() => handleZoom(0.75)}
                      className="rounded p-1 text-rm-subtle hover:bg-rm-surface hover:text-rm-ink"
                      title={isFa ? "بزرگ‌نمایی" : "Zoom In"}
                      aria-label={isFa ? "بزرگ‌نمایی" : "Zoom In"}
                    >
                      <ZoomIn className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => handleZoom(1.33)}
                      className="rounded p-1 text-rm-subtle hover:bg-rm-surface hover:text-rm-ink"
                      title={isFa ? "کوچک‌نمایی" : "Zoom Out"}
                      aria-label={isFa ? "کوچک‌نمایی" : "Zoom Out"}
                    >
                      <ZoomOut className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={handleResetAutoScale}
                      className={`rounded px-1.5 py-0.5 text-[10px] font-mono tabular-nums whitespace-nowrap ${
                        autoScale
                          ? "bg-rm-accent/15 text-rm-accent-hover font-semibold"
                          : "text-rm-amber-ink hover:bg-rm-surface"
                      }`}
                    >
                      {autoScale ? "Auto" : `${yScale.toFixed(1)}x`}
                    </button>
                    <button
                      type="button"
                      onClick={() => setFullscreen((v) => !v)}
                      className="rounded p-1 text-rm-subtle hover:bg-rm-surface hover:text-rm-ink"
                      title={fullscreen ? (isFa ? "خروج از تمام‌صفحه" : "Exit Fullscreen") : (isFa ? "تمام‌صفحه" : "Fullscreen")}
                      aria-label={fullscreen ? "Exit Fullscreen" : "Fullscreen"}
                    >
                      {fullscreen ? <Minimize2 className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />}
                    </button>
                  </div>
                </div>
              </div>

              {!chartGeom ? (
                <div className="flex-1 flex items-center justify-center min-h-[300px] text-xs text-rm-muted border border-dashed border-rm-border rounded-md">
                  {isFa ? "در انتظار بارگذاری کندل‌های بازار..." : "Waiting for closed market bars..."}
                </div>
              ) : (() => {
                const inspectedIdx =
                  hoverIdx !== null && hoverIdx >= 0 && hoverIdx < chartGeom.viewBars.length
                    ? hoverIdx
                    : chartGeom.viewBars.length - 1;
                const bar = chartGeom.viewBars[inspectedIdx];
                const barUp = bar.close >= bar.open;
                const barPct = bar.open > 0 ? ((bar.close - bar.open) / bar.open) * 100 : 0;
                const hoverClampedY =
                  hoverY !== null
                    ? Math.max(chartGeom.padT, Math.min(chartGeom.H - chartGeom.padB, hoverY))
                    : null;
                const hoverPrice = hoverClampedY !== null ? chartGeom.priceOfY(hoverClampedY) : null;
                const hoverX =
                  hoverIdx !== null && hoverIdx >= 0 && hoverIdx < chartGeom.viewBars.length
                    ? chartGeom.xOf(hoverIdx)
                    : null;
                const liveYInPlot =
                  chartGeom.liveY >= chartGeom.padT && chartGeom.liveY <= chartGeom.H - chartGeom.padB;
                const cursorClass = isDragging
                  ? hoverZone === "yaxis"
                    ? "cursor-ns-resize"
                    : "cursor-grabbing"
                  : hoverZone === "yaxis"
                    ? "cursor-ns-resize"
                    : "cursor-crosshair";

                return (
                  <div dir="ltr" className={`w-full flex flex-col space-y-1.5 ${fullscreen ? "flex-1 min-h-0" : ""}`}>
                    {/* OHLC Bar */}
                    <div className="flex flex-wrap items-center justify-between gap-2 rounded border border-rm-border/70 bg-rm-canvas/70 px-2.5 py-1 text-[10.5px] font-mono tabular-nums">
                      <div className="flex flex-wrap items-center gap-x-3">
                        <span className="text-rm-subtle">O <span className="text-rm-ink">{fmtPrice(bar.open)}</span></span>
                        <span className="text-rm-subtle">H <span className="text-rm-ink">{fmtPrice(bar.high)}</span></span>
                        <span className="text-rm-subtle">L <span className="text-rm-ink">{fmtPrice(bar.low)}</span></span>
                        <span className="text-rm-subtle">C <span className={barUp ? "text-rm-jade" : "text-rm-crimson"}>{fmtPrice(bar.close)}</span></span>
                        <span className={barPct >= 0 ? "text-rm-jade" : "text-rm-crimson"}>
                          ({barPct >= 0 ? "+" : ""}{barPct.toFixed(2)}%)
                        </span>
                      </div>
                      <span className="text-rm-subtle text-[10px]">
                        {chartGeom.visibleCount}/{bars.length}
                        {chartGeom.panOffset > 0 ? ` · -${chartGeom.panOffset}` : ""} · {fmtBarUtc(bar.time)} UTC
                      </span>
                    </div>

                    <div className={`relative w-full overflow-hidden rounded border border-rm-border/40 bg-rm-canvas/30 ${fullscreen ? "flex-1 min-h-[380px]" : ""}`}>
                      <svg
                        ref={svgRef}
                        viewBox={`0 0 ${chartGeom.W} ${chartGeom.H}`}
                        preserveAspectRatio={fullscreen ? "xMidYMid meet" : undefined}
                        className={`w-full ${fullscreen ? "h-full min-h-[420px]" : "h-[380px]"} ${cursorClass} select-none touch-none`}
                        role="img"
                        aria-label="Mirza 1H Order Block candlestick chart"
                        onMouseDown={(e) => {
                          if (e.button !== 0) return;
                          const rect = e.currentTarget.getBoundingClientRect();
                          if (rect.width <= 0 || rect.height <= 0) return;
                          const svgX = ((e.clientX - rect.left) / rect.width) * chartGeom.W;
                          const isYAxis = svgX >= chartGeom.W - chartGeom.padR;
                          const vp = vpRef.current;
                          dragRef.current = {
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
                          setHoverZone(isYAxis ? "yaxis" : "plot");
                          setIsDragging(true);
                        }}
                        onMouseMove={(e) => {
                          const rect = e.currentTarget.getBoundingClientRect();
                          if (rect.width <= 0 || rect.height <= 0) return;
                          const drag = dragRef.current;
                          if (drag) {
                            const dx = e.clientX - drag.startX;
                            const dy = e.clientY - drag.startY;
                            if (Math.abs(dx) > 2 || Math.abs(dy) > 2) drag.moved = true;
                            if (drag.mode === "yaxis") {
                              setAutoScale(false);
                              setYScale(Math.max(0.35, Math.min(3.5, drag.startYScale * Math.exp(dy * 0.008))));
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
                            setPanOffset(clamped.panOffset);
                            if (!vpRef.current.autoScale && drag.plotHeightPx > 0) {
                              setYPanFrac(Math.max(-1.5, Math.min(1.5, drag.startYPanFrac + dy / drag.plotHeightPx)));
                            }
                            return;
                          }
                          const svgX = ((e.clientX - rect.left) / rect.width) * chartGeom.W;
                          const svgY = ((e.clientY - rect.top) / rect.height) * chartGeom.H;
                          if (svgX >= chartGeom.W - chartGeom.padR) {
                            setHoverZone("yaxis");
                            setHoverIdx(null);
                            setHoverY(null);
                            return;
                          }
                          setHoverZone("plot");
                          const idx = Math.floor(((svgX - chartGeom.padL) / Math.max(1, chartGeom.innerW)) * chartGeom.viewBars.length);
                          if (idx >= 0 && idx < chartGeom.viewBars.length) {
                            setHoverIdx(idx);
                            setHoverY(svgY);
                          } else {
                            setHoverIdx(null);
                            setHoverY(null);
                          }
                        }}
                        onMouseUp={() => {
                          dragRef.current = null;
                          setIsDragging(false);
                        }}
                        onMouseLeave={() => {
                          dragRef.current = null;
                          setIsDragging(false);
                          setHoverZone("none");
                          setHoverIdx(null);
                          setHoverY(null);
                        }}
                        onDoubleClick={(e) => {
                          const rect = e.currentTarget.getBoundingClientRect();
                          if (rect.width <= 0) return;
                          const svgX = ((e.clientX - rect.left) / rect.width) * chartGeom.W;
                          if (svgX >= chartGeom.W - chartGeom.padR) handleResetAutoScale();
                          else handleResetView();
                        }}
                        onTouchStart={(e) => {
                          const rect = e.currentTarget.getBoundingClientRect();
                          if (rect.width <= 0 || rect.height <= 0) return;
                          const vp = vpRef.current;
                          if (e.touches.length === 2) {
                            dragRef.current = null;
                            const t0 = e.touches[0];
                            const t1 = e.touches[1];
                            const dist = Math.hypot(t1.clientX - t0.clientX, t1.clientY - t0.clientY);
                            const midX = (t0.clientX + t1.clientX) / 2;
                            const svgX = ((midX - rect.left) / rect.width) * chartGeom.W;
                            pinchRef.current = {
                              dist: Math.max(10, dist),
                              visibleAtStart: chartGeom.visibleCount,
                              panOffsetAtStart: vp.panOffset,
                              anchorFraction: Math.max(0, Math.min(1, (svgX - chartGeom.padL) / Math.max(1, chartGeom.innerW))),
                            };
                            return;
                          }
                          if (e.touches.length === 1) {
                            const t = e.touches[0];
                            const svgX = ((t.clientX - rect.left) / rect.width) * chartGeom.W;
                            pinchRef.current = null;
                            dragRef.current = {
                              mode: svgX >= chartGeom.W - chartGeom.padR ? "yaxis" : "pan",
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
                          if (e.touches.length === 2 && pinchRef.current) {
                            const t0 = e.touches[0];
                            const t1 = e.touches[1];
                            const dist = Math.max(10, Math.hypot(t1.clientX - t0.clientX, t1.clientY - t0.clientY));
                            const p = pinchRef.current;
                            const next = zoomViewportAtAnchor({
                              visibleCount: p.visibleAtStart,
                              panOffset: p.panOffsetAtStart,
                              totalBars: bars.length,
                              zoomFactor: p.dist / dist,
                              anchorFraction: p.anchorFraction,
                              minBars: MIN_VISIBLE_BARS,
                            });
                            setChartVisibleBars(next.visibleCount);
                            setPanOffset(next.panOffset);
                            return;
                          }
                          if (e.touches.length === 1 && dragRef.current) {
                            const t = e.touches[0];
                            const drag = dragRef.current;
                            const dx = t.clientX - drag.startX;
                            const dy = t.clientY - drag.startY;
                            if (drag.mode === "yaxis") {
                              setAutoScale(false);
                              setYScale(Math.max(0.35, Math.min(3.5, drag.startYScale * Math.exp(dy * 0.008))));
                              return;
                            }
                            const pxPerBar = Math.max(1, drag.plotWidthPx / Math.max(1, drag.visibleAtStart));
                            const clamped = clampViewport(
                              drag.visibleAtStart,
                              drag.startPanOffset + Math.round(dx / pxPerBar),
                              bars.length,
                              MIN_VISIBLE_BARS
                            );
                            setPanOffset(clamped.panOffset);
                          }
                        }}
                        onTouchEnd={() => {
                          dragRef.current = null;
                          pinchRef.current = null;
                          setIsDragging(false);
                        }}
                      >
                        <defs>
                          <clipPath id="mirza-plot-clip">
                            <rect
                              x={chartGeom.padL}
                              y={chartGeom.padT}
                              width={chartGeom.innerW}
                              height={chartGeom.innerH}
                            />
                          </clipPath>
                        </defs>

                        {/* Axes */}
                        <line x1={chartGeom.W - chartGeom.padR} x2={chartGeom.W - chartGeom.padR} y1={chartGeom.padT} y2={chartGeom.H - chartGeom.padB} stroke="var(--border-hairline)" />
                        <line x1={chartGeom.padL} x2={chartGeom.W - chartGeom.padR} y1={chartGeom.H - chartGeom.padB} y2={chartGeom.H - chartGeom.padB} stroke="var(--border-hairline)" />

                        {/* Time grid & UTC ticks */}
                        {chartGeom.timeTicks.map((tk, i) => (
                          <g key={tk.idx}>
                            <line x1={tk.x} x2={tk.x} y1={chartGeom.padT} y2={chartGeom.H - chartGeom.padB} stroke="var(--border-hairline)" strokeDasharray="2 5" strokeWidth={0.8} opacity={0.45} />
                            <text
                              x={tk.x}
                              y={chartGeom.H - 8}
                              textAnchor={i === 0 ? "start" : i === chartGeom.timeTicks.length - 1 ? "end" : "middle"}
                              fill="var(--text-subtle)"
                              fontSize={9}
                              fontFamily="var(--font-mono)"
                            >
                              {tk.label}
                            </text>
                          </g>
                        ))}

                        {/* Horizontal grid & prices */}
                        {[0, 0.25, 0.5, 0.75, 1].map((t) => {
                          const p = chartGeom.minP + (chartGeom.maxP - chartGeom.minP) * t;
                          const y = chartGeom.yOf(p);
                          const collideLive = liveYInPlot && Math.abs(y - chartGeom.liveY) < 12;
                          const collideHover = hoverClampedY !== null && Math.abs(y - hoverClampedY) < 12;
                          return (
                            <g key={t}>
                              <line x1={chartGeom.padL} x2={chartGeom.W - chartGeom.padR} y1={y} y2={y} stroke="var(--border-hairline)" opacity={0.55} />
                              {!collideLive && !collideHover && (
                                <text x={chartGeom.W - chartGeom.padR + 6} y={y + 3} fill="var(--text-subtle)" fontSize={9.5} fontFamily="var(--font-mono)">
                                  {fmtPrice(p)}
                                </text>
                              )}
                            </g>
                          );
                        })}

                        {/* Clipped Plot Area */}
                        <g clipPath="url(#mirza-plot-clip)">
                          {/* Order Block Zones */}
                          {chartGeom.visibleZones.map((z) => {
                            const localStart = Math.max(0, z.obIndex - chartGeom.startIdx);
                            const x1 = chartGeom.xOf(localStart);
                            const x2 = chartGeom.W - chartGeom.padR;
                            const yTop = chartGeom.yOf(z.top);
                            const yBot = chartGeom.yOf(z.bottom);
                            const isBull = z.direction === "BULLISH";
                            const isSel = selectedZone?.id === z.id;
                            const color = isBull ? "#10B981" : "#EF4444";
                            return (
                              <g
                                key={z.id}
                                onClick={() => {
                                  if (!dragRef.current?.moved) setSelectedZoneId(z.id);
                                }}
                                style={{ cursor: "pointer" }}
                              >
                                <rect
                                  x={x1}
                                  y={Math.min(yTop, yBot)}
                                  width={Math.max(6, x2 - x1)}
                                  height={Math.max(3, Math.abs(yBot - yTop))}
                                  fill={color}
                                  fillOpacity={isSel ? 0.24 : 0.1}
                                  stroke={color}
                                  strokeWidth={isSel ? 1.3 : 0.6}
                                  strokeDasharray={z.gannExtended ? "4 3" : undefined}
                                  strokeOpacity={isSel ? 0.95 : 0.45}
                                />
                                {isSel && (
                                  <text
                                    x={x1 + 4}
                                    y={Math.min(yTop, yBot) + 10}
                                    fill={color}
                                    fontSize={9}
                                    fontWeight={700}
                                    fontFamily="var(--font-mono)"
                                  >
                                    OB {isBull ? "BULL" : "BEAR"}
                                  </text>
                                )}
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
                            return (
                              <g key={b.time}>
                                <line x1={x} x2={x} y1={yH} y2={yL} stroke={col} strokeWidth={1.1} />
                                <rect
                                  x={x - chartGeom.candleW / 2}
                                  y={Math.min(yO, yC)}
                                  width={chartGeom.candleW}
                                  height={Math.max(1.5, Math.abs(yC - yO))}
                                  fill={col}
                                  rx={0.8}
                                />
                              </g>
                            );
                          })}

                          {/* Structural CHoCH / IDM / Point C / X / Stage-1 SL Overlays */}
                          {showStructureLabels && selectedZone && (() => {
                            const chochY = chartGeom.yOf(selectedZone.chochLevel);
                            const chochX1 = chartGeom.xOf(Math.max(0, selectedZone.chochIndex - chartGeom.startIdx));
                            const cX = chartGeom.xOf(Math.max(0, selectedZone.pointCIndex - chartGeom.startIdx));
                            const cY = chartGeom.yOf(selectedZone.pointCPrice);
                            const idmY = selectedZone.idmLevel !== null ? chartGeom.yOf(selectedZone.idmLevel) : null;
                            return (
                              <g pointerEvents="none">
                                {/* CHoCH Line */}
                                <line
                                  x1={chochX1}
                                  x2={chartGeom.W - chartGeom.padR}
                                  y1={chochY}
                                  y2={chochY}
                                  stroke="#F59E0B"
                                  strokeDasharray="4 3"
                                  strokeWidth={1.2}
                                />
                                <text
                                  x={Math.max(chartGeom.padL + 4, chochX1 + 4)}
                                  y={chochY - 4}
                                  fill="#F59E0B"
                                  fontSize={9}
                                  fontWeight={700}
                                  fontFamily="var(--font-mono)"
                                >
                                  CHoCH {selectedZone.chochBroken ? "✓" : ""}
                                </text>

                                {/* IDM Line */}
                                {idmY !== null && selectedZone.mode === "STANDARD_IDM" && (
                                  <>
                                    <line
                                      x1={cX}
                                      x2={chartGeom.W - chartGeom.padR}
                                      y1={idmY}
                                      y2={idmY}
                                      stroke="#A78BFA"
                                      strokeDasharray="3 3"
                                      strokeWidth={1.1}
                                    />
                                    <text
                                      x={Math.max(chartGeom.padL + 4, cX + 4)}
                                      y={idmY + 11}
                                      fill="#A78BFA"
                                      fontSize={8.8}
                                      fontWeight={700}
                                      fontFamily="var(--font-mono)"
                                    >
                                      IDM {selectedZone.idmSwept ? "✓" : ""}
                                    </text>
                                  </>
                                )}

                                {/* Point C dot */}
                                <circle cx={cX} cy={cY} r={3} fill="#F59E0B" />
                                <text
                                  x={cX}
                                  y={selectedZone.direction === "BULLISH" ? cY + 12 : cY - 6}
                                  textAnchor="middle"
                                  fill="#F59E0B"
                                  fontSize={9.5}
                                  fontWeight={700}
                                  fontFamily="var(--font-mono)"
                                >
                                  C
                                </text>

                                {/* Stage-1 SL dotted indicator if Half-Rule adjusted */}
                                {selectedZone.stopAdjustedByHalfRule && (
                                  <line
                                    x1={chartGeom.padL}
                                    x2={chartGeom.W - chartGeom.padR}
                                    y1={chartGeom.yOf(selectedZone.stage1StopLoss)}
                                    y2={chartGeom.yOf(selectedZone.stage1StopLoss)}
                                    stroke="#FB7185"
                                    strokeDasharray="2 3"
                                    strokeWidth={1}
                                    opacity={0.7}
                                  />
                                )}
                              </g>
                            );
                          })()}

                          {/* Liquidity Grabs ("گرب سقف و کف") */}
                          {showLiquidityGrabs && (
                            <g pointerEvents="none">
                              {chartGeom.visibleSwings.map((sm) => {
                                const x = chartGeom.xOf(sm.index - chartGeom.startIdx);
                                const y = chartGeom.yOf(sm.price);
                                const pts =
                                  sm.kind === "LOW"
                                    ? `${x},${y + 5} ${x - 3.5},${y + 10.5} ${x + 3.5},${y + 10.5}`
                                    : `${x},${y - 5} ${x - 3.5},${y - 10.5} ${x + 3.5},${y - 10.5}`;
                                return (
                                  <polygon
                                    key={`msw-${sm.kind}-${sm.index}`}
                                    points={pts}
                                    fill={sm.kind === "LOW" ? "#2DD4BF" : "#FB7185"}
                                  />
                                );
                              })}
                              {chartGeom.visibleGrabs.map((g) => {
                                const x1 = Math.max(chartGeom.padL, chartGeom.xOf(Math.max(0, g.pivotIndex - chartGeom.startIdx)));
                                const x2 = Math.min(
                                  chartGeom.W - chartGeom.padR,
                                  chartGeom.xOf(Math.min(chartGeom.viewBars.length - 1, g.sweepIndex - chartGeom.startIdx + 2))
                                );
                                const y = chartGeom.yOf(g.levelPrice);
                                return (
                                  <g key={g.id}>
                                    <line x1={x1} x2={x2} y1={y} y2={y} stroke="#38BDF8" strokeWidth={1.5} />
                                    <text
                                      x={(x1 + x2) / 2}
                                      y={g.kind === "HIGH_GRAB" ? y - 4 : y + 11}
                                      textAnchor="middle"
                                      fill="#38BDF8"
                                      fontSize={9}
                                      fontWeight={600}
                                    >
                                      {isFa ? g.labelFa : g.labelEn}
                                    </text>
                                  </g>
                                );
                              })}
                            </g>
                          )}

                          {/* Live spot horizontal line */}
                          {liveYInPlot && (
                            <line
                              x1={chartGeom.padL}
                              x2={chartGeom.W - chartGeom.padR}
                              y1={chartGeom.liveY}
                              y2={chartGeom.liveY}
                              stroke={chartGeom.liveUp ? "var(--accent-jade)" : "var(--accent-crimson)"}
                              strokeDasharray="3 3"
                              opacity={0.75}
                              pointerEvents="none"
                            />
                          )}

                          {/* TradingView-style Position Box + bright-blue tp1.5 */}
                          {showTradeBox && positionBox && (() => {
                            const box = positionBox;
                            const entryY = Math.max(chartGeom.padT, Math.min(chartGeom.H - chartGeom.padB, chartGeom.yOf(box.entryPrice)));
                            const slY = Math.max(chartGeom.padT, Math.min(chartGeom.H - chartGeom.padB, chartGeom.yOf(box.stopPrice)));
                            const tp1Y = Math.max(chartGeom.padT, Math.min(chartGeom.H - chartGeom.padB, chartGeom.yOf(box.tp1Price)));
                            const tp15Y = Math.max(chartGeom.padT + 6, Math.min(chartGeom.H - chartGeom.padB - 6, chartGeom.yOf(box.tp1_5Price)));
                            const localAnchor = Math.max(2, Math.min(chartGeom.viewBars.length - 6, box.anchorIndex - chartGeom.startIdx));
                            const rightEdge = chartGeom.W - chartGeom.padR - 4;
                            const leftEdge = Math.max(chartGeom.padL + 12, Math.min(chartGeom.xOf(localAnchor), rightEdge - 130));
                            const boxW = Math.max(84, rightEdge - leftEdge);
                            const tp15LabelY = box.side === "LONG" ? Math.max(chartGeom.padT + 12, tp15Y - 6) : Math.min(chartGeom.H - chartGeom.padB - 4, tp15Y + 13);
                            return (
                              <g pointerEvents="none" data-testid="mirza-tv-position-box">
                                <rect x={leftEdge} y={Math.min(entryY, slY)} width={boxW} height={Math.max(3, Math.abs(slY - entryY))} fill="#EF4444" fillOpacity={0.27} stroke="#F43F5E" strokeOpacity={0.55} strokeWidth={0.9} />
                                <rect x={leftEdge} y={Math.min(entryY, tp1Y)} width={boxW} height={Math.max(3, Math.abs(tp1Y - entryY))} fill="#14B8A6" fillOpacity={0.29} stroke="#2DD4BF" strokeOpacity={0.6} strokeWidth={0.9} />
                                <line x1={leftEdge} x2={leftEdge + boxW} y1={entryY} y2={entryY} stroke="#F8FAFC" strokeWidth={1.4} />
                                <line x1={leftEdge} x2={leftEdge + boxW} y1={entryY} y2={tp1Y} stroke="#F8FAFC" strokeOpacity={0.78} strokeDasharray="4 3" strokeWidth={1.1} />
                                <line x1={leftEdge} x2={leftEdge + boxW} y1={tp15Y} y2={tp15Y} stroke="#60A5FA" strokeWidth={2.2} />
                                <text x={leftEdge + 2} y={tp15LabelY} fill="#60A5FA" fontSize={11.5} fontWeight={700}>tp1.5</text>
                                <text x={leftEdge + boxW - 2} y={tp15LabelY} textAnchor="end" fill="#93C5FD" fontSize={9} fontWeight={600} fontFamily="var(--font-mono)">
                                  {fmtPrice(box.tp1_5Price)}
                                </text>
                              </g>
                            );
                          })()}
                        </g>

                        {/* Live Price Pill */}
                        {liveYInPlot && (
                          <g pointerEvents="none">
                            <rect x={chartGeom.W - chartGeom.padR + 2} y={chartGeom.liveY - 8} width={chartGeom.padR - 4} height={16} rx={3} fill={chartGeom.liveUp ? "var(--accent-jade)" : "var(--accent-crimson)"} />
                            <text x={chartGeom.W - chartGeom.padR + 6} y={chartGeom.liveY + 3.2} fill="var(--bg-canvas)" fontSize={9} fontWeight={700} fontFamily="var(--font-mono)">
                              {fmtPrice(chartGeom.livePrice)}
                            </text>
                          </g>
                        )}

                        {/* Hover Crosshair */}
                        {hoverX !== null && hoverClampedY !== null && hoverPrice !== null && (
                          <g pointerEvents="none">
                            <line x1={hoverX} x2={hoverX} y1={chartGeom.padT} y2={chartGeom.H - chartGeom.padB} stroke="var(--text-muted)" strokeDasharray="3 3" />
                            <line x1={chartGeom.padL} x2={chartGeom.W - chartGeom.padR} y1={hoverClampedY} y2={hoverClampedY} stroke="var(--text-muted)" strokeDasharray="3 3" />
                            <rect x={chartGeom.W - chartGeom.padR + 2} y={hoverClampedY - 8} width={chartGeom.padR - 4} height={16} rx={3} fill="var(--bg-surface-elevated)" stroke="var(--border-strong)" />
                            <text x={chartGeom.W - chartGeom.padR + 6} y={hoverClampedY + 3.2} fill="var(--text-primary)" fontSize={9} fontWeight={600} fontFamily="var(--font-mono)">
                              {fmtPrice(hoverPrice)}
                            </text>
                            <rect x={Math.max(chartGeom.padL, Math.min(chartGeom.W - chartGeom.padR - 86, hoverX - 43))} y={chartGeom.H - chartGeom.padB + 3} width={86} height={17} rx={3} fill="var(--bg-surface-elevated)" stroke="var(--border-strong)" />
                            <text x={Math.max(chartGeom.padL, Math.min(chartGeom.W - chartGeom.padR - 86, hoverX - 43)) + 43} y={chartGeom.H - chartGeom.padB + 14.5} textAnchor="middle" fill="var(--text-primary)" fontSize={8.8} fontWeight={600} fontFamily="var(--font-mono)">
                              {fmtBarUtc(bar.time)}
                            </text>
                          </g>
                        )}
                      </svg>

                      {/* Floating Bottom Navigation Dock */}
                      <div className="pointer-events-none absolute bottom-7 left-1/2 -translate-x-1/2 flex items-center gap-1 rounded-md border border-rm-border/80 bg-rm-surface/90 px-1.5 py-1 shadow-sm backdrop-blur-sm">
                        <button type="button" onClick={() => handleZoom(1.33)} className="pointer-events-auto rounded p-1 text-rm-muted hover:bg-rm-canvas hover:text-rm-ink" title={isFa ? "کوچک‌نمایی" : "Zoom Out"}>
                          <ZoomOut className="h-3.5 w-3.5" />
                        </button>
                        <button type="button" onClick={() => handleZoom(0.75)} className="pointer-events-auto rounded p-1 text-rm-muted hover:bg-rm-canvas hover:text-rm-ink" title={isFa ? "بزرگ‌نمایی" : "Zoom In"}>
                          <ZoomIn className="h-3.5 w-3.5" />
                        </button>
                        <span className="h-3.5 w-px bg-rm-border/80" />
                        <button type="button" onClick={() => handlePanStep(-1)} className="pointer-events-auto rounded p-1 text-rm-muted hover:bg-rm-canvas hover:text-rm-ink" title={isFa ? "قبلی" : "Pan Earlier"}>
                          <ChevronLeft className="h-3.5 w-3.5" />
                        </button>
                        <button type="button" onClick={() => handlePanStep(1)} disabled={chartGeom.panOffset <= 0} className="pointer-events-auto rounded p-1 text-rm-muted hover:bg-rm-canvas hover:text-rm-ink disabled:opacity-35" title={isFa ? "جدیدتر" : "Pan Newer"}>
                          <ChevronRight className="h-3.5 w-3.5" />
                        </button>
                        {chartGeom.panOffset > 0 && (
                          <button type="button" onClick={() => setPanOffset(0)} className="pointer-events-auto inline-flex items-center gap-0.5 rounded bg-rm-accent/15 px-1.5 py-0.5 text-[10px] font-medium text-rm-accent-hover hover:bg-rm-accent/25 whitespace-nowrap">
                            <ChevronsRight className="h-3.5 w-3.5" />
                            <span>{isFa ? "آخرین" : "Live"}</span>
                          </button>
                        )}
                        <span className="h-3.5 w-px bg-rm-border/80" />
                        <button type="button" onClick={handleResetView} className="pointer-events-auto rounded p-1 text-rm-muted hover:bg-rm-canvas hover:text-rm-ink" title={isFa ? "بازنشانی" : "Reset View"}>
                          <RotateCcw className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>

                    <div dir={isFa ? "rtl" : "ltr"} className="flex flex-wrap items-center justify-between gap-2 text-[10.5px] text-rm-subtle">
                      <span>
                        {isFa
                          ? "اسکرول: زوم روی نشانگر · کشیدن: جابجایی · کشیدن محور قیمت: مقیاس عمودی · دابل‌کلیک: بازنشانی"
                          : "Wheel: Zoom at cursor · Drag: Pan · Drag right axis: Scale price · Pinch: Touch zoom · Double-click: Reset"}
                      </span>
                      {!autoScale && (
                        <button type="button" onClick={handleResetAutoScale} className="text-rm-accent-hover hover:underline whitespace-nowrap">
                          {isFa ? "بازگشت به مقیاس خودکار" : "Reset Auto Scale"}
                        </button>
                      )}
                    </div>
                  </div>
                );
              })()}
            </section>
          </div>

          {/* Paper Trades Journal */}
          <section className="rounded-lg border border-rm-border bg-rm-surface p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-rm-ink">
                {isFa ? "دفتر معاملات مجازی ربات میرزا" : "Mirza Bot Paper Trades Journal"}
              </h3>
              <span className="text-xs text-rm-muted font-mono tabular-nums">
                {paperTrades.length} {isFa ? "ثبت‌شده" : "logged"} · {tradeStats.openCount} {isFa ? "باز" : "open"}
              </span>
            </div>

            <PaperJournalAnalyticsPanel
              trades={fromMirzaPaperTrades(paperTrades)}
              lang={lang}
              compact
              testIdPrefix="mirza-paper-analytics"
            />

            {paperTrades.length === 0 ? (
              <div className="rounded border border-dashed border-rm-border py-6 text-center text-xs text-rm-muted">
                {isFa
                  ? "هنوز معامله مجازی با ربات میرزا ثبت نشده است. با دکمه ثبت معامله یا فعال‌سازی ورود خودکار شروع کنید."
                  : "No Mirza paper trades logged yet. Use the Open Paper Trade button or enable Auto Paper."}
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs font-mono tabular-nums">
                  <thead>
                    <tr className="border-b border-rm-border text-rm-muted font-sans">
                      <th className="py-2 pr-3 font-medium">Symbol</th>
                      <th className="py-2 pr-3 font-medium">Side</th>
                      <th className="py-2 pr-3 font-medium">Entry</th>
                      <th className="py-2 pr-3 font-medium">SL</th>
                      <th className="py-2 pr-3 font-medium">TP</th>
                      <th className="py-2 pr-3 font-medium">R / PnL</th>
                      <th className="py-2 pr-3 font-medium">Status</th>
                      <th className="py-2 text-right font-medium">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-rm-border/70">
                    {paperTrades.map((t) => {
                      const isOpen = t.status === "OPEN" || t.status === "HIT_TP1_5";
                      const rVal = isOpen ? t.unrealizedR : (t.realizedR ?? 0);
                      const pnlVal = isOpen ? rVal * t.riskUsd : (t.realizedPnlUsd ?? 0);
                      return (
                        <React.Fragment key={t.id}>
                          <tr className="text-rm-ink">
                            <td className="py-2 pr-3 whitespace-nowrap">{t.symbol} · {t.timeframe}</td>
                            <td className={`py-2 pr-3 font-semibold ${t.side === "LONG" ? "text-rm-jade" : "text-rm-crimson"}`}>{t.side}</td>
                            <td className="py-2 pr-3">{fmtPrice(t.entryPrice)}</td>
                            <td className="py-2 pr-3 text-rm-crimson-ink">
                              {fmtPrice(t.stopPrice)}{t.stopAdjustedByHalfRule ? " (C)" : ""}
                            </td>
                            <td className="py-2 pr-3 text-rm-jade-ink">{fmtPrice(t.targetPrice)}</td>
                            <td className={`py-2 pr-3 font-semibold ${rVal >= 0 ? "text-rm-jade" : "text-rm-crimson"}`}>
                              {rVal >= 0 ? "+" : ""}{rVal.toFixed(2)}R · {fmtUsd(pnlVal)}
                            </td>
                            <td className="py-2 pr-3 font-sans text-rm-muted whitespace-nowrap">
                              {t.status === "HIT_TP1_5" ? "Running (TP1.5 hit)" : t.status.replace(/_/g, " ")}
                            </td>
                            <td className="py-2 text-right whitespace-nowrap">
                              <div className="inline-flex items-center gap-1">
                                <button
                                  type="button"
                                  onClick={() => {
                                    setEditingNoteId(editingNoteId === t.id ? null : t.id);
                                    setDraftNote(t.note ?? "");
                                  }}
                                  className="rounded p-1 text-rm-subtle hover:text-rm-ink"
                                  title={isFa ? "یادداشت" : "Note"}
                                >
                                  <StickyNote className="h-3.5 w-3.5" />
                                </button>
                                {isOpen && (
                                  <button
                                    type="button"
                                    onClick={() => closeTradeManually(t.id)}
                                    className="rounded border border-rm-border px-1.5 py-0.5 text-[10px] font-sans text-rm-ink hover:border-rm-accent"
                                  >
                                    {isFa ? "بستن" : "Close"}
                                  </button>
                                )}
                                <button
                                  type="button"
                                  onClick={() => deleteTrade(t.id)}
                                  className="rounded p-1 text-rm-subtle hover:text-rm-crimson"
                                  title={isFa ? "حذف" : "Delete"}
                                >
                                  <Trash2 className="h-3.5 w-3.5" />
                                </button>
                              </div>
                            </td>
                          </tr>
                          {editingNoteId === t.id && (
                            <tr>
                              <td colSpan={8} className="py-2">
                                <div className="flex items-center gap-2 font-sans">
                                  <input
                                    type="text"
                                    value={draftNote}
                                    onChange={(e) => setDraftNote(e.target.value)}
                                    placeholder={isFa ? "یادداشت معامله..." : "Trade note..."}
                                    className="flex-1 rounded border border-rm-border bg-rm-canvas px-2.5 py-1 text-xs text-rm-ink"
                                  />
                                  <button
                                    type="button"
                                    onClick={() => saveTradeNote(t.id)}
                                    className="rounded bg-rm-accent px-2.5 py-1 text-xs font-medium text-rm-accent-contrast"
                                  >
                                    {isFa ? "ذخیره" : "Save"}
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setEditingNoteId(null)}
                                    className="rounded p-1 text-rm-subtle hover:text-rm-ink"
                                  >
                                    <X className="h-3.5 w-3.5" />
                                  </button>
                                </div>
                              </td>
                            </tr>
                          )}
                        </React.Fragment>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </>
      )}

      {activeSubView === "backtest" && (
        <section className="rounded-lg border border-rm-border bg-rm-surface p-4 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-rm-border/80 pb-2.5">
            <h3 className="text-sm font-semibold text-rm-ink">
              {isFa ? `نتایج بک‌تست علی ربات میرزا (${symbol} · ${timeframe})` : `Causal Mirza Bot Backtest (${symbol} · ${timeframe})`}
            </h3>
            <span className="text-xs text-rm-muted font-mono tabular-nums">
              {backtest.totalTrades} trades · {backtest.xChochCount} X-CHoCH · {backtest.halfRuleCount} Half-Rule SL
            </span>
          </div>

          <div dir="ltr" className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3 text-xs font-mono tabular-nums">
            <div className="rounded border border-rm-border bg-rm-canvas p-2.5">
              <span className="block font-sans text-[11px] text-rm-muted">Win Rate</span>
              <strong className="text-sm text-rm-ink">{backtest.winRatePct}%</strong>
            </div>
            <div className="rounded border border-rm-border bg-rm-canvas p-2.5">
              <span className="block font-sans text-[11px] text-rm-muted">Profit Factor</span>
              <strong className="text-sm text-rm-ink">{backtest.profitFactor}</strong>
            </div>
            <div className="rounded border border-rm-border bg-rm-canvas p-2.5">
              <span className="block font-sans text-[11px] text-rm-muted">Expectancy</span>
              <strong className={`text-sm ${backtest.expectancyR >= 0 ? "text-rm-jade" : "text-rm-crimson"}`}>
                {backtest.expectancyR >= 0 ? "+" : ""}{backtest.expectancyR}R
              </strong>
            </div>
            <div className="rounded border border-rm-border bg-rm-canvas p-2.5">
              <span className="block font-sans text-[11px] text-rm-muted">Net PnL</span>
              <strong className={`text-sm ${backtest.netPnlUsd >= 0 ? "text-rm-jade" : "text-rm-crimson"}`}>
                {fmtUsd(backtest.netPnlUsd)}
              </strong>
            </div>
            <div className="rounded border border-rm-border bg-rm-canvas p-2.5">
              <span className="block font-sans text-[11px] text-rm-muted">Max Drawdown</span>
              <strong className="text-sm text-rm-crimson">{backtest.maxDrawdownPct}%</strong>
            </div>
            <div className="rounded border border-rm-border bg-rm-canvas p-2.5">
              <span className="block font-sans text-[11px] text-rm-muted">Ending Equity</span>
              <strong className="text-sm text-rm-ink">{fmtUsd(backtest.endingEquityUsd)}</strong>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
            <div className="lg:col-span-7 rounded border border-rm-border bg-rm-canvas p-3 space-y-2">
              <div className="text-xs font-medium text-rm-muted">
                {isFa ? "منحنی سرمایه (Equity Curve)" : "Equity Curve"}
              </div>
              {!btCurve ? (
                <div className="h-[120px] flex items-center justify-center text-xs text-rm-subtle">
                  {isFa ? "داده کافی نیست." : "Insufficient bars for curve."}
                </div>
              ) : (
                <svg viewBox={`0 0 ${btCurve.W} ${btCurve.H}`} className="w-full h-[140px]">
                  <line x1={10} x2={btCurve.W - 10} y1={btCurve.baseY} y2={btCurve.baseY} stroke="var(--border-strong)" strokeDasharray="3 3" />
                  <path
                    d={btCurve.d}
                    fill="none"
                    stroke={backtest.netPnlUsd >= 0 ? "var(--accent-jade)" : "var(--accent-crimson)"}
                    strokeWidth={1.8}
                  />
                </svg>
              )}
            </div>

            <div className="lg:col-span-5 rounded border border-rm-border bg-rm-canvas p-3 space-y-2">
              <div className="text-xs font-medium text-rm-muted">
                {isFa ? "عملکرد به تفکیک سشن معاملاتی" : "Session Win-Rate Breakdown"}
              </div>
              <table className="w-full text-left text-xs font-mono tabular-nums">
                <thead>
                  <tr className="border-b border-rm-border text-rm-subtle font-sans">
                    <th className="py-1 font-medium">Session</th>
                    <th className="py-1 text-right font-medium">Trades</th>
                    <th className="py-1 text-right font-medium">WR</th>
                    <th className="py-1 text-right font-medium">Net R</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-rm-border/60">
                  {backtest.sessionBreakdown.map((s) => (
                    <tr key={s.session}>
                      <td className="py-1.5 font-sans text-rm-ink">{sessionLabel(s.session, isFa)}</td>
                      <td className="py-1.5 text-right text-rm-muted">{s.trades}</td>
                      <td className="py-1.5 text-right text-rm-ink">{s.winRatePct}%</td>
                      <td className={`py-1.5 text-right font-semibold ${s.netR >= 0 ? "text-rm-jade" : "text-rm-crimson"}`}>
                        {s.netR >= 0 ? "+" : ""}{s.netR}R
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {backtest.trades.length > 0 && (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs font-mono tabular-nums">
                <thead>
                  <tr className="border-b border-rm-border text-rm-muted font-sans">
                    <th className="py-1.5 pr-3 font-medium">Side</th>
                    <th className="py-1.5 pr-3 font-medium">Mode</th>
                    <th className="py-1.5 pr-3 font-medium">Entry UTC</th>
                    <th className="py-1.5 pr-3 font-medium">Entry</th>
                    <th className="py-1.5 pr-3 font-medium">Exit</th>
                    <th className="py-1.5 pr-3 font-medium">Result</th>
                    <th className="py-1.5 text-right font-medium">PnL</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-rm-border/60">
                  {backtest.trades.slice(-20).reverse().map((t) => (
                    <tr key={t.id}>
                      <td className={`py-1.5 pr-3 font-semibold ${t.side === "LONG" ? "text-rm-jade" : "text-rm-crimson"}`}>{t.side}</td>
                      <td className="py-1.5 pr-3 font-sans text-rm-muted">{t.mode === "X_CHOCH_SWEEP" ? "X-CHoCH" : "IDM"}</td>
                      <td className="py-1.5 pr-3 text-rm-subtle">{fmtBarUtc(t.entryTime)}</td>
                      <td className="py-1.5 pr-3">{fmtPrice(t.entryPrice)}</td>
                      <td className="py-1.5 pr-3">{fmtPrice(t.exitPrice)}</td>
                      <td className={`py-1.5 pr-3 font-semibold ${t.outcome === "WIN" ? "text-rm-jade" : "text-rm-crimson"}`}>
                        {t.outcome} ({t.rMultiple >= 0 ? "+" : ""}{t.rMultiple}R)
                      </td>
                      <td className={`py-1.5 text-right ${t.pnlUsd >= 0 ? "text-rm-jade" : "text-rm-crimson"}`}>{fmtUsd(t.pnlUsd)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}
    </div>
  );
};
