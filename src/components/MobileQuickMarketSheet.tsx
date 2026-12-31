import React, { useEffect, useMemo, useState } from "react";
import {
  ArrowDownRight,
  ArrowUpRight,
  Check,
  Minus,
  RefreshCw,
  Search,
  Star,
  X,
} from "lucide-react";
import type { Timeframe } from "../quant/types";
import type { WatchlistRadarRow } from "../quant/watchlistRadar";
import { classifyAssetClass } from "../quant/multiAssetQuant";
import {
  loadPinnedSymbols,
  sortSymbolsWithPins,
  togglePinnedSymbol,
  triggerHaptic,
} from "../lib/mobileExperience";
import { DraggableBottomSheet } from "./DraggableBottomSheet";

interface MobileQuickMarketSheetProps {
  open: boolean;
  onClose: () => void;
  symbols: string[];
  selectedSymbol: string;
  onSelectSymbol: (sym: string) => void;
  timeframes: Timeframe[];
  selectedTimeframe: Timeframe;
  onSelectTimeframe: (tf: Timeframe) => void;
  watchlistRows: Record<string, WatchlistRadarRow>;
  scanning: boolean;
  onRefresh: () => void;
  lang: "fa" | "en";
}

function fmtPrice(v: number, sym: string): string {
  if (!Number.isFinite(v)) return "—";
  const prefix = classifyAssetClass(sym) === "FOREX" ? "" : "$";
  const d = v >= 1000 ? 2 : v >= 10 ? 3 : 5;
  return `${prefix}${v.toLocaleString("en-US", {
    minimumFractionDigits: d,
    maximumFractionDigits: d,
  })}`;
}

