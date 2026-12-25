import React, { useMemo, useState } from "react";
import {
  Activity,
  Download,
  Search,
  Tag,
  TrendingUp,
} from "lucide-react";
import type { AatStatusPayload } from "../aat/types";
import type { ArenaStatePayload } from "../quant/arenaTypes";
import type { FvgStateDto } from "../lib/fvgApi";
import {
  buildCrossBotAnalytics,
  formatUnifiedJournalCsv,
  type CrossBotSource,
} from "../quant/crossBotAnalytics";

interface CrossBotAnalyticsPanelProps {
  aatStatus: AatStatusPayload | null;
  arenaState: ArenaStatePayload | null;
  fvgState: FvgStateDto | null;
  lang: "en" | "fa";
}

const SERIES_COLORS: Record<CrossBotSource, { stroke: string; badge: string; dot: string }> = {
  AAT: {
    stroke: "var(--accent-primary)",
    badge: "border-rm-accent/40 bg-rm-accent/12 text-rm-accent-hover",
    dot: "bg-rm-accent",
  },
  ARENA: {
    stroke: "var(--accent-amber)",
    badge: "border-rm-amber/40 bg-rm-amber/12 text-rm-amber-ink",
    dot: "bg-rm-amber",
  },
  FVG: {
    stroke: "var(--accent-jade)",
    badge: "border-rm-jade/40 bg-rm-jade/12 text-rm-jade",
    dot: "bg-rm-jade",
  },
};

