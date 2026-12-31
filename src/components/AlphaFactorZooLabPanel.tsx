import React, { useMemo } from "react";
import { Activity, Layers, Network, RefreshCw, Scale } from "lucide-react";
import type { AnalysisSnapshot, Timeframe } from "../quant/types";
import type { WatchlistRadarRow } from "../quant/watchlistRadar";
import { computeAlphaFactorZoo, type AlphaFactorReading } from "../quant/alphaFactorZoo";
import {
  computeCorrelationRegime,
  computeRiskParityAllocation,
} from "../quant/quantValidation";

interface AlphaFactorZooLabPanelProps {
  snapshot: AnalysisSnapshot;
  watchlistRows?: Record<string, WatchlistRadarRow>;
  watchlistScanning?: boolean;
  onTriggerWatchlistScan?: () => void;
  lang: "en" | "fa";
}

function periodsPerYearForTimeframe(tf: Timeframe): number {
  switch (tf) {
    case "15m":
      return 252 * 96;
    case "1h":
      return 252 * 24;
    case "4h":
      return 252 * 6;
    case "1d":
    default:
      return 252;
  }
}

const FactorSparkline: React.FC<{ values: number[]; bias: AlphaFactorReading["bias"] }> = ({
  values,
  bias,
}) => {
  if (values.length < 2) {
    return <div className="h-9 w-full rounded-xs bg-rm-canvas border border-rm-border/60" />;
  }
  const w = 160;
  const h = 36;
  const padY = 4;
  const minV = -3;
  const maxV = 3;
  const toX = (i: number) => (i / Math.max(1, values.length - 1)) * w;
  const toY = (v: number) => {
    const clamped = Math.max(minV, Math.min(maxV, v));
    return h - padY - ((clamped - minV) / (maxV - minV)) * (h - padY * 2);
  };
  const zeroY = toY(0);
  const path = values
    .map((v, i) => `${i === 0 ? "M" : "L"} ${toX(i).toFixed(1)} ${toY(v).toFixed(1)}`)
    .join(" ");

  const stroke =
    bias === "BULLISH"
      ? "var(--semantic-jade)"
      : bias === "BEARISH"
        ? "var(--semantic-crimson)"
        : "var(--accent-primary)";

  return (
    <svg
      viewBox={`0 0 ${w} ${h}`}
      className="h-9 w-full overflow-visible"
      role="img"
      aria-label="Factor rolling z-score history"
    >
      <line
        x1={0}
        y1={zeroY}
        x2={w}
        y2={zeroY}
        stroke="var(--border-hairline)"
        strokeDasharray="2 3"
        strokeWidth="1"
      />
      <path d={path} fill="none" stroke={stroke} strokeWidth="1.6" strokeLinecap="round" />
      <circle
        cx={toX(values.length - 1)}
        cy={toY(values[values.length - 1])}
        r="2.4"
        fill={stroke}
      />
    </svg>
  );
};

