import React, { useCallback, useEffect, useMemo, useState } from "react";
import { Brain, ChevronDown, ChevronUp, Database, Layers, RefreshCw, ShieldAlert, TrendingUp } from "lucide-react";
import {
  fetchMarketBrains,
  trainAllMarketBrainsSeparately,
  trainIsolatedMarketBrain,
} from "../lib/arenaApi";
import { marketScopeKey, type MarketEquityPoint, type MarketSpecialistSummary } from "../quant/deepMarketTrainer";
import type { Timeframe } from "../quant/types";

interface PerMarketBrainPanelProps {
  lang: "en" | "fa";
  watchlistSymbols: string[];
  profileSymbols?: string[];
  profileLabel?: string;
}

const DEFAULT_CORE_MARKETS = ["XAUUSD", "BTCUSDT", "ETHUSDT", "EURUSD", "PAXGUSDT", "GBPUSD"];

function fmtSignedPct(v: number): string {
  const n = Number.isFinite(v) ? v : 0;
  return `${n >= 0 ? "+" : ""}${n.toFixed(2)}%`;
}

function fmtSignedR(v: number): string {
  const n = Number.isFinite(v) ? v : 0;
  return `${n >= 0 ? "+" : ""}${n.toFixed(2)}R`;
}

const EquitySparkSvg: React.FC<{ curve: MarketEquityPoint[]; isProfit: boolean }> = ({ curve, isProfit }) => {
  if (!curve || curve.length < 2) {
    return (
      <div className="h-16 w-full rounded bg-rm-elevated/40 border border-rm-border/50 flex items-center justify-center text-[11px] text-rm-subtle">
        —
      </div>
    );
  }
  const w = 240;
  const h = 58;
  const pad = 4;
  const vals = curve.map((p) => p.equityUsd);
  const minV = Math.min(...vals);
  const maxV = Math.max(...vals);
  const range = Math.max(1, maxV - minV);

  const pts = curve.map((p, idx) => {
    const x = pad + (idx / Math.max(1, curve.length - 1)) * (w - pad * 2);
    const y = h - pad - ((p.equityUsd - minV) / range) * (h - pad * 2);
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  });

  const baseIdx = 10_000;
  const baseY =
    baseIdx >= minV && baseIdx <= maxV
      ? h - pad - ((baseIdx - minV) / range) * (h - pad * 2)
      : null;

  const stroke = isProfit ? "var(--accent-jade)" : "var(--accent-crimson)";
  const areaPts = `${pad},${h - pad} ${pts.join(" ")} ${w - pad},${h - pad}`;

  return (
    <svg
      viewBox={`0 0 ${w} ${h}`}
      className="h-16 w-full rounded bg-rm-elevated/35 border border-rm-border/50"
      preserveAspectRatio="none"
      aria-label="Isolated OOS equity curve"
    >
      {baseY !== null && (
        <line
          x1={pad}
          y1={baseY}
          x2={w - pad}
          y2={baseY}
          stroke="var(--border-strong)"
          strokeDasharray="3 3"
          strokeWidth="1"
        />
      )}
      <polygon points={areaPts} fill={stroke} fillOpacity="0.11" />
      <polyline points={pts.join(" ")} fill="none" stroke={stroke} strokeWidth="1.8" strokeLinejoin="round" strokeLinecap="round" />
    </svg>
  );
};

