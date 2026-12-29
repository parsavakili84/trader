import React, { useMemo, useState } from "react";
import { Calculator, ClipboardList, Download, Trash2, XCircle, ChevronDown, ChevronUp } from "lucide-react";
import type {
  PaperTrade,
  PaperTradeSummary,
  PositionRiskOutput,
  RiskCalcSettings,
} from "../quant/paperAndRisk";
import { formatTehranClock } from "../quant/tehranTime";
import { fromPaperTrades, paperTradesToCsv } from "../quant/paperPerformanceAnalytics";
import { PaperJournalAnalyticsPanel } from "./PaperJournalAnalyticsPanel";

import type { CrossAssetRiskMetrics } from "../quant/types";

interface ExecutiveToolsDrawerProps {
  lang: "en" | "fa";
  symbol: string;
  isHold: boolean;
  recommendedRiskPct: number;
  riskSettings: RiskCalcSettings;
  onUpdateRiskSettings: (next: RiskCalcSettings) => void;
  riskOutput: PositionRiskOutput | null;
  crossRisk?: CrossAssetRiskMetrics | null;
  paperTrades: PaperTrade[];
  paperSummary: PaperTradeSummary;
  onClosePaperTrade: (tradeId: string) => void;
  onClearClosedTrades: () => void;
}

function fmtUsd(v: number): string {
  const d = Math.abs(v) >= 1000 ? 2 : 2;
  return `$${v.toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d })}`;
}