export const AlphaFactorZooLabPanel: React.FC<AlphaFactorZooLabPanelProps> = ({
  snapshot,
  watchlistRows = {},
  watchlistScanning = false,
  onTriggerWatchlistScan,
  lang,
}) => {
  const isFa = lang === "fa";

  const alphaZoo = useMemo(() => computeAlphaFactorZoo(snapshot.bars), [snapshot.bars]);

  // Build real multi-asset return matrix from scanned watchlist rows + active symbol bars
  const returnsBySymbol = useMemo(() => {
    const map: Record<string, number[]> = {};
    for (const row of Object.values(watchlistRows)) {
      if (row && !row.error && Array.isArray(row.recentReturns) && row.recentReturns.length >= 6) {
        map[row.symbol] = row.recentReturns;
      }
    }

    // Ensure the currently viewed symbol is always included with fresh bar returns
    const activeReturns: number[] = [];
    const startIdx = Math.max(1, snapshot.bars.length - 60);
    for (let i = startIdx; i < snapshot.bars.length; i++) {
      const prev = snapshot.bars[i - 1]?.close;
      const curr = snapshot.bars[i]?.close;
      if (Number.isFinite(prev) && prev > 0 && Number.isFinite(curr)) {
        activeReturns.push(Math.round(((curr - prev) / prev) * 1e6) / 1e6);
      }
    }
    if (activeReturns.length >= 6) {
      map[snapshot.symbol] = activeReturns;
    }
    return map;
  }, [watchlistRows, snapshot.bars, snapshot.symbol]);

  const symbolCount = Object.keys(returnsBySymbol).length;

  const corrRegime = useMemo(
    () =>
      computeCorrelationRegime({
        returnsBySymbol,
        corrWindow: 20,
        edgeThreshold: 0.5,
        smoothWindow: 5,
        enterThreshold: 0.65,
        exitThreshold: 0.45,
      }),
    [returnsBySymbol]
  );

  const riskParity = useMemo(
    () =>
      computeRiskParityAllocation({
        returnsBySymbol,
        periodsPerYear: periodsPerYearForTimeframe(snapshot.timeframe),
      }),
    [returnsBySymbol, snapshot.timeframe]
  );

  const sortedAllocations = useMemo(
    () => [...riskParity.assets].sort((a, b) => b.weight - a.weight),
    [riskParity.assets]
  );

  const compositeTone =
    alphaZoo.compositeBias === "BULLISH"
      ? "text-rm-jade"
      : alphaZoo.compositeBias === "BEARISH"
        ? "text-rm-crimson"
        : "text-rm-amber-ink";

  return (
    <div
      className="space-y-4"
      dir={isFa ? "rtl" : "ltr"}
      data-testid="alpha-factor-zoo-lab-panel"
    >
      {/* SECTION A: FORMULAIC ALPHA FACTOR ZOO */}
      <section className="rounded-lg border border-rm-border bg-rm-surface p-4 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3 border-b border-rm-border pb-3">
          <div>
            <h3 className="text-sm font-semibold text-rm-ink flex items-center gap-2">
              <Layers className="h-4 w-4 text-rm-accent shrink-0" />
              {isFa
                ? `باغ‌وحش فاکتورهای آلفای فرمولی — ${snapshot.symbol} (${snapshot.timeframe})`
                : `Formulaic Alpha Factor Zoo — ${snapshot.symbol} (${snapshot.timeframe})`}
            </h3>
            <p className="text-xs text-rm-muted mt-0.5">
              {isFa
                ? "۶ فاکتور دانشگاهی و کوانتی (Amihud 2002، Jegadeesh 1990، Harvey-Siddique 2000، Alpha101 و Qlib158) محاسبه‌شده مستقیم روی کندل‌های بسته‌شده."
                : "6 academic & quantitative factors (Amihud 2002, Jegadeesh 1990, Harvey-Siddique 2000, Alpha101, Qlib158) computed deterministically on closed OHLCV bars."}
            </p>
          </div>

          {alphaZoo.available && (
            <div className="flex flex-wrap items-center gap-4 text-xs font-mono tabular-nums" dir="ltr">
              <div className="text-right">
                <div className="text-[10px] font-sans uppercase tracking-wide text-rm-muted">
                  {isFa ? "اجماع ترکیبی" : "Composite"}
                </div>
                <div className={`text-lg font-bold ${compositeTone}`}>
                  {alphaZoo.compositeScore > 0 ? "+" : ""}
                  {alphaZoo.compositeScore}
                  <span className="text-xs font-normal text-rm-muted"> / 100</span>
                </div>
              </div>
              <div className="h-7 w-px bg-rm-border" />
              <div className="flex items-center gap-3 text-xs">
                <span className="text-rm-jade">
                  {isFa ? "صعودی" : "Bull"}: <strong>{alphaZoo.bullishCount}</strong>
                </span>
                <span className="text-rm-muted">
                  {isFa ? "خنثی" : "Neut"}: <strong>{alphaZoo.neutralCount}</strong>
                </span>
                <span className="text-rm-crimson">
                  {isFa ? "نزولی" : "Bear"}: <strong>{alphaZoo.bearishCount}</strong>
                </span>
              </div>
            </div>
          )}
        </div>

        {!alphaZoo.available ? (
          <div className="rounded-md border border-rm-border bg-rm-canvas px-4 py-6 text-center text-xs text-rm-muted">
            {isFa
              ? `برای محاسبه پایدار فاکتورهای آلفا حداقل ۳۰ کندل بسته لازم است (موجود: ${alphaZoo.barsCount}).`
              : `At least 30 closed candles are required for rolling alpha factor calculation (available: ${alphaZoo.barsCount}).`}
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
            {alphaZoo.factors.map((f) => {
              const biasColor =
                f.bias === "BULLISH"
                  ? "text-rm-jade"
                  : f.bias === "BEARISH"
                    ? "text-rm-crimson"
                    : "text-rm-muted";
              const barColor =
                f.bias === "BULLISH"
                  ? "bg-rm-jade"
                  : f.bias === "BEARISH"
                    ? "bg-rm-crimson"
                    : "bg-rm-accent";
              const biasLabel = isFa
                ? f.bias === "BULLISH"
                  ? "صعودی"
                  : f.bias === "BEARISH"
                    ? "نزولی"
                    : "خنثی"
                : f.bias;
              const pctFromCenter = Math.min(50, (Math.abs(f.zScore) / 3) * 50);

              return (
                <article
                  key={f.id}
                  className="rounded-md border border-rm-border bg-rm-canvas/60 p-3.5 flex flex-col justify-between gap-2.5"
                >
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="font-mono text-xs font-semibold text-rm-ink">
                          {f.code}
                        </span>
                        <span className="text-[10px] font-mono uppercase tracking-wider text-rm-muted border-s border-rm-border ps-2">
                          {f.family}
                        </span>
                      </div>
                      <span className={`text-[11px] font-semibold ${biasColor}`}>
                        {biasLabel}
                      </span>
                    </div>

                    <div className="text-xs font-medium text-rm-body">
                      {isFa ? f.nameFa : f.nameEn}
                    </div>
                    <div className="flex items-center justify-between gap-2 text-[10px] text-rm-subtle font-mono" dir="ltr">
                      <span className="truncate">{f.formula}</span>
                      <span className="shrink-0 text-rm-muted">{f.citation}</span>
                    </div>
                  </div>

                  {/* Bipolar Z-Score Meter [-3, +3] */}
                  <div className="space-y-1">
                    <div className="flex items-center justify-between text-[11px] font-mono tabular-nums" dir="ltr">
                      <span className="text-rm-muted">Z-Score</span>
                      <span className={`font-semibold ${biasColor}`}>
                        {f.zScore > 0 ? "+" : ""}
                        {f.zScore.toFixed(2)}σ
                      </span>
                    </div>
                    <div className="relative h-1.5 w-full rounded-xs bg-rm-elevated overflow-hidden" dir="ltr">
                      <div className="absolute inset-y-0 left-1/2 w-px bg-rm-border-strong" />
                      <div
                        className={`absolute inset-y-0 ${barColor}`}
                        style={{
                          left: f.zScore >= 0 ? "50%" : `${50 - pctFromCenter}%`,
                          width: `${Math.max(2, pctFromCenter)}%`,
                        }}
                      />
                    </div>
                  </div>

                  {/* Trailing Sparkline */}
                  <div dir="ltr">
                    <FactorSparkline values={f.history} bias={f.bias} />
                  </div>

                  <p className="text-[11px] leading-relaxed text-rm-muted border-t border-rm-border/60 pt-2">
                    {isFa ? f.summaryFa : f.summaryEn}
                  </p>
                </article>
              );
            })}
          </div>
        )}
      </section>

      {/* SECTION B: CORRELATION-REGIME HYSTERESIS & RISK-PARITY PORTFOLIO ALLOCATION */}
      <section className="rounded-lg border border-rm-border bg-rm-surface p-4 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-rm-border pb-3">
          <div>
            <h3 className="text-sm font-semibold text-rm-ink flex items-center gap-2">
              <Network className="h-4 w-4 text-rm-accent shrink-0" />
              {isFa
                ? "رژیم همبستگی چنددارایی (هیسترزیس) و تخصیص ریسک‌پاریتی (ERC)"
                : "Multi-Asset Correlation-Regime Hysteresis & Risk-Parity (ERC)"}
            </h3>
            <p className="text-xs text-rm-muted mt-0.5">
              {isFa
                ? "تشخیص هم‌حرکتی بحرانی بازارها (FUSED در برابر DISPERSED با فیلتر اشمیت) و وزن‌دهی برابری سهم ریسک روی نمادهای واچ‌لیست."
                : "Detects cross-market correlation fusion (FUSED vs DISPERSED Schmitt trigger) and solves Equal-Risk-Contribution weights across your watchlist."}
            </p>
          </div>

          <div className="flex items-center gap-2">
            <span className="text-xs font-mono tabular-nums text-rm-muted">
              {isFa ? `${symbolCount} نماد فعال` : `${symbolCount} symbols`}
            </span>
            {onTriggerWatchlistScan && (
              <button
                type="button"
                onClick={onTriggerWatchlistScan}
                disabled={watchlistScanning}
                className="inline-flex items-center gap-1.5 rounded-md border border-rm-border bg-rm-canvas px-2.5 py-1.5 text-xs font-medium text-rm-ink hover:border-rm-border-strong disabled:opacity-50 transition-colors"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${watchlistScanning ? "animate-spin" : ""}`} />
                {isFa ? "اسکن واچ‌لیست" : "Scan Watchlist"}
              </button>
            )}
          </div>
        </div>

        {!corrRegime.available || !riskParity.available ? (
          <div className="rounded-md border border-rm-border bg-rm-canvas px-4 py-6 text-center space-y-2">
            <p className="text-xs text-rm-muted">
              {isFa
                ? "برای محاسبه ماتریس همبستگی و ریسک‌پاریتی حداقل ۲ نماد اسکن‌شده در واچ‌لیست لازم است."
                : "At least 2 scanned watchlist symbols are required to compute cross-asset correlation regime and Risk-Parity weights."}
            </p>
            {onTriggerWatchlistScan && (
              <button
                type="button"
                onClick={onTriggerWatchlistScan}
                disabled={watchlistScanning}
                className="inline-flex items-center gap-1.5 rounded-md border border-rm-accent bg-rm-accent/15 px-3 py-1.5 text-xs font-medium text-rm-accent-hover hover:bg-rm-accent/25 disabled:opacity-50 transition-colors"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${watchlistScanning ? "animate-spin" : ""}`} />
                {isFa ? "اجرای اسکن چندنمادی واچ‌لیست" : "Run Watchlist Multi-Asset Scan"}
              </button>
            )}
          </div>
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
            {/* LEFT: Correlation-Regime Hysteresis */}
            <div className="lg:col-span-6 space-y-3 rounded-md border border-rm-border bg-rm-canvas/60 p-3.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Activity className="h-4 w-4 text-rm-accent" />
                  <span className="text-xs font-semibold text-rm-ink">
                    {isFa ? "وضعیت چگالی همبستگی (اشمیت)" : "Correlation Edge Density (Schmitt)"}
                  </span>
                </div>
                <span
                  className={`font-mono text-xs font-bold ${
                    corrRegime.state === "FUSED" ? "text-rm-crimson" : "text-rm-jade"
                  }`}
                >
                  {corrRegime.state === "FUSED"
                    ? isFa
                      ? "FUSED · همبستگی قفل‌شده"
                      : "FUSED (High Contagion)"
                    : isFa
                      ? "DISPERSED · تنوع سالم"
                      : "DISPERSED (Healthy)"}
                </span>
              </div>

              <div className="grid grid-cols-3 gap-2 text-xs font-mono tabular-nums border-y border-rm-border/70 py-2.5">
                <div>
                  <span className="block font-sans text-[11px] text-rm-muted">
                    {isFa ? "چگالی یال‌ها" : "Edge Density"}
                  </span>
                  <span className="text-sm font-semibold text-rm-ink">
                    {(corrRegime.edgeDensity * 100).toFixed(0)}%
                  </span>
                </div>
                <div>
                  <span className="block font-sans text-[11px] text-rm-muted">
                    {isFa ? "میانگین |ρ|" : "Mean |ρ|"}
                  </span>
                  <span className="text-sm font-semibold text-rm-ink">
                    {corrRegime.avgPairwiseAbsCorr.toFixed(2)}
                  </span>
                </div>
                <div>
                  <span className="block font-sans text-[11px] text-rm-muted">
                    {isFa ? "قوی‌ترین جفت" : "Strongest Pair"}
                  </span>
                  <span className="text-xs font-semibold text-rm-body" dir="ltr">
                    {corrRegime.maxPair
                      ? `${corrRegime.maxPair.a}/${corrRegime.maxPair.b} (${corrRegime.maxPair.corr >= 0 ? "+" : ""}${corrRegime.maxPair.corr.toFixed(2)})`
                      : "—"}
                  </span>
                </div>
              </div>

              {/* Edge-Density Hysteresis Timeline SVG */}
              {corrRegime.timeline.length >= 2 && (
                <div className="rounded-xs border border-rm-border/70 bg-rm-surface/50 p-2" dir="ltr">
                  <svg
                    viewBox="0 0 320 92"
                    className="w-full h-24"
                    role="img"
                    aria-label="Correlation edge density hysteresis timeline"
                  >
                    {/* FUSED enter threshold 0.65 */}
                    <line
                      x1="6"
                      y1={84 - 0.65 * 74}
                      x2="314"
                      y2={84 - 0.65 * 74}
                      stroke="var(--semantic-crimson)"
                      strokeDasharray="3 3"
                      strokeWidth="1"
                      opacity="0.7"
                    />
                    {/* DISPERSED exit threshold 0.45 */}
                    <line
                      x1="6"
                      y1={84 - 0.45 * 74}
                      x2="314"
                      y2={84 - 0.45 * 74}
                      stroke="var(--semantic-jade)"
                      strokeDasharray="3 3"
                      strokeWidth="1"
                      opacity="0.65"
                    />
                    <path
                      d={corrRegime.timeline
                        .map((pt, idx) => {
                          const x = 6 + (idx / Math.max(1, corrRegime.timeline.length - 1)) * 308;
                          const y = 84 - Math.max(0, Math.min(1, pt.smoothed)) * 74;
                          return `${idx === 0 ? "M" : "L"} ${x.toFixed(1)} ${y.toFixed(1)}`;
                        })
                        .join(" ")}
                      fill="none"
                      stroke={
                        corrRegime.state === "FUSED"
                          ? "var(--semantic-crimson)"
                          : "var(--accent-primary)"
                      }
                      strokeWidth="1.8"
                    />
                    <text
                      x="312"
                      y={84 - 0.65 * 74 - 3}
                      textAnchor="end"
                      fill="var(--semantic-crimson)"
                      fontSize="8.5"
                      fontFamily="IBM Plex Mono, monospace"
                    >
                      Enter 65%
                    </text>
                    <text
                      x="312"
                      y={84 - 0.45 * 74 + 10}
                      textAnchor="end"
                      fill="var(--semantic-jade)"
                      fontSize="8.5"
                      fontFamily="IBM Plex Mono, monospace"
                    >
                      Exit 45%
                    </text>
                  </svg>
                </div>
              )}

              {/* Pairwise correlations table */}
              <div className="max-h-40 overflow-y-auto">
                <table className="w-full text-xs font-mono tabular-nums" dir="ltr">
                  <thead>
                    <tr className="border-b border-rm-border text-rm-muted font-sans text-left">
                      <th className="py-1.5 pr-2 font-medium">{isFa ? "جفت نماد" : "Pair"}</th>
                      <th className="py-1.5 pr-2 font-medium text-right">
                        {isFa ? "همبستگی (20b)" : "Corr (20b)"}
                      </th>
                      <th className="py-1.5 font-medium text-right">
                        {isFa ? "وضعیت" : "Link"}
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-rm-border/50">
                    {corrRegime.matrix
                      .slice()
                      .sort((x, y) => Math.abs(y.corr) - Math.abs(x.corr))
                      .map((pair) => {
                        const fusedEdge = Math.abs(pair.corr) >= 0.5;
                        return (
                          <tr key={`${pair.a}-${pair.b}`} className="text-rm-body">
                            <td className="py-1.5 pr-2 font-semibold text-rm-ink">
                              {pair.a} / {pair.b}
                            </td>
                            <td
                              className={`py-1.5 pr-2 text-right ${
                                pair.corr >= 0.5
                                  ? "text-rm-crimson"
                                  : pair.corr <= -0.5
                                    ? "text-rm-amber-ink"
                                    : "text-rm-body"
                              }`}
                            >
                              {pair.corr >= 0 ? "+" : ""}
                              {pair.corr.toFixed(2)}
                            </td>
                            <td className="py-1.5 text-right text-[11px] font-sans">
                              <span className={fusedEdge ? "text-rm-crimson" : "text-rm-muted"}>
                                {fusedEdge
                                  ? isFa
                                    ? "همبسته"
                                    : "Coupled"
                                  : isFa
                                    ? "مستقل"
                                    : "Independent"}
                              </span>
                            </td>
                          </tr>
                        );
                      })}
                  </tbody>
                </table>
              </div>
            </div>

            {/* RIGHT: Equal-Risk-Contribution Risk Parity Allocator */}
            <div className="lg:col-span-6 space-y-3 rounded-md border border-rm-border bg-rm-canvas/60 p-3.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Scale className="h-4 w-4 text-rm-accent" />
                  <span className="text-xs font-semibold text-rm-ink">
                    {isFa
                      ? "تخصیص ریسک‌پاریتی (برابری سهم ریسک ERC)"
                      : "Risk-Parity Allocator (Equal Risk Contribution)"}
                  </span>
                </div>
                <span className="font-mono text-[11px] text-rm-muted">
                  Σw = 100% · Long-Only
                </span>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs font-mono tabular-nums border-y border-rm-border/70 py-2.5">
                <div>
                  <span className="block font-sans text-[11px] text-rm-muted">
                    {isFa ? "نوسان سبد" : "Port. Vol"}
                  </span>
                  <span className="text-sm font-semibold text-rm-ink">
                    {riskParity.portfolioVolPct.toFixed(1)}%
                  </span>
                </div>
                <div>
                  <span className="block font-sans text-[11px] text-rm-muted">
                    {isFa ? "ضریب تنوع" : "Div. Ratio"}
                  </span>
                  <span
                    className={`text-sm font-semibold ${
                      riskParity.diversificationRatio >= 1.15 ? "text-rm-jade" : "text-rm-amber-ink"
                    }`}
                  >
                    {riskParity.diversificationRatio.toFixed(2)}x
                  </span>
                </div>
                <div>
                  <span className="block font-sans text-[11px] text-rm-muted">
                    {isFa ? "تعداد مؤثر" : "Effective N"}
                  </span>
                  <span className="text-sm font-semibold text-rm-ink">
                    {riskParity.effectiveN.toFixed(2)}
                  </span>
                </div>
                <div>
                  <span className="block font-sans text-[11px] text-rm-muted">HHI</span>
                  <span className="text-sm font-semibold text-rm-body">
                    {riskParity.hhi.toFixed(3)}
                  </span>
                </div>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-xs font-mono tabular-nums" dir="ltr">
                  <thead>
                    <tr className="border-b border-rm-border text-rm-muted font-sans text-left">
                      <th className="py-1.5 pr-2 font-medium">{isFa ? "نماد" : "Symbol"}</th>
                      <th className="py-1.5 pr-2 font-medium">{isFa ? "وزن بهینه" : "ERC Weight"}</th>
                      <th className="py-1.5 pr-2 font-medium text-right">
                        {isFa ? "نوسان سالانه" : "Ann. Vol"}
                      </th>
                      <th className="py-1.5 font-medium text-right">
                        {isFa ? "سهم ریسک" : "Risk Share"}
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-rm-border/50">
                    {sortedAllocations.map((asset) => {
                      const weightPct = asset.weight * 100;
                      const isActive = asset.symbol === snapshot.symbol;
                      return (
                        <tr
                          key={asset.symbol}
                          className={isActive ? "bg-rm-accent/8 text-rm-ink" : "text-rm-body"}
                        >
                          <td className="py-2 pr-2 font-semibold">
                            {asset.symbol}
                          </td>
                          <td className="py-2 pr-2">
                            <div className="flex items-center gap-2">
                              <div className="h-1.5 w-20 rounded-xs bg-rm-elevated overflow-hidden">
                                <div
                                  className="h-full bg-rm-accent"
                                  style={{ width: `${Math.min(100, Math.max(4, weightPct))}%` }}
                                />
                              </div>
                              <span className="font-semibold text-rm-ink">
                                {weightPct.toFixed(1)}%
                              </span>
                            </div>
                          </td>
                          <td className="py-2 pr-2 text-right text-rm-muted">
                            {asset.annualizedVolPct.toFixed(1)}%
                          </td>
                          <td className="py-2 text-right text-rm-jade">
                            {asset.riskContributionPct.toFixed(1)}%
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              <p className="text-[11px] leading-relaxed text-rm-muted border-t border-rm-border/60 pt-2">
                {corrRegime.state === "FUSED"
                  ? isFa
                    ? "هشدار رژیم FUSED: همبستگی دارایی‌ها بالاست؛ کاهش سایز پوزیشن هم‌جهت توصیه می‌شود چون اثر تنوع‌بخشی تضعیف شده است."
                    : "FUSED regime alert: cross-asset correlations are elevated; trim overlapping directional exposure because diversification benefit is compressed."
                  : isFa
                    ? "در مدل ریسک‌پاریتی هر دارایی دقیقاً سهم برابری از ریسک کل سبد دارد (دارایی کم‌نوسان‌تر وزن بیشتر و پرنوسان‌تر وزن کمتر می‌گیرد)."
                    : "Risk-Parity equalizes marginal risk contribution across every asset: calmer markets receive larger capital weight while volatile assets are automatically sized down."}
              </p>
            </div>
          </div>
        )}
      </section>
    </div>
  );
};