export const MobileQuickMarketSheet: React.FC<MobileQuickMarketSheetProps> = ({
  open,
  onClose,
  symbols,
  selectedSymbol,
  onSelectSymbol,
  timeframes,
  selectedTimeframe,
  onSelectTimeframe,
  watchlistRows,
  scanning,
  onRefresh,
  lang,
}) => {
  const isFa = lang === "fa";
  const [query, setQuery] = useState("");
  const [pinnedSymbols, setPinnedSymbols] = useState<string[]>(() =>
    loadPinnedSymbols()
  );

  useEffect(() => {
    if (!open) setQuery("");
  }, [open]);

  const orderedSymbols = useMemo(
    () => sortSymbolsWithPins(symbols, pinnedSymbols),
    [symbols, pinnedSymbols]
  );

  const filteredSymbols = useMemo(() => {
    const q = query.trim().toUpperCase();
    if (!q) return orderedSymbols;
    return orderedSymbols.filter((s) => s.toUpperCase().includes(q));
  }, [orderedSymbols, query]);

  const pinnedSet = useMemo(
    () => new Set(pinnedSymbols.map((s) => s.toUpperCase())),
    [pinnedSymbols]
  );

  const header = (
    <div className="flex items-center justify-between gap-3 px-4 pb-3 border-b border-rm-border">
      <div>
        <h2 className="text-sm font-semibold text-rm-ink">
          {isFa ? "انتخاب سریع بازار و تایم‌فریم" : "Switch Market & Timeframe"}
        </h2>
        <p className="text-[11px] text-rm-muted">
          {isFa
            ? "نمادهای دلخواه را ستاره‌دار کنید تا همیشه در بالا بمانند"
            : "Star favorite symbols to pin them to the top"}
        </p>
      </div>
      <button
        type="button"
        onClick={onClose}
        aria-label={isFa ? "بستن" : "Close"}
        className="inline-flex items-center justify-center min-h-[44px] min-w-[44px] rounded-xl text-rm-muted hover:bg-rm-elevated hover:text-rm-ink active:scale-95 transition-transform"
      >
        <X className="h-5 w-5" />
      </button>
    </div>
  );

  const footer = (
    <div className="p-3">
      <button
        type="button"
        onClick={() => {
          triggerHaptic("success");
          onRefresh();
          onClose();
        }}
        disabled={scanning}
        className="w-full min-h-[48px] rounded-xl bg-rm-accent text-rm-accent-contrast text-xs font-semibold inline-flex items-center justify-center gap-2 active:scale-[0.98] transition-transform disabled:opacity-60"
      >
        <RefreshCw className={`h-4 w-4 ${scanning ? "animate-spin" : ""}`} />
        <span>
          {scanning
            ? isFa
              ? "در حال به‌روزرسانی قیمت‌ها..."
              : "Refreshing live prices..."
            : isFa
              ? "به‌روزرسانی لحظه‌ای همه نمادها"
              : "Refresh All Watchlist Prices"}
        </span>
      </button>
    </div>
  );

  return (
    <DraggableBottomSheet
      open={open}
      onClose={onClose}
      ariaLabel={
        isFa ? "انتخاب سریع نماد و تایم‌فریم" : "Quick Market & Timeframe Switcher"
      }
      testId="mobile-quick-market-sheet"
      dir={isFa ? "rtl" : "ltr"}
      maxHeightRatio={0.84}
      header={header}
      footer={footer}
    >
      {/* Timeframe Segmented Row (Thumb-Friendly 44px Height) */}
      <div className="px-4 py-3 border-b border-rm-border bg-rm-canvas/40 space-y-2">
        <div className="text-[11px] font-medium text-rm-muted">
          {isFa ? "تایم‌فریم تحلیل" : "Analysis Timeframe"}
        </div>
        <div
          dir="ltr"
          className="grid gap-1.5"
          style={{
            gridTemplateColumns: `repeat(${Math.max(1, timeframes.length)}, minmax(0, 1fr))`,
          }}
        >
          {timeframes.map((tf) => {
            const active = tf === selectedTimeframe;
            return (
              <button
                key={tf}
                type="button"
                onClick={() => {
                  triggerHaptic("tap");
                  onSelectTimeframe(tf);
                }}
                data-testid={`mobile-sheet-tf-${tf}`}
                className={`min-h-[44px] rounded-xl font-mono text-xs font-semibold uppercase transition-colors active:scale-[0.97] ${
                  active
                    ? "bg-rm-accent text-rm-accent-contrast"
                    : "border border-rm-border bg-rm-surface text-rm-body hover:text-rm-ink"
                }`}
              >
                {tf}
              </button>
            );
          })}
        </div>
      </div>

      {/* Search Input when Watchlist has multiple items */}
      {symbols.length > 5 && (
        <div className="px-4 pt-3">
          <div className="relative flex items-center">
            <Search className="h-4 w-4 text-rm-muted absolute start-3 pointer-events-none" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={
                isFa
                  ? "جستجوی نماد (مثلاً XAUUSD یا BTC)..."
                  : "Filter symbol (e.g. XAUUSD, BTC)..."
              }
              className="w-full min-h-[44px] rounded-xl border border-rm-border bg-rm-canvas ps-9 pe-3 text-sm text-rm-ink placeholder:text-rm-subtle focus:border-rm-accent focus:outline-none"
            />
          </div>
        </div>
      )}

      {/* Watchlist Symbol Rows (58px touch height + Pin Star) */}
      <div className="px-3 py-2 divide-y divide-rm-border/60">
        {filteredSymbols.map((sym) => {
          const active = sym === selectedSymbol;
          const pinned = pinnedSet.has(sym.toUpperCase());
          const row = watchlistRows[sym];
          const isGold =
            sym === "XAUUSD" || sym.startsWith("PAXG") || sym.startsWith("XAUT");
          const action = row?.action;
          const ActionIcon =
            action === "BUY"
              ? ArrowUpRight
              : action === "SELL"
                ? ArrowDownRight
                : Minus;
          const actionColor =
            action === "BUY"
              ? "text-rm-jade"
              : action === "SELL"
                ? "text-rm-crimson"
                : "text-rm-muted";
          const actionLabel =
            action === "BUY"
              ? isFa
                ? "خرید"
                : "BUY"
              : action === "SELL"
                ? isFa
                  ? "فروش"
                  : "SELL"
                : isFa
                  ? "صبر"
                  : "WAIT";

          return (
            <div
              key={sym}
              className={`flex items-center gap-1 rounded-xl transition-colors ${
                active ? "bg-rm-elevated/90" : "hover:bg-rm-elevated/50"
              }`}
            >
              <button
                type="button"
                onClick={() => {
                  triggerHaptic("tap");
                  setPinnedSymbols((prev) => togglePinnedSymbol(prev, sym));
                }}
                aria-label={
                  pinned
                    ? isFa
                      ? `برداشتن سنجاق ${sym}`
                      : `Unpin ${sym}`
                    : isFa
                      ? `سنجاق کردن ${sym}`
                      : `Pin ${sym}`
                }
                className={`inline-flex items-center justify-center min-h-[44px] min-w-[40px] rounded-xl active:scale-90 transition-transform ${
                  pinned ? "text-rm-accent" : "text-rm-subtle hover:text-rm-muted"
                }`}
              >
                <Star className={`h-4 w-4 ${pinned ? "fill-current" : ""}`} />
              </button>

              <button
                type="button"
                onClick={() => {
                  triggerHaptic("tap");
                  onSelectSymbol(sym);
                  onClose();
                }}
                data-testid={`mobile-sheet-symbol-${sym}`}
                className="flex-1 min-w-0 min-h-[58px] pe-3 py-2.5 flex items-center justify-between gap-3 text-start active:opacity-80"
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  <span
                    className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border font-mono text-[11px] font-bold ${
                      active
                        ? "border-rm-accent bg-rm-accent/15 text-rm-accent"
                        : isGold
                          ? "border-rm-accent/35 bg-rm-canvas text-rm-accent"
                          : "border-rm-border bg-rm-canvas text-rm-body"
                    }`}
                  >
                    {sym.slice(0, 3)}
                  </span>
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <span
                        dir="ltr"
                        className="font-mono text-sm font-semibold text-rm-ink"
                      >
                        {sym}
                      </span>
                      {active && <Check className="h-4 w-4 text-rm-accent shrink-0" />}
                    </div>
                    <div className="text-[11px] text-rm-muted truncate">
                      {row ? (
                        <span
                          className={`inline-flex items-center gap-1 font-medium ${actionColor}`}
                        >
                          <ActionIcon className="h-3 w-3" />
                          <span>{actionLabel}</span>
                          <span className="text-rm-subtle">·</span>
                          <span
                            dir="ltr"
                            className="font-mono tabular-nums text-rm-muted"
                          >
                            {Math.round(row.confidenceScore)}%
                          </span>
                        </span>
                      ) : (
                        <span>
                          {classifyAssetClass(sym) === "GOLD"
                            ? isFa
                              ? "طلای جهانی"
                              : "Gold Spot"
                            : classifyAssetClass(sym) === "FOREX"
                              ? isFa
                                ? "جفت‌ارز فارکس"
                                : "Forex Pair"
                              : isFa
                                ? "رمزارز"
                                : "Crypto Asset"}
                        </span>
                      )}
                    </div>
                  </div>
                </div>

                {row ? (
                  <div dir="ltr" className="text-end shrink-0">
                    <div className="font-mono text-sm font-semibold tabular-nums text-rm-ink">
                      {fmtPrice(row.price, sym)}
                    </div>
                    <div
                      className={`font-mono text-xs tabular-nums font-medium ${
                        row.changePct >= 0 ? "text-rm-jade" : "text-rm-crimson"
                      }`}
                    >
                      {row.changePct >= 0 ? "+" : ""}
                      {row.changePct.toFixed(2)}%
                    </div>
                  </div>
                ) : (
                  <span className="text-[11px] text-rm-subtle shrink-0">
                    {isFa ? "انتخاب" : "Select"}
                  </span>
                )}
              </button>
            </div>
          );
        })}
        {filteredSymbols.length === 0 && (
          <div className="py-8 text-center text-xs text-rm-muted">
            {isFa ? "نمادی با این نام یافت نشد." : "No matching symbol found."}
          </div>
        )}
      </div>
    </DraggableBottomSheet>
  );
};