export const PerMarketBrainPanel: React.FC<PerMarketBrainPanelProps> = ({
  lang,
  watchlistSymbols,
  profileSymbols,
  profileLabel,
}) => {
  const isFa = lang === "fa";
  const [timeframe, setTimeframe] = useState<Timeframe>("4h");
  const [epochs, setEpochs] = useState<number>(4);
  const [summaries, setSummaries] = useState<MarketSpecialistSummary[]>([]);
  const [storageBackend, setStorageBackend] = useState<string>("local-fallback");
  const [loading, setLoading] = useState<boolean>(true);
  const [trainingScope, setTrainingScope] = useState<string | null>(null);
  const [trainingAll, setTrainingAll] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [selectedSymbol, setSelectedSymbol] = useState<string>(profileSymbols?.[0] ?? "XAUUSD");
  const [showLossMemory, setShowLossMemory] = useState<boolean>(true);

  const loadBrains = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const res = await fetchMarketBrains();
      setSummaries(res.summaries);
      setStorageBackend(res.storageBackend);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : isFa ? "خطا در بارگذاری مغزهای مستقل بازار." : "Failed to load market brains.");
    } finally {
      if (!silent) setLoading(false);
    }
  }, [isFa]);

  useEffect(() => {
    void loadBrains(false);
  }, [loadBrains]);

  const marketSymbols = useMemo(() => {
    if (profileSymbols && profileSymbols.length > 0) {
      return Array.from(
        new Set(profileSymbols.map((s) => String(s || "").toUpperCase().replace(/[^A-Z0-9]/g, "")).filter(Boolean))
      );
    }
    const set = new Set<string>();
    for (const s of DEFAULT_CORE_MARKETS) set.add(s);
    for (const s of watchlistSymbols) {
      const cleaned = String(s || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
      if (cleaned) set.add(cleaned);
    }
    for (const item of summaries) {
      if (item.symbol) set.add(item.symbol.toUpperCase());
    }
    return Array.from(set).slice(0, 8);
  }, [profileSymbols, watchlistSymbols, summaries]);

  useEffect(() => {
    if (marketSymbols.length > 0 && !marketSymbols.includes(selectedSymbol)) {
      setSelectedSymbol(marketSymbols[0]);
    }
  }, [marketSymbols, selectedSymbol]);

  const summaryByScope = useMemo(() => {
    const map = new Map<string, MarketSpecialistSummary>();
    for (const s of summaries) {
      map.set(s.scopeKey, s);
    }
    return map;
  }, [summaries]);

  const selectedSummary = summaryByScope.get(marketScopeKey(selectedSymbol, timeframe)) ?? null;

  const handleTrainOne = async (symbol: string) => {
    const scopeKey = marketScopeKey(symbol, timeframe);
    setTrainingScope(scopeKey);
    setSelectedSymbol(symbol);
    setError(null);
    setNotice(null);
    try {
      const res = await trainIsolatedMarketBrain({
        symbol,
        timeframe,
        epochs,
        years: timeframe === "1d" ? 4 : 2,
      });
      if (res.summary) {
        setSummaries((prev) => {
          const filtered = prev.filter((item) => item.scopeKey !== res.summary!.scopeKey);
          return [res.summary!, ...filtered].sort((a, b) => b.oosMetrics.compositeScore - a.oosMetrics.compositeScore);
        });
      }
      setNotice(
        isFa
          ? `${symbol} (${timeframe}) به‌صورت کاملاً مستقل آموزش داده شد${res.promoted ? " و نسخه جدید جایگزین شد" : " (نسخه قبلی قوی‌تر بود و حفظ شد)"}.`
          : `${symbol} (${timeframe}) trained in isolation${res.promoted ? " and promoted" : " (incumbent kept)"}.`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : `Training failed for ${symbol}.`);
    } finally {
      setTrainingScope(null);
    }
  };

  const handleTrainAll = async () => {
    setTrainingAll(true);
    setError(null);
    setNotice(null);
    try {
      const res = await trainAllMarketBrainsSeparately({
        symbols: marketSymbols,
        timeframe,
        epochs,
        years: timeframe === "1d" ? 4 : 2,
      });
      setSummaries(res.summaries);
      setStorageBackend(res.storageBackend);
      const okCount = res.results.filter((r) => r.ok).length;
      const failCount = res.results.length - okCount;
      setNotice(
        isFa
          ? `آموزش جداگانه ${okCount} بازار با موفقیت کامل شد${failCount > 0 ? ` (${failCount} مورد ناموفق بود)` : ""}. هر بازار مغز و نمودار کاملاً مجزا دارد.`
          : `Trained ${okCount} markets sequentially in full isolation${failCount > 0 ? ` (${failCount} failed)` : ""}.`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Multi-market isolated training failed.");
    } finally {
      setTrainingAll(false);
    }
  };

  const backendLabel =
    storageBackend === "turso"
      ? "Turso Cloud DB"
      : storageBackend === "firestore"
        ? "Firestore DB"
        : isFa
          ? "ذخیره‌سازی سرور"
          : "Server Store";

  return (
    <section
      data-testid="per-market-brain-panel"
      className="rounded-lg border border-rm-border bg-rm-surface p-4 space-y-4"
    >
      {/* Header & Controls */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <Layers className="h-4 w-4 text-rm-accent shrink-0" />
            <h3 className="text-sm font-semibold text-rm-ink">
              {profileLabel
                ? isFa
                  ? `آموزش عمیق شبکه‌های عصبی — ${profileLabel}`
                  : `Multi-Year Deep Neural Specialists — ${profileLabel}`
                : isFa
                  ? "شبکه‌های عصبی مستقل هر بازار (آموزش عمیق تاریخچه چندساله)"
                  : "Isolated Per-Market Neural Specialists (Multi-Year Deep Learning)"}
            </h3>
          </div>
          <p className="text-xs text-rm-muted">
            {isFa
              ? "هر نماد مغز، بافر تجربه، حافظه ضرر و نمودار بازده کاملاً مجزا دارد و هیچ دیتایی بین بازارها قاطی نمی‌شود."
              : "Every market trains its own independent neural brain, loss memory, and equity curve with zero cross-market mixing."}
          </p>
          <div dir="ltr" className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-rm-subtle font-mono tabular-nums">
            <span>{backendLabel}</span>
            <span aria-hidden="true">·</span>
            <span>70% Train / 30% Strict OOS</span>
            <span aria-hidden="true">·</span>
            <span>Hard-Negative Loss Replay</span>
            <span aria-hidden="true">·</span>
            <span>{summaries.length} saved brains</span>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <select
            value={timeframe}
            onChange={(e) => setTimeframe(e.target.value as Timeframe)}
            disabled={trainingAll || trainingScope !== null}
            aria-label={isFa ? "تایم‌فریم آموزش" : "Training timeframe"}
            className="rounded-md border border-rm-border bg-rm-header px-2.5 py-1.5 text-xs font-mono text-rm-ink focus:border-rm-accent focus:outline-none whitespace-nowrap shrink-0"
          >
            <option value="1h">1H</option>
            <option value="4h">4H ({isFa ? "پیشنهادی چندساله" : "Multi-Year"})</option>
            <option value="1d">1D ({isFa ? "تاریخچه ۵ ساله" : "Up to 5y"})</option>
          </select>

          <select
            value={epochs}
            onChange={(e) => setEpochs(Number(e.target.value))}
            disabled={trainingAll || trainingScope !== null}
            aria-label={isFa ? "تعداد دور آموزش" : "Training epochs"}
            className="rounded-md border border-rm-border bg-rm-header px-2.5 py-1.5 text-xs font-mono text-rm-ink focus:border-rm-accent focus:outline-none whitespace-nowrap shrink-0"
          >
            <option value={3}>3 Epochs</option>
            <option value={4}>4 Epochs</option>
            <option value={6}>6 Epochs</option>
          </select>

          <button
            type="button"
            onClick={() => void handleTrainAll()}
            disabled={trainingAll || trainingScope !== null}
            data-testid="train-all-markets-btn"
            className="inline-flex items-center gap-1.5 rounded-md bg-rm-accent px-3 py-1.5 text-xs font-semibold text-rm-accent-contrast hover:bg-rm-accent-hover disabled:opacity-50 whitespace-nowrap shrink-0 transition-colors"
          >
            <Brain className={`h-3.5 w-3.5 ${trainingAll ? "animate-spin" : ""}`} />
            {trainingAll
              ? isFa
                ? "در حال آموزش جداگانه..."
                : "Training Separately..."
              : isFa
                ? "آموزش جداگانه همه بازارها"
                : "Train All Separately"}
          </button>

          <button
            type="button"
            onClick={() => void loadBrains(false)}
            disabled={loading || trainingAll}
            className="inline-flex items-center gap-1 rounded-md border border-rm-border bg-rm-header px-2.5 py-1.5 text-xs text-rm-muted hover:text-rm-ink whitespace-nowrap shrink-0 transition-colors"
            title={isFa ? "بروزرسانی" : "Refresh"}
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
          </button>
        </div>
      </div>

      {error && (
        <div className="flex items-start gap-2 rounded-md border border-rm-crimson/35 bg-rm-crimson/10 px-3 py-2 text-xs text-rm-crimson-ink">
          <ShieldAlert className="h-4 w-4 shrink-0 mt-0.5" />
          <span>{error}</span>
        </div>
      )}

      {notice && (
        <div className="flex items-start gap-2 rounded-md border border-rm-jade/35 bg-rm-jade/10 px-3 py-2 text-xs text-rm-jade-ink">
          <TrendingUp className="h-4 w-4 shrink-0 mt-0.5" />
          <span>{notice}</span>
        </div>
      )}

      {/* Independent Per-Market Cards Grid */}
      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
        {marketSymbols.map((sym) => {
          const scopeKey = marketScopeKey(sym, timeframe);
          const item = summaryByScope.get(scopeKey) ?? null;
          const isBusy = trainingScope === scopeKey || trainingAll;
          const isSelected = selectedSymbol === sym;
          const isProfit = item ? item.oosMetrics.netReturnPct >= 0 : true;

          return (
            <div
              key={scopeKey}
              onClick={() => setSelectedSymbol(sym)}
              className={`rounded-md border p-3 space-y-2.5 cursor-pointer transition-colors ${
                isSelected
                  ? "border-rm-accent/70 bg-rm-elevated/70"
                  : "border-rm-border bg-rm-header/50 hover:border-rm-border-strong"
              }`}
            >
              {/* Card Title Row */}
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 min-w-0">
                  <span dir="ltr" className="font-mono text-sm font-semibold text-rm-ink truncate">
                    {sym}
                  </span>
                  <span aria-hidden="true" className="text-rm-subtle text-xs">·</span>
                  <span dir="ltr" className="font-mono text-[11px] text-rm-muted uppercase">
                    {timeframe}
                  </span>
                  {item && (
                    <>
                      <span aria-hidden="true" className="text-rm-subtle text-xs">·</span>
                      <span dir="ltr" className="font-mono text-[11px] text-rm-accent">
                        v{item.modelVersion}
                      </span>
                    </>
                  )}
                </div>

                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    void handleTrainOne(sym);
                  }}
                  disabled={trainingScope !== null || trainingAll}
                  className="inline-flex items-center gap-1 rounded border border-rm-border bg-rm-surface px-2 py-1 text-[11px] font-medium text-rm-body hover:border-rm-accent/60 hover:text-rm-ink disabled:opacity-50 whitespace-nowrap shrink-0 transition-colors"
                >
                  <RefreshCw className={`h-3 w-3 ${isBusy ? "animate-spin text-rm-accent" : ""}`} />
                  {isBusy ? (isFa ? "در حال آموزش" : "Training") : isFa ? "آموزش عمیق" : "Deep Train"}
                </button>
              </div>

              {/* Independent OOS Equity Curve */}
              <EquitySparkSvg curve={item?.oosEquityCurve ?? []} isProfit={isProfit} />

              {item ? (
                <>
                  {/* Historical Span */}
                  <div dir="ltr" className="flex items-center gap-1.5 text-[11px] font-mono tabular-nums text-rm-subtle truncate">
                    <Database className="h-3 w-3 shrink-0" />
                    <span className="truncate">
                      {item.fromIso} → {item.toIso} · {item.yearsCovered}y · {item.barsUsed.toLocaleString()} bars
                    </span>
                  </div>

                  {/* OOS Metrics Row */}
                  <div className="grid grid-cols-3 gap-2 border-t border-rm-border/60 pt-2 text-[11px] font-mono tabular-nums">
                    <div>
                      <div className="text-rm-subtle font-sans">{isFa ? "بازده OOS" : "OOS Ret"}</div>
                      <div className={item.oosMetrics.netReturnPct >= 0 ? "text-rm-jade font-semibold" : "text-rm-crimson font-semibold"}>
                        <span dir="ltr">{fmtSignedPct(item.oosMetrics.netReturnPct)}</span>
                      </div>
                    </div>
                    <div>
                      <div className="text-rm-subtle font-sans">{isFa ? "وین‌ریت / PF" : "WR / PF"}</div>
                      <div className="text-rm-ink">
                        <span dir="ltr">{item.oosMetrics.winRatePct.toFixed(0)}% / {item.oosMetrics.profitFactor.toFixed(2)}</span>
                      </div>
                    </div>
                    <div>
                      <div className="text-rm-subtle font-sans">{isFa ? "درس ضرر" : "Loss Mem"}</div>
                      <div className="text-rm-amber-ink">
                        <span dir="ltr">{item.lossLessonsCount}</span>
                      </div>
                    </div>
                  </div>
                </>
              ) : (
                <div className="py-2 text-center text-[11px] text-rm-subtle">
                  {isFa
                    ? "هنوز آموزش عمیق ندیده — روی «آموزش عمیق» کلیک کنید"
                    : "Not yet deep-trained — click Deep Train to build specialist"}
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* Expandable Loss Memory Table for Selected Market */}
      {selectedSummary && selectedSummary.lossPatterns.length > 0 && (
        <div className="border-t border-rm-border/80 pt-3 space-y-2">
          <button
            type="button"
            onClick={() => setShowLossMemory((v) => !v)}
            className="flex w-full items-center justify-between text-xs font-semibold text-rm-ink hover:text-rm-accent transition-colors"
          >
            <span>
              {isFa
                ? `حافظه یادگیری از ضررها — ${selectedSummary.symbol} (${selectedSummary.timeframe.toUpperCase()}) · ${selectedSummary.lossLessonsCount} خطای تحلیل‌شده`
                : `Loss-Learning Memory — ${selectedSummary.symbol} (${selectedSummary.timeframe.toUpperCase()}) · ${selectedSummary.lossLessonsCount} mistakes studied`}
            </span>
            {showLossMemory ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
          </button>

          {showLossMemory && (
            <div className="overflow-x-auto">
              <table className="w-full text-xs border-collapse">
                <thead>
                  <tr className="border-b border-rm-border text-rm-muted">
                    <th className="py-1.5 text-start font-medium">{isFa ? "شرایط بازار" : "Context"}</th>
                    <th className="py-1.5 text-end font-medium">{isFa ? "تعداد" : "Trades"}</th>
                    <th className="py-1.5 text-end font-medium">{isFa ? "وین‌ریت" : "Win %"}</th>
                    <th className="py-1.5 text-end font-medium">{isFa ? "خالص R" : "Net R"}</th>
                    <th className="py-1.5 text-end font-medium">{isFa ? "ضریب ریسک یادگرفته‌شده" : "Risk Scale"}</th>
                    <th className="py-1.5 text-start font-medium ps-3">{isFa ? "تصمیم شبکه" : "Adaptation"}</th>
                  </tr>
                </thead>
                <tbody>
                  {selectedSummary.lossPatterns.slice(0, 8).map((p) => (
                    <tr key={p.key} className="border-b border-rm-border/50 font-mono tabular-nums">
                      <td className="py-1.5 text-rm-ink whitespace-nowrap">
                        <span dir="ltr">{p.regime} · {p.session} · {p.side}</span>
                      </td>
                      <td className="py-1.5 text-end text-rm-muted">{p.trades}</td>
                      <td className="py-1.5 text-end text-rm-ink">{p.winRatePct.toFixed(0)}%</td>
                      <td className={`py-1.5 text-end font-semibold ${p.netR >= 0 ? "text-rm-jade" : "text-rm-crimson"}`}>
                        <span dir="ltr">{fmtSignedR(p.netR)}</span>
                      </td>
                      <td className={`py-1.5 text-end ${p.riskScaleMultiplier < 0.9 ? "text-rm-amber-ink" : p.riskScaleMultiplier > 1.05 ? "text-rm-jade" : "text-rm-muted"}`}>
                        <span dir="ltr">{(p.riskScaleMultiplier * 100).toFixed(0)}%</span>
                      </td>
                      <td className="py-1.5 ps-3 font-sans text-[11px] text-rm-muted min-w-[200px]">
                        {isFa ? p.noteFa : p.noteEn}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </section>
  );
};
