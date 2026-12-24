import React, { useState } from "react";
import { ClipboardCheck, AlertCircle, Download, Crosshair, BookOpen } from "lucide-react";
import { journalToCsv, journalToJson } from "../quant/signalAuditor";
import type {
  AuditedSignalRow,
  AuditHorizonBars,
  JournalEntry,
  SignalAuditSummary,
} from "../quant/types";

interface SignalAuditorPanelProps {
  audit: SignalAuditSummary;
  spreadUsd: number;
  onChangeSpreadUsd: (spread: number) => void;
  highlightedAuditId: string | null;
  onHighlightAuditRow: (row: AuditedSignalRow | null) => void;
  journal: JournalEntry[];
  lang: "en" | "fa";
}

function fmtUsd(v: number): string {
  const d = v >= 1000 ? 2 : v >= 10 ? 3 : 4;
  return `$${v.toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d })}`;
}

function triggerTextDownload(filename: string, content: string, mime: string) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export const SignalAuditorPanel: React.FC<SignalAuditorPanelProps> = ({
  audit,
  spreadUsd,
  onChangeSpreadUsd,
  highlightedAuditId,
  onHighlightAuditRow,
  journal,
  lang,
}) => {
  const isFa = lang === "fa";
  const [subTab, setSubTab] = useState<"auditor" | "journal">("auditor");
  const [horizon, setHorizon] = useState<AuditHorizonBars>(12);

  const hSummary =
    audit.horizons.find((h) => h.horizonBars === horizon) ?? audit.horizons[0];
  const visibleRows = audit.rows
    .filter((r) => r.horizonBars === horizon)
    .slice(0, 14);

  return (
    <section
      className="rounded-lg border border-[#2F2A24] bg-[#1A1816] p-4 space-y-3.5"
      data-testid="signal-auditor-panel"
    >
      {/* Header + Sub-Tabs */}
      <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b border-[#2F2A24]/80">
        <div className="flex items-center gap-2">
          <ClipboardCheck className="h-4 w-4 text-[#D4A44A]" />
          <h3 className="text-sm font-semibold text-[#F2ECE1]">
            {isFa
              ? "ممیزی تاریخی علی‌معلولی و ژورنال سیگنال‌ها"
              : "Causal Historical Signal Auditor & Alert Journal"}
          </h3>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => setSubTab("auditor")}
            data-testid="auditor-tab-btn"
            className={`rounded-md border px-2.5 py-1 text-xs font-medium transition-colors ${
              subTab === "auditor"
                ? "border-[#D4A44A]/70 bg-[#D4A44A]/15 text-[#E2B862]"
                : "border-[#2F2A24] bg-[#141210] text-[#A69B8A] hover:text-[#F2ECE1]"
            }`}
          >
            {isFa ? `ممیزی (${audit.totalUniqueSignals})` : `Causal Replay (${audit.totalUniqueSignals})`}
          </button>

          <button
            type="button"
            onClick={() => setSubTab("journal")}
            data-testid="journal-tab-btn"
            className={`inline-flex items-center gap-1 rounded-md border px-2.5 py-1 text-xs font-medium transition-colors ${
              subTab === "journal"
                ? "border-[#D18A3B]/70 bg-[#D18A3B]/15 text-[#E5B87A]"
                : "border-[#2F2A24] bg-[#141210] text-[#A69B8A] hover:text-[#F2ECE1]"
            }`}
          >
            <BookOpen className="h-3 w-3" />
            {isFa ? `ژورنال (${journal.length})` : `Alert Journal (${journal.length})`}
          </button>
        </div>
      </div>

      {subTab === "auditor" && hSummary && (
        <div className="space-y-3">
          {/* Horizon & Friction Controls */}
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex items-center gap-1">
              <span className="text-[#A69B8A] mr-1">{isFa ? "افق بررسی:" : "Horizon:"}</span>
              {([12, 24, 48] as AuditHorizonBars[]).map((h) => (
                <button
                  key={h}
                  type="button"
                  onClick={() => setHorizon(h)}
                  data-testid={`audit-horizon-${h}`}
                  className={`rounded border px-2 py-0.5 font-mono text-[11px] transition-colors ${
                    horizon === h
                      ? "border-[#D4A44A]/70 bg-[#D4A44A]/15 text-[#E2B862]"
                      : "border-[#2F2A24] bg-[#141210] text-[#A69B8A] hover:text-[#F2ECE1]"
                  }`}
                >
                  {h} bars
                </button>
              ))}
            </div>

            <label className="flex items-center gap-1.5 text-[11px] text-[#E7E0D3]">
              <span>{isFa ? "اسپرد/لغزش ($):" : "Spread/Slippage ($):"}</span>
              <input
                type="number"
                step="0.05"
                min="0"
                max="10"
                value={spreadUsd}
                onChange={(e) => onChangeSpreadUsd(Math.max(0, Number(e.target.value) || 0))}
                aria-label="Gold Spread and Slippage Friction in USD"
                className="w-16 rounded border border-[#3D362E] bg-[#141210] px-2 py-0.5 text-xs font-mono tabular-nums text-[#F2ECE1]"
              />
            </label>
          </div>

          {/* Low Sample Size Honest Warning */}
          {hSummary.lowSampleWarning && (
            <div className="flex items-center gap-2 rounded-md border border-[#D18A3B]/40 bg-[#D18A3B]/15 px-3 py-2 text-[11px] text-[#E5B87A]">
              <AlertCircle className="h-3.5 w-3.5 shrink-0 text-[#D4A44A]" />
              <span>
                {isFa
                  ? `حجم نمونه پایین (N=${hSummary.resolvedCount} < 30) — از نظر آماری قطعی نیست. نتیجه با قاعده محافظه‌کارانه adverse_first محاسبه شده است.`
                  : `Low sample size (N=${hSummary.resolvedCount} < 30 resolved signals) — not statistically conclusive. Outcomes use strict adverse_first tie-breaking.`}
              </span>
            </div>
          )}

          {/* Auditor KPI Summary Strip */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-xs">
            <div className="rounded-md border border-[#2F2A24] bg-[#141210] p-2.5">
              <span className="block text-[11px] text-[#A69B8A]">
                {isFa ? "دقت (Wilson 95% CI)" : "Precision (Wilson 95% CI)"}
              </span>
              <span dir="ltr" className="mt-0.5 block font-mono tabular-nums font-semibold text-[#6FD4B8]">
                {(hSummary.precisionWilson.rate * 100).toFixed(1)}%
              </span>
              <span dir="ltr" className="block font-mono tabular-nums text-[10px] text-[#A69B8A]">
                CI {(hSummary.precisionWilson.low * 100).toFixed(0)}%–
                {(hSummary.precisionWilson.high * 100).toFixed(0)}% (N={hSummary.resolvedCount})
              </span>
            </div>

            <div className="rounded-md border border-[#2F2A24] bg-[#141210] p-2.5">
              <span className="block text-[11px] text-[#A69B8A]">
                {isFa ? "میانگین بازده خالص (Net R)" : "Avg Net R (Friction-Adj)"}
              </span>
              <span
                dir="ltr"
                className={`mt-0.5 block font-mono tabular-nums font-semibold ${
                  hSummary.avgNetR >= 0 ? "text-[#6FD4B8]" : "text-[#E59288]"
                }`}
              >
                {hSummary.avgNetR >= 0 ? "+" : ""}
                {hSummary.avgNetR.toFixed(2)}R
              </span>
              <span dir="ltr" className="block font-mono tabular-nums text-[10px] text-[#A69B8A]">
                FPR {(hSummary.falsePositiveRate * 100).toFixed(1)}%
              </span>
            </div>

            <div className="rounded-md border border-[#2F2A24] bg-[#141210] p-2.5">
              <span className="block text-[11px] text-[#A69B8A]">
                {isFa ? "میانه MFE (% / ATR)" : "Median MFE (% / ATR)"}
              </span>
              <span dir="ltr" className="mt-0.5 block font-mono tabular-nums font-semibold text-[#E2B862]">
                +{hSummary.medianMfePct.toFixed(2)}%
              </span>
              <span dir="ltr" className="block font-mono tabular-nums text-[10px] text-[#A69B8A]">
                {hSummary.medianMfeAtr.toFixed(2)} ATR
              </span>
            </div>

            <div className="rounded-md border border-[#2F2A24] bg-[#141210] p-2.5">
              <span className="block text-[11px] text-[#A69B8A]">
                {isFa ? "میانه MAE و معلق" : "Median MAE & Pending"}
              </span>
              <span dir="ltr" className="mt-0.5 block font-mono tabular-nums font-semibold text-[#E59288]">
                -{hSummary.medianMaePct.toFixed(2)}%
              </span>
              <span dir="ltr" className="block font-mono tabular-nums text-[10px] text-[#A69B8A]">
                {hSummary.medianMaeAtr.toFixed(2)} ATR · Pending {hSummary.pendingOrGapCount}
              </span>
            </div>
          </div>

          {/* Clickable Audited Signals Table */}
          <div className="overflow-x-auto">
            <table dir="ltr" className="w-full text-left text-[10.5px] font-mono tabular-nums">
              <thead>
                <tr className="border-b border-[#2F2A24] text-[#A69B8A] font-sans">
                  <th className="py-1.5 pr-1.5 font-medium">UTC</th>
                  <th className="py-1.5 pr-1.5 font-medium">Src</th>
                  <th className="py-1.5 pr-1.5 font-medium">Dir</th>
                  <th className="py-1.5 pr-1.5 font-medium">Entry / SL</th>
                  <th className="py-1.5 pr-1.5 font-medium">MFE/MAE</th>
                  <th className="py-1.5 pr-1.5 font-medium">Outcome</th>
                  <th className="py-1.5 font-medium text-right">Chart</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#2F2A24]/60">
                {visibleRows.map((row) => {
                  const selected = highlightedAuditId === row.id;
                  const win = row.status === "WIN_1R" || row.status === "WIN_2R";
                  const loss = row.status === "LOSS_INVALIDATED";
                  const shortStatus =
                    row.status === "LOSS_INVALIDATED"
                      ? "LOSS"
                      : row.status === "EXPIRED_FLAT"
                        ? "FLAT"
                        : row.status === "UNFILLED_NO_RETEST"
                          ? "NO FILL"
                          : row.status === "INCOMPLETE_GAP"
                            ? "GAP"
                            : row.status;
                  const shortEngine =
                    row.sourceEngine === "CONFLUENCE"
                      ? "CONF"
                      : row.sourceEngine === "MIRZA_OB"
                        ? "OB"
                        : "IFVG";
                  return (
                    <tr
                      key={row.id}
                      className={selected ? "bg-[#D4A44A]/15" : "hover:bg-[#221F1C]/50"}
                    >
                      <td className="py-1.5 pr-1.5 text-[#E7E0D3] whitespace-nowrap">
                        {new Date(row.barTime * 1000).toISOString().slice(5, 16).replace("T", " ")}
                      </td>
                      <td className="py-1.5 pr-1.5 text-[#F2ECE1]">{shortEngine}</td>
                      <td
                        className={`py-1.5 pr-1.5 font-semibold ${
                          row.direction === "BULLISH" ? "text-[#2F9E7F]" : "text-[#C85A4E]"
                        }`}
                      >
                        {row.direction === "BULLISH" ? "BULL" : "BEAR"}
                      </td>
                      <td className="py-1.5 pr-1.5 text-[#E7E0D3] whitespace-nowrap">
                        {fmtUsd(row.entryPrice)} / {fmtUsd(row.invalidationLevel)}
                      </td>
                      <td className="py-1.5 pr-1.5 whitespace-nowrap">
                        <span className="text-[#2F9E7F]">+{row.mfeR.toFixed(1)}</span>/
                        <span className="text-[#C85A4E]">-{row.maeR.toFixed(1)}R</span>
                      </td>
                      <td
                        className={`py-1.5 pr-1.5 whitespace-nowrap ${
                          win
                            ? "text-[#6FD4B8]"
                            : loss
                              ? "text-[#C85A4E]"
                              : row.status === "UNFILLED_NO_RETEST"
                                ? "text-[#A69B8A]"
                                : "text-[#E5B87A]"
                        }`}
                      >
                        {shortStatus}
                        {row.resolved
                          ? ` ${row.netR >= 0 ? "+" : ""}${row.netR.toFixed(2)}R`
                          : ""}
                      </td>
                      <td className="py-1.5 text-right">
                        <button
                          type="button"
                          onClick={() => onHighlightAuditRow(selected ? null : row)}
                          data-testid={`highlight-audit-${row.barIndex}`}
                          className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[10px] font-sans transition-colors ${
                            selected
                              ? "border-[#D4A44A] bg-[#D4A44A]/20 text-[#E2B862]"
                              : "border-[#3D362E] bg-[#141210] text-[#E7E0D3] hover:border-[#D4A44A]/60 hover:text-[#E2B862]"
                          }`}
                        >
                          <Crosshair className="h-3 w-3" />
                          {selected ? "Clear" : "Focus"}
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB 2: ALERT JOURNAL + CSV/JSON EXPORT */}
      {subTab === "journal" && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="text-[#A69B8A]">
              {isFa
                ? "سوابق هشدارها در حافظه مرورگر ذخیره و با بارگذاری کندل‌های جدید به‌روزرسانی می‌شوند."
                : "Alert snapshots & forward outcomes persisted locally (updates automatically as closed bars resolve)."}
            </span>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() =>
                  triggerTextDownload(
                    `radar-market-journal-${new Date().toISOString().slice(0, 10)}.csv`,
                    journalToCsv(journal),
                    "text/csv;charset=utf-8;"
                  )
                }
                data-testid="export-journal-csv"
                className="inline-flex items-center gap-1 rounded border border-[#3D362E] bg-[#141210] px-2.5 py-1 text-[11px] text-[#E7E0D3] hover:border-[#D4A44A]/60 hover:text-[#E2B862]"
              >
                <Download className="h-3 w-3" />
                Export CSV
              </button>
              <button
                type="button"
                onClick={() =>
                  triggerTextDownload(
                    `radar-market-journal-${new Date().toISOString().slice(0, 10)}.json`,
                    journalToJson(journal),
                    "application/json"
                  )
                }
                data-testid="export-journal-json"
                className="inline-flex items-center gap-1 rounded border border-[#3D362E] bg-[#141210] px-2.5 py-1 text-[11px] text-[#E7E0D3] hover:border-[#D4A44A]/60 hover:text-[#E2B862]"
              >
                <Download className="h-3 w-3" />
                Export JSON
              </button>
            </div>
          </div>

          <div className="overflow-x-auto max-h-64 overflow-y-auto">
            <table dir="ltr" className="w-full text-left text-[10.5px] font-mono tabular-nums">
              <thead>
                <tr className="border-b border-[#2F2A24] text-[#A69B8A] font-sans">
                  <th className="py-1.5 pr-1.5 font-medium">UTC</th>
                  <th className="py-1.5 pr-1.5 font-medium">Pair</th>
                  <th className="py-1.5 pr-1.5 font-medium">Setup</th>
                  <th className="py-1.5 pr-1.5 font-medium">Entry / SL</th>
                  <th className="py-1.5 pr-1.5 font-medium">Outcome</th>
                  <th className="py-1.5 font-medium text-right">Net R</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#2F2A24]/60">
                {journal.slice(0, 20).map((j) => {
                  const shortTier =
                    j.tier === "TIER_1_HIGH"
                      ? "T1"
                      : j.tier === "TIER_2_MODERATE"
                        ? "T2"
                        : j.tier === "WATCHLIST"
                          ? "W"
                          : "—";
                  const shortOutcome =
                    j.outcomeStatus === "LOSS_INVALIDATED"
                      ? "LOSS"
                      : j.outcomeStatus === "EXPIRED_FLAT"
                        ? "FLAT"
                        : j.outcomeStatus === "UNFILLED_NO_RETEST"
                          ? "NO FILL"
                          : j.outcomeStatus === "INCOMPLETE_GAP"
                            ? "GAP"
                            : j.outcomeStatus;
                  return (
                    <tr key={j.id} className="text-[#E7E0D3]">
                      <td className="py-1.5 pr-1.5 text-[#A69B8A] whitespace-nowrap">
                        {new Date(j.signalTimeSec * 1000).toISOString().slice(5, 16).replace("T", " ")}
                      </td>
                      <td className="py-1.5 pr-1.5 whitespace-nowrap">
                        {j.symbol} {j.timeframe.toUpperCase()}
                      </td>
                      <td className="py-1.5 pr-1.5 whitespace-nowrap">
                        <span className={j.direction === "BULLISH" ? "text-[#2F9E7F]" : "text-[#C85A4E]"}>
                          {j.direction === "BULLISH" ? "BULL" : "BEAR"}
                        </span>{" "}
                        <span className="text-[#A69B8A] text-[10px]">({shortTier})</span>
                      </td>
                      <td className="py-1.5 pr-1.5 whitespace-nowrap">
                        {fmtUsd(j.entryPrice)} / {fmtUsd(j.invalidationLevel)}
                      </td>
                      <td className="py-1.5 pr-1.5 whitespace-nowrap">{shortOutcome}</td>
                      <td
                        className={`py-1.5 text-right whitespace-nowrap ${
                          j.netR === null
                            ? "text-[#A69B8A]"
                            : j.netR >= 0
                              ? "text-[#6FD4B8]"
                              : "text-[#C85A4E]"
                        }`}
                      >
                        {j.netR !== null ? `${j.netR >= 0 ? "+" : ""}${j.netR.toFixed(2)}R` : "Pend"}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </section>
  );
};
