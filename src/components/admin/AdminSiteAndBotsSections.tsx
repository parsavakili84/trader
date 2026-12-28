import React, { useState } from "react";
import {
  Save,
  Loader2,
  Play,
  Pause,
  RefreshCw,
  RotateCcw,
  Sparkles,
  Zap,
  ShieldAlert,
  Brain,
  Sliders,
  AlertTriangle,
} from "lucide-react";
import type {
  AdminBotsSummary,
  ManagedSiteModuleKey,
  ModuleAccessLevel,
  SiteAdminConfig,
} from "../../lib/adminTypes";
import { runAdminBotAction } from "../../lib/adminApi";

/* ============================================================================
 * 1. SITE-WIDE SETTINGS, BRANDING, MAINTENANCE & MODULE VISIBILITY MATRIX
 * ========================================================================== */

interface AdminSiteSettingsSectionProps {
  lang: "en" | "fa";
  config: SiteAdminConfig;
  onChangeConfig: (next: SiteAdminConfig) => void;
  onSaveConfig: (next?: SiteAdminConfig) => Promise<void>;
  onResetConfig: () => Promise<void>;
  savingConfig: boolean;
}

const SITE_MODULES_META: Array<{
  key: ManagedSiteModuleKey;
  labelFa: string;
  labelEn: string;
  descFa: string;
  descEn: string;
}> = [
  {
    key: "overview",
    labelFa: "نمای کلی، نمودار و سیگنال اصلی",
    labelEn: "Overview, Chart & Primary Verdict",
    descFa: "صفحه اصلی قیمت زنده، کندل‌ها، رسم روی چارت و تصمیم",
    descEn: "Live price, candlestick chart, drawings, and executive verdict",
  },
  {
    key: "aat",
    labelFa: "ربات مجازی اسپات (AAT Bot)",
    labelEn: "Autonomous AI Trader (AAT)",
    descFa: "معامله‌گر خودکار اسپات، کالیبراسیون و کیل‌سوئیچ",
    descEn: "Autonomous paper spot engine, calibration & risk controls",
  },
  {
    key: "fvg",
    labelFa: "ربات ۲۴ ساعته FVG",
    labelEn: "24/7 FVG Bot",
    descFa: "اسکنر گپ‌های ارزش منصفانه با فیلتر روند تایم بالا",
    descEn: "Fair Value Gap scanner with HTF 4H/1D trend filtering",
  },
  {
    key: "mirza",
    labelFa: "ربات میرزا (Mirza OB Sniper)",
    labelEn: "Mirza Bot (OB + IDM + Half-SL)",
    descFa: "استراتژی اوردربلاک ۱ ساعته، CHoCH و نقدینگی میرزا",
    descEn: "1H Order Block, CHoCH sweep, Inducement & Half-SL system",
  },
  {
    key: "arena",
    labelFa: "آرنای چندپروفایلی (طلا، کریپتو، فارکس)",
    labelEn: "Multi-Profile Trading Arena (8 Bots)",
    descFa: "رقابت موازی ۸ بات از جمله Apex Fearless در ۳ بازار",
    descEn: "Parallel 8-bot AI competition across Gold, Crypto & Forex",
  },
  {
    key: "ai_history",
    labelFa: "آموزش تاریخی و شبکه‌های عصبی",
    labelEn: "Historical AI Training & Neural Lab",
    descFa: "آموزش چندساله RL/ML و مغزهای جداگانه هر بازار",
    descEn: "Multi-year causal historical trainer & isolated market brains",
  },
  {
    key: "smc_macro",
    labelFa: "ساختار SMC و ماکرو طلا/فارکس",
    labelEn: "SMC Structure & Macro Fundamentals",
    descFa: "پلی‌بوک اسمارت مانی، کالمن فیلتر و تحلیل ماکرو",
    descEn: "Smart Money Playbook, Kalman filter & macro fundamentals",
  },
  {
    key: "research",
    labelFa: "پژوهش پیشرفته و حسابرس سیگنال‌ها",
    labelEn: "Advanced Research & Signal Auditor",
    descFa: "بک‌تست، ریپلی بازار و ممیزی علّی سیگنال‌ها",
    descEn: "Causal signal auditor, replay lab & backtest analytics",
  },
  {
    key: "gemini_briefing",
    labelFa: "خلاصه تحلیلی هوش مصنوعی (Gemini)",
    labelEn: "Gemini AI Research Briefing",
    descFa: "تولید گزارش هوشمند خلاصه بازار در بخش بررسی",
    descEn: "Server-side Gemini market snapshot review & risk summary",
  },
];

