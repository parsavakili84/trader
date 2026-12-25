import React, { useMemo, useState, useCallback, useEffect } from "react";
import {
  BarChart2,
  Download,
  RefreshCw,
  SlidersHorizontal,
  TrendingUp,
  TrendingDown,
  Activity,
  Award,
  Layers,
  CheckCircle2,
  Clock,
  ShieldAlert,
  Sparkles,
} from "lucide-react";
import type { DataMode, OhlcBar, Timeframe, Venue } from "../quant/types";
import { fetchSiblingTimeframeBars } from "../quant/engine";
import {
  DEFAULT_FVG_BACKTEST_OPTIONS,
  formatFvgBacktestCsv,
  runFvgBacktestReport,
  runFvgSensitivityMatrix,
  sanitizeFvgBacktestOptions,
  type FvgBacktestFillMode,
  type FvgBacktestOptions,
  type FvgBacktestTargetLevel,
  type FvgDetailedOutcome,
  type FvgSensitivityRow,
  type FvgSideMetrics,
} from "../quant/fvgBacktester";
import type { FvgBotConfig, FvgEntryMode, FvgStopMode } from "../quant/fvgBotStrategy";
import { computeFvgRobustnessBundle } from "../quant/fvgRobustness";

interface FvgBacktestPanelProps {
  symbol: string;
  timeframe: Timeframe;
  bars: OhlcBar[];
  availableSymbols?: string[];
  config: FvgBotConfig;
  primaryVenue?: Venue;
  dataMode?: DataMode;
  lang: "en" | "fa";
  onSelectSymbol?: (sym: string) => void;
  onApplyPreset: (patch: {
    entryMode: FvgEntryMode;
    stopMode: FvgStopMode;
  }, targetLevel: FvgBacktestTargetLevel) => void;
}

const FVG_BT_OPTIONS_KEY = "market_radar_fvg_bt_options_v1";

function loadBtOptions(): FvgBacktestOptions {
  if (typeof window === "undefined") return { ...DEFAULT_FVG_BACKTEST_OPTIONS };
  try {
    const raw = window.localStorage.getItem(FVG_BT_OPTIONS_KEY);
    return raw
      ? sanitizeFvgBacktestOptions(JSON.parse(raw) as Partial<FvgBacktestOptions>)
      : { ...DEFAULT_FVG_BACKTEST_OPTIONS };
  } catch {
    return { ...DEFAULT_FVG_BACKTEST_OPTIONS };
  }
}

function fmtPrice(v: number | null | undefined): string {
  if (typeof v !== "number" || !Number.isFinite(v)) return "—";
  if (v >= 1000) return v.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  if (v >= 10) return v.toLocaleString("en-US", { minimumFractionDigits: 3, maximumFractionDigits: 3 });
  return v.toLocaleString("en-US", { minimumFractionDigits: 5, maximumFractionDigits: 5 });
}

