import React, { useCallback, useEffect, useMemo, useState } from "react";
import { BookOpen, Pause, Play, RefreshCw } from "lucide-react";
import {
  computeOrderBookAnalytics,
  type OrderBookRawLevel,
} from "../quant/openTickEngine";
import { useMobileNetworkProfile } from "../lib/mobileExperience";

interface OrderBookApiResponse {
  ok: boolean;
  symbol?: string;
  bookSymbol?: string;
  isGoldProxy?: boolean;
  venue?: string;
  fetchedAtUtc?: string;
  bids?: OrderBookRawLevel[];
  asks?: OrderBookRawLevel[];
  reason?: string;
}

interface LiveOrderBookPanelProps {
  symbol: string;
  lang: "fa" | "en";
}

function fmtPrice(p: number): string {
  if (!Number.isFinite(p)) return "—";
  const d = p >= 1000 ? 2 : p >= 10 ? 3 : 5;
  return p.toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d });
}

function fmtSpread(spread: number, refPrice: number): string {
  if (!Number.isFinite(spread)) return "—";
  const baseDec = refPrice >= 1000 ? 2 : refPrice >= 10 ? 3 : 5;
  const d = spread > 0 && spread < Math.pow(10, -baseDec) ? Math.min(6, baseDec + 2) : baseDec;
  return spread.toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d });
}

function fmtSize(s: number): string {
  if (!Number.isFinite(s)) return "—";
  if (s >= 1000) return `${(s / 1000).toFixed(2)}k`;
  if (s >= 10) return s.toFixed(2);
  return s.toFixed(4);
}

/**
 * OpenTick-inspired Live L2 Depth of Market (DOM) Ladder:
 * Shows 12-level cumulative bid/ask liquidity, real-time spread (absolute & bps),
 * and Order Book Imbalance % from live exchange feeds.
 */
