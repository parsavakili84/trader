/**
 * Modular Overview Deep-Inspection Bar (Zone 3).
 *
 * All 5 deep-inspection panels are strictly lazy-loaded on demand so the initial
 * Overview bundle stays lightweight and fast on mobile and desktop.
 */

import React, { Suspense, lazy } from "react";
import { ChevronDown, ChevronUp } from "lucide-react";
import type { AatStatusPayload } from "../aat/types";
import type { ArenaPosition, ArenaStatePayload } from "../quant/arenaTypes";
import type { FvgStateDto } from "../lib/fvgApi";
import type { MirzaBotLiveSummary } from "./MirzaBotView";
import type { ArenaChampionAdvisoryInfo } from "./ExecutiveDecisionBanner";
import type { LiquidityGrabAnalysis } from "../quant/liquidityGrab";
import type { WatchlistRadarRow } from "../quant/watchlistRadar";
import type {
  PaperTrade,
  PaperTradeSummary,
  RiskCalcSettings,
} from "../quant/paperAndRisk";
import type {
  AlertCard,
  AnalysisSnapshot,
  ConfluenceVerdict,
  GoldMacroSnapshot,
  MtfAlignmentSummary,
  MultiAssetQuantSummary,
  Timeframe,
} from "../quant/types";

export type OverviewDeepTab = "closed" | "decision" | "bots" | "mtf" | "quant" | "orderbook";

const ExecutiveDecisionBanner = lazy(() =>
  import("./ExecutiveDecisionBanner").then((m) => ({ default: m.ExecutiveDecisionBanner }))
);
const UnifiedBotStatusStrip = lazy(() =>
  import("./UnifiedBotStatusStrip").then((m) => ({ default: m.UnifiedBotStatusStrip }))
);
const WatchlistRadarStrip = lazy(() =>
  import("./WatchlistRadarStrip").then((m) => ({ default: m.WatchlistRadarStrip }))
);
const MtfAlignmentStrip = lazy(() =>
  import("./MtfAlignmentStrip").then((m) => ({ default: m.MtfAlignmentStrip }))
);
const AlertCardList = lazy(() =>
  import("./AlertCardList").then((m) => ({ default: m.AlertCardList }))
);
const ConfluenceVerdictPanel = lazy(() =>
  import("./ConfluenceVerdictPanel").then((m) => ({ default: m.ConfluenceVerdictPanel }))
);
const MultiAssetQuantPanel = lazy(() =>
  import("./MultiAssetQuantPanel").then((m) => ({ default: m.MultiAssetQuantPanel }))
);
const LiveOrderBookPanel = lazy(() =>
  import("./LiveOrderBookPanel").then((m) => ({ default: m.LiveOrderBookPanel }))
);

export interface OverviewDeepDiveSectionProps {
  lang: "en" | "fa";
  overviewDeepTab: OverviewDeepTab;
  onChangeTab: (tab: OverviewDeepTab) => void;
  snapshot: AnalysisSnapshot;
  confluence: ConfluenceVerdict | null;
  macro: GoldMacroSnapshot | null;
  riskSettings: RiskCalcSettings;
  onUpdateRiskSettings: (next: RiskCalcSettings) => void;
  paperTrades: PaperTrade[];
  paperSummary: PaperTradeSummary;
  onClosePaperTrade: (tradeId: string) => void;
  onClearClosedTrades: () => void;
  resolvedMultiAssetQuant: MultiAssetQuantSummary | null;
  arenaChampionAdvisory: ArenaChampionAdvisoryInfo | null;
  onOpenArena: () => void;
  onInspectChampionPosition: (pos: ArenaPosition) => void;
  aatStatus: AatStatusPayload | null;
  arenaState: ArenaStatePayload | null;
  fvgState: FvgStateDto | null;
  mirzaSummary: MirzaBotLiveSummary | null;
  onNavigateBot: (tab: "aat" | "arena" | "fvg" | "mirza") => void;
  onOpenAnalytics: () => void;
  onPauseFvgAll: () => void;
  watchlistSymbols: string[];
  watchlistRows: Record<string, WatchlistRadarRow>;
  selectedSymbol: string;
  selectedTimeframe: Timeframe;
  watchlistScanning: boolean;
  watchlistLastUtc: string | null;
  onSelectWatchlistSymbol: (symbol: string) => void;
  onRefreshWatchlist: () => void;
  lgOverview: LiquidityGrabAnalysis;
  mtfAlignment: MtfAlignmentSummary | null;
  mtfLoading: boolean;
  primaryAlert: AlertCard | null;
  alternateAlerts: AlertCard[];
  highlightedAlertId: string | null;
  onSelectAlert: (alert: AlertCard) => void;
  showAltScenarios: boolean;
  onToggleAltScenarios: () => void;
}

