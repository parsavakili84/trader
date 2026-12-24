import React from "react";
import { TrendingUp, BarChart2 } from "lucide-react";
import type { PaperTrade } from "../quant/paperAndRisk";

interface AdvancedBacktestAnalyticsPanelProps {
  trades: PaperTrade[];
  initialBalance: number;
  lang: "en" | "fa";
}

export const AdvancedBacktestAnalyticsPanel: React.FC<AdvancedBacktestAnalyticsPanelProps> = ({
  trades,
  initialBalance,
  lang,
}) => {
  const isFa = lang === "fa";

  // Compute equity curve from closed trades chronological order
  const closed = [...trades].filter((t) => t.status !== "OPEN").sort((a, b) => a.openedBarTime - b.openedBarTime);
  let runningBalance = initialBalance;
  let peakBalance = initialBalance;
  let maxDrawdownUsd = 0;
  let maxDrawdownPct = 0;

  const equityPoints: { time: number; equity: number; drawdownPct: number }[] = [
    { time: trades[trades.length - 1]?.openedBarTime ?? Date.now(), equity: initialBalance, drawdownPct: 0 },
  ];

  for (const t of closed) {
    const pnl = t.realizedUsd ?? 0;
    runningBalance += pnl;
    if (runningBalance > peakBalance) {
      peakBalance = runningBalance;
    }
    const ddUsd = peakBalance - runningBalance;
    const ddPct = peakBalance > 0 ? (ddUsd / peakBalance) * 100 : 0;
    if (ddUsd > maxDrawdownUsd) maxDrawdownUsd = ddUsd;
    if (ddPct > maxDrawdownPct) maxDrawdownPct = ddPct;

    equityPoints.push({
      time: t.openedBarTime,
      equity: Math.round(runningBalance * 100) / 100,
      drawdownPct: Math.round(ddPct * 100) / 100,
    });
  }

  const netProfitUsd = runningBalance - initialBalance;
  const netProfitPct = initialBalance > 0 ? (netProfitUsd / initialBalance) * 100 : 0;
  const wins = closed.filter((t) => (t.realizedR ?? 0) > 0);
  const losses = closed.filter((t) => (t.realizedR ?? 0) < 0);
  const winRate = closed.length > 0 ? (wins.length / closed.length) * 100 : 0;

  // Calculate Sharpe and Sortino approximation from closed R returns
  const returnsR = closed.map((t) => t.realizedR ?? 0);
  const meanR = returnsR.length > 0 ? returnsR.reduce((a, b) => a + b, 0) / returnsR.length : 0;
  const varianceR =
    returnsR.length > 1
      ? returnsR.reduce((sum, r) => sum + Math.pow(r - meanR, 2), 0) / (returnsR.length - 1)
      : 0.25;
  const stdevR = Math.sqrt(varianceR);
  const sharpe = stdevR > 1e-6 ? (meanR / stdevR) * Math.sqrt(252) : 0;

  const downsideReturns = returnsR.filter((r) => r < 0);
  const downVariance =
    downsideReturns.length > 1
      ? downsideReturns.reduce((sum, r) => sum + Math.pow(r, 2), 0) / downsideReturns.length
      : varianceR;
  const downStdev = Math.sqrt(downVariance);
  const sortino = downStdev > 1e-6 ? (meanR / downStdev) * Math.sqrt(252) : 0;

  // Gross profit vs loss for profit factor
  const grossWin = wins.reduce((acc, t) => acc + Math.max(0, t.realizedUsd ?? 0), 0);
  const grossLoss = Math.abs(losses.reduce((acc, t) => acc + Math.min(0, t.realizedUsd ?? 0), 0));
  const profitFactor = grossLoss > 1e-6 ? grossWin / grossLoss : grossWin > 0 ? 99.9 : 1.0;

  return (
    <section
      data-testid="advanced-backtest-analytics-panel"
      className="rounded-lg border border-rm-border bg-rm-surface p-4 space-y-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b border-rm-border/80">
        <div className="flex items-center gap-2">
          <BarChart2 className="h-4 w-4 text-rm-accent" />
          <h3 className="text-sm font-semibold text-rm-ink">
            {isFa
              ? "داشبورد پیشرفته منحنی حقوق صاحبان سهام و تحلیل افت سرمایه (Drawdown)"
              : "Advanced Backtesting Equity Curve & Drawdown Breakdown Dashboard"}
          </h3>
        </div>
        <div dir="ltr" className="text-xs font-mono tabular-nums text-rm-muted">
          Closed Trades: <strong className="text-rm-ink">{closed.length}</strong> · Net PnL:{" "}
          <strong className={netProfitUsd >= 0 ? "text-rm-jade" : "text-rm-crimson"}>
            {netProfitUsd >= 0 ? "+" : ""}
            ${netProfitUsd.toFixed(2)} ({netProfitPct >= 0 ? "+" : ""}
            {netProfitPct.toFixed(2)}%)
          </strong>
        </div>
      </div>

      {/* KPI Grid */}
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-2.5">
        <div className="rounded-md border border-rm-border bg-rm-header p-2.5 space-y-1">
          <div className="text-[11px] text-rm-muted">
            {isFa ? "نسبت شارپ سالانه (Sharpe)" : "Annualized Sharpe Ratio"}
          </div>
          <div
            dir="ltr"
            className={`text-sm font-semibold font-mono tabular-nums ${
              sharpe >= 1.5 ? "text-rm-jade" : sharpe >= 0.8 ? "text-rm-accent-hover" : "text-rm-amber-ink"
            }`}
          >
            {sharpe.toFixed(2)}
          </div>
          <div className="text-[11px] text-rm-subtle">
            {sharpe >= 1.5 ? (isFa ? "عملکرد عالی تعدیل‌شده با ریسک" : "Strong risk-adjusted return") : "Moderate Sharpe"}
          </div>
        </div>

        <div className="rounded-md border border-rm-border bg-rm-header p-2.5 space-y-1">
          <div className="text-[11px] text-rm-muted">
            {isFa ? "نسبت سورتینو (Sortino)" : "Sortino Downside Ratio"}
          </div>
          <div dir="ltr" className="text-sm font-semibold font-mono tabular-nums text-rm-jade-ink">
            {sortino.toFixed(2)}
          </div>
          <div className="text-[11px] text-rm-subtle">
            {isFa ? "محافظت در برابر ریزش نزولی" : "Downside risk efficiency"}
          </div>
        </div>

        <div className="rounded-md border border-rm-border bg-rm-header p-2.5 space-y-1">
          <div className="text-[11px] text-rm-muted">
            {isFa ? "حداکثر افت سرمایه (Max DD)" : "Max Peak-to-Trough DD"}
          </div>
          <div dir="ltr" className="text-sm font-semibold font-mono tabular-nums text-rm-crimson-ink">
            -{maxDrawdownPct.toFixed(2)}% (-${maxDrawdownUsd.toFixed(2)})
          </div>
          <div className="text-[11px] text-rm-subtle">
            {maxDrawdownPct <= 10 ? (isFa ? "کنترل ریسک عالی" : "Low drawdown footprint") : "Elevated drawdown"}
          </div>
        </div>

        <div className="rounded-md border border-rm-border bg-rm-header p-2.5 space-y-1">
          <div className="text-[11px] text-rm-muted">
            {isFa ? "ضریب سود (Profit Factor)" : "Gross Profit Factor"}
          </div>
          <div
            dir="ltr"
            className={`text-sm font-semibold font-mono tabular-nums ${
              profitFactor >= 1.5 ? "text-rm-jade" : "text-rm-body"
            }`}
          >
            {profitFactor.toFixed(2)}x
          </div>
          <div className="text-[11px] text-rm-subtle">
            Wins: {wins.length} · Losses: {losses.length} ({winRate.toFixed(1)}% win)
          </div>
        </div>

        <div className="rounded-md border border-rm-border bg-rm-header p-2.5 space-y-1">
          <div className="text-[11px] text-rm-muted">
            {isFa ? "موجودی فعلی حساب" : "Current Account Balance"}
          </div>
          <div dir="ltr" className="text-sm font-semibold font-mono tabular-nums text-rm-ink">
            ${runningBalance.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
          </div>
          <div dir="ltr" className="text-[11px] text-rm-subtle font-mono">
            Initial: ${initialBalance.toLocaleString()}
          </div>
        </div>
      </div>

      {/* Equity & Underwater Drawdown Visualizer */}
      <div className="rounded-md border border-rm-border bg-rm-header p-3 space-y-2">
        <div className="flex items-center justify-between text-xs text-rm-muted">
          <span className="font-semibold text-rm-ink flex items-center gap-1.5">
            <TrendingUp className="h-3.5 w-3.5 text-rm-accent" />
            {isFa ? "روند حقوق صاحبان سهام (Equity Curve Progress)" : "Equity Curve & Underwater Progression"}
          </span>
          <span dir="ltr" className="font-mono text-[11px]">
            Peak: ${peakBalance.toLocaleString("en-US", { maximumFractionDigits: 0 })}
          </span>
        </div>

        {equityPoints.length > 1 ? (
          <div dir="ltr" className="h-28 w-full flex items-end gap-1 pt-4 pb-1 border-b border-rm-border/80">
            {equityPoints.map((pt, idx) => {
              const minEq = Math.min(...equityPoints.map((p) => p.equity), initialBalance * 0.9);
              const maxEq = Math.max(...equityPoints.map((p) => p.equity), initialBalance * 1.1);
              const heightPct = Math.max(10, Math.min(100, ((pt.equity - minEq) / (maxEq - minEq || 1)) * 100));
              const isProfit = pt.equity >= initialBalance;
              return (
                <div
                  key={idx}
                  className="flex-1 flex flex-col items-center group relative h-full justify-end"
                >
                  <div
                    style={{ height: `${heightPct}%` }}
                    className={`w-full rounded-t transition-all ${
                      isProfit ? "bg-rm-jade/70 group-hover:bg-rm-jade" : "bg-rm-crimson/70 group-hover:bg-rm-crimson"
                    }`}
                  />
                  <div className="absolute bottom-full mb-1 hidden group-hover:block z-10 rounded border border-rm-border bg-rm-surface px-2 py-1 text-[10px] font-mono shadow whitespace-nowrap">
                    Eq: ${pt.equity.toFixed(0)} (DD: {pt.drawdownPct.toFixed(1)}%)
                  </div>
                </div>
              );
            })}
          </div>
        ) : (
          <div className="py-6 text-center text-xs text-rm-muted font-mono">
            {isFa
              ? "هنوز هیچ معامله بسته‌شده‌ای برای ترسیم منحنی سهام وجود ندارد."
              : "No closed trades recorded yet. Run paper trades or backtest to populate equity curve."}
          </div>
        )}

        <div className="flex items-center justify-between text-[11px] text-rm-muted">
          <span>{isFa ? "تعداد کل پوزیشن‌های رصد شده:" : "Tracked Trade History Sample:"}</span>
          <span dir="ltr" className="font-mono text-rm-body">
            {closed.length} closed / {trades.length} total active
          </span>
        </div>
      </div>
    </section>
  );
};
