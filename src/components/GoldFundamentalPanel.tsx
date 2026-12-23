import React from "react";
import { Globe, Newspaper, RefreshCw, ExternalLink } from "lucide-react";
import type { GoldMacroSnapshot } from "../quant/types";

interface GoldFundamentalPanelProps {
  macro: GoldMacroSnapshot | null;
  loading: boolean;
  onRefresh: () => void;
  lang: "en" | "fa";
}

export const GoldFundamentalPanel: React.FC<GoldFundamentalPanelProps> = ({
  macro,
  loading,
  onRefresh,
  lang,
}) => {
  const isFa = lang === "fa";

  if (!macro) {
    return (
      <section className="rounded-lg border border-slate-800 bg-[#111722] p-4 text-xs text-slate-400">
        {isFa ? "در حال دریافت داده‌های فاندامنتال و اخبار طلا..." : "Loading Gold fundamental drivers & headlines..."}
      </section>
    );
  }

  const biasText =
    macro.overallBias === "SUPPORTIVE_GOLD"
      ? isFa
        ? "حمایتی برای طلا (صعودی)"
        : "Supportive for Gold"
      : macro.overallBias === "HEADWIND_BEARISH"
        ? isFa
          ? "فشار نزولی روی طلا"
          : "Bearish Headwind on Gold"
        : isFa
          ? "متعادل / مختلط"
          : "Mixed / Balanced";

  const biasColor =
    macro.overallBias === "SUPPORTIVE_GOLD"
      ? "text-emerald-400"
      : macro.overallBias === "HEADWIND_BEARISH"
        ? "text-rose-400"
        : "text-amber-300";

  return (
    <section
      className="rounded-lg border border-slate-800 bg-[#111722] p-4 space-y-3.5"
      data-testid="gold-fundamental-panel"
    >
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b border-slate-800/80">
        <div className="flex items-center gap-2">
          <Globe className="h-4 w-4 text-amber-400" />
          <h3 className="text-sm font-semibold text-slate-100">
            {isFa ? "تحلیل فاندامنتال و اخبار بازار طلا (فارکس)" : "Gold Forex Fundamentals & News"}
          </h3>
          <span className="text-xs text-slate-400">
            · {macro.dataSource === "live" ? "Live Macro" : "Offline Reference"}
          </span>
        </div>

        <div className="flex items-center gap-3">
          <span className={`text-xs font-semibold font-mono tabular-nums ${biasColor}`}>
            {biasText} ({macro.biasScore > 0 ? `+${macro.biasScore}` : macro.biasScore})
          </span>
          <button
            type="button"
            onClick={onRefresh}
            disabled={loading}
            aria-label="Refresh Gold fundamentals"
            className="rounded-md border border-slate-700 bg-[#0D131D] p-1.5 text-slate-300 hover:border-slate-600 hover:text-white disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
          </button>
        </div>
      </div>

      {/* Macro Summary */}
      <p className="text-xs leading-relaxed text-slate-300">
        {macro.summary}
        {macro.goldSilverRatio !== null && (
          <span className="ml-2 font-mono text-amber-300">
            · Gold/Silver Ratio: {macro.goldSilverRatio.toFixed(1)}x
          </span>
        )}
      </p>

      {/* Macro Drivers Grid (DXY, US10Y, VIX, Silver) */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5">
        {macro.drivers.map((d) => {
          const impactColor =
            d.goldImpact === "BULLISH_GOLD"
              ? "text-emerald-400"
              : d.goldImpact === "BEARISH_GOLD"
                ? "text-rose-400"
                : "text-slate-400";
          const impactLabel =
            d.goldImpact === "BULLISH_GOLD"
              ? isFa
                ? "مثبت برای طلا"
                : "Bullish Gold"
              : d.goldImpact === "BEARISH_GOLD"
                ? isFa
                  ? "منفی برای طلا"
                  : "Bearish Gold"
                : isFa
                  ? "خنثی"
                  : "Neutral";

          return (
            <div
              key={d.id}
              className="rounded-md border border-slate-800 bg-[#0D131D] p-2.5 space-y-1"
            >
              <div className="flex items-center justify-between text-[11px] text-slate-400">
                <span className="font-semibold text-slate-200">{d.id}</span>
                <span
                  className={`font-mono tabular-nums ${
                    d.changePct >= 0 ? "text-emerald-400" : "text-rose-400"
                  }`}
                >
                  {d.changePct >= 0 ? "+" : ""}
                  {d.changePct.toFixed(2)}%
                </span>
              </div>
              <div className="text-sm font-semibold font-mono tabular-nums text-slate-100">
                {d.price.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                {d.id === "US10Y" ? "%" : ""}
              </div>
              <div className={`text-[11px] font-medium ${impactColor}`}>{impactLabel}</div>
            </div>
          );
        })}
      </div>

      {/* Live Gold News Feed */}
      <div className="space-y-2 pt-1">
        <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-200">
          <Newspaper className="h-3.5 w-3.5 text-sky-400" />
          <span>{isFa ? "تازه‌ترین اخبار و محرک‌های طلا و فدرال رزرو" : "Latest Gold & Federal Reserve Headlines"}</span>
        </div>

        <div className="divide-y divide-slate-800/70 rounded-md border border-slate-800 bg-[#0D131D]">
          {macro.news.length === 0 ? (
            <div className="px-3 py-2.5 text-xs text-slate-400">
              {isFa ? "خبری در دسترس نیست." : "No recent headlines available."}
            </div>
          ) : (
            macro.news.slice(0, 5).map((item, idx) => {
              const toneColor =
                item.tone === "BULLISH_GOLD"
                  ? "text-emerald-400"
                  : item.tone === "BEARISH_GOLD"
                    ? "text-rose-400"
                    : "text-slate-400";
              const toneLabel =
                item.tone === "BULLISH_GOLD"
                  ? "Bullish Gold"
                  : item.tone === "BEARISH_GOLD"
                    ? "Bearish Gold"
                    : "Macro";

              return (
                <div
                  key={idx}
                  className="flex items-start justify-between gap-3 px-3 py-2 text-xs"
                >
                  <div className="min-w-0">
                    {item.link ? (
                      <a
                        href={item.link}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-slate-200 hover:text-sky-300 transition-colors inline-flex items-start gap-1"
                      >
                        <span className="line-clamp-2">{item.title}</span>
                        <ExternalLink className="h-3 w-3 shrink-0 mt-0.5 opacity-60" />
                      </a>
                    ) : (
                      <span className="text-slate-200 line-clamp-2">{item.title}</span>
                    )}
                    <div className="mt-0.5 text-[11px] text-slate-500">
                      {item.source} ·{" "}
                      <span className={`font-medium ${toneColor}`}>{toneLabel}</span>
                    </div>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>
    </section>
  );
};
