import React, { useMemo, useState } from "react";
import { BarChart3, ChevronDown, ChevronUp } from "lucide-react";
import {
  computePaperJournalAnalytics,
  type JournalAnalyticsTrade,
  type PaperJournalAnalytics,
} from "../quant/paperPerformanceAnalytics";

interface PaperJournalAnalyticsPanelProps {
  trades: JournalAnalyticsTrade[];
  lang: "en" | "fa";
  /** Compact mode fits inside bot sub-journals while keeping full metrics & charts */
  compact?: boolean;
  /** Optional test ID prefix */
  testIdPrefix?: string;
}

type SideFilter = "ALL" | "LONG" | "SHORT";
type ChartTab = "equity" | "winrate" | "distribution";

function fmtSignedR(v: number): string {
  return `${v > 0 ? "+" : ""}${v.toFixed(2)}R`;
}

function fmtSignedUsd(v: number): string {
  const abs = Math.abs(v).toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  return `${v > 0 ? "+" : v < 0 ? "-" : ""}$${abs}`;
}

function fmtRatio(v: number | null, suffix: string = ""): string {
  if (v === null) return `∞${suffix}`;
  return `${v.toFixed(2)}${suffix}`;
}

function WinLossDonut({
  analytics,
  lang,
}: {
  analytics: PaperJournalAnalytics;
  lang: "en" | "fa";
}) {
  const isFa = lang === "fa";
  const total = analytics.closedCount;
  const radius = 44;
  const strokeWidth = 11;
  const circumference = 2 * Math.PI * radius;

  const winFrac = total > 0 ? analytics.winsCount / total : 0;
  const lossFrac = total > 0 ? analytics.lossesCount / total : 0;
  const flatFrac = total > 0 ? analytics.breakevenCount / total : 0;

  const winLen = winFrac * circumference;
  const lossLen = lossFrac * circumference;
  const flatLen = flatFrac * circumference;

  const ratioLabel =
    analytics.winLossCountRatio === null
      ? `${analytics.winsCount}:0`
      : `${analytics.winLossCountRatio.toFixed(2)}:1`;

  return (
    <div className="flex items-center gap-4">
      <div className="relative h-28 w-28 shrink-0" dir="ltr">
        <svg viewBox="0 0 112 112" className="h-full w-full -rotate-90" role="img" aria-label={`Win rate ${analytics.winRatePct}%`}>
          <circle
            cx="56"
            cy="56"
            r={radius}
            fill="none"
            stroke="var(--border-hairline)"
            strokeWidth={strokeWidth}
          />
          {total > 0 && winLen > 0 && (
            <circle
              cx="56"
              cy="56"
              r={radius}
              fill="none"
              stroke="var(--accent-jade)"
              strokeWidth={strokeWidth}
              strokeDasharray={`${winLen} ${circumference}`}
              strokeDashoffset={0}
              strokeLinecap="butt"
            />
          )}
          {total > 0 && lossLen > 0 && (
            <circle
              cx="56"
              cy="56"
              r={radius}
              fill="none"
              stroke="var(--accent-crimson)"
              strokeWidth={strokeWidth}
              strokeDasharray={`${lossLen} ${circumference}`}
              strokeDashoffset={-winLen}
              strokeLinecap="butt"
            />
          )}
          {total > 0 && flatLen > 0 && (
            <circle
              cx="56"
              cy="56"
              r={radius}
              fill="none"
              stroke="var(--text-subtle)"
              strokeWidth={strokeWidth}
              strokeDasharray={`${flatLen} ${circumference}`}
              strokeDashoffset={-(winLen + lossLen)}
              strokeLinecap="butt"
            />
          )}
        </svg>
        <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center text-center">
          <span className="font-mono text-base font-bold tabular-nums text-rm-ink leading-none">
            {analytics.winRatePct.toFixed(1)}%
          </span>
          <span className="mt-1 font-mono text-[10px] tabular-nums text-rm-muted">
            W/L {ratioLabel}
          </span>
        </div>
      </div>

      <div className="min-w-0 flex-1 space-y-2 text-[11px]">
        <div className="flex items-center justify-between gap-2">
          <span className="text-rm-jade-ink font-medium">{isFa ? "برد (Win)" : "Wins"}</span>
          <span dir="ltr" className="font-mono tabular-nums text-rm-ink">
            {analytics.winsCount}{" "}
            <span className="text-rm-subtle">({analytics.winRatePct.toFixed(1)}%)</span>
          </span>
        </div>
        <div className="flex items-center justify-between gap-2">
          <span className="text-rm-crimson-ink font-medium">{isFa ? "باخت (Loss)" : "Losses"}</span>
          <span dir="ltr" className="font-mono tabular-nums text-rm-ink">
            {analytics.lossesCount}{" "}
            <span className="text-rm-subtle">({analytics.lossRatePct.toFixed(1)}%)</span>
          </span>
        </div>
        <div className="flex items-center justify-between gap-2">
          <span className="text-rm-muted font-medium">{isFa ? "سربه‌سر (BE)" : "Breakeven"}</span>
          <span dir="ltr" className="font-mono tabular-nums text-rm-muted">
            {analytics.breakevenCount}{" "}
            <span className="text-rm-subtle">({analytics.breakevenRatePct.toFixed(1)}%)</span>
          </span>
        </div>
        <div className="pt-1.5 border-t border-rm-border/70 flex items-center justify-between gap-2 text-[10.5px]">
          <span className="text-rm-subtle">{isFa ? "روند فعلی" : "Streak"}</span>
          <span
            dir="ltr"
            className={`font-mono font-semibold tabular-nums ${
              analytics.currentStreakType === "WIN"
                ? "text-rm-jade"
                : analytics.currentStreakType === "LOSS"
                  ? "text-rm-crimson"
                  : "text-rm-muted"
            }`}
          >
            {analytics.currentStreakType === "NONE"
              ? "—"
              : `${analytics.currentStreakType === "WIN" ? "W" : analytics.currentStreakType === "LOSS" ? "L" : "BE"}${analytics.currentStreakCount}`}
            <span className="text-rm-subtle font-normal">
              {" "}
              (Max W{analytics.maxWinStreak}/L{analytics.maxLossStreak})
            </span>
          </span>
        </div>
      </div>
    </div>
  );
}

