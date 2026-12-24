import React from "react";
import { Compass, CalendarClock, Activity, ShieldAlert } from "lucide-react";
import type {
  BlackoutWindowState,
  FeedHealthItem,
  GoldLiquidityLevels,
  MacroDivergenceAssessment,
} from "../quant/types";

interface LiquidityAndFeedPanelProps {
  liquidity: GoldLiquidityLevels;
  macroDivergence: MacroDivergenceAssessment;
  blackout: BlackoutWindowState;
  feedHealth: FeedHealthItem[];
  blackoutWindowMin: number;
  onChangeBlackoutWindowMin: (min: number) => void;
  manualTestEventActive: boolean;
  onToggleManualTestEvent: () => void;
  lang: "en" | "fa";
}

function fmtUsd(v: number | null): string {
  if (v === null || !Number.isFinite(v)) return "—";
  const d = v >= 1000 ? 2 : v >= 10 ? 3 : 4;
  return `$${v.toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d })}`;
}

export const LiquidityAndFeedPanel: React.FC<LiquidityAndFeedPanelProps> = ({
  liquidity,
  macroDivergence,
  blackout,
  feedHealth,
  blackoutWindowMin,
  onChangeBlackoutWindowMin,
  manualTestEventActive,
  onToggleManualTestEvent,
  lang,
}) => {
  const isFa = lang === "fa";

  const divStyle =
    macroDivergence.state === "ALIGNED_TAILWIND"
      ? "border-[#2F9E7F]/40 bg-[#2F9E7F]/12 text-[#6FD4B8]"
      : macroDivergence.state === "SAFE_HAVEN_DIVERGENCE"
        ? "border-[#D4A44A]/40 bg-[#D4A44A]/12 text-[#E2B862]"
        : macroDivergence.state === "MACRO_HEADWIND"
          ? "border-[#C85A4E]/40 bg-[#C85A4E]/15 text-[#E59288]"
          : "border-[#2F2A24] bg-[#141210] text-[#E7E0D3]";

  return (
    <section
      className="rounded-lg border border-[#2F2A24] bg-[#1A1816] p-4 space-y-4"
      data-testid="liquidity-feed-panel"
    >
      {/* 1. Gold Key Institutional Liquidity Levels */}
      <div className="space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-[#2F2A24]/80">
          <div className="flex items-center gap-2">
            <Compass className="h-4 w-4 text-[#D4A44A]" />
            <h3 className="text-sm font-semibold text-[#F2ECE1]">
              {isFa
                ? "سطوح نقدینگی نهادی طلا و رنج سشن‌ها (XAUUSD)"
                : "Gold Institutional Liquidity & Session Levels"}
            </h3>
          </div>
          <span dir="ltr" className="text-[11px] font-mono text-[#A69B8A]">
            UTC {liquidity.referenceDateUtc}
          </span>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-xs">
          {/* PDH / PDL */}
          <div className="rounded-md border border-[#2F2A24] bg-[#141210] p-2.5 space-y-1">
            <div className="flex items-center justify-between text-[11px] text-[#A69B8A]">
              <span>PDH / PDL</span>
              {(liquidity.pdhSwept || liquidity.pdlSwept) && (
                <span className="text-[10px] font-semibold text-[#E5B87A]">
                  {liquidity.pdhSwept ? "PDH Swept" : "PDL Swept"}
                </span>
              )}
            </div>
            <div dir="ltr" className="font-mono tabular-nums text-[#F2ECE1]">
              <div>H {fmtUsd(liquidity.pdh)}</div>
              <div className="text-[#E7E0D3]">L {fmtUsd(liquidity.pdl)}</div>
            </div>
          </div>

          {/* Asian Session Range */}
          <div className="rounded-md border border-[#2F2A24] bg-[#141210] p-2.5 space-y-1">
            <div className="flex items-center justify-between text-[11px] text-[#A69B8A]">
              <span>{isFa ? "رنج آسیا (00–07)" : "Asia Range"}</span>
              {(liquidity.asiaHighSwept || liquidity.asiaLowSwept) && (
                <span className="text-[10px] font-semibold text-[#E5B87A]">
                  {liquidity.asiaHighSwept && liquidity.asiaLowSwept
                    ? "Both Swept"
                    : liquidity.asiaHighSwept
                      ? "High Swept"
                      : "Low Swept"}
                </span>
              )}
            </div>
            <div dir="ltr" className="font-mono tabular-nums text-[#F2ECE1]">
              <div>H {fmtUsd(liquidity.asiaHigh)}</div>
              <div className="text-[#E7E0D3]">L {fmtUsd(liquidity.asiaLow)}</div>
            </div>
          </div>

          {/* London Session Range */}
          <div className="rounded-md border border-[#2F2A24] bg-[#141210] p-2.5 space-y-1">
            <div className="text-[11px] text-[#A69B8A]">
              {isFa ? "رنج لندن (07–12)" : "London Range"}
            </div>
            <div dir="ltr" className="font-mono tabular-nums text-[#F2ECE1]">
              <div>H {fmtUsd(liquidity.londonHigh)}</div>
              <div className="text-[#E7E0D3]">L {fmtUsd(liquidity.londonLow)}</div>
            </div>
          </div>

          {/* Psychological $50 / $100 Round Levels */}
          <div className="rounded-md border border-[#2F2A24] bg-[#141210] p-2.5 space-y-1">
            <div className="text-[11px] text-[#A69B8A]">
              {isFa ? "سطوح روانی $50 / $100" : "Round Levels ($50/$100)"}
            </div>
            <div dir="ltr" className="font-mono tabular-nums text-[11px] text-[#E2B862]">
              <div>
                {fmtUsd(liquidity.nearestRound50Below)} / {fmtUsd(liquidity.nearestRound50Above)}
              </div>
              <div className="text-[#E5B87A]">
                {fmtUsd(liquidity.nearestRound100Below)} / {fmtUsd(liquidity.nearestRound100Above)}
              </div>
            </div>
          </div>
        </div>

        <div className="text-[11px] text-[#E7E0D3] space-y-0.5">
          {(isFa ? liquidity.sweepNotesFa : liquidity.sweepNotesEn).map((note, idx) => (
            <div key={idx}>• {note}</div>
          ))}
        </div>
      </div>

      {/* 2. Macro Divergence Detector */}
      <div className={`rounded-md border p-3 text-xs space-y-1 ${divStyle}`}>
        <div className="flex flex-wrap items-center justify-between gap-2 font-semibold">
          <span>
            {isFa ? "ردیاب واگرایی کلان طلا (DXY / US10Y):" : "Gold Macro Divergence State:"}{" "}
            <span dir="ltr" className="font-mono">
              {macroDivergence.state}
            </span>
          </span>
          <span dir="ltr" className="font-mono tabular-nums text-[11px]">
            Gold {macroDivergence.goldReturnPct >= 0 ? "+" : ""}
            {macroDivergence.goldReturnPct.toFixed(2)}% · DXY{" "}
            {macroDivergence.dxyChangePct !== null
              ? `${macroDivergence.dxyChangePct >= 0 ? "+" : ""}${macroDivergence.dxyChangePct.toFixed(2)}%`
              : "—"}{" "}
            · US10Y{" "}
            {macroDivergence.us10yChangePct !== null
              ? `${macroDivergence.us10yChangePct >= 0 ? "+" : ""}${macroDivergence.us10yChangePct.toFixed(2)}%`
              : "—"}
          </span>
        </div>
        <p className="text-[11px] opacity-90">
          {isFa ? macroDivergence.rationaleFa : macroDivergence.rationaleEn}
        </p>
      </div>

      {/* 3. High-Impact USD Event Caution Filter */}
      <div className="rounded-md border border-[#2F2A24] bg-[#141210] p-3 space-y-2 text-xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 font-semibold text-[#F2ECE1]">
            <CalendarClock className="h-3.5 w-3.5 text-[#D4A44A]" />
            <span>
              {isFa
                ? "فیلتر احتیاط اخبار مهم دلار (CPI / NFP / FOMC / PCE)"
                : "High-Impact USD Macro Caution Filter"}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <label className="text-[11px] text-[#A69B8A] flex items-center gap-1">
              <span>{isFa ? "بازه:" : "Window:"}</span>
              <select
                value={blackoutWindowMin}
                onChange={(e) => onChangeBlackoutWindowMin(Number(e.target.value))}
                aria-label="USD Blackout Window Minutes"
                className="rounded border border-[#3D362E] bg-[#1A1816] px-1.5 py-0.5 text-[11px] font-mono text-[#E7E0D3]"
              >
                <option value={30}>±30m</option>
                <option value={45}>±45m</option>
                <option value={60}>±60m</option>
              </select>
            </label>

            <button
              type="button"
              onClick={onToggleManualTestEvent}
              data-testid="toggle-usd-blackout-test"
              className={`rounded border px-2 py-0.5 text-[11px] font-medium transition-colors ${
                manualTestEventActive
                  ? "border-[#D18A3B]/70 bg-[#D18A3B]/15 text-[#E5B87A]"
                  : "border-[#3D362E] bg-[#1A1816] text-[#E7E0D3] hover:text-[#F2ECE1]"
              }`}
            >
              {manualTestEventActive
                ? isFa
                  ? "لغو تست خبر دلار"
                  : "Clear Event Test"
                : isFa
                  ? "شبیه‌سازی پنجره خبر (T-15m)"
                  : "Simulate USD Event (T-15m)"}
            </button>
          </div>
        </div>

        <div className="text-[11px] text-[#A69B8A] flex flex-wrap items-center justify-between gap-2">
          <span>
            {blackout.inCautionWindow ? (
              <span className="text-[#E5B87A] font-semibold inline-flex items-center gap-1">
                <ShieldAlert className="h-3.5 w-3.5" />
                {isFa
                  ? "وضعیت: در محدوده احتیاط خبر مهم — اولویت سیگنال کاهش یافت"
                  : "ACTIVE CAUTION WINDOW: Priority downgraded by 1 tier"}
              </span>
            ) : isFa ? (
              "وضعیت: خارج از پنجره خبر مهم دلار"
            ) : (
              "Status: Clear (outside high-impact USD caution window)"
            )}
          </span>
          <span className="font-mono text-[10px]">{blackout.sourceLabel}</span>
        </div>

        {blackout.upcomingEvents.length > 0 && (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 pt-1">
            {blackout.upcomingEvents.slice(0, 4).map((ev) => (
              <div
                key={ev.id}
                className="flex items-center justify-between gap-2 rounded border border-[#2F2A24]/80 bg-[#1A1816] px-2.5 py-1 text-[11px]"
              >
                <span className="truncate text-[#E7E0D3]">
                  <strong className="text-[#E5B87A] font-mono mr-1">{ev.category}</strong>
                  {ev.title}
                </span>
                <span dir="ltr" className="font-mono tabular-nums text-[10px] text-[#A69B8A] shrink-0">
                  {ev.timestampUtc.slice(5, 16).replace("T", " ")}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* 4. Per-Feed Health & UTC Timestamps */}
      <div className="space-y-1.5">
        <div className="flex items-center gap-1.5 text-xs font-semibold text-[#F2ECE1]">
          <Activity className="h-3.5 w-3.5 text-[#D4A44A]" />
          <span>{isFa ? "وضعیت سلامت فیدهای قیمت و کلان" : "Per-Feed Health & UTC Timestamps"}</span>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-[11px]">
          {feedHealth.map((f) => {
            const stColor =
              f.status === "LIVE"
                ? "text-[#2F9E7F]"
                : f.status === "BACKUP_24_7"
                  ? "text-[#E2B862]"
                  : f.status === "DEMO"
                    ? "text-[#E5B87A]"
                    : "text-[#C85A4E]";
            return (
              <div
                key={f.id}
                className="rounded border border-[#2F2A24] bg-[#141210] px-2.5 py-1.5 space-y-0.5"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-medium text-[#E7E0D3] truncate">{f.label}</span>
                  <span dir="ltr" className={`font-mono font-semibold ${stColor}`}>
                    {f.status}
                  </span>
                </div>
                <div dir="ltr" className="font-mono tabular-nums text-[10px] text-[#A69B8A]">
                  {f.lastTimestampUtc.slice(0, 19).replace("T", " ")} UTC
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
};
