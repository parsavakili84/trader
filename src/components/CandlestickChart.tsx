import React, { useEffect, useRef, useState, useMemo, useCallback } from "react";
import {
  ZoomIn,
  ZoomOut,
  RotateCcw,
  Pencil,
  Undo2,
  Trash2,
  TrendingUp as TrendIcon,
  Minus,
  Square,
  Ruler,
  MousePointer2,
  X,
  SlidersHorizontal,
  Maximize2,
  Minimize2,
  Magnet,
  Camera,
  ChevronLeft,
  ChevronRight,
  ChevronsRight,
  Check,
  PlayCircle,
  RotateCw,
  Bell,
  BellOff,
  History,
  AlignJustify,
} from "lucide-react";
import { toggleLandscapeOrientation, triggerHaptic } from "../lib/mobileExperience";
import {
  evaluateDrawingLineAlerts,
  stepReplayCursor,
  type ReplaySpeed,
  type TriggeredDrawingAlert,
} from "../quant/openTickEngine";
import {
  findClosestBarIndex,
  fmtChartPrice as fmtPrice,
  fmtChartTime as fmtTime,
} from "./chart/chartHelpers";
import { renderManualDrawingsLayer } from "./chart/ChartDrawingsRenderer";
import { ChartReplayDock } from "./chart/ChartReplayDock";
import { selectMajorSwingCallouts } from "../quant/structure";
import {
  analyzeLiquidityGrabSetup,
  buildChartPositionBox,
  type ChartPositionBox,
} from "../quant/liquidityGrab";
import {
  MIN_VISIBLE_BARS,
  DEFAULT_VISIBLE_BARS,
  applyVerticalPriceTransform,
  clampViewport,
  zoomViewportAtAnchor,
} from "../quant/chartViewport";
import {
  type ChartDrawing,
  type ChartDrawingPoint,
  type DrawingTool,
  distToSegmentPx,
  loadDrawingsForScope,
  saveDrawingsForScope,
} from "../quant/chartDrawings";
import { classifyAssetClass } from "../quant/multiAssetQuant";
import type {
  AlertCard,
  AnalysisSnapshot,
  AuditedSignalRow,
  ConfluenceVerdict,
} from "../quant/types";
import type { ArenaPosition } from "../quant/arenaTypes";
import {
  THEME_CHANGE_EVENT,
  loadStoredThemeState,
  pickAccessibleInk,
  resolveThemeTokens,
  type ThemeTokens,
} from "../lib/theme";

type LayerPreset = "clean" | "mirza" | "ifvg" | "liquidity" | "all";

export interface ChartTradeLevels {
  action: "BUY" | "SELL" | "HOLD";
  entryAnchor: number;
  zoneLow: number;
  zoneHigh: number;
  invalidationLevel: number;
  target1_5R: number;
  target2R: number;
}

export interface ChartTradePlanMeta {
  lotLabel?: string;
  riskUsd?: number;
  riskPct?: number;
  rr1?: number;
  rr2?: number;
  trimmed?: boolean;
  trimPct?: number;
}

interface CandlestickChartProps {
  snapshot: AnalysisSnapshot;
  unifiedVerdict?: ConfluenceVerdict | null;
  tradeLevels?: ChartTradeLevels | null;
  tradePlanMeta?: ChartTradePlanMeta | null;
  onQuickPaperEntry?: () => void;
  hasActivePaperTrade?: boolean;
  highlightedAlert: AlertCard | null;
  onClearAlertHighlight?: () => void;
  highlightedAuditSignal?: AuditedSignalRow | null;
  onClearAuditHighlight?: () => void;
  arenaChampionPosition?: ArenaPosition | null;
  highlightedArenaTrade?: ArenaPosition | null;
  onClearArenaHighlight?: () => void;
  lang?: "en" | "fa";
  drawingsSyncNonce?: number;
  onDrawingsCommitted?: (symbol: string, timeframe: string, drawings: ChartDrawing[]) => void;
}

