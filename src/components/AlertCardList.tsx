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
      <div className="rounded-lg border border-rm-border bg-rm-surface p-6 text-center text-sm text-rm-muted">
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
            className={`rounded-lg border bg-rm-surface p-4 transition-colors ${
              isSelected ? "border-rm-accent/70" : "border-rm-border hover:border-rm-border-strong"
            }`}
          >
            {/* Header Row */}
            <div className="flex flex-wrap items-start justify-between gap-2 pb-3 border-b border-rm-border/80">
              <div>
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <span
                    className={`inline-flex items-center gap-1 font-semibold uppercase tracking-wide ${
                      isBull ? "text-rm-jade-ink" : "text-rm-crimson-ink"
                    }`}
                  >
                    {isBull ? (
                      <ArrowUpRight className="h-3.5 w-3.5" />
                    ) : (
                      <ArrowDownRight className="h-3.5 w-3.5" />
                    )}
                    {alert.direction}
                  </span>
                  <span className="text-rm-border-strong">·</span>
                  <span className="font-mono text-rm-body">
                    {alert.symbol} {alert.timeframe.toUpperCase()}
                  </span>
                  <span className="text-rm-border-strong">·</span>
                  <span className="text-rm-muted">Regime: {alert.regime}</span>
                  {alert.lowLiqChop && (
                    <>
                      <span className="text-rm-border-strong">·</span>
                      <span className="inline-flex items-center gap-1 text-rm-amber-ink font-medium">
                        <AlertTriangle className="h-3 w-3" />
                        LOW_LIQ_CHOP
                      </span>
                    </>
                  )}
                </div>
                <h3 className="mt-1 text-base font-semibold text-rm-ink">
                  {alert.setupName}
                </h3>
              </div>

              <div className="flex items-center gap-2.5">
                <div className="text-right font-mono tabular-nums">
                  <div className="text-[11px] uppercase tracking-wider text-rm-muted">
                    Confluence Score
                  </div>
                  <div className="text-sm font-semibold text-rm-ink">
                    {alert.confidencePct}%
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => onSelectAlert(alert)}
                  className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-xs font-medium transition-colors ${
                    isSelected
                      ? "border-rm-accent bg-rm-accent/15 text-rm-accent-hover"
                      : "border-rm-border-strong bg-rm-header text-rm-body hover:border-rm-accent/50 hover:text-rm-ink"
                  }`}
                >
                  <Crosshair className="h-3.5 w-3.5" />
                  {isSelected ? "On Chart" : "Plot Levels"}
                </button>
              </div>
            </div>

            {/* Key Levels Grid (unboxed hairline divider layout) */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 py-3 border-b border-rm-border/80 font-mono tabular-nums text-xs">
              <div>
                <div className="text-rm-muted font-sans text-[11px]">Reference Close</div>
                <div className="mt-0.5 text-sm font-semibold text-rm-ink">
                  {fmtPrice(alert.entryPrice, alert.symbol)}
                </div>
              </div>
              <div>
                <div className="text-rm-crimson font-sans text-[11px]">Invalidation Level</div>
                <div className="mt-0.5 text-sm font-semibold text-rm-crimson-ink">
                  {fmtPrice(alert.invalidationLevel, alert.symbol)}
                </div>
                <div className="text-[11px] text-rm-muted">
                  Risk {alert.riskDistancePct.toFixed(2)}%
                </div>
              </div>
              <div>
                <div className="text-rm-jade font-sans text-[11px]">Hypothetical 1R</div>
                <div className="mt-0.5 text-sm font-semibold text-rm-jade-ink">
                  {fmtPrice(alert.target1R, alert.symbol)}
                </div>
              </div>
              <div>
                <div className="text-rm-jade font-sans text-[11px]">Hypothetical 2R</div>
                <div className="mt-0.5 text-sm font-semibold text-rm-jade-ink">
                  {fmtPrice(alert.target2R, alert.symbol)}
                </div>
              </div>
            </div>

            {/* Exact Close Invalidation Condition */}
            <div className="py-2.5 border-b border-rm-border/80 text-xs text-rm-body">
              <span className="font-semibold text-rm-crimson-ink">Invalidation condition: </span>
              {alert.invalidationCondition}.
            </div>

            {/* Plain-English Why & Risks */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-3 text-xs leading-relaxed">
              <div>
                <h4 className="font-semibold text-rm-ink mb-1.5">Why this alert?</h4>
                <ul className="space-y-1.5 text-rm-body list-disc pl-4">
                  {alert.whyAlert.map((line, i) => (
                    <li key={i}>{line}</li>
                  ))}
                </ul>
              </div>
              <div>
                <h4 className="font-semibold text-rm-amber-ink mb-1.5">Main risks</h4>
                <ul className="space-y-1.5 text-rm-body list-disc pl-4">
                  {alert.mainRisks.map((line, i) => (
                    <li key={i}>{line}</li>
                  ))}
                </ul>
              </div>
            </div>

            {/* Interactive Jargon Tooltips */}
            {alert.termsUsed.length > 0 && (
              <div className="mt-3 pt-2.5 border-t border-rm-border/60 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-rm-muted">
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