function RatioBarRow({
  label,
  wins,
  losses,
  closed,
  winRatePct,
  netR,
}: {
  label: string;
  wins: number;
  losses: number;
  closed: number;
  winRatePct: number;
  netR: number;
}) {
  const winW = closed > 0 ? (wins / closed) * 100 : 0;
  const lossW = closed > 0 ? (losses / closed) * 100 : 0;

  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between gap-2 text-[10.5px]">
        <span className="font-medium text-rm-body truncate">{label}</span>
        <span dir="ltr" className="font-mono tabular-nums text-rm-muted shrink-0">
          <span className="text-rm-jade-ink">{wins}W</span>
          <span className="text-rm-subtle mx-1">/</span>
          <span className="text-rm-crimson-ink">{losses}L</span>
          <span className="text-rm-subtle mx-1">·</span>
          <span>{winRatePct.toFixed(0)}%</span>
          <span className="text-rm-subtle mx-1">·</span>
          <span className={netR >= 0 ? "text-rm-jade" : "text-rm-crimson"}>
            {fmtSignedR(netR)}
          </span>
        </span>
      </div>
      <div className="h-1.5 w-full overflow-hidden rounded-full bg-rm-elevated flex" dir="ltr">
        {winW > 0 && (
          <div
            className="h-full"
            style={{ width: `${winW}%`, backgroundColor: "var(--accent-jade)" }}
          />
        )}
        {lossW > 0 && (
          <div
            className="h-full"
            style={{ width: `${lossW}%`, backgroundColor: "var(--accent-crimson)" }}
          />
        )}
      </div>
    </div>
  );
}