export const LiveOrderBookPanel: React.FC<LiveOrderBookPanelProps> = ({
  symbol,
  lang,
}) => {
  const isFa = lang === "fa";
  const networkProfile = useMobileNetworkProfile();
  const [data, setData] = useState<OrderBookApiResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [livePoll, setLivePoll] = useState(true);

  const fetchBook = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch(
        `/api/orderbook?symbol=${encodeURIComponent(symbol)}`,
        { credentials: "include" }
      );
      if (!res.ok) {
        setData({ ok: false, reason: `HTTP ${res.status}` });
        return;
      }
      const json = (await res.json()) as OrderBookApiResponse;
      setData(json);
    } catch {
      setData({
        ok: false,
        reason: isFa
          ? "عدم دسترسی به فید زنده عمق بازار."
          : "Live order book feed unreachable.",
      });
    } finally {
      setLoading(false);
    }
  }, [symbol, isFa]);

  useEffect(() => {
    void fetchBook();
  }, [fetchBook]);

  useEffect(() => {
    if (!livePoll) return;
    const intervalMs = networkProfile.isConstrained ? 12_000 : 5_000;
    const id = window.setInterval(() => {
      if (typeof document !== "undefined" && document.hidden) return;
      void fetchBook();
    }, intervalMs);
    return () => window.clearInterval(id);
  }, [livePoll, fetchBook, networkProfile.isConstrained]);

  const analytics = useMemo(() => {
    if (!data?.ok || !data.bids || !data.asks) return null;
    return computeOrderBookAnalytics(data.bids, data.asks, 10);
  }, [data]);

  const imbalancePct = analytics ? analytics.imbalance * 100 : 0;
  const bidSharePct = analytics
    ? Math.max(5, Math.min(95, 50 + analytics.imbalance * 50))
    : 50;

  return (
    <div
      data-testid="live-orderbook-panel"
      dir={isFa ? "rtl" : "ltr"}
      className="space-y-3"
    >
      {/* Header Row */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <BookOpen className="h-4 w-4 text-rm-accent shrink-0" />
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h3 className="text-xs sm:text-sm font-semibold text-rm-ink truncate">
                {isFa ? "عمق بازار زنده (L2 Order Book)" : "Live L2 Depth of Market (DOM)"}
              </h3>
              {data?.bookSymbol && (
                <span
                  dir="ltr"
                  className="font-mono text-[10.5px] text-rm-accent shrink-0"
                >
                  {data.bookSymbol} · {data.venue}
                </span>
              )}
            </div>
            {data?.isGoldProxy && (
              <p className="text-[10.5px] text-rm-muted">
                {isFa
                  ? "نمایش عمق نقدینگی لحظه‌ای اسپات طلای PAXGUSDT (معادل اونس جهانی طلا)"
                  : "Showing live spot gold L2 liquidity via PAXGUSDT (1:1 gold-backed proxy)"}
              </p>
            )}
          </div>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={() => setLivePoll((v) => !v)}
            className="inline-flex items-center gap-1 rounded-md border border-rm-border bg-rm-canvas px-2.5 min-h-[34px] text-[11px] font-medium text-rm-body hover:text-rm-ink"
          >
            {livePoll ? (
              <Pause className="h-3 w-3 text-rm-accent" />
            ) : (
              <Play className="h-3 w-3 text-rm-jade" />
            )}
            <span>{livePoll ? (isFa ? "زنده" : "Live") : isFa ? "متوقف" : "Paused"}</span>
          </button>
          <button
            type="button"
            onClick={() => void fetchBook()}
            disabled={loading}
            aria-label={isFa ? "به‌روزرسانی عمق بازار" : "Refresh order book"}
            className="inline-flex items-center justify-center rounded-md border border-rm-border bg-rm-canvas min-h-[34px] min-w-[34px] text-rm-muted hover:text-rm-ink disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
          </button>
        </div>
      </div>

      {/* Unsupported or Offline Honest State */}
      {!analytics ? (
        <div className="rounded-lg border border-rm-border bg-rm-canvas/60 p-4 text-center text-xs text-rm-muted">
          {loading
            ? isFa
              ? "در حال دریافت عمق بازار زنده..."
              : "Loading live L2 order book..."
            : isFa
              ? "دفتر سفارشات عمومی L2 برای نمادهای کریپتو و طلا (XAUUSD / PAXG) فعال است و برای جفت‌ارزهای OTC فارکس فید عمومی صرافی وجود ندارد."
              : data?.reason ||
                "Public exchange L2 depth is available for Crypto & Gold (PAXG) pairs."}
        </div>
      ) : (
        <div className="space-y-3">
          {/* OpenTick-Style Spread & Order-Book Imbalance Bar */}
          <div className="rounded-lg border border-rm-border bg-rm-canvas/70 p-2.5 sm:p-3 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="flex items-center gap-3 font-mono tabular-nums">
                <span className="text-rm-muted">
                  {isFa ? "اسپرد:" : "Spread:"}{" "}
                  <strong dir="ltr" className="text-rm-ink">
                    ${fmtSpread(analytics.spread, analytics.midPrice)} ({analytics.spreadBps.toFixed(2)} bps)
                  </strong>
                </span>
              </div>
              <div className="flex items-center gap-1.5 font-mono tabular-nums">
                <span className="text-rm-muted">
                  {isFa ? "تراز خرید/فروش:" : "Imbalance:"}
                </span>
                <span
                  dir="ltr"
                  className={`font-semibold ${
                    imbalancePct >= 10
                      ? "text-rm-jade"
                      : imbalancePct <= -10
                        ? "text-rm-crimson"
                        : "text-rm-body"
                  }`}
                >
                  {imbalancePct >= 0 ? "+" : ""}
                  {imbalancePct.toFixed(1)}%
                </span>
              </div>
            </div>

            <div
              dir="ltr"
              className="flex h-2 w-full overflow-hidden rounded-full bg-rm-crimson/35"
              aria-label={`Bid share ${bidSharePct.toFixed(0)}%`}
            >
              <div
                className="bg-rm-jade transition-all duration-300"
                style={{ width: `${bidSharePct}%` }}
              />
            </div>

            <div
              dir="ltr"
              className="flex items-center justify-between text-[10.5px] font-mono tabular-nums text-rm-muted"
            >
              <span className="text-rm-jade">
                Bids {fmtSize(analytics.totalBidSize)} ({bidSharePct.toFixed(0)}%)
              </span>
              <span className="text-rm-crimson">
                Asks {fmtSize(analytics.totalAskSize)} ({(100 - bidSharePct).toFixed(0)}%)
              </span>
            </div>
          </div>

          {/* 2-Column Side-by-Side L2 Ladder (Stacks Cleanly on Very Narrow Screens) */}
          <div dir="ltr" className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            {/* Bids Ladder */}
            <div className="rounded-lg border border-rm-border bg-rm-canvas/50 overflow-hidden">
              <div className="grid grid-cols-3 px-2.5 py-1.5 text-[10px] font-mono uppercase text-rm-subtle border-b border-rm-border bg-rm-header/50">
                <span>{isFa ? "قیمت خرید (Bid)" : "Bid Price"}</span>
                <span className="text-end">{isFa ? "حجم" : "Size"}</span>
                <span className="text-end">{isFa ? "تجمعی" : "Cumul."}</span>
              </div>
              <div className="divide-y divide-rm-border/40">
                {analytics.bids.map((lvl) => (
                  <div
                    key={`b-${lvl.price}`}
                    className="relative grid grid-cols-3 px-2.5 py-1 text-[11px] font-mono tabular-nums"
                  >
                    <div
                      aria-hidden="true"
                      className="absolute inset-y-0 right-0 bg-rm-jade/15 pointer-events-none"
                      style={{ width: `${lvl.depthPct.toFixed(1)}%` }}
                    />
                    <span className="relative z-10 text-rm-jade font-medium">
                      {fmtPrice(lvl.price)}
                    </span>
                    <span className="relative z-10 text-end text-rm-body">
                      {fmtSize(lvl.size)}
                    </span>
                    <span className="relative z-10 text-end text-rm-muted">
                      {fmtSize(lvl.cumulative)}
                    </span>
                  </div>
                ))}
              </div>
            </div>

            {/* Asks Ladder */}
            <div className="rounded-lg border border-rm-border bg-rm-canvas/50 overflow-hidden">
              <div className="grid grid-cols-3 px-2.5 py-1.5 text-[10px] font-mono uppercase text-rm-subtle border-b border-rm-border bg-rm-header/50">
                <span>{isFa ? "قیمت فروش (Ask)" : "Ask Price"}</span>
                <span className="text-end">{isFa ? "حجم" : "Size"}</span>
                <span className="text-end">{isFa ? "تجمعی" : "Cumul."}</span>
              </div>
              <div className="divide-y divide-rm-border/40">
                {analytics.asks.map((lvl) => (
                  <div
                    key={`a-${lvl.price}`}
                    className="relative grid grid-cols-3 px-2.5 py-1 text-[11px] font-mono tabular-nums"
                  >
                    <div
                      aria-hidden="true"
                      className="absolute inset-y-0 left-0 bg-rm-crimson/15 pointer-events-none"
                      style={{ width: `${lvl.depthPct.toFixed(1)}%` }}
                    />
                    <span className="relative z-10 text-rm-crimson font-medium">
                      {fmtPrice(lvl.price)}
                    </span>
                    <span className="relative z-10 text-end text-rm-body">
                      {fmtSize(lvl.size)}
                    </span>
                    <span className="relative z-10 text-end text-rm-muted">
                      {fmtSize(lvl.cumulative)}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