export const AdminSiteSettingsSection: React.FC<AdminSiteSettingsSectionProps> = ({
  lang,
  config,
  onChangeConfig,
  onSaveConfig,
  onResetConfig,
  savingConfig,
}) => {
  const isFa = lang === "fa";
  const [symbolsInput, setSymbolsInput] = useState(config.marketDefaults.defaultSymbols.join(", "));
  const [confirmReset, setConfirmReset] = useState(false);

  const handleSaveAll = async () => {
    const parsedSymbols = Array.from(
      new Set(
        symbolsInput
          .split(/[\s,;]+/)
          .map((s) => s.trim().toUpperCase().replace(/[^A-Z0-9]/g, ""))
          .filter((s) => s.length >= 4 && s.length <= 16)
      )
    ).slice(0, 12);

    const next: SiteAdminConfig = {
      ...config,
      marketDefaults: {
        ...config.marketDefaults,
        defaultSymbols:
          parsedSymbols.length > 0 ? parsedSymbols : config.marketDefaults.defaultSymbols,
      },
    };
    onChangeConfig(next);
    await onSaveConfig(next);
  };

  return (
    <div className="space-y-6" data-testid="admin-section-site">
      {/* Row 1: Maintenance Mode */}
      <div
        className={`rounded-lg border p-5 space-y-4 ${
          config.maintenance.enabled
            ? "border-rm-amber/60 bg-rm-amber/8"
            : "border-rm-border bg-rm-surface"
        }`}
      >
        <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-rm-border">
          <div className="flex items-center gap-2.5">
            <AlertTriangle
              className={`h-4 w-4 shrink-0 ${
                config.maintenance.enabled ? "text-rm-amber" : "text-rm-subtle"
              }`}
            />
            <div>
              <h3 className="text-sm font-semibold text-rm-ink">
                {isFa ? "حالت نگهداری و بروزرسانی کل سایت (Maintenance Mode)" : "Site-Wide Maintenance Mode"}
              </h3>
              <p className="text-xs text-rm-subtle mt-0.5">
                {isFa
                  ? "با فعال کردن این گزینه، کاربران عادی پیام نگهداری را می‌بینند و تنها مدیران دسترسی کامل دارند."
                  : "Displays a maintenance screen to members while keeping full admin access active."}
              </p>
            </div>
          </div>

          <label className="inline-flex items-center gap-2.5 rounded-md border border-rm-border bg-rm-canvas px-3.5 py-2 text-xs font-semibold cursor-pointer">
            <input
              type="checkbox"
              checked={config.maintenance.enabled}
              onChange={(e) =>
                onChangeConfig({
                  ...config,
                  maintenance: { ...config.maintenance, enabled: e.target.checked },
                })
              }
              className="h-4 w-4 accent-rm-amber"
            />
            <span className={config.maintenance.enabled ? "text-rm-amber" : "text-rm-ink"}>
              {config.maintenance.enabled
                ? isFa ? "حالت نگهداری فعال است" : "Maintenance ON"
                : isFa ? "سایت در حالت عادی (باز)" : "Site Live (Normal)"}
            </span>
          </label>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
          <div className="space-y-1">
            <label className="block text-[11px] font-medium text-rm-muted">
              {isFa ? "تیتر فارسی صفحه نگهداری" : "Maintenance Title (FA)"}
            </label>
            <input
              type="text"
              value={config.maintenance.titleFa}
              onChange={(e) =>
                onChangeConfig({
                  ...config,
                  maintenance: { ...config.maintenance, titleFa: e.target.value },
                })
              }
              className="w-full rounded-md border border-rm-border bg-rm-canvas px-3 py-2 text-xs text-rm-ink focus:border-rm-accent focus:outline-none"
            />
          </div>
          <div className="space-y-1">
            <label className="block text-[11px] font-medium text-rm-muted">
              {isFa ? "تیتر انگلیسی صفحه نگهداری" : "Maintenance Title (EN)"}
            </label>
            <input
              type="text"
              dir="ltr"
              value={config.maintenance.titleEn}
              onChange={(e) =>
                onChangeConfig({
                  ...config,
                  maintenance: { ...config.maintenance, titleEn: e.target.value },
                })
              }
              className="w-full rounded-md border border-rm-border bg-rm-canvas px-3 py-2 text-xs text-rm-ink focus:border-rm-accent focus:outline-none"
            />
          </div>
          <div className="space-y-1">
            <label className="block text-[11px] font-medium text-rm-muted">
              {isFa ? "پیام فارسی نگهداری" : "Maintenance Message (FA)"}
            </label>
            <textarea
              rows={2}
              value={config.maintenance.messageFa}
              onChange={(e) =>
                onChangeConfig({
                  ...config,
                  maintenance: { ...config.maintenance, messageFa: e.target.value },
                })
              }
              className="w-full rounded-md border border-rm-border bg-rm-canvas px-3 py-2 text-xs text-rm-ink focus:border-rm-accent focus:outline-none"
            />
          </div>
          <div className="space-y-1">
            <label className="block text-[11px] font-medium text-rm-muted">
              {isFa ? "پیام انگلیسی نگهداری" : "Maintenance Message (EN)"}
            </label>
            <textarea
              rows={2}
              dir="ltr"
              value={config.maintenance.messageEn}
              onChange={(e) =>
                onChangeConfig({
                  ...config,
                  maintenance: { ...config.maintenance, messageEn: e.target.value },
                })
              }
              className="w-full rounded-md border border-rm-border bg-rm-canvas px-3 py-2 text-xs text-rm-ink focus:border-rm-accent focus:outline-none"
            />
          </div>
        </div>
      </div>

      {/* Row 2: Granular Module Visibility & Access Matrix (بخش‌به‌بخش کل سایت) */}
      <div className="rounded-lg border border-rm-border bg-rm-surface overflow-hidden">
        <div className="px-5 py-3.5 border-b border-rm-border bg-rm-header">
          <h3 className="text-sm font-semibold text-rm-ink">
            {isFa
              ? "کنترل دسترسی و نمایش جزء‌به‌جزء بخش‌های سایت"
              : "Granular Module Visibility & Access Matrix"}
          </h3>
          <p className="text-xs text-rm-subtle mt-0.5">
            {isFa
              ? "تعیین کنید هر بخش از سایت برای همه فعال باشد، فقط برای ادمین باز باشد، یا به‌طور کامل غیرفعال شود."
              : "Control whether each module across the entire site is enabled for all users, restricted to admins, or disabled."}
          </p>
        </div>

        <div className="divide-y divide-rm-border">
          {SITE_MODULES_META.map((mod) => {
            const currentLevel = config.modules[mod.key] ?? "enabled";
            return (
              <div
                key={mod.key}
                className="px-5 py-3 flex flex-wrap items-center justify-between gap-3 hover:bg-rm-elevated/30"
              >
                <div className="min-w-0 flex-1">
                  <div className="text-xs font-semibold text-rm-ink">
                    {isFa ? mod.labelFa : mod.labelEn}
                  </div>
                  <div className="text-[11px] text-rm-subtle mt-0.5">
                    {isFa ? mod.descFa : mod.descEn}
                  </div>
                </div>

                <div className="flex items-center gap-1 rounded-md border border-rm-border bg-rm-canvas p-0.5 shrink-0">
                  {(
                    [
                      ["enabled", "فعال برای همه", "Everyone"],
                      ["admin_only", "فقط ادمین", "Admin Only"],
                      ...(mod.key === "overview" ? [] : ([["disabled", "غیرفعال", "Disabled"]] as const)),
                    ] as Array<[ModuleAccessLevel, string, string]>
                  ).map(([level, faLbl, enLbl]) => {
                    const active = currentLevel === level;
                    return (
                      <button
                        key={level}
                        type="button"
                        onClick={() =>
                          onChangeConfig({
                            ...config,
                            modules: {
                              ...config.modules,
                              [mod.key]: level,
                            },
                          })
                        }
                        className={`rounded px-2.5 py-1 text-[11px] font-medium whitespace-nowrap transition-colors ${
                          active
                            ? level === "enabled"
                              ? "bg-rm-jade/20 text-rm-jade-ink"
                              : level === "admin_only"
                                ? "bg-rm-accent/20 text-rm-accent-hover"
                                : "bg-rm-crimson/20 text-rm-crimson-ink"
                            : "text-rm-muted hover:text-rm-ink"
                        }`}
                      >
                        {isFa ? faLbl : enLbl}
                      </button>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Row 3: Branding & Market/Scanner Defaults */}
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-6">
        {/* Branding */}
        <div className="rounded-lg border border-rm-border bg-rm-surface p-5 space-y-3.5">
          <div className="border-b border-rm-border pb-3">
            <h3 className="text-sm font-semibold text-rm-ink">
              {isFa ? "هویت بصری، نام و متن‌های سایت" : "Site Branding & Welcome Copy"}
            </h3>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1">
              <label className="block text-[11px] font-medium text-rm-muted">
                {isFa ? "نام فارسی سایت" : "Site Name (FA)"}
              </label>
              <input
                type="text"
                value={config.branding.siteNameFa}
                onChange={(e) =>
                  onChangeConfig({
                    ...config,
                    branding: { ...config.branding, siteNameFa: e.target.value },
                  })
                }
                className="w-full rounded-md border border-rm-border bg-rm-canvas px-3 py-2 text-xs text-rm-ink focus:border-rm-accent focus:outline-none"
              />
            </div>
            <div className="space-y-1">
              <label className="block text-[11px] font-medium text-rm-muted">
                {isFa ? "نام انگلیسی سایت" : "Site Name (EN)"}
              </label>
              <input
                type="text"
                dir="ltr"
                value={config.branding.siteNameEn}
                onChange={(e) =>
                  onChangeConfig({
                    ...config,
                    branding: { ...config.branding, siteNameEn: e.target.value },
                  })
                }
                className="w-full rounded-md border border-rm-border bg-rm-canvas px-3 py-2 text-xs text-rm-ink focus:border-rm-accent focus:outline-none"
              />
            </div>

            <div className="space-y-1">
              <label className="block text-[11px] font-medium text-rm-muted">
                {isFa ? "زیرعنوان فارسی" : "Subtitle (FA)"}
              </label>
              <input
                type="text"
                value={config.branding.subtitleFa}
                onChange={(e) =>
                  onChangeConfig({
                    ...config,
                    branding: { ...config.branding, subtitleFa: e.target.value },
                  })
                }
                className="w-full rounded-md border border-rm-border bg-rm-canvas px-3 py-2 text-xs text-rm-ink focus:border-rm-accent focus:outline-none"
              />
            </div>
            <div className="space-y-1">
              <label className="block text-[11px] font-medium text-rm-muted">
                {isFa ? "زیرعنوان انگلیسی" : "Subtitle (EN)"}
              </label>
              <input
                type="text"
                dir="ltr"
                value={config.branding.subtitleEn}
                onChange={(e) =>
                  onChangeConfig({
                    ...config,
                    branding: { ...config.branding, subtitleEn: e.target.value },
                  })
                }
                className="w-full rounded-md border border-rm-border bg-rm-canvas px-3 py-2 text-xs text-rm-ink focus:border-rm-accent focus:outline-none"
              />
            </div>
          </div>

          <div className="space-y-1">
            <label className="block text-[11px] font-medium text-rm-muted">
              {isFa ? "متن راهنمای بالای نمای کلی (فارسی)" : "Overview Welcome Guide (FA)"}
            </label>
            <textarea
              rows={2}
              value={config.branding.welcomeBannerFa}
              onChange={(e) =>
                onChangeConfig({
                  ...config,
                  branding: { ...config.branding, welcomeBannerFa: e.target.value },
                })
              }
              className="w-full rounded-md border border-rm-border bg-rm-canvas px-3 py-2 text-xs text-rm-ink focus:border-rm-accent focus:outline-none"
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1">
              <label className="block text-[11px] font-medium text-rm-muted">
                {isFa ? "زبان پیش‌فرض" : "Default Language"}
              </label>
              <select
                value={config.branding.defaultLang}
                onChange={(e) =>
                  onChangeConfig({
                    ...config,
                    branding: { ...config.branding, defaultLang: e.target.value as "fa" | "en" },
                  })
                }
                className="w-full rounded-md border border-rm-border bg-rm-canvas px-3 py-2 text-xs text-rm-ink"
              >
                <option value="fa">فارسی (FA)</option>
                <option value="en">English (EN)</option>
              </select>
            </div>
            <div className="space-y-1">
              <label className="block text-[11px] font-medium text-rm-muted">
                {isFa ? "حالت نمایش پیش‌فرض" : "Default UI Mode"}
              </label>
              <select
                value={config.branding.defaultUiMode}
                onChange={(e) =>
                  onChangeConfig({
                    ...config,
                    branding: {
                      ...config.branding,
                      defaultUiMode: e.target.value as "simple" | "advanced",
                    },
                  })
                }
                className="w-full rounded-md border border-rm-border bg-rm-canvas px-3 py-2 text-xs text-rm-ink"
              >
                <option value="simple">{isFa ? "ساده (Simple)" : "Simple"}</option>
                <option value="advanced">{isFa ? "پیشرفته (Advanced)" : "Advanced"}</option>
              </select>
            </div>
          </div>
        </div>

        {/* Market & Scanner Defaults */}
        <div className="rounded-lg border border-rm-border bg-rm-surface p-5 space-y-3.5">
          <div className="border-b border-rm-border pb-3">
            <h3 className="text-sm font-semibold text-rm-ink">
              {isFa ? "تنظیمات پیش‌فرض بازار، فید داده و اسکنر" : "Market Feeds & Scanner Defaults"}
            </h3>
          </div>

          <div className="space-y-1">
            <label className="block text-[11px] font-medium text-rm-muted">
              {isFa ? "نمادهای پیش‌فرض واچ‌لیست (با کاما جدا کنید)" : "Default Watchlist Symbols"}
            </label>
            <input
              type="text"
              dir="ltr"
              value={symbolsInput}
              onChange={(e) => setSymbolsInput(e.target.value)}
              placeholder="XAUUSD, PAXGUSDT, BTCUSDT, EURUSD"
              className="w-full rounded-md border border-rm-border bg-rm-canvas px-3 py-2 text-xs font-mono text-rm-ink focus:border-rm-accent focus:outline-none"
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1">
              <label className="block text-[11px] font-medium text-rm-muted">
                {isFa ? "صرافی مرجع داده عمومی" : "Primary Public Data Venue"}
              </label>
              <select
                value={config.marketDefaults.primaryVenue}
                onChange={(e) =>
                  onChangeConfig({
                    ...config,
                    marketDefaults: {
                      ...config.marketDefaults,
                      primaryVenue: e.target.value as "binance" | "bybit",
                    },
                  })
                }
                className="w-full rounded-md border border-rm-border bg-rm-canvas px-3 py-2 text-xs text-rm-ink"
              >
                <option value="binance">Binance Public REST</option>
                <option value="bybit">Bybit Public REST</option>
              </select>
            </div>

            <div className="space-y-1">
              <label className="block text-[11px] font-medium text-rm-muted">
                {isFa ? "پروفایل تایم‌فریم پیش‌فرض" : "Default Timeframe Profile"}
              </label>
              <select
                value={config.marketDefaults.defaultTimeframeProfile}
                onChange={(e) =>
                  onChangeConfig({
                    ...config,
                    marketDefaults: {
                      ...config.marketDefaults,
                      defaultTimeframeProfile: e.target.value as "swing" | "intraday" | "position",
                    },
                  })
                }
                className="w-full rounded-md border border-rm-border bg-rm-canvas px-3 py-2 text-xs text-rm-ink"
              >
                <option value="intraday">Intraday (5m / 15m / 1h)</option>
                <option value="swing">Swing (15m / 1h / 4h)</option>
                <option value="position">Position (1h / 4h / 1d)</option>
              </select>
            </div>

            <div className="space-y-1">
              <label className="block text-[11px] font-medium text-rm-muted">
                {isFa ? "بازه اسکن خودکار" : "Auto-Scan Interval"}
              </label>
              <select
                value={config.marketDefaults.defaultScanIntervalSec}
                onChange={(e) =>
                  onChangeConfig({
                    ...config,
                    marketDefaults: {
                      ...config.marketDefaults,
                      defaultScanIntervalSec: Number(e.target.value),
                    },
                  })
                }
                className="w-full rounded-md border border-rm-border bg-rm-canvas px-3 py-2 text-xs text-rm-ink"
              >
                <option value={300}>{isFa ? "هر ۵ دقیقه" : "Every 5 min"}</option>
                <option value={900}>{isFa ? "هر ۱۵ دقیقه" : "Every 15 min"}</option>
                <option value={1800}>{isFa ? "هر ۳۰ دقیقه" : "Every 30 min"}</option>
                <option value={3600}>{isFa ? "هر ۱ ساعت" : "Every 1 hour"}</option>
              </select>
            </div>

            <div className="space-y-1">
              <label className="block text-[11px] font-medium text-rm-muted">
                {isFa ? "حالت داده پیش‌فرض" : "Default Data Mode"}
              </label>
              <select
                value={config.marketDefaults.defaultDataMode}
                onChange={(e) =>
                  onChangeConfig({
                    ...config,
                    marketDefaults: {
                      ...config.marketDefaults,
                      defaultDataMode: e.target.value as "live" | "demo",
                    },
                  })
                }
                className="w-full rounded-md border border-rm-border bg-rm-canvas px-3 py-2 text-xs text-rm-ink"
              >
                <option value="live">{isFa ? "داده زنده بازار (Live)" : "Live Market Feed"}</option>
                <option value="demo">{isFa ? "داده آزمایشی (Demo)" : "Demo Mode"}</option>
              </select>
            </div>
          </div>

          <label className="flex items-center justify-between gap-2 rounded-md border border-rm-border bg-rm-canvas px-3 py-2 text-xs cursor-pointer">
            <span className="text-rm-body">
              {isFa ? "اجازه تغییر بین حالت زنده و آزمایشی به کاربران" : "Allow users to switch Live / Demo mode"}
            </span>
            <input
              type="checkbox"
              checked={config.marketDefaults.allowDemoModeSwitch}
              onChange={(e) =>
                onChangeConfig({
                  ...config,
                  marketDefaults: {
                    ...config.marketDefaults,
                    allowDemoModeSwitch: e.target.checked,
                  },
                })
              }
              className="accent-rm-accent"
            />
          </label>
        </div>
      </div>

      {/* Save / Reset Footer */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-rm-border bg-rm-header px-5 py-3.5">
        <div className="flex items-center gap-2">
          {confirmReset ? (
            <>
              <button
                type="button"
                disabled={savingConfig}
                onClick={() => {
                  setConfirmReset(false);
                  void onResetConfig();
                }}
                className="inline-flex items-center gap-1.5 rounded-md border border-rm-crimson bg-rm-crimson/20 px-3 py-1.5 text-xs font-semibold text-rm-crimson-ink whitespace-nowrap"
              >
                <span>{isFa ? "تایید بازنشانی کل تنظیمات" : "Confirm Factory Reset"}</span>
              </button>
              <button
                type="button"
                onClick={() => setConfirmReset(false)}
                className="rounded-md px-2.5 py-1.5 text-xs text-rm-subtle hover:text-rm-ink"
              >
                {isFa ? "انصراف" : "Cancel"}
              </button>
            </>
          ) : (
            <button
              type="button"
              onClick={() => setConfirmReset(true)}
              className="inline-flex items-center gap-1.5 rounded-md border border-rm-border bg-rm-surface px-3 py-1.5 text-xs text-rm-muted hover:text-rm-crimson-ink hover:border-rm-crimson whitespace-nowrap"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              <span>{isFa ? "بازگشت به پیش‌فرض کارخانه" : "Reset All to Defaults"}</span>
            </button>
          )}
        </div>

        <button
          type="button"
          disabled={savingConfig}
          onClick={() => void handleSaveAll()}
          className="inline-flex items-center gap-1.5 rounded-md bg-rm-accent px-5 py-2 text-xs font-semibold text-rm-accent-contrast hover:bg-rm-accent-hover disabled:opacity-50 whitespace-nowrap"
        >
          {savingConfig ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
          <span>{isFa ? "ذخیره و اعمال در کل سایت" : "Save & Apply Site-Wide"}</span>
        </button>
      </div>
    </div>
  );
};

/* ============================================================================
 * 2. BOTS & MULTI-PROFILE ARENA CONTROLLER
 * ========================================================================== */

interface AdminBotsSectionProps {
  lang: "en" | "fa";
  bots: AdminBotsSummary | null;
  onUpdateBots: (next: AdminBotsSummary) => void;
  onRefreshBots: () => Promise<void>;
  onNotifyBanner: (type: "ok" | "err", text: string) => void;
}

export const AdminBotsSection: React.FC<AdminBotsSectionProps> = ({
  lang,
  bots,
  onUpdateBots,
  onRefreshBots,
  onNotifyBanner,
}) => {
  const isFa = lang === "fa";
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [confirmResetProfile, setConfirmResetProfile] = useState<string | null>(null);

  const execAction = async (
    key: string,
    payload: Parameters<typeof runAdminBotAction>[0],
    successMsg: string
  ) => {
    setBusyAction(key);
    try {
      const res = await runAdminBotAction(payload);
      if (res.bots) onUpdateBots(res.bots);
      onNotifyBanner("ok", successMsg);
    } catch (err) {
      onNotifyBanner("err", err instanceof Error ? err.message : "Action failed.");
    } finally {
      setBusyAction(null);
    }
  };

  if (!bots) {
    return (
      <div className="rounded-lg border border-rm-border bg-rm-surface p-8 text-center text-xs text-rm-subtle">
        <Loader2 className="h-4 w-4 animate-spin inline me-2" />
        {isFa ? "در حال دریافت وضعیت ربات‌ها..." : "Loading bots status..."}
      </div>
    );
  }

  return (
    <div className="space-y-6" data-testid="admin-section-bots">
      {/* Multi-Profile Arena Control */}
      <div className="rounded-lg border border-rm-border bg-rm-surface overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5 border-b border-rm-border bg-rm-header">
          <div>
            <h3 className="text-sm font-semibold text-rm-ink">
              {isFa
                ? "کنترل مرکزی آرنای موازی ۳ بازار (۸ بات در هر پروفایل)"
                : "Multi-Profile Trading Arena Control (8 Bots × 3 Markets)"}
            </h3>
            <p className="text-xs text-rm-subtle mt-0.5">
              {isFa
                ? "مدیریت مستقل پروفایل‌های طلا، کریپتو و فارکس (شامل بات میرزا و بات Apex Fearless)"
                : "Independently control Gold, Crypto, and Forex parallel 8-bot arenas"}
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={busyAction !== null}
              onClick={() =>
                void execAction(
                  "arena_tick_all",
                  { target: "arena", action: "tick_all", profileId: "gold" },
                  isFa ? "تیک موازی هر ۳ پروفایل آرنا اجرا شد." : "Parallel tick completed across all 3 Arena profiles."
                )
              }
              className="inline-flex items-center gap-1.5 rounded-md bg-rm-accent px-3.5 py-1.5 text-xs font-semibold text-rm-accent-contrast hover:bg-rm-accent-hover disabled:opacity-50 whitespace-nowrap"
            >
              {busyAction === "arena_tick_all" ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Zap className="h-3.5 w-3.5" />
              )}
              <span>{isFa ? "اجرای تیک هر ۳ پروفایل" : "Tick All 3 Profiles"}</span>
            </button>
            <button
              type="button"
              onClick={() => void onRefreshBots()}
              className="inline-flex items-center rounded-md border border-rm-border bg-rm-surface p-1.5 text-rm-muted hover:text-rm-ink"
            >
              <RefreshCw className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-3 divide-y lg:divide-y-0 lg:divide-x lg:rtl:divide-x-reverse divide-rm-border">
          {bots.arenaProfiles.map((p) => {
            const retPct =
              p.startingEquityUsd > 0
                ? ((p.totalEquityUsd / Math.max(1, p.botCount) - p.startingEquityUsd) /
                    p.startingEquityUsd) *
                  100
                : 0;
            return (
              <div key={p.profileId} className="p-4 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <div className="text-sm font-semibold text-rm-ink">
                      {isFa ? p.labelFa : p.labelEn}
                    </div>
                    <div className="text-[11px] font-mono tabular-nums text-rm-subtle">
                      Gen {p.generation} · {p.botCount} {isFa ? "بات" : "bots"} · {p.tickIntervalMinutes}m
                    </div>
                  </div>
                  <span
                    className={`text-xs font-medium ${
                      p.paused ? "text-rm-amber" : "text-rm-jade"
                    }`}
                  >
                    {p.paused ? (isFa ? "متوقف" : "Paused") : isFa ? "در حال اجرا" : "Running"}
                  </span>
                </div>

                <div className="grid grid-cols-2 gap-2 text-xs font-mono tabular-nums border-y border-rm-border py-2.5">
                  <div>
                    <div className="text-[10.5px] font-sans text-rm-subtle">
                      {isFa ? "برترین بات" : "Top Bot"}
                    </div>
                    <div className="text-rm-ink truncate font-sans font-medium">{p.topBotName}</div>
                  </div>
                  <div className="text-end">
                    <div className="text-[10.5px] font-sans text-rm-subtle">
                      {isFa ? "بازده برتر / وین‌ریت" : "Top Return / WR"}
                    </div>
                    <div className={p.topBotReturnPct >= 0 ? "text-rm-jade" : "text-rm-crimson"}>
                      {p.topBotReturnPct >= 0 ? "+" : ""}
                      {p.topBotReturnPct.toFixed(2)}% · {p.avgWinRatePct.toFixed(0)}%
                    </div>
                  </div>
                  <div className="col-span-2 flex items-center justify-between text-[11px] text-rm-subtle pt-1">
                    <span>Avg Eq Ret: {retPct >= 0 ? "+" : ""}{retPct.toFixed(2)}%</span>
                    <span>
                      {p.lastTickAtUtc ? p.lastTickAtUtc.slice(11, 19) + " UTC" : "—"}
                    </span>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    disabled={busyAction !== null}
                    onClick={() =>
                      void execAction(
                        `arena_tick_${p.profileId}`,
                        { target: "arena", action: "tick", profileId: p.profileId },
                        isFa ? `تیک ${p.labelFa} اجرا شد.` : `${p.labelEn} tick completed.`
                      )
                    }
                    className="inline-flex items-center gap-1 rounded border border-rm-border bg-rm-canvas px-2.5 py-1 text-[11px] text-rm-ink hover:border-rm-accent disabled:opacity-50"
                  >
                    {busyAction === `arena_tick_${p.profileId}` ? (
                      <Loader2 className="h-3 w-3 animate-spin" />
                    ) : (
                      <Play className="h-3 w-3 text-rm-jade" />
                    )}
                    <span>{isFa ? "تیک" : "Tick"}</span>
                  </button>

                  <button
                    type="button"
                    disabled={busyAction !== null}
                    onClick={() =>
                      void execAction(
                        `arena_toggle_${p.profileId}`,
                        {
                          target: "arena",
                          action: p.paused ? "resume" : "pause",
                          profileId: p.profileId,
                        },
                        p.paused
                          ? isFa ? `${p.labelFa} از سر گرفته شد.` : `${p.labelEn} resumed.`
                          : isFa ? `${p.labelFa} متوقف شد.` : `${p.labelEn} paused.`
                      )
                    }
                    className="inline-flex items-center gap-1 rounded border border-rm-border bg-rm-canvas px-2.5 py-1 text-[11px] text-rm-ink hover:border-rm-accent disabled:opacity-50"
                  >
                    {p.paused ? <Play className="h-3 w-3" /> : <Pause className="h-3 w-3" />}
                    <span>{p.paused ? (isFa ? "ادامه" : "Resume") : isFa ? "توقف" : "Pause"}</span>
                  </button>

                  <button
                    type="button"
                    disabled={busyAction !== null}
                    onClick={() =>
                      void execAction(
                        `arena_evolve_${p.profileId}`,
                        { target: "arena", action: "evolve", profileId: p.profileId },
                        isFa ? `نسل جدید در ${p.labelFa} تکامل یافت.` : `${p.labelEn} evolved.`
                      )
                    }
                    className="inline-flex items-center gap-1 rounded border border-rm-border bg-rm-canvas px-2.5 py-1 text-[11px] text-rm-ink hover:border-rm-accent disabled:opacity-50"
                  >
                    <Sparkles className="h-3 w-3 text-rm-accent" />
                    <span>{isFa ? "تکامل" : "Evolve"}</span>
                  </button>

                  <button
                    type="button"
                    disabled={busyAction !== null}
                    onClick={() =>
                      void execAction(
                        `arena_warm_${p.profileId}`,
                        { target: "arena", action: "warm_start", profileId: p.profileId },
                        isFa ? `آموزش اولیه تاریخی ${p.labelFa} انجام شد.` : `${p.labelEn} warm-start complete.`
                      )
                    }
                    className="inline-flex items-center gap-1 rounded border border-rm-border bg-rm-canvas px-2.5 py-1 text-[11px] text-rm-muted hover:text-rm-ink hover:border-rm-accent disabled:opacity-50"
                  >
                    <span>{isFa ? "آموزش تاریخچه" : "Warm-Start"}</span>
                  </button>

                  {confirmResetProfile === p.profileId ? (
                    <button
                      type="button"
                      disabled={busyAction !== null}
                      onClick={() => {
                        setConfirmResetProfile(null);
                        void execAction(
                          `arena_reset_${p.profileId}`,
                          { target: "arena", action: "reset", profileId: p.profileId },
                          isFa ? `پروفایل ${p.labelFa} ریست شد.` : `${p.labelEn} reset.`
                        );
                      }}
                      className="rounded border border-rm-crimson bg-rm-crimson/20 px-2 py-1 text-[11px] font-semibold text-rm-crimson-ink"
                    >
                      {isFa ? "تایید ریست" : "Confirm"}
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setConfirmResetProfile(p.profileId)}
                      className="rounded border border-rm-border bg-rm-canvas px-2 py-1 text-[11px] text-rm-crimson-ink hover:border-rm-crimson"
                    >
                      {isFa ? "ریست" : "Reset"}
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Row 2: AAT Spot Bot + FVG 24/7 Bot */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* AAT Controller */}
        <div className="rounded-lg border border-rm-border bg-rm-surface p-5 space-y-4">
          <div className="flex items-center justify-between border-b border-rm-border pb-3">
            <div>
              <h3 className="text-sm font-semibold text-rm-ink">
                {isFa ? "ربات معامله‌گر اسپات خودکار (AAT)" : "Autonomous AI Trader (AAT Spot Paper)"}
              </h3>
              <p className="text-[11px] font-mono tabular-nums text-rm-subtle mt-0.5">
                Equity: ${bots.aat.primaryEquityUsd.toLocaleString("en-US", { maximumFractionDigits: 2 })} ·{" "}
                {bots.aat.primaryOpenPositions} {isFa ? "پوزیشن باز" : "open positions"}
              </p>
            </div>
            <span
              className={`text-xs font-semibold ${
                bots.aat.primaryKillSwitch
                  ? "text-rm-crimson"
                  : bots.aat.primaryPaused
                    ? "text-rm-amber"
                    : "text-rm-jade"
              }`}
            >
              {bots.aat.primaryKillSwitch
                ? isFa ? "کیل‌سوئیچ فعال" : "Kill-Switch ON"
                : bots.aat.primaryPaused
                  ? isFa ? "متوقف" : "Paused"
                  : isFa ? "فعال" : "Running"}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={busyAction !== null}
              onClick={() =>
                void execAction(
                  "aat_toggle",
                  { target: "aat", action: bots.aat.primaryPaused ? "resume" : "pause" },
                  bots.aat.primaryPaused
                    ? isFa ? "ربات AAT فعال شد." : "AAT resumed."
                    : isFa ? "ربات AAT متوقف شد." : "AAT paused."
                )
              }
              className="inline-flex items-center gap-1.5 rounded-md border border-rm-border bg-rm-canvas px-3 py-1.5 text-xs text-rm-ink hover:border-rm-accent disabled:opacity-50"
            >
              {bots.aat.primaryPaused ? <Play className="h-3.5 w-3.5 text-rm-jade" /> : <Pause className="h-3.5 w-3.5 text-rm-amber" />}
              <span>{bots.aat.primaryPaused ? (isFa ? "شروع / ادامه" : "Resume") : isFa ? "توقف موقت" : "Pause"}</span>
            </button>

            <button
              type="button"
              disabled={busyAction !== null}
              onClick={() =>
                void execAction(
                  "aat_cycle",
                  { target: "aat", action: "cycle" },
                  isFa ? "چرخه ارزیابی AAT اجرا شد." : "AAT evaluation cycle executed."
                )
              }
              className="inline-flex items-center gap-1.5 rounded-md border border-rm-border bg-rm-canvas px-3 py-1.5 text-xs text-rm-ink hover:border-rm-accent disabled:opacity-50"
            >
              {busyAction === "aat_cycle" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Zap className="h-3.5 w-3.5 text-rm-accent" />}
              <span>{isFa ? "اجرای چرخه آنی" : "Run Cycle Now"}</span>
            </button>

            <button
              type="button"
              disabled={busyAction !== null}
              onClick={() =>
                void execAction(
                  "aat_ks",
                  {
                    target: "aat",
                    action: bots.aat.primaryKillSwitch ? "kill_switch_clear" : "kill_switch_engage",
                  },
                  bots.aat.primaryKillSwitch
                    ? isFa ? "کیل‌سوئیچ اضطراری AAT غیرفعال شد." : "AAT kill-switch cleared."
                    : isFa ? "کیل‌سوئیچ اضطراری AAT فعال شد." : "AAT kill-switch engaged."
                )
              }
              className={`inline-flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-xs font-medium disabled:opacity-50 ${
                bots.aat.primaryKillSwitch
                  ? "border-rm-jade/60 bg-rm-jade/15 text-rm-jade-ink"
                  : "border-rm-crimson/60 bg-rm-crimson/12 text-rm-crimson-ink"
              }`}
            >
              <ShieldAlert className="h-3.5 w-3.5" />
              <span>
                {bots.aat.primaryKillSwitch
                  ? isFa ? "رفع کیل‌سوئیچ" : "Clear Kill-Switch"
                  : isFa ? "توقف اضطراری (Kill-Switch)" : "Engage Kill-Switch"}
              </span>
            </button>
          </div>
        </div>

        {/* FVG 24/7 Bot Controller */}
        <div className="rounded-lg border border-rm-border bg-rm-surface p-5 space-y-4">
          <div className="flex items-center justify-between border-b border-rm-border pb-3">
            <div>
              <h3 className="text-sm font-semibold text-rm-ink">
                {isFa ? "ربات مستقل ۲۴ ساعته FVG" : "Standalone 24/7 FVG Bot"}
              </h3>
              <p className="text-[11px] font-mono tabular-nums text-rm-subtle mt-0.5">
                {bots.fvg.primaryOpenTrades} {isFa ? "معامله باز" : "open paper trades"} ·{" "}
                {bots.fvg.primarySymbols.slice(0, 5).join(", ") || "—"}
              </p>
            </div>
            <span className={`text-xs font-semibold ${bots.fvg.primaryEnabled ? "text-rm-jade" : "text-rm-amber"}`}>
              {bots.fvg.primaryEnabled ? (isFa ? "فعال" : "Enabled") : isFa ? "متوقف" : "Paused"}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={busyAction !== null}
              onClick={() =>
                void execAction(
                  "fvg_toggle",
                  { target: "fvg", action: bots.fvg.primaryEnabled ? "pause" : "enable" },
                  bots.fvg.primaryEnabled
                    ? isFa ? "ربات FVG متوقف شد." : "FVG Bot paused."
                    : isFa ? "ربات FVG فعال شد." : "FVG Bot enabled."
                )
              }
              className="inline-flex items-center gap-1.5 rounded-md border border-rm-border bg-rm-canvas px-3 py-1.5 text-xs text-rm-ink hover:border-rm-accent disabled:opacity-50"
            >
              {bots.fvg.primaryEnabled ? <Pause className="h-3.5 w-3.5 text-rm-amber" /> : <Play className="h-3.5 w-3.5 text-rm-jade" />}
              <span>{bots.fvg.primaryEnabled ? (isFa ? "توقف ربات FVG" : "Pause FVG Bot") : isFa ? "فعال‌سازی ربات FVG" : "Enable FVG Bot"}</span>
            </button>

            <button
              type="button"
              disabled={busyAction !== null}
              onClick={() =>
                void execAction(
                  "fvg_scan",
                  { target: "fvg", action: "scan" },
                  isFa ? "اسکن فوری ربات FVG انجام شد." : "Manual FVG Bot scan completed."
                )
              }
              className="inline-flex items-center gap-1.5 rounded-md border border-rm-border bg-rm-canvas px-3 py-1.5 text-xs text-rm-ink hover:border-rm-accent disabled:opacity-50"
            >
              {busyAction === "fvg_scan" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Zap className="h-3.5 w-3.5 text-rm-accent" />}
              <span>{isFa ? "اجرای اسکن آنی FVG" : "Run FVG Scan Now"}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

/* ============================================================================
 * 3. AI, ISOLATED NEURAL MARKET BRAINS & GEMINI MANAGEMENT
 * ========================================================================== */

interface AdminAiSectionProps {
  lang: "en" | "fa";
  config: SiteAdminConfig;
  onChangeConfig: (next: SiteAdminConfig) => void;
  onSaveConfig: (next?: SiteAdminConfig) => Promise<void>;
  savingConfig: boolean;
  bots: AdminBotsSummary | null;
  geminiConfigured: boolean;
  onUpdateBots: (next: AdminBotsSummary) => void;
  onNotifyBanner: (type: "ok" | "err", text: string) => void;
}

export const AdminAiSection: React.FC<AdminAiSectionProps> = ({
  lang,
  config,
  onChangeConfig,
  onSaveConfig,
  savingConfig,
  bots,
  geminiConfigured,
  onUpdateBots,
  onNotifyBanner,
}) => {
  const isFa = lang === "fa";
  const [trainSymbol, setTrainSymbol] = useState("XAUUSD");
  const [trainTf, setTrainTf] = useState<"1h" | "4h" | "1d">("4h");
  const [trainYears, setTrainYears] = useState(3);
  const [trainEpochs, setTrainEpochs] = useState(4);
  const [training, setTraining] = useState(false);

  const handleTrainBrain = async (e: React.FormEvent) => {
    e.preventDefault();
    setTraining(true);
    try {
      const res = await runAdminBotAction({
        target: "brain",
        action: "train_one",
        symbol: trainSymbol.trim().toUpperCase(),
        timeframe: trainTf,
        years: trainYears,
        epochs: trainEpochs,
      });
      if (res.bots) onUpdateBots(res.bots);
      onNotifyBanner(
        res.ok ? "ok" : "err",
        res.ok
          ? isFa
            ? `آموزش عمیق مغز مستقل ${trainSymbol.toUpperCase()} (${trainTf}) تکمیل و ذخیره شد.`
            : `Isolated brain ${trainSymbol.toUpperCase()} (${trainTf}) trained and persisted.`
          : isFa
            ? "آموزش این بازار در حال اجرا است یا با خطا مواجه شد."
            : "Market brain training failed or is already busy."
      );
    } catch (err) {
      onNotifyBanner("err", err instanceof Error ? err.message : "Training failed.");
    } finally {
      setTraining(false);
    }
  };

  return (
    <div className="space-y-6" data-testid="admin-section-ai">
      {/* Gemini AI Research Briefing Policy */}
      <div className="rounded-lg border border-rm-border bg-rm-surface p-5 flex flex-wrap items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2 text-sm font-semibold text-rm-ink">
            <Sliders className="h-4 w-4 text-rm-accent" />
            <span>{isFa ? "خلاصه تحلیلی Gemini AI (سمت سرور)" : "Server-Side Gemini AI Research Briefing"}</span>
          </div>
          <p className="text-xs text-rm-subtle">
            {geminiConfigured
              ? isFa
                ? "کلید API سمت سرور تنظیم شده است. می‌توانید دسترسی این بخش را برای کاربران کنترل کنید."
                : "Server-side Gemini API key is configured. Manage availability across roles below."
              : isFa
                ? "کلید GEMINI_API_KEY در متغیرهای سرور تنظیم نشده (حالت قالب قطعی فعال است)."
                : "GEMINI_API_KEY is not configured on the server (deterministic template fallback active)."}
          </p>
        </div>

        <div className="flex items-center gap-2">
          <select
            value={config.modules.gemini_briefing}
            onChange={(e) => {
              const next: SiteAdminConfig = {
                ...config,
                modules: {
                  ...config.modules,
                  gemini_briefing: e.target.value as ModuleAccessLevel,
                },
              };
              onChangeConfig(next);
              void onSaveConfig(next);
            }}
            disabled={savingConfig}
            className="rounded-md border border-rm-border bg-rm-canvas px-3 py-1.5 text-xs text-rm-ink"
          >
            <option value="enabled">{isFa ? "فعال برای همه" : "Enabled for All"}</option>
            <option value="admin_only">{isFa ? "فقط ادمین" : "Admin Only"}</option>
            <option value="disabled">{isFa ? "غیرفعال" : "Disabled"}</option>
          </select>
        </div>
      </div>

      {/* Train Isolated Per-Market Deep Neural Brain */}
      <form
        onSubmit={handleTrainBrain}
        className="rounded-lg border border-rm-border bg-rm-surface p-5 space-y-4"
      >
        <div className="border-b border-rm-border pb-3">
          <h3 className="text-sm font-semibold text-rm-ink">
            {isFa
              ? "آموزش عمیق و ایزوله شبکه عصبی هر بازار (بدون تداخل دیتا)"
              : "Train Isolated Per-Market Deep Neural Brain"}
          </h3>
          <p className="text-xs text-rm-subtle mt-0.5">
            {isFa
              ? "هر نماد و تایم‌فریم وزن‌های شبکه عصبی، حافظه ضرر و داده‌های تاریخی چندساله کاملاً مستقل از بازارهای دیگر دارد."
              : "Every symbol and timeframe maintains isolated neural weights, loss-pattern memory, and multi-year history."}
          </p>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
          <div className="space-y-1">
            <label className="block text-[11px] font-medium text-rm-muted">
              {isFa ? "نماد بازار" : "Market Symbol"}
            </label>
            <select
              value={trainSymbol}
              onChange={(e) => setTrainSymbol(e.target.value)}
              className="w-full rounded-md border border-rm-border bg-rm-canvas px-3 py-2 text-xs font-mono text-rm-ink"
            >
              <option value="XAUUSD">XAUUSD (Gold)</option>
              <option value="PAXGUSDT">PAXGUSDT (Gold 24/7)</option>
              <option value="BTCUSDT">BTCUSDT (Bitcoin)</option>
              <option value="ETHUSDT">ETHUSDT (Ethereum)</option>
              <option value="SOLUSDT">SOLUSDT (Solana)</option>
              <option value="EURUSD">EURUSD (Forex)</option>
              <option value="GBPUSD">GBPUSD (Forex)</option>
              <option value="USDJPY">USDJPY (Forex)</option>
            </select>
          </div>

          <div className="space-y-1">
            <label className="block text-[11px] font-medium text-rm-muted">
              {isFa ? "تایم‌فریم" : "Timeframe"}
            </label>
            <select
              value={trainTf}
              onChange={(e) => setTrainTf(e.target.value as "1h" | "4h" | "1d")}
              className="w-full rounded-md border border-rm-border bg-rm-canvas px-3 py-2 text-xs font-mono text-rm-ink"
            >
              <option value="1h">1H</option>
              <option value="4h">4H</option>
              <option value="1d">1D</option>
            </select>
          </div>

          <div className="space-y-1">
            <label className="block text-[11px] font-medium text-rm-muted">
              {isFa ? "عمق تاریخچه (سال)" : "History Depth (Years)"}
            </label>
            <input
              type="number"
              min={1}
              max={5}
              value={trainYears}
              onChange={(e) => setTrainYears(Number(e.target.value) || 3)}
              className="w-full rounded-md border border-rm-border bg-rm-canvas px-3 py-2 text-xs font-mono tabular-nums text-rm-ink"
            />
          </div>

          <div className="space-y-1">
            <label className="block text-[11px] font-medium text-rm-muted">
              {isFa ? "تعداد دور آموزش (Epochs)" : "Training Epochs"}
            </label>
            <input
              type="number"
              min={2}
              max={6}
              value={trainEpochs}
              onChange={(e) => setTrainEpochs(Number(e.target.value) || 4)}
              className="w-full rounded-md border border-rm-border bg-rm-canvas px-3 py-2 text-xs font-mono tabular-nums text-rm-ink"
            />
          </div>
        </div>

        <div className="flex justify-end">
          <button
            type="submit"
            disabled={training}
            className="inline-flex items-center gap-1.5 rounded-md bg-rm-accent px-4 py-2 text-xs font-semibold text-rm-accent-contrast hover:bg-rm-accent-hover disabled:opacity-50 whitespace-nowrap"
          >
            {training ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Brain className="h-3.5 w-3.5" />}
            <span>{isFa ? "شروع آموزش عمیق این بازار" : "Train Isolated Brain"}</span>
          </button>
        </div>
      </form>

      {/* Trained Isolated Brains Table */}
      <div className="rounded-lg border border-rm-border bg-rm-surface overflow-hidden">
        <div className="px-5 py-3.5 border-b border-rm-border bg-rm-header flex items-center justify-between">
          <div>
            <h3 className="text-sm font-semibold text-rm-ink">
              {isFa ? "مغزهای عصبی ذخیره‌شده در بک‌اند" : "Persisted Per-Market Neural Specialists"}
            </h3>
            <p className="text-[11px] font-mono tabular-nums text-rm-subtle">
              {bots?.brains.totalSpecialists ?? 0} {isFa ? "مدل مستقل ذخیره شده" : "isolated models persisted"}
            </p>
          </div>
        </div>

        {!bots || bots.brains.topSpecialists.length === 0 ? (
          <div className="p-8 text-center text-xs text-rm-subtle">
            {isFa
              ? "هنوز مغز عصبی مستقلی ذخیره نشده است. از فرم بالا آموزش اولین بازار را شروع کنید."
              : "No isolated per-market neural brains saved yet. Train your first specialist above."}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table dir="ltr" className="w-full text-left text-xs font-mono tabular-nums border-collapse">
              <thead>
                <tr className="border-b border-rm-border bg-rm-canvas text-[11px] font-sans text-rm-subtle">
                  <th className="py-2.5 px-4">Scope</th>
                  <th className="py-2.5 px-4">Version</th>
                  <th className="py-2.5 px-4">OOS Win Rate</th>
                  <th className="py-2.5 px-4">Profit Factor</th>
                  <th className="py-2.5 px-4">Loss Patterns</th>
                  <th className="py-2.5 px-4">Last Trained</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-rm-border/70">
                {bots.brains.topSpecialists.map((s) => (
                  <tr key={s.scopeKey} className="hover:bg-rm-elevated/35">
                    <td className="py-2.5 px-4 font-semibold text-rm-ink">{s.scopeKey}</td>
                    <td className="py-2.5 px-4 text-rm-muted">v{s.modelVersion}</td>
                    <td className={`py-2.5 px-4 ${s.oosWinRatePct >= 52 ? "text-rm-jade" : "text-rm-amber"}`}>
                      {s.oosWinRatePct.toFixed(1)}%
                    </td>
                    <td className={`py-2.5 px-4 ${s.oosProfitFactor >= 1.2 ? "text-rm-jade" : "text-rm-ink"}`}>
                      {s.oosProfitFactor.toFixed(2)}
                    </td>
                    <td className="py-2.5 px-4 text-rm-muted">{s.lossPatternsCount}</td>
                    <td className="py-2.5 px-4 text-rm-subtle">
                      {s.trainedAtUtc ? s.trainedAtUtc.replace("T", " ").slice(0, 16) : "—"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
};
