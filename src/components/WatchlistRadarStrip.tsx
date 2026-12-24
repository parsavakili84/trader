import React from "react";
import { Radar, RefreshCw, TrendingUp, TrendingDown, MinusCircle } from "lucide-react";
import type { WatchlistRadarRow } from "../quant/watchlistRadar";
import type { MarketRegime, Timeframe } from "../quant/types";
import { classifyAssetClass } from "../quant/multiAssetQuant";

interface WatchlistRadarStripProps {
  symbols: string[];
  rows: Record<string, WatchlistRadarRow>;
  selectedSymbol: string;
  timeframe: Timeframe;
  scanning: boolean;
  lastScannedUtc: string | null;
  lang: "en" | "fa";
  onSelectSymbol: (symbol: string) => void;
  onRefresh: () => void;
}

function fmtPrice(p: number): string {
  if (!Number.isFinite(p) || p <= 0) return "—";
  const d = p >= 1000 ? 2 : p >= 10 ? 3 : 5;
  return p.toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d });
}

function fmtRegimeShort(regime: MarketRegime, lowLiqChop: boolean, isFa: boolean): string {
  if (lowLiqChop) return isFa ? "کم‌حجم" : "CHOP";
  if (regime === "TRENDING_BULL") return isFa ? "روند صعودی" : "TREND ↑";
  if (regime === "TRENDING_BEAR") return isFa ? "روند نزولی" : "TREND ↓";
  if (regime === "HIGH_VOL_SHOCK") return isFa ? "نوسان شدید" : "SHOCK";
  if (regime === "SQUEEZE") return isFa ? "فشردگی" : "SQUEEZE";
  return isFa ? "رنج" : "RANGE";
}

function fmtUtcClock(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const hh = String(d.getUTCHours()).padStart(2, "0");
  const mm = String(d.getUTCMinutes()).padStart(2, "0");
  return `${hh}:${mm} UTC`;
}

