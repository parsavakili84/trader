import React, { useEffect, useState } from "react";
import { ShieldCheck, Sliders, X, Check, Users } from "lucide-react";
import { DEFAULT_USER_CONFIG, PROFILE_TIMEFRAMES } from "../quant/engine";
import type { TimeframeProfileId, UserConfig, Venue } from "../quant/types";
import type { CustomThemePalette, ThemeId } from "../lib/theme";
import { ThemeSettingsSection } from "./ThemeSettingsSection";
import { UserManagementPanel } from "./UserManagementPanel";

interface SetupWizardProps {
  initialConfig: UserConfig;
  isFirstRun: boolean;
  onComplete: (config: UserConfig) => void;
  onSkip: () => void;
  onClose?: () => void;
  isAdmin?: boolean;
  initialTab?: "settings" | "users";
  highlightRequestId?: string | null;
  lang?: "en" | "fa";
  themeId: ThemeId;
  customPalette: CustomThemePalette;
  onPreviewTheme: (id: ThemeId, palette: CustomThemePalette) => void;
  onCommitTheme: (id: ThemeId, palette: CustomThemePalette) => void;
  onRevertTheme: () => void;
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
  initialTab = "settings",
  highlightRequestId = null,
  lang = "en",
  themeId,
  customPalette,
  onPreviewTheme,
  onCommitTheme,
  onRevertTheme,
}) => {
  const [modalTab, setModalTab] = useState<"settings" | "users">(
    isAdmin && initialTab === "users" ? "users" : "settings"
  );

  useEffect(() => {
    if (isAdmin && initialTab === "users") {
      setModalTab("users");
    }
  }, [isAdmin, initialTab, highlightRequestId]);
  const [draftThemeId, setDraftThemeId] = useState<ThemeId>(themeId);
  const [draftPalette, setDraftPalette] = useState<CustomThemePalette>(customPalette);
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

  const handleThemeSelect = (nextId: ThemeId) => {
    setDraftThemeId(nextId);
    onPreviewTheme(nextId, draftPalette);
  };

  const handleCustomPaletteChange = (nextPalette: CustomThemePalette) => {
    setDraftPalette(nextPalette);
    setDraftThemeId("custom");
    onPreviewTheme("custom", nextPalette);
  };

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault();
    onCommitTheme(draftThemeId, draftPalette);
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

  const handleCancel = () => {
    onRevertTheme();
    onSkip();
  };

  const handleDismiss = () => {
    onRevertTheme();
    onClose?.();
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-labelledby="setup-wizard-title"
      data-testid="setup-wizard"
    >
      <div className="w-full max-w-2xl rounded-xl border border-rm-border bg-rm-surface shadow-2xl overflow-hidden">
        <div className="flex items-center justify-between border-b border-rm-border bg-rm-header px-6 py-4">
          <div className="flex items-center gap-2.5">
            {isFirstRun ? (
              <ShieldCheck className="h-5 w-5 text-rm-jade" />
            ) : (
              <Sliders className="h-5 w-5 text-rm-accent" />
            )}
            <div>
              <h2 id="setup-wizard-title" className="font-display text-lg font-bold text-rm-ink">
                {lang === "fa"
                  ? isFirstRun
                    ? "راه‌اندازی سریع رادار مارکت"
                    : "تنظیمات رادار مارکت"
                  : isFirstRun
                    ? "Welcome to Radar Market — Quick Setup"
                    : "Radar Market Settings"}
              </h2>
              <p className="text-xs text-rm-subtle">
                {lang === "fa"
                  ? "اسکنر پژوهشی ساختار بازار بدون اتصال به بروکر و بدون معامله واقعی"
                  : "Strictly Read-Only multi-asset market structure & research scanner."}
              </p>
            </div>
          </div>
          {onClose && (!isFirstRun || modalTab === "users") && (
            <button
              type="button"
              onClick={handleDismiss}
              aria-label="Close settings"
              className="rounded-md p-1.5 text-rm-subtle hover:bg-rm-elevated hover:text-rm-ink transition-colors"
            >
              <X className="h-4 w-4" />
            </button>
          )}
        </div>

        {isAdmin && (
          <div className="flex items-center gap-2 border-b border-rm-border bg-rm-header px-6 py-2">
            <button
              type="button"
              onClick={() => setModalTab("settings")}
              data-testid="settings-tab-general"
              className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                modalTab === "settings"
                  ? "bg-rm-elevated text-rm-accent border border-rm-accent/35"
                  : "text-rm-subtle hover:text-rm-ink"
              }`}
            >
              <Sliders className="h-3.5 w-3.5" />
              <span>{lang === "fa" ? "تنظیمات اسکنر و ظاهر" : "Scanner & Theme"}</span>
            </button>
            <button
              type="button"
              onClick={() => setModalTab("users")}
              data-testid="settings-tab-users"
              className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                modalTab === "users"
                  ? "bg-rm-elevated text-rm-accent border border-rm-accent/35"
                  : "text-rm-subtle hover:text-rm-ink"
              }`}
            >
              <Users className="h-3.5 w-3.5" />
              <span>{lang === "fa" ? "مدیریت کاربران و تایید ورود" : "Users & Logins (Admin)"}</span>
            </button>
          </div>
        )}

        {isAdmin && modalTab === "users" ? (
          <div className="max-h-[75vh] overflow-y-auto px-6 py-5">
            <UserManagementPanel lang={lang} highlightRequestId={highlightRequestId} />
          </div>
        ) : (
        <form onSubmit={handleSave} className="max-h-[80vh] overflow-y-auto px-6 py-5 space-y-5">
          {/* Read-only commitment */}
          <div className="rounded-md border border-rm-jade/30 bg-rm-jade/10 px-4 py-3 text-xs leading-relaxed text-rm-body">
            <span className="font-semibold text-rm-jade-ink">
              {lang === "fa" ? "تعهد ایمنی و شبیه‌سازی:" : "Read-Only Safety Commitment:"}
            </span>{" "}
            {lang === "fa"
              ? "رادار مارکت هیچ سفارش مالی واقعی ثبت نمی‌کند، به حساب صرافی یا بروکر متصل نمی‌شود و هرگز کلید API خصوصی نمی‌خواهد."
              : "Radar Market never places real trades, never connects to brokerage accounts, and never asks for private exchange API keys. All indicators, market regimes, and outcome metrics are computed deterministically from public OHLCV data."}
          </div>

          {/* Step 1: Theme & Appearance */}
          <ThemeSettingsSection
            themeId={draftThemeId}
            customPalette={draftPalette}
            onChangeThemeId={handleThemeSelect}
            onChangeCustomPalette={handleCustomPaletteChange}
            lang={lang}
          />

          {/* Step 2: Watchlist */}
          <div className="space-y-2.5 border-t border-rm-border pt-4">
            <label className="block text-xs font-semibold uppercase tracking-wider text-rm-subtle">
              {lang === "fa" ? "۲. فهرست پیگیری (Watchlist)" : "2. Watchlist"}
            </label>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
              <button
                type="button"
                data-testid="preset-gold-btn"
                onClick={() => setWatchlistPreset("gold_focus")}
                className={`rounded-md border px-3 py-2.5 text-left transition-colors ${
                  watchlistPreset === "gold_focus"
                    ? "border-rm-accent bg-rm-accent/12 text-rm-ink"
                    : "border-rm-border bg-rm-header text-rm-muted hover:border-rm-border-strong"
                }`}
              >
                <div className="flex items-center justify-between">
                  <span className="text-sm font-medium text-rm-accent-hover">Gold Focus</span>
                  {watchlistPreset === "gold_focus" && <Check className="h-4 w-4 text-rm-accent" />}
                </div>
                <span className="mt-0.5 block text-[11px] text-rm-subtle font-mono">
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
                    ? "border-rm-jade bg-rm-jade/12 text-rm-ink"
                    : "border-rm-border bg-rm-header text-rm-muted hover:border-rm-border-strong"
                }`}
              >
                <div className="flex items-center justify-between">
                  <span className="text-sm font-medium text-rm-jade-ink">Forex Majors</span>
                  {watchlistPreset === "custom" && customSubPreset === "forex_majors" && (
                    <Check className="h-4 w-4 text-rm-jade" />
                  )}
                </div>
                <span className="mt-0.5 block text-[11px] text-rm-subtle font-mono">
                  EURUSD · GBP · JPY
                </span>
              </button>

              <button
                type="button"
                data-testid="preset-crypto-btn"
                onClick={() => setWatchlistPreset("crypto_majors")}
                className={`rounded-md border px-3 py-2.5 text-left transition-colors ${
                  watchlistPreset === "crypto_majors"
                    ? "border-rm-accent bg-rm-accent/12 text-rm-ink"
                    : "border-rm-border bg-rm-header text-rm-muted hover:border-rm-border-strong"
                }`}
              >
                <div className="flex items-center justify-between">
                  <span className="text-sm font-medium">Crypto Majors</span>
                  {watchlistPreset === "crypto_majors" && <Check className="h-4 w-4 text-rm-accent" />}
                </div>
                <span className="mt-0.5 block text-[11px] text-rm-subtle font-mono">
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
                    ? "border-rm-accent bg-rm-accent/12 text-rm-ink"
                    : "border-rm-border bg-rm-header text-rm-muted hover:border-rm-border-strong"
                }`}
              >
                <div className="flex items-center justify-between">
                  <span className="text-sm font-medium">All-In-One / Custom</span>
                  {watchlistPreset === "custom" && customSubPreset !== "forex_majors" && (
                    <Check className="h-4 w-4 text-rm-accent" />
                  )}
                </div>
                <span className="mt-0.5 block text-[11px] text-rm-subtle font-mono">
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
                  className="w-full rounded-md border border-rm-border bg-rm-input px-3 py-2 text-sm font-mono text-rm-ink placeholder:text-rm-subtle focus:border-rm-accent focus:outline-none"
                />
                <p className="text-[11px] text-rm-subtle">
                  Supported feeds: Gold/Silver (XAUUSD, PAXGUSDT, XAUTUSDT, XAGUSD), Forex (EURUSD, GBPUSD, USDJPY, AUDUSD, USDCHF, USDCAD), Crypto (BTCUSDT, ETHUSDT, SOLUSDT, etc.).
                </p>
              </div>
            )}
          </div>

          {/* Step 3: Public Venue Priority */}
          <div className="space-y-2.5">
            <label className="block text-xs font-semibold uppercase tracking-wider text-rm-subtle">
              {lang === "fa" ? "۳. اولویت منبع داده عمومی (بدون کلید API)" : "3. Public Data Venue Priority (No API Key Needed)"}
            </label>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <button
                type="button"
                onClick={() => setPrimaryVenue("binance")}
                className={`rounded-md border px-3.5 py-2.5 text-left transition-colors ${
                  primaryVenue === "binance"
                    ? "border-rm-accent bg-rm-accent/12 text-rm-ink"
                    : "border-rm-border bg-rm-header text-rm-muted hover:border-rm-border-strong"
                }`}
              >
                <div className="flex items-center justify-between">
                  <span className="text-sm font-medium">Binance Primary</span>
                  {primaryVenue === "binance" && <Check className="h-4 w-4 text-rm-accent" />}
                </div>
                <span className="mt-0.5 block text-xs text-rm-subtle">
                  Public REST · Bybit automatic backup
                </span>
              </button>

              <button
                type="button"
                onClick={() => setPrimaryVenue("bybit")}
                className={`rounded-md border px-3.5 py-2.5 text-left transition-colors ${
                  primaryVenue === "bybit"
                    ? "border-rm-accent bg-rm-accent/12 text-rm-ink"
                    : "border-rm-border bg-rm-header text-rm-muted hover:border-rm-border-strong"
                }`}
              >
                <div className="flex items-center justify-between">
                  <span className="text-sm font-medium">Bybit Primary</span>
                  {primaryVenue === "bybit" && <Check className="h-4 w-4 text-rm-accent" />}
                </div>
                <span className="mt-0.5 block text-xs text-rm-subtle">
                  Public REST · Binance automatic backup
                </span>
              </button>
            </div>
          </div>

          {/* Step 4: Timeframe Profile */}
          <div className="space-y-2.5">
            <label className="block text-xs font-semibold uppercase tracking-wider text-rm-subtle">
              {lang === "fa" ? "۴. پروفایل تایم‌فریم" : "4. Timeframe Profile"}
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
                        ? "border-rm-accent bg-rm-accent/12 text-rm-ink"
                        : "border-rm-border bg-rm-header text-rm-muted hover:border-rm-border-strong"
                    }`}
                  >
                    <span className="block text-sm font-medium capitalize">{pid}</span>
                    <span className="mt-0.5 block text-xs text-rm-subtle font-mono">
                      {info.timeframes.map((t) => t.toUpperCase()).join(" / ")}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Step 5: Auto-Scan Interval */}
          <div className="space-y-2.5">
            <label className="block text-xs font-semibold uppercase tracking-wider text-rm-subtle">
              {lang === "fa" ? "۵. بازه اسکن خودکار" : "5. Auto-Scan Interval"}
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
                        ? "border-rm-accent bg-rm-accent/12 text-rm-ink"
                        : "border-rm-border bg-rm-header text-rm-muted hover:border-rm-border-strong"
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Actions */}
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-rm-border pt-4">
            <button
              type="button"
              onClick={handleCancel}
              data-testid="wizard-skip-btn"
              className="rounded-md border border-rm-border px-4 py-2 text-sm text-rm-muted hover:bg-rm-elevated hover:text-rm-ink transition-colors"
            >
              {lang === "fa" ? (isFirstRun ? "رد شدن با پیش‌فرض" : "انصراف") : isFirstRun ? "Skip & Use Defaults" : "Cancel"}
            </button>
            <button
              type="submit"
              data-testid="wizard-finish-btn"
              className="rounded-md bg-rm-accent px-5 py-2 text-sm font-semibold text-rm-accent-contrast hover:bg-rm-accent-hover transition-colors"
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