function fmtUsd(v: number): string {
  const sign = v < 0 ? "-" : v > 0 ? "+" : "";
  return `${sign}$${Math.abs(v).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function fmtDateTime(sec: number): string {
  if (!sec) return "—";
  const d = new Date(sec * 1000);
  const mm = String(d.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(d.getUTCDate()).padStart(2, "0");
  const hh = String(d.getUTCHours()).padStart(2, "0");
  const mi = String(d.getUTCMinutes()).padStart(2, "0");
  return `${mm}-${dd} ${hh}:${mi}`;
}

function fmtDate(sec: number): string {
  if (!sec) return "—";
  return new Date(sec * 1000).toISOString().slice(0, 10);
}

const OUTCOME_LABELS: Record<FvgDetailedOutcome, { en: string; fa: string; tone: string }> = {
  TP3: { en: "TP3 Full", fa: "تارگت ۳", tone: "bg-rm-jade" },
  TP2: { en: "TP2 Target", fa: "تارگت ۲", tone: "bg-rm-jade/85" },
  PARTIAL_TP1_TP2: { en: "Partial 1+2", fa: "سیو سود ۱ و ۲", tone: "bg-rm-jade/70" },
  TP1: { en: "TP1 Target", fa: "تارگت ۱", tone: "bg-rm-jade/55" },
  PARTIAL_TP1_SL_BE: { en: "TP1 + BE Stop", fa: "تارگت ۱ + سر‌به‌سر", tone: "bg-rm-accent/70" },
  TIMEOUT: { en: "Max Hold Exit", fa: "خروج زمانی", tone: "bg-rm-amber/70" },
  OPEN_MARK: { en: "Open Mark", fa: "باز (آخرین قیمت)", tone: "bg-rm-subtle" },
  SL: { en: "Stop-Loss", fa: "حد ضرر", tone: "bg-rm-crimson" },
};

export const FvgBacktestPanel: React.FC<FvgBacktestPanelProps> = ({
  symbol,
  timeframe,
  bars,
  availableSymbols = [],
  config,
  primaryVenue = "binance",
  dataMode = "live",
  lang,
  onSelectSymbol,
  onApplyPreset,
}) => {
  const isFa = lang === "fa";
  const [options, setOptions] = useState<FvgBacktestOptions>(() => loadBtOptions());
  const [deepBars, setDeepBars] = useState<{ key: string; bars: OhlcBar[]; source: DataMode } | null>(null);
  const [fetchingDeep, setFetchingDeep] = useState(false);
  const [fetchError, setFetchError] = useState<string | null>(null);
  const [tradeFilter, setTradeFilter] = useState<"ALL" | "LONG" | "SHORT" | "WINS" | "LOSSES">("ALL");
  const [showMatrix, setShowMatrix] = useState(true);
  const [runNonce, setRunNonce] = useState(0);
  const [appliedPresetId, setAppliedPresetId] = useState<string | null>(null);
  const [multiLoading, setMultiLoading] = useState(false);
  const [multiSortKey, setMultiSortKey] = useState<"winRatePct" | "realizedRrRatio" | "expectancyR" | "netR">("expectancyR");
  const [multiRows, setMultiRows] = useState<Array<{
    symbol: string;
    barsCount: number;
    dataSource: DataMode;
    tradesCount: number;
    winRatePct: number;
    avgPlannedRr: number;
    realizedRrRatio: number;
    edgeVsBreakevenPct: number;
    expectancyR: number;
    profitFactor: number;
    netR: number;
    maxDrawdownPct: number;
  }>>([]);

  const handleRunMultiSymbol = useCallback(async () => {
    const syms = availableSymbols.length > 0 ? availableSymbols : [symbol];
    const btTf: "4h" | "1h" | "15m" =
      timeframe === "4h" ? "4h" : timeframe === "15m" ? "15m" : "1h";
    setMultiLoading(true);
    try {
      const results = await Promise.all(
        syms.slice(0, 10).map(async (sym) => {
          const hist =
            sym === symbol && bars.length >= 60
              ? { bars, dataSource: dataMode }
              : await fetchSiblingTimeframeBars({
                  symbol: sym,
                  timeframe: btTf,
                  primaryVenue,
                  mode: dataMode,
                  limit: 260,
                });
          const rep = runFvgBacktestReport(hist.bars, config, options);
          return {
            symbol: sym,
            barsCount: hist.bars.length,
            dataSource: hist.dataSource,
            tradesCount: rep.overall.tradesCount,
            winRatePct: rep.overall.winRatePct,
            avgPlannedRr: rep.overall.avgPlannedRr,
            realizedRrRatio: rep.overall.realizedRrRatio,
            edgeVsBreakevenPct: rep.overall.edgeVsBreakevenPct,
            expectancyR: rep.overall.expectancyR,
            profitFactor: rep.overall.profitFactor,
            netR: rep.overall.netR,
            maxDrawdownPct: rep.maxDrawdownPct,
          };
        })
      );
      setMultiRows(results);
    } finally {
      setMultiLoading(false);
    }
  }, [availableSymbols, symbol, bars, timeframe, primaryVenue, dataMode, config, options]);

  const sortedMultiRows = useMemo(() => {
    return [...multiRows].sort((a, b) => b[multiSortKey] - a[multiSortKey]);
  }, [multiRows, multiSortKey]);

  useEffect(() => {
    try {
      window.localStorage.setItem(FVG_BT_OPTIONS_KEY, JSON.stringify(options));
    } catch {
      // ignore storage errors
    }
  }, [options]);

  const scopeKey = `${symbol}:${timeframe}`;
  const effectiveBars = deepBars && deepBars.key === scopeKey && deepBars.bars.length >= bars.length
    ? deepBars.bars
    : bars;
  const usingDeepSample = Boolean(deepBars && deepBars.key === scopeKey && deepBars.bars.length > bars.length);

  const canFetchDeep = timeframe === "4h" || timeframe === "1h" || timeframe === "15m";

  const handleFetchDeepHistory = useCallback(async () => {
    if (!canFetchDeep) return;
    setFetchingDeep(true);
    setFetchError(null);
    try {
      const res = await fetchSiblingTimeframeBars({
        symbol,
        timeframe,
        primaryVenue,
        mode: dataMode,
        limit: 500,
      });
      if (res.bars.length >= 40) {
        setDeepBars({ key: scopeKey, bars: res.bars, source: res.dataSource });
      } else {
        setFetchError(isFa ? "داده تاریخی کافی دریافت نشد." : "Insufficient historical bars returned.");
      }
    } catch {
      setFetchError(isFa ? "خطا در دریافت ۵۰۰ کندل تاریخی." : "Failed to fetch 500 historical bars.");
    } finally {
      setFetchingDeep(false);
    }
  }, [canFetchDeep, symbol, timeframe, primaryVenue, dataMode, scopeKey, isFa]);

  const report = useMemo(() => {
    void runNonce;
    return runFvgBacktestReport(effectiveBars, config, options);
  }, [effectiveBars, config, options, runNonce]);

  const sensitivityRows = useMemo(() => {
    if (!showMatrix) return [];
    void runNonce;
    return runFvgSensitivityMatrix(effectiveBars, config, options);
  }, [showMatrix, effectiveBars, config, options, runNonce]);

  const robustness = useMemo(() => {
    return computeFvgRobustnessBundle({
      trades: report.trades,
      initialBalanceUsd: config.accountBalanceUsd,
      riskPct: config.riskPct,
      mcIterations: 500,
    });
  }, [report.trades, config.accountBalanceUsd, config.riskPct]);

  const filteredTrades = useMemo(() => {
    return report.trades.filter((t) => {
      if (tradeFilter === "LONG") return t.side === "LONG";
      if (tradeFilter === "SHORT") return t.side === "SHORT";
      if (tradeFilter === "WINS") return t.realizedR > 0.02;
      if (tradeFilter === "LOSSES") return t.realizedR < -0.02;
      return true;
    });
  }, [report.trades, tradeFilter]);

  const handleExportCsv = useCallback(() => {
    if (report.trades.length === 0) return;
    const csv = formatFvgBacktestCsv(report, symbol, timeframe);
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `fvg-backtest-${symbol}-${timeframe}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }, [report, symbol, timeframe]);

  const handleApplyRow = (row: FvgSensitivityRow) => {
    setOptions((prev) => ({ ...prev, targetLevel: row.targetLevel }));
    onApplyPreset({ entryMode: row.entryMode, stopMode: row.stopMode }, row.targetLevel);
    setAppliedPresetId(row.id);
    window.setTimeout(() => setAppliedPresetId((cur) => (cur === row.id ? null : cur)), 1800);
  };

  // Equity + Drawdown SVG geometry
  const curveGeom = useMemo(() => {
    const pts = report.equityCurve;
    if (pts.length < 2) return null;
    const W = 680;
    const H = 190;
    const eqTop = 10;
    const eqBot = 122;
    const ddTop = 136;
    const ddBot = 178;
    const padL = 8;
    const padR = 54;

    const eqVals = pts.map((p) => p.equity);
    const minEq = Math.min(...eqVals, report.initialBalanceUsd);
    const maxEq = Math.max(...eqVals, report.initialBalanceUsd);
    const eqSpan = Math.max(1, maxEq - minEq);
    const maxDd = Math.max(2, ...pts.map((p) => p.drawdownPct));

    const xOf = (i: number) => padL + (i / (pts.length - 1)) * (W - padL - padR);
    const yEq = (v: number) => eqBot - ((v - minEq) / eqSpan) * (eqBot - eqTop);
    const yDd = (d: number) => ddTop + (d / maxDd) * (ddBot - ddTop);

    const eqLine = pts
      .map((p, i) => `${i === 0 ? "M" : "L"}${xOf(i).toFixed(1)},${yEq(p.equity).toFixed(1)}`)
      .join(" ");
    const eqArea = `${eqLine} L${xOf(pts.length - 1).toFixed(1)},${eqBot} L${xOf(0).toFixed(1)},${eqBot} Z`;

    const ddLine = pts
      .map((p, i) => `${i === 0 ? "M" : "L"}${xOf(i).toFixed(1)},${yDd(p.drawdownPct).toFixed(1)}`)
      .join(" ");
    const ddArea = `M${xOf(0).toFixed(1)},${ddTop} ` + pts.map((p, i) => `L${xOf(i).toFixed(1)},${yDd(p.drawdownPct).toFixed(1)}`).join(" ") + ` L${xOf(pts.length - 1).toFixed(1)},${ddTop} Z`;

    return {
      W,
      H,
      padL,
      padR,
      eqTop,
      eqBot,
      ddTop,
      ddBot,
      minEq,
      maxEq,
      maxDd,
      baseY: yEq(report.initialBalanceUsd),
      eqLine,
      eqArea,
      ddLine,
      ddArea,
    };
  }, [report.equityCurve, report.initialBalanceUsd]);

  const maxBinCount = Math.max(1, ...report.rDistribution.map((b) => b.count));
  const totalOutcomeCount = Math.max(1, report.overall.tradesCount);
  const ov = report.overall;

  const sideRows: Array<{ label: string; m: FvgSideMetrics; accent: string }> = [
    { label: isFa ? "کل معاملات" : "Overall", m: report.overall, accent: "text-rm-ink font-semibold" },
    { label: isFa ? "خرید (LONG)" : "LONG Only", m: report.long, accent: "text-rm-jade font-semibold" },
    { label: isFa ? "فروش (SHORT)" : "SHORT Only", m: report.short, accent: "text-rm-crimson font-semibold" },
  ];

  return (
    <div data-testid="fvg-backtest-panel" className="space-y-4">
      {/* 1. Backtest Engine Controls */}
      <section className="rounded-lg border border-rm-border bg-rm-surface p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-rm-border/80 pb-3">
          <div className="flex items-center gap-2">
            <BarChart2 className="h-5 w-5 text-rm-accent" />
            <div>
              <h2 className="text-sm font-semibold text-rm-ink">
                {isFa
                  ? "ماژول اختصاصی بکتست تاریخی استراتژی FVG"
                  : "Dedicated FVG Historical Backtest & Risk-Reward Module"}
              </h2>
              <p dir="ltr" className="text-[11px] font-mono text-rm-muted">
                {symbol} · {timeframe.toUpperCase()} · {report.barsEvaluated} / {report.barsTotal} bars
                {report.startTime > 0 ? ` (${fmtDate(report.startTime)} → ${fmtDate(report.endTime)})` : ""}
                {usingDeepSample ? " · 500-bar sample" : ""} · adverse-first
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {canFetchDeep && (
              <button
                type="button"
                disabled={fetchingDeep}
                onClick={() => void handleFetchDeepHistory()}
                data-testid="fvg-bt-fetch-deep"
                className="inline-flex items-center gap-1.5 rounded-md border border-rm-border bg-rm-elevated px-2.5 py-1.5 text-xs font-medium text-rm-ink hover:border-rm-accent/60 disabled:opacity-50"
              >
                <Layers className={`h-3.5 w-3.5 ${fetchingDeep ? "animate-pulse" : ""}`} />
                {isFa ? "دریافت ۵۰۰ کندل" : "Fetch 500 Bars"}
              </button>
            )}
            <button
              type="button"
              onClick={() => setRunNonce((n) => n + 1)}
              className="inline-flex items-center gap-1.5 rounded-md border border-rm-accent/40 bg-rm-accent/15 px-2.5 py-1.5 text-xs font-semibold text-rm-accent-hover hover:bg-rm-accent/25"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              {isFa ? "اجرای مجدد" : "Run Backtest"}
            </button>
            <button
              type="button"
              disabled={report.trades.length === 0}
              onClick={handleExportCsv}
              className="inline-flex items-center gap-1.5 rounded-md border border-rm-border bg-rm-canvas px-2.5 py-1.5 text-xs font-medium text-rm-muted hover:text-rm-ink disabled:opacity-40"
            >
              <Download className="h-3.5 w-3.5" />
              CSV
            </button>
          </div>
        </div>

        {fetchError && (
          <div className="text-xs text-rm-crimson bg-rm-crimson/10 border border-rm-crimson/30 rounded px-2.5 py-1.5">
            {fetchError}
          </div>
        )}

        {/* Simulation Options Grid */}
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5 text-xs">
          <label className="space-y-1">
            <span className="text-[11px] text-rm-muted flex items-center gap-1">
              <SlidersHorizontal className="h-3 w-3" />
              {isFa ? "استراتژی تارگت" : "Target Rule"}
            </span>
            <select
              value={options.targetLevel}
              onChange={(e) =>
                setOptions((prev) => ({
                  ...prev,
                  targetLevel: e.target.value as FvgBacktestTargetLevel,
                }))
              }
              className="w-full rounded border border-rm-border bg-rm-canvas px-2 py-1.5 text-rm-ink"
            >
              <option value="PARTIAL_TP1_TP2">{isFa ? "ترکیبی (50% TP1 + 50% TP2)" : "Partial (50% TP1 + 50% TP2)"}</option>
              <option value="TP1">TP1 ({config.tp1Rr}R)</option>
              <option value="TP2">TP2 ({config.tp2Rr}R)</option>
              <option value="TP3">TP3 ({config.tp3Rr}R)</option>
            </select>
          </label>

          <label className="space-y-1">
            <span className="text-[11px] text-rm-muted">{isFa ? "مدل پر شدن ورود" : "Entry Fill Mode"}</span>
            <select
              value={options.entryFillMode}
              onChange={(e) =>
                setOptions((prev) => ({
                  ...prev,
                  entryFillMode: e.target.value as FvgBacktestFillMode,
                }))
              }
              className="w-full rounded border border-rm-border bg-rm-canvas px-2 py-1.5 text-rm-ink"
            >
              <option value="CLOSE_CONFIRM">{isFa ? "تأیید بسته شدن کندل" : "Close Confirmation"}</option>
              <option value="LIMIT_EXACT">{isFa ? "سفارش لیمیت دقیق" : "Exact Limit Touch"}</option>
            </select>
          </label>

          <label className="space-y-1">
            <span className="text-[11px] text-rm-muted">{isFa ? "کارمزد هر سمت (bps)" : "Fee / Side (bps)"}</span>
            <input
              type="number"
              min={0}
              max={50}
              step={1}
              value={options.feeBpsPerSide}
              onChange={(e) =>
                setOptions((prev) =>
                  sanitizeFvgBacktestOptions({ ...prev, feeBpsPerSide: Number(e.target.value) })
                )
              }
              className="w-full rounded border border-rm-border bg-rm-canvas px-2 py-1.5 font-mono text-rm-ink"
            />
          </label>

          <label className="space-y-1">
            <span className="text-[11px] text-rm-muted">{isFa ? "اسلیپیج هر سمت (bps)" : "Slippage / Side (bps)"}</span>
            <input
              type="number"
              min={0}
              max={50}
              step={1}
              value={options.slippageBpsPerSide}
              onChange={(e) =>
                setOptions((prev) =>
                  sanitizeFvgBacktestOptions({ ...prev, slippageBpsPerSide: Number(e.target.value) })
                )
              }
              className="w-full rounded border border-rm-border bg-rm-canvas px-2 py-1.5 font-mono text-rm-ink"
            />
          </label>

          <label className="space-y-1">
            <span className="text-[11px] text-rm-muted">{isFa ? "حداکثر نگهداری (کندل)" : "Max Hold Bars"}</span>
            <input
              type="number"
              min={5}
              max={200}
              step={5}
              value={options.maxHoldBars}
              onChange={(e) =>
                setOptions((prev) =>
                  sanitizeFvgBacktestOptions({ ...prev, maxHoldBars: Number(e.target.value) })
                )
              }
              className="w-full rounded border border-rm-border bg-rm-canvas px-2 py-1.5 font-mono text-rm-ink"
            />
          </label>

          <div className="flex flex-col justify-end">
            <label className="inline-flex items-center gap-2 rounded border border-rm-border bg-rm-canvas px-2.5 py-1.5 cursor-pointer">
              <input
                type="checkbox"
                checked={options.moveSlToBeOnTp1}
                onChange={(e) =>
                  setOptions((prev) => ({ ...prev, moveSlToBeOnTp1: e.target.checked }))
                }
                disabled={options.targetLevel !== "PARTIAL_TP1_TP2"}
                className="accent-rm-accent"
              />
              <span className="text-[11px] text-rm-body whitespace-nowrap">
                {isFa ? "ریسک‌فری در TP1" : "BE Stop @ TP1"}
              </span>
            </label>
          </div>
        </div>
      </section>

      {/* 2. Hero Historical Win Rate & Risk-Reward KPI Strip */}
      <section className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-3 font-mono tabular-nums">
        <div className="rounded-lg border border-rm-border bg-rm-surface p-3 space-y-1">
          <div className="text-[11px] text-rm-muted font-sans">
            {isFa ? "نرخ برد تاریخی" : "Historical Win Rate"}
          </div>
          <div className="text-xl font-bold text-rm-ink" dir="ltr">
            {ov.winRatePct.toFixed(1)}%
          </div>
          <div className="text-[10.5px] text-rm-subtle" dir="ltr">
            {ov.winsCount}W / {ov.lossesCount}L / {ov.breakevenCount}BE ({ov.tradesCount})
          </div>
        </div>

        <div className="rounded-lg border border-rm-accent/35 bg-rm-surface p-3 space-y-1">
          <div className="text-[11px] text-rm-muted font-sans">
            {isFa ? "نسبت ریسک به ریوارد محقق‌شده" : "Realized R:R Ratio"}
          </div>
          <div className="text-xl font-bold text-rm-accent-hover" dir="ltr">
            {ov.realizedRrRatio.toFixed(2)} : 1
          </div>
          <div className="text-[10.5px] text-rm-subtle" dir="ltr">
            Planned {ov.avgPlannedRr.toFixed(2)}R · W +{ov.avgWinR.toFixed(2)} / L -{ov.avgLossR.toFixed(2)}
          </div>
        </div>

        <div className="rounded-lg border border-rm-border bg-rm-surface p-3 space-y-1">
          <div className="text-[11px] text-rm-muted font-sans">
            {isFa ? "برتری نسبت به سربه‌سر" : "Edge vs. Breakeven WR"}
          </div>
          <div
            className={`text-xl font-bold ${
              ov.edgeVsBreakevenPct >= 0 ? "text-rm-jade" : "text-rm-crimson"
            }`}
            dir="ltr"
          >
            {ov.edgeVsBreakevenPct >= 0 ? "+" : ""}
            {ov.edgeVsBreakevenPct.toFixed(1)}%
          </div>
          <div className="text-[10.5px] text-rm-subtle" dir="ltr">
            BE Req: {ov.breakevenWinRatePct.toFixed(1)}%
          </div>
        </div>

        <div className="rounded-lg border border-rm-border bg-rm-surface p-3 space-y-1">
          <div className="text-[11px] text-rm-muted font-sans">
            {isFa ? "امید ریاضی هر معامله" : "Expectancy / Trade"}
          </div>
          <div
            className={`text-xl font-bold ${
              ov.expectancyR >= 0 ? "text-rm-jade" : "text-rm-crimson"
            }`}
            dir="ltr"
          >
            {ov.expectancyR >= 0 ? "+" : ""}
            {ov.expectancyR.toFixed(2)}R
          </div>
          <div className="text-[10.5px] text-rm-subtle" dir="ltr">
            Sharpe/Trade: {report.sharpePerTrade.toFixed(2)}
          </div>
        </div>

        <div className="rounded-lg border border-rm-border bg-rm-surface p-3 space-y-1">
          <div className="text-[11px] text-rm-muted font-sans">
            {isFa ? "فاکتور سود / بازده خالص" : "Profit Factor & Net"}
          </div>
          <div className="text-xl font-bold text-rm-ink" dir="ltr">
            {ov.profitFactor.toFixed(2)}x
          </div>
          <div
            className={`text-[10.5px] ${ov.netR >= 0 ? "text-rm-jade" : "text-rm-crimson"}`}
            dir="ltr"
          >
            {ov.netR >= 0 ? "+" : ""}{ov.netR.toFixed(2)}R ({ov.netReturnPct >= 0 ? "+" : ""}{ov.netReturnPct.toFixed(2)}%)
          </div>
        </div>

        <div className="rounded-lg border border-rm-border bg-rm-surface p-3 space-y-1">
          <div className="text-[11px] text-rm-muted font-sans">
            {isFa ? "حداکثر افت سرمایه" : "Max Drawdown"}
          </div>
          <div className="text-xl font-bold text-rm-crimson-ink" dir="ltr">
            -{report.maxDrawdownPct.toFixed(2)}%
          </div>
          <div className="text-[10.5px] text-rm-subtle" dir="ltr">
            -{report.maxDrawdownR.toFixed(2)}R · Rec {report.recoveryFactor.toFixed(2)}x
          </div>
        </div>
      </section>

      {/* 3. Equity + Drawdown Chart & R-Multiple Distribution */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4">
        <section className="xl:col-span-8 rounded-lg border border-rm-border bg-rm-surface p-4 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-semibold text-rm-ink flex items-center gap-1.5">
              <Activity className="h-4 w-4 text-rm-accent" />
              {isFa ? "منحنی سرمایه و افت (Equity & Drawdown)" : "Equity Curve & Underwater Drawdown"}
            </h3>
            <span dir="ltr" className="text-[11px] font-mono text-rm-muted">
              ${report.initialBalanceUsd.toLocaleString()} → ${report.finalBalanceUsd.toLocaleString()} ·
              Friction: -{report.totalFrictionR.toFixed(2)}R
            </span>
          </div>

          {curveGeom ? (
            <div dir="ltr" className="rounded-md border border-rm-border bg-rm-canvas p-2">
              <svg viewBox={`0 0 ${curveGeom.W} ${curveGeom.H}`} className="w-full h-[210px]">
                <defs>
                  <linearGradient id="fvgEqFill" x1="0" y1="0" x2="0" y2="1">
                    <stop
                      offset="0%"
                      stopColor={ov.netR >= 0 ? "var(--accent-jade)" : "var(--accent-crimson)"}
                      stopOpacity="0.28"
                    />
                    <stop
                      offset="100%"
                      stopColor={ov.netR >= 0 ? "var(--accent-jade)" : "var(--accent-crimson)"}
                      stopOpacity="0.02"
                    />
                  </linearGradient>
                </defs>

                {/* Equity baseline */}
                <line
                  x1={curveGeom.padL}
                  x2={curveGeom.W - curveGeom.padR}
                  y1={curveGeom.baseY}
                  y2={curveGeom.baseY}
                  stroke="var(--border-strong)"
                  strokeDasharray="3 3"
                  strokeWidth={1}
                />
                <path d={curveGeom.eqArea} fill="url(#fvgEqFill)" />
                <path
                  d={curveGeom.eqLine}
                  fill="none"
                  stroke={ov.netR >= 0 ? "var(--accent-jade)" : "var(--accent-crimson)"}
                  strokeWidth={2}
                />

                {/* Right axis equity labels */}
                <text x={curveGeom.W - curveGeom.padR + 6} y={curveGeom.eqTop + 8} fill="var(--text-subtle)" fontSize={9} fontFamily="var(--font-mono)">
                  ${curveGeom.maxEq.toFixed(0)}
                </text>
                <text x={curveGeom.W - curveGeom.padR + 6} y={curveGeom.eqBot} fill="var(--text-subtle)" fontSize={9} fontFamily="var(--font-mono)">
                  ${curveGeom.minEq.toFixed(0)}
                </text>

                {/* Underwater Drawdown band */}
                <line
                  x1={curveGeom.padL}
                  x2={curveGeom.W - curveGeom.padR}
                  y1={curveGeom.ddTop}
                  y2={curveGeom.ddTop}
                  stroke="var(--border-hairline)"
                  strokeWidth={1}
                />
                <path d={curveGeom.ddArea} fill="var(--accent-crimson)" fillOpacity={0.22} />
                <path d={curveGeom.ddLine} fill="none" stroke="var(--accent-crimson)" strokeWidth={1.1} />
                <text x={curveGeom.W - curveGeom.padR + 6} y={curveGeom.ddTop + 9} fill="var(--text-subtle)" fontSize={8.5} fontFamily="var(--font-mono)">
                  0% DD
                </text>
                <text x={curveGeom.W - curveGeom.padR + 6} y={curveGeom.ddBot} fill="var(--accent-crimson)" fontSize={8.5} fontFamily="var(--font-mono)">
                  -{curveGeom.maxDd.toFixed(1)}%
                </text>
              </svg>
            </div>
          ) : (
            <div className="py-12 text-center text-xs text-rm-muted border border-dashed border-rm-border rounded-md">
              {isFa
                ? "حداقل ۳۰ کندل بسته برای رسم منحنی سرمایه لازم است."
                : "Need at least 30 closed bars to compute historical equity curve."}
            </div>
          )}
        </section>

        {/* R-Multiple Distribution */}
        <section className="xl:col-span-4 rounded-lg border border-rm-border bg-rm-surface p-4 space-y-3">
          <h3 className="text-sm font-semibold text-rm-ink">
            {isFa ? "توزیع ضریب R معاملات" : "Realized R-Multiple Distribution"}
          </h3>
          <div dir="ltr" className="space-y-2 pt-1">
            {report.rDistribution.map((b) => {
              const pct = (b.count / maxBinCount) * 100;
              return (
                <div key={b.label} className="grid grid-cols-[72px_1fr_28px] items-center gap-2 text-[11px] font-mono tabular-nums">
                  <span className="text-rm-muted text-end">{b.label}</span>
                  <div className="h-4 rounded bg-rm-canvas border border-rm-border/60 overflow-hidden">
                    <div
                      className={`h-full transition-all ${
                        b.isPositive ? "bg-rm-jade/75" : "bg-rm-crimson/75"
                      }`}
                      style={{ width: `${Math.max(b.count > 0 ? 6 : 0, pct)}%` }}
                    />
                  </div>
                  <span className="text-rm-ink text-end">{b.count}</span>
                </div>
              );
            })}
          </div>
          <div className="text-[11px] text-rm-muted border-t border-rm-border/70 pt-2 font-mono flex justify-between">
            <span>Avg MAE: -{ov.avgMaeR.toFixed(2)}R</span>
            <span>Avg MFE: +{ov.avgMfeR.toFixed(2)}R</span>
          </div>
        </section>
      </div>

      {/* 4. LONG vs SHORT Risk-Reward Breakdown + Outcome Histogram */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4">
        <section className="xl:col-span-8 rounded-lg border border-rm-border bg-rm-surface p-4 space-y-2.5">
          <h3 className="text-sm font-semibold text-rm-ink flex items-center gap-1.5">
            <TrendingUp className="h-4 w-4 text-rm-jade" />
            <TrendingDown className="h-4 w-4 text-rm-crimson" />
            {isFa ? "مقایسه نرخ برد و R:R معاملات خرید و فروش" : "LONG vs. SHORT Win Rate & Risk-Reward Breakdown"}
          </h3>
          <div className="overflow-x-auto">
            <table className="w-full text-[11px] font-mono tabular-nums border-collapse">
              <thead className="border-b border-rm-border text-rm-muted font-sans">
                <tr>
                  <th className="py-2 text-start font-medium">{isFa ? "دسته" : "Side"}</th>
                  <th className="py-2 text-end font-medium">Trades</th>
                  <th className="py-2 text-end font-medium">Win %</th>
                  <th className="py-2 text-end font-medium">Plan R:R</th>
                  <th className="py-2 text-end font-medium">Real R:R</th>
                  <th className="py-2 text-end font-medium">Avg W / L</th>
                  <th className="py-2 text-end font-medium">Exp (R)</th>
                  <th className="py-2 text-end font-medium">PF</th>
                  <th className="py-2 text-end font-medium">Net R</th>
                  <th className="py-2 text-end font-medium">Hold</th>
                  <th className="py-2 text-end font-medium">Streak</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-rm-border/60">
                {sideRows.map(({ label, m, accent }) => (
                  <tr key={label}>
                    <td className={`py-2 font-sans ${accent}`}>{label}</td>
                    <td dir="ltr" className="py-2 text-end text-rm-ink">{m.tradesCount}</td>
                    <td dir="ltr" className="py-2 text-end text-rm-ink font-semibold">{m.winRatePct.toFixed(1)}%</td>
                    <td dir="ltr" className="py-2 text-end text-rm-muted">{m.avgPlannedRr.toFixed(2)}R</td>
                    <td dir="ltr" className="py-2 text-end text-rm-accent-hover font-semibold">{m.realizedRrRatio.toFixed(2)}:1</td>
                    <td dir="ltr" className="py-2 text-end text-rm-body">
                      +{m.avgWinR.toFixed(2)} / -{m.avgLossR.toFixed(2)}
                    </td>
                    <td dir="ltr" className={`py-2 text-end font-semibold ${m.expectancyR >= 0 ? "text-rm-jade" : "text-rm-crimson"}`}>
                      {m.expectancyR >= 0 ? "+" : ""}{m.expectancyR.toFixed(2)}R
                    </td>
                    <td dir="ltr" className="py-2 text-end text-rm-body">{m.profitFactor.toFixed(2)}x</td>
                    <td dir="ltr" className={`py-2 text-end font-semibold ${m.netR >= 0 ? "text-rm-jade" : "text-rm-crimson"}`}>
                      {m.netR >= 0 ? "+" : ""}{m.netR.toFixed(2)}R
                    </td>
                    <td dir="ltr" className="py-2 text-end text-rm-muted">{m.avgBarsHeld.toFixed(1)}b</td>
                    <td dir="ltr" className="py-2 text-end text-rm-muted">{m.maxWinStreak}W/{m.maxLossStreak}L</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        <section className="xl:col-span-4 rounded-lg border border-rm-border bg-rm-surface p-4 space-y-2.5">
          <h3 className="text-sm font-semibold text-rm-ink">
            {isFa ? "تفکیک نتایج خروج معاملات" : "Exit Outcome Breakdown"}
          </h3>
          <div className="space-y-1.5 text-[11px]">
            {(Object.keys(OUTCOME_LABELS) as FvgDetailedOutcome[]).map((key) => {
              const count = report.outcomes[key];
              if (count === 0 && key !== "SL" && key !== "TP2") return null;
              const pct = (count / totalOutcomeCount) * 100;
              const meta = OUTCOME_LABELS[key];
              return (
                <div key={key} className="space-y-0.5">
                  <div className="flex justify-between">
                    <span className="text-rm-body">{isFa ? meta.fa : meta.en}</span>
                    <span dir="ltr" className="font-mono text-rm-ink tabular-nums">
                      {count} ({pct.toFixed(0)}%)
                    </span>
                  </div>
                  <div className="h-1.5 rounded-full bg-rm-canvas overflow-hidden">
                    <div className={`h-full rounded-full ${meta.tone}`} style={{ width: `${pct}%` }} />
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      </div>

      {/* 5. Entry / Stop / Target R:R Sensitivity Comparison Matrix */}
      <section className="rounded-lg border border-rm-border bg-rm-surface p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-semibold text-rm-ink flex items-center gap-1.5">
            <Award className="h-4 w-4 text-rm-accent" />
            {isFa
              ? "ماتریس مقایسه ترکیب‌های ورود / حد ضرر / تارگت FVG"
              : "FVG Entry / SL / Target Risk-Reward Sensitivity Matrix"}
          </h3>
          <button
            type="button"
            onClick={() => setShowMatrix((v) => !v)}
            className="text-xs text-rm-accent hover:underline"
          >
            {showMatrix ? (isFa ? "مخفی کردن" : "Hide") : isFa ? "اجرای مقایسه" : "Compute Matrix"}
          </button>
        </div>

        {showMatrix && (
          <div className="overflow-x-auto">
            <table className="w-full text-[11px] font-mono tabular-nums border-collapse">
              <thead className="border-b border-rm-border text-rm-muted font-sans">
                <tr>
                  <th className="py-2 text-start font-medium">{isFa ? "ترکیب استراتژی" : "Strategy Variant"}</th>
                  <th className="py-2 text-end font-medium">Trades</th>
                  <th className="py-2 text-end font-medium">Win %</th>
                  <th className="py-2 text-end font-medium">Plan R:R</th>
                  <th className="py-2 text-end font-medium">Real R:R</th>
                  <th className="py-2 text-end font-medium">Exp (R)</th>
                  <th className="py-2 text-end font-medium">PF</th>
                  <th className="py-2 text-end font-medium">Net R</th>
                  <th className="py-2 text-end font-medium">Max DD</th>
                  <th className="py-2 text-end font-medium" />
                </tr>
              </thead>
              <tbody className="divide-y divide-rm-border/60">
                {sensitivityRows.map((row) => {
                  const isActive =
                    config.entryMode === row.entryMode &&
                    config.stopMode === row.stopMode &&
                    options.targetLevel === row.targetLevel;
                  return (
                    <tr
                      key={row.id}
                      className={isActive ? "bg-rm-accent/10" : "hover:bg-rm-elevated/40"}
                    >
                      <td className="py-2 font-sans text-rm-ink font-medium">{row.label}</td>
                      <td dir="ltr" className="py-2 text-end text-rm-body">{row.tradesCount}</td>
                      <td dir="ltr" className="py-2 text-end text-rm-ink font-semibold">{row.winRatePct.toFixed(1)}%</td>
                      <td dir="ltr" className="py-2 text-end text-rm-muted">{row.avgPlannedRr.toFixed(2)}R</td>
                      <td dir="ltr" className="py-2 text-end text-rm-accent-hover">{row.realizedRrRatio.toFixed(2)}:1</td>
                      <td dir="ltr" className={`py-2 text-end font-semibold ${row.expectancyR >= 0 ? "text-rm-jade" : "text-rm-crimson"}`}>
                        {row.expectancyR >= 0 ? "+" : ""}{row.expectancyR.toFixed(2)}R
                      </td>
                      <td dir="ltr" className="py-2 text-end text-rm-body">{row.profitFactor.toFixed(2)}x</td>
                      <td dir="ltr" className={`py-2 text-end font-semibold ${row.netR >= 0 ? "text-rm-jade" : "text-rm-crimson"}`}>
                        {row.netR >= 0 ? "+" : ""}{row.netR.toFixed(2)}R
                      </td>
                      <td dir="ltr" className="py-2 text-end text-rm-crimson-ink">-{row.maxDrawdownPct.toFixed(2)}%</td>
                      <td className="py-2 text-end">
                        <button
                          type="button"
                          onClick={() => handleApplyRow(row)}
                          className="inline-flex items-center gap-1 rounded border border-rm-border px-2 py-0.5 font-sans text-[10.5px] text-rm-ink hover:border-rm-accent"
                        >
                          {appliedPresetId === row.id ? (
                            <>
                              <CheckCircle2 className="h-3 w-3 text-rm-jade" />
                              {isFa ? "اعمال شد" : "Applied"}
                            </>
                          ) : isActive ? (
                            isFa ? "فعال" : "Active"
                          ) : isFa ? (
                            "اعمال"
                          ) : (
                            "Apply"
                          )}
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* 6. Filterable Historical Trade Log */}
      <section className="rounded-lg border border-rm-border bg-rm-surface p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-semibold text-rm-ink">
            {isFa
              ? `دفتر کامل معاملات بکتست (${filteredTrades.length})`
              : `Full Historical Trade Log (${filteredTrades.length})`}
          </h3>
          <div className="flex items-center gap-1 rounded-md border border-rm-border bg-rm-canvas p-0.5 text-[11px]">
            {(["ALL", "LONG", "SHORT", "WINS", "LOSSES"] as const).map((f) => (
              <button
                key={f}
                type="button"
                onClick={() => setTradeFilter(f)}
                className={`rounded px-2 py-0.5 font-medium transition-colors ${
                  tradeFilter === f
                    ? "bg-rm-accent/20 text-rm-accent-hover"
                    : "text-rm-muted hover:text-rm-ink"
                }`}
              >
                {f}
              </button>
            ))}
          </div>
        </div>

        <div className="overflow-x-auto max-h-72 overflow-y-auto">
          <table className="w-full text-[11px] font-mono tabular-nums border-collapse">
            <thead className="sticky top-0 bg-rm-surface border-b border-rm-border text-rm-muted font-sans">
              <tr>
                <th className="py-1.5 text-start font-medium">Entry (UTC)</th>
                <th className="py-1.5 text-start font-medium">Side</th>
                <th className="py-1.5 text-end font-medium">Entry</th>
                <th className="py-1.5 text-end font-medium">SL</th>
                <th className="py-1.5 text-end font-medium">Exit</th>
                <th className="py-1.5 text-end font-medium">Plan R:R</th>
                <th className="py-1.5 text-end font-medium">Real R</th>
                <th className="py-1.5 text-end font-medium">MAE / MFE</th>
                <th className="py-1.5 text-end font-medium">Hold</th>
                <th className="py-1.5 text-end font-medium">Outcome</th>
                <th className="py-1.5 text-end font-medium">PnL ($)</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-rm-border/50">
              {filteredTrades.length === 0 ? (
                <tr>
                  <td colSpan={11} className="py-8 text-center text-rm-muted font-sans">
                    {isFa
                      ? "معامله‌ای با این تنظیمات/فیلتر در بازه تاریخی یافت نشد."
                      : "No historical FVG trades matched the active filters."}
                  </td>
                </tr>
              ) : (
                filteredTrades.map((t) => (
                  <tr key={t.id} className="hover:bg-rm-elevated/40">
                    <td dir="ltr" className="py-1.5 text-rm-muted">{fmtDateTime(t.entryTime)}</td>
                    <td className={`py-1.5 font-semibold ${t.side === "LONG" ? "text-rm-jade" : "text-rm-crimson"}`}>
                      {t.side}
                    </td>
                    <td dir="ltr" className="py-1.5 text-end text-rm-ink">{fmtPrice(t.entryPrice)}</td>
                    <td dir="ltr" className="py-1.5 text-end text-rm-crimson-ink">{fmtPrice(t.stopPrice)}</td>
                    <td dir="ltr" className="py-1.5 text-end text-rm-body">{fmtPrice(t.exitPrice)}</td>
                    <td dir="ltr" className="py-1.5 text-end text-rm-muted">{t.plannedRr.toFixed(2)}R</td>
                    <td dir="ltr" className={`py-1.5 text-end font-semibold ${t.realizedR >= 0 ? "text-rm-jade" : "text-rm-crimson"}`}>
                      {t.realizedR >= 0 ? "+" : ""}{t.realizedR.toFixed(2)}R
                    </td>
                    <td dir="ltr" className="py-1.5 text-end text-rm-subtle">
                      -{t.maeR.toFixed(2)} / +{t.mfeR.toFixed(2)}
                    </td>
                    <td dir="ltr" className="py-1.5 text-end text-rm-muted">{t.barsHeld}b</td>
                    <td className="py-1.5 text-end text-rm-body font-sans">{t.outcome}</td>
                    <td dir="ltr" className={`py-1.5 text-end font-semibold ${t.pnlUsd >= 0 ? "text-rm-jade" : "text-rm-crimson"}`}>
                      {fmtUsd(t.pnlUsd)}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* 7. Multi-Symbol FVG Win-Rate Comparison Table */}
      <section data-testid="fvg-multi-symbol-comparison" className="rounded-lg border border-rm-border bg-rm-surface p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-semibold text-rm-ink flex items-center gap-1.5">
              <Layers className="h-4 w-4 text-rm-accent" />
              {isFa
                ? "مقایسه نرخ برد و R:R استراتژی FVG در تمام نمادها"
                : "Multi-Symbol FVG Win-Rate & R:R Comparison"}
            </h3>
            <p className="text-[11px] text-rm-muted">
              {isFa
                ? "تمام نمادهای واچ‌لیست را با تنظیمات فعلی FVG مقایسه می‌کند تا بهترین جفت‌ارزها/دارایی‌ها مشخص شوند."
                : "Ranks every watchlist symbol under the active FVG entry, stop, and target rules."}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <select
              value={multiSortKey}
              onChange={(e) => setMultiSortKey(e.target.value as typeof multiSortKey)}
              aria-label="Sort multi-symbol table"
              className="rounded border border-rm-border bg-rm-canvas px-2 py-1 text-[11px] text-rm-ink"
            >
              <option value="expectancyR">{isFa ? "مرتب‌سازی: امید ریاضی (R)" : "Sort: Expectancy (R)"}</option>
              <option value="winRatePct">{isFa ? "مرتب‌سازی: نرخ برد (%)" : "Sort: Win Rate (%)"}</option>
              <option value="realizedRrRatio">{isFa ? "مرتب‌سازی: R:R محقق‌شده" : "Sort: Realized R:R"}</option>
              <option value="netR">{isFa ? "مرتب‌سازی: بازده کل (R)" : "Sort: Net R"}</option>
            </select>
            <button
              type="button"
              disabled={multiLoading}
              data-testid="fvg-run-multi-symbol"
              onClick={() => void handleRunMultiSymbol()}
              className="inline-flex items-center gap-1.5 rounded-md border border-rm-accent/40 bg-rm-accent/15 px-3 py-1.5 text-xs font-semibold text-rm-accent-hover hover:bg-rm-accent/25 disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${multiLoading ? "animate-spin" : ""}`} />
              {multiLoading
                ? isFa ? "در حال اسکن..." : "Scanning..."
                : isFa ? "مقایسه همه نمادها" : "Compare All Symbols"}
            </button>
          </div>
        </div>

        {sortedMultiRows.length === 0 ? (
          <div className="py-6 text-center text-xs text-rm-muted border border-dashed border-rm-border rounded-md">
            {isFa
              ? "برای مقایسه نرخ برد و نسبت ریسک به ریوارد در تمام نمادها روی دکمه «مقایسه همه نمادها» کلیک کنید."
              : "Click Compare All Symbols to benchmark historical FVG win rate and R:R across your watchlist."}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-[11px] font-mono tabular-nums border-collapse">
              <thead className="border-b border-rm-border text-rm-muted font-sans">
                <tr>
                  <th className="py-2 text-start font-medium">{isFa ? "نماد" : "Symbol"}</th>
                  <th className="py-2 text-end font-medium">Bars</th>
                  <th className="py-2 text-end font-medium">Trades</th>
                  <th className="py-2 text-end font-medium">Win %</th>
                  <th className="py-2 text-end font-medium">Plan R:R</th>
                  <th className="py-2 text-end font-medium">Real R:R</th>
                  <th className="py-2 text-end font-medium">Edge vs BE</th>
                  <th className="py-2 text-end font-medium">Exp (R)</th>
                  <th className="py-2 text-end font-medium">PF</th>
                  <th className="py-2 text-end font-medium">Net R</th>
                  <th className="py-2 text-end font-medium">Max DD</th>
                  <th className="py-2 text-end font-medium" />
                </tr>
              </thead>
              <tbody className="divide-y divide-rm-border/60">
                {sortedMultiRows.map((row) => (
                  <tr key={row.symbol} className={row.symbol === symbol ? "bg-rm-accent/10" : "hover:bg-rm-elevated/40"}>
                    <td className="py-2 text-rm-ink font-semibold">
                      {row.symbol}{" "}
                      <span className="text-[9.5px] text-rm-subtle font-sans font-normal uppercase">
                        {row.dataSource}
                      </span>
                    </td>
                    <td dir="ltr" className="py-2 text-end text-rm-muted">{row.barsCount}</td>
                    <td dir="ltr" className="py-2 text-end text-rm-body">{row.tradesCount}</td>
                    <td dir="ltr" className="py-2 text-end text-rm-ink font-semibold">{row.winRatePct.toFixed(1)}%</td>
                    <td dir="ltr" className="py-2 text-end text-rm-muted">{row.avgPlannedRr.toFixed(2)}R</td>
                    <td dir="ltr" className="py-2 text-end text-rm-accent-hover">{row.realizedRrRatio.toFixed(2)}:1</td>
                    <td dir="ltr" className={`py-2 text-end ${row.edgeVsBreakevenPct >= 0 ? "text-rm-jade" : "text-rm-crimson"}`}>
                      {row.edgeVsBreakevenPct >= 0 ? "+" : ""}{row.edgeVsBreakevenPct.toFixed(1)}%
                    </td>
                    <td dir="ltr" className={`py-2 text-end font-semibold ${row.expectancyR >= 0 ? "text-rm-jade" : "text-rm-crimson"}`}>
                      {row.expectancyR >= 0 ? "+" : ""}{row.expectancyR.toFixed(2)}R
                    </td>
                    <td dir="ltr" className="py-2 text-end text-rm-body">{row.profitFactor.toFixed(2)}x</td>
                    <td dir="ltr" className={`py-2 text-end font-semibold ${row.netR >= 0 ? "text-rm-jade" : "text-rm-crimson"}`}>
                      {row.netR >= 0 ? "+" : ""}{row.netR.toFixed(2)}R
                    </td>
                    <td dir="ltr" className="py-2 text-end text-rm-crimson-ink">-{row.maxDrawdownPct.toFixed(2)}%</td>
                    <td className="py-2 text-end">
                      {onSelectSymbol && (
                        <button
                          type="button"
                          onClick={() => onSelectSymbol(row.symbol)}
                          className="rounded border border-rm-border px-2 py-0.5 font-sans text-[10.5px] text-rm-ink hover:border-rm-accent"
                        >
                          {row.symbol === symbol ? (isFa ? "انتخاب‌شده" : "Active") : isFa ? "بررسی" : "Inspect"}
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* 8. Session & 24-Hour UTC Win-Rate Heatmap */}
      <section data-testid="fvg-session-heatmap" className="rounded-lg border border-rm-border bg-rm-surface p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-semibold text-rm-ink flex items-center gap-1.5">
              <Clock className="h-4 w-4 text-rm-accent" />
              {isFa
                ? "نقشه حرارتی نرخ برد سشن‌ها و ۲۴ ساعت UTC"
                : "Session & 24-Hour UTC Win-Rate Heatmap"}
            </h3>
            <p className="text-[11px] text-rm-muted">
              {isFa
                ? "عملکرد تاریخی استراتژی FVG را در سشن‌های آسیا، لندن، همپوشانی و نیویورک و تک‌تک ساعات شبانه‌روز UTC نمایش می‌دهد."
                : "Breaks down historical FVG edge by trading session and individual UTC entry hour."}
            </p>
          </div>
          <span className="text-[10.5px] font-mono text-rm-subtle">
            {report.trades.length} {isFa ? "معامله" : "trades"}
          </span>
        </div>

        <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5">
          {robustness.sessions.map((s) => {
            const positive = s.netR > 0;
            const negative = s.netR < 0;
            return (
              <div
                key={s.id}
                className={`rounded-md border p-2.5 space-y-1 ${
                  s.tradesCount === 0
                    ? "border-rm-border bg-rm-canvas/60"
                    : positive
                      ? "border-rm-jade/35 bg-rm-jade/8"
                      : negative
                        ? "border-rm-crimson/35 bg-rm-crimson/8"
                        : "border-rm-border bg-rm-header"
                }`}
              >
                <div className="flex items-center justify-between gap-1">
                  <span className="text-xs font-semibold text-rm-ink">
                    {isFa ? s.labelFa : s.labelEn}
                  </span>
                  <span dir="ltr" className="text-[10px] font-mono text-rm-muted">
                    {s.utcWindow}
                  </span>
                </div>
                <div dir="ltr" className="flex items-baseline justify-between font-mono tabular-nums">
                  <span className="text-base font-bold text-rm-ink">
                    {s.tradesCount > 0 ? `${s.winRatePct.toFixed(1)}%` : "—"}
                  </span>
                  <span className={`text-[11px] font-semibold ${positive ? "text-rm-jade" : negative ? "text-rm-crimson" : "text-rm-muted"}`}>
                    {s.tradesCount > 0 ? `${s.netR >= 0 ? "+" : ""}${s.netR.toFixed(2)}R` : "0 trades"}
                  </span>
                </div>
                <div dir="ltr" className="text-[10px] font-mono text-rm-subtle">
                  {s.winsCount}W / {Math.max(0, s.tradesCount - s.winsCount)}L · avg {s.avgR >= 0 ? "+" : ""}{s.avgR.toFixed(2)}R
                </div>
              </div>
            );
          })}
        </div>

        {/* 24-hour UTC Grid */}
        <div dir="ltr" className="space-y-1.5 pt-1">
          <div className="grid grid-cols-6 sm:grid-cols-12 gap-1.5">
            {robustness.hourlyHeatmap.map((cell) => {
              const hasTrades = cell.tradesCount > 0;
              const cellCls = !hasTrades
                ? "border-rm-border/60 bg-rm-canvas/50 text-rm-subtle"
                : cell.winRatePct >= 60 && cell.avgR >= 0
                  ? "border-rm-jade/50 bg-rm-jade/25 text-rm-jade-ink"
                  : cell.avgR > 0
                    ? "border-rm-jade/30 bg-rm-jade/12 text-rm-jade"
                    : cell.avgR < 0 && cell.winRatePct <= 35
                      ? "border-rm-crimson/50 bg-rm-crimson/22 text-rm-crimson-ink"
                      : "border-rm-crimson/30 bg-rm-crimson/10 text-rm-crimson";
              return (
                <div
                  key={cell.hourUtc}
                  title={`${String(cell.hourUtc).padStart(2, "0")}:00 UTC · ${cell.tradesCount} trades · WR ${cell.winRatePct.toFixed(1)}% · Avg ${cell.avgR >= 0 ? "+" : ""}${cell.avgR.toFixed(2)}R · Net ${cell.netR >= 0 ? "+" : ""}${cell.netR.toFixed(2)}R`}
                  className={`rounded border px-1 py-1.5 text-center font-mono tabular-nums ${cellCls}`}
                >
                  <div className="text-[9.5px] opacity-80">{String(cell.hourUtc).padStart(2, "0")}h</div>
                  <div className="text-[10.5px] font-bold">
                    {hasTrades ? `${Math.round(cell.winRatePct)}%` : "·"}
                  </div>
                  <div className="text-[8.5px] opacity-75">n={cell.tradesCount}</div>
                </div>
              );
            })}
          </div>
        </div>
      </section>

      {/* 9. Walk-Forward Validation (70/30) & Seeded Monte Carlo Stress Test */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4">
        <section
          data-testid="fvg-walk-forward-card"
          className="xl:col-span-6 rounded-lg border border-rm-border bg-rm-surface p-4 space-y-3"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold text-rm-ink flex items-center gap-1.5">
                <ShieldAlert className="h-4 w-4 text-rm-accent" />
                {isFa ? "اعتبارسنجی Walk-Forward (۷۰٪ / ۳۰٪)" : "Walk-Forward Validation (70% / 30%)"}
              </h3>
              <p className="text-[11px] text-rm-muted">
                {isFa
                  ? "مقایسه معاملات درون‌نمونه با معاملات جدیدتر بیرون‌نمونه برای تشخیص Overfit."
                  : "Compares earlier In-Sample trades against unseen Out-of-Sample trades to flag overfitting."}
              </p>
            </div>
            <span
              className={`rounded border px-2 py-0.5 text-[10px] font-mono font-semibold ${
                robustness.walkForward.stabilityVerdict === "ROBUST"
                  ? "border-rm-jade/50 bg-rm-jade/15 text-rm-jade"
                  : robustness.walkForward.stabilityVerdict === "ACCEPTABLE"
                    ? "border-rm-accent/50 bg-rm-accent/15 text-rm-accent-hover"
                    : robustness.walkForward.stabilityVerdict === "OVERFIT_WARNING"
                      ? "border-rm-crimson/50 bg-rm-crimson/15 text-rm-crimson"
                      : "border-rm-border bg-rm-canvas text-rm-muted"
              }`}
            >
              {robustness.walkForward.stabilityVerdict.replace("_", " ")}
            </span>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-[11px] font-mono tabular-nums border-collapse">
              <thead className="border-b border-rm-border text-rm-muted font-sans">
                <tr>
                  <th className="py-1.5 text-start font-medium">{isFa ? "بخش" : "Split"}</th>
                  <th className="py-1.5 text-end font-medium">Trades</th>
                  <th className="py-1.5 text-end font-medium">Win %</th>
                  <th className="py-1.5 text-end font-medium">Real R:R</th>
                  <th className="py-1.5 text-end font-medium">Exp (R)</th>
                  <th className="py-1.5 text-end font-medium">PF</th>
                  <th className="py-1.5 text-end font-medium">Net R</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-rm-border/60">
                {[robustness.walkForward.inSample, robustness.walkForward.outOfSample].map((sp) => (
                  <tr key={sp.label}>
                    <td className="py-2 font-sans font-semibold text-rm-ink">
                      {sp.label === "IN_SAMPLE"
                        ? isFa ? "درون‌نمونه (70%)" : "In-Sample (70%)"
                        : isFa ? "بیرون‌نمونه (30%)" : "Out-of-Sample (30%)"}
                    </td>
                    <td dir="ltr" className="py-2 text-end text-rm-body">{sp.tradesCount}</td>
                    <td dir="ltr" className="py-2 text-end text-rm-ink font-semibold">{sp.winRatePct.toFixed(1)}%</td>
                    <td dir="ltr" className="py-2 text-end text-rm-accent-hover">{sp.realizedRrRatio.toFixed(2)}:1</td>
                    <td dir="ltr" className={`py-2 text-end font-semibold ${sp.expectancyR >= 0 ? "text-rm-jade" : "text-rm-crimson"}`}>
                      {sp.expectancyR >= 0 ? "+" : ""}{sp.expectancyR.toFixed(2)}R
                    </td>
                    <td dir="ltr" className="py-2 text-end text-rm-body">{sp.profitFactor.toFixed(2)}x</td>
                    <td dir="ltr" className={`py-2 text-end font-semibold ${sp.netR >= 0 ? "text-rm-jade" : "text-rm-crimson"}`}>
                      {sp.netR >= 0 ? "+" : ""}{sp.netR.toFixed(2)}R
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="text-[11px] text-rm-muted flex flex-wrap justify-between gap-2 border-t border-rm-border/60 pt-2">
            <span>
              {isFa ? "افت امید ریاضی OOS نسبت به IS:" : "OOS expectancy degradation vs. IS:"}{" "}
              <strong
                dir="ltr"
                className={`font-mono ${
                  robustness.walkForward.degradationPct <= 20
                    ? "text-rm-jade"
                    : robustness.walkForward.degradationPct <= 50
                      ? "text-rm-amber-ink"
                      : "text-rm-crimson"
                }`}
              >
                {robustness.walkForward.degradationPct.toFixed(1)}%
              </strong>
            </span>
            {!robustness.walkForward.sufficientData && (
              <span className="text-rm-amber-ink">
                {isFa ? "حداقل ۱۰ معامله (۵۰۰ کندل) پیشنهاد می‌شود." : "Fetch 500 bars for ≥10 trades."}
              </span>
            )}
          </div>
        </section>

        <section
          data-testid="fvg-monte-carlo-card"
          className="xl:col-span-6 rounded-lg border border-rm-border bg-rm-surface p-4 space-y-3"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold text-rm-ink flex items-center gap-1.5">
                <Sparkles className="h-4 w-4 text-rm-accent" />
                {isFa ? "تست استرس مونت‌کارلو (۵۰۰ مسیر تصادفی)" : "Monte Carlo Stress Test (500 Paths)"}
              </h3>
              <p className="text-[11px] text-rm-muted">
                {isFa
                  ? "بازآرایی تصادفی قطعی (Seeded) معاملات تاریخی برای سنجش ریسک بدترین سناریو."
                  : "Deterministic seeded bootstrap resampling of realized R-multiples."}
              </p>
            </div>
            <span dir="ltr" className="text-[10.5px] font-mono text-rm-subtle">
              {robustness.monteCarlo.tradesPerPath} trades/path · {robustness.monteCarlo.riskPct}% risk
            </span>
          </div>

          <div className="grid grid-cols-3 gap-2 font-mono tabular-nums">
            <div className="rounded border border-rm-crimson/30 bg-rm-crimson/8 p-2.5">
              <div className="text-[10px] font-sans text-rm-muted">{isFa ? "بدترین ۵٪ (P05)" : "P05 Worst Case"}</div>
              <div dir="ltr" className="text-sm font-bold text-rm-crimson-ink">
                ${robustness.monteCarlo.p05FinalEquityUsd.toLocaleString("en-US", { maximumFractionDigits: 0 })}
              </div>
            </div>
            <div className="rounded border border-rm-accent/35 bg-rm-header p-2.5">
              <div className="text-[10px] font-sans text-rm-muted">{isFa ? "میانه (P50)" : "Median (P50)"}</div>
              <div dir="ltr" className="text-sm font-bold text-rm-ink">
                ${robustness.monteCarlo.medianFinalEquityUsd.toLocaleString("en-US", { maximumFractionDigits: 0 })}
              </div>
            </div>
            <div className="rounded border border-rm-jade/30 bg-rm-jade/8 p-2.5">
              <div className="text-[10px] font-sans text-rm-muted">{isFa ? "بهترین ۵٪ (P95)" : "P95 Upside"}</div>
              <div dir="ltr" className="text-sm font-bold text-rm-jade-ink">
                ${robustness.monteCarlo.p95FinalEquityUsd.toLocaleString("en-US", { maximumFractionDigits: 0 })}
              </div>
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px] font-mono tabular-nums">
            <div className="rounded border border-rm-border bg-rm-canvas px-2.5 py-2">
              <div className="text-[9.5px] font-sans text-rm-muted">{isFa ? "احتمال سود" : "Profit Prob"}</div>
              <div dir="ltr" className={`font-semibold ${robustness.monteCarlo.profitProbabilityPct >= 50 ? "text-rm-jade" : "text-rm-crimson"}`}>
                {robustness.monteCarlo.profitProbabilityPct.toFixed(1)}%
              </div>
            </div>
            <div className="rounded border border-rm-border bg-rm-canvas px-2.5 py-2">
              <div className="text-[9.5px] font-sans text-rm-muted">{isFa ? "افت میانه" : "Median DD"}</div>
              <div dir="ltr" className="font-semibold text-rm-ink">
                -{robustness.monteCarlo.medianMaxDrawdownPct.toFixed(1)}%
              </div>
            </div>
            <div className="rounded border border-rm-border bg-rm-canvas px-2.5 py-2">
              <div className="text-[9.5px] font-sans text-rm-muted">{isFa ? "افت P95" : "P95 Max DD"}</div>
              <div dir="ltr" className="font-semibold text-rm-crimson-ink">
                -{robustness.monteCarlo.p95MaxDrawdownPct.toFixed(1)}%
              </div>
            </div>
            <div className="rounded border border-rm-border bg-rm-canvas px-2.5 py-2">
              <div className="text-[9.5px] font-sans text-rm-muted">{isFa ? "ریسک افت ≥۲۰٪" : "DD ≥ 20% Risk"}</div>
              <div dir="ltr" className={`font-semibold ${robustness.monteCarlo.riskOfRuin20Pct <= 5 ? "text-rm-jade" : "text-rm-crimson"}`}>
                {robustness.monteCarlo.riskOfRuin20Pct.toFixed(1)}%
              </div>
            </div>
          </div>
        </section>
      </div>
    </div>
  );
};
