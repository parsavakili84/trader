import React, { useState } from "react";
import { Calculator, ClipboardList, Trash2, XCircle, ChevronDown, ChevronUp } from "lucide-react";
import type {
  PaperTrade,
  PaperTradeSummary,
  PositionRiskOutput,
  RiskCalcSettings,
} from "../quant/paperAndRisk";
import { formatTehranClock } from "../quant/tehranTime";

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

  const effectiveRiskPct =
    riskSettings.riskPctOverride ?? (recommendedRiskPct > 0 ? recommendedRiskPct : 0.5);

  return (
    <div className="mt-2.5 border-t border-[#2F2A24] pt-2.5">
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
                ? "border-[#D4A44A]/60 bg-[#D4A44A]/15 text-[#E2B862]"
                : "border-[#2F2A24] bg-[#141210] text-[#A69B8A] hover:border-[#3D362E] hover:text-[#F2ECE1]"
            }`}
          >
            <Calculator className="h-3.5 w-3.5 text-[#D4A44A]" />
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
                ? "border-[#2F9E7F]/60 bg-[#2F9E7F]/15 text-[#6FD4B8]"
                : "border-[#2F2A24] bg-[#141210] text-[#A69B8A] hover:border-[#3D362E] hover:text-[#F2ECE1]"
            }`}
          >
            <ClipboardList className="h-3.5 w-3.5 text-[#2F9E7F]" />
            <span>
              {isFa
                ? `پوزیشن‌های کاغذی (${paperSummary.openCount})`
                : `Paper Positions (${paperSummary.openCount})`}
            </span>
          </button>
        </div>

        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          className="inline-flex items-center gap-1 text-[10.5px] text-[#847A6C] hover:text-[#F2ECE1] whitespace-nowrap"
        >
          <span dir="ltr" className="font-mono tabular-nums text-[#A69B8A]">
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
          className="mt-2.5 rounded-lg border border-[#2F2A24] bg-[#141210] p-3 text-xs"
        >
          {tab === "calc" ? (
            <div className="space-y-3" data-testid="risk-calculator-panel">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 items-end">
                <label className="space-y-1">
                  <span className="text-[10.5px] text-[#847A6C] block">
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
                    className="w-full rounded-md border border-[#2F2A24] bg-[#1A1816] px-2.5 py-1.5 text-xs font-mono tabular-nums text-[#F2ECE1] focus:border-[#D4A44A] focus:outline-none"
                  />
                </label>

                <label className="space-y-1">
                  <span className="text-[10.5px] text-[#847A6C] flex items-center justify-between gap-1">
                    <span>{isFa ? "درصد ریسک معامله (%)" : "Risk Per Trade (%)"}</span>
                    {riskSettings.riskPctOverride !== null && (
                      <button
                        type="button"
                        onClick={() =>
                          onUpdateRiskSettings({ ...riskSettings, riskPctOverride: null })
                        }
                        className="text-[10px] text-[#D4A44A] hover:text-[#E2B862]"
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
                    className="w-full rounded-md border border-[#2F2A24] bg-[#1A1816] px-2.5 py-1.5 text-xs font-mono tabular-nums text-[#F2ECE1] focus:border-[#D4A44A] focus:outline-none"
                  />
                </label>

                <div className="text-[10.5px] text-[#847A6C] pb-1.5">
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
                  <div className="rounded border border-[#2F2A24] bg-[#1A1816] p-2">
                    <div className="text-[10px] font-sans text-[#847A6C]">
                      {riskOutput.unitLabel === "lot" ? "Lot Size (100 oz)" : `Size (${riskOutput.unitLabel})`}
                    </div>
                    <div data-testid="calc-lot-output" className="text-sm font-bold text-[#E2B862] mt-0.5">
                      {riskOutput.unitLabel === "lot"
                        ? `${riskOutput.lotSize.toFixed(2)} lot`
                        : `${riskOutput.units.toFixed(3)} ${riskOutput.unitLabel}`}
                    </div>
                    <div className="text-[9.5px] text-[#847A6C]">
                      {riskOutput.units.toFixed(2)} {riskOutput.unitLabel === "lot" ? "oz" : "units"}
                    </div>
                  </div>

                  <div className="rounded border border-[#2F2A24] bg-[#1A1816] p-2">
                    <div className="text-[10px] font-sans text-[#847A6C]">
                      {isFa ? "ریسک دلاری" : "Max Risk ($)"}
                    </div>
                    <div data-testid="calc-risk-usd" className="text-sm font-bold text-[#E59288] mt-0.5">
                      {fmtUsd(riskOutput.riskUsd)}
                    </div>
                    <div className="text-[9.5px] text-[#847A6C]">
                      SL Δ {fmtUsd(riskOutput.stopDist)} ({riskOutput.stopDistPct.toFixed(2)}%)
                    </div>
                  </div>

                  <div className="rounded border border-[#2F2A24] bg-[#1A1816] p-2">
                    <div className="text-[10px] font-sans text-[#847A6C]">
                      Target 1.5R ({riskOutput.rr1.toFixed(2)}R)
                    </div>
                    <div className="text-sm font-bold text-[#6FD4B8] mt-0.5">
                      +{fmtUsd(riskOutput.reward1_5RUsd)}
                    </div>
                    <div className="text-[9.5px] text-[#847A6C]">Hypothetical profit</div>
                  </div>

                  <div className="rounded border border-[#2F2A24] bg-[#1A1816] p-2">
                    <div className="text-[10px] font-sans text-[#847A6C]">
                      Target 2R ({riskOutput.rr2.toFixed(2)}R)
                    </div>
                    <div className="text-sm font-bold text-[#2F9E7F] mt-0.5">
                      +{fmtUsd(riskOutput.reward2RUsd)}
                    </div>
                    <div className="text-[9.5px] text-[#847A6C]">Notional {fmtUsd(riskOutput.notionalUsd)}</div>
                  </div>
                </div>
              ) : (
                <div className="rounded border border-[#2F2A24] bg-[#1A1816] px-3 py-2 text-[11px] text-[#A69B8A]">
                  {isFa
                    ? "در وضعیت هولد (ریسک بیرونی)، حجم پیشنهادی ۰ است."
                    : "Sizing is paused while HOLD external-hazard protection is active."}
                </div>
              )}

              {crossRisk && (
                <div
                  dir="ltr"
                  data-testid="risk-vol-parity-bar"
                  className="flex flex-wrap items-center justify-between gap-2 border-t border-[#2F2A24] pt-2 text-[11px] font-mono tabular-nums text-[#847A6C]"
                >
                  <span>
                    Vol Parity Weight:{" "}
                    <strong className="text-[#E2B862]">{crossRisk.volParityWeight.toFixed(2)}x</strong>{" "}
                    (Ann. {crossRisk.annualizedVolPct.toFixed(1)}% / Target {crossRisk.targetAnnualVolPct}%)
                  </span>
                  <span>
                    95% CVaR: <strong className="text-[#E59288]">-{crossRisk.cvar95BarPct.toFixed(2)}%/bar</strong>
                    <span className="mx-1.5 text-[#5A5248]">·</span>
                    25% Kelly: <strong className="text-[#6FD4B8]">{crossRisk.fractionalKellyPct.toFixed(2)}%</strong>
                    <span className="mx-1.5 text-[#5A5248]">·</span>
                    Circuit Breaker:{" "}
                    <strong
                      className={
                        crossRisk.circuitBreakerState === "NORMAL"
                          ? "text-[#6FD4B8]"
                          : crossRisk.circuitBreakerState === "HALF_SIZE"
                            ? "text-[#E5B87A]"
                            : "text-[#C85A4E]"
                      }
                    >
                      {crossRisk.circuitBreakerState}
                    </strong>
                  </span>
                </div>
              )}
            </div>
          ) : (
            <div className="space-y-2.5" data-testid="paper-trades-panel">
              <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-[#2F2A24]">
                <div
                  dir="ltr"
                  className="flex flex-wrap items-center gap-x-3 gap-y-1 font-mono tabular-nums text-[11px] text-[#A69B8A]"
                >
                  <span>Open: <strong className="text-[#E2B862]">{paperSummary.openCount}</strong></span>
                  <span aria-hidden="true" className="text-[#5A5248]">·</span>
                  <span>Closed: <strong>{paperSummary.closedCount}</strong></span>
                  <span aria-hidden="true" className="text-[#5A5248]">·</span>
                  <span>Win: <strong className="text-[#6FD4B8]">{paperSummary.winRatePct.toFixed(1)}%</strong></span>
                  <span aria-hidden="true" className="text-[#5A5248]">·</span>
                  <span>
                    Net:{" "}
                    <strong className={paperSummary.netR >= 0 ? "text-[#2F9E7F]" : "text-[#C85A4E]"}>
                      {paperSummary.netR >= 0 ? "+" : ""}
                      {paperSummary.netR.toFixed(2)}R ({paperSummary.netUsd >= 0 ? "+" : ""}
                      {fmtUsd(paperSummary.netUsd)})
                    </strong>
                  </span>
                </div>

                <div className="flex items-center gap-2">
                  <label className="inline-flex items-center gap-1.5 text-[11px] text-[#A69B8A] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={riskSettings.autoTrackEnabled}
                      onChange={(e) =>
                        onUpdateRiskSettings({
                          ...riskSettings,
                          autoTrackEnabled: e.target.checked,
                        })
                      }
                      className="rounded border-[#2F2A24] bg-[#121110] accent-[#2F9E7F]"
                    />
                    <span>{isFa ? "ثبت خودکار" : "Auto-track"}</span>
                  </label>

                  {paperSummary.closedCount > 0 && (
                    <button
                      type="button"
                      onClick={onClearClosedTrades}
                      className="inline-flex items-center gap-1 rounded border border-[#2F2A24] px-2 py-0.5 text-[10.5px] text-[#847A6C] hover:text-[#E59288] hover:border-[#C85A4E]/40"
                    >
                      <Trash2 className="h-3 w-3" />
                      <span>{isFa ? "پاک‌کردن بسته‌ها" : "Clear closed"}</span>
                    </button>
                  )}
                </div>
              </div>

              {paperTrades.length === 0 ? (
                <div className="py-3 text-center text-[11px] text-[#847A6C]">
                  {isFa
                    ? "هنوز پوزیشن کاغذی ثبت نشده است. با صدور تصمیم خرید/فروش به‌صورت خودکار اضافه می‌شود."
                    : "No paper positions recorded yet. Decisive BUY/SELL verdicts are auto-tracked here (read-only)."}
                </div>
              ) : (
                <div className="overflow-x-auto max-h-56 overflow-y-auto">
                  <table
                    dir="ltr"
                    className="w-full text-left font-mono tabular-nums text-[10.5px] border-collapse"
                  >
                    <thead>
                      <tr className="border-b border-[#2F2A24] text-[10px] font-sans text-[#847A6C]">
                        <th className="py-1 px-1.5">Pair / TF</th>
                        <th className="py-1 px-1.5">Side</th>
                        <th className="py-1 px-1.5">Entry / SL</th>
                        <th className="py-1 px-1.5">Size</th>
                        <th className="py-1 px-1.5">Status / R</th>
                        <th className="py-1 px-1.5">IRST</th>
                        <th className="py-1 px-1.5 text-right">Action</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#2F2A24]/60">
                      {paperTrades.slice(0, 15).map((t) => {
                        const rVal = t.status === "OPEN" ? t.unrealizedR : (t.realizedR ?? 0);
                        const clk = formatTehranClock(t.openedAtUtc);
                        return (
                          <tr key={t.id} className="hover:bg-[#221F1C]/50">
                            <td className="py-1.5 px-1.5 text-[#F2ECE1] whitespace-nowrap">
                              {t.symbol} <span className="text-[#847A6C]">{t.timeframe.toUpperCase()}</span>
                            </td>
                            <td
                              className={`py-1.5 px-1.5 font-semibold whitespace-nowrap ${
                                t.direction === "BUY" ? "text-[#2F9E7F]" : "text-[#C85A4E]"
                              }`}
                            >
                              {t.direction}
                            </td>
                            <td className="py-1.5 px-1.5 text-[#A69B8A] whitespace-nowrap">
                              {fmtUsd(t.entryPrice)} / {fmtUsd(t.stopLossPrice)}
                            </td>
                            <td className="py-1.5 px-1.5 text-[#A69B8A] whitespace-nowrap">
                              {t.unitLabel === "lot"
                                ? `${t.lotSize.toFixed(2)} lot`
                                : `${t.units.toFixed(2)} ${t.unitLabel}`}
                            </td>
                            <td className="py-1.5 px-1.5 whitespace-nowrap">
                              <span
                                className={
                                  t.status === "OPEN"
                                    ? "text-[#E2B862]"
                                    : rVal >= 0
                                      ? "text-[#2F9E7F]"
                                      : "text-[#C85A4E]"
                                }
                              >
                                {t.status} ({rVal >= 0 ? "+" : ""}
                                {rVal.toFixed(2)}R)
                              </span>
                            </td>
                            <td className="py-1.5 px-1.5 text-[#847A6C] whitespace-nowrap">
                              {clk.tehranTime.replace(" IRST", "")}
                            </td>
                            <td className="py-1.5 px-1.5 text-right whitespace-nowrap">
                              {t.status === "OPEN" ? (
                                <button
                                  type="button"
                                  onClick={() => onClosePaperTrade(t.id)}
                                  className="inline-flex items-center gap-1 text-[#A69B8A] hover:text-[#D4A44A]"
                                >
                                  <XCircle className="h-3.5 w-3.5" />
                                  <span>Close</span>
                                </button>
                              ) : (
                                <span className="text-[#5A5248]">—</span>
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
  );
};