export const ExecutiveToolsDrawer: React.FC<ExecutiveToolsDrawerProps> = ({
  lang,
  symbol,
  isHold,
  recommendedRiskPct,
  riskSettings,
  onUpdateRiskSettings,
  riskOutput,
  crossRisk,
  paperTrades,
  paperSummary,
  onClosePaperTrade,
  onClearClosedTrades,
}) => {
  const isFa = lang === "fa";
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<"calc" | "paper">("calc");
  const [tradeFilter, setTradeFilter] = useState<"ALL" | "OPEN" | "WINS" | "LOSSES">("ALL");

  const analyticsTrades = useMemo(() => fromPaperTrades(paperTrades), [paperTrades]);

  const filteredPaperTrades = useMemo(() => {
    if (tradeFilter === "ALL") return paperTrades;
    if (tradeFilter === "OPEN") return paperTrades.filter((t) => t.status === "OPEN");
    if (tradeFilter === "WINS") {
      return paperTrades.filter((t) => t.status !== "OPEN" && (t.realizedR ?? 0) > 0);
    }
    return paperTrades.filter((t) => t.status !== "OPEN" && (t.realizedR ?? 0) < 0);
  }, [paperTrades, tradeFilter]);

  const handleExportCsv = () => {
    if (paperTrades.length === 0 || typeof window === "undefined") return;
    const csv = paperTradesToCsv(paperTrades);
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `paper-trading-journal-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const effectiveRiskPct =
    riskSettings.riskPctOverride ?? (recommendedRiskPct > 0 ? recommendedRiskPct : 0.5);

  return (
    <div className="mt-2.5 border-t border-rm-border pt-2.5">
      {/* Compact Single-Row Trigger Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            data-testid="toggle-risk-calc-btn"
            onClick={() => {
              if (open && tab === "calc") setOpen(false);
              else {
                setTab("calc");
                setOpen(true);
              }
            }}
            className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-[11px] font-medium whitespace-nowrap shrink-0 transition-colors ${
              open && tab === "calc"
                ? "border-rm-accent/60 bg-rm-accent/15 text-rm-accent-hover"
                : "border-rm-border bg-rm-header text-rm-muted hover:border-rm-border-strong hover:text-rm-ink"
            }`}
          >
            <Calculator className="h-3.5 w-3.5 text-rm-accent" />
            <span>{isFa ? "محاسبه لات و ریسک" : "Lot & R:R Calculator"}</span>
          </button>

          <button
            type="button"
            data-testid="toggle-paper-trades-btn"
            onClick={() => {
              if (open && tab === "paper") setOpen(false);
              else {
                setTab("paper");
                setOpen(true);
              }
            }}
            className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-[11px] font-medium whitespace-nowrap shrink-0 transition-colors ${
              open && tab === "paper"
                ? "border-rm-jade/60 bg-rm-jade/15 text-rm-jade-ink"
                : "border-rm-border bg-rm-header text-rm-muted hover:border-rm-border-strong hover:text-rm-ink"
            }`}
          >
            <ClipboardList className="h-3.5 w-3.5 text-rm-jade" />
            <span>
              {isFa
                ? `ژورنال معاملات کاغذی (${paperSummary.openCount} باز / ${paperSummary.closedCount} بسته)`
                : `Paper Journal (${paperSummary.openCount} open / ${paperSummary.closedCount} closed)`}
            </span>
          </button>
        </div>

        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          className="inline-flex items-center gap-1 text-[10.5px] text-rm-subtle hover:text-rm-ink whitespace-nowrap"
        >
          <span dir="ltr" className="font-mono tabular-nums text-rm-muted">
            {riskOutput && !isHold
              ? `${riskOutput.unitLabel === "lot" ? `${riskOutput.lotSize.toFixed(2)} lot` : `${riskOutput.units.toFixed(2)} ${riskOutput.unitLabel}`} · ${fmtUsd(riskOutput.riskUsd)}`
              : `${paperSummary.netR >= 0 ? "+" : ""}${paperSummary.netR.toFixed(2)}R`}
          </span>
          {open ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
        </button>
      </div>

      {/* Expandable Drawer Content */}
      {open && (
        <div
          data-testid="executive-tools-drawer"
          className="mt-2.5 rounded-lg border border-rm-border bg-rm-header p-3 text-xs"
        >
          {tab === "calc" ? (
            <div className="space-y-3" data-testid="risk-calculator-panel">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 items-end">
                <label className="space-y-1">
                  <span className="text-[10.5px] text-rm-subtle block">
                    {isFa ? "موجودی حساب (USD)" : "Account Balance (USD)"}
                  </span>
                  <input
                    type="number"
                    min={100}
                    step={100}
                    dir="ltr"
                    data-testid="risk-balance-input"
                    value={riskSettings.accountBalanceUsd}
                    onChange={(e) => {
                      const val = Number(e.target.value);
                      onUpdateRiskSettings({
                        ...riskSettings,
                        accountBalanceUsd: Number.isFinite(val) && val >= 0 ? val : 0,
                      });
                    }}
                    className="w-full rounded-md border border-rm-border bg-rm-surface px-2.5 py-1.5 text-xs font-mono tabular-nums text-rm-ink focus:border-rm-accent focus:outline-none"
                  />
                </label>

                <label className="space-y-1">
                  <span className="text-[10.5px] text-rm-subtle flex items-center justify-between gap-1">
                    <span>{isFa ? "درصد ریسک معامله (%)" : "Risk Per Trade (%)"}</span>
                    {riskSettings.riskPctOverride !== null && (
                      <button
                        type="button"
                        onClick={() =>
                          onUpdateRiskSettings({ ...riskSettings, riskPctOverride: null })
                        }
                        className="text-[10px] text-rm-accent hover:text-rm-accent-hover"
                      >
                        {isFa ? "خودکار" : "Auto"}
                      </button>
                    )}
                  </span>
                  <input
                    type="number"
                    min={0.1}
                    max={10}
                    step={0.05}
                    dir="ltr"
                    data-testid="risk-pct-input"
                    value={effectiveRiskPct}
                    onChange={(e) => {
                      const val = Number(e.target.value);
                      onUpdateRiskSettings({
                        ...riskSettings,
                        riskPctOverride:
                          Number.isFinite(val) && val > 0 ? Math.min(10, val) : null,
                      });
                    }}
                    className="w-full rounded-md border border-rm-border bg-rm-surface px-2.5 py-1.5 text-xs font-mono tabular-nums text-rm-ink focus:border-rm-accent focus:outline-none"
                  />
                </label>

                <div className="text-[10.5px] text-rm-subtle pb-1.5">
                  {isFa
                    ? `محاسبه بر مبنای نقطه ورود و حد ابطال ${symbol} (فقط پژوهشی)`
                    : `Tied live to ${symbol} Entry POI & Invalidation SL (read-only sizing)`}
                </div>
              </div>

              {riskOutput && !isHold ? (
                <div
                  dir="ltr"
                  className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-1 font-mono tabular-nums"
                >
                  <div className="rounded border border-rm-border bg-rm-surface p-2">
                    <div className="text-[10px] font-sans text-rm-subtle">
                      {riskOutput.unitLabel === "lot" ? "Lot Size (100 oz)" : `Size (${riskOutput.unitLabel})`}
                    </div>
                    <div data-testid="calc-lot-output" className="text-sm font-bold text-rm-accent-hover mt-0.5">
                      {riskOutput.unitLabel === "lot"
                        ? `${riskOutput.lotSize.toFixed(2)} lot`
                        : `${riskOutput.units.toFixed(3)} ${riskOutput.unitLabel}`}
                    </div>
                    <div className="text-[9.5px] text-rm-subtle">
                      {riskOutput.units.toFixed(2)} {riskOutput.unitLabel === "lot" ? "oz" : "units"}
                    </div>
                  </div>

                  <div className="rounded border border-rm-border bg-rm-surface p-2">
                    <div className="text-[10px] font-sans text-rm-subtle">
                      {isFa ? "ریسک دلاری" : "Max Risk ($)"}
                    </div>
                    <div data-testid="calc-risk-usd" className="text-sm font-bold text-rm-crimson-ink mt-0.5">
                      {fmtUsd(riskOutput.riskUsd)}
                    </div>
                    <div className="text-[9.5px] text-rm-subtle">
                      SL Δ {fmtUsd(riskOutput.stopDist)} ({riskOutput.stopDistPct.toFixed(2)}%)
                    </div>
                  </div>

                  <div className="rounded border border-rm-border bg-rm-surface p-2">
                    <div className="text-[10px] font-sans text-rm-subtle">
                      Target 1.5R ({riskOutput.rr1.toFixed(2)}R)
                    </div>
                    <div className="text-sm font-bold text-rm-jade-ink mt-0.5">
                      +{fmtUsd(riskOutput.reward1_5RUsd)}
                    </div>
                    <div className="text-[9.5px] text-rm-subtle">Hypothetical profit</div>
                  </div>

                  <div className="rounded border border-rm-border bg-rm-surface p-2">
                    <div className="text-[10px] font-sans text-rm-subtle">
                      Target 2R ({riskOutput.rr2.toFixed(2)}R)
                    </div>
                    <div className="text-sm font-bold text-rm-jade mt-0.5">
                      +{fmtUsd(riskOutput.reward2RUsd)}
                    </div>
                    <div className="text-[9.5px] text-rm-subtle">Notional {fmtUsd(riskOutput.notionalUsd)}</div>
                  </div>
                </div>
              ) : (
                <div className="rounded border border-rm-border bg-rm-surface px-3 py-2 text-[11px] text-rm-muted">
                  {isFa
                    ? "در وضعیت هولد (ریسک بیرونی)، حجم پیشنهادی ۰ است."
                    : "Sizing is paused while HOLD external-hazard protection is active."}
                </div>
              )}

              {crossRisk && (
                <div
                  dir="ltr"
                  data-testid="risk-vol-parity-bar"
                  className="flex flex-wrap items-center justify-between gap-2 border-t border-rm-border pt-2 text-[11px] font-mono tabular-nums text-rm-subtle"
                >
                  <span>
                    Vol Parity Weight:{" "}
                    <strong className="text-rm-accent-hover">{crossRisk.volParityWeight.toFixed(2)}x</strong>{" "}
                    (Ann. {crossRisk.annualizedVolPct.toFixed(1)}% / Target {crossRisk.targetAnnualVolPct}%)
                  </span>
                  <span>
                    95% CVaR: <strong className="text-rm-crimson-ink">-{crossRisk.cvar95BarPct.toFixed(2)}%/bar</strong>
                    <span className="mx-1.5 text-rm-subtle">·</span>
                    25% Kelly: <strong className="text-rm-jade-ink">{crossRisk.fractionalKellyPct.toFixed(2)}%</strong>
                    <span className="mx-1.5 text-rm-subtle">·</span>
                    Circuit Breaker:{" "}
                    <strong
                      className={
                        crossRisk.circuitBreakerState === "NORMAL"
                          ? "text-rm-jade-ink"
                          : crossRisk.circuitBreakerState === "HALF_SIZE"
                            ? "text-rm-amber-ink"
                            : "text-rm-crimson"
                      }
                    >
                      {crossRisk.circuitBreakerState}
                    </strong>
                  </span>
                </div>
              )}
            </div>
          ) : (
            <div className="space-y-3" data-testid="paper-trades-panel">
              <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-rm-border">
                <div
                  dir="ltr"
                  className="flex flex-wrap items-center gap-x-3 gap-y-1 font-mono tabular-nums text-[11px] text-rm-muted"
                >
                  <span>Open: <strong className="text-rm-accent-hover">{paperSummary.openCount}</strong></span>
                  <span aria-hidden="true" className="text-rm-subtle">·</span>
                  <span>Closed: <strong>{paperSummary.closedCount}</strong></span>
                  <span aria-hidden="true" className="text-rm-subtle">·</span>
                  <span>Win: <strong className="text-rm-jade-ink">{paperSummary.winRatePct.toFixed(1)}%</strong></span>
                  <span aria-hidden="true" className="text-rm-subtle">·</span>
                  <span>
                    Net:{" "}
                    <strong className={paperSummary.netR >= 0 ? "text-rm-jade" : "text-rm-crimson"}>
                      {paperSummary.netR >= 0 ? "+" : ""}
                      {paperSummary.netR.toFixed(2)}R ({paperSummary.netUsd >= 0 ? "+" : ""}
                      {fmtUsd(paperSummary.netUsd)})
                    </strong>
                  </span>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <label className="inline-flex items-center gap-1.5 text-[11px] text-rm-muted cursor-pointer">
                    <input
                      type="checkbox"
                      checked={riskSettings.autoTrackEnabled}
                      onChange={(e) =>
                        onUpdateRiskSettings({
                          ...riskSettings,
                          autoTrackEnabled: e.target.checked,
                        })
                      }
                      className="rounded border-rm-border bg-rm-canvas accent-rm-jade"
                    />
                    <span>{isFa ? "ثبت خودکار" : "Auto-track"}</span>
                  </label>

                  {paperTrades.length > 0 && (
                    <button
                      type="button"
                      onClick={handleExportCsv}
                      data-testid="export-paper-journal-csv"
                      className="inline-flex items-center gap-1 rounded border border-rm-border px-2 py-0.5 text-[10.5px] text-rm-muted hover:text-rm-ink hover:border-rm-border-strong"
                    >
                      <Download className="h-3 w-3" />
                      <span>CSV</span>
                    </button>
                  )}

                  {paperSummary.closedCount > 0 && (
                    <button
                      type="button"
                      onClick={onClearClosedTrades}
                      className="inline-flex items-center gap-1 rounded border border-rm-border px-2 py-0.5 text-[10.5px] text-rm-subtle hover:text-rm-crimson-ink hover:border-rm-crimson/40"
                    >
                      <Trash2 className="h-3 w-3" />
                      <span>{isFa ? "پاک‌کردن بسته‌ها" : "Clear closed"}</span>
                    </button>
                  )}
                </div>
              </div>

              {/* Advanced Performance Metrics & Win/Loss Ratio Charts */}
              <PaperJournalAnalyticsPanel
                trades={analyticsTrades}
                lang={lang}
                testIdPrefix="main-paper-analytics"
              />

              {paperTrades.length === 0 ? (
                <div className="py-3 text-center text-[11px] text-rm-subtle">
                  {isFa
                    ? "هنوز پوزیشن کاغذی ثبت نشده است. با صدور تصمیم خرید/فروش به‌صورت خودکار اضافه می‌شود."
                    : "No paper positions recorded yet. Decisive BUY/SELL verdicts are auto-tracked here (read-only)."}
                </div>
              ) : (
                <div className="space-y-2">
                  {/* Ledger Filter Strip */}
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div
                      role="group"
                      aria-label={isFa ? "فیلتر لیست معاملات" : "Filter trade ledger"}
                      className="inline-flex items-center rounded-md border border-rm-border bg-rm-canvas p-0.5 text-[10.5px]"
                    >
                      {(
                        [
                          { id: "ALL", en: `All (${paperTrades.length})`, fa: `همه (${paperTrades.length})` },
                          { id: "OPEN", en: `Open (${paperSummary.openCount})`, fa: `باز (${paperSummary.openCount})` },
                          { id: "WINS", en: `Wins (${paperSummary.winsCount})`, fa: `برد (${paperSummary.winsCount})` },
                          { id: "LOSSES", en: `Losses (${paperSummary.lossesCount})`, fa: `باخت (${paperSummary.lossesCount})` },
                        ] as const
                      ).map((f) => {
                        const active = tradeFilter === f.id;
                        return (
                          <button
                            key={f.id}
                            type="button"
                            onClick={() => setTradeFilter(f.id)}
                            className={`rounded px-2 py-0.5 font-medium whitespace-nowrap transition-colors ${
                              active
                                ? "bg-rm-accent text-rm-accent-contrast"
                                : "text-rm-muted hover:text-rm-ink"
                            }`}
                          >
                            {isFa ? f.fa : f.en}
                          </button>
                        );
                      })}
                    </div>
                    <span dir="ltr" className="text-[10px] font-mono tabular-nums text-rm-subtle">
                      {filteredPaperTrades.length} / {paperTrades.length} {isFa ? "معامله" : "trades"}
                    </span>
                  </div>

                  {filteredPaperTrades.length === 0 ? (
                    <div className="py-3 text-center text-[11px] text-rm-subtle">
                      {isFa ? "معامله‌ای در این فیلتر یافت نشد." : "No trades match this filter."}
                    </div>
                  ) : (
                    <div className="overflow-x-auto max-h-72 overflow-y-auto">
                      <table
                        dir="ltr"
                        className="w-full text-left font-mono tabular-nums text-[10.5px] border-collapse"
                      >
                        <thead>
                          <tr className="border-b border-rm-border text-[10px] font-sans text-rm-subtle">
                            <th className="py-1 px-1.5">Pair / TF</th>
                            <th className="py-1 px-1.5">Side</th>
                            <th className="py-1 px-1.5">Entry / SL</th>
                            <th className="py-1 px-1.5">Size</th>
                            <th className="py-1 px-1.5">Status / R / PnL</th>
                            <th className="py-1 px-1.5">IRST</th>
                            <th className="py-1 px-1.5 text-right">Action</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-rm-border/60">
                          {filteredPaperTrades.map((t) => {
                            const rVal = t.status === "OPEN" ? t.unrealizedR : (t.realizedR ?? 0);
                            const pnlUsd =
                              t.status === "OPEN"
                                ? Math.round(t.riskUsd * t.unrealizedR * 100) / 100
                                : (t.realizedUsd ?? 0);
                            const clk = formatTehranClock(t.openedAtUtc);
                            return (
                              <tr key={t.id} className="hover:bg-rm-elevated/50">
                                <td className="py-1.5 px-1.5 text-rm-ink whitespace-nowrap">
                                  {t.symbol} <span className="text-rm-subtle">{t.timeframe.toUpperCase()}</span>
                                </td>
                                <td
                                  className={`py-1.5 px-1.5 font-semibold whitespace-nowrap ${
                                    t.direction === "BUY" ? "text-rm-jade" : "text-rm-crimson"
                                  }`}
                                >
                                  {t.direction}
                                </td>
                                <td className="py-1.5 px-1.5 text-rm-muted whitespace-nowrap">
                                  {fmtUsd(t.entryPrice)} / {fmtUsd(t.stopLossPrice)}
                                </td>
                                <td className="py-1.5 px-1.5 text-rm-muted whitespace-nowrap">
                                  {t.unitLabel === "lot"
                                    ? `${t.lotSize.toFixed(2)} lot`
                                    : `${t.units.toFixed(2)} ${t.unitLabel}`}
                                </td>
                                <td className="py-1.5 px-1.5 whitespace-nowrap">
                                  <span
                                    className={
                                      t.status === "OPEN"
                                        ? "text-rm-accent-hover"
                                        : rVal >= 0
                                          ? "text-rm-jade"
                                          : "text-rm-crimson"
                                    }
                                  >
                                    {t.status} ({rVal >= 0 ? "+" : ""}
                                    {rVal.toFixed(2)}R · {pnlUsd >= 0 ? "+" : "-"}
                                    {fmtUsd(Math.abs(pnlUsd))})
                                  </span>
                                </td>
                                <td className="py-1.5 px-1.5 text-rm-subtle whitespace-nowrap">
                                  {clk.tehranTime.replace(" IRST", "")}
                                </td>
                                <td className="py-1.5 px-1.5 text-right whitespace-nowrap">
                                  {t.status === "OPEN" ? (
                                    <button
                                      type="button"
                                      onClick={() => onClosePaperTrade(t.id)}
                                      className="inline-flex items-center gap-1 text-rm-muted hover:text-rm-accent"
                                    >
                                      <XCircle className="h-3.5 w-3.5" />
                                      <span>Close</span>
                                    </button>
                                  ) : (
                                    <span className="text-rm-subtle">—</span>
                                  )}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
