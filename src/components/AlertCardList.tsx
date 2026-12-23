import React from "react";
import { ArrowUpRight, ArrowDownRight, AlertTriangle, Crosshair } from "lucide-react";
import type { AlertCard } from "../quant/types";
import { classifyAssetClass } from "../quant/multiAssetQuant";
import { GlossaryTerm } from "./GlossaryTerm";

interface AlertCardListProps {
  alerts: AlertCard[];
  highlightedAlertId: string | null;
  onSelectAlert: (alert: AlertCard) => void;
}

function fmtPrice(p: number, symbol?: string): string {
  const d = p >= 1000 ? 2 : p >= 10 ? 3 : 5;
  const pfx = symbol && classifyAssetClass(symbol) === "FOREX" ? "" : "$";
  return `${pfx}${p.toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d })}`;
}

export const AlertCardList: React.FC<AlertCardListProps> = ({
  alerts,
  highlightedAlertId,
  onSelectAlert,
}) => {
  if (alerts.length === 0) {
    return (
      <div className="rounded-lg border border-slate-800 bg-[#111722] p-6 text-center text-sm text-slate-400">
        No active structural setups detected on the latest closed candles.
      </div>
    );
  }

  return (
    <div className="space-y-3" data-testid="alert-card-list">
      {alerts.map((alert) => {
        const isBull = alert.direction === "BULLISH";
        const isSelected = highlightedAlertId === alert.id;

        return (
          <article
            key={alert.id}
            className={`rounded-lg border bg-[#111722] p-4 transition-colors ${
              isSelected ? "border-sky-500/70" : "border-slate-800 hover:border-slate-700"
            }`}
          >
            {/* Header Row */}
            <div className="flex flex-wrap items-start justify-between gap-2 pb-3 border-b border-slate-800/80">
              <div>
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <span
                    className={`inline-flex items-center gap-1 font-semibold uppercase tracking-wide ${
                      isBull ? "text-emerald-400" : "text-rose-400"
                    }`}
                  >
                    {isBull ? (
                      <ArrowUpRight className="h-3.5 w-3.5" />
                    ) : (
                      <ArrowDownRight className="h-3.5 w-3.5" />
                    )}
                    {alert.direction}
                  </span>
                  <span className="text-slate-600">·</span>
                  <span className="font-mono text-slate-300">
                    {alert.symbol} {alert.timeframe.toUpperCase()}
                  </span>
                  <span className="text-slate-600">·</span>
                  <span className="text-slate-400">Regime: {alert.regime}</span>
                  {alert.lowLiqChop && (
                    <>
                      <span className="text-slate-600">·</span>
                      <span className="inline-flex items-center gap-1 text-amber-400 font-medium">
                        <AlertTriangle className="h-3 w-3" />
                        LOW_LIQ_CHOP
                      </span>
                    </>
                  )}
                </div>
                <h3 className="mt-1 text-base font-semibold text-slate-100">
                  {alert.setupName}
                </h3>
              </div>

              <div className="flex items-center gap-2.5">
                <div className="text-right font-mono tabular-nums">
                  <div className="text-[11px] uppercase tracking-wider text-slate-400">
                    Confluence Score
                  </div>
                  <div className="text-sm font-semibold text-slate-100">
                    {alert.confidencePct}%
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => onSelectAlert(alert)}
                  className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-xs font-medium transition-colors ${
                    isSelected
                      ? "border-sky-500 bg-sky-500/15 text-sky-200"
                      : "border-slate-700 bg-[#0D131D] text-slate-300 hover:border-slate-600 hover:text-white"
                  }`}
                >
                  <Crosshair className="h-3.5 w-3.5" />
                  {isSelected ? "On Chart" : "Plot Levels"}
                </button>
              </div>
            </div>

            {/* Key Levels Grid (unboxed hairline divider layout) */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 py-3 border-b border-slate-800/80 font-mono tabular-nums text-xs">
              <div>
                <div className="text-slate-400 font-sans text-[11px]">Reference Close</div>
                <div className="mt-0.5 text-sm font-semibold text-slate-100">
                  {fmtPrice(alert.entryPrice, alert.symbol)}
                </div>
              </div>
              <div>
                <div className="text-rose-400/90 font-sans text-[11px]">Invalidation Level</div>
                <div className="mt-0.5 text-sm font-semibold text-rose-300">
                  {fmtPrice(alert.invalidationLevel, alert.symbol)}
                </div>
                <div className="text-[11px] text-slate-400">
                  Risk {alert.riskDistancePct.toFixed(2)}%
                </div>
              </div>
              <div>
                <div className="text-emerald-400/90 font-sans text-[11px]">Hypothetical 1R</div>
                <div className="mt-0.5 text-sm font-semibold text-emerald-300">
                  {fmtPrice(alert.target1R, alert.symbol)}
                </div>
              </div>
              <div>
                <div className="text-emerald-400/90 font-sans text-[11px]">Hypothetical 2R</div>
                <div className="mt-0.5 text-sm font-semibold text-emerald-300">
                  {fmtPrice(alert.target2R, alert.symbol)}
                </div>
              </div>
            </div>

            {/* Exact Close Invalidation Condition */}
            <div className="py-2.5 border-b border-slate-800/80 text-xs text-slate-300">
              <span className="font-semibold text-rose-300">Invalidation condition: </span>
              {alert.invalidationCondition}.
            </div>

            {/* Plain-English Why & Risks */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-3 text-xs leading-relaxed">
              <div>
                <h4 className="font-semibold text-slate-200 mb-1.5">Why this alert?</h4>
                <ul className="space-y-1.5 text-slate-300 list-disc pl-4">
                  {alert.whyAlert.map((line, i) => (
                    <li key={i}>{line}</li>
                  ))}
                </ul>
              </div>
              <div>
                <h4 className="font-semibold text-amber-300 mb-1.5">Main risks</h4>
                <ul className="space-y-1.5 text-slate-300 list-disc pl-4">
                  {alert.mainRisks.map((line, i) => (
                    <li key={i}>{line}</li>
                  ))}
                </ul>
              </div>
            </div>

            {/* Interactive Jargon Tooltips */}
            {alert.termsUsed.length > 0 && (
              <div className="mt-3 pt-2.5 border-t border-slate-800/60 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-slate-400">
                <span>Key terms (hover or click):</span>
                {alert.termsUsed.map((term) => (
                  <GlossaryTerm key={term} term={term} />
                ))}
              </div>
            )}
          </article>
        );
      })}
    </div>
  );
};