function EquityAndDrawdownChart({
  analytics,
  lang,
}: {
  analytics: PaperJournalAnalytics;
  lang: "en" | "fa";
}) {
  const isFa = lang === "fa";
  const points = analytics.equityCurve;
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  const width = 420;
  const height = 148;
  const padL = 36;
  const padR = 12;
  const padT = 12;
  const padB = 22;
  const innerW = width - padL - padR;
  const innerH = height - padT - padB;

  const vals = points.flatMap((p) => [p.cumR, p.drawdownR, 0]);
  const rawMin = Math.min(...vals);
  const rawMax = Math.max(...vals);
  const span = Math.max(0.5, rawMax - rawMin);
  const minY = rawMin - span * 0.1;
  const maxY = rawMax + span * 0.1;

  const mapX = (i: number) =>
    points.length <= 1 ? padL + innerW / 2 : padL + (i / (points.length - 1)) * innerW;
  const mapY = (v: number) => padT + ((maxY - v) / (maxY - minY)) * innerH;

  const zeroY = mapY(0);
  const linePath = points
    .map((p, i) => `${i === 0 ? "M" : "L"} ${mapX(i).toFixed(1)} ${mapY(p.cumR).toFixed(1)}`)
    .join(" ");

  const areaPath =
    points.length > 1
      ? `${linePath} L ${mapX(points.length - 1).toFixed(1)} ${zeroY.toFixed(1)} L ${mapX(0).toFixed(1)} ${zeroY.toFixed(1)} Z`
      : "";

  const ddPath =
    points.length > 1
      ? `M ${mapX(0).toFixed(1)} ${zeroY.toFixed(1)} ` +
        points
          .map((p, i) => `L ${mapX(i).toFixed(1)} ${mapY(p.drawdownR).toFixed(1)}`)
          .join(" ") +
        ` L ${mapX(points.length - 1).toFixed(1)} ${zeroY.toFixed(1)} Z`
      : "";

  const activePoint =
    hoverIdx !== null && points[hoverIdx] ? points[hoverIdx] : points[points.length - 1];
  const lineColor = analytics.netR >= 0 ? "var(--accent-jade)" : "var(--accent-crimson)";

  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap items-center justify-between gap-2 text-[10.5px]">
        <span className="text-rm-muted">
          {activePoint && activePoint.idx > 0 ? (
            <span dir="ltr" className="font-mono tabular-nums">
              #{activePoint.idx} {activePoint.symbol} {activePoint.side}{" "}
              <strong className={activePoint.r >= 0 ? "text-rm-jade" : "text-rm-crimson"}>
                {fmtSignedR(activePoint.r)}
              </strong>{" "}
              <span className="text-rm-subtle">·</span> Cum{" "}
              <strong className={activePoint.cumR >= 0 ? "text-rm-jade-ink" : "text-rm-crimson-ink"}>
                {fmtSignedR(activePoint.cumR)}
              </strong>
              {activePoint.drawdownR < 0 && (
                <>
                  {" "}
                  <span className="text-rm-subtle">·</span> DD{" "}
                  <span className="text-rm-crimson-ink">{activePoint.drawdownR.toFixed(2)}R</span>
                </>
              )}
            </span>
          ) : isFa ? (
            "منحنی بازده تجمعی (R) و افت سرمایه"
          ) : (
            "Cumulative R-curve & drawdown underwater shading"
          )}
        </span>
        <span dir="ltr" className="font-mono text-[10px] tabular-nums text-rm-subtle">
          Max DD -{analytics.maxDrawdownR.toFixed(2)}R
        </span>
      </div>

      <div className="w-full overflow-hidden" dir="ltr">
        <svg
          viewBox={`0 0 ${width} ${height}`}
          className="h-36 w-full select-none"
          onMouseLeave={() => setHoverIdx(null)}
          role="img"
          aria-label="Cumulative R equity and drawdown curve"
        >
          {/* Horizontal reference lines */}
          {[maxY, 0, minY].map((tick, idx) => {
            const y = mapY(tick);
            const isZero = idx === 1;
            return (
              <g key={idx}>
                <line
                  x1={padL}
                  x2={width - padR}
                  y1={y}
                  y2={y}
                  stroke={isZero ? "var(--border-strong)" : "var(--border-hairline)"}
                  strokeDasharray={isZero ? "3 3" : "2 4"}
                  strokeWidth={1}
                />
                <text
                  x={padL - 5}
                  y={y + 3}
                  textAnchor="end"
                  fontSize="9"
                  fill="var(--text-subtle)"
                  className="font-mono"
                >
                  {tick > 0 ? `+${tick.toFixed(1)}` : tick.toFixed(1)}R
                </text>
              </g>
            );
          })}

          {/* Underwater Drawdown Area */}
          {ddPath && <path d={ddPath} fill="var(--accent-crimson)" fillOpacity={0.14} />}

          {/* Equity Fill & Curve */}
          {areaPath && <path d={areaPath} fill={lineColor} fillOpacity={0.12} />}
          {points.length > 1 && (
            <path
              d={linePath}
              fill="none"
              stroke={lineColor}
              strokeWidth={2}
              strokeLinejoin="round"
              strokeLinecap="round"
            />
          )}

          {/* Interactive Data Nodes */}
          {points.map((p, i) => {
            const cx = mapX(i);
            const cy = mapY(p.cumR);
            const isHovered = hoverIdx === i;
            return (
              <g key={i}>
                {isHovered && (
                  <line
                    x1={cx}
                    x2={cx}
                    y1={padT}
                    y2={height - padB}
                    stroke="var(--border-strong)"
                    strokeWidth={1}
                    strokeDasharray="2 2"
                  />
                )}
                {i > 0 && (
                  <circle
                    cx={cx}
                    cy={cy}
                    r={isHovered ? 4 : points.length <= 24 ? 2.4 : 1.6}
                    fill={p.r >= 0 ? "var(--accent-jade)" : "var(--accent-crimson)"}
                    stroke="var(--bg-surface)"
                    strokeWidth={1}
                  />
                )}
                {/* Invisible hit target */}
                <rect
                  x={cx - Math.max(6, innerW / Math.max(points.length, 1) / 2)}
                  y={padT}
                  width={Math.max(12, innerW / Math.max(points.length, 1))}
                  height={innerH}
                  fill="transparent"
                  onMouseEnter={() => setHoverIdx(i)}
                  onClick={() => setHoverIdx(i)}
                />
              </g>
            );
          })}

          {/* X-axis start/end labels */}
          <text x={padL} y={height - 5} fontSize="9" fill="var(--text-subtle)" className="font-mono">
            Start
          </text>
          <text
            x={width - padR}
            y={height - 5}
            textAnchor="end"
            fontSize="9"
            fill="var(--text-subtle)"
            className="font-mono"
          >
            Trade #{points.length - 1}
          </text>
        </svg>
      </div>
    </div>
  );
}