function fmtUsd(v: number): string {
  const sign = v < 0 ? "-" : v > 0 ? "+" : "";
  return `${sign}$${Math.abs(v).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function fmtPrice(v: number): string {
  if (!Number.isFinite(v)) return "—";
  if (v >= 1000) return v.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  if (v >= 10) return v.toLocaleString("en-US", { minimumFractionDigits: 3, maximumFractionDigits: 3 });
  return v.toLocaleString("en-US", { minimumFractionDigits: 5, maximumFractionDigits: 5 });
}

export const CrossBotAnalyticsPanel: React.FC<CrossBotAnalyticsPanelProps> = ({
  aatStatus,
  arenaState,
  fvgState,
  lang,
}) => {
  const isFa = lang === "fa";
  const [visibleSources, setVisibleSources] = useState<Record<CrossBotSource, boolean>>({
    AAT: true,
    ARENA: true,
    FVG: true,
  });
  const [sourceFilter, setSourceFilter] = useState<"ALL" | CrossBotSource>("ALL");
  const [statusFilter, setStatusFilter] = useState<"ALL" | "OPEN" | "CLOSED">("ALL");
  const [searchQuery, setSearchQuery] = useState("");
  const [hoverSvgX, setHoverSvgX] = useState<number | null>(null);

  const bundle = useMemo(
    () => buildCrossBotAnalytics({ aatStatus, arenaState, fvgState }),
    [aatStatus, arenaState, fvgState]
  );

  const chartGeom = useMemo(() => {
    const activeSeries = bundle.series.filter((s) => visibleSources[s.source] && s.points.length >= 1);
    if (activeSeries.length === 0) return null;

    let minR = 0;
    let maxR = 0;
    let minTs = Infinity;
    let maxTs = -Infinity;
    let maxLen = 1;
    let validTsCount = 0;

    for (const s of activeSeries) {
      if (s.points.length > maxLen) maxLen = s.points.length;
      for (const p of s.points) {
        if (p.returnPct < minR) minR = p.returnPct;
        if (p.returnPct > maxR) maxR = p.returnPct;
        if (Number.isFinite(p.tsMs) && p.tsMs > 0) {
          validTsCount += 1;
          if (p.tsMs < minTs) minTs = p.tsMs;
          if (p.tsMs > maxTs) maxTs = p.tsMs;
        }
      }
    }

    const useTimeAxis = validTsCount >= 2 && Number.isFinite(minTs) && Number.isFinite(maxTs) && maxTs > minTs;
    const pad = Math.max(0.5, (maxR - minR) * 0.14);
    minR -= pad;
    maxR += pad;
    const span = Math.max(1, maxR - minR);

    const W = 720;
    const H = 216;
    const padL = 12;
    const padR = 64;
    const padT = 16;
    const padB = 26;
    const innerW = W - padL - padR;
    const innerH = H - padT - padB;
    const yOf = (ret: number) => padT + (1 - (ret - minR) / span) * innerH;
    const xOfPoint = (tsMs: number, idx: number, len: number) => {
      if (useTimeAxis && Number.isFinite(tsMs) && tsMs > 0) {
        return padL + ((tsMs - minTs) / (maxTs - minTs)) * innerW;
      }
      if (len <= 1 || maxLen <= 1) return padL + innerW * 0.5;
      return padL + (idx / Math.max(1, maxLen - 1)) * innerW;
    };
    const zeroY = yOf(0);

    const paths = activeSeries.map((s) => {
      const plotted = s.points.map((p, idx) => ({
        x: xOfPoint(p.tsMs, idx, s.points.length),
        y: yOf(p.returnPct),
        tsMs: p.tsMs,
        label: p.label,
        returnPct: p.returnPct,
        equityUsd: p.equityUsd,
      }));
      const d =
        plotted.length >= 2
          ? plotted
              .map((pt, idx) => `${idx === 0 ? "M" : "L"}${pt.x.toFixed(1)},${pt.y.toFixed(1)}`)
              .join(" ")
          : "";
      const last = plotted[plotted.length - 1];
      return {
        source: s.source,
        labelEn: s.labelEn,
        labelFa: s.labelFa,
        d,
        plotted,
        color: SERIES_COLORS[s.source].stroke,
        lastX: last.x,
        lastY: last.y,
        lastRet: last.returnPct,
      };
    });

    const fmtUtcDate = (ms: number) => {
      if (!Number.isFinite(ms) || ms <= 0) return "";
      const d = new Date(ms);
      const spanHours = (maxTs - minTs) / 3_600_000;
      const mon = String(d.getUTCMonth() + 1).padStart(2, "0");
      const day = String(d.getUTCDate()).padStart(2, "0");
      if (spanHours <= 48) {
        const hh = String(d.getUTCHours()).padStart(2, "0");
        const mm = String(d.getUTCMinutes()).padStart(2, "0");
        return `${mon}/${day} ${hh}:${mm}`;
      }
      return `${mon}/${day}`;
    };

    const yTicks = [minR, (minR + maxR) * 0.5, maxR].map((val) => ({
      val,
      y: yOf(val),
    }));

    const xTicks = useTimeAxis
      ? [0, 0.5, 1].map((t) => ({
          x: padL + t * innerW,
          label: fmtUtcDate(minTs + t * (maxTs - minTs)),
        }))
      : [];

    return {
      W,
      H,
      padL,
      padR,
      padT,
      padB,
      innerW,
      innerH,
      minR,
      maxR,
      minTs,
      maxTs,
      useTimeAxis,
      zeroY,
      yTicks,
      xTicks,
      paths,
      fmtUtcDate,
    };
  }, [bundle.series, visibleSources]);

  const hoverInfo = useMemo(() => {
    if (!chartGeom || hoverSvgX === null) return null;
    const clampedX = Math.max(chartGeom.padL, Math.min(chartGeom.W - chartGeom.padR, hoverSvgX));
    const ratio = (clampedX - chartGeom.padL) / Math.max(1, chartGeom.innerW);
    const targetTsMs = chartGeom.useTimeAxis
      ? chartGeom.minTs + ratio * (chartGeom.maxTs - chartGeom.minTs)
      : null;

    const rows = chartGeom.paths
      .map((s) => {
        let nearest = s.plotted[0];
        let bestDist = Infinity;
        for (const pt of s.plotted) {
          const dist = Math.abs(pt.x - clampedX);
          if (dist < bestDist) {
            bestDist = dist;
            nearest = pt;
          }
        }
        return nearest
          ? {
              source: s.source,
              label: isFa ? s.labelFa : s.labelEn,
              color: s.color,
              x: nearest.x,
              y: nearest.y,
              returnPct: nearest.returnPct,
              equityUsd: nearest.equityUsd,
              tsMs: nearest.tsMs,
              ptLabel: nearest.label,
            }
          : null;
      })
      .filter((r): r is NonNullable<typeof r> => r !== null);

    const tsLabel =
      targetTsMs !== null
        ? `${chartGeom.fmtUtcDate(targetTsMs)} UTC`
        : rows[0]?.ptLabel || "";

    return { x: clampedX, tsLabel, rows };
  }, [chartGeom, hoverSvgX, isFa]);

  const filteredJournal = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return bundle.journal.filter((t) => {
      if (sourceFilter !== "ALL" && t.source !== sourceFilter) return false;
      if (statusFilter === "OPEN" && !t.isOpen) return false;
      if (statusFilter === "CLOSED" && t.isOpen) return false;
      if (q) {
        const hay = `${t.symbol} ${t.source} ${t.status} ${t.tags.join(" ")} ${t.note}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [bundle.journal, sourceFilter, statusFilter, searchQuery]);

  const handleExportCsv = () => {
    if (filteredJournal.length === 0) return;
    const csv = formatUnifiedJournalCsv(filteredJournal);
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `unified-bot-journal-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div data-testid="cross-bot-analytics-panel" className="space-y-4">
      {/* 1. Side-by-Side Normalized Equity Curves & KPI Comparison */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4">
        <section className="xl:col-span-7 rounded-lg border border-rm-border bg-rm-surface p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold text-rm-ink flex items-center gap-1.5">
                <TrendingUp className="h-4 w-4 text-rm-accent" />
                {isFa
                  ? "مقایسه منحنی بازدهی ربات‌ها (درصد نرمال‌شده)"
                  : "Side-by-Side Bot Equity Curves (Normalized %)"}
              </h3>
              <p className="text-[11px] text-rm-muted">
                {isFa
                  ? "مقایسه همزمان بازدهی تجمعی ربات AAT، قهرمان آرنا و ربات ۲۴/۷ FVG از نقطه صفر درصد."
                  : "Overlays AAT Bot, Arena Champion, and 24/7 FVG Bot cumulative % return from 0%."}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              {bundle.series.map((s) => {
                const active = visibleSources[s.source];
                const meta = SERIES_COLORS[s.source];
                return (
                  <button
                    key={s.source}
                    type="button"
                    onClick={() =>
                      setVisibleSources((prev) => ({ ...prev, [s.source]: !prev[s.source] }))
                    }
                    className={`inline-flex items-center gap-1.5 rounded border px-2 py-0.5 text-[10.5px] font-mono transition-opacity ${
                      active ? meta.badge : "border-rm-border bg-rm-canvas text-rm-subtle opacity-55"
                    }`}
                  >
                    <span className={`h-2 w-2 rounded-full ${meta.dot}`} />
                    {isFa ? s.labelFa : s.labelEn}
                  </button>
                );
              })}
            </div>
          </div>

          {chartGeom ? (
            <div dir="ltr" className="relative rounded-md border border-rm-border bg-rm-canvas p-2">
              <svg
                viewBox={`0 0 ${chartGeom.W} ${chartGeom.H}`}
                className="w-full h-[216px] cursor-crosshair select-none"
                onMouseMove={(e) => {
                  const rect = e.currentTarget.getBoundingClientRect();
                  if (rect.width <= 0) return;
                  const svgX = ((e.clientX - rect.left) / rect.width) * chartGeom.W;
                  setHoverSvgX(svgX);
                }}
                onMouseLeave={() => setHoverSvgX(null)}
                onTouchMove={(e) => {
                  const touch = e.touches[0];
                  if (!touch) return;
                  const rect = e.currentTarget.getBoundingClientRect();
                  if (rect.width <= 0) return;
                  const svgX = ((touch.clientX - rect.left) / rect.width) * chartGeom.W;
                  setHoverSvgX(svgX);
                }}
                onTouchEnd={() => setHoverSvgX(null)}
              >
                {/* Horizontal gridlines */}
                {chartGeom.yTicks.map((tick, idx) => {
                  const skipLabel = Math.abs(tick.y - chartGeom.zeroY) < 11;
                  return (
                    <g key={idx}>
                      <line
                        x1={chartGeom.padL}
                        x2={chartGeom.W - chartGeom.padR}
                        y1={tick.y}
                        y2={tick.y}
                        stroke="var(--border-hairline)"
                        strokeDasharray="2 4"
                        strokeWidth={1}
                        opacity={0.7}
                      />
                      {!skipLabel && (
                        <text
                          x={chartGeom.W - chartGeom.padR + 6}
                          y={tick.y + 3}
                          fill="var(--text-subtle)"
                          fontSize={9}
                          fontFamily="var(--font-mono)"
                        >
                          {tick.val >= 0 ? "+" : ""}
                          {tick.val.toFixed(1)}%
                        </text>
                      )}
                    </g>
                  );
                })}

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

                {/* 0% baseline */}
                <line
                  x1={chartGeom.padL}
                  x2={chartGeom.W - chartGeom.padR}
                  y1={chartGeom.zeroY}
                  y2={chartGeom.zeroY}
                  stroke="var(--border-strong)"
                  strokeDasharray="4 3"
                  strokeWidth={1}
                />
                <text
                  x={chartGeom.W - chartGeom.padR + 6}
                  y={chartGeom.zeroY + 3}
                  fill="var(--text-muted)"
                  fontSize={9}
                  fontWeight={600}
                  fontFamily="var(--font-mono)"
                >
                  0.0%
                </text>

                {/* X-axis UTC time ticks */}
                {chartGeom.xTicks.map((tick, idx) => (
                  <g key={idx}>
                    <line
                      x1={tick.x}
                      x2={tick.x}
                      y1={chartGeom.padT}
                      y2={chartGeom.H - chartGeom.padB}
                      stroke="var(--border-hairline)"
                      strokeDasharray="2 5"
                      strokeWidth={0.8}
                      opacity={0.45}
                    />
                    <text
                      x={tick.x}
                      y={chartGeom.H - 8}
                      textAnchor={idx === 0 ? "start" : idx === chartGeom.xTicks.length - 1 ? "end" : "middle"}
                      fill="var(--text-subtle)"
                      fontSize={9}
                      fontFamily="var(--font-mono)"
                    >
                      {tick.label}
                    </text>
                  </g>
                ))}

                {/* Equity curves & real endpoints (including single-point series) */}
                {chartGeom.paths.map((p) => (
                  <g key={p.source}>
                    {p.d && (
                      <path
                        d={p.d}
                        fill="none"
                        stroke={p.color}
                        strokeWidth={2}
                        strokeLinejoin="round"
                        strokeLinecap="round"
                      />
                    )}
                    <circle
                      cx={p.lastX}
                      cy={p.lastY}
                      r={p.d ? 3.2 : 4}
                      fill={p.color}
                      stroke="var(--bg-canvas)"
                      strokeWidth={1.2}
                    />
                  </g>
                ))}

                {/* Hover crosshair & highlighted nearest points */}
                {hoverInfo && (
                  <g pointerEvents="none">
                    <line
                      x1={hoverInfo.x}
                      x2={hoverInfo.x}
                      y1={chartGeom.padT}
                      y2={chartGeom.H - chartGeom.padB}
                      stroke="var(--text-muted)"
                      strokeDasharray="3 3"
                      strokeWidth={1}
                    />
                    {hoverInfo.rows.map((r) => (
                      <circle
                        key={r.source}
                        cx={r.x}
                        cy={r.y}
                        r={4.2}
                        fill={r.color}
                        stroke="var(--bg-canvas)"
                        strokeWidth={1.5}
                      />
                    ))}
                  </g>
                )}
              </svg>

              {hoverInfo && hoverInfo.rows.length > 0 && (
                <div
                  className="pointer-events-none absolute top-3 rounded-md border border-rm-border-strong bg-rm-surface/95 px-2.5 py-1.5 text-[10.5px] font-mono tabular-nums shadow-lg backdrop-blur-xs"
                  style={{
                    left:
                      hoverInfo.x > chartGeom.W * 0.58
                        ? undefined
                        : `min(calc(${(hoverInfo.x / chartGeom.W) * 100}% + 12px), calc(100% - 190px))`,
                    right:
                      hoverInfo.x > chartGeom.W * 0.58
                        ? `min(calc(${((chartGeom.W - hoverInfo.x) / chartGeom.W) * 100}% + 12px), calc(100% - 190px))`
                        : undefined,
                  }}
                >
                  {hoverInfo.tsLabel && (
                    <div className="mb-1 border-b border-rm-border/70 pb-0.5 text-[9.5px] text-rm-muted">
                      {hoverInfo.tsLabel}
                    </div>
                  )}
                  <div className="space-y-0.5">
                    {hoverInfo.rows.map((r) => (
                      <div key={r.source} className="flex items-center justify-between gap-3">
                        <span className="inline-flex items-center gap-1.5 text-rm-ink">
                          <span
                            className="h-2 w-2 rounded-full"
                            style={{ backgroundColor: r.color }}
                          />
                          {r.source}
                        </span>
                        <span className={r.returnPct >= 0 ? "text-rm-jade" : "text-rm-crimson"}>
                          {r.returnPct >= 0 ? "+" : ""}
                          {r.returnPct.toFixed(2)}%
                        </span>
                        <span className="text-rm-subtle">
                          ${r.equityUsd.toLocaleString("en-US", { maximumFractionDigits: 0 })}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          ) : (
            <div className="py-12 text-center text-xs text-rm-muted border border-dashed border-rm-border rounded-md">
              {isFa
                ? "هنوز نقطه تاریخی برای رسم منحنی مقایسه‌ای ثبت نشده است."
                : "No recorded equity points yet to render the comparison curve."}
            </div>
          )}

          {/* Side-by-Side KPI Table */}
          <div className="overflow-x-auto">
            <table className="w-full text-[11px] font-mono tabular-nums border-collapse">
              <thead className="border-b border-rm-border text-rm-muted font-sans">
                <tr>
                  <th className="py-1.5 text-start font-medium">{isFa ? "ربات" : "Bot"}</th>
                  <th className="py-1.5 text-end font-medium">Return %</th>
                  <th className="py-1.5 text-end font-medium">Net PnL</th>
                  <th className="py-1.5 text-end font-medium">Win %</th>
                  <th className="py-1.5 text-end font-medium">PF</th>
                  <th className="py-1.5 text-end font-medium">Max DD</th>
                  <th className="py-1.5 text-end font-medium">Closed / Open</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-rm-border/60">
                {bundle.series.map((s) => (
                  <tr key={s.source}>
                    <td className="py-2 font-sans font-semibold text-rm-ink flex items-center gap-1.5">
                      <span className={`h-2 w-2 rounded-full ${SERIES_COLORS[s.source].dot}`} />
                      {isFa ? s.labelFa : s.labelEn}
                    </td>
                    <td dir="ltr" className={`py-2 text-end font-semibold ${s.netReturnPct >= 0 ? "text-rm-jade" : "text-rm-crimson"}`}>
                      {s.netReturnPct >= 0 ? "+" : ""}{s.netReturnPct.toFixed(2)}%
                    </td>
                    <td dir="ltr" className={`py-2 text-end ${s.netPnlUsd >= 0 ? "text-rm-jade" : "text-rm-crimson"}`}>
                      {fmtUsd(s.netPnlUsd)}
                    </td>
                    <td dir="ltr" className="py-2 text-end text-rm-ink">{s.winRatePct.toFixed(1)}%</td>
                    <td dir="ltr" className="py-2 text-end text-rm-body">
                      {s.profitFactor !== null ? `${s.profitFactor.toFixed(2)}x` : "—"}
                    </td>
                    <td dir="ltr" className="py-2 text-end text-rm-crimson-ink">-{s.maxDrawdownPct.toFixed(2)}%</td>
                    <td dir="ltr" className="py-2 text-end text-rm-muted">
                      {s.closedTrades} / {s.openTrades}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        {/* 2. Setup Tag Win-Rate Breakdown */}
        <section
          data-testid="cross-bot-tag-breakdown"
          className="xl:col-span-5 rounded-lg border border-rm-border bg-rm-surface p-4 space-y-3"
        >
          <div>
            <h3 className="text-sm font-semibold text-rm-ink flex items-center gap-1.5">
              <Tag className="h-4 w-4 text-rm-accent" />
              {isFa ? "تحلیل نرخ برد بر اساس برچسب‌های معامله" : "Setup Tag Win-Rate Breakdown"}
            </h3>
            <p className="text-[11px] text-rm-muted">
              {isFa
                ? "عملکرد معاملات FVG را بر اساس برچسب‌هایی که روی ژورنال ثبت کرده‌اید تفکیک می‌کند."
                : "Ranks FVG setup tags from your trade notes by win rate, avg R, and net outcome."}
            </p>
          </div>

          {bundle.tagStats.length === 0 ? (
            <div className="py-10 text-center text-xs text-rm-muted border border-dashed border-rm-border rounded-md">
              {isFa
                ? "هنوز معامله برچسب‌گذاری‌شده‌ای در ژورنال FVG ثبت نشده است."
                : "Log FVG trades and add setup tags in the FVG Bot journal to compare edge by tag."}
            </div>
          ) : (
            <div className="space-y-2.5 max-h-[300px] overflow-y-auto pr-1">
              {bundle.tagStats.map((row) => (
                <div
                  key={row.tag}
                  className="rounded-md border border-rm-border bg-rm-header p-2.5 space-y-1.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] font-mono font-semibold text-rm-ink">
                      {row.tag}
                    </span>
                    <span
                      dir="ltr"
                      className={`text-[11px] font-mono font-semibold tabular-nums ${
                        row.netR >= 0 ? "text-rm-jade" : "text-rm-crimson"
                      }`}
                    >
                      {row.netR >= 0 ? "+" : ""}{row.netR.toFixed(2)}R ({fmtUsd(row.netUsd)})
                    </span>
                  </div>
                  <div className="h-1.5 rounded-full bg-rm-canvas overflow-hidden">
                    <div
                      className={`h-full transition-all ${
                        row.winRatePct >= 50 ? "bg-rm-jade" : "bg-rm-crimson"
                      }`}
                      style={{ width: `${row.closedCount > 0 ? Math.max(4, row.winRatePct) : 0}%` }}
                    />
                  </div>
                  <div dir="ltr" className="flex justify-between text-[10px] font-mono text-rm-muted tabular-nums">
                    <span>
                      WR {row.closedCount > 0 ? `${row.winRatePct.toFixed(1)}%` : "—"} ({row.winsCount}/{row.closedCount} closed)
                    </span>
                    <span>
                      Avg {row.avgR >= 0 ? "+" : ""}{row.avgR.toFixed(2)}R · {row.tradesCount} total
                    </span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>

      {/* 3. Unified Cross-Bot Trade Journal */}
      <section
        data-testid="unified-trade-journal"
        className="rounded-lg border border-rm-border bg-rm-surface p-4 space-y-3"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Activity className="h-4 w-4 text-rm-accent" />
            <h3 className="text-sm font-semibold text-rm-ink">
              {isFa
                ? `ژورنال یکپارچه معاملات تمام ربات‌ها (${filteredJournal.length})`
                : `Unified Cross-Bot Trade Journal (${filteredJournal.length})`}
            </h3>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="h-3.5 w-3.5 text-rm-subtle absolute start-2 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder={isFa ? "جستجوی نماد، برچسب..." : "Search symbol, tag, note..."}
                className="rounded border border-rm-border bg-rm-canvas ps-7 pe-2 py-1 text-[11px] text-rm-ink w-44 sm:w-52"
              />
            </div>

            <div className="flex items-center gap-0.5 rounded border border-rm-border bg-rm-canvas p-0.5 text-[10.5px]">
              {(["ALL", "AAT", "ARENA", "FVG"] as const).map((src) => (
                <button
                  key={src}
                  type="button"
                  onClick={() => setSourceFilter(src)}
                  className={`rounded px-2 py-0.5 font-mono font-medium transition-colors ${
                    sourceFilter === src
                      ? "bg-rm-accent/20 text-rm-accent-hover"
                      : "text-rm-muted hover:text-rm-ink"
                  }`}
                >
                  {src}
                </button>
              ))}
            </div>

            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value as typeof statusFilter)}
              aria-label="Filter trade status"
              className="rounded border border-rm-border bg-rm-canvas px-2 py-1 text-[11px] text-rm-ink"
            >
              <option value="ALL">{isFa ? "همه وضعیت‌ها" : "All Status"}</option>
              <option value="OPEN">{isFa ? "باز" : "Open"}</option>
              <option value="CLOSED">{isFa ? "بسته" : "Closed"}</option>
            </select>

            <button
              type="button"
              disabled={filteredJournal.length === 0}
              onClick={handleExportCsv}
              className="inline-flex items-center gap-1 rounded border border-rm-border bg-rm-header px-2.5 py-1 text-[11px] text-rm-ink hover:border-rm-accent disabled:opacity-40"
            >
              <Download className="h-3 w-3" />
              CSV
            </button>
          </div>
        </div>

        <div className="overflow-x-auto max-h-80 overflow-y-auto">
          <table className="w-full text-[11px] font-mono tabular-nums border-collapse">
            <thead className="sticky top-0 bg-rm-surface border-b border-rm-border text-rm-muted font-sans">
              <tr>
                <th className="py-1.5 text-start font-medium">{isFa ? "ربات" : "Bot"}</th>
                <th className="py-1.5 text-start font-medium">{isFa ? "نماد" : "Symbol"}</th>
                <th className="py-1.5 text-start font-medium">{isFa ? "جهت" : "Side"}</th>
                <th className="py-1.5 text-end font-medium">Entry</th>
                <th className="py-1.5 text-end font-medium">Exit / Mark</th>
                <th className="py-1.5 text-end font-medium">R</th>
                <th className="py-1.5 text-end font-medium">PnL ($)</th>
                <th className="py-1.5 text-start font-medium ps-3">{isFa ? "برچسب و یادداشت" : "Tags & Note"}</th>
                <th className="py-1.5 text-end font-medium">{isFa ? "وضعیت" : "Status"}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-rm-border/50">
              {filteredJournal.length === 0 ? (
                <tr>
                  <td colSpan={9} className="py-8 text-center text-rm-muted font-sans">
                    {isFa
                      ? "معامله‌ای با این فیلترها یافت نشد."
                      : "No trades matched the active cross-bot filters."}
                  </td>
                </tr>
              ) : (
                filteredJournal.map((t) => (
                  <tr key={t.id} className="hover:bg-rm-elevated/40">
                    <td className="py-1.5">
                      <span className={`rounded border px-1.5 py-0.5 text-[9.5px] font-semibold ${SERIES_COLORS[t.source].badge}`}>
                        {t.source}
                      </span>
                    </td>
                    <td className="py-1.5 font-semibold text-rm-ink">{t.symbol}</td>
                    <td className={`py-1.5 font-semibold ${t.side === "LONG" ? "text-rm-jade" : "text-rm-crimson"}`}>
                      {t.side}
                    </td>
                    <td dir="ltr" className="py-1.5 text-end text-rm-ink">{fmtPrice(t.entryPrice)}</td>
                    <td dir="ltr" className="py-1.5 text-end text-rm-body">{fmtPrice(t.exitOrMarkPrice)}</td>
                    <td dir="ltr" className={`py-1.5 text-end font-semibold ${t.realizedR === null ? "text-rm-subtle" : t.realizedR >= 0 ? "text-rm-jade" : "text-rm-crimson"}`}>
                      {t.realizedR !== null ? `${t.realizedR >= 0 ? "+" : ""}${t.realizedR.toFixed(2)}R` : "—"}
                    </td>
                    <td dir="ltr" className={`py-1.5 text-end font-semibold ${t.pnlUsd >= 0 ? "text-rm-jade" : "text-rm-crimson"}`}>
                      {fmtUsd(t.pnlUsd)}
                    </td>
                    <td className="py-1.5 ps-3 font-sans max-w-[240px]">
                      <div className="flex flex-wrap gap-1 items-center">
                        {t.tags.slice(0, 3).map((tag) => (
                          <span
                            key={tag}
                            className="rounded border border-rm-border bg-rm-canvas px-1 py-0 text-[9px] font-mono text-rm-muted"
                          >
                            {tag}
                          </span>
                        ))}
                        {t.note && (
                          <span className="text-[10px] text-rm-body truncate max-w-[160px]" title={t.note}>
                            {t.note}
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="py-1.5 text-end text-rm-muted text-[10px]">{t.status}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
};