export const OverviewDeepDiveSection: React.FC<OverviewDeepDiveSectionProps> = ({
  lang,
  overviewDeepTab,
  onChangeTab,
  snapshot,
  confluence,
  macro,
  riskSettings,
  onUpdateRiskSettings,
  paperTrades,
  paperSummary,
  onClosePaperTrade,
  onClearClosedTrades,
  resolvedMultiAssetQuant,
  arenaChampionAdvisory,
  onOpenArena,
  onInspectChampionPosition,
  aatStatus,
  arenaState,
  fvgState,
  mirzaSummary,
  onNavigateBot,
  onOpenAnalytics,
  onPauseFvgAll,
  watchlistSymbols,
  watchlistRows,
  selectedSymbol,
  selectedTimeframe,
  watchlistScanning,
  watchlistLastUtc,
  onSelectWatchlistSymbol,
  onRefreshWatchlist,
  lgOverview,
  mtfAlignment,
  mtfLoading,
  primaryAlert,
  alternateAlerts,
  highlightedAlertId,
  onSelectAlert,
  showAltScenarios,
  onToggleAltScenarios,
}) => {
  const isFa = lang === "fa";

  const deepTabs: Array<{
    id: Exclude<OverviewDeepTab, "closed">;
    labelFa: string;
    labelEn: string;
    meta: string;
  }> = [
    {
      id: "decision",
      labelFa: "تحلیل تصمیم و معاملات آزمایشی",
      labelEn: "Decision & Paper Trades",
      meta: `${paperTrades.length}`,
    },
    {
      id: "orderbook",
      labelFa: "عمق بازار زنده L2",
      labelEn: "Live Order Book L2",
      meta: "DOM",
    },
    {
      id: "bots",
      labelFa: "وضعیت ربات‌ها و واچ‌لیست",
      labelEn: "Bots & Watchlist",
      meta: `${watchlistSymbols.length}`,
    },
    {
      id: "mtf",
      labelFa: "مولتی‌تایم‌فریم و چک‌لیست ستاپ",
      labelEn: "MTF & 3-Step Setup",
      meta: `${lgOverview.confluenceScore}/3`,
    },
    {
      id: "quant",
      labelFa: "همگرایی ۴ رکن و کوانت",
      labelEn: "Confluence & Quant",
      meta: confluence ? `${confluence.score}/100` : "—",
    },
  ];

  const loadingFallback = (
    <div className="rounded-lg border border-rm-border bg-rm-canvas p-6 text-center text-xs text-rm-muted">
      {isFa ? "در حال بارگذاری جزئیات..." : "Loading details..."}
    </div>
  );

  return (
    <section
      data-testid="overview-deep-dive"
      className="rounded-xl border border-rm-border bg-rm-surface overflow-hidden"
    >
      <div
        role="tablist"
        aria-label={isFa ? "جزئیات عمیق نمای کلی" : "Overview deep inspection"}
        className="flex items-center justify-between gap-2 px-2.5 sm:px-3 py-2 bg-rm-header/50"
      >
        <div className="flex flex-nowrap sm:flex-wrap items-center gap-1 overflow-x-auto no-scrollbar min-w-0 flex-1">
          {deepTabs.map((tab) => {
            const active = overviewDeepTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                data-testid={`overview-deep-tab-${tab.id}`}
                onClick={() => onChangeTab(active ? "closed" : tab.id)}
                className={`inline-flex items-center gap-1.5 rounded-md px-2.5 sm:px-3 min-h-[34px] text-xs font-medium whitespace-nowrap shrink-0 transition-colors ${
                  active
                    ? "bg-rm-accent text-rm-accent-contrast font-semibold"
                    : "text-rm-body hover:bg-rm-elevated hover:text-rm-ink"
                }`}
              >
                <span>{isFa ? tab.labelFa : tab.labelEn}</span>
                <span
                  dir="ltr"
                  className={`font-mono text-[10.5px] tabular-nums ${
                    active ? "opacity-90" : "text-rm-subtle"
                  }`}
                >
                  {tab.meta}
                </span>
              </button>
            );
          })}
        </div>

        {overviewDeepTab !== "closed" && (
          <button
            type="button"
            onClick={() => onChangeTab("closed")}
            className="inline-flex items-center gap-1 rounded-md px-2 min-h-[34px] text-[11px] font-medium text-rm-muted hover:bg-rm-elevated hover:text-rm-ink whitespace-nowrap shrink-0 transition-colors"
          >
            <span className="hidden sm:inline">{isFa ? "بستن جزئیات" : "Collapse"}</span>
            <ChevronUp className="h-3.5 w-3.5" />
          </button>
        )}
      </div>

      {overviewDeepTab !== "closed" && (
        <Suspense fallback={<div className="border-t border-rm-border p-4">{loadingFallback}</div>}>
          {overviewDeepTab === "decision" && (
            <div className="border-t border-rm-border p-4">
              <ExecutiveDecisionBanner
                snapshot={snapshot}
                confluence={confluence}
                macro={macro}
                lang={lang}
                riskSettings={riskSettings}
                onUpdateRiskSettings={onUpdateRiskSettings}
                paperTrades={paperTrades}
                paperSummary={paperSummary}
                onClosePaperTrade={onClosePaperTrade}
                onClearClosedTrades={onClearClosedTrades}
                crossRisk={resolvedMultiAssetQuant?.risk ?? null}
                arenaChampion={arenaChampionAdvisory}
                onOpenArena={onOpenArena}
                onInspectChampionPosition={onInspectChampionPosition}
              />
            </div>
          )}

          {overviewDeepTab === "bots" && (
            <div className="border-t border-rm-border p-4 space-y-4">
              <UnifiedBotStatusStrip
                aatStatus={aatStatus}
                arenaState={arenaState}
                fvgState={fvgState}
                mirzaSummary={mirzaSummary}
                lang={lang}
                onNavigate={onNavigateBot}
                onOpenAnalytics={onOpenAnalytics}
                onPauseFvgAll={onPauseFvgAll}
              />
              <WatchlistRadarStrip
                symbols={watchlistSymbols}
                rows={watchlistRows}
                selectedSymbol={selectedSymbol}
                timeframe={selectedTimeframe}
                scanning={watchlistScanning}
                lastScannedUtc={watchlistLastUtc}
                lang={lang}
                onSelectSymbol={onSelectWatchlistSymbol}
                onRefresh={onRefreshWatchlist}
              />
            </div>
          )}

          {overviewDeepTab === "mtf" && (
            <div className="border-t border-rm-border p-4 space-y-4">
              <div data-testid="overview-setup-checklist" className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span className="font-semibold text-rm-ink">
                    {isFa
                      ? "چک‌لیست ۳ مرحله‌ای ستاپ (گرب نقدینگی · BOS · FVG)"
                      : "3-Step Trade Logic (Liquidity Grab · BOS · FVG)"}
                  </span>
                  <span className="font-mono tabular-nums text-[11px] text-rm-muted">
                    {isFa
                      ? `${lgOverview.confluenceScore} از ۳ شرط فعال`
                      : `${lgOverview.confluenceScore}/3 steps aligned`}
                  </span>
                </div>
                <div className="grid grid-cols-1 md:grid-cols-3 divide-y md:divide-y-0 md:divide-x divide-rm-border rounded-lg border border-rm-border bg-rm-canvas">
                  {lgOverview.checklist.map((step) => (
                    <div key={step.id} className="px-3.5 py-2.5 space-y-0.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-rm-ink">
                          {isFa ? step.titleFa : step.titleEn}
                        </span>
                        <span
                          className={`text-xs font-mono font-bold ${
                            step.done ? "text-rm-jade" : "text-rm-subtle"
                          }`}
                        >
                          {step.done ? (isFa ? "تایید" : "OK") : "—"}
                        </span>
                      </div>
                      <div className="text-[11px] font-mono tabular-nums text-rm-muted truncate">
                        {isFa ? step.detailFa : step.detailEn}
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              <MtfAlignmentStrip alignment={mtfAlignment} loading={mtfLoading} lang={lang} />

              {primaryAlert && (
                <div dir="ltr">
                  <AlertCardList
                    alerts={[primaryAlert]}
                    highlightedAlertId={highlightedAlertId}
                    onSelectAlert={onSelectAlert}
                  />
                </div>
              )}

              {alternateAlerts.length > 0 && (
                <div className="border-t border-rm-border pt-3 space-y-2">
                  <button
                    type="button"
                    data-testid="toggle-alt-scenarios-btn"
                    onClick={onToggleAltScenarios}
                    className="inline-flex items-center gap-1.5 text-xs font-medium text-rm-muted hover:text-rm-ink transition-colors"
                  >
                    <span>
                      {isFa
                        ? `سناریوهای جایگزین و خلاف‌روند (${alternateAlerts.length})`
                        : `Alternate / Counter-Verdict Scenarios (${alternateAlerts.length})`}
                    </span>
                    {showAltScenarios ? (
                      <ChevronUp className="h-3.5 w-3.5" />
                    ) : (
                      <ChevronDown className="h-3.5 w-3.5" />
                    )}
                  </button>
                  {showAltScenarios && (
                    <div dir="ltr" data-testid="alt-scenarios-content">
                      <AlertCardList
                        alerts={alternateAlerts}
                        highlightedAlertId={highlightedAlertId}
                        onSelectAlert={onSelectAlert}
                      />
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {overviewDeepTab === "quant" && (
            <div
              className="border-t border-rm-border p-4 space-y-4"
              data-testid="confluence-details-content"
            >
              {confluence && (
                <ConfluenceVerdictPanel
                  symbol={snapshot.symbol}
                  timeframe={snapshot.timeframe}
                  verdict={confluence}
                  lang={lang}
                />
              )}
              {resolvedMultiAssetQuant && (
                <MultiAssetQuantPanel
                  symbol={snapshot.symbol}
                  quant={resolvedMultiAssetQuant}
                  lang={lang}
                />
              )}
              <p className="text-[11px] text-rm-muted pt-1 border-t border-rm-border">
                {isFa
                  ? "توجه: پروفایل حجم (POC/VAH/VAL) تقریب مشتق‌شده از کندل‌های OHLCV است و داده مستقیم نوار صرافی (Tape) نیست."
                  : "Note: Volume Profile (POC/VAH/VAL) is an OHLCV-derived approximation, not exchange tape."}
              </p>
            </div>
          )}

          {overviewDeepTab === "orderbook" && (
            <div className="border-t border-rm-border p-4" data-testid="overview-orderbook-panel">
              <LiveOrderBookPanel symbol={snapshot.symbol} lang={lang} />
            </div>
          )}
        </Suspense>
      )}
    </section>
  );
};