function WinRateTrendChart({
  analytics,
  lang,
}: {
  analytics: PaperJournalAnalytics;
  lang: "en" | "fa";
}) {
  const isFa = lang === "fa";
  const series = analytics.rollingWinRate;
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  const width = 420;
  const height = 148;
  const padL = 36;
  const padR = 12;
  const padT = 12;
  const padB = 22;
  const innerW = width - padL - padR;
  const innerH = height - padT - padB;

  const mapX = (i: number) =>
    series.length <= 1 ? padL + innerW / 2 : padL + (i / (series.length - 1)) * innerW;
  const mapY = (pct: number) => padT + ((100 - Math.max(0, Math.min(100, pct))) / 100) * innerH;

  const cumPath = series
    .map((p, i) => `${i === 0 ? "M" : "L"} ${mapX(i).toFixed(1)} ${mapY(p.cumWinRatePct).toFixed(1)}`)
    .join(" ");

  const rollPath = series
    .map(
      (p, i) => `${i === 0 ? "M" : "L"} ${mapX(i).toFixed(1)} ${mapY(p.rollingWinRatePct).toFixed(1)}`
    )
    .join(" ");

  const active = hoverIdx !== null && series[hoverIdx] ? series[hoverIdx] : series[series.length - 1];

  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap items-center justify-between gap-2 text-[10.5px]">
        <span className="text-rm-muted">
          {active ? (
            <span dir="ltr" className="font-mono tabular-nums">
              #{active.idx} {active.symbol} ·{" "}
              <strong className="text-rm-jade-ink">Cum {active.cumWinRatePct.toFixed(1)}%</strong> ·{" "}
              <strong className="text-rm-accent-hover">
                Rolling({active.windowSize}) {active.rollingWinRatePct.toFixed(1)}%
              </strong>
            </span>
          ) : isFa ? (
            "روند درصد برد تجمعی و متحرک"
          ) : (
            "Cumulative vs rolling win-rate trajectory"
          )}
        </span>
        <span dir="ltr" className="font-mono text-[10px] text-rm-subtle">
          — Cum · --- Roll 10
        </span>
      </div>

      <div className="w-full overflow-hidden" dir="ltr">
        <svg
          viewBox={`0 0 ${width} ${height}`}
          className="h-36 w-full select-none"
          onMouseLeave={() => setHoverIdx(null)}
          role="img"
          aria-label="Win rate trend chart"
        >
          {[100, 50, 0].map((pct) => {
            const y = mapY(pct);
            return (
              <g key={pct}>
                <line
                  x1={padL}
                  x2={width - padR}
                  y1={y}
                  y2={y}
                  stroke={pct === 50 ? "var(--border-strong)" : "var(--border-hairline)"}
                  strokeDasharray={pct === 50 ? "4 3" : "2 4"}
                  strokeWidth={1}
                />
                <text
                  x={padL - 5}
                  y={y + 3}
                  textAnchor="end"
                  fontSize="9"
                  fill="var(--text-subtle)"
                  className="font-mono"
                >
                  {pct}%
                </text>
              </g>
            );
          })}

          {series.length > 1 && (
            <>
              <path
                d={rollPath}
                fill="none"
                stroke="var(--accent-primary)"
                strokeWidth={1.6}
                strokeDasharray="4 3"
              />
              <path
                d={cumPath}
                fill="none"
                stroke="var(--accent-jade)"
                strokeWidth={2}
                strokeLinejoin="round"
              />
            </>
          )}

          {series.map((p, i) => {
            const cx = mapX(i);
            const cy = mapY(p.cumWinRatePct);
            const isHovered = hoverIdx === i;
            return (
              <g key={p.tradeId}>
                {isHovered && (
                  <line
                    x1={cx}
                    x2={cx}
                    y1={padT}
                    y2={height - padB}
                    stroke="var(--border-strong)"
                    strokeWidth={1}
                    strokeDasharray="2 2"
                  />
                )}
                <circle
                  cx={cx}
                  cy={cy}
                  r={isHovered ? 3.8 : series.length <= 24 ? 2.2 : 1.5}
                  fill={p.isWin ? "var(--accent-jade)" : "var(--accent-crimson)"}
                  stroke="var(--bg-surface)"
                  strokeWidth={1}
                />
                <rect
                  x={cx - Math.max(6, innerW / Math.max(series.length, 1) / 2)}
                  y={padT}
                  width={Math.max(12, innerW / Math.max(series.length, 1))}
                  height={innerH}
                  fill="transparent"
                  onMouseEnter={() => setHoverIdx(i)}
                  onClick={() => setHoverIdx(i)}
                />
              </g>
            );
          })}

          <text x={padL} y={height - 5} fontSize="9" fill="var(--text-subtle)" className="font-mono">
            #1
          </text>
          <text
            x={width - padR}
            y={height - 5}
            textAnchor="end"
            fontSize="9"
            fill="var(--text-subtle)"
            className="font-mono"
          >
            #{series.length}
          </text>
        </svg>
      </div>
    </div>
  );
}