export const WatchlistRadarStrip: React.FC<WatchlistRadarStripProps> = ({
  symbols,
  rows,
  selectedSymbol,
  timeframe,
  scanning,
  lastScannedUtc,
  lang,
  onSelectSymbol,
  onRefresh,
}) => {
  const isFa = lang === "fa";
  const uniqueSymbols = symbols.slice(0, 6);

  if (uniqueSymbols.length === 0) return null;

  return (
    <section
      aria-label={isFa ? "رادار چندنمادی واچ‌لیست" : "Multi-symbol watchlist radar"}
      data-testid="watchlist-radar-strip"
      className="rounded-lg border border-[#2F2A24] bg-[#1A1816] px-3 py-2 space-y-2"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-[11px] font-semibold text-[#F2ECE1]">
          <Radar className="h-3.5 w-3.5 text-[#D4A44A] shrink-0" />
          <span>{isFa ? "رادار واچ‌لیست زنده" : "Watchlist Radar"}</span>
          <span
            dir="ltr"
            className="rounded border border-[#2F2A24] bg-[#121110] px-1.5 py-0.5 font-mono text-[10px] font-normal uppercase text-[#A69B8A]"
          >
            {timeframe}
          </span>
          {lastScannedUtc && (
            <span dir="ltr" className="text-[10.5px] font-mono font-normal text-[#847A6C]">
              {fmtUtcClock(lastScannedUtc)}
            </span>
          )}
        </div>

        <button
          type="button"
          onClick={onRefresh}
          disabled={scanning}
          data-testid="watchlist-radar-refresh-btn"
          className="inline-flex items-center gap-1 rounded border border-[#2F2A24] bg-[#121110] px-2 py-0.5 text-[10.5px] font-medium text-[#D6CCBD] hover:border-[#D4A44A]/60 hover:text-[#E2B862] disabled:opacity-50 transition-colors"
        >
          <RefreshCw className={`h-3 w-3 ${scanning ? "animate-spin text-[#D4A44A]" : ""}`} />
          <span>{scanning ? (isFa ? "در حال اسکن" : "Scanning") : isFa ? "اسکن واچ‌لیست" : "Rescan"}</span>
        </button>
      </div>

      <div className="flex items-stretch gap-2 overflow-x-auto pb-0.5">
        {uniqueSymbols.map((sym) => {
          const row = rows[sym];
          const isActive = sym === selectedSymbol;
          const isGold = sym === "XAUUSD" || sym.startsWith("PAXG") || sym.startsWith("XAUT");

          const actionClass =
            row?.action === "BUY"
              ? "border-[#2F9E7F]/45 bg-[#2F9E7F]/12 text-[#66D1B0]"
              : row?.action === "SELL"
                ? "border-[#C85A4E]/45 bg-[#C85A4E]/12 text-[#E68A80]"
                : "border-[#2F2A24] bg-[#221F1C] text-[#D6CCBD]";

          const borderClass = isActive
            ? isGold
              ? "border-[#D4A44A]/70 bg-[#D4A44A]/10"
              : "border-[#2F9E7F]/70 bg-[#2F9E7F]/10"
            : "border-[#2F2A24] bg-[#141210] hover:border-[#4A4238] hover:bg-[#1E1B18]";

          return (
            <button
              key={sym}
              type="button"
              onClick={() => onSelectSymbol(sym)}
              data-testid={`watchlist-radar-row-${sym}`}
              aria-pressed={isActive}
              className={`group flex min-w-[200px] flex-1 flex-col justify-between gap-1.5 rounded-md border px-2.5 py-2 text-start transition-colors ${borderClass}`}
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 min-w-0">
                  <span
                    className={`h-1.5 w-1.5 rounded-full shrink-0 ${
                      isActive
                        ? isGold
                          ? "bg-[#D4A44A]"
                          : "bg-[#2F9E7F]"
                        : "bg-[#574F45] group-hover:bg-[#A69B8A]"
                    }`}
                  />
                  <span
                    dir="ltr"
                    className={`text-xs font-mono font-semibold truncate ${
                      isActive ? (isGold ? "text-[#E2B862]" : "text-[#4CC3A1]") : "text-[#F2ECE1]"
                    }`}
                  >
                    {sym}
                  </span>
                  {row?.dataSource === "demo" && (
                    <span className="text-[9px] font-mono uppercase text-[#D18A3B]">
                      DEMO
                    </span>
                  )}
                </div>

                {row && !row.error ? (
                  <span
                    dir="ltr"
                    className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[10px] font-mono font-semibold shrink-0 ${actionClass}`}
                  >
                    {row.action === "BUY" ? (
                      <TrendingUp className="h-2.5 w-2.5" />
                    ) : row.action === "SELL" ? (
                      <TrendingDown className="h-2.5 w-2.5" />
                    ) : (
                      <MinusCircle className="h-2.5 w-2.5" />
                    )}
                    {row.action} {row.confidenceScore}
                  </span>
                ) : (
                  <span className="text-[10px] font-mono text-[#847A6C]">
                    {row?.error ? (isFa ? "خطا" : "ERR") : "···"}
                  </span>
                )}
              </div>

              <div className="flex items-baseline justify-between gap-2">
                <div dir="ltr" className="flex items-baseline gap-1.5 font-mono tabular-nums">
                  <span className="text-xs font-semibold text-[#F2ECE1]">
                    {row && !row.error
                      ? `${classifyAssetClass(sym) === "FOREX" ? "" : "$"}${fmtPrice(row.price)}`
                      : "—"}
                  </span>
                  {row && !row.error && (
                    <span
                      className={`text-[10.5px] font-medium ${
                        row.changePct >= 0 ? "text-[#2F9E7F]" : "text-[#C85A4E]"
                      }`}
                    >
                      {row.changePct >= 0 ? "+" : ""}
                      {row.changePct.toFixed(2)}%
                    </span>
                  )}
                </div>

                {row && !row.error ? (
                  <div className="flex items-center gap-1.5 text-[10px] font-mono text-[#A69B8A] whitespace-nowrap">
                    <span className={row.lowLiqChop ? "text-[#D18A3B]" : ""}>
                      {fmtRegimeShort(row.regime, row.lowLiqChop, isFa)}
                    </span>
                    {row.rsi14 !== null && (
                      <span dir="ltr" className="text-[#847A6C]">
                        RSI {row.rsi14.toFixed(0)}
                      </span>
                    )}
                  </div>
                ) : (
                  <span className="text-[10px] text-[#847A6C]">
                    {scanning ? (isFa ? "در حال بررسی..." : "Scanning...") : "—"}
                  </span>
                )}
              </div>
            </button>
          );
        })}
      </div>
    </section>
  );
};
