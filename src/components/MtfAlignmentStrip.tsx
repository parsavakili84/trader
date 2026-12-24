import React from "react";
import { Layers } from "lucide-react";
import type { MtfAlignmentSummary, MtfBias } from "../quant/types";

interface MtfAlignmentStripProps {
  alignment: MtfAlignmentSummary | null;
  loading: boolean;
  lang: "en" | "fa";
}

function biasStyle(bias: MtfBias): { text: string; arrow: string } {
  if (bias === "BULLISH") return { text: "text-rm-jade", arrow: "↑" };
  if (bias === "BEARISH") return { text: "text-rm-crimson", arrow: "↓" };
  return { text: "text-rm-muted", arrow: "→" };
}

export const MtfAlignmentStrip: React.FC<MtfAlignmentStripProps> = ({
  alignment,
  loading,
  lang,
}) => {
  const isFa = lang === "fa";

  if (!alignment) {
    return (
      <div
        data-testid="mtf-alignment-strip"
        className="flex items-center justify-between gap-2 border-y border-rm-border px-1 py-2 text-[11px] text-rm-muted"
      >
        <span className="inline-flex items-center gap-1.5">
          <Layers className="h-3.5 w-3.5 text-rm-accent" />
          <span>
            {loading
              ? isFa
                ? "در حال بررسی هم‌جهتی 4H / 1H / 15M..."
                : "Checking 4H / 1H / 15M alignment..."
              : isFa
                ? "هم‌جهتی تایم‌فریم‌ها در حال آماده‌سازی"
                : "Multi-timeframe alignment loading"}
          </span>
        </span>
      </div>
    );
  }

  const statusColor =
    alignment.status === "ALIGNED_BULL"
      ? "text-rm-jade-ink"
      : alignment.status === "ALIGNED_BEAR"
        ? "text-rm-crimson-ink"
        : alignment.status === "MIXED_CONFLICT"
          ? "text-rm-accent-hover"
          : "text-rm-body";

  return (
    <section
      data-testid="mtf-alignment-strip"
      aria-label={isFa ? "هم‌جهتی تایم‌فریم‌های ۴ساعته، ۱ساعته و ۱۵دقیقه" : "4H, 1H, 15M multi-timeframe alignment"}
      className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 rounded-lg border border-rm-border bg-rm-surface px-3 sm:px-4 py-2 text-xs"
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 min-w-0">
        <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-rm-ink whitespace-nowrap">
          <Layers className="h-3.5 w-3.5 text-rm-accent shrink-0" />
          <span>{isFa ? "هم‌جهتی تایم‌فریم:" : "MTF Alignment:"}</span>
        </span>

        <div dir="ltr" className="flex flex-wrap items-center gap-x-2.5 gap-y-1 font-mono tabular-nums text-[11px]">
          {alignment.readings.map((r, idx) => {
            const st = biasStyle(r.bias);
            const label =
              r.bias === "BULLISH"
                ? "BULL"
                : r.bias === "BEARISH"
                  ? "BEAR"
                  : "NEUT";
            return (
              <React.Fragment key={r.timeframe}>
                {idx > 0 && <span aria-hidden="true" className="text-rm-subtle">·</span>}
                <span className="inline-flex items-center gap-1 whitespace-nowrap">
                  <span className="text-rm-muted uppercase font-semibold">{r.timeframe}</span>
                  <span className={`font-bold ${st.text}`}>
                    {st.arrow} {label}
                  </span>
                  <span className="hidden md:inline text-[10px] text-rm-subtle">
                    RSI {r.rsi.toFixed(0)}
                  </span>
                </span>
              </React.Fragment>
            );
          })}
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] min-w-0">
        <span className={`font-semibold whitespace-nowrap ${statusColor}`}>
          {isFa ? alignment.labelFa : alignment.labelEn}
        </span>
        <span aria-hidden="true" className="hidden sm:inline text-rm-subtle">·</span>
        <span dir="ltr" className="font-mono tabular-nums text-rm-muted whitespace-nowrap">
          {alignment.alignmentScore >= 0 ? "+" : ""}
          {alignment.alignmentScore}/100
        </span>
      </div>
    </section>
  );
};