export const CandlestickChart: React.FC<CandlestickChartProps> = ({
  snapshot,
  unifiedVerdict = null,
  tradeLevels = null,
  tradePlanMeta = null,
  onQuickPaperEntry,
  hasActivePaperTrade = false,
  highlightedAlert,
  onClearAlertHighlight,
  highlightedAuditSignal = null,
  onClearAuditHighlight,
  arenaChampionPosition = null,
  highlightedArenaTrade = null,
  onClearArenaHighlight,
  lang = "en",
  drawingsSyncNonce = 0,
  onDrawingsCommitted,
}) => {
  const isFa = lang === "fa";
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  // Clean SMC + TradingView Position Box & Liquidity Grabs active by default
  const [activePreset, setActivePreset] = useState<LayerPreset>("clean");
  const [showTradeBox, setShowTradeBox] = useState(true);
  const [showLiquidityGrabs, setShowLiquidityGrabs] = useState(true);
  const [showMoreLayers, setShowMoreLayers] = useState(false);
  const [showStructure, setShowStructure] = useState(true);
  const [showStructureFvg, setShowStructureFvg] = useState(true);
  const [showAllRawFvgs, setShowAllRawFvgs] = useState(false);
  const [showSwingCallouts, setShowSwingCallouts] = useState(false);
  const [showZones, setShowZones] = useState(false);
  const [showVolumeProfile, setShowVolumeProfile] = useState(false);
  const [showLevels, setShowLevels] = useState(false);
  const [showLiquidity, setShowLiquidity] = useState(false);
  const [showIfvg, setShowIfvg] = useState(false);
  const [showMirzaOb, setShowMirzaOb] = useState(false);
  const [showRsiPane, setShowRsiPane] = useState(false);
  const [showPredictCone, setShowPredictCone] = useState(false);
  const [showArenaOverlay, setShowArenaOverlay] = useState(true);

  const [visibleCount, setVisibleCount] = useState(DEFAULT_VISIBLE_BARS);
  const [panOffset, setPanOffset] = useState(0);
  const [yScale, setYScale] = useState(1);
  const [yPanFrac, setYPanFrac] = useState(0);
  const [autoScale, setAutoScale] = useState(true);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [magnetEnabled, setMagnetEnabled] = useState(true);
  const [hoverZone, setHoverZone] = useState<"plot" | "yaxis" | "none">("none");
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const [hoverCoords, setHoverCoords] = useState<{ x: number; y: number } | null>(null);
  const [size, setSize] = useState({ width: 820, height: 510 });

  const viewportRef = useRef({ visibleCount: DEFAULT_VISIBLE_BARS, panOffset: 0, yScale: 1, yPanFrac: 0, autoScale: true });
  viewportRef.current = { visibleCount, panOffset, yScale, yPanFrac, autoScale };

  // Interactive Drawing Tools state (persisted per symbol + timeframe)
  const [drawings, setDrawings] = useState<ChartDrawing[]>(() =>
    loadDrawingsForScope(snapshot.symbol, snapshot.timeframe)
  );
  const [undoStack, setUndoStack] = useState<ChartDrawing[][]>([]);
  const [activeTool, setActiveTool] = useState<DrawingTool>("none");
  const [drawMenuOpen, setDrawMenuOpen] = useState(false);
  const [draftStart, setDraftStart] = useState<ChartDrawingPoint | null>(null);
  const [draftPreview, setDraftPreview] = useState<ChartDrawingPoint | null>(null);
  const [selectedDrawingId, setSelectedDrawingId] = useState<string | null>(null);
  // OpenTick Bar Replay & Drawing-Line Alert state
  const [replayState, setReplayState] = useState<"off" | "paused" | "playing">("off");
  const [replayCursor, setReplayCursor] = useState<number | null>(null);
  const [replaySpeed, setReplaySpeed] = useState<ReplaySpeed>(1);
  const [pickingReplayBar, setPickingReplayBar] = useState<boolean>(false);
  const [lineAlertBanner, setLineAlertBanner] = useState<TriggeredDrawingAlert | null>(null);
  const prevLiveCloseRef = useRef<{ symbol: string; close: number } | null>(null);
  const [themeTokens, setThemeTokens] = useState<ThemeTokens>(() => {
    const s = loadStoredThemeState();
    return resolveThemeTokens(s.themeId, s.customPalette);
  });

  useEffect(() => {
    const onThemeChange = (e: Event) => {
      const detail = (e as CustomEvent<ThemeTokens>).detail;
      if (detail) setThemeTokens(detail);
    };
    window.addEventListener(THEME_CHANGE_EVENT, onThemeChange);
    return () => window.removeEventListener(THEME_CHANGE_EVENT, onThemeChange);
  }, []);

  // Drag-pan & right price-axis vertical zoom refs
  const panDragRef = useRef<{
    active: boolean;
    mode: "plot" | "yaxis";
    startX: number;
    startY: number;
    startOffset: number;
    startYScale: number;
    startYPanFrac: number;
  }>({
    active: false,
    mode: "plot",
    startX: 0,
    startY: 0,
    startOffset: 0,
    startYScale: 1,
    startYPanFrac: 0,
  });

  // 2-finger touch pinch-to-zoom state
  const pinchRef = useRef<{
    active: boolean;
    startDist: number;
    startVisibleCount: number;
    startPanOffset: number;
    anchorFraction: number;
  }>({
    active: false,
    startDist: 0,
    startVisibleCount: DEFAULT_VISIBLE_BARS,
    startPanOffset: 0,
    anchorFraction: 0.5,
  });

  // TradingView-style long-press touch crosshair lock (260ms hold -> scrub OHLC HUD)
  const [touchCrosshairActive, setTouchCrosshairActive] = useState(false);
  const [landscapeLocked, setLandscapeLocked] = useState(false);
  const touchCrosshairRef = useRef<{
    active: boolean;
    timerId: number | null;
    startX: number;
    startY: number;
    lastBarIdx: number | null;
  }>({
    active: false,
    timerId: null,
    startX: 0,
    startY: 0,
    lastBarIdx: null,
  });

  const cancelTouchCrosshairTimer = useCallback(() => {
    if (touchCrosshairRef.current.timerId !== null) {
      window.clearTimeout(touchCrosshairRef.current.timerId);
      touchCrosshairRef.current.timerId = null;
    }
  }, []);

  // Prevent stuck panning/pinching/crosshair if user releases pointer outside the canvas
  useEffect(() => {
    const endDrag = () => {
      panDragRef.current.active = false;
      pinchRef.current.active = false;
      cancelTouchCrosshairTimer();
      if (touchCrosshairRef.current.active) {
        touchCrosshairRef.current.active = false;
        touchCrosshairRef.current.lastBarIdx = null;
        setTouchCrosshairActive(false);
        setHoverIdx(null);
        setHoverCoords(null);
      }
    };
    window.addEventListener("mouseup", endDrag);
    window.addEventListener("touchend", endDrag);
    window.addEventListener("touchcancel", endDrag);
    return () => {
      cancelTouchCrosshairTimer();
      window.removeEventListener("mouseup", endDrag);
      window.removeEventListener("touchend", endDrag);
      window.removeEventListener("touchcancel", endDrag);
    };
  }, [cancelTouchCrosshairTimer]);

  // Unlock orientation if user exits fullscreen
  useEffect(() => {
    if (!isFullscreen && landscapeLocked) {
      void toggleLandscapeOrientation(false);
      setLandscapeLocked(false);
    }
  }, [isFullscreen, landscapeLocked]);

  // Sync persisted drawings when symbol, timeframe, or cloud sync nonce changes
  useEffect(() => {
    setDrawings(loadDrawingsForScope(snapshot.symbol, snapshot.timeframe));
    setUndoStack([]);
    setDraftStart(null);
    setDraftPreview(null);
    setSelectedDrawingId(null);
    setPanOffset(0);
    setHoverIdx(null);
    setReplayState("off");
    setReplayCursor(null);
    setPickingReplayBar(false);
    setLineAlertBanner(null);
  }, [snapshot.symbol, snapshot.timeframe, drawingsSyncNonce]);

  // OpenTick Bar Replay playback timer (ticks smoothly at 750ms per step batch)
  useEffect(() => {
    if (replayState !== "playing") return;
    const id = window.setInterval(() => {
      setReplayCursor((prev) => {
        const cur = prev ?? Math.max(0, snapshot.bars.length - 1);
        const { nextCursor, reachedEnd } = stepReplayCursor(cur, replaySpeed, snapshot.bars.length);
        if (reachedEnd) {
          setReplayState("paused");
        }
        return nextCursor;
      });
    }, 750);
    return () => window.clearInterval(id);
  }, [replayState, replaySpeed, snapshot.bars.length]);

  // OpenTick Drawing-Line Price Cross Alert evaluation on live bars (runs even during replay using live price)
  useEffect(() => {
    const liveBars = snapshot.bars;
    if (liveBars.length === 0) return;
    const latest = liveBars[liveBars.length - 1];
    const prevRec = prevLiveCloseRef.current;
    prevLiveCloseRef.current = { symbol: snapshot.symbol, close: latest.close };

    if (!prevRec || prevRec.symbol !== snapshot.symbol || prevRec.close === latest.close) {
      return;
    }

    const hasAlertable = drawings.some(
      (d) => d.alertEnabled && (d.type === "hline" || d.type === "trendline")
    );
    if (!hasAlertable) return;

    const nowSec = Math.floor(Date.now() / 1000);
    const { fired, updatedDrawings } = evaluateDrawingLineAlerts({
      drawings,
      prevPrice: prevRec.close,
      currentPrice: latest.close,
      nowSec,
    });
    if (fired.length > 0) {
      triggerHaptic("warning");
      setLineAlertBanner(fired[0]);
      setDrawings(updatedDrawings);
      saveDrawingsForScope(snapshot.symbol, snapshot.timeframe, updatedDrawings);
    }
  }, [snapshot.bars, snapshot.symbol, snapshot.timeframe, drawings]);

  const commitDrawings = useCallback(
    (next: ChartDrawing[]) => {
      setUndoStack((prev) => [...prev.slice(-19), drawings]);
      setDrawings(next);
      saveDrawingsForScope(snapshot.symbol, snapshot.timeframe, next);
      onDrawingsCommitted?.(snapshot.symbol, snapshot.timeframe, next);
    },
    [drawings, snapshot.symbol, snapshot.timeframe, onDrawingsCommitted]
  );

  const handleUndo = useCallback(() => {
    setUndoStack((prev) => {
      if (prev.length === 0) return prev;
      const last = prev[prev.length - 1];
      setDrawings(last);
      saveDrawingsForScope(snapshot.symbol, snapshot.timeframe, last);
      onDrawingsCommitted?.(snapshot.symbol, snapshot.timeframe, last);
      return prev.slice(0, -1);
    });
  }, [snapshot.symbol, snapshot.timeframe, onDrawingsCommitted]);

  const handleClearDrawings = useCallback(() => {
    if (drawings.length === 0) return;
    commitDrawings([]);
    setSelectedDrawingId(null);
  }, [drawings.length, commitDrawings]);

  // Keyboard shortcuts: +/- zoom, Left/Right pan, 0/Home reset, F fullscreen, M magnet, Ctrl+Z undo, Delete/Escape
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      ) {
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") {
        e.preventDefault();
        handleUndo();
      } else if (e.key === "Escape") {
        if (activeTool !== "none" || drawMenuOpen) {
          setDraftStart(null);
          setDraftPreview(null);
          setDrawMenuOpen(false);
          setActiveTool("none");
          setSelectedDrawingId(null);
        } else if (isFullscreen) {
          setIsFullscreen(false);
        }
      } else if ((e.key === "Delete" || e.key === "Backspace") && selectedDrawingId) {
        e.preventDefault();
        commitDrawings(drawings.filter((d) => d.id !== selectedDrawingId));
        setSelectedDrawingId(null);
      } else if (!e.ctrlKey && !e.metaKey && !e.altKey) {
        const total = snapshot.bars.length;
        if (total <= 0) return;
        if (e.key === "+" || e.key === "=") {
          e.preventDefault();
          const cur = viewportRef.current;
          const next = zoomViewportAtAnchor({
            visibleCount: cur.visibleCount,
            panOffset: cur.panOffset,
            totalBars: total,
            zoomFactor: 0.8,
            anchorFraction: 0.85,
          });
          setVisibleCount(next.visibleCount);
          setPanOffset(next.panOffset);
        } else if (e.key === "-") {
          e.preventDefault();
          const cur = viewportRef.current;
          const next = zoomViewportAtAnchor({
            visibleCount: cur.visibleCount,
            panOffset: cur.panOffset,
            totalBars: total,
            zoomFactor: 1.25,
            anchorFraction: 0.85,
          });
          setVisibleCount(next.visibleCount);
          setPanOffset(next.panOffset);
        } else if (e.key === "ArrowLeft") {
          e.preventDefault();
          const cur = viewportRef.current;
          const step = Math.max(2, Math.round(cur.visibleCount * 0.1));
          const clamped = clampViewport(cur.visibleCount, cur.panOffset + step, total);
          setPanOffset(clamped.panOffset);
        } else if (e.key === "ArrowRight") {
          e.preventDefault();
          const cur = viewportRef.current;
          const step = Math.max(2, Math.round(cur.visibleCount * 0.1));
          const clamped = clampViewport(cur.visibleCount, cur.panOffset - step, total);
          setPanOffset(clamped.panOffset);
        } else if (e.key === "0" || e.key === "Home") {
          setVisibleCount(DEFAULT_VISIBLE_BARS);
          setPanOffset(0);
          setYScale(1);
          setYPanFrac(0);
          setAutoScale(true);
        } else if (e.key.toLowerCase() === "f") {
          setIsFullscreen((v) => !v);
        } else if (e.key.toLowerCase() === "m") {
          setMagnetEnabled((v) => !v);
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [handleUndo, selectedDrawingId, drawings, commitDrawings, activeTool, drawMenuOpen, isFullscreen, snapshot.bars.length]);

  const applyPreset = (preset: LayerPreset) => {
    setActivePreset(preset);
    if (preset === "clean") {
      setShowTradeBox(true);
      setShowLiquidityGrabs(true);
      setShowStructure(true);
      setShowStructureFvg(true);
      setShowAllRawFvgs(false);
      setShowSwingCallouts(false);
      setShowZones(false);
      setShowVolumeProfile(false);
      setShowLevels(false);
      setShowLiquidity(false);
      setShowIfvg(false);
      setShowMirzaOb(false);
      setShowPredictCone(false);
    } else if (preset === "mirza") {
      setShowStructure(true);
      setShowStructureFvg(true);
      setShowAllRawFvgs(false);
      setShowSwingCallouts(true);
      setShowZones(true);
      setShowVolumeProfile(false);
      setShowLevels(true);
      setShowLiquidity(false);
      setShowIfvg(false);
      setShowMirzaOb(true);
      setShowPredictCone(true);
    } else if (preset === "ifvg") {
      setShowStructure(true);
      setShowStructureFvg(true);
      setShowAllRawFvgs(false);
      setShowSwingCallouts(true);
      setShowZones(false);
      setShowVolumeProfile(false);
      setShowLevels(true);
      setShowLiquidity(false);
      setShowIfvg(true);
      setShowMirzaOb(false);
      setShowPredictCone(true);
    } else if (preset === "liquidity") {
      setShowStructure(true);
      setShowStructureFvg(true);
      setShowAllRawFvgs(false);
      setShowSwingCallouts(true);
      setShowZones(false);
      setShowVolumeProfile(true);
      setShowLevels(true);
      setShowLiquidity(true);
      setShowIfvg(false);
      setShowMirzaOb(false);
      setShowPredictCone(false);
    } else {
      setShowStructure(true);
      setShowStructureFvg(true);
      setShowAllRawFvgs(true);
      setShowSwingCallouts(true);
      setShowZones(true);
      setShowVolumeProfile(true);
      setShowLevels(true);
      setShowLiquidity(true);
      setShowIfvg(true);
      setShowMirzaOb(true);
      setShowPredictCone(true);
    }
  };

  // Auto-pan chart if user clicks an audited historical signal in SignalAuditorPanel
  useEffect(() => {
    if (!highlightedAuditSignal || snapshot.bars.length === 0) return;
    const total = snapshot.bars.length;
    const targetEnd = Math.min(total, highlightedAuditSignal.barIndex + 32);
    const nextOffset = Math.max(0, total - targetEnd);
    setPanOffset(nextOffset);
  }, [highlightedAuditSignal, snapshot.bars.length]);

  // Auto-pan chart if user clicks an Arena trade to inspect entry/SL/TP
  useEffect(() => {
    if (!highlightedArenaTrade || snapshot.bars.length === 0) return;
    if (highlightedArenaTrade.symbol !== snapshot.symbol) return;
    const bars = snapshot.bars;
    let bestIdx = bars.length - 1;
    let bestDiff = Infinity;
    for (let i = 0; i < bars.length; i++) {
      const diff = Math.abs(bars[i].time - highlightedArenaTrade.openedBarTime);
      if (diff < bestDiff) {
        bestDiff = diff;
        bestIdx = i;
      }
    }
    const total = bars.length;
    const targetEnd = Math.min(total, bestIdx + 36);
    setPanOffset(Math.max(0, total - targetEnd));
  }, [highlightedArenaTrade, snapshot.bars, snapshot.symbol]);

  // Responsive ResizeObserver (dominant chart height + full-viewport height in fullscreen mode)
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const updateSize = () => {
      const w = Math.max(300, Math.floor(el.clientWidth));
      const isCompactMobile = w < 640;
      const h = isFullscreen
        ? Math.max(380, Math.floor(window.innerHeight - (isCompactMobile ? 128 : 155)))
        : showRsiPane
          ? isCompactMobile
            ? 425
            : 590
          : isCompactMobile
            ? 350
            : 510;
      setSize({ width: w, height: h });
    };
    updateSize();
    const ro = new ResizeObserver(updateSize);
    ro.observe(el);
    window.addEventListener("resize", updateSize);
    return () => {
      ro.disconnect();
      window.removeEventListener("resize", updateSize);
    };
  }, [showRsiPane, isFullscreen]);

  const bars = useMemo(
    () =>
      replayState !== "off" && replayCursor !== null
        ? snapshot.bars.slice(0, Math.max(15, Math.min(snapshot.bars.length, replayCursor + 1)))
        : snapshot.bars,
    [snapshot.bars, replayState, replayCursor]
  );
  const totalBars = bars.length;

  // Strictly causal Liquidity Grab ("گرب سقف و کف") + BOS + FVG setup detector
  const liquidityGrabAnalysis = useMemo(() => analyzeLiquidityGrabSetup(bars), [bars]);

  // Unified TradingView-style Position Box source (SL crimson, 1.0R emerald, white entry, blue tp1.5)
  const activePositionBox = useMemo<ChartPositionBox | null>(() => {
    if (bars.length === 0) return null;
    const lastIdx = bars.length - 1;
    const findClosestBarIdx = (timeSec: number) => findClosestBarIndex(bars, timeSec);

    if (highlightedArenaTrade && highlightedArenaTrade.symbol === snapshot.symbol) {
      const anchorIndex = findClosestBarIdx(highlightedArenaTrade.openedBarTime);
      return buildChartPositionBox({
        id: `arena-${highlightedArenaTrade.id}`,
        side: highlightedArenaTrade.side,
        anchorIndex,
        entryPrice: highlightedArenaTrade.entryPrice,
        stopPrice: highlightedArenaTrade.stopPrice,
        tp1_5Override: highlightedArenaTrade.takeProfitPrice,
        sourceLabelFa: `معامله AI (${highlightedArenaTrade.side})`,
        sourceLabelEn: `AI Trade (${highlightedArenaTrade.side})`,
      });
    }

    if (highlightedAlert) {
      return buildChartPositionBox({
        id: `alert-${highlightedAlert.id}`,
        side: highlightedAlert.direction === "BULLISH" ? "LONG" : "SHORT",
        anchorIndex: Math.max(0, lastIdx - 10),
        entryPrice: highlightedAlert.entryPrice,
        stopPrice: highlightedAlert.invalidationLevel,
        tp1Override: highlightedAlert.target1R,
        tp2Override: highlightedAlert.target2R,
        sourceLabelFa: highlightedAlert.setupName,
        sourceLabelEn: highlightedAlert.setupName,
      });
    }

    if (tradeLevels && tradeLevels.action !== "HOLD") {
      const anchor = liquidityGrabAnalysis.setupBox
        ? Math.max(0, Math.min(lastIdx - 3, liquidityGrabAnalysis.setupBox.anchorIndex))
        : Math.max(0, lastIdx - 12);
      return buildChartPositionBox({
        id: `verdict-${tradeLevels.action}-${anchor}`,
        side: tradeLevels.action === "BUY" ? "LONG" : "SHORT",
        anchorIndex: anchor,
        entryPrice: tradeLevels.entryAnchor,
        stopPrice: tradeLevels.invalidationLevel,
        tp1_5Override: tradeLevels.target1_5R,
        tp2Override: tradeLevels.target2R,
        sourceLabelFa: tradeLevels.action === "BUY" ? "پوزیشن خرید ربات" : "پوزیشن فروش ربات",
        sourceLabelEn: tradeLevels.action === "BUY" ? "Bot Long Plan" : "Bot Short Plan",
      });
    }

    if (liquidityGrabAnalysis.setupBox) {
      return liquidityGrabAnalysis.setupBox;
    }

    if (showArenaOverlay && arenaChampionPosition && arenaChampionPosition.symbol === snapshot.symbol) {
      const anchorIndex = findClosestBarIdx(arenaChampionPosition.openedBarTime);
      return buildChartPositionBox({
        id: `champ-${arenaChampionPosition.id}`,
        side: arenaChampionPosition.side,
        anchorIndex,
        entryPrice: arenaChampionPosition.entryPrice,
        stopPrice: arenaChampionPosition.stopPrice,
        tp1_5Override: arenaChampionPosition.takeProfitPrice,
        sourceLabelFa: "معامله قهرمان AI",
        sourceLabelEn: "AI Champion Position",
      });
    }

    return null;
  }, [
    bars,
    snapshot.symbol,
    highlightedArenaTrade,
    highlightedAlert,
    tradeLevels,
    liquidityGrabAnalysis.setupBox,
    showArenaOverlay,
    arenaChampionPosition,
  ]);

  const { startIdx, endIdx } = useMemo(() => {
    const clamped = clampViewport(visibleCount, panOffset, totalBars, MIN_VISIBLE_BARS);
    const end = totalBars - clamped.panOffset;
    const start = Math.max(0, end - clamped.visibleCount);
    return { startIdx: start, endIdx: end };
  }, [totalBars, visibleCount, panOffset]);

  // Compute plot metrics identically for rendering and pointer conversion
  const chartGeom = useMemo(() => {
    const W = size.width;
    const H = size.height;
    const padLeft = 12;
    const padRight = 92;
    const padTop = 22;
    const padBottom = 28;
    const rsiHeight = showRsiPane ? 96 : 0;
    const rsiGap = showRsiPane ? 14 : 0;
    const priceHeight = H - padTop - padBottom - rsiHeight - rsiGap;
    const plotW = W - padLeft - padRight;

    const slice = bars.slice(startIdx, endIdx);
    const count = slice.length;
    const futureSlots =
      panOffset === 0 && showPredictCone && (snapshot.mlForecast.predictions?.length ?? 0) > 0
        ? 13
        : 0;
    const totalSlots = count + futureSlots;
    let minP = Infinity;
    let maxP = -Infinity;
    let maxVol = 0;

    for (const b of slice) {
      if (b.low < minP) minP = b.low;
      if (b.high > maxP) maxP = b.high;
      if (b.volume > maxVol) maxVol = b.volume;
    }
    if (!Number.isFinite(minP) || !Number.isFinite(maxP)) {
      minP = 3400;
      maxP = 3600;
    }
    const candleSpan = Math.max(1e-6, maxP - minP);
    const maxExpand = candleSpan * 1.15;
    const expandBound = (val: number) => {
      if (!Number.isFinite(val) || val <= 0) return;
      if (val < minP && minP - val <= maxExpand) minP = val;
      if (val > maxP && val - maxP <= maxExpand) maxP = val;
    };
    if (showTradeBox && activePositionBox && !highlightedAuditSignal) {
      expandBound(activePositionBox.entryPrice);
      expandBound(activePositionBox.stopPrice);
      expandBound(activePositionBox.tp1Price);
      expandBound(activePositionBox.tp1_5Price);
      expandBound(activePositionBox.tp2Price);
    }
    if (showLevels && !highlightedAuditSignal) {
      if (highlightedAlert) {
        expandBound(highlightedAlert.invalidationLevel);
        expandBound(highlightedAlert.target1R);
        expandBound(highlightedAlert.target2R);
      } else if (tradeLevels && tradeLevels.action !== "HOLD") {
        expandBound(tradeLevels.invalidationLevel);
        expandBound(tradeLevels.target1_5R);
        expandBound(tradeLevels.target2R);
        expandBound(tradeLevels.zoneLow);
        expandBound(tradeLevels.zoneHigh);
        expandBound(tradeLevels.entryAnchor);
      } else if (unifiedVerdict && unifiedVerdict.direction !== "NEUTRAL") {
        expandBound(unifiedVerdict.invalidationLevel);
        expandBound(unifiedVerdict.target1_5R);
        expandBound(unifiedVerdict.target2R);
        expandBound(unifiedVerdict.zoneLow);
        expandBound(unifiedVerdict.zoneHigh);
      }
    }
    if (highlightedAuditSignal) {
      minP = Math.min(
        minP,
        highlightedAuditSignal.invalidationLevel,
        highlightedAuditSignal.target2R
      );
      maxP = Math.max(
        maxP,
        highlightedAuditSignal.invalidationLevel,
        highlightedAuditSignal.target2R
      );
    }
    const activeArenaPlot =
      highlightedArenaTrade && highlightedArenaTrade.symbol === snapshot.symbol
        ? highlightedArenaTrade
        : showArenaOverlay && arenaChampionPosition && arenaChampionPosition.symbol === snapshot.symbol
          ? arenaChampionPosition
          : null;
    if (activeArenaPlot) {
      expandBound(activeArenaPlot.entryPrice);
      expandBound(activeArenaPlot.stopPrice);
      expandBound(activeArenaPlot.takeProfitPrice);
      if (activeArenaPlot.exitPrice) expandBound(activeArenaPlot.exitPrice);
    }
    if (showVolumeProfile && snapshot.volumeProfile.bins.length > 0) {
      minP = Math.min(minP, snapshot.volumeProfile.val);
      maxP = Math.max(maxP, snapshot.volumeProfile.vah);
    }
    if (showPredictCone && snapshot.mlForecast.predictions?.length && panOffset === 0) {
      for (const pred of snapshot.mlForecast.predictions) {
        if (Number.isFinite(pred.predictedPriceLow)) minP = Math.min(minP, pred.predictedPriceLow);
        if (Number.isFinite(pred.predictedPriceHigh)) maxP = Math.max(maxP, pred.predictedPriceHigh);
      }
    }
    const rawSpan = Math.max(1e-6, maxP - minP);
    const baseMinP = minP - rawSpan * 0.12;
    const baseMaxP = maxP + rawSpan * 0.12;
    const transformed = autoScale
      ? { minP: baseMinP, maxP: baseMaxP, span: Math.max(1e-6, baseMaxP - baseMinP) }
      : applyVerticalPriceTransform({ baseMinP, baseMaxP, yScale, yPanFrac });
    minP = transformed.minP;
    maxP = transformed.maxP;
    const span = transformed.span;

    return {
      W,
      H,
      padLeft,
      padRight,
      padTop,
      padBottom,
      rsiHeight,
      rsiGap,
      priceHeight,
      plotW,
      slice,
      count,
      futureSlots,
      totalSlots,
      minP,
      maxP,
      maxVol,
      span,
    };
  }, [
    size,
    showRsiPane,
    bars,
    startIdx,
    endIdx,
    panOffset,
    autoScale,
    yScale,
    yPanFrac,
    showTradeBox,
    activePositionBox,
    showPredictCone,
    snapshot.mlForecast.predictions,
    showLevels,
    tradeLevels,
    unifiedVerdict,
    highlightedAlert,
    highlightedAuditSignal,
    arenaChampionPosition,
    highlightedArenaTrade,
    showArenaOverlay,
    snapshot.symbol,
    showVolumeProfile,
    snapshot.volumeProfile,
  ]);

  const activeBarIndex =
    hoverIdx !== null && hoverIdx >= 0 && hoverIdx < totalBars ? hoverIdx : totalBars - 1;
  const activeBar = bars[activeBarIndex];
  const prevRefBar = bars[Math.max(0, activeBarIndex - 1)];
  const barPctChange =
    activeBar && prevRefBar && prevRefBar.close > 0
      ? ((activeBar.close - prevRefBar.close) / prevRefBar.close) * 100
      : 0;
  const activeRsi = snapshot.indicators.rsi14[activeBarIndex];
  const activeRvol = snapshot.indicators.rvol20[activeBarIndex];
  const activeEma20 = snapshot.indicators.ema20[activeBarIndex];
  const activeEma50 = snapshot.indicators.ema50[activeBarIndex];

  // Cursor-anchored mouse-wheel zoom + trackpad horizontal pan (non-passive so page doesn't scroll)
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || totalBars === 0) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const rect = canvas.getBoundingClientRect();
      const cur = viewportRef.current;

      // Horizontal trackpad swipe or Shift + Wheel pans time left/right
      if (e.shiftKey || (Math.abs(e.deltaX) > Math.abs(e.deltaY) && Math.abs(e.deltaX) > 2)) {
        const horizDelta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
        const barStep = Math.max(1, Math.round((Math.abs(horizDelta) / 48) * Math.max(2, cur.visibleCount * 0.06)));
        const dir = horizDelta > 0 ? -1 : 1; // swipe right / shift+scroll down moves toward newer bars
        const clamped = clampViewport(cur.visibleCount, cur.panOffset + dir * barStep, totalBars, MIN_VISIBLE_BARS);
        setPanOffset(clamped.panOffset);
        return;
      }

      // Smooth cursor-anchored zoom (pin the exact candle under the cursor)
      const relX = e.clientX - rect.left;
      const plotW = Math.max(1, rect.width - 104);
      const anchorFraction = Math.max(0.02, Math.min(0.98, (relX - 12) / plotW));
      const clampedDelta = Math.max(-180, Math.min(180, e.deltaY));
      const zoomFactor = Math.exp(clampedDelta * 0.0016);
      const next = zoomViewportAtAnchor({
        visibleCount: cur.visibleCount,
        panOffset: cur.panOffset,
        totalBars,
        zoomFactor,
        anchorFraction,
        minBars: MIN_VISIBLE_BARS,
      });
      setVisibleCount(next.visibleCount);
      setPanOffset(next.panOffset);
    };
    canvas.addEventListener("wheel", onWheel, { passive: false });
    return () => canvas.removeEventListener("wheel", onWheel);
  }, [totalBars]);

  // Coordinate helpers for drawings & hover
  const timeToX = useCallback(
    (timeSec: number): number => {
      const { padLeft, plotW, count, totalSlots } = chartGeom;
      const slots = totalSlots || count;
      if (slots <= 0 || totalBars === 0) return padLeft;
      const stepX = plotW / slots;
      const bestIdx = findClosestBarIndex(bars, timeSec);
      const stepSec =
        totalBars > 1 ? Math.max(60, bars[totalBars - 1].time - bars[totalBars - 2].time) : 3600;
      const fractionalShift = (timeSec - bars[bestIdx].time) / stepSec;
      return padLeft + (bestIdx + fractionalShift - startIdx + 0.5) * stepX;
    },
    [chartGeom, totalBars, bars, startIdx]
  );

  const xyToPoint = useCallback(
    (clientX: number, clientY: number): ChartDrawingPoint | null => {
      const canvas = canvasRef.current;
      if (!canvas || totalBars === 0) return null;
      const rect = canvas.getBoundingClientRect();
      const x = clientX - rect.left;
      const y = clientY - rect.top;
      const { padLeft, padTop, plotW, priceHeight, count, totalSlots, minP, maxP, span } = chartGeom;
      const slots = totalSlots || count;
      if (slots <= 0) return null;
      const clampedX = Math.max(padLeft, Math.min(padLeft + plotW, x));
      const clampedY = Math.max(padTop, Math.min(padTop + priceHeight, y));
      const stepX = plotW / slots;
      const relIdx = Math.round((clampedX - padLeft) / stepX - 0.5);
      const globalIdx = Math.max(0, Math.min(totalBars - 1, startIdx + relIdx));
      let price = maxP - ((clampedY - padTop) / priceHeight) * span;

      // Magnet mode: snap drawing anchor cleanly to closest candle OHLC wick/body within 16px
      if (magnetEnabled && bars[globalIdx]) {
        const b = bars[globalIdx];
        const candidates = [b.high, b.low, b.open, b.close];
        let bestPrice = price;
        let bestDistPx = 16;
        for (const c of candidates) {
          const cy = padTop + ((maxP - c) / span) * priceHeight;
          const dist = Math.abs(cy - clampedY);
          if (dist < bestDistPx) {
            bestDistPx = dist;
            bestPrice = c;
          }
        }
        price = bestPrice;
      }

      return {
        time: bars[globalIdx].time,
        price: Math.max(minP, Math.min(maxP, price)),
      };
    },
    [chartGeom, totalBars, startIdx, bars, magnetEnabled]
  );

  // Main Canvas Draw Loop
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || totalBars === 0) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const {
      W,
      H,
      padLeft,
      padTop,
      padBottom,
      rsiHeight,
      rsiGap,
      priceHeight,
      plotW,
      slice,
      count,
      minP,
      maxP,
      maxVol,
      span,
    } = chartGeom;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const targetW = Math.floor(W * dpr);
    const targetH = Math.floor(H * dpr);
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    ctx.fillStyle = themeTokens.chartBg;
    ctx.fillRect(0, 0, W, H);
    if (count === 0) return;

    const bullMain = themeTokens.chartBull;
    const bearMain = themeTokens.chartBear;
    const bullInk = themeTokens.accentJadeInk;
    const bearInk = themeTokens.accentCrimsonInk;
    const amberInk = themeTokens.accentAmberInk;
    const labelBoxBg = themeTokens.chartLabelBg;
    const neutralPillInk = themeTokens.isDark ? "#38BDF8" : "#0369A1";
    const swingPillStroke = themeTokens.isDark ? "rgba(148, 163, 184, 0.45)" : themeTokens.borderStrong;
    const rsiBorder = themeTokens.borderHairline;
    const rsiMid = themeTokens.chartGrid;

    const priceToY = (p: number) => padTop + ((maxP - p) / span) * priceHeight;
    const stepX = plotW / (chartGeom.totalSlots || count);
    const idxToX = (globalIdx: number) => padLeft + (globalIdx - startIdx + 0.5) * stepX;

    // 1. Subtle Symbol Watermark
    ctx.save();
    ctx.fillStyle = themeTokens.chartWatermark;
    ctx.font = "700 32px 'Rubik', ui-sans-serif, system-ui, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(
      `${snapshot.symbol} · ${snapshot.timeframe.toUpperCase()}`,
      padLeft + plotW / 2,
      padTop + priceHeight * 0.48
    );
    ctx.restore();

    // 2. Crisp Horizontal + Subtle Vertical Gridlines + Right Price Axis (collision-guarded against live/hover pills)
    const lastClosedForGrid = bars[totalBars - 1];
    const currentPriceY = lastClosedForGrid ? Math.round(priceToY(lastClosedForGrid.close)) + 0.5 : null;
    const hoverAxisY =
      hoverIdx !== null && hoverIdx >= startIdx && hoverIdx < endIdx && hoverCoords
        ? Math.round(Math.max(padTop, Math.min(padTop + priceHeight, hoverCoords.y))) + 0.5
        : null;

    ctx.strokeStyle = themeTokens.chartGrid;
    ctx.lineWidth = 1;
    // Subtle vertical time guides
    const vCount = Math.min(6, Math.max(3, Math.floor(plotW / 125)));
    if (count > 2) {
      ctx.save();
      ctx.globalAlpha = 0.45;
      for (let t = 0; t < vCount; t++) {
        const localIdx = Math.min(count - 1, Math.round((t * (count - 1)) / (vCount - 1)));
        const vx = Math.round(idxToX(startIdx + localIdx)) + 0.5;
        if (vx <= padLeft + 4 || vx >= padLeft + plotW - 4) continue;
        ctx.beginPath();
        ctx.moveTo(vx, padTop);
        ctx.lineTo(vx, H - padBottom);
        ctx.stroke();
      }
      ctx.restore();
    }

    ctx.font = "11px 'IBM Plex Mono', ui-monospace, SFMono-Regular, Menlo, monospace";
    ctx.fillStyle = themeTokens.chartAxisText;
    ctx.textAlign = "left";
    const gridSteps = 5;
    for (let g = 0; g <= gridSteps; g++) {
      const p = minP + (span * g) / gridSteps;
      const y = Math.round(priceToY(p)) + 0.5;
      ctx.beginPath();
      ctx.moveTo(padLeft, y);
      ctx.lineTo(padLeft + plotW, y);
      ctx.stroke();
      const nearLive = currentPriceY !== null && Math.abs(y - currentPriceY) < 13;
      const nearHover = hoverAxisY !== null && Math.abs(y - hoverAxisY) < 13;
      if (!nearLive && !nearHover) {
        ctx.fillText(fmtPrice(p), padLeft + plotW + 6, y + 3.5);
      }
    }

    // Clean vertical divider between plot area and right price axis
    ctx.save();
    ctx.strokeStyle = themeTokens.borderHairline;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(padLeft + plotW + 0.5, padTop);
    ctx.lineTo(padLeft + plotW + 0.5, H - padBottom);
    ctx.moveTo(padLeft, H - padBottom + 0.5);
    ctx.lineTo(W - 4, H - padBottom + 0.5);
    ctx.stroke();
    ctx.restore();

    // Shared vertical collision tracker for right-side price tags (Liquidity + Volume Profile)
    const rightTagYs: number[] = [];
    const reserveRightTagY = (y: number): boolean => {
      if (rightTagYs.some((oy) => Math.abs(oy - y) < 14)) return false;
      rightTagYs.push(y);
      return true;
    };

    // 3. Gold Institutional Liquidity Levels (optional preset)
    if (showLiquidity && snapshot.liquidity) {
      const liq = snapshot.liquidity;
      const drawLiq = (price: number | null, color: string, label: string, dash: number[]) => {
        if (price === null) return;
        const y = Math.round(priceToY(price)) + 0.5;
        if (y < padTop || y > padTop + priceHeight) return;
        ctx.save();
        ctx.strokeStyle = color;
        ctx.lineWidth = 1.1;
        ctx.setLineDash(dash);
        ctx.beginPath();
        ctx.moveTo(padLeft, y);
        ctx.lineTo(padLeft + plotW, y);
        ctx.stroke();
        ctx.restore();

        if (!reserveRightTagY(y)) return;
        ctx.font = "9.5px ui-monospace, SFMono-Regular, Menlo, monospace";
        const tw = ctx.measureText(label).width;
        ctx.fillStyle = labelBoxBg;
        ctx.fillRect(padLeft + plotW - tw - 10, y - 12, tw + 8, 11);
        ctx.fillStyle = color;
        ctx.textAlign = "right";
        ctx.fillText(label, padLeft + plotW - 6, y - 3);
      };

      drawLiq(liq.pdh, themeTokens.accentAmberInk, `PDH ${fmtPrice(liq.pdh ?? 0)}`, [6, 4]);
      drawLiq(liq.pdl, themeTokens.accentAmberInk, `PDL ${fmtPrice(liq.pdl ?? 0)}`, [6, 4]);
      drawLiq(liq.asiaHigh, neutralPillInk, "Asia H", [2, 3]);
      drawLiq(liq.asiaLow, neutralPillInk, "Asia L", [2, 3]);
      drawLiq(liq.nearestRound50Above, themeTokens.textSubtle, `$${liq.nearestRound50Above}`, [2, 6]);
      drawLiq(liq.nearestRound50Below, themeTokens.textSubtle, `$${liq.nearestRound50Below}`, [2, 6]);
    }

    // 4. Volume Profile (optional)
    if (showVolumeProfile && snapshot.volumeProfile.bins.length > 0) {
      const vp = snapshot.volumeProfile;
      const maxBinVol = Math.max(...vp.bins.map((b) => b.volume), 1);
      const vpWidth = Math.min(82, plotW * 0.14);

      for (const bin of vp.bins) {
        const yTop = priceToY(bin.priceHigh);
        const yBot = priceToY(bin.priceLow);
        if (yBot < padTop || yTop > padTop + priceHeight) continue;
        const barW = (bin.volume / maxBinVol) * vpWidth;
        ctx.fillStyle = bin.inValueArea
          ? "rgba(56, 189, 248, 0.15)"
          : "rgba(100, 116, 139, 0.10)";
        ctx.fillRect(
          padLeft + plotW - barW,
          Math.max(padTop, yTop),
          barW,
          Math.max(1.5, Math.min(padTop + priceHeight, yBot) - Math.max(padTop, yTop) - 0.5)
        );
      }

      const drawVpLine = (price: number, color: string, label: string, dashed: boolean) => {
        const y = Math.round(priceToY(price)) + 0.5;
        if (y < padTop || y > padTop + priceHeight) return;
        ctx.save();
        ctx.strokeStyle = color;
        ctx.lineWidth = dashed ? 1 : 1.25;
        if (dashed) ctx.setLineDash([4, 4]);
        ctx.beginPath();
        ctx.moveTo(padLeft, y);
        ctx.lineTo(padLeft + plotW, y);
        ctx.stroke();
        ctx.restore();

        if (!reserveRightTagY(y)) return;
        ctx.font = "10px ui-monospace, SFMono-Regular, Menlo, monospace";
        const tw = ctx.measureText(label).width;
        ctx.fillStyle = labelBoxBg;
        ctx.fillRect(padLeft + plotW - tw - 8, y - 13, tw + 6, 12);
        ctx.fillStyle = color;
        ctx.textAlign = "right";
        ctx.fillText(label, padLeft + plotW - 5, y - 4);
      };

      drawVpLine(vp.poc, themeTokens.accentAmberInk, `POC ${fmtPrice(vp.poc)}`, false);
      drawVpLine(vp.vah, neutralPillInk, "VAH", true);
      drawVpLine(vp.val, neutralPillInk, "VAL", true);
    }

    // 5. Structure-Linked FVG Boxes (Clean SMC default) + Optional Order Blocks / Raw Noise FVGs
    const fvgLabelYOccupied: number[] = [];
    const renderZone = (z: (typeof snapshot.zones)[number], isRawNoise: boolean) => {
      const endBar = z.mitigated && z.mitigatedAtIndex !== null ? z.mitigatedAtIndex : endIdx - 1;
      if (z.startIndex >= endIdx || endBar < startIdx) return;

      const x1 = Math.max(padLeft, idxToX(z.startIndex));
      const x2 =
        z.mitigated && z.mitigatedAtIndex !== null
          ? Math.min(padLeft + plotW, idxToX(z.mitigatedAtIndex))
          : padLeft + plotW;
      if (x2 <= x1) return;

      const yTop = Math.max(padTop, priceToY(z.top));
      const yBot = Math.min(padTop + priceHeight, priceToY(z.bottom));
      if (yBot <= yTop) return;

      const isBull = z.direction === "BULLISH";
      const isFresh = z.lifecycle === "FRESH" || !z.mitigated;

      if (isRawNoise) {
        ctx.fillStyle = isBull ? "rgba(16, 185, 129, 0.04)" : "rgba(244, 63, 94, 0.04)";
        ctx.fillRect(x1, yTop, x2 - x1, Math.max(2, yBot - yTop));
        ctx.strokeStyle = isBull ? "rgba(16, 185, 129, 0.18)" : "rgba(244, 63, 94, 0.18)";
        ctx.lineWidth = 0.6;
        ctx.strokeRect(x1, yTop, x2 - x1, Math.max(2, yBot - yTop));
        return;
      }

      ctx.fillStyle = isBull
        ? isFresh
          ? "rgba(16, 185, 129, 0.14)"
          : "rgba(16, 185, 129, 0.07)"
        : isFresh
          ? "rgba(244, 63, 94, 0.14)"
          : "rgba(244, 63, 94, 0.07)";
      ctx.fillRect(x1, yTop, x2 - x1, Math.max(3, yBot - yTop));

      ctx.strokeStyle = isBull
        ? isFresh
          ? "rgba(52, 211, 153, 0.58)"
          : "rgba(52, 211, 153, 0.28)"
        : isFresh
          ? "rgba(251, 113, 133, 0.58)"
          : "rgba(251, 113, 133, 0.28)";
      ctx.lineWidth = isFresh ? 1 : 0.75;
      ctx.strokeRect(x1, yTop, x2 - x1, Math.max(3, yBot - yTop));

      if (yBot - yTop >= 11) {
        const lblY = Math.min(padTop + priceHeight - 4, yTop + 11);
        const collides = fvgLabelYOccupied.some((oy) => Math.abs(oy - lblY) < 18);
        if (!collides) {
          fvgLabelYOccupied.push(lblY);
          const tag =
            z.kind === "ORDER_BLOCK"
              ? "OB"
              : z.isStructureLinked
                ? `${z.linkedStructureType ?? "BOS"}·FVG`
                : "FVG";
          ctx.font = "600 9.5px ui-monospace, SFMono-Regular, Menlo, monospace";
          const tw = ctx.measureText(tag).width;
          // Anchor toward the clear rightmost side of the zone box so candles near x1 never pierce the tag
          const preferredRight = Math.min(padLeft + plotW - tw - 10, x2 - tw - 8);
          const tx = Math.max(x1 + 4, preferredRight);
          ctx.fillStyle = labelBoxBg;
          ctx.fillRect(tx - 3, lblY - 9, tw + 6, 12);
          ctx.strokeStyle = isBull ? "rgba(52, 211, 153, 0.45)" : "rgba(251, 113, 133, 0.45)";
          ctx.lineWidth = 0.75;
          ctx.strokeRect(tx - 3, lblY - 9, tw + 6, 12);
          ctx.fillStyle = isBull ? bullInk : bearInk;
          ctx.textAlign = "left";
          ctx.fillText(tag, tx, lblY);
        }
      }
    };

    if (showAllRawFvgs) {
      for (const z of snapshot.zones.filter((zn) => zn.kind === "FVG" && !zn.isStructureLinked)) {
        renderZone(z, true);
      }
    }
    if (showStructureFvg) {
      const linked = snapshot.zones.filter(
        (z) => z.kind === "FVG" && z.isStructureLinked && z.lifecycle !== "INVALIDATED"
      );
      for (const z of linked.slice(-6)) {
        renderZone(z, false);
      }
    }
    if (showZones) {
      const obs = snapshot.zones.filter((z) => z.kind === "ORDER_BLOCK" && z.lifecycle !== "INVALIDATED");
      for (const z of obs.slice(-6)) {
        renderZone(z, false);
      }
    }

    // 6. Active IFVG V2 shaded rectangles
    if (showIfvg && snapshot.smcPlaybook.ifvgZones.length > 0) {
      for (const iz of snapshot.smcPlaybook.ifvgZones.slice(0, 2)) {
        if (iz.status === "EXPIRED") continue;
        const yTop = Math.max(padTop, priceToY(iz.upper));
        const yBot = Math.min(padTop + priceHeight, priceToY(iz.lower));
        if (yBot <= yTop) continue;
        const startBar = bars.findIndex((b) => b.time >= iz.invertedTime);
        const x1 = startBar >= startIdx && startBar < endIdx ? idxToX(startBar) : padLeft + plotW * 0.45;
        const x2 = padLeft + plotW;
        if (x2 <= x1) continue;

        const isBull = iz.invertedDirection === "BULLISH";
        ctx.save();
        ctx.fillStyle = isBull ? "rgba(56, 189, 248, 0.14)" : "rgba(168, 85, 247, 0.14)";
        ctx.fillRect(x1, yTop, x2 - x1, Math.max(3, yBot - yTop));
        ctx.strokeStyle = isBull ? "rgba(56, 189, 248, 0.7)" : "rgba(168, 85, 247, 0.7)";
        ctx.lineWidth = 1;
        ctx.setLineDash([4, 2]);
        ctx.strokeRect(x1, yTop, x2 - x1, Math.max(3, yBot - yTop));
        ctx.restore();

        const lblY = Math.min(padTop + priceHeight - 4, yTop + 11);
        if (!fvgLabelYOccupied.some((oy) => Math.abs(oy - lblY) < 14)) {
          fvgLabelYOccupied.push(lblY);
          const lblText = `${isBull ? "BULL" : "BEAR"} IFVG${iz.retested ? " ✓" : ""}`;
          ctx.font = "bold 9px ui-monospace, SFMono-Regular, Menlo, monospace";
          const tw = ctx.measureText(lblText).width;
          ctx.fillStyle = labelBoxBg;
          ctx.fillRect(x1 + 2, lblY - 9, tw + 6, 11);
          ctx.fillStyle = isBull ? neutralPillInk : (themeTokens.isDark ? "#D8B4FE" : "#7E22CE");
          ctx.textAlign = "left";
          ctx.fillText(lblText, x1 + 4, lblY);
        }
      }
    }

    // 7. Mirza 1H OB POI highlight
    if (showMirzaOb && snapshot.smcPlaybook.mirzaOb.active) {
      const m = snapshot.smcPlaybook.mirzaOb;
      const yTop = Math.max(padTop, priceToY(m.poiUpper));
      const yBot = Math.min(padTop + priceHeight, priceToY(m.poiLower));
      if (yBot > yTop) {
        ctx.save();
        ctx.fillStyle = "rgba(245, 158, 11, 0.11)";
        ctx.fillRect(padLeft + plotW * 0.55, yTop, plotW * 0.45, Math.max(3, yBot - yTop));
        ctx.strokeStyle = "rgba(245, 158, 11, 0.75)";
        ctx.lineWidth = 1;
        ctx.strokeRect(padLeft + plotW * 0.55, yTop, plotW * 0.45, Math.max(3, yBot - yTop));
        ctx.restore();

        const lblY = Math.min(padTop + priceHeight - 4, yTop + 11);
        if (!fvgLabelYOccupied.some((oy) => Math.abs(oy - lblY) < 14)) {
          fvgLabelYOccupied.push(lblY);
          const lblText = `Mirza 1H OB (${m.direction})`;
          ctx.font = "bold 9px ui-monospace, SFMono-Regular, Menlo, monospace";
          const tw = ctx.measureText(lblText).width;
          const tx = padLeft + plotW * 0.55 + 4;
          ctx.fillStyle = labelBoxBg;
          ctx.fillRect(tx - 2, lblY - 9, tw + 6, 11);
          ctx.fillStyle = amberInk;
          ctx.textAlign = "left";
          ctx.fillText(lblText, tx, lblY);
        }
      }
    }

    // 8. Subtle Bottom Volume Histogram
    const volMaxH = priceHeight * 0.14;
    const candleW = Math.max(2, Math.min(11, stepX * 0.68));
    for (let i = 0; i < count; i++) {
      const b = slice[i];
      const x = idxToX(startIdx + i);
      const vh = maxVol > 0 ? (b.volume / maxVol) * volMaxH : 0;
      const up = b.close >= b.open;
      ctx.fillStyle = up ? "rgba(16, 185, 129, 0.16)" : "rgba(244, 63, 94, 0.16)";
      ctx.fillRect(x - candleW / 2, padTop + priceHeight - vh, candleW, vh);
    }

    // 9. EMA 20 / 50 (only outside Clean SMC clutter, or subtle in all/mirza)
    if (activePreset !== "clean") {
      const drawEma = (series: (number | null)[], color: string) => {
        ctx.save();
        ctx.strokeStyle = color;
        ctx.lineWidth = 1.1;
        ctx.beginPath();
        let started = false;
        for (let i = startIdx; i < endIdx; i++) {
          const val = series[i];
          if (val === null) continue;
          const x = idxToX(i);
          const y = priceToY(val);
          if (!started) {
            ctx.moveTo(x, y);
            started = true;
          } else {
            ctx.lineTo(x, y);
          }
        }
        ctx.stroke();
        ctx.restore();
      };
      drawEma(snapshot.indicators.ema20, "rgba(56, 189, 248, 0.6)");
      drawEma(snapshot.indicators.ema50, "rgba(168, 85, 247, 0.45)");
    }

    // 10. Candlesticks
    for (let i = 0; i < count; i++) {
      const b = slice[i];
      const x = idxToX(startIdx + i);
      const up = b.close >= b.open;
      const color = up ? bullMain : bearMain;
      const yHigh = priceToY(b.high);
      const yLow = priceToY(b.low);
      const yOpen = priceToY(b.open);
      const yClose = priceToY(b.close);

      ctx.strokeStyle = color;
      ctx.lineWidth = 1.1;
      ctx.beginPath();
      ctx.moveTo(Math.round(x) + 0.5, yHigh);
      ctx.lineTo(Math.round(x) + 0.5, yLow);
      ctx.stroke();

      const bodyTop = Math.min(yOpen, yClose);
      const bodyH = Math.max(1.5, Math.abs(yClose - yOpen));
      ctx.fillStyle = color;
      ctx.fillRect(x - candleW / 2, bodyTop, candleW, bodyH);
    }

    // 11. Automatic Major Swing High / Low Price Callouts + Collision-Free BOS/CHoCH Labels
    const occupiedLabels: Array<{ x1: number; y1: number; x2: number; y2: number }> = [];

    if (showSwingCallouts) {
      const callouts = selectMajorSwingCallouts(
        snapshot.pivots,
        startIdx,
        endIdx,
        totalBars,
        7
      );
      ctx.font = "600 10px ui-monospace, SFMono-Regular, Menlo, monospace";

      for (const pv of callouts) {
        const cx = idxToX(pv.index);
        if (cx < padLeft + 26 || cx > padLeft + plotW - 26) continue;

        const priceText = fmtPrice(pv.price);
        const tw = ctx.measureText(priceText).width;
        const boxW = tw + 10;
        const boxH = 15;
        const anchorY = priceToY(pv.price);
        const isHigh = pv.kind === "HIGH";

        const boxX = Math.max(padLeft + 2, Math.min(padLeft + plotW - boxW - 2, cx - boxW / 2));
        const boxY = isHigh
          ? Math.max(padTop + 2, anchorY - 22)
          : Math.min(padTop + priceHeight - boxH - 2, anchorY + 7);

        const overlaps = occupiedLabels.some(
          (b) =>
            !(boxX + boxW + 4 < b.x1 || boxX - 4 > b.x2 || boxY + boxH + 3 < b.y1 || boxY - 3 > b.y2)
        );
        if (overlaps) continue;
        occupiedLabels.push({ x1: boxX, y1: boxY, x2: boxX + boxW, y2: boxY + boxH });

        ctx.fillStyle = isHigh ? themeTokens.textBody : themeTokens.textMuted;
        ctx.beginPath();
        if (isHigh) {
          ctx.moveTo(cx, anchorY - 2);
          ctx.lineTo(cx - 3.5, anchorY - 7);
          ctx.lineTo(cx + 3.5, anchorY - 7);
        } else {
          ctx.moveTo(cx, anchorY + 2);
          ctx.lineTo(cx - 3.5, anchorY + 7);
          ctx.lineTo(cx + 3.5, anchorY + 7);
        }
        ctx.closePath();
        ctx.fill();

        ctx.fillStyle = labelBoxBg;
        ctx.fillRect(boxX, boxY, boxW, boxH);
        ctx.strokeStyle = swingPillStroke;
        ctx.lineWidth = 0.8;
        ctx.strokeRect(boxX, boxY, boxW, boxH);

        ctx.fillStyle = themeTokens.textPrimary;
        ctx.textAlign = "center";
        ctx.fillText(priceText, boxX + boxW / 2, boxY + 11);
      }
    }

    // 12. BOS / CHoCH Horizontal Structural Breaks (thinned to major spaced breaks, collision-checked)
    if (showStructure) {
      const rawVisible = snapshot.structureEvents.filter(
        (ev) => ev.index >= startIdx && ev.index < endIdx
      );
      const spacedEvents: typeof rawVisible = [];
      for (const ev of rawVisible) {
        const prev = spacedEvents[spacedEvents.length - 1];
        if (!prev || ev.index - prev.index >= 5) {
          spacedEvents.push(ev);
        } else if (ev.type === "CHoCH" && prev.type !== "CHoCH") {
          spacedEvents[spacedEvents.length - 1] = ev;
        }
      }
      const visibleEvents = spacedEvents.slice(-4);
      for (const ev of visibleEvents) {
        const refIdx =
          ev.referencePivotIndex ??
          bars.findIndex((b) => b.time >= ev.referencePivotTime);
        const rawStart = refIdx >= 0 ? idxToX(refIdx) : idxToX(ev.index) - stepX * 9;
        const xStart = Math.max(padLeft, rawStart);
        const xEnd = Math.min(padLeft + plotW, idxToX(ev.index));
        if (xEnd - xStart < 10) continue;

        const y = Math.round(priceToY(ev.breakLevel)) + 0.5;
        if (y < padTop + 8 || y > padTop + priceHeight - 8) continue;

        const isChoch = ev.type === "CHoCH";
        const color = isChoch
          ? amberInk
          : ev.direction === "BULLISH"
            ? bullInk
            : bearInk;

        ctx.save();
        ctx.strokeStyle = color;
        ctx.lineWidth = 1.25;
        ctx.setLineDash([4, 3]);
        ctx.beginPath();
        ctx.moveTo(xStart, y);
        ctx.lineTo(xEnd, y);
        ctx.stroke();
        ctx.restore();

        const midX = (xStart + xEnd) / 2;
        ctx.font = "bold 9.5px ui-monospace, SFMono-Regular, Menlo, monospace";
        const tw = ctx.measureText(ev.type).width;
        const boxW = tw + 8;
        const boxH = 13;
        const candidates =
          ev.direction === "BULLISH"
            ? [y - 14, y + 3]
            : [y + 3, y - 14];

        for (const candTop of candidates) {
          const boxY = Math.max(padTop + 2, Math.min(padTop + priceHeight - boxH - 2, candTop));
          const boxX = midX - boxW / 2;
          const overlaps = occupiedLabels.some(
            (b) =>
              !(boxX + boxW + 3 < b.x1 || boxX - 3 > b.x2 || boxY + boxH + 2 < b.y1 || boxY - 2 > b.y2)
          );
          if (!overlaps) {
            occupiedLabels.push({ x1: boxX, y1: boxY, x2: boxX + boxW, y2: boxY + boxH });
            ctx.fillStyle = labelBoxBg;
            ctx.fillRect(boxX, boxY, boxW, boxH);
            ctx.fillStyle = color;
            ctx.textAlign = "center";
            ctx.fillText(ev.type, midX, boxY + 10);
            break;
          }
        }
      }
    }

    // 12.5. Swing Triangles (▲ cyan / ▼ coral) & Horizontal Sky-Blue Liquidity Grab Lines ("گرب سقف و کف")
    if (showLiquidityGrabs) {
      // Confirmed swing markers matching the TradingView reference screenshots
      for (const sm of liquidityGrabAnalysis.swingMarkers) {
        if (sm.index < startIdx || sm.index >= endIdx) continue;
        const cx = idxToX(sm.index);
        const y = priceToY(sm.price);
        if (y < padTop + 4 || y > padTop + priceHeight - 4) continue;
        ctx.save();
        ctx.beginPath();
        if (sm.kind === "LOW") {
          // Cyan upward triangle below swing low
          ctx.fillStyle = "#2DD4BF";
          ctx.moveTo(cx, y + 5);
          ctx.lineTo(cx - 3.6, y + 11);
          ctx.lineTo(cx + 3.6, y + 11);
        } else {
          // Coral downward triangle above swing high
          ctx.fillStyle = "#FB7185";
          ctx.moveTo(cx, y - 5);
          ctx.lineTo(cx - 3.6, y - 11);
          ctx.lineTo(cx + 3.6, y - 11);
        }
        ctx.closePath();
        ctx.fill();
        ctx.restore();
      }

      // Horizontal sky-blue sweep lines for Liquidity Grabs ("گرب سقف و کف")
      const visibleGrabs = liquidityGrabAnalysis.grabs
        .filter((g) => g.sweepIndex >= startIdx && g.pivotIndex < endIdx)
        .slice(-4);
      const grabLabelStart = Math.max(0, visibleGrabs.length - 2);
      visibleGrabs.forEach((g, gIdx) => {
        const x1 = Math.max(padLeft, idxToX(g.pivotIndex));
        const x2 = Math.min(padLeft + plotW, idxToX(Math.min(endIdx - 1, g.sweepIndex + 2)));
        if (x2 - x1 < 8) return;
        const y = Math.round(priceToY(g.levelPrice)) + 0.5;
        if (y < padTop + 6 || y > padTop + priceHeight - 6) return;

        ctx.save();
        ctx.strokeStyle = "#38BDF8";
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.moveTo(x1, y);
        ctx.lineTo(x2, y);
        ctx.stroke();

        // Highlight sweep wick contact dot
        const sx = Math.min(padLeft + plotW, idxToX(g.sweepIndex));
        ctx.fillStyle = "#38BDF8";
        ctx.beginPath();
        ctx.arc(sx, y, 2.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();

        // Collision-guarded label on the 2 most recent visible grabs
        if (gIdx >= grabLabelStart) {
          const text = isFa ? g.labelFa : g.labelEn;
          ctx.font = "600 9.5px ui-sans-serif, system-ui, sans-serif";
          const tw = ctx.measureText(text).width;
          const boxW = tw + 10;
          const boxH = 15;
          const boxX = Math.max(padLeft + 4, Math.min(padLeft + plotW - boxW - 4, (x1 + x2) / 2 - boxW / 2));
          const preferredY = g.kind === "HIGH_GRAB" ? y - boxH - 4 : y + 4;
          const boxY = Math.max(padTop + 2, Math.min(padTop + priceHeight - boxH - 2, preferredY));
          const overlaps = occupiedLabels.some(
            (b) =>
              !(boxX + boxW + 3 < b.x1 || boxX - 3 > b.x2 || boxY + boxH + 2 < b.y1 || boxY - 2 > b.y2)
          );
          if (!overlaps) {
            occupiedLabels.push({ x1: boxX, y1: boxY, x2: boxX + boxW, y2: boxY + boxH });
            ctx.fillStyle = labelBoxBg;
            ctx.fillRect(boxX, boxY, boxW, boxH);
            ctx.strokeStyle = "rgba(56, 189, 248, 0.7)";
            ctx.lineWidth = 0.85;
            ctx.strokeRect(boxX, boxY, boxW, boxH);
            ctx.fillStyle = "#38BDF8";
            ctx.textAlign = "center";
            ctx.fillText(text, boxX + boxW / 2, boxY + 10.8);
          }
        }
      });
    }

    // 12.8. TradingView-style Long/Short Risk-Reward Position Box (Entry, SL, TP1, TP2)
    if (showTradeBox && activePositionBox && !highlightedAuditSignal) {
      const box = activePositionBox;
      const clampedEntryY = Math.max(padTop, Math.min(padTop + priceHeight, priceToY(box.entryPrice)));
      const clampedSlY = Math.max(padTop, Math.min(padTop + priceHeight, priceToY(box.stopPrice)));
      const clampedTp15Y = Math.max(padTop + 4, Math.min(padTop + priceHeight - 4, priceToY(box.tp1_5Price)));
      const hasDistinctTp2 =
        Number.isFinite(box.tp2Price) &&
        box.tp2Price > 0 &&
        Math.abs(box.tp2Price - box.tp1_5Price) > box.riskDist * 0.12;
      const clampedTp2Y = hasDistinctTp2
        ? Math.max(padTop + 4, Math.min(padTop + priceHeight - 4, priceToY(box.tp2Price)))
        : clampedTp15Y;

      const anchorVisibleIdx = Math.max(startIdx + 2, Math.min(endIdx - 4, box.anchorIndex));
      const rawLeftX = idxToX(anchorVisibleIdx);
      const desiredW = Math.max(110, Math.min(250, stepX * 19));
      const boxRightX = Math.min(padLeft + plotW - 4, Math.max(rawLeftX + desiredW, padLeft + plotW * 0.8));
      const boxLeftX = Math.max(padLeft + 10, Math.min(rawLeftX, boxRightX - 96));
      const boxW = Math.max(72, boxRightX - boxLeftX);

      ctx.save();

      // Crimson Risk Zone (Entry -> Stop-Loss)
      const riskTop = Math.min(clampedEntryY, clampedSlY);
      const riskH = Math.max(3, Math.abs(clampedSlY - clampedEntryY));
      ctx.fillStyle = "rgba(239, 68, 68, 0.24)";
      ctx.fillRect(boxLeftX, riskTop, boxW, riskH);
      ctx.strokeStyle = "rgba(244, 63, 94, 0.52)";
      ctx.lineWidth = 0.9;
      ctx.strokeRect(boxLeftX, riskTop, boxW, riskH);

      // Primary Emerald Reward Zone (Entry -> TP1 / 1.5R)
      const tp1Top = Math.min(clampedEntryY, clampedTp15Y);
      const tp1H = Math.max(3, Math.abs(clampedTp15Y - clampedEntryY));
      ctx.fillStyle = "rgba(16, 185, 129, 0.22)";
      ctx.fillRect(boxLeftX, tp1Top, boxW, tp1H);
      ctx.strokeStyle = "rgba(45, 212, 191, 0.52)";
      ctx.lineWidth = 0.9;
      ctx.strokeRect(boxLeftX, tp1Top, boxW, tp1H);

      // Extended Reward Zone (TP1 -> TP2 / 2.0R)
      if (hasDistinctTp2 && Math.abs(clampedTp2Y - clampedTp15Y) >= 4) {
        const tp2Top = Math.min(clampedTp15Y, clampedTp2Y);
        const tp2H = Math.abs(clampedTp2Y - clampedTp15Y);
        ctx.fillStyle = "rgba(56, 189, 248, 0.14)";
        ctx.fillRect(boxLeftX, tp2Top, boxW, tp2H);
        ctx.strokeStyle = "rgba(96, 165, 250, 0.48)";
        ctx.lineWidth = 0.85;
        ctx.setLineDash([3, 3]);
        ctx.strokeRect(boxLeftX, tp2Top, boxW, tp2H);
        ctx.setLineDash([]);
      }

      // Crisp Entry divider line
      const entryLineY = Math.round(clampedEntryY) + 0.5;
      ctx.strokeStyle = "#F8FAFC";
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(boxLeftX, entryLineY);
      ctx.lineTo(boxRightX, entryLineY);
      ctx.stroke();

      // Stop Loss horizontal line
      const slLineY = Math.round(clampedSlY) + 0.5;
      ctx.strokeStyle = "#FB7185";
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(boxLeftX, slLineY);
      ctx.lineTo(boxRightX, slLineY);
      ctx.stroke();

      // TP1 horizontal line (emerald)
      const tp15LineY = Math.round(clampedTp15Y) + 0.5;
      ctx.strokeStyle = "#34D399";
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.moveTo(boxLeftX, tp15LineY);
      ctx.lineTo(boxRightX, tp15LineY);
      ctx.stroke();

      // TP2 horizontal line (sky blue)
      const tp2LineY = Math.round(clampedTp2Y) + 0.5;
      if (hasDistinctTp2) {
        ctx.strokeStyle = "#60A5FA";
        ctx.lineWidth = 1.9;
        ctx.beginPath();
        ctx.moveTo(boxLeftX, tp2LineY);
        ctx.lineTo(boxRightX, tp2LineY);
        ctx.stroke();
      }

      // Non-overlapping corner tags for Entry, SL, TP1, and TP2
      const usedTagYs: number[] = [];
      const drawLevelTag = (label: string, price: number, desiredY: number, ink: string) => {
        const tag = `${label} ${fmtPrice(price)}`;
        ctx.font = "600 9.5px ui-monospace, SFMono-Regular, Menlo, monospace";
        const tw = ctx.measureText(tag).width + 8;
        const tx = Math.max(boxLeftX + 2, boxRightX - tw - 2);
        let ty = Math.max(padTop + 2, Math.min(padTop + priceHeight - 15, desiredY));
        for (let attempt = 0; attempt < 4; attempt++) {
          if (!usedTagYs.some((uy) => Math.abs(uy - ty) < 14)) break;
          ty = Math.max(padTop + 2, Math.min(padTop + priceHeight - 15, ty + (box.side === "LONG" ? -14 : 14)));
        }
        usedTagYs.push(ty);
        ctx.fillStyle = labelBoxBg;
        ctx.fillRect(tx, ty, tw, 13.5);
        ctx.strokeStyle = ink;
        ctx.lineWidth = 0.7;
        ctx.strokeRect(tx, ty, tw, 13.5);
        ctx.fillStyle = ink;
        ctx.textAlign = "left";
        ctx.fillText(tag, tx + 4, ty + 9.5);
      };

      if (hasDistinctTp2) {
        drawLevelTag(
          "TP2",
          box.tp2Price,
          box.side === "LONG" ? tp2LineY - 15 : tp2LineY + 2,
          "#60A5FA"
        );
      }
      drawLevelTag(
        "TP1",
        box.tp1_5Price,
        box.side === "LONG" ? tp15LineY + 2 : tp15LineY - 15,
        "#34D399"
      );
      drawLevelTag(
        box.side === "LONG" ? "ENTRY" : "ENTRY",
        box.entryPrice,
        entryLineY - 6.5,
        "#F8FAFC"
      );
      drawLevelTag(
        "SL",
        box.stopPrice,
        box.side === "LONG" ? slLineY - 15 : slLineY + 2,
        "#FB7185"
      );

      ctx.restore();
    }

    // 13. Single-Source-of-Truth Plotted Dashed Levels (optional extra layer)
    if (showLevels && !highlightedAuditSignal) {
      const pendingLabels: Array<{
        price: number;
        lineY: number;
        color: string;
        bgTint: string;
        text: string;
        dash: number[];
        lineWidth: number;
      }> = [];

      const queueTradeLevel = (
        price: number,
        color: string,
        bgTint: string,
        label: string,
        dash: number[],
        lineWidth = 1.25
      ) => {
        if (!Number.isFinite(price) || price <= 0) return;
        const y = Math.round(priceToY(price)) + 0.5;
        if (y < padTop || y > padTop + priceHeight) return;
        const currencyPfx = classifyAssetClass(snapshot.symbol) === "FOREX" ? "" : "$";
        pendingLabels.push({
          price,
          lineY: y,
          color,
          bgTint,
          text: `${label} ${currencyPfx}${fmtPrice(price)}`,
          dash,
          lineWidth,
        });
      };

      const flushTradeLevels = () => {
        // Draw dashed horizontal lines first so label pills sit crisply on top
        for (const item of pendingLabels) {
          ctx.save();
          ctx.strokeStyle = item.color;
          ctx.lineWidth = item.lineWidth;
          ctx.setLineDash(item.dash);
          ctx.beginPath();
          ctx.moveTo(padLeft, item.lineY);
          ctx.lineTo(padLeft + plotW, item.lineY);
          ctx.stroke();
          ctx.restore();
        }

        // Resolve vertical collisions by nudging close labels apart (keep all 4 visible on the clear left edge)
        const boxH = 14;
        const minGap = 16;
        const minBoxY = padTop + 3;
        const maxBoxY = padTop + priceHeight - boxH - 3;

        const sorted = [...pendingLabels].sort((a, b) => a.lineY - b.lineY);
        const placedYs = sorted.map((it) =>
          Math.max(minBoxY, Math.min(maxBoxY, it.lineY - boxH / 2))
        );
        // Forward pass: push overlapping lower pills down
        for (let i = 1; i < placedYs.length; i++) {
          if (placedYs[i] - placedYs[i - 1] < minGap) {
            placedYs[i] = placedYs[i - 1] + minGap;
          }
        }
        // Backward pass: clamp to bottom and pull upper pills up if needed
        for (let i = placedYs.length - 1; i >= 0; i--) {
          if (placedYs[i] > maxBoxY) placedYs[i] = maxBoxY;
          if (i > 0 && placedYs[i] - placedYs[i - 1] < minGap) {
            placedYs[i - 1] = Math.max(minBoxY, placedYs[i] - minGap);
          }
        }

        ctx.font = "bold 9.5px ui-monospace, SFMono-Regular, Menlo, monospace";
        for (let i = 0; i < sorted.length; i++) {
          const item = sorted[i];
          const boxY = Math.round(placedYs[i]);
          const tw = ctx.measureText(item.text).width;
          const boxW = tw + 10;
          const boxX = padLeft + 6;
          const midBoxY = boxY + boxH / 2;

          // Subtle connector tick when nudged away from its exact dashed line
          if (Math.abs(midBoxY - item.lineY) > 3) {
            ctx.save();
            ctx.strokeStyle = item.color;
            ctx.lineWidth = 0.8;
            ctx.beginPath();
            ctx.moveTo(boxX + 1, item.lineY);
            ctx.lineTo(boxX + 1, midBoxY);
            ctx.stroke();
            ctx.restore();
          }

          ctx.fillStyle = item.bgTint;
          ctx.fillRect(boxX, boxY, boxW, boxH);
          ctx.strokeStyle = item.color;
          ctx.lineWidth = 0.8;
          ctx.strokeRect(boxX, boxY, boxW, boxH);
          ctx.fillStyle = item.color;
          ctx.textAlign = "left";
          ctx.fillText(item.text, boxX + 5, boxY + 10);
        }
      };

      const drawPoiBand = (low: number, high: number, isBull: boolean) => {
        if (!Number.isFinite(low) || !Number.isFinite(high)) return;
        const yPoiTop = Math.max(padTop, priceToY(Math.max(low, high)));
        const yPoiBot = Math.min(padTop + priceHeight, priceToY(Math.min(low, high)));
        if (yPoiBot <= yPoiTop) return;
        const poiX = padLeft + plotW * 0.56;
        ctx.save();
        ctx.fillStyle = isBull ? "rgba(56, 189, 248, 0.11)" : "rgba(251, 191, 36, 0.10)";
        ctx.fillRect(poiX, yPoiTop, plotW * 0.44, Math.max(3, yPoiBot - yPoiTop));
        ctx.strokeStyle = isBull ? "rgba(56, 189, 248, 0.55)" : "rgba(251, 191, 36, 0.5)";
        ctx.lineWidth = 0.9;
        ctx.setLineDash([3, 3]);
        ctx.strokeRect(poiX, yPoiTop, plotW * 0.44, Math.max(3, yPoiBot - yPoiTop));
        ctx.restore();
      };

      if (highlightedAlert) {
        queueTradeLevel(highlightedAlert.entryPrice, neutralPillInk, labelBoxBg, "ENTRY", [3, 3], 1.15);
        queueTradeLevel(highlightedAlert.invalidationLevel, bearInk, labelBoxBg, "SL", [6, 3], 1.3);
        queueTradeLevel(highlightedAlert.target1R, bullInk, labelBoxBg, "TP1 1R", [4, 4], 1.15);
        queueTradeLevel(highlightedAlert.target2R, bullMain, labelBoxBg, "TP2 2R", [5, 3], 1.25);
        flushTradeLevels();
      } else if (tradeLevels && tradeLevels.action !== "HOLD") {
        const isBull = tradeLevels.action === "BUY";
        drawPoiBand(tradeLevels.zoneLow, tradeLevels.zoneHigh, isBull);
        queueTradeLevel(
          tradeLevels.entryAnchor,
          isBull ? neutralPillInk : amberInk,
          labelBoxBg,
          isBull ? "ENTRY BUY" : "ENTRY SELL",
          [3, 3],
          1.25
        );
        queueTradeLevel(tradeLevels.invalidationLevel, bearInk, labelBoxBg, "SL", [6, 3], 1.35);
        queueTradeLevel(tradeLevels.target1_5R, bullInk, labelBoxBg, "TP1 1.5R", [4, 4], 1.2);
        queueTradeLevel(tradeLevels.target2R, bullMain, labelBoxBg, "TP2 2R", [5, 3], 1.3);
        flushTradeLevels();
      } else if (unifiedVerdict && unifiedVerdict.direction !== "NEUTRAL") {
        const isBull = unifiedVerdict.direction === "BULLISH";
        drawPoiBand(unifiedVerdict.zoneLow, unifiedVerdict.zoneHigh, isBull);
        const midEntry = (unifiedVerdict.zoneLow + unifiedVerdict.zoneHigh) / 2;
        queueTradeLevel(midEntry, neutralPillInk, labelBoxBg, "ENTRY", [3, 3], 1.15);
        queueTradeLevel(unifiedVerdict.invalidationLevel, bearInk, labelBoxBg, "SL", [6, 3], 1.3);
        queueTradeLevel(unifiedVerdict.target1_5R, bullInk, labelBoxBg, "TP1 1.5R", [4, 4], 1.15);
        queueTradeLevel(unifiedVerdict.target2R, bullMain, labelBoxBg, "TP2 2R", [5, 3], 1.25);
        flushTradeLevels();
      }
    }

    // 14. Highlighted Audited Historical Signal Marker
    if (highlightedAuditSignal) {
      const ai = highlightedAuditSignal.barIndex;
      if (ai >= startIdx && ai < endIdx) {
        const ax = Math.round(idxToX(ai)) + 0.5;
        const endH = Math.min(endIdx - 1, ai + highlightedAuditSignal.horizonBars);
        const hx = Math.round(idxToX(endH)) + 0.5;

        ctx.save();
        ctx.fillStyle = "rgba(245, 158, 11, 0.08)";
        ctx.fillRect(ax, padTop, Math.max(4, hx - ax), priceHeight);

        ctx.strokeStyle = amberInk;
        ctx.lineWidth = 1.6;
        ctx.setLineDash([4, 2]);
        ctx.beginPath();
        ctx.moveTo(ax, padTop);
        ctx.lineTo(ax, padTop + priceHeight);
        ctx.stroke();
        ctx.restore();

        const drawSeg = (p: number, color: string, lbl: string) => {
          const y = Math.round(priceToY(p)) + 0.5;
          if (y < padTop || y > padTop + priceHeight) return;
          ctx.save();
          ctx.strokeStyle = color;
          ctx.lineWidth = 1.6;
          ctx.beginPath();
          ctx.moveTo(ax, y);
          ctx.lineTo(Math.max(ax + 30, hx), y);
          ctx.stroke();
          ctx.restore();
          ctx.font = "bold 10px ui-monospace, SFMono-Regular, Menlo, monospace";
          ctx.fillStyle = color;
          ctx.textAlign = "left";
          ctx.fillText(`${lbl} ${fmtPrice(p)}`, ax + 4, y - 4);
        };

        drawSeg(highlightedAuditSignal.entryPrice, neutralPillInk, "AUDIT ENTRY");
        drawSeg(highlightedAuditSignal.invalidationLevel, bearInk, "AUDIT SL");
        drawSeg(highlightedAuditSignal.target2R, bullInk, "AUDIT 2R");
      }
    }

    // 14.5. Arena Trade Inspection / Advisory Champion Overlay
    const arenaTradeToDraw =
      highlightedArenaTrade && highlightedArenaTrade.symbol === snapshot.symbol
        ? { trade: highlightedArenaTrade, focused: true }
        : !highlightedAuditSignal &&
            showArenaOverlay &&
            arenaChampionPosition &&
            arenaChampionPosition.symbol === snapshot.symbol
          ? { trade: arenaChampionPosition, focused: false }
          : null;

    if (arenaTradeToDraw) {
      const { trade: at, focused } = arenaTradeToDraw;
      let entryIdx = totalBars - 1;
      let bestDiff = Infinity;
      for (let i = 0; i < totalBars; i++) {
        const d = Math.abs(bars[i].time - at.openedBarTime);
        if (d < bestDiff) {
          bestDiff = d;
          entryIdx = i;
        }
      }
      const xStart =
        entryIdx >= startIdx && entryIdx < endIdx
          ? Math.round(idxToX(entryIdx)) + 0.5
          : padLeft + 4;
      const xEnd = padLeft + plotW;

      if (focused && entryIdx >= startIdx && entryIdx < endIdx) {
        ctx.save();
        ctx.strokeStyle = at.side === "LONG" ? "rgba(16,185,129,0.55)" : "rgba(244,63,94,0.55)";
        ctx.lineWidth = 1.4;
        ctx.setLineDash([4, 3]);
        ctx.beginPath();
        ctx.moveTo(xStart, padTop);
        ctx.lineTo(xStart, padTop + priceHeight);
        ctx.stroke();
        ctx.restore();
      }

      const arenaSegs: Array<{ price: number; color: string; label: string; dash: number[]; lw: number }> = [];
      const prefix = focused ? "AI" : "CHAMP";
      arenaSegs.push({ price: at.entryPrice, color: neutralPillInk, label: `${prefix} ${at.side} ENTRY`, dash: focused ? [] : [5, 4], lw: focused ? 1.8 : 1.15 });
      arenaSegs.push({ price: at.stopPrice, color: bearInk, label: `${prefix} SL${at.trailingActive ? " (TRAIL)" : ""}`, dash: [6, 3], lw: focused ? 1.6 : 1.1 });
      arenaSegs.push({ price: at.takeProfitPrice, color: bullInk, label: `${prefix} TP`, dash: [5, 3], lw: focused ? 1.6 : 1.1 });
      if (focused && at.liquidationPrice > 0 && at.liquidationPrice < at.entryPrice * 5) {
        arenaSegs.push({ price: at.liquidationPrice, color: amberInk, label: "AI LIQ", dash: [2, 3], lw: 1.2 });
      }
      if (focused && at.exitPrice && at.exitPrice > 0) {
        arenaSegs.push({ price: at.exitPrice, color: themeTokens.textPrimary, label: `EXIT (${at.status})`, dash: [3, 2], lw: 1.4 });
      }

      const arenaPlacedYs: number[] = [];
      const visibleArenaSegs = arenaSegs
        .map((s) => ({ ...s, y: Math.round(priceToY(s.price)) + 0.5 }))
        .filter((s) => Number.isFinite(s.price) && s.price > 0 && s.y >= padTop + 4 && s.y <= padTop + priceHeight - 4)
        .sort((a, b) => a.y - b.y);

      for (const s of visibleArenaSegs) {
        ctx.save();
        ctx.strokeStyle = s.color;
        ctx.lineWidth = s.lw;
        ctx.setLineDash(s.dash);
        ctx.beginPath();
        ctx.moveTo(xStart, s.y);
        ctx.lineTo(xEnd, s.y);
        ctx.stroke();
        ctx.restore();

        let boxTop = Math.max(padTop + 2, s.y - 13);
        while (arenaPlacedYs.some((py) => Math.abs(py - boxTop) < 15) && boxTop < padTop + priceHeight - 15) {
          boxTop += 15;
        }
        arenaPlacedYs.push(boxTop);

        const tag = `${s.label} ${fmtPrice(s.price)}`;
        ctx.font = focused
          ? "bold 10px ui-monospace, SFMono-Regular, Menlo, monospace"
          : "10px ui-monospace, SFMono-Regular, Menlo, monospace";
        const tw = ctx.measureText(tag).width + 8;
        const lx = Math.max(padLeft + 4, Math.min(xEnd - tw - 4, xStart + 4));
        ctx.fillStyle = labelBoxBg;
        ctx.fillRect(lx, boxTop, tw, 13);
        ctx.fillStyle = s.color;
        ctx.textAlign = "left";
        ctx.fillText(tag, lx + 4, boxTop + 9.5);
      }
    }

    // 15. Dashed Current-Price Line + Highlighted Right-Axis Price Pill
    const lastClosed = bars[totalBars - 1];
    if (lastClosed) {
      const cy = Math.round(priceToY(lastClosed.close)) + 0.5;
      if (cy >= padTop && cy <= padTop + priceHeight) {
        const up = lastClosed.close >= lastClosed.open;
        const pillColor = up ? bullMain : bearMain;
        ctx.save();
        ctx.strokeStyle = pillColor;
        ctx.lineWidth = 1.1;
        ctx.setLineDash([4, 4]);
        ctx.beginPath();
        ctx.moveTo(padLeft, cy);
        ctx.lineTo(padLeft + plotW, cy);
        ctx.stroke();
        ctx.restore();

        // Highlighted Right-Axis Price Pill
        ctx.fillStyle = pillColor;
        ctx.fillRect(padLeft + plotW + 2, cy - 9, W - (padLeft + plotW) - 5, 18);
        ctx.fillStyle = pickAccessibleInk(pillColor, "#FFFFFF", "#080C10");
        ctx.font = "bold 10.5px ui-monospace, SFMono-Regular, Menlo, monospace";
        ctx.textAlign = "left";
        ctx.fillText(fmtPrice(lastClosed.close), padLeft + plotW + 6, cy + 3.5);
      }
    }

    // 15.5. Multi-Horizon AI Predict Cone (+4, +8, +12 bars)
    if (
      showPredictCone &&
      snapshot.mlForecast.predictions?.length &&
      panOffset === 0 &&
      lastClosed
    ) {
      const preds = snapshot.mlForecast.predictions;
      const lastCandleX = padLeft + (count - 1 + 0.5) * stepX;
      const lastCandleY = priceToY(lastClosed.close);
      const isBull = (snapshot.mlForecast.bullishProbPct ?? 50) >= 50;
      const coneFill = isBull ? "rgba(56, 189, 248, 0.12)" : "rgba(244, 63, 94, 0.12)";
      const coneStroke = isBull ? "rgba(56, 189, 248, 0.65)" : "rgba(244, 63, 94, 0.65)";
      const midStroke = isBull ? neutralPillInk : bearInk;

      const upperPts: Array<{ x: number; y: number }> = [{ x: lastCandleX, y: lastCandleY }];
      const lowerPts: Array<{ x: number; y: number }> = [{ x: lastCandleX, y: lastCandleY }];
      const midPts: Array<{ x: number; y: number; pred: (typeof preds)[0] }> = [
        { x: lastCandleX, y: lastCandleY, pred: preds[0] },
      ];

      for (const p of preds) {
        const px = padLeft + (count - 1 + p.horizonBars + 0.5) * stepX;
        const pHighY = priceToY(p.predictedPriceHigh);
        const pLowY = priceToY(p.predictedPriceLow);
        const pMidY = priceToY(p.predictedPriceMid);
        upperPts.push({ x: px, y: pHighY });
        lowerPts.push({ x: px, y: pLowY });
        midPts.push({ x: px, y: pMidY, pred: p });
      }

      ctx.save();
      // Shaded Cone Fan
      ctx.fillStyle = coneFill;
      ctx.beginPath();
      ctx.moveTo(upperPts[0].x, upperPts[0].y);
      for (let i = 1; i < upperPts.length; i++) ctx.lineTo(upperPts[i].x, upperPts[i].y);
      for (let i = lowerPts.length - 1; i >= 0; i--) ctx.lineTo(lowerPts[i].x, lowerPts[i].y);
      ctx.closePath();
      ctx.fill();

      // Envelope Dashed Lines
      ctx.strokeStyle = coneStroke;
      ctx.lineWidth = 1.1;
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.moveTo(upperPts[0].x, upperPts[0].y);
      for (let i = 1; i < upperPts.length; i++) ctx.lineTo(upperPts[i].x, upperPts[i].y);
      ctx.stroke();

      ctx.beginPath();
      ctx.moveTo(lowerPts[0].x, lowerPts[0].y);
      for (let i = 1; i < lowerPts.length; i++) ctx.lineTo(lowerPts[i].x, lowerPts[i].y);
      ctx.stroke();

      // Midpoint Trajectory
      ctx.strokeStyle = midStroke;
      ctx.lineWidth = 1.6;
      ctx.setLineDash([]);
      ctx.beginPath();
      ctx.moveTo(midPts[0].x, midPts[0].y);
      for (let i = 1; i < midPts.length; i++) ctx.lineTo(midPts[i].x, midPts[i].y);
      ctx.stroke();

      // Forecast Points & Badges
      for (let i = 1; i < midPts.length; i++) {
        const pt = midPts[i];
        ctx.fillStyle = midStroke;
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, 3, 0, Math.PI * 2);
        ctx.fill();

        ctx.font = "bold 9px ui-monospace, SFMono-Regular, Menlo, monospace";
        ctx.fillStyle = themeTokens.textMuted;
        ctx.textAlign = "center";
        // Place horizon ticks cleanly below the dot so they never collide with the +12b badge above
        const tickY = Math.min(padTop + priceHeight - 4, pt.y + 13);
        ctx.fillText(`+${pt.pred.horizonBars}b`, pt.x, tickY);

        if (pt.pred.horizonBars === 12) {
          const moveSign = pt.pred.expectedMovePct >= 0 ? "+" : "";
          const ccy = classifyAssetClass(snapshot.symbol) === "FOREX" ? "" : "$";
          const badgeText = `PREDICT +12b: ${ccy}${fmtPrice(pt.pred.predictedPriceMid)} (${moveSign}${pt.pred.expectedMovePct.toFixed(2)}%)`;
          ctx.font = "bold 10px ui-monospace, SFMono-Regular, Menlo, monospace";
          const tw = ctx.measureText(badgeText).width;
          const upperY = upperPts[i]?.y ?? pt.y;
          const bx = Math.min(padLeft + plotW - tw / 2 - 6, Math.max(padLeft + tw / 2 + 6, pt.x));
          const by = Math.max(padTop + 14, Math.min(pt.y - 26, upperY - 14));

          ctx.fillStyle = labelBoxBg;
          ctx.fillRect(bx - tw / 2 - 6, by - 9, tw + 12, 18);
          ctx.strokeStyle = coneStroke;
          ctx.lineWidth = 1;
          ctx.strokeRect(bx - tw / 2 - 6, by - 9, tw + 12, 18);

          ctx.fillStyle = midStroke;
          ctx.textAlign = "center";
          ctx.fillText(badgeText, bx, by + 3.5);
        }
      }
      ctx.restore();
    }

    // 16. Persisted Manual Drawings + Active Draft Preview
    renderManualDrawingsLayer({
      ctx,
      drawings,
      selectedDrawingId,
      draftStart,
      draftPreview,
      activeTool,
      symbol: snapshot.symbol,
      W,
      padLeft,
      padTop,
      plotW,
      priceHeight,
      stepX,
      timeToX,
      priceToY,
      themeTokens,
      colors: {
        bullMain,
        bearMain,
        bullInk,
        bearInk,
        amberInk,
        neutralPillInk,
        labelBoxBg,
      },
    });

    // 17. Optional RSI Divergence Pane
    if (showRsiPane) {
      const rsiTop = padTop + priceHeight + rsiGap;
      const rsiToY = (r: number) => rsiTop + ((100 - r) / 100) * rsiHeight;

      ctx.strokeStyle = rsiBorder;
      ctx.lineWidth = 1;
      ctx.strokeRect(padLeft, rsiTop, plotW, rsiHeight);

      for (const lvl of [70, 50, 30]) {
        const y = Math.round(rsiToY(lvl)) + 0.5;
        ctx.save();
        ctx.strokeStyle = lvl === 50 ? rsiMid : "rgba(148, 163, 184, 0.28)";
        ctx.setLineDash(lvl === 50 ? [] : [3, 3]);
        ctx.beginPath();
        ctx.moveTo(padLeft, y);
        ctx.lineTo(padLeft + plotW, y);
        ctx.stroke();
        ctx.restore();

        ctx.fillStyle = themeTokens.chartAxisText;
        ctx.font = "10px ui-monospace, SFMono-Regular, Menlo, monospace";
        ctx.textAlign = "left";
        ctx.fillText(String(lvl), padLeft + plotW + 6, y + 3);
      }

      ctx.strokeStyle = neutralPillInk;
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      for (let i = startIdx; i < endIdx; i++) {
        const x = idxToX(i);
        const y = rsiToY(snapshot.indicators.rsi14[i] ?? 50);
        if (i === startIdx) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();

      for (const div of snapshot.indicators.divergences) {
        if (div.index < startIdx || div.prevIndex >= endIdx) continue;
        const x1 = Math.max(padLeft, idxToX(div.prevIndex));
        const y1 = rsiToY(div.rsiStart);
        const x2 = Math.min(padLeft + plotW, idxToX(div.index));
        const y2 = rsiToY(div.rsiEnd);
        ctx.strokeStyle = div.direction === "BULLISH" ? bullMain : bearMain;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(x2, y2);
        ctx.stroke();
      }

      ctx.fillStyle = themeTokens.textMuted;
      ctx.font = "10px ui-monospace, SFMono-Regular, Menlo, monospace";
      ctx.textAlign = "left";
      ctx.fillText("RSI(14) + Causal Divergences", padLeft + 6, rsiTop + 12);
    }

    // 18. Bottom UTC Time Axis
    const timeY = H - 9;
    ctx.fillStyle = themeTokens.chartAxisText;
    ctx.font = "10px ui-monospace, SFMono-Regular, Menlo, monospace";
    const labelCount = Math.min(6, Math.max(3, Math.floor(plotW / 125)));
    const spanSec = slice[count - 1].time - slice[0].time;
    const showDate = spanSec > 86400;
    for (let t = 0; t < labelCount; t++) {
      const localIdx = Math.min(count - 1, Math.round((t * (count - 1)) / (labelCount - 1)));
      const b = slice[localIdx];
      let x = idxToX(startIdx + localIdx);
      if (t === 0) {
        ctx.textAlign = "left";
        x = padLeft + 2;
      } else if (t === labelCount - 1) {
        ctx.textAlign = "right";
        x = padLeft + plotW - 2;
      } else {
        ctx.textAlign = "center";
      }
      ctx.fillText(fmtTime(b.time, showDate), x, timeY);
    }

    // 19. Hover Crosshair + Right Price Pill + Bottom UTC Timestamp Pill
    if (hoverIdx !== null && hoverIdx >= startIdx && hoverIdx < endIdx && hoverCoords) {
      const x = Math.round(idxToX(hoverIdx)) + 0.5;
      const clampedY = Math.max(padTop, Math.min(padTop + priceHeight, hoverCoords.y));
      const y = Math.round(clampedY) + 0.5;
      const hoverPrice = maxP - ((clampedY - padTop) / priceHeight) * span;
      const hBar = bars[hoverIdx];

      ctx.save();
      ctx.strokeStyle = "rgba(148, 163, 184, 0.45)";
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(x, padTop);
      ctx.lineTo(x, H - padBottom);
      ctx.moveTo(padLeft, y);
      ctx.lineTo(padLeft + plotW, y);
      ctx.stroke();
      ctx.restore();

      // Right axis hover price pill
      ctx.fillStyle = themeTokens.bgElevated;
      ctx.strokeStyle = themeTokens.borderStrong;
      ctx.lineWidth = 0.8;
      ctx.fillRect(padLeft + plotW + 2, y - 9, W - (padLeft + plotW) - 5, 18);
      ctx.strokeRect(padLeft + plotW + 2, y - 9, W - (padLeft + plotW) - 5, 18);
      ctx.fillStyle = themeTokens.textPrimary;
      ctx.font = "bold 10px ui-monospace, SFMono-Regular, Menlo, monospace";
      ctx.textAlign = "left";
      ctx.fillText(fmtPrice(hoverPrice), padLeft + plotW + 6, y + 3.5);

      // Bottom axis hover timestamp pill
      if (hBar) {
        const tsText = fmtTime(hBar.time, true);
        ctx.font = "bold 9.5px ui-monospace, SFMono-Regular, Menlo, monospace";
        const tsW = ctx.measureText(tsText).width + 12;
        const tsX = Math.max(padLeft + 2, Math.min(padLeft + plotW - tsW - 2, x - tsW / 2));
        ctx.fillStyle = themeTokens.bgElevated;
        ctx.strokeStyle = themeTokens.borderStrong;
        ctx.fillRect(tsX, H - padBottom + 3, tsW, 18);
        ctx.strokeRect(tsX, H - padBottom + 3, tsW, 18);
        ctx.fillStyle = themeTokens.textPrimary;
        ctx.textAlign = "center";
        ctx.fillText(tsText, tsX + tsW / 2, H - padBottom + 15);
      }
    }
  }, [
    bars,
    totalBars,
    startIdx,
    endIdx,
    chartGeom,
    activePreset,
    showTradeBox,
    showLiquidityGrabs,
    liquidityGrabAnalysis,
    activePositionBox,
    tradeLevels,
    isFa,
    showStructure,
    showStructureFvg,
    showAllRawFvgs,
    showSwingCallouts,
    showZones,
    showVolumeProfile,
    showLevels,
    showLiquidity,
    showIfvg,
    showMirzaOb,
    showRsiPane,
    showPredictCone,
    panOffset,
    unifiedVerdict,
    highlightedAlert,
    highlightedAuditSignal,
    arenaChampionPosition,
    highlightedArenaTrade,
    showArenaOverlay,
    hoverIdx,
    hoverCoords,
    snapshot,
    drawings,
    draftStart,
    draftPreview,
    selectedDrawingId,
    timeToX,
    themeTokens,
  ]);

  const handleMouseDown = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (e.button !== 0) return;
    setDrawMenuOpen(false);

    const rect = e.currentTarget.getBoundingClientRect();
    const relX = e.clientX - rect.left;
    const isOnPriceAxis = relX > chartGeom.padLeft + chartGeom.plotW;

    // OpenTick Bar Replay: if user is picking a bar to start replay from, snap cursor to clicked bar
    if (pickingReplayBar && !isOnPriceAxis && chartGeom.count > 0) {
      const slots = chartGeom.totalSlots || chartGeom.count;
      const stepX = chartGeom.plotW / Math.max(1, slots);
      const localIdx = Math.max(
        0,
        Math.min(chartGeom.count - 1, Math.floor((relX - chartGeom.padLeft) / stepX))
      );
      const chosenGlobalIdx = Math.max(15, Math.min(snapshot.bars.length - 2, startIdx + localIdx));
      setReplayCursor(chosenGlobalIdx);
      setReplayState("paused");
      setPickingReplayBar(false);
      setPanOffset(0);
      triggerHaptic("tap");
      return;
    }

    // Dragging on the right price axis scales candles vertically (TradingView-style)
    if (isOnPriceAxis) {
      panDragRef.current = {
        active: true,
        mode: "yaxis",
        startX: e.clientX,
        startY: e.clientY,
        startOffset: panOffset,
        startYScale: yScale,
        startYPanFrac: yPanFrac,
      };
      return;
    }

    if (activeTool === "none") {
      panDragRef.current = {
        active: true,
        mode: "plot",
        startX: e.clientX,
        startY: e.clientY,
        startOffset: panOffset,
        startYScale: yScale,
        startYPanFrac: yPanFrac,
      };
      return;
    }

    const pt = xyToPoint(e.clientX, e.clientY);
    if (!pt) return;

    if (activeTool === "select") {
      const px = e.clientX - rect.left;
      const py = e.clientY - rect.top;
      const { padTop, priceHeight, maxP, span } = chartGeom;
      const pToY = (p: number) => padTop + ((maxP - p) / span) * priceHeight;

      let hit: ChartDrawing | null = null;
      for (let i = drawings.length - 1; i >= 0; i--) {
        const d = drawings[i];
        const x1 = timeToX(d.p1.time);
        const y1 = pToY(d.p1.price);
        const x2 = timeToX(d.p2.time);
        const y2 = pToY(d.p2.price);
        if (d.type === "hline") {
          if (Math.abs(py - y1) <= 8 && px >= x1 - 10) {
            hit = d;
            break;
          }
        } else if (d.type === "trendline") {
          if (distToSegmentPx(px, py, x1, y1, x2, y2) <= 8) {
            hit = d;
            break;
          }
        } else {
          const rx1 = Math.min(x1, x2) - 6;
          const rx2 = Math.max(x1, x2) + 6;
          const ry1 = Math.min(y1, y2) - 6;
          const ry2 = Math.max(y1, y2) + 6;
          if (px >= rx1 && px <= rx2 && py >= ry1 && py <= ry2) {
            hit = d;
            break;
          }
        }
      }
      setSelectedDrawingId(hit ? hit.id : null);
      return;
    }

    if (activeTool === "hline") {
      const next: ChartDrawing = {
        id: `draw-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        type: "hline",
        p1: pt,
        p2: pt,
        createdAt: Date.now(),
      };
      commitDrawings([...drawings, next]);
      setActiveTool("none");
      return;
    }

    // 2-point tools (trendline, rect, measure)
    if (!draftStart) {
      setDraftStart(pt);
      setDraftPreview(pt);
    } else {
      const next: ChartDrawing = {
        id: `draw-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        type: activeTool,
        p1: draftStart,
        p2: pt,
        createdAt: Date.now(),
      };
      commitDrawings([...drawings, next]);
      setDraftStart(null);
      setDraftPreview(null);
      setActiveTool("none");
    }
  };

  const handleMouseMove = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    setHoverCoords({ x, y });
    const onYAxis = x > chartGeom.padLeft + chartGeom.plotW;
    setHoverZone(onYAxis ? "yaxis" : "plot");

    if (panDragRef.current.active) {
      if (panDragRef.current.mode === "yaxis") {
        // Dragging UP stretches price scale (taller candles), DOWN compresses
        const dy = panDragRef.current.startY - e.clientY;
        const nextScale = Math.max(0.35, Math.min(3.5, panDragRef.current.startYScale * Math.exp(dy * 0.006)));
        setAutoScale(false);
        setYScale(nextScale);
        return;
      }

      if (activeTool === "none") {
        const dx = e.clientX - panDragRef.current.startX;
        const stepX = chartGeom.plotW / Math.max(1, chartGeom.totalSlots || chartGeom.count);
        const barShift = Math.round(dx / Math.max(2, stepX));
        const clamped = clampViewport(visibleCount, panDragRef.current.startOffset + barShift, totalBars, MIN_VISIBLE_BARS);
        setPanOffset(clamped.panOffset);

        // Free vertical panning when Auto-Scale is unlocked
        if (!autoScale && chartGeom.priceHeight > 0) {
          const dy = e.clientY - panDragRef.current.startY;
          const nextPan = Math.max(
            -2.0,
            Math.min(2.0, panDragRef.current.startYPanFrac + (dy / chartGeom.priceHeight) / Math.max(0.35, yScale))
          );
          setYPanFrac(nextPan);
        }
      }
    }

    if (draftStart && activeTool !== "none" && activeTool !== "select" && activeTool !== "hline") {
      const pt = xyToPoint(e.clientX, e.clientY);
      if (pt) setDraftPreview(pt);
    }

    const { padLeft, plotW, count, totalSlots } = chartGeom;
    const slots = totalSlots || count;
    if (count <= 0 || x < padLeft || x > padLeft + plotW) {
      setHoverIdx(null);
      return;
    }
    const stepX = plotW / Math.max(1, slots);
    const localIdx = Math.floor((x - padLeft) / stepX);
    if (localIdx >= count) {
      setHoverIdx(null);
      return;
    }
    const clamped = Math.max(0, Math.min(count - 1, localIdx));
    setHoverIdx(startIdx + clamped);
  };

  const handleMouseUp = () => {
    panDragRef.current.active = false;
  };

  const handleDoubleClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const relX = e.clientX - rect.left;
    if (relX > chartGeom.padLeft + chartGeom.plotW) {
      // Double-click right price axis -> Auto-Scale reset only
      setYScale(1);
      setYPanFrac(0);
      setAutoScale(true);
      return;
    }
    resetView();
  };

  const resetView = () => {
    setVisibleCount(DEFAULT_VISIBLE_BARS);
    setPanOffset(0);
    setYScale(1);
    setYPanFrac(0);
    setAutoScale(true);
  };

  const zoomBy = (factor: number) => {
    const next = zoomViewportAtAnchor({
      visibleCount,
      panOffset,
      totalBars,
      zoomFactor: factor,
      anchorFraction: 0.85,
      minBars: MIN_VISIBLE_BARS,
    });
    setVisibleCount(next.visibleCount);
    setPanOffset(next.panOffset);
  };

  const panByBars = (delta: number) => {
    const clamped = clampViewport(visibleCount, panOffset + delta, totalBars, MIN_VISIBLE_BARS);
    setPanOffset(clamped.panOffset);
  };

  const handleDownloadPng = () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    try {
      const url = canvas.toDataURL("image/png");
      const a = document.createElement("a");
      a.href = url;
      a.download = `${snapshot.symbol}-${snapshot.timeframe}-chart.png`;
      a.click();
    } catch {
      // ignore if canvas export unavailable
    }
  };

  const toolItems: Array<{
    id: DrawingTool;
    labelEn: string;
    labelFa: string;
    icon: React.ReactNode;
  }> = [
    {
      id: "trendline",
      labelEn: "Trendline",
      labelFa: "خط روند (Trendline)",
      icon: <TrendIcon className="h-3.5 w-3.5" />,
    },
    {
      id: "hline",
      labelEn: "Horizontal Level",
      labelFa: "خط افقی / سطح قیمتی",
      icon: <Minus className="h-3.5 w-3.5" />,
    },
    {
      id: "rect",
      labelEn: "Rectangle Zone",
      labelFa: "ناحیه مستطیلی (Zone)",
      icon: <Square className="h-3.5 w-3.5" />,
    },
    {
      id: "fib",
      labelEn: "Fibonacci Retracement",
      labelFa: "فیبوناچی اصلاحی (Fib)",
      icon: <AlignJustify className="h-3.5 w-3.5" />,
    },
    {
      id: "measure",
      labelEn: "Price / Bar Measure",
      labelFa: "اندازه‌گیری قیمت و درصد",
      icon: <Ruler className="h-3.5 w-3.5" />,
    },
    {
      id: "select",
      labelEn: "Select / Delete",
      labelFa: "انتخاب / حذف ترسیم",
      icon: <MousePointer2 className="h-3.5 w-3.5" />,
    },
  ];

  const activeToolMeta = toolItems.find((t) => t.id === activeTool);

  return (
    <section
      className={
        isFullscreen
          ? "fixed inset-0 z-50 flex flex-col bg-rm-surface overflow-hidden"
          : "rounded-xl border border-rm-border bg-rm-surface overflow-hidden scroll-mb-16"
      }
      data-testid="candlestick-chart-section"
    >
      {/* 1-Click Layer Presets + Quick Zoom Range & Fullscreen Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-rm-border bg-rm-sidebar px-4 py-2">
        <div
          className="flex flex-wrap items-center gap-1.5"
          role="group"
          aria-label={isFa ? "پیش‌تنظیم لایه‌های نمودار" : "Chart layer presets"}
        >
          <span className="text-[11px] font-medium text-rm-subtle me-1">
            {isFa ? "چیدمان:" : "Preset:"}
          </span>
          {(
            [
              { id: "clean", labelEn: "Clean SMC", labelFa: "اسمارت مانی تمیز (Clean SMC)" },
              { id: "mirza", labelEn: "Mirza 1H OB", labelFa: "اوردربلاک ۱ ساعته" },
              { id: "ifvg", labelEn: "IFVG", labelFa: "ناحیه IFVG" },
              { id: "liquidity", labelEn: "Liquidity & Macro", labelFa: "نقدینگی و پروفایل" },
              { id: "all", labelEn: "All", labelFa: "همه لایه‌ها" },
            ] as const
          ).map((p) => (
            <button
              key={p.id}
              type="button"
              onClick={() => applyPreset(p.id)}
              data-testid={`chart-preset-${p.id}`}
              className={`rounded-md border px-2.5 py-0.5 text-[11px] font-medium whitespace-nowrap transition-colors ${
                activePreset === p.id
                  ? "border-rm-accent/70 bg-rm-accent/15 text-rm-accent-hover"
                  : "border-rm-border bg-rm-canvas text-rm-muted hover:text-rm-ink"
              }`}
            >
              {isFa ? p.labelFa : p.labelEn}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-1.5 shrink-0">
          {highlightedArenaTrade && onClearArenaHighlight ? (
            <button
              type="button"
              data-testid="clear-arena-focus-btn"
              onClick={onClearArenaHighlight}
              className="rounded border border-rm-accent/60 bg-rm-accent/20 px-2 py-0.5 text-[11px] text-rm-accent-hover hover:bg-rm-accent/30 mr-1 whitespace-nowrap"
            >
              {isFa
                ? `لغو تمرکز معامله AI (${highlightedArenaTrade.side} ${highlightedArenaTrade.symbol})`
                : `Clear AI Trade (${highlightedArenaTrade.side} ${highlightedArenaTrade.symbol})`}
            </button>
          ) : highlightedAuditSignal && onClearAuditHighlight ? (
            <button
              type="button"
              onClick={onClearAuditHighlight}
              className="rounded border border-rm-amber/50 bg-rm-amber/15 px-2 py-0.5 text-[11px] text-rm-amber-ink hover:bg-rm-amber/25 mr-1 whitespace-nowrap"
            >
              {isFa
                ? `لغو تمرکز ممیزی (#${highlightedAuditSignal.barIndex})`
                : `Clear Audit Focus (#${highlightedAuditSignal.barIndex})`}
            </button>
          ) : highlightedAlert && onClearAlertHighlight ? (
            <button
              type="button"
              data-testid="return-unified-verdict-btn"
              onClick={onClearAlertHighlight}
              className="rounded border border-rm-accent/50 bg-rm-accent/15 px-2 py-0.5 text-[11px] text-rm-accent-hover hover:bg-rm-accent/25 mr-1 whitespace-nowrap"
            >
              {isFa
                ? `نمایش: ${highlightedAlert.setupName} · بازگشت به برآیند`
                : `Watch Plotted · Return to Unified Verdict`}
            </button>
          ) : null}

          {arenaChampionPosition && arenaChampionPosition.symbol === snapshot.symbol && !highlightedArenaTrade && (
            <button
              type="button"
              onClick={() => setShowArenaOverlay((v) => !v)}
              data-testid="toggle-arena-overlay-btn"
              className={`rounded border px-2 py-0.5 text-[10.5px] whitespace-nowrap transition-colors ${
                showArenaOverlay
                  ? "border-rm-accent/50 bg-rm-accent/15 text-rm-accent-hover"
                  : "border-rm-border bg-rm-canvas text-rm-subtle hover:text-rm-ink"
              }`}
            >
              {isFa ? "لایه قهرمان AI" : "AI Champ"}
            </button>
          )}

          {/* Quick Zoom Window Presets (bars) */}
          <div
            className="hidden sm:flex items-center gap-0.5 rounded-md border border-rm-border bg-rm-canvas p-0.5 text-[10.5px] font-mono tabular-nums"
            role="group"
            aria-label={isFa ? "بازه تعداد کندل" : "Visible bars preset"}
          >
            {[
              { label: "30", count: 30 },
              { label: "60", count: 60 },
              { label: "100", count: 100 },
              { label: isFa ? "همه" : "All", count: Math.max(DEFAULT_VISIBLE_BARS, totalBars) },
            ].map((rng) => {
              const target = Math.min(totalBars || rng.count, rng.count);
              const isAct = Math.abs(visibleCount - target) <= 3;
              return (
                <button
                  key={rng.label}
                  type="button"
                  onClick={() => {
                    const next = clampViewport(target, panOffset, totalBars, MIN_VISIBLE_BARS);
                    setVisibleCount(next.visibleCount);
                    setPanOffset(next.panOffset);
                  }}
                  className={`rounded px-1.5 py-0.5 whitespace-nowrap transition-colors ${
                    isAct
                      ? "bg-rm-accent/20 text-rm-accent-hover font-semibold"
                      : "text-rm-subtle hover:text-rm-ink"
                  }`}
                >
                  {rng.label}
                </button>
              );
            })}
          </div>

          <button
            type="button"
            onClick={() => zoomBy(0.78)}
            title={isFa ? "بزرگ‌نمایی (+ یا اسکرول بالا)" : "Zoom in (+ or scroll up)"}
            aria-label="Zoom in"
            className="rounded-md border border-rm-border bg-rm-canvas p-1 text-rm-muted hover:border-rm-border-strong hover:text-rm-ink"
          >
            <ZoomIn className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => zoomBy(1.28)}
            title={isFa ? "کوچک‌نمایی (- یا اسکرول پایین)" : "Zoom out (- or scroll down)"}
            aria-label="Zoom out"
            className="rounded-md border border-rm-border bg-rm-canvas p-1 text-rm-muted hover:border-rm-border-strong hover:text-rm-ink"
          >
            <ZoomOut className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            data-testid="chart-autoscale-btn"
            onClick={() => {
              setYScale(1);
              setYPanFrac(0);
              setAutoScale(true);
            }}
            title={isFa ? "تنظیم خودکار محور قیمت (یا دابل‌کلیک روی اعداد قیمت)" : "Auto-fit price scale (or double-click price axis)"}
            className={`rounded-md border px-2 py-0.5 text-[10.5px] font-mono font-semibold whitespace-nowrap transition-colors ${
              autoScale
                ? "border-rm-accent/60 bg-rm-accent/15 text-rm-accent-hover"
                : "border-rm-border bg-rm-canvas text-rm-muted hover:text-rm-ink"
            }`}
          >
            Auto
          </button>
          {/* OpenTick-Style Bar Replay Trigger */}
          <button
            type="button"
            data-testid="chart-replay-btn"
            onClick={() => {
              triggerHaptic("tap");
              if (replayState !== "off") {
                setReplayState("off");
                setReplayCursor(null);
                setPickingReplayBar(false);
              } else {
                const defaultCut = Math.max(
                  15,
                  Math.floor(snapshot.bars.length * 0.65)
                );
                setReplayCursor(defaultCut);
                setReplayState("paused");
                setPanOffset(0);
              }
            }}
            title={isFa ? "بازپخش کندل به کندل (Bar Replay)" : "Bar Replay (practice reading price action)"}
            className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] font-medium whitespace-nowrap transition-colors ${
              replayState !== "off"
                ? "border-rm-accent/70 bg-rm-accent/20 text-rm-accent-hover"
                : "border-rm-border bg-rm-canvas text-rm-muted hover:border-rm-border-strong hover:text-rm-ink"
            }`}
          >
            <History className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">{isFa ? "بازپخش" : "Replay"}</span>
          </button>
          <button
            type="button"
            data-testid="chart-snapshot-btn"
            onClick={handleDownloadPng}
            title={isFa ? "ذخیره تصویر نمودار (PNG)" : "Save chart PNG"}
            aria-label="Save chart PNG"
            className="rounded-md border border-rm-border bg-rm-canvas p-1 text-rm-muted hover:border-rm-border-strong hover:text-rm-ink"
          >
            <Camera className="h-3.5 w-3.5" />
          </button>
          {isFullscreen && (
            <button
              type="button"
              data-testid="chart-landscape-btn"
              onClick={async () => {
                triggerHaptic("tap");
                const next = !landscapeLocked;
                const ok = await toggleLandscapeOrientation(next);
                if (ok) setLandscapeLocked(next);
              }}
              title={isFa ? "چرخش افقی نمودار" : "Toggle landscape chart"}
              aria-label={isFa ? "چرخش افقی نمودار" : "Toggle landscape chart"}
              className={`lg:hidden rounded-md border p-1 transition-colors ${
                landscapeLocked
                  ? "border-rm-accent/70 bg-rm-accent/20 text-rm-accent-hover"
                  : "border-rm-border bg-rm-canvas text-rm-muted hover:border-rm-border-strong hover:text-rm-ink"
              }`}
            >
              <RotateCw className="h-3.5 w-3.5" />
            </button>
          )}
          <button
            type="button"
            data-testid="chart-fullscreen-btn"
            onClick={() => setIsFullscreen((v) => !v)}
            title={isFa ? "تمام‌صفحه (کلید F)" : "Fullscreen (F)"}
            aria-label={isFullscreen ? "Exit fullscreen" : "Enter fullscreen"}
            className={`rounded-md border p-1 transition-colors ${
              isFullscreen
                ? "border-rm-accent/70 bg-rm-accent/20 text-rm-accent-hover"
                : "border-rm-border bg-rm-canvas text-rm-muted hover:border-rm-border-strong hover:text-rm-ink"
            }`}
          >
            {isFullscreen ? <Minimize2 className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />}
          </button>
        </div>
      </div>

      {/* Streamlined Primary Overlay Toggles + Collapsible Extra Layers */}
      <div className="border-b border-rm-border px-4 py-1.5 space-y-1.5">
        <div className="flex flex-wrap items-center justify-between gap-1.5">
          <div className="flex flex-wrap items-center gap-1.5">
            {[
              {
                id: "trade-box",
                label: isFa ? "ستاپ Entry / SL / TP1 / TP2" : "Entry / SL / TP1 / TP2",
                active: showTradeBox,
                toggle: () => setShowTradeBox((v) => !v),
              },
              {
                id: "liquidity-grabs",
                label: isFa ? "گرب سقف و کف" : "Liquidity Grabs",
                active: showLiquidityGrabs,
                toggle: () => setShowLiquidityGrabs((v) => !v),
              },
              {
                id: "bos-choch",
                label: "BOS / CHoCH",
                active: showStructure,
                toggle: () => setShowStructure((v) => !v),
              },
              {
                id: "structure-fvg",
                label: isFa ? "نواحی FVG" : "FVG Zones",
                active: showStructureFvg,
                toggle: () => setShowStructureFvg((v) => !v),
              },
              {
                id: "predict-cone",
                label: isFa ? "پیش‌بینی (+۱۲)" : "Predict (+12b)",
                active: showPredictCone,
                toggle: () => setShowPredictCone((v) => !v),
              },
            ].map((item) => (
              <button
                key={item.id}
                type="button"
                data-testid={`chart-toggle-${item.id}`}
                onClick={item.toggle}
                aria-pressed={item.active}
                className={`rounded-md border px-2.5 py-0.5 text-[11px] font-medium whitespace-nowrap transition-colors ${
                  item.active
                    ? "border-rm-accent/60 bg-rm-accent/15 text-rm-accent-hover"
                    : "border-rm-border bg-rm-header text-rm-subtle hover:border-rm-border-strong hover:text-rm-ink"
                }`}
              >
                {item.label}
              </button>
            ))}
          </div>

          <button
            type="button"
            data-testid="chart-toggle-more-layers"
            onClick={() => setShowMoreLayers((v) => !v)}
            className="inline-flex items-center gap-1 rounded-md border border-rm-border bg-rm-canvas px-2 py-0.5 text-[11px] font-medium text-rm-muted hover:text-rm-ink whitespace-nowrap"
          >
            <SlidersHorizontal className="h-3 w-3" />
            {isFa
              ? showMoreLayers
                ? "بستن لایه‌های بیشتر"
                : "لایه‌های بیشتر"
              : showMoreLayers
                ? "Hide Extra Layers"
                : "More Layers"}
          </button>
        </div>

        {showMoreLayers && (
          <div className="flex flex-wrap items-center gap-1.5 pt-1 border-t border-rm-border/60">
            {[
              {
                id: "trade-levels",
                label: isFa ? "خطوط خط‌چین ورود/SL" : "Dashed Entry/SL Lines",
                active: showLevels,
                toggle: () => setShowLevels((v) => !v),
              },
              {
                id: "swing-callouts",
                label: isFa ? "قیمت سوئینگ‌ها" : "Swing Prices",
                active: showSwingCallouts,
                toggle: () => setShowSwingCallouts((v) => !v),
              },
              {
                id: "all-raw-fvg",
                label: isFa ? "سایر نواحی FVG خام" : "All Raw FVGs",
                active: showAllRawFvgs,
                toggle: () => setShowAllRawFvgs((v) => !v),
              },
              {
                id: "mirza-ob",
                label: "Mirza 1H OB",
                active: showMirzaOb,
                toggle: () => setShowMirzaOb((v) => !v),
              },
              {
                id: "ifvg",
                label: "IFVG V2",
                active: showIfvg,
                toggle: () => setShowIfvg((v) => !v),
              },
              {
                id: "liquidity",
                label: isFa ? "نقدینگی (PDH / آسیا)" : "Liquidity (PDH/Asia)",
                active: showLiquidity,
                toggle: () => setShowLiquidity((v) => !v),
              },
              {
                id: "volume-profile",
                label: "Volume Profile",
                active: showVolumeProfile,
                toggle: () => setShowVolumeProfile((v) => !v),
              },
              {
                id: "rsi-pane",
                label: "RSI Pane",
                active: showRsiPane,
                toggle: () => setShowRsiPane((v) => !v),
              },
            ].map((item) => (
              <button
                key={item.id}
                type="button"
                data-testid={`chart-toggle-${item.id}`}
                onClick={item.toggle}
                aria-pressed={item.active}
                className={`rounded-md border px-2 py-0.5 text-[11px] font-medium whitespace-nowrap transition-colors ${
                  item.active
                    ? "border-rm-accent/60 bg-rm-accent/15 text-rm-accent-hover"
                    : "border-rm-border bg-rm-header text-rm-subtle hover:border-rm-border-strong hover:text-rm-ink"
                }`}
              >
                {item.label}
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Compact Top OHLCV + % Change Header Strip */}
      {activeBar && (
        <div
          dir="ltr"
          className="flex flex-wrap items-center justify-between gap-2 border-b border-rm-border/80 bg-rm-header px-4 py-1.5 text-xs font-mono tabular-nums text-rm-subtle"
        >
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
            <span className="text-rm-ink font-semibold">
              {snapshot.symbol} · {snapshot.timeframe.toUpperCase()}
            </span>
            <span>UTC {fmtTime(activeBar.time, true)}</span>
            <span>O {fmtPrice(activeBar.open)}</span>
            <span>H {fmtPrice(activeBar.high)}</span>
            <span>L {fmtPrice(activeBar.low)}</span>
            <span className={activeBar.close >= activeBar.open ? "text-rm-jade" : "text-rm-crimson"}>
              C {fmtPrice(activeBar.close)}
            </span>
            <span className={barPctChange >= 0 ? "text-rm-jade" : "text-rm-crimson"}>
              ({barPctChange >= 0 ? "+" : ""}
              {barPctChange.toFixed(2)}%)
            </span>
          </div>
          <div className="hidden sm:flex items-center gap-2 text-[11px] text-rm-subtle">
            <span>EMA20 {activeEma20 ? fmtPrice(activeEma20) : "—"}</span>
            <span>·</span>
            <span>EMA50 {activeEma50 ? fmtPrice(activeEma50) : "—"}</span>
            <span>·</span>
            <span>RSI {Number.isFinite(activeRsi) ? activeRsi.toFixed(1) : "—"}</span>
            <span>·</span>
            <span>RVOL {Number.isFinite(activeRvol) ? `${activeRvol.toFixed(2)}x` : "—"}</span>
            <span>·</span>
            <span>Vol {activeBar ? (activeBar.volume >= 1000 ? `${(activeBar.volume / 1000).toFixed(1)}K` : activeBar.volume.toFixed(0)) : "—"}</span>
          </div>
        </div>
      )}

      {/* Active Trade Setup Strip + One-Click Paper Entry (only when BUY/SELL setup is live) */}
      {tradeLevels && tradeLevels.action !== "HOLD" && (
        <div
          data-testid="chart-trade-setup-bar"
          dir={isFa ? "rtl" : "ltr"}
          className="flex flex-wrap items-center justify-between gap-2 border-b border-rm-border bg-rm-surface/90 px-4 py-1.5 text-xs"
        >
          <div
            dir="ltr"
            className="flex flex-wrap items-center gap-x-3 gap-y-1 font-mono tabular-nums text-[11px]"
          >
            <span
              className={`font-bold ${
                tradeLevels.action === "BUY" ? "text-rm-jade" : "text-rm-crimson"
              }`}
            >
              {tradeLevels.action}
            </span>
            <span className="text-rm-ink">
              E <strong>{fmtPrice(tradeLevels.entryAnchor)}</strong>
            </span>
            <span className="text-rm-crimson">
              SL <strong>{fmtPrice(tradeLevels.invalidationLevel)}</strong>
            </span>
            <span className="text-rm-jade">
              TP1 <strong>{fmtPrice(tradeLevels.target1_5R)}</strong>
            </span>
            <span className="text-rm-accent-hover">
              TP2 <strong>{fmtPrice(tradeLevels.target2R)}</strong>
            </span>
            {tradePlanMeta?.lotLabel && (
              <span className="text-rm-muted hidden md:inline">
                · {tradePlanMeta.lotLabel}
                {typeof tradePlanMeta.riskUsd === "number"
                  ? ` ($${tradePlanMeta.riskUsd.toFixed(0)})`
                  : ""}
                {tradePlanMeta.trimmed && tradePlanMeta.trimPct
                  ? ` · -${tradePlanMeta.trimPct}%`
                  : ""}
              </span>
            )}
          </div>

          {onQuickPaperEntry && (
            <button
              type="button"
              onClick={onQuickPaperEntry}
              disabled={hasActivePaperTrade}
              data-testid="chart-quick-paper-entry-btn"
              className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-[11px] font-semibold whitespace-nowrap transition-colors ${
                hasActivePaperTrade
                  ? "border border-rm-jade/40 bg-rm-jade/12 text-rm-jade cursor-default"
                  : tradeLevels.action === "BUY"
                    ? "bg-rm-jade text-rm-accent-contrast hover:opacity-90"
                    : "bg-rm-crimson text-white hover:opacity-90"
              }`}
            >
              {hasActivePaperTrade ? (
                <Check className="h-3.5 w-3.5" />
              ) : (
                <PlayCircle className="h-3.5 w-3.5" />
              )}
              <span>
                {hasActivePaperTrade
                  ? isFa
                    ? "در ژورنال باز است"
                    : "Open in Journal"
                  : isFa
                    ? "ورود آزمایشی سریع"
                    : "One-Click Paper Entry"}
              </span>
            </button>
          )}
        </div>
      )}

      {/* High-DPI Canvas + TradingView-Style Floating Controls */}
      <div
        ref={containerRef}
        dir="ltr"
        className={`relative w-full select-none bg-rm-canvas ${isFullscreen ? "flex-1" : ""}`}
      >
        <canvas
          ref={canvasRef}
          data-testid="candlestick-canvas"
          style={{ width: size.width, height: size.height, touchAction: "none" }}
          onMouseDown={handleMouseDown}
          onMouseMove={handleMouseMove}
          onMouseUp={handleMouseUp}
          onDoubleClick={handleDoubleClick}
          onTouchStart={(e) => {
            if (e.touches.length === 2) {
              // 2-finger pinch-to-zoom anchored at midpoint
              cancelTouchCrosshairTimer();
              touchCrosshairRef.current.active = false;
              setTouchCrosshairActive(false);
              panDragRef.current.active = false;
              const dx = e.touches[0].clientX - e.touches[1].clientX;
              const dy = e.touches[0].clientY - e.touches[1].clientY;
              const dist = Math.max(10, Math.hypot(dx, dy));
              const rect = e.currentTarget.getBoundingClientRect();
              const midX = (e.touches[0].clientX + e.touches[1].clientX) / 2 - rect.left;
              const anchorFraction = Math.max(0.05, Math.min(0.95, (midX - 12) / Math.max(1, rect.width - 104)));
              pinchRef.current = {
                active: true,
                startDist: dist,
                startVisibleCount: visibleCount,
                startPanOffset: panOffset,
                anchorFraction,
              };
            } else if (e.touches.length === 1 && activeTool === "none") {
              pinchRef.current.active = false;
              const rect = e.currentTarget.getBoundingClientRect();
              const touch = e.touches[0];
              const relX = touch.clientX - rect.left;
              const relY = touch.clientY - rect.top;
              const isYAxis = relX > chartGeom.padLeft + chartGeom.plotW;
              panDragRef.current = {
                active: true,
                mode: isYAxis ? "yaxis" : "plot",
                startX: touch.clientX,
                startY: touch.clientY,
                startOffset: panOffset,
                startYScale: yScale,
                startYPanFrac: yPanFrac,
              };

              // Arm 260ms long-press crosshair lock when pressing inside plot area
              cancelTouchCrosshairTimer();
              if (!isYAxis && chartGeom.count > 0) {
                touchCrosshairRef.current.startX = touch.clientX;
                touchCrosshairRef.current.startY = touch.clientY;
                touchCrosshairRef.current.timerId = window.setTimeout(() => {
                  panDragRef.current.active = false;
                  touchCrosshairRef.current.active = true;
                  setTouchCrosshairActive(true);
                  triggerHaptic("tap");
                  const slots = chartGeom.totalSlots || chartGeom.count;
                  const stepX = chartGeom.plotW / Math.max(1, slots);
                  const localIdx = Math.max(
                    0,
                    Math.min(chartGeom.count - 1, Math.floor((relX - chartGeom.padLeft) / stepX))
                  );
                  const barIdx = startIdx + localIdx;
                  touchCrosshairRef.current.lastBarIdx = barIdx;
                  setHoverIdx(barIdx);
                  setHoverCoords({ x: relX, y: relY });
                }, 260);
              }
            }
          }}
          onTouchMove={(e) => {
            if (e.touches.length === 2 && pinchRef.current.active) {
              cancelTouchCrosshairTimer();
              const dx = e.touches[0].clientX - e.touches[1].clientX;
              const dy = e.touches[0].clientY - e.touches[1].clientY;
              const dist = Math.max(10, Math.hypot(dx, dy));
              const zoomFactor = pinchRef.current.startDist / dist; // spread fingers -> smaller count (zoom in)
              const next = zoomViewportAtAnchor({
                visibleCount: pinchRef.current.startVisibleCount,
                panOffset: pinchRef.current.startPanOffset,
                totalBars,
                zoomFactor,
                anchorFraction: pinchRef.current.anchorFraction,
                minBars: MIN_VISIBLE_BARS,
              });
              setVisibleCount(next.visibleCount);
              setPanOffset(next.panOffset);
            } else if (e.touches.length === 1 && touchCrosshairRef.current.active) {
              const rect = e.currentTarget.getBoundingClientRect();
              const relX = e.touches[0].clientX - rect.left;
              const relY = e.touches[0].clientY - rect.top;
              const slots = chartGeom.totalSlots || chartGeom.count;
              const stepX = chartGeom.plotW / Math.max(1, slots);
              const localIdx = Math.max(
                0,
                Math.min(chartGeom.count - 1, Math.floor((relX - chartGeom.padLeft) / stepX))
              );
              const barIdx = startIdx + localIdx;
              if (barIdx !== touchCrosshairRef.current.lastBarIdx) {
                touchCrosshairRef.current.lastBarIdx = barIdx;
              }
              setHoverIdx(barIdx);
              setHoverCoords({ x: relX, y: relY });
            } else if (e.touches.length === 1 && panDragRef.current.active && activeTool === "none") {
              const moveDist = Math.hypot(
                e.touches[0].clientX - touchCrosshairRef.current.startX,
                e.touches[0].clientY - touchCrosshairRef.current.startY
              );
              if (moveDist > 8) {
                cancelTouchCrosshairTimer();
              }
              if (panDragRef.current.mode === "yaxis") {
                const dy = panDragRef.current.startY - e.touches[0].clientY;
                const nextScale = Math.max(0.35, Math.min(3.5, panDragRef.current.startYScale * Math.exp(dy * 0.006)));
                setAutoScale(false);
                setYScale(nextScale);
                return;
              }
              const dx = e.touches[0].clientX - panDragRef.current.startX;
              const stepX = chartGeom.plotW / Math.max(1, chartGeom.totalSlots || chartGeom.count);
              const barShift = Math.round(dx / Math.max(2, stepX));
              const clamped = clampViewport(visibleCount, panDragRef.current.startOffset + barShift, totalBars, MIN_VISIBLE_BARS);
              setPanOffset(clamped.panOffset);
            }
          }}
          onMouseLeave={() => {
            setHoverIdx(null);
            setHoverCoords(null);
            setHoverZone("none");
          }}
          className={`block ${
            hoverZone === "yaxis"
              ? "cursor-ns-resize"
              : activeTool === "none"
                ? "cursor-grab active:cursor-grabbing"
                : activeTool === "select"
                  ? "cursor-pointer"
                  : "cursor-crosshair"
          }`}
        />

        {/* Floating Mobile Long-Press OHLC Crosshair HUD (stays above finger for clear reading) */}
        {touchCrosshairActive && hoverIdx !== null && bars[hoverIdx] && (() => {
          const b = bars[hoverIdx];
          const barChgPct = b.open > 0 ? ((b.close - b.open) / b.open) * 100 : 0;
          const isUp = b.close >= b.open;
          return (
            <div
              data-testid="mobile-touch-ohlc-hud"
              dir="ltr"
              className="pointer-events-none absolute top-2 inset-x-2 z-20 flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5 rounded-lg border border-rm-accent/55 bg-rm-header/95 backdrop-blur-md px-2.5 py-1.5 text-[10.5px] font-mono tabular-nums shadow-lg"
            >
              <span className="text-rm-muted">{fmtTime(b.time, true)}</span>
              <span className="flex items-center gap-1.5 text-rm-ink">
                <span>O {fmtPrice(b.open)}</span>
                <span>H {fmtPrice(b.high)}</span>
                <span>L {fmtPrice(b.low)}</span>
                <span className={isUp ? "text-rm-jade font-semibold" : "text-rm-crimson font-semibold"}>
                  C {fmtPrice(b.close)} ({barChgPct >= 0 ? "+" : ""}{barChgPct.toFixed(2)}%)
                </span>
              </span>
            </div>
          );
        })()}

        {/* Triggered Drawing-Line Price Cross Alert Toast (OpenTick geometry engine) */}
        {lineAlertBanner && (
          <div
            data-testid="drawing-line-alert-toast"
            dir={isFa ? "rtl" : "ltr"}
            className="absolute top-2.5 inset-x-3 sm:inset-x-auto sm:start-3 z-20 flex items-center justify-between gap-2.5 rounded-lg border border-rm-amber/60 bg-rm-header/95 backdrop-blur-md px-3 py-2 text-xs text-rm-amber shadow-lg"
          >
            <div className="flex items-center gap-2 min-w-0">
              <Bell className="h-3.5 w-3.5 shrink-0" />
              <span className="truncate font-medium">
                {isFa
                  ? `عبور قیمت از خط ${lineAlertBanner.drawingType === "hline" ? "افقی" : "روند"} (${fmtPrice(lineAlertBanner.linePrice)}) ← ${fmtPrice(lineAlertBanner.currentPrice)}`
                  : `Price crossed ${lineAlertBanner.drawingType} (${fmtPrice(lineAlertBanner.linePrice)}) → ${fmtPrice(lineAlertBanner.currentPrice)}`}
              </span>
            </div>
            <button
              type="button"
              onClick={() => setLineAlertBanner(null)}
              aria-label={isFa ? "بستن هشدار" : "Dismiss alert"}
              className="text-rm-muted hover:text-rm-ink shrink-0"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        {/* Pick Replay Bar Prompt Pill */}
        {pickingReplayBar && (
          <div
            dir={isFa ? "rtl" : "ltr"}
            className="absolute top-2.5 left-3 z-20 flex items-center gap-2 rounded-md border border-rm-accent/60 bg-rm-header/95 px-3 py-1.5 text-xs text-rm-accent shadow-md"
          >
            <History className="h-3.5 w-3.5 shrink-0" />
            <span>
              {isFa
                ? "روی هر کندل کلیک کنید تا بازپخش از همان نقطه شروع شود"
                : "Tap any candle on the chart to start replay from that bar"}
            </span>
            <button
              type="button"
              onClick={() => setPickingReplayBar(false)}
              className="text-rm-muted hover:text-rm-ink"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        {/* Active Drawing Prompt Pill (top-left inside canvas when tool active) */}
        {activeTool !== "none" && activeToolMeta && (
          <div className="absolute top-2.5 left-3 z-10 flex items-center gap-2 rounded-md border border-rm-accent/50 bg-rm-header/95 px-2.5 py-1 text-[11px] text-rm-accent-hover shadow-sm">
            {activeToolMeta.icon}
            <span>
              {isFa ? activeToolMeta.labelFa : activeToolMeta.labelEn}
              {activeTool === "select"
                ? selectedDrawingId
                  ? isFa
                    ? " · انتخاب شد"
                    : " · Selected"
                  : isFa
                    ? " · روی ترسیم کلیک کنید"
                    : " · Click a drawing"
                : activeTool === "hline"
                  ? isFa
                    ? " · روی چارت کلیک کنید"
                    : " · Click chart to place"
                  : draftStart
                    ? isFa
                      ? " · نقطه دوم را انتخاب کنید"
                      : " · Click end point"
                    : isFa
                      ? " · نقطه اول را انتخاب کنید"
                      : " · Click start point"}
            </span>
            {selectedDrawingId && activeTool === "select" && (() => {
              const sel = drawings.find((d) => d.id === selectedDrawingId);
              const alertable = sel && (sel.type === "hline" || sel.type === "trendline");
              return (
                <>
                  {alertable && (
                    <button
                      type="button"
                      data-testid="toggle-drawing-line-alert-btn"
                      onClick={() => {
                        triggerHaptic("tap");
                        const next = drawings.map((d) =>
                          d.id === selectedDrawingId
                            ? { ...d, alertEnabled: !d.alertEnabled, lastAlertAtSec: 0 }
                            : d
                        );
                        commitDrawings(next);
                      }}
                      title={
                        sel.alertEnabled
                          ? isFa
                            ? "حذف هشدار عبور قیمت از خط"
                            : "Remove line-cross alert"
                          : isFa
                            ? "تنظیم هشدار عبور قیمت از این خط"
                            : "Alert when price crosses this line"
                      }
                      className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10.5px] font-medium ${
                        sel.alertEnabled
                          ? "bg-rm-amber/25 text-rm-amber"
                          : "bg-rm-elevated text-rm-body hover:text-rm-ink"
                      }`}
                    >
                      {sel.alertEnabled ? (
                        <BellOff className="h-3 w-3" />
                      ) : (
                        <Bell className="h-3 w-3" />
                      )}
                      <span>
                        {sel.alertEnabled
                          ? isFa
                            ? "هشدار روشن"
                            : "Alert On"
                          : isFa
                            ? "هشدار خط"
                            : "Line Alert"}
                      </span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      commitDrawings(drawings.filter((d) => d.id !== selectedDrawingId));
                      setSelectedDrawingId(null);
                    }}
                    aria-label="Delete selected drawing"
                    className="rounded bg-rm-crimson/20 px-1.5 py-0.5 text-rm-crimson-ink hover:bg-rm-crimson/35"
                  >
                    <Trash2 className="h-3 w-3" />
                  </button>
                </>
              );
            })()}
            <button
              type="button"
              onClick={() => {
                setActiveTool("none");
                setDraftStart(null);
                setDraftPreview(null);
              }}
              aria-label="Exit drawing tool"
              className="text-rm-subtle hover:text-rm-ink"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        {/* OpenTick-Style Floating Bar Replay Dock (Mobile & Desktop Thumb-Friendly) */}
        {replayState !== "off" && replayCursor !== null && (
          <ChartReplayDock
            isFa={isFa}
            replayState={replayState}
            replayCursor={replayCursor}
            totalSnapshotBars={snapshot.bars.length}
            replaySpeed={replaySpeed}
            onTogglePlay={() => setReplayState((s) => (s === "playing" ? "paused" : "playing"))}
            onStepBack={() => {
              setReplayState("paused");
              setReplayCursor((c) => Math.max(15, (c ?? 15) - 1));
            }}
            onStepForward={() => {
              setReplayState("paused");
              setReplayCursor((c) => Math.min(snapshot.bars.length - 1, (c ?? 15) + 1));
            }}
            onChangeSpeed={setReplaySpeed}
            onScrubCursor={(cursor) => {
              setReplayState("paused");
              setReplayCursor(cursor);
            }}
            onPickBar={() => {
              setReplayState("paused");
              setPickingReplayBar(true);
            }}
            onExit={() => {
              setReplayState("off");
              setReplayCursor(null);
              setPickingReplayBar(false);
            }}
          />
        )}

        {/* Top-Right Floating Draw Tool Menu + Magnet Snap + Undo + Clear */}
        <div className="absolute top-2.5 right-24 z-20 flex items-center gap-1.5">
          <div className="relative">
            <button
              type="button"
              data-testid="chart-draw-menu-btn"
              onClick={() => setDrawMenuOpen((o) => !o)}
              aria-label={isFa ? "ابزار ترسیم نمودار" : "Drawing tools"}
              title={isFa ? "ابزار ترسیم" : "Draw tools"}
              className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-1 text-[11px] font-medium backdrop-blur-xs transition-colors ${
                activeTool !== "none" || drawMenuOpen
                  ? "border-rm-accent/70 bg-rm-accent/20 text-rm-accent-hover"
                  : "border-rm-border bg-rm-header/90 text-rm-muted hover:border-rm-border-strong hover:text-rm-ink"
              }`}
            >
              <Pencil className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">{isFa ? "ترسیم" : "Draw"}</span>
            </button>

            {drawMenuOpen && (
              <div
                data-testid="chart-draw-popover"
                className="absolute top-8 right-0 w-48 rounded-md border border-rm-border bg-rm-header p-1 shadow-xl space-y-0.5"
              >
                {toolItems.map((tool) => (
                  <button
                    key={tool.id}
                    type="button"
                    data-testid={`draw-tool-${tool.id}`}
                    onClick={() => {
                      setActiveTool(tool.id);
                      setDraftStart(null);
                      setDraftPreview(null);
                      setDrawMenuOpen(false);
                    }}
                    className={`flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-[11px] transition-colors ${
                      activeTool === tool.id
                        ? "bg-rm-accent/20 text-rm-accent-hover"
                        : "text-rm-muted hover:bg-rm-elevated hover:text-rm-ink"
                    }`}
                  >
                    {tool.icon}
                    <span>{isFa ? tool.labelFa : tool.labelEn}</span>
                  </button>
                ))}
              </div>
            )}
          </div>

          <button
            type="button"
            data-testid="chart-magnet-btn"
            onClick={() => setMagnetEnabled((v) => !v)}
            aria-pressed={magnetEnabled}
            title={isFa ? "آهنربای چسبیدن به کندل (کلید M)" : "Magnet OHLC snap (M)"}
            className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] backdrop-blur-xs transition-colors ${
              magnetEnabled
                ? "border-rm-accent/60 bg-rm-accent/15 text-rm-accent-hover"
                : "border-rm-border bg-rm-header/90 text-rm-muted hover:text-rm-ink"
            }`}
          >
            <Magnet className="h-3.5 w-3.5" />
          </button>

          <button
            type="button"
            data-testid="chart-draw-undo-btn"
            onClick={handleUndo}
            disabled={undoStack.length === 0}
            aria-label={isFa ? "بازگردانی ترسیم (Ctrl+Z)" : "Undo drawing (Ctrl+Z)"}
            title={isFa ? "بازگردانی (Ctrl+Z)" : "Undo (Ctrl+Z)"}
            className="inline-flex items-center gap-1 rounded-md border border-rm-border bg-rm-header/90 px-2 py-1 text-[11px] text-rm-muted hover:border-rm-border-strong hover:text-rm-ink disabled:opacity-40"
          >
            <Undo2 className="h-3.5 w-3.5" />
          </button>

          <button
            type="button"
            data-testid="chart-draw-clear-btn"
            onClick={handleClearDrawings}
            disabled={drawings.length === 0}
            aria-label={isFa ? "پاک کردن همه ترسیم‌ها" : "Clear drawings"}
            title={isFa ? "پاک کردن ترسیم‌ها" : "Clear drawings"}
            className="inline-flex items-center gap-1 rounded-md border border-rm-border bg-rm-header/90 px-2 py-1 text-[11px] text-rm-muted hover:border-rm-crimson/60 hover:text-rm-crimson-ink disabled:opacity-40"
          >
            <Trash2 className="h-3.5 w-3.5" />
          </button>
        </div>

        {/* TradingView-Style Floating Bottom Navigation Dock (Zoom, Pan, Jump to Latest, Reset) */}
        <div
          data-testid="chart-nav-dock"
          className="absolute bottom-8 left-1/2 -translate-x-1/2 z-20 flex items-center gap-1 rounded-lg border border-rm-border bg-rm-header/90 px-1.5 py-1 backdrop-blur-xs shadow-md"
        >
          <button
            type="button"
            onClick={() => zoomBy(1.25)}
            title={isFa ? "کوچک‌نمایی (-)" : "Zoom out (-)"}
            aria-label="Zoom out"
            className="rounded p-1 text-rm-muted hover:bg-rm-elevated hover:text-rm-ink"
          >
            <ZoomOut className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => zoomBy(0.8)}
            title={isFa ? "بزرگ‌نمایی (+)" : "Zoom in (+)"}
            aria-label="Zoom in"
            className="rounded p-1 text-rm-muted hover:bg-rm-elevated hover:text-rm-ink"
          >
            <ZoomIn className="h-3.5 w-3.5" />
          </button>
          <span className="h-3.5 w-px bg-rm-border mx-0.5" aria-hidden="true" />
          <button
            type="button"
            onClick={() => panByBars(Math.max(4, Math.round(visibleCount * 0.2)))}
            disabled={startIdx <= 0}
            title={isFa ? "حرکت به گذشته (←)" : "Pan earlier (←)"}
            aria-label="Pan left"
            className="rounded p-1 text-rm-muted hover:bg-rm-elevated hover:text-rm-ink disabled:opacity-35"
          >
            <ChevronLeft className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => panByBars(-Math.max(4, Math.round(visibleCount * 0.2)))}
            disabled={panOffset <= 0}
            title={isFa ? "حرکت به کندل‌های جدیدتر (→)" : "Pan newer (→)"}
            aria-label="Pan right"
            className="rounded p-1 text-rm-muted hover:bg-rm-elevated hover:text-rm-ink disabled:opacity-35"
          >
            <ChevronRight className="h-3.5 w-3.5" />
          </button>
          {panOffset > 0 && (
            <button
              type="button"
              data-testid="chart-jump-latest-btn"
              onClick={() => setPanOffset(0)}
              title={isFa ? "پرش به آخرین کندل زنده" : "Jump to latest candle"}
              className="inline-flex items-center gap-0.5 rounded bg-rm-accent/20 px-1.5 py-0.5 text-[10.5px] font-medium text-rm-accent-hover hover:bg-rm-accent/30 whitespace-nowrap"
            >
              <ChevronsRight className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">{isFa ? "آخرین" : "Live"}</span>
            </button>
          )}
          <span className="h-3.5 w-px bg-rm-border mx-0.5" aria-hidden="true" />
          <button
            type="button"
            data-testid="chart-reset-view-btn"
            onClick={resetView}
            title={isFa ? "بازنشانی نما (دابل‌کلیک یا کلید 0)" : "Reset view (double-click or 0)"}
            aria-label={isFa ? "بازنشانی نمای نمودار" : "Reset chart view"}
            className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10.5px] font-medium text-rm-ink hover:bg-rm-elevated hover:text-rm-accent-hover whitespace-nowrap"
          >
            <RotateCcw className="h-3 w-3" />
            <span className="hidden sm:inline">{isFa ? "بازنشانی" : "Reset"}</span>
          </button>
        </div>
      </div>

      {/* Subtle Interaction Hint Footer (unboxed, clean typography) */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-rm-border/70 bg-rm-header px-4 py-1 text-[10.5px] text-rm-subtle">
        <span>
          {isFa
            ? "اسکرول: زوم روی مکان ماوس · کشیدن: جابه‌جایی · کشیدن اعداد قیمت: تنظیم ارتفاع · دابل‌کلیک: بازنشانی"
            : "Wheel: cursor zoom · Drag: pan · Drag price axis: scale height · Double-click: reset"}
        </span>
        <span dir="ltr" className="font-mono tabular-nums">
          {visibleCount}/{totalBars} bars{!autoScale ? ` · Y ${yScale.toFixed(2)}x` : " · Auto"}
        </span>
      </div>
    </section>
  );
};