function RDistributionChart({
  analytics,
  lang,
}: {
  analytics: PaperJournalAnalytics;
  lang: "en" | "fa";
}) {
  const isFa = lang === "fa";
  const buckets = analytics.rDistribution;
  const maxCount = Math.max(1, ...buckets.map((b) => b.count));

  const width = 420;
  const height = 148;
  const padL = 16;
  const padR = 16;
  const padT = 20;
  const padB = 26;
  const innerW = width - padL - padR;
  const innerH = height - padT - padB;
  const slotW = innerW / buckets.length;
  const barW = Math.min(44, slotW * 0.62);

  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap items-center justify-between gap-2 text-[10.5px]">
        <span className="text-rm-muted">
          {isFa ? "توزیع بازده معاملات برحسب ضریب R" : "Closed trade R-multiple outcome distribution"}
        </span>
        <span dir="ltr" className="font-mono text-[10px] tabular-nums text-rm-subtle">
          Best {fmtSignedR(analytics.bestTradeR)} · Worst {fmtSignedR(analytics.worstTradeR)}
        </span>
      </div>

      <div className="w-full overflow-hidden" dir="ltr">
        <svg viewBox={`0 0 ${width} ${height}`} className="h-36 w-full select-none" role="img" aria-label="R multiple distribution bar chart">
          <line
            x1={padL}
            x2={width - padR}
            y1={height - padB}
            y2={height - padB}
            stroke="var(--border-hairline)"
            strokeWidth={1}
          />
          {buckets.map((b, i) => {
            const xCenter = padL + slotW * i + slotW / 2;
            const barH = b.count > 0 ? Math.max(4, (b.count / maxCount) * innerH) : 0;
            const y = height - padB - barH;
            const fill =
              b.polarity === "win"
                ? "var(--accent-jade)"
                : b.polarity === "loss"
                  ? "var(--accent-crimson)"
                  : "var(--text-subtle)";

            return (
              <g key={b.id}>
                <rect
                  x={xCenter - barW / 2}
                  y={y}
                  width={barW}
                  height={barH}
                  rx={3}
                  fill={fill}
                  fillOpacity={b.count > 0 ? 0.85 : 0.18}
                />
                <text
                  x={xCenter}
                  y={Math.max(12, y - 5)}
                  textAnchor="middle"
                  fontSize="10"
                  fontWeight={b.count > 0 ? "600" : "400"}
                  fill={b.count > 0 ? "var(--text-primary)" : "var(--text-subtle)"}
                  className="font-mono"
                >
                  {b.count}
                </text>
                <text
                  x={xCenter}
                  y={height - 8}
                  textAnchor="middle"
                  fontSize="9"
                  fill="var(--text-muted)"
                  className="font-mono"
                >
                  {b.label}
                </text>
              </g>
            );
          })}
        </svg>
      </div>
    </div>
  );
}

