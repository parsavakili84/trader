import React from "react";
import { Bell, Clock, AlertTriangle, ArrowRightLeft } from "lucide-react";
import type { TradingSessionInfo } from "../quant/types";
import { formatTehranClock } from "../quant/tehranTime";

interface WeekendFooterBarProps {
  symbol: string;
  isWeekendClosed: boolean;
  session: TradingSessionInfo | null;
  scannedAtUtc: string | null;
  lang: "en" | "fa";
  onSwitchToBackup: () => void;
  onOpenAlertSettings: () => void;
}

function sessionDisplayLabel(
  symbol: string,
  session: TradingSessionInfo | null,
  isFa: boolean
): string {
  if (symbol === "PAXGUSDT" || symbol === "XAUTUSDT") {
    return isFa ? "بازار ۲۴/۷ طلای توکنیزه‌شده" : "24/7 Gold Crypto Market";
  }
  switch (session?.session) {
    case "NY_LONDON_OVERLAP":
      return isFa ? "هم‌پوشانی لندن–نیویورک (اولویت ۱)" : "London–NY Overlap (Priority 1)";
    case "NEW_YORK":
      return isFa ? "سشن نیویورک (اولویت ۱)" : "New York Session (Priority 1)";
    case "LONDON":
      return isFa ? "سشن لندن (اولویت ۲)" : "London Session (Priority 2)";
    case "ASIA":
      return isFa ? "سشن آسیا (نقدینگی کمتر)" : "Asia Session (Lower Liquidity)";
    default:
      return isFa ? "بازار باز است" : "Market Active";
  }
}

export const WeekendFooterBar: React.FC<WeekendFooterBarProps> = ({
  symbol,
  isWeekendClosed,
  session,
  scannedAtUtc,
  lang,
  onSwitchToBackup,
  onOpenAlertSettings,
}) => {
  const isFa = lang === "fa";
  const showWeekendBanner = isWeekendClosed && symbol === "XAUUSD";
  const clk = formatTehranClock(scannedAtUtc);

  return (
    <footer
      data-testid="weekend-session-footer"
      className="border-t border-[#2F2A24] bg-[#161412] px-4 sm:px-6 py-2.5 text-[11px]"
    >
      <div className="mx-auto flex max-w-[1440px] items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[#D6CCBD] min-w-0">
          {showWeekendBanner ? (
            <>
              <span
                data-testid="footer-weekend-closed-text"
                className="inline-flex items-center gap-1.5 font-medium text-[#D18A3B] truncate"
              >
                <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-[#D4A44A]" />
                {isFa ? "بازار آخر هفته بسته است" : "Market is closed for the weekend"}
              </span>
              <button
                type="button"
                data-testid="footer-switch-paxg-btn"
                onClick={onSwitchToBackup}
                className="inline-flex items-center gap-1 rounded border border-[#D4A44A]/45 bg-[#D4A44A]/15 px-2 py-0.5 text-[10px] sm:text-[11px] font-medium text-[#E2B862] hover:bg-[#D4A44A]/25 transition-colors whitespace-nowrap"
              >
                <ArrowRightLeft className="h-3 w-3" />
                <span>{isFa ? "نمایش PAXGUSDT (۲۴/۷)" : "Switch 24/7 PAXGUSDT"}</span>
              </button>
            </>
          ) : (
            <>
              <span className="inline-flex items-center gap-1.5 font-medium text-[#F2ECE1] truncate">
                <Clock className="h-3.5 w-3.5 shrink-0 text-[#2F9E7F]" />
                <span data-testid="footer-active-session" className="truncate">
                  {sessionDisplayLabel(symbol, session, isFa)}
                </span>
              </span>
              <span className="hidden sm:inline text-[#4D453B]">·</span>
              <span
                data-testid="footer-tehran-clock"
                dir="ltr"
                className="hidden sm:inline font-mono tabular-nums text-[#A69B8A] whitespace-nowrap"
              >
                {isFa ? clk.combinedFa : clk.combinedEn}
              </span>
              <span className="hidden xl:inline text-[#847A6C] whitespace-nowrap">
                ·{" "}
                {isFa
                  ? "رادار مارکت · فقط شبیه‌سازی و تحلیل — بدون سفارش واقعی"
                  : "Radar Market · Simulation & read-only analysis only"}
              </span>
            </>
          )}
        </div>

        <button
          type="button"
          data-testid="footer-alert-settings-btn"
          onClick={onOpenAlertSettings}
          className="inline-flex items-center gap-1.5 rounded-md border border-[#2F2A24] bg-[#221F1C] px-2.5 py-1 text-[11px] font-medium text-[#F2ECE1] hover:border-[#D4A44A]/60 hover:text-[#E2B862] transition-colors whitespace-nowrap shrink-0"
        >
          <Bell className="h-3.5 w-3.5 text-[#D4A44A]" />
          <span className="sm:hidden">{isFa ? "هشدارها" : "Alerts"}</span>
          <span className="hidden sm:inline">
            {isFa ? "تنظیمات هشدار تلگرام و دسکتاپ" : "Alert & Telegram Settings"}
          </span>
        </button>
      </div>
    </footer>
  );
};
