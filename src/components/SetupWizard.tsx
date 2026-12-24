import React, { useState } from "react";
import { ShieldCheck, Sliders, X, Check, Users } from "lucide-react";
import { DEFAULT_USER_CONFIG, PROFILE_TIMEFRAMES } from "../quant/engine";
import type { TimeframeProfileId, UserConfig, Venue } from "../quant/types";
import { UserManagementPanel } from "./UserManagementPanel";

interface SetupWizardProps {
  initialConfig: UserConfig;
  isFirstRun: boolean;
  onComplete: (config: UserConfig) => void;
  onSkip: () => void;
  onClose?: () => void;
  isAdmin?: boolean;
  lang?: "en" | "fa";
}

const SCAN_INTERVAL_OPTIONS = [
  { value: 300, label: "Every 5 min" },
  { value: 900, label: "Every 15 min" },
  { value: 3600, label: "Every 1 hour" },
];

export const SetupWizard: React.FC<SetupWizardProps> = ({
  initialConfig,
  isFirstRun,
  onComplete,
  onSkip,
  onClose,
  isAdmin = false,
  lang = "en",
}) => {
  const [modalTab, setModalTab] = useState<"settings" | "users">("settings");
  const [watchlistPreset, setWatchlistPreset] = useState<
    "gold_focus" | "crypto_majors" | "custom"
  >(initialConfig.watchlistPreset);
  const [customSubPreset, setCustomSubPreset] = useState<"forex_majors" | "multi_asset" | "free">(
    () => {
      const joined = initialConfig.symbols.join(",");
      if (joined === "EURUSD,GBPUSD,USDJPY") return "forex_majors";
      if (joined === "XAUUSD,EURUSD,BTCUSDT") return "multi_asset";
      return "free";
    }
  );
  const [customSymbolsText, setCustomSymbolsText] = useState(
    initialConfig.symbols.join(", ")
  );
  const [primaryVenue, setPrimaryVenue] = useState<Venue>(initialConfig.primaryVenue);
  const [timeframeProfile, setTimeframeProfile] = useState<TimeframeProfileId>(
    initialConfig.timeframeProfile
  );
  const [scanIntervalSec, setScanIntervalSec] = useState<number>(
    initialConfig.scanIntervalSec
  );

  const parseSymbols = (): string[] => {
    if (watchlistPreset === "gold_focus") {
      return ["XAUUSD", "PAXGUSDT", "XAUTUSDT"];
    }
    if (watchlistPreset === "crypto_majors") {
      return ["BTCUSDT", "ETHUSDT", "SOLUSDT"];
    }
    const parsed = customSymbolsText
      .split(/[\s,;]+/)
      .map((s) => s.trim().toUpperCase().replace(/[^A-Z0-9]/g, ""))
      .filter((s) => s.length >= 4 && s.length <= 16);
    const unique = Array.from(new Set(parsed));
    return unique.length > 0 ? unique.slice(0, 8) : DEFAULT_USER_CONFIG.symbols;
  };

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault();
    onComplete({
      ...initialConfig,
      wizardCompleted: true,
      watchlistPreset,
      symbols: parseSymbols(),
      primaryVenue,
      timeframeProfile,
      scanIntervalSec,
    });
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-labelledby="setup-wizard-title"
      data-testid="setup-wizard"
    >
      <div className="w-full max-w-2xl rounded-xl border border-[#2F2A24] bg-[#1A1816] shadow-2xl overflow-hidden">
        <div className="flex items-center justify-between border-b border-[#2F2A24] bg-[#161412] px-6 py-4">
          <div className="flex items-center gap-2.5">
            {isFirstRun ? (
              <ShieldCheck className="h-5 w-5 text-[#2F9E7F]" />
            ) : (
              <Sliders className="h-5 w-5 text-[#D4A44A]" />
            )}
            <div>
              <h2 id="setup-wizard-title" className="font-display text-lg font-bold text-[#F2ECE1]">
                {lang === "fa"
                  ? isFirstRun
                    ? "راه‌اندازی سریع رادار مارکت"
                    : "تنظیمات رادار مارکت"
                  : isFirstRun
                    ? "Welcome to Radar Market — Quick Setup"
                    : "Radar Market Settings"}
              </h2>
              <p className="text-xs text-[#847A6C]">
                {lang === "fa"
                  ? "اسکنر پژوهشی ساختار بازار بدون اتصال به بروکر و بدون معامله واقعی"
                  : "Strictly Read-Only multi-asset market structure & research scanner."}
              </p>
            </div>
          </div>
          {!isFirstRun && onClose && (
            <button
              type="button"
              onClick={onClose}
              aria-label="Close settings"
              className="rounded-md p-1.5 text-[#847A6C] hover:bg-[#221F1C] hover:text-[#F2ECE1] transition-colors"
            >
              <X className="h-4 w-4" />
            </button>
          )}
        </div>

        {isAdmin && !isFirstRun && (
          <div className="flex items-center gap-2 border-b border-[#2F2A24] bg-[#141210] px-6 py-2">
            <button
              type="button"
              onClick={() => setModalTab("settings")}
              data-testid="settings-tab-general"
              className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                modalTab === "settings"
                  ? "bg-[#221F1C] text-[#D4A44A] border border-[#D4A44A]/35"
                  : "text-[#847A6C] hover:text-[#F2ECE1]"
              }`}
            >
              <Sliders className="h-3.5 w-3.5" />
              <span>{lang === "fa" ? "تنظیمات اسکنر" : "Scanner Settings"}</span>
            </button>
            <button
              type="button"
              onClick={() => setModalTab("users")}
              data-testid="settings-tab-users"
              className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                modalTab === "users"
                  ? "bg-[#221F1C] text-[#D4A44A] border border-[#D4A44A]/35"
                  : "text-[#847A6C] hover:text-[#F2ECE1]"
              }`}
            >
              <Users className="h-3.5 w-3.5" />
              <span>{lang === "fa" ? "مدیریت کاربران و تایید ورود" : "Users & Logins (Admin)"}</span>
            </button>
          </div>
        )}

        {isAdmin && !isFirstRun && modalTab === "users" ? (
          <div className="max-h-[75vh] overflow-y-auto px-6 py-5">
            <UserManagementPanel lang={lang} />
          </div>
        ) : (
        <form onSubmit={handleSave} className="max-h-[80vh] overflow-y-auto px-6 py-5 space-y-5">
          {/* Read-only commitment */}
          <div className="rounded-md border border-[#2F9E7F]/30 bg-[#2F9E7F]/10 px-4 py-3 text-xs leading-relaxed text-[#E7E0D3]">
            <span className="font-semibold text-[#6FD4B8]">
              {lang === "fa" ? "تعهد ایمنی و شبیه‌سازی:" : "Read-Only Safety Commitment:"}
            </span>{" "}
            {lang === "fa"
              ? "رادار مارکت هیچ سفارش مالی واقعی ثبت نمی‌کند، به حساب صرافی یا بروکر متصل نمی‌شود و هرگز کلید API خصوصی نمی‌خواهد."
              : "Radar Market never places real trades, never connects to brokerage accounts, and never asks for private exchange API keys. All indicators, market regimes, and outcome metrics are computed deterministically from public OHLCV data."}
          </div>

          {/* Step 1: Watchlist */}
          <div className="space-y-2.5">
            <label className="block text-xs font-semibold uppercase tracking-wider text-[#847A6C]">
              {lang === "fa" ? "۱. فهرست پیگیری (Watchlist)" : "1. Watchlist"}
            </label>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
              <button
                type="button"
                data-testid="preset-gold-btn"
                onClick={() => setWatchlistPreset("gold_focus")}
                className={`rounded-md border px-3 py-2.5 text-left transition-colors ${
                  watchlistPreset === "gold_focus"
                    ? "border-[#D4A44A] bg-[#D4A44A]/12 text-[#F2ECE1]"
                    : "border-[#2F2A24] bg-[#141210] text-[#A69B8A] hover:border-[#3D362E]"
                }`}
              >
                <div className="flex items-center justify-between">
                  <span className="text-sm font-medium text-[#E2B862]">Gold Focus</span>
                  {watchlistPreset === "gold_focus" && <Check className="h-4 w-4 text-[#D4A44A]" />}
                </div>
                <span className="mt-0.5 block text-[11px] text-[#847A6C] font-mono">
                  XAUUSD · PAXG · XAUT
                </span>
              </button>

              <button
                type="button"
                data-testid="preset-forex-btn"
                onClick={() => {
                  setWatchlistPreset("custom");
                  setCustomSubPreset("forex_majors");
                  setCustomSymbolsText("EURUSD, GBPUSD, USDJPY");
                }}
                className={`rounded-md border px-3 py-2.5 text-left transition-colors ${
                  watchlistPreset === "custom" && customSubPreset === "forex_majors"
                    ? "border-[#2F9E7F] bg-[#2F9E7F]/12 text-[#F2ECE1]"
                    : "border-[#2F2A24] bg-[#141210] text-[#A69B8A] hover:border-[#3D362E]"
                }`}
              >
                <div className="flex items-center justify-between">
                  <span className="text-sm font-medium text-[#6FD4B8]">Forex Majors</span>
                  {watchlistPreset === "custom" && customSubPreset === "forex_majors" && (
                    <Check className="h-4 w-4 text-[#2F9E7F]" />
                  )}
                </div>
                <span className="mt-0.5 block text-[11px] text-[#847A6C] font-mono">
                  EURUSD · GBP · JPY
                </span>
              </button>

              <button
                type="button"
                data-testid="preset-crypto-btn"
                onClick={() => setWatchlistPreset("crypto_majors")}
                className={`rounded-md border px-3 py-2.5 text-left transition-colors ${
                  watchlistPreset === "crypto_majors"
                    ? "border-[#D4A44A] bg-[#D4A44A]/12 text-[#F2ECE1]"
                    : "border-[#2F2A24] bg-[#141210] text-[#A69B8A] hover:border-[#3D362E]"
                }`}
              >
                <div className="flex items-center justify-between">
                  <span className="text-sm font-medium">Crypto Majors</span>
                  {watchlistPreset === "crypto_majors" && <Check className="h-4 w-4 text-[#D4A44A]" />}
                </div>
                <span className="mt-0.5 block text-[11px] text-[#847A6C] font-mono">
                  BTC · ETH · SOL
                </span>
              </button>

              <button
                type="button"
                data-testid="preset-multi-btn"
                onClick={() => {
                  setWatchlistPreset("custom");
                  if (customSubPreset === "forex_majors") {
                    setCustomSubPreset("multi_asset");
                    setCustomSymbolsText("XAUUSD, EURUSD, BTCUSDT");
                  } else {
                    setCustomSubPreset("multi_asset");
                    if (
                      customSymbolsText === "XAUUSD, PAXGUSDT, XAUTUSDT" ||
                      customSymbolsText === "BTCUSDT, ETHUSDT, SOLUSDT" ||
                      customSymbolsText === "EURUSD, GBPUSD, USDJPY"
                    ) {
                      setCustomSymbolsText("XAUUSD, EURUSD, BTCUSDT");
                    }
                  }
                }}
                className={`rounded-md border px-3 py-2.5 text-left transition-colors ${
                  watchlistPreset === "custom" && customSubPreset !== "forex_majors"
                    ? "border-[#D4A44A] bg-[#D4A44A]/12 text-[#F2ECE1]"
                    : "border-[#2F2A24] bg-[#141210] text-[#A69B8A] hover:border-[#3D362E]"
                }`}
              >
                <div className="flex items-center justify-between">
                  <span className="text-sm font-medium">All-In-One / Custom</span>
                  {watchlistPreset === "custom" && customSubPreset !== "forex_majors" && (
                    <Check className="h-4 w-4 text-[#D4A44A]" />
                  )}
                </div>
                <span className="mt-0.5 block text-[11px] text-[#847A6C] font-mono">
                  XAU · EURUSD · BTC
                </span>
              </button>
            </div>

            {watchlistPreset === "custom" && (
              <div className="space-y-1.5">
                <input
                  type="text"
                  value={customSymbolsText}
                  onChange={(e) => {
                    setCustomSubPreset("free");
                    setCustomSymbolsText(e.target.value);
                  }}
                  placeholder="XAUUSD, EURUSD, GBPUSD, BTCUSDT, ETHUSDT"
                  aria-label="Custom watchlist symbols"
                  data-testid="custom-symbols-input"
                  className="w-full rounded-md border border-[#2F2A24] bg-[#121110] px-3 py-2 text-sm font-mono text-[#F2ECE1] placeholder:text-[#847A6C] focus:border-[#D4A44A] focus:outline-none"
                />
                <p className="text-[11px] text-[#847A6C]">
                  Supported feeds: Gold/Silver (XAUUSD, PAXGUSDT, XAUTUSDT, XAGUSD), Forex (EURUSD, GBPUSD, USDJPY, AUDUSD, USDCHF, USDCAD), Crypto (BTCUSDT, ETHUSDT, SOLUSDT, etc.).
                </p>
              </div>
            )}
          </div>

          {/* Step 2: Public Venue Priority */}
          <div className="space-y-2.5">
            <label className="block text-xs font-semibold uppercase tracking-wider text-[#847A6C]">
              {lang === "fa" ? "۲. اولویت منبع داده عمومی (بدون کلید API)" : "2. Public Data Venue Priority (No API Key Needed)"}
            </label>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <button
                type="button"
                onClick={() => setPrimaryVenue("binance")}
                className={`rounded-md border px-3.5 py-2.5 text-left transition-colors ${
                  primaryVenue === "binance"
                    ? "border-[#D4A44A] bg-[#D4A44A]/12 text-[#F2ECE1]"
                    : "border-[#2F2A24] bg-[#141210] text-[#A69B8A] hover:border-[#3D362E]"
                }`}
              >
                <div className="flex items-center justify-between">
                  <span className="text-sm font-medium">Binance Primary</span>
                  {primaryVenue === "binance" && <Check className="h-4 w-4 text-[#D4A44A]" />}
                </div>
                <span className="mt-0.5 block text-xs text-[#847A6C]">
                  Public REST · Bybit automatic backup
                </span>
              </button>

              <button
                type="button"
                onClick={() => setPrimaryVenue("bybit")}
                className={`rounded-md border px-3.5 py-2.5 text-left transition-colors ${
                  primaryVenue === "bybit"
                    ? "border-[#D4A44A] bg-[#D4A44A]/12 text-[#F2ECE1]"
                    : "border-[#2F2A24] bg-[#141210] text-[#A69B8A] hover:border-[#3D362E]"
                }`}
              >
                <div className="flex items-center justify-between">
                  <span className="text-sm font-medium">Bybit Primary</span>
                  {primaryVenue === "bybit" && <Check className="h-4 w-4 text-[#D4A44A]" />}
                </div>
                <span className="mt-0.5 block text-xs text-[#847A6C]">
                  Public REST · Binance automatic backup
                </span>
              </button>
            </div>
          </div>

          {/* Step 3: Timeframe Profile */}
          <div className="space-y-2.5">
            <label className="block text-xs font-semibold uppercase tracking-wider text-[#847A6C]">
              {lang === "fa" ? "۳. پروفایل تایم‌فریم" : "3. Timeframe Profile"}
            </label>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
              {(Object.keys(PROFILE_TIMEFRAMES) as TimeframeProfileId[]).map((pid) => {
                const info = PROFILE_TIMEFRAMES[pid];
                const active = timeframeProfile === pid;
                return (
                  <button
                    key={pid}
                    type="button"
                    onClick={() => setTimeframeProfile(pid)}
                    className={`rounded-md border px-3 py-2.5 text-left transition-colors ${
                      active
                        ? "border-[#D4A44A] bg-[#D4A44A]/12 text-[#F2ECE1]"
                        : "border-[#2F2A24] bg-[#141210] text-[#A69B8A] hover:border-[#3D362E]"
                    }`}
                  >
                    <span className="block text-sm font-medium capitalize">{pid}</span>
                    <span className="mt-0.5 block text-xs text-[#847A6C] font-mono">
                      {info.timeframes.map((t) => t.toUpperCase()).join(" / ")}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Step 4: Auto-Scan Interval */}
          <div className="space-y-2.5">
            <label className="block text-xs font-semibold uppercase tracking-wider text-[#847A6C]">
              {lang === "fa" ? "۴. بازه اسکن خودکار" : "4. Auto-Scan Interval"}
            </label>
            <div className="grid grid-cols-3 gap-2.5">
              {SCAN_INTERVAL_OPTIONS.map((opt) => {
                const active = scanIntervalSec === opt.value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => setScanIntervalSec(opt.value)}
                    className={`rounded-md border px-3 py-2 text-center text-sm font-medium transition-colors ${
                      active
                        ? "border-[#D4A44A] bg-[#D4A44A]/12 text-[#F2ECE1]"
                        : "border-[#2F2A24] bg-[#141210] text-[#A69B8A] hover:border-[#3D362E]"
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Actions */}
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[#2F2A24] pt-4">
            <button
              type="button"
              onClick={onSkip}
              data-testid="wizard-skip-btn"
              className="rounded-md border border-[#2F2A24] px-4 py-2 text-sm text-[#A69B8A] hover:bg-[#221F1C] hover:text-[#F2ECE1] transition-colors"
            >
              {lang === "fa" ? (isFirstRun ? "رد شدن با پیش‌فرض" : "انصراف") : isFirstRun ? "Skip & Use Defaults" : "Cancel"}
            </button>
            <button
              type="submit"
              data-testid="wizard-finish-btn"
              className="rounded-md bg-[#D4A44A] px-5 py-2 text-sm font-semibold text-[#121110] hover:bg-[#E2B862] transition-colors"
            >
              {lang === "fa" ? (isFirstRun ? "شروع اسکن" : "ذخیره تنظیمات") : isFirstRun ? "Finish & Start Scanning" : "Save Settings"}
            </button>
          </div>
        </form>
        )}
      </div>
    </div>
  );
};