export const PaperJournalAnalyticsPanel: React.FC<PaperJournalAnalyticsPanelProps> = ({
  trades,
  lang,
  compact = false,
  testIdPrefix = "paper-analytics",
}) => {
  const isFa = lang === "fa";
  const [sideFilter, setSideFilter] = useState<SideFilter>("ALL");
  const [chartTab, setChartTab] = useState<ChartTab>("equity");
  const [expanded, setExpanded] = useState<boolean>(true);

  const filteredTrades = useMemo(() => {
    if (sideFilter === "ALL") return trades;
    return trades.filter((t) => t.side === sideFilter);
  }, [trades, sideFilter]);

  const analytics = useMemo(
    () => computePaperJournalAnalytics(filteredTrades),
    [filteredTrades]
  );

  // Full unfiltered side counts for directional comparison
  const fullAnalytics = useMemo(() => computePaperJournalAnalytics(trades), [trades]);

  if (trades.length === 0) {
    return null;
  }

  return (
    <div
      data-testid={`${testIdPrefix}-panel`}
      className="rounded-lg border border-rm-border bg-rm-surface overflow-hidden"
    >
      {/* Top Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 border-b border-rm-border bg-rm-header/50">
        <div className="flex items-center gap-2 min-w-0">
          <BarChart3 className="h-3.5 w-3.5 text-rm-accent shrink-0" />
          <span className="text-xs font-semibold text-rm-ink truncate">
            {isFa
              ? "تحلیل عملکرد پیشرفته و نمودار نسبت برد/باخت"
              : "Performance Metrics & Win/Loss Ratio Charts"}
          </span>
          <span dir="ltr" className="hidden sm:inline text-[10.5px] font-mono tabular-nums text-rm-subtle">
            · {analytics.closedCount} {isFa ? "بسته" : "closed"} · {analytics.openCount}{" "}
            {isFa ? "باز" : "open"}
          </span>
        </div>

        <div className="flex items-center gap-2">
          {/* Interactive Side Filter */}
          <div
            role="group"
            aria-label={isFa ? "فیلتر جهت معامله" : "Filter by side"}
            className="inline-flex items-center rounded-md border border-rm-border bg-rm-canvas p-0.5 text-[10.5px]"
          >
            {(["ALL", "LONG", "SHORT"] as const).map((s) => {
              const active = sideFilter === s;
              const label =
                s === "ALL"
                  ? isFa
                    ? "همه"
                    : "All"
                  : s === "LONG"
                    ? isFa
                      ? "خرید"
                      : "Long"
                    : isFa
                      ? "فروش"
                      : "Short";
              return (
                <button
                  key={s}
                  type="button"
                  data-testid={`${testIdPrefix}-side-${s.toLowerCase()}`}
                  onClick={() => setSideFilter(s)}
                  className={`rounded px-2 py-0.5 font-medium whitespace-nowrap transition-colors ${
                    active
                      ? "bg-rm-accent text-rm-accent-contrast"
                      : "text-rm-muted hover:text-rm-ink"
                  }`}
                >
                  {label}
                </button>
              );
            })}
          </div>

          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            aria-expanded={expanded}
            className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10.5px] text-rm-muted hover:text-rm-ink"
          >
            {expanded ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
          </button>
        </div>
      </div>

      {expanded && (
        <div className="divide-y divide-rm-border">
          {analytics.closedCount === 0 ? (
            <div className="px-3 py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs text-rm-muted">
              <span>
                {isFa
                  ? "هنوز معامله بسته‌شده‌ای در این فیلتر ثبت نشده است. به‌محض بسته شدن اولین پوزیشن کاغذی، ضریب سود، امید ریاضی و نمودارهای نسبت برد/باخت محاسبه می‌شوند."
                  : "No closed trades in this filter yet. Profit Factor, Expectancy, Equity Curve, and Win/Loss ratio charts populate automatically once the first paper position closes."}
              </span>
              {analytics.openCount > 0 && (
                <span dir="ltr" className="font-mono tabular-nums text-[11px] text-rm-accent-hover whitespace-nowrap shrink-0">
                  {analytics.openCount} Open · Unrealized {fmtSignedR(analytics.unrealizedR)}
                </span>
              )}
            </div>
          ) : (
            <>
              {/* Row 1: Advanced Quantitative KPI Strip (single elevation, hairline divided) */}
              <div
                data-testid={`${testIdPrefix}-kpi-strip`}
                className="grid grid-cols-2 lg:grid-cols-4 divide-y lg:divide-y-0 divide-x divide-rm-border"
              >
                {/* KPI 1: Profit Factor */}
                <div className={compact ? "px-3 py-2 space-y-0.5" : "px-3.5 py-2.5 space-y-0.5"}>
                  <div className="text-[10.5px] text-rm-muted">
                    {isFa ? "ضریب سود (Profit Factor)" : "Profit Factor"}
                  </div>
                  <div
                    dir="ltr"
                    data-testid={`${testIdPrefix}-profit-factor`}
                    className={`font-mono text-base font-bold tabular-nums ${
                      analytics.profitFactor === null || analytics.profitFactor >= 1.5
                        ? "text-rm-jade"
                        : analytics.profitFactor >= 1.0
                          ? "text-rm-amber-ink"
                          : "text-rm-crimson"
                    }`}
                  >
                    {fmtRatio(analytics.profitFactor, "x")}
                  </div>
                  <div dir="ltr" className="font-mono text-[10px] tabular-nums text-rm-subtle">
                    +{analytics.grossWinR.toFixed(2)}R / -{analytics.grossLossR.toFixed(2)}R
                  </div>
                </div>

                {/* KPI 2: Expectancy & Payoff Ratio */}
                <div className={compact ? "px-3 py-2 space-y-0.5" : "px-3.5 py-2.5 space-y-0.5"}>
                  <div className="text-[10.5px] text-rm-muted">
                    {isFa ? "امید ریاضی / نسبت سود به زیان" : "Expectancy & Payoff"}
                  </div>
                  <div
                    dir="ltr"
                    data-testid={`${testIdPrefix}-expectancy`}
                    className={`font-mono text-base font-bold tabular-nums ${
                      analytics.expectancyR >= 0 ? "text-rm-jade" : "text-rm-crimson"
                    }`}
                  >
                    {fmtSignedR(analytics.expectancyR)}
                    <span className="text-[11px] font-normal text-rm-muted ml-1.5">
                      ({fmtSignedUsd(analytics.expectancyUsd)})
                    </span>
                  </div>
                  <div dir="ltr" className="font-mono text-[10px] tabular-nums text-rm-subtle">
                    Payoff {fmtRatio(analytics.payoffRatio, ":1")}
                  </div>
                </div>

                {/* KPI 3: Avg Win vs Avg Loss */}
                <div className={compact ? "px-3 py-2 space-y-0.5" : "px-3.5 py-2.5 space-y-0.5"}>
                  <div className="text-[10.5px] text-rm-muted">
                    {isFa ? "میانگین برد / میانگین باخت" : "Avg Win / Avg Loss"}
                  </div>
                  <div dir="ltr" className="font-mono text-base font-bold tabular-nums">
                    <span className="text-rm-jade-ink">+{analytics.avgWinR.toFixed(2)}R</span>
                    <span className="text-rm-subtle mx-1">/</span>
                    <span className="text-rm-crimson-ink">{analytics.avgLossR.toFixed(2)}R</span>
                  </div>
                  <div dir="ltr" className="font-mono text-[10px] tabular-nums text-rm-subtle">
                    Best {fmtSignedR(analytics.bestTradeR)} · Worst {fmtSignedR(analytics.worstTradeR)}
                  </div>
                </div>

                {/* KPI 4: Max Drawdown & Risk-Adjusted Quality */}
                <div className={compact ? "px-3 py-2 space-y-0.5" : "px-3.5 py-2.5 space-y-0.5"}>
                  <div className="text-[10.5px] text-rm-muted">
                    {isFa ? "حداکثر افت سرمایه و SQN" : "Max Drawdown & SQN"}
                  </div>
                  <div dir="ltr" className="font-mono text-base font-bold tabular-nums text-rm-crimson-ink">
                    -{analytics.maxDrawdownR.toFixed(2)}R
                    <span className="text-[11px] font-normal text-rm-subtle ml-1.5">
                      (-${analytics.maxDrawdownUsd.toFixed(0)})
                    </span>
                  </div>
                  <div dir="ltr" className="font-mono text-[10px] tabular-nums text-rm-subtle">
                    Rec {fmtRatio(analytics.recoveryFactor, "x")} · SQN {analytics.sqn.toFixed(2)} · Sortino{" "}
                    {analytics.tradeSortino.toFixed(2)}
                  </div>
                </div>
              </div>

              {/* Row 2: Two-Column Visual Charts (Win/Loss Ratio Donut + Directional Breakdown | Interactive Performance Curve) */}
              <div className="grid grid-cols-1 lg:grid-cols-12 divide-y lg:divide-y-0 lg:divide-x divide-rm-border">
                {/* Left Column: Win/Loss Ratio Donut + Long/Short & Symbol Ratio Bars */}
                <div className="lg:col-span-5 p-3 space-y-3">
                  <WinLossDonut analytics={analytics} lang={lang} />

                  {/* Long vs Short Win/Loss Ratio Comparison */}
                  <div className="pt-2.5 border-t border-rm-border/70 space-y-2">
                    <div className="text-[10.5px] font-medium text-rm-muted">
                      {isFa ? "تفکیک نسبت برد/باخت خرید و فروش" : "Long vs. Short Win/Loss Ratio"}
                    </div>
                    <RatioBarRow
                      label={isFa ? "خرید (LONG)" : "LONG"}
                      wins={fullAnalytics.longStats.winsCount}
                      losses={fullAnalytics.longStats.lossesCount}
                      closed={fullAnalytics.longStats.closedCount}
                      winRatePct={fullAnalytics.longStats.winRatePct}
                      netR={fullAnalytics.longStats.netR}
                    />
                    <RatioBarRow
                      label={isFa ? "فروش (SHORT)" : "SHORT"}
                      wins={fullAnalytics.shortStats.winsCount}
                      losses={fullAnalytics.shortStats.lossesCount}
                      closed={fullAnalytics.shortStats.closedCount}
                      winRatePct={fullAnalytics.shortStats.winRatePct}
                      netR={fullAnalytics.shortStats.netR}
                    />
                  </div>

                  {/* Per-Symbol Win/Loss Breakdown (when >= 2 symbols exist) */}
                  {analytics.bySymbol.length >= 2 && (
                    <div className="pt-2.5 border-t border-rm-border/70 space-y-2">
                      <div className="text-[10.5px] font-medium text-rm-muted">
                        {isFa ? "نسبت برد/باخت به تفکیک نماد" : "Win/Loss by Symbol"}
                      </div>
                      {analytics.bySymbol.slice(0, 4).map((row) => (
                        <RatioBarRow
                          key={row.symbol}
                          label={row.symbol}
                          wins={row.winsCount}
                          losses={row.lossesCount}
                          closed={row.closedCount}
                          winRatePct={row.winRatePct}
                          netR={row.netR}
                        />
                      ))}
                    </div>
                  )}
                </div>

                {/* Right Column: Interactive Equity / Win-Rate Trend / R-Distribution Chart */}
                <div className="lg:col-span-7 p-3 space-y-2.5 flex flex-col justify-between">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div
                      role="tablist"
                      aria-label={isFa ? "نوع نمودار عملکرد" : "Performance chart view"}
                      className="inline-flex items-center rounded-md border border-rm-border bg-rm-canvas p-0.5 text-[10.5px]"
                    >
                      {(
                        [
                          { id: "equity", fa: "منحنی بازده و افت", en: "Equity & DD" },
                          { id: "winrate", fa: "روند درصد برد", en: "Win-Rate Trend" },
                          { id: "distribution", fa: "توزیع R", en: "R-Distribution" },
                        ] as const
                      ).map((t) => {
                        const active = chartTab === t.id;
                        return (
                          <button
                            key={t.id}
                            type="button"
                            role="tab"
                            aria-selected={active}
                            data-testid={`${testIdPrefix}-chart-${t.id}`}
                            onClick={() => setChartTab(t.id)}
                            className={`rounded px-2 py-0.5 font-medium whitespace-nowrap transition-colors ${
                              active
                                ? "bg-rm-accent text-rm-accent-contrast"
                                : "text-rm-muted hover:text-rm-ink"
                            }`}
                          >
                            {isFa ? t.fa : t.en}
                          </button>
                        );
                      })}
                    </div>

                    <div dir="ltr" className="font-mono text-[10.5px] tabular-nums text-rm-muted">
                      Net{" "}
                      <strong className={analytics.netR >= 0 ? "text-rm-jade" : "text-rm-crimson"}>
                        {fmtSignedR(analytics.netR)} ({fmtSignedUsd(analytics.netUsd)})
                      </strong>
                    </div>
                  </div>

                  {chartTab === "equity" && (
                    <EquityAndDrawdownChart analytics={analytics} lang={lang} />
                  )}
                  {chartTab === "winrate" && (
                    <WinRateTrendChart analytics={analytics} lang={lang} />
                  )}
                  {chartTab === "distribution" && (
                    <RDistributionChart analytics={analytics} lang={lang} />
                  )}
                </div>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
};
