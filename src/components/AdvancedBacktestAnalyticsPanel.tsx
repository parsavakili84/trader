import React, { useMemo, useState } from "react";
import {
  Activity,
  AlertTriangle,
  BarChart2,
  CheckCircle2,
  Flame,
  ShieldCheck,
  TrendingUp,
} from "lucide-react";
import type { PaperTrade } from "../quant/paperAndRisk";
import type { HorizonOutcomeRow } from "../quant/types";
import {
  computeDeflatedSharpeRatio,
  computeRiskXRay,
  computeSlippageStressCurve,
  runBootstrapSharpeCi,
  runMonteCarloPermutationTest,
} from "../quant/quantValidation";

interface AdvancedBacktestAnalyticsPanelProps {
  trades: PaperTrade[];
  /** Optional evaluated signal outcomes from the active symbol so validation works even before manual paper trades */
  signalOutcomes?: HorizonOutcomeRow[];
  initialBalance: number;
  lang: "en" | "fa";
}

type ValidationSource = "paper" | "signals";

function fmtSignedUsd(v: number): string {
  const abs = Math.abs(v).toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  return `${v > 0 ? "+" : v < 0 ? "-" : ""}$${abs}`;
}

export const AdvancedBacktestAnalyticsPanel: React.FC<AdvancedBacktestAnalyticsPanelProps> = ({
  trades,
  signalOutcomes = [],
  initialBalance,
  lang,
}) => {
  const isFa = lang === "fa";

  const closedPaper = useMemo(
    () =>
      [...trades]
        .filter((t) => t.status !== "OPEN" && t.realizedR !== null)
        .sort((a, b) => a.openedBarTime - b.openedBarTime),
    [trades]
  );

  // Deduplicate 12-bar resolved signal outcomes for statistical backtest validation
  const resolvedSignals = useMemo(
    () =>
      signalOutcomes
        .filter(
          (row) =>
            row.horizonBars === 12 &&
            row.status !== "PENDING" &&
            row.status !== "INCOMPLETE_GAP"
        )
        .sort((a, b) => a.alertTime - b.alertTime),
    [signalOutcomes]
  );

  const [source, setSource] = useState<ValidationSource>(() =>
    closedPaper.length >= 3 ? "paper" : resolvedSignals.length >= 3 ? "signals" : "paper"
  );
  const [nTrials, setNTrials] = useState<number>(10);
  const [extraSlippageR, setExtraSlippageR] = useState<number>(0);

  const activeSource: ValidationSource =
    source === "paper" && closedPaper.length < 3 && resolvedSignals.length >= 3
      ? "signals"
      : source;

  // Risk per unit R in USD (1% of initial balance for signal-outcome simulation, or trade's actual riskUsd)
  const riskUnitUsd = Math.max(25, initialBalance * 0.01);

  const series = useMemo(() => {
    if (activeSource === "paper") {
      return closedPaper.map((t, idx) => {
        const rawR = t.realizedR ?? 0;
        const adjR = rawR - extraSlippageR;
        const unitUsd = t.riskUsd > 0 ? t.riskUsd : riskUnitUsd;
        const pnlUsd =
          extraSlippageR === 0 && t.realizedUsd !== null ? t.realizedUsd : adjR * unitUsd;
        return {
          label: `${t.symbol} #${idx + 1}`,
          r: adjR,
          rawR,
          pnlUsd,
        };
      });
    }
    return resolvedSignals.map((row, idx) => {
      const rawR =
        row.status === "WIN_2R"
          ? 2.0
          : row.status === "WIN_1R"
            ? 1.0
            : row.status === "LOSS_INVALIDATED"
              ? -1.0
              : 0;
      const adjR = rawR - extraSlippageR;
      const d = new Date(row.alertTime * 1000);
      const label = `${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(
        d.getUTCDate()
      ).padStart(2, "0")} #${idx + 1}`;
      return {
        label,
        r: adjR,
        rawR,
        pnlUsd: adjR * riskUnitUsd,
      };
    });
  }, [activeSource, closedPaper, resolvedSignals, extraSlippageR, riskUnitUsd]);

  const analytics = useMemo(() => {
    const equityCurve: number[] = [initialBalance];
    const labels: string[] = [isFa ? "شروع" : "Start"];
    const stepReturns: number[] = [];
    const rList: number[] = [];
    const rawRList: number[] = [];
    const pnls: number[] = [];

    let bal = initialBalance;
    let peak = initialBalance;
    let maxDdUsd = 0;

    for (const item of series) {
      const prev = Math.max(1, bal);
      bal += item.pnlUsd;
      if (bal > peak) peak = bal;
      const ddUsd = peak - bal;
      if (ddUsd > maxDdUsd) maxDdUsd = ddUsd;

      equityCurve.push(Math.max(1, bal));
      labels.push(item.label);
      stepReturns.push(item.pnlUsd / prev);
      rList.push(item.r);
      rawRList.push(item.rawR);
      pnls.push(item.pnlUsd);
    }

    const wins = rList.filter((r) => r > 0);
    const losses = rList.filter((r) => r < 0);
    const grossWinR = wins.reduce((s, r) => s + r, 0);
    const grossLossR = Math.abs(losses.reduce((s, r) => s + r, 0));
    const profitFactor =
      grossLossR > 1e-6 ? grossWinR / grossLossR : grossWinR > 0 ? null : 0;
    const winRatePct = rList.length > 0 ? (wins.length / rList.length) * 100 : 0;

    const dsr = computeDeflatedSharpeRatio({ returns: stepReturns, nTrials });
    const boot = runBootstrapSharpeCi({
      returns: stepReturns,
      nBootstrap: 500,
      confidence: 0.95,
      seed: 42,
    });
    const mc = runMonteCarloPermutationTest({
      tradePnls: pnls,
      initialCapital: initialBalance,
      nSimulations: 400,
      seed: 42,
    });
    const xray = computeRiskXRay({
      equityCurve,
      returns: stepReturns,
      labels,
    });
    const slippageCurve = computeSlippageStressCurve({
      rMultiples: rawRList,
      nTrials,
    });

    return {
      finalBalance: bal,
      netUsd: bal - initialBalance,
      netPct: initialBalance > 0 ? ((bal - initialBalance) / initialBalance) * 100 : 0,
      netR: rList.reduce((s, r) => s + r, 0),
      winsCount: wins.length,
      lossesCount: losses.length,
      winRatePct,
      profitFactor,
      maxDdUsd,
      dsr,
      boot,
      mc,
      xray,
      slippageCurve,
    };
  }, [series, initialBalance, nTrials, isFa]);

  // SVG Monte Carlo Fan Chart geometry
  const fanChart = useMemo(() => {
    const paths = analytics.mc.paths;
    if (!paths || paths.steps.length < 2) return null;
    const W = 540;
    const H = 190;
    const padL = 52;
    const padR = 14;
    const padT = 14;
    const padB = 24;
    const innerW = W - padL - padR;
    const innerH = H - padT - padB;

    const allVals = [
      paths.initialCapital,
      ...paths.actual,
      ...paths.bandP5,
      ...paths.bandP95,
    ];
    const minV = Math.min(...allVals);
    const maxV = Math.max(...allVals);
    const span = Math.max(1, maxV - minV);

    const xAt = (idx: number) =>
      padL + (idx / Math.max(1, paths.steps.length - 1)) * innerW;
    const yAt = (val: number) => padT + (1 - (val - minV) / span) * innerH;

    const toPolyline = (arr: number[]) =>
      arr.map((v, i) => `${xAt(i).toFixed(1)},${yAt(v).toFixed(1)}`).join(" ");

    const toBandPolygon = (upper: number[], lower: number[]) => {
      const top = upper.map((v, i) => `${xAt(i).toFixed(1)},${yAt(v).toFixed(1)}`);
      const bot = [...lower]
        .reverse()
        .map((v, revIdx) => {
          const i = lower.length - 1 - revIdx;
          return `${xAt(i).toFixed(1)},${yAt(v).toFixed(1)}`;
        });
      return [...top, ...bot].join(" ");
    };

    const yTicks = [minV, minV + span * 0.5, maxV];

    return {
      W,
      H,
      padL,
      padR,
      padT,
      padB,
      yBase: yAt(paths.initialCapital),
      yTicks: yTicks.map((v) => ({ v, y: yAt(v) })),
      band90: toBandPolygon(paths.bandP95, paths.bandP5),
      band50: toBandPolygon(paths.bandP75, paths.bandP25),
      medianLine: toPolyline(paths.bandP50),
      actualLine: toPolyline(paths.actual),
      lastStep: paths.steps[paths.steps.length - 1],
    };
  }, [analytics.mc.paths]);

  return (
    <section
      dir={isFa ? "rtl" : "ltr"}
      data-testid="advanced-backtest-analytics-panel"
      className="space-y-4"
    >
      {/* Top Control & Source Bar */}
      <div className="rounded-lg border border-rm-border bg-rm-surface p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <BarChart2 className="h-4 w-4 text-rm-accent shrink-0" />
            <div>
              <h3 className="text-sm font-semibold text-rm-ink">
                {isFa
                  ? "آزمایشگاه اعتبارسنجی آماری، مونت‌کارلو و ایکس‌ری ریسک (Risk X-Ray)"
                  : "Statistical Validation, Monte Carlo & Risk X-Ray Lab"}
              </h3>
              <p className="text-xs text-rm-muted mt-0.5">
                {isFa
                  ? "شارپ تعدیل‌شده در برابر بیش‌برازش (DSR)، شبیه‌سازی مونت‌کارلو، VaR/CVaR و تست فشار اسلیپیج"
                  : "Deflated Sharpe overfitting guard (DSR), seeded Monte Carlo fan chart, VaR/CVaR & slippage stress-test"}
              </p>
            </div>
          </div>

          {/* Data source switcher */}
          <div className="flex items-center gap-1 rounded-md border border-rm-border bg-rm-canvas p-0.5">
            <button
              type="button"
              onClick={() => setSource("paper")}
              className={`rounded-sm px-2.5 py-1 text-xs font-medium whitespace-nowrap transition-colors ${
                activeSource === "paper"
                  ? "bg-rm-accent text-rm-accent-contrast"
                  : "text-rm-muted hover:text-rm-ink"
              }`}
            >
              {isFa ? `ژورنال معاملات (${closedPaper.length})` : `Paper Journal (${closedPaper.length})`}
            </button>
            <button
              type="button"
              onClick={() => setSource("signals")}
              className={`rounded-sm px-2.5 py-1 text-xs font-medium whitespace-nowrap transition-colors ${
                activeSource === "signals"
                  ? "bg-rm-accent text-rm-accent-contrast"
                  : "text-rm-muted hover:text-rm-ink"
              }`}
            >
              {isFa
                ? `سیگنال‌های ارزیابی‌شده (${resolvedSignals.length})`
                : `Signal Outcomes (${resolvedSignals.length})`}
            </button>
          </div>
        </div>

        {/* Interactive Validation Controls: Trials Count & Slippage Friction */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-2 border-t border-rm-border/70">
          <div className="flex items-center justify-between gap-3 rounded-md border border-rm-border bg-rm-header px-3 py-2">
            <div className="min-w-0">
              <div className="text-xs font-medium text-rm-ink">
                {isFa ? "تعداد استراتژی‌های آزموده‌شده (N Trials)" : "Strategies Tested (N Trials for DSR)"}
              </div>
              <div className="text-[11px] text-rm-muted">
                {isFa
                  ? "جریمه آزمون چندگانه برای کشف شانس در برابر لبه واقعی"
                  : "Multiple-testing hurdle separating real edge from backtest luck"}
              </div>
            </div>
            <div className="flex items-center gap-1 shrink-0" dir="ltr">
              {[1, 5, 10, 25, 100].map((k) => (
                <button
                  key={k}
                  type="button"
                  onClick={() => setNTrials(k)}
                  className={`rounded px-2 py-1 font-mono text-[11px] tabular-nums transition-colors ${
                    nTrials === k
                      ? "bg-rm-accent text-rm-accent-contrast font-semibold"
                      : "bg-rm-surface text-rm-muted hover:text-rm-ink border border-rm-border"
                  }`}
                >
                  {k}
                </button>
              ))}
            </div>
          </div>

          <div className="flex items-center justify-between gap-3 rounded-md border border-rm-border bg-rm-header px-3 py-2">
            <div className="min-w-0">
              <div className="text-xs font-medium text-rm-ink flex items-center gap-1.5">
                <Flame className="h-3.5 w-3.5 text-rm-amber shrink-0" />
                <span>{isFa ? "تست فشار اسلیپیج و کارمزد" : "Slippage & Fee Stress"}</span>
              </div>
              <div className="text-[11px] text-rm-muted font-mono tabular-nums" dir="ltr">
                -{extraSlippageR.toFixed(2)}R / trade
              </div>
            </div>
            <input
              type="range"
              min={0}
              max={0.3}
              step={0.05}
              value={extraSlippageR}
              onChange={(e) => setExtraSlippageR(Number(e.target.value))}
              aria-label={isFa ? "میزان اسلیپیج اضافی به ازای هر معامله" : "Extra slippage per trade in R"}
              className="w-36 accent-rm-accent cursor-pointer"
            />
          </div>
        </div>
      </div>

      {series.length < 3 ? (
        <div className="rounded-lg border border-rm-border bg-rm-surface p-8 text-center space-y-2">
          <Activity className="h-6 w-6 text-rm-subtle mx-auto" />
          <p className="text-sm font-medium text-rm-ink">
            {isFa
              ? "حداقل ۳ معامله یا سیگنال بسته‌شده برای تحلیل آماری لازم است."
              : "At least 3 closed trades or resolved signals are required for statistical validation."}
          </p>
          <p className="text-xs text-rm-muted">
            {isFa
              ? "معاملات آزمایشی ثبت کنید یا به منبع «سیگنال‌های ارزیابی‌شده» سوئیچ کنید."
              : "Log paper trades or switch to Evaluated Signal Outcomes above."}
          </p>
        </div>
      ) : (
        <>
          {/* 1. Statistical Overfitting Guard KPI Strip */}
          <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
            <div className="rounded-lg border border-rm-border bg-rm-surface p-3.5 space-y-1">
              <div className="text-[11px] text-rm-muted">
                {isFa ? "شارپ تعدیل‌شده (DSR)" : "Deflated Sharpe (DSR)"}
              </div>
              <div
                dir="ltr"
                className={`text-lg font-bold font-mono tabular-nums flex items-center gap-1.5 ${
                  analytics.dsr.survives
                    ? "text-rm-jade"
                    : analytics.dsr.dsr >= 0.7
                      ? "text-rm-amber-ink"
                      : "text-rm-crimson"
                }`}
              >
                {(analytics.dsr.dsr * 100).toFixed(1)}%
                {analytics.dsr.survives ? (
                  <CheckCircle2 className="h-4 w-4 shrink-0" />
                ) : (
                  <AlertTriangle className="h-4 w-4 shrink-0" />
                )}
              </div>
              <div className="text-[11px] text-rm-subtle font-mono tabular-nums">
                PSR {(analytics.dsr.psr * 100).toFixed(0)}% · {isFa ? `آستانه N=${nTrials}` : `Hurdle N=${nTrials}`}
              </div>
            </div>

            <div className="rounded-lg border border-rm-border bg-rm-surface p-3.5 space-y-1">
              <div className="text-[11px] text-rm-muted">
                {isFa ? "بازه اطمینان ۹۵٪ شارپ" : "Bootstrap 95% Sharpe CI"}
              </div>
              <div dir="ltr" className="text-base font-bold font-mono tabular-nums text-rm-ink">
                [{analytics.boot.ciLower.toFixed(2)}, {analytics.boot.ciUpper.toFixed(2)}]
              </div>
              <div className="text-[11px] text-rm-subtle font-mono tabular-nums">
                P(SR&gt;0): {(analytics.boot.probPositive * 100).toFixed(0)}%
              </div>
            </div>

            <div className="rounded-lg border border-rm-border bg-rm-surface p-3.5 space-y-1">
              <div className="text-[11px] text-rm-muted">
                {isFa ? "ریسک دنباله (VaR / CVaR 95%)" : "Tail Risk (VaR / CVaR 95%)"}
              </div>
              <div dir="ltr" className="text-base font-bold font-mono tabular-nums text-rm-crimson">
                {analytics.xray.var95Pct.toFixed(2)}% / {analytics.xray.cvar95Pct.toFixed(2)}%
              </div>
              <div className="text-[11px] text-rm-subtle font-mono tabular-nums">
                99%: {analytics.xray.var99Pct.toFixed(2)}% / {analytics.xray.cvar99Pct.toFixed(2)}%
              </div>
            </div>

            <div className="rounded-lg border border-rm-border bg-rm-surface p-3.5 space-y-1">
              <div className="text-[11px] text-rm-muted">
                {isFa ? "شاخص اولسر و درد افت (Ulcer)" : "Ulcer / Pain Index"}
              </div>
              <div dir="ltr" className="text-base font-bold font-mono tabular-nums text-rm-amber-ink">
                {analytics.xray.ulcerIndexPct.toFixed(2)}% / {analytics.xray.painIndexPct.toFixed(2)}%
              </div>
              <div className="text-[11px] text-rm-subtle font-mono tabular-nums">
                Max DD: -{analytics.xray.maxDrawdownPct.toFixed(2)}%
              </div>
            </div>

            <div className="rounded-lg border border-rm-border bg-rm-surface p-3.5 space-y-1">
              <div className="text-[11px] text-rm-muted">
                {isFa ? "نتیجه خالص و ضریب سود" : "Net PnL & Profit Factor"}
              </div>
              <div
                dir="ltr"
                className={`text-base font-bold font-mono tabular-nums ${
                  analytics.netUsd >= 0 ? "text-rm-jade" : "text-rm-crimson"
                }`}
              >
                {fmtSignedUsd(analytics.netUsd)}
              </div>
              <div className="text-[11px] text-rm-subtle font-mono tabular-nums">
                PF {analytics.profitFactor === null ? "∞" : `${analytics.profitFactor.toFixed(2)}x`} · WR{" "}
                {analytics.winRatePct.toFixed(1)}%
              </div>
            </div>
          </div>

          {/* 2. Monte Carlo Fan Chart + Distribution Moments */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
            <div className="lg:col-span-7 rounded-lg border border-rm-border bg-rm-surface p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <TrendingUp className="h-4 w-4 text-rm-accent shrink-0" />
                  <div>
                    <h4 className="text-sm font-semibold text-rm-ink">
                      {isFa
                        ? `منحنی بادبزنی مونت‌کارلو (${analytics.mc.nSimulations} مسیر تصادفی)`
                        : `Monte Carlo Permutation Fan Chart (${analytics.mc.nSimulations} Shuffles)`}
                    </h4>
                    <p className="text-xs text-rm-muted">
                      {isFa
                        ? "مقایسه مسیر واقعی سرمایه با باندهای صدک ۵٪ تا ۹۵٪ ترتیب تصادفی معاملات"
                        : "Observed equity curve vs. P5–P95 bands from random trade-order permutations"}
                    </p>
                  </div>
                </div>
                <div dir="ltr" className="text-xs font-mono tabular-nums text-rm-muted">
                  p(DD): <strong className="text-rm-ink">{analytics.mc.pValueMaxDd.toFixed(3)}</strong>
                  <span className="mx-1.5">·</span>
                  P5 DD: <strong className="text-rm-crimson">{analytics.mc.simulatedMaxDdP5Pct.toFixed(1)}%</strong>
                </div>
              </div>

              {fanChart ? (
                <div className="rounded-md border border-rm-border bg-rm-canvas p-2.5" dir="ltr">
                  <svg
                    viewBox={`0 0 ${fanChart.W} ${fanChart.H}`}
                    className="w-full h-48"
                    role="img"
                    aria-label="Monte Carlo equity permutation fan chart"
                  >
                    {/* Horizontal grid & Y labels */}
                    {fanChart.yTicks.map((t, i) => (
                      <g key={i}>
                        <line
                          x1={fanChart.padL}
                          y1={t.y}
                          x2={fanChart.W - fanChart.padR}
                          y2={t.y}
                          stroke="var(--border-hairline)"
                          strokeWidth="1"
                        />
                        <text
                          x={fanChart.padL - 6}
                          y={t.y + 3}
                          textAnchor="end"
                          fill="var(--text-subtle)"
                          fontSize="9"
                          fontFamily="IBM Plex Mono, monospace"
                        >
                          ${Math.round(t.v).toLocaleString()}
                        </text>
                      </g>
                    ))}
                    {/* Initial capital baseline */}
                    <line
                      x1={fanChart.padL}
                      y1={fanChart.yBase}
                      x2={fanChart.W - fanChart.padR}
                      y2={fanChart.yBase}
                      stroke="var(--border-strong)"
                      strokeDasharray="3 3"
                      strokeWidth="1"
                    />
                    {/* P5–P95 outer band */}
                    <polygon points={fanChart.band90} fill="var(--accent-primary)" opacity="0.14" />
                    {/* P25–P75 inner IQR band */}
                    <polygon points={fanChart.band50} fill="var(--accent-primary)" opacity="0.26" />
                    {/* P50 median dashed */}
                    <polyline
                      fill="none"
                      stroke="var(--text-muted)"
                      strokeWidth="1.2"
                      strokeDasharray="4 3"
                      points={fanChart.medianLine}
                    />
                    {/* Actual observed equity path */}
                    <polyline
                      fill="none"
                      stroke={analytics.netUsd >= 0 ? "var(--accent-jade)" : "var(--accent-crimson)"}
                      strokeWidth="2.2"
                      points={fanChart.actualLine}
                    />
                    <text
                      x={fanChart.padL}
                      y={fanChart.H - 6}
                      fill="var(--text-subtle)"
                      fontSize="9"
                      fontFamily="IBM Plex Mono, monospace"
                    >
                      Trade #1
                    </text>
                    <text
                      x={fanChart.W - fanChart.padR}
                      y={fanChart.H - 6}
                      textAnchor="end"
                      fill="var(--text-subtle)"
                      fontSize="9"
                      fontFamily="IBM Plex Mono, monospace"
                    >
                      Trade #{fanChart.lastStep}
                    </text>
                  </svg>
                </div>
              ) : null}

              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-rm-muted font-mono tabular-nums">
                <span>
                  {isFa ? "چولگی (Skew):" : "Skew:"}{" "}
                  <strong className="text-rm-ink">{analytics.xray.skew.toFixed(2)}</strong>
                  <span className="mx-1.5">·</span>
                  {isFa ? "کشیدگی (Kurtosis):" : "Kurtosis:"}{" "}
                  <strong className="text-rm-ink">{analytics.xray.kurtosis.toFixed(2)}</strong>
                  <span className="mx-1.5">·</span>
                  {isFa ? "نسبت دنباله (Tail):" : "Tail Ratio:"}{" "}
                  <strong className="text-rm-ink">
                    {analytics.xray.tailRatio !== null ? `${analytics.xray.tailRatio.toFixed(2)}x` : "—"}
                  </strong>
                </span>
                <span>
                  {isFa ? "باند میانه مونت‌کارلو:" : "MC Median DD:"}{" "}
                  <strong className="text-rm-body">{analytics.mc.simulatedMaxDdP50Pct.toFixed(1)}%</strong>
                </span>
              </div>
            </div>

            {/* Top Drawdown Episodes Anatomy Table */}
            <div className="lg:col-span-5 rounded-lg border border-rm-border bg-rm-surface p-4 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <ShieldCheck className="h-4 w-4 text-rm-crimson shrink-0" />
                  <h4 className="text-sm font-semibold text-rm-ink">
                    {isFa ? "کالبدشکافی بدترین دوره‌های افت سرمایه" : "Top Drawdown Episodes"}
                  </h4>
                </div>
                <span className="text-xs font-mono tabular-nums text-rm-muted">
                  {analytics.xray.totalEpisodes} {isFa ? "دوره" : "episodes"}
                </span>
              </div>

              {analytics.xray.topEpisodes.length === 0 ? (
                <p className="text-xs text-rm-jade py-6 text-center">
                  {isFa
                    ? "هیچ دوره افت سرمایه‌ای ثبت نشده است."
                    : "No peak-to-trough drawdown episodes recorded."}
                </p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-xs font-mono tabular-nums border-collapse">
                    <thead>
                      <tr className="border-b border-rm-border text-rm-muted font-sans text-start">
                        <th className="py-1.5 pe-2 font-medium text-start">{isFa ? "عمق افت" : "Depth"}</th>
                        <th className="py-1.5 px-2 font-medium text-start">{isFa ? "قله ← کف" : "Peak → Trough"}</th>
                        <th className="py-1.5 px-2 font-medium text-start">{isFa ? "بازیابی" : "Recovery"}</th>
                        <th className="py-1.5 ps-2 font-medium text-end">{isFa ? "طول" : "Len"}</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-rm-border/60">
                      {analytics.xray.topEpisodes.map((ep, idx) => (
                        <tr key={`${ep.peakIdx}-${ep.troughIdx}-${idx}`} className="text-rm-body">
                          <td className="py-2 pe-2 font-semibold text-rm-crimson">
                            -{ep.depthPct.toFixed(2)}%
                          </td>
                          <td className="py-2 px-2 text-[11px] whitespace-nowrap">
                            {ep.peakLabel} → {ep.troughLabel}
                          </td>
                          <td className="py-2 px-2 text-[11px] whitespace-nowrap">
                            {ep.recovered ? (
                              <span className="text-rm-jade">{ep.recoveryLabel}</span>
                            ) : (
                              <span className="text-rm-amber-ink font-sans font-medium">
                                {isFa ? "ادامه‌دار" : "Ongoing"}
                              </span>
                            )}
                          </td>
                          <td className="py-2 ps-2 text-end text-rm-muted">
                            {ep.durationSteps}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>

          {/* 3. Slippage & Execution Cost Sensitivity Matrix */}
          <div className="rounded-lg border border-rm-border bg-rm-surface p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h4 className="text-sm font-semibold text-rm-ink">
                  {isFa
                    ? "ماتریس حساسیت به هزینه اجرا و اسلیپیج (Execution Stress Test)"
                    : "Execution Friction & Slippage Sensitivity Matrix"}
                </h4>
                <p className="text-xs text-rm-muted mt-0.5">
                  {isFa
                    ? "بررسی پایداری بازده و قبولی DSR با افزایش اصطکاک معامله از 0R تا 0.30R"
                    : "Measures whether strategy edge and DSR survival withstand realistic spread & slippage costs"}
                </p>
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-xs font-mono tabular-nums border-collapse">
                <thead>
                  <tr className="border-b border-rm-border text-rm-muted font-sans text-start">
                    <th className="py-2 pe-3 font-medium text-start">{isFa ? "اصطکاک هر معامله" : "Friction / Trade"}</th>
                    <th className="py-2 px-3 font-medium text-start">{isFa ? "خالص R" : "Net R"}</th>
                    <th className="py-2 px-3 font-medium text-start">{isFa ? "نرخ برد" : "Win Rate"}</th>
                    <th className="py-2 px-3 font-medium text-start">{isFa ? "ضریب سود" : "Profit Factor"}</th>
                    <th className="py-2 px-3 font-medium text-start">{isFa ? "حداکثر افت R" : "Max DD (R)"}</th>
                    <th className="py-2 px-3 font-medium text-start">DSR (N={nTrials})</th>
                    <th className="py-2 ps-3 font-medium text-end">{isFa ? "وضعیت بقا" : "Verdict"}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-rm-border/60">
                  {analytics.slippageCurve.map((row) => {
                    const isSelected = Math.abs(row.slippageR - extraSlippageR) < 0.001;
                    return (
                      <tr
                        key={row.slippageR}
                        onClick={() => setExtraSlippageR(row.slippageR)}
                        className={`cursor-pointer transition-colors ${
                          isSelected ? "bg-rm-accent/10" : "hover:bg-rm-elevated/40"
                        }`}
                      >
                        <td className="py-2 pe-3 font-semibold text-rm-ink">
                          -{row.slippageR.toFixed(2)}R
                        </td>
                        <td
                          className={`py-2 px-3 font-semibold ${
                            row.netR >= 0 ? "text-rm-jade" : "text-rm-crimson"
                          }`}
                        >
                          {row.netR >= 0 ? "+" : ""}
                          {row.netR.toFixed(2)}R
                        </td>
                        <td className="py-2 px-3 text-rm-body">{row.winRatePct.toFixed(1)}%</td>
                        <td className="py-2 px-3 text-rm-body">
                          {row.profitFactor === null ? "∞" : `${row.profitFactor.toFixed(2)}x`}
                        </td>
                        <td className="py-2 px-3 text-rm-crimson">-{row.maxDrawdownR.toFixed(2)}R</td>
                        <td className="py-2 px-3 text-rm-body">{(row.dsr * 100).toFixed(1)}%</td>
                        <td className="py-2 ps-3 text-end font-sans font-semibold">
                          {row.survives ? (
                            <span className="text-rm-jade">{isFa ? "پایدار" : "Survives"}</span>
                          ) : row.netR > 0 ? (
                            <span className="text-rm-amber-ink">{isFa ? "شکننده" : "Fragile"}</span>
                          ) : (
                            <span className="text-rm-crimson">{isFa ? "ناموفق" : "Fails"}</span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}
    </section>
  );
};
