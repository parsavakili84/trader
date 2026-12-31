import React, { useState } from "react";
import {
  Bot,
  Brain,
  FlaskConical,
  Languages,
  Layers,
  LogOut,
  Settings,
  ShieldCheck,
  SignalLow,
  SlidersHorizontal,
  Sun,
  Vibrate,
  Wrench,
  X,
} from "lucide-react";
import type { WorkspaceTab } from "../quant/types";
import type { PwaUpdateState } from "../lib/usePwaUpdate";
import type { CustomThemePalette, ThemeId } from "../lib/theme";
import {
  isHapticsEnabled,
  isHapticsSupported,
  setHapticsEnabled,
  triggerHaptic,
  useMobileNetworkProfile,
  type ScreenWakeLockState,
} from "../lib/mobileExperience";
import { DraggableBottomSheet } from "./DraggableBottomSheet";
import { PwaSidebarActions } from "./PwaControls";
import { ThemeSwitcherMenu } from "./ThemeSwitcherMenu";

interface MobileWorkspaceItem {
  key: string;
  tab?: WorkspaceTab;
  labelFa: string;
  labelEn: string;
  descFa: string;
  descEn: string;
  active: boolean;
  visible: boolean;
  icon: React.ComponentType<{ className?: string }>;
  onClick: () => void;
}

interface MobileWorkspaceSheetProps {
  open: boolean;
  onClose: () => void;
  activeTab: WorkspaceTab;
  uiMode: "simple" | "advanced";
  onChangeUiMode: (mode: "simple" | "advanced") => void;
  lang: "fa" | "en";
  onToggleLang: () => void;
  isAdmin: boolean;
  visibility: {
    aat: boolean;
    smc_macro: boolean;
    ai_history: boolean;
    research: boolean;
    fvg: boolean;
    mirza: boolean;
  };
  onSelectTab: (tab: WorkspaceTab) => void;
  onOpenAdmin: () => void;
  onOpenTechDrawer: () => void;
  onOpenSettings: () => void;
  onSignOut: () => void;
  authBusy: boolean;
  themeId: ThemeId;
  customPalette: CustomThemePalette;
  onSelectTheme: (id: ThemeId) => void;
  onOpenCustomizeTheme: () => void;
  pwaUpdate: PwaUpdateState;
  wakeLock: ScreenWakeLockState;
}

export const MobileWorkspaceSheet: React.FC<MobileWorkspaceSheetProps> = ({
  open,
  onClose,
  activeTab,
  uiMode,
  onChangeUiMode,
  lang,
  onToggleLang,
  isAdmin,
  visibility,
  onSelectTab,
  onOpenAdmin,
  onOpenTechDrawer,
  onOpenSettings,
  onSignOut,
  authBusy,
  themeId,
  customPalette,
  onSelectTheme,
  onOpenCustomizeTheme,
  pwaUpdate,
  wakeLock,
}) => {
  const isFa = lang === "fa";
  const [hapticsOn, setHapticsOn] = useState<boolean>(() => isHapticsEnabled());
  const hapticsSupported = isHapticsSupported();
  const networkProfile = useMobileNetworkProfile();

  const allWorkspaceItems: MobileWorkspaceItem[] = [
    {
      key: "aat",
      tab: "aat",
      labelFa: "ربات مجازی AAT",
      labelEn: "AAT Paper Bot",
      descFa: "شبیه‌سازی اسپات و ژورنال",
      descEn: "Spot bot & journal",
      active: activeTab === "aat",
      visible: visibility.aat,
      icon: Bot,
      onClick: () => {
        triggerHaptic("tap");
        onSelectTab("aat");
        onClose();
      },
    },
    {
      key: "research",
      tab: "research",
      labelFa: "آزمایشگاه کوانت",
      labelEn: "Quant Research",
      descFa: "مونت‌کارلو، همبستگی و ریسک",
      descEn: "Monte Carlo & Risk X-Ray",
      active: activeTab === "research",
      visible: visibility.research,
      icon: FlaskConical,
      onClick: () => {
        triggerHaptic("tap");
        onSelectTab("research");
        onClose();
      },
    },
    {
      key: "smc_macro",
      tab: "smc_macro",
      labelFa: "ساختار و اخبار کلان",
      labelEn: "SMC & Macro",
      descFa: "نقدینگی و تقویم اقتصادی",
      descEn: "Liquidity & macro feed",
      active: activeTab === "smc_macro",
      visible: visibility.smc_macro,
      icon: Layers,
      onClick: () => {
        triggerHaptic("tap");
        onSelectTab("smc_macro");
        onClose();
      },
    },
    {
      key: "ai_history",
      tab: "ai_history",
      labelFa: "آموزش و تاریخچه AI",
      labelEn: "AI & History",
      descFa: "حافظه یادگیری مدل‌ها",
      descEn: "RL model memory",
      active: activeTab === "ai_history",
      visible: visibility.ai_history,
      icon: Brain,
      onClick: () => {
        triggerHaptic("tap");
        onSelectTab("ai_history");
        onClose();
      },
    },
    {
      key: "tech_drawer",
      labelFa: "جزئیات فنی",
      labelEn: "Tech Details",
      descFa: "شاخص‌ها و آمار کامل",
      descEn: "Indicators & raw stats",
      active: false,
      visible: true,
      icon: SlidersHorizontal,
      onClick: () => {
        triggerHaptic("tap");
        onOpenTechDrawer();
        onClose();
      },
    },
    {
      key: "admin",
      labelFa: "پنل مدیریت",
      labelEn: "Admin Center",
      descFa: "مدیریت کاربران و سایت",
      descEn: "Users & platform config",
      active: activeTab === "admin",
      visible: isAdmin,
      icon: ShieldCheck,
      onClick: () => {
        triggerHaptic("tap");
        onOpenAdmin();
        onClose();
      },
    },
  ];
  const workspaceItems = allWorkspaceItems.filter((item) => item.visible);

  const handleToggleHaptics = () => {
    const next = !hapticsOn;
    setHapticsEnabled(next);
    setHapticsOn(next);
    if (next) triggerHaptic("success");
  };

  const header = (
    <div className="flex items-center justify-between gap-3 px-4 pb-3 border-b border-rm-border">
      <div className="flex items-center gap-2">
        <Wrench className="h-4 w-4 text-rm-accent" />
        <h2 className="text-sm font-semibold text-rm-ink">
          {isFa ? "فضاهای کاری و امکانات موبایل" : "Workspaces & Mobile Controls"}
        </h2>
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

  return (
    <DraggableBottomSheet
      open={open}
      onClose={onClose}
      ariaLabel={
        isFa ? "منوی فضاهای کاری و امکانات موبایل" : "Workspaces & Mobile Controls"
      }
      testId="mobile-workspace-sheet"
      dir={isFa ? "rtl" : "ltr"}
      maxHeightRatio={0.86}
      header={header}
    >
      <div className="px-4 py-3.5 space-y-4">
        {/* Data Saver / Low-Bandwidth Smart Mode Notice */}
        {networkProfile.isConstrained && (
          <div className="flex items-center gap-2 rounded-xl border border-rm-amber/40 bg-rm-amber/10 px-3 py-2 text-[11px] text-rm-amber">
            <SignalLow className="h-4 w-4 shrink-0" />
            <span>
              {isFa
                ? "حالت صرفه‌جویی اینترنت فعال است — اسکن خودکار پس‌زمینه برای کاهش مصرف بهینه شد."
                : "Data Saver / low-bandwidth detected — background polling is throttled to save data."}
            </span>
          </div>
        )}

        {/* 2-Column Thumb-Zone Workspace Grid */}
        <div className="grid grid-cols-2 gap-2">
          {workspaceItems.map((item) => {
            const Icon = item.icon;
            return (
              <button
                key={item.key}
                type="button"
                onClick={item.onClick}
                data-testid={`mobile-sheet-nav-${item.key}`}
                className={`flex items-start gap-2.5 rounded-2xl border p-3 min-h-[60px] text-start transition-colors active:scale-[0.98] ${
                  item.active
                    ? "border-rm-accent bg-rm-accent/12 text-rm-ink"
                    : "border-rm-border bg-rm-canvas/60 text-rm-body hover:border-rm-accent/50 hover:text-rm-ink"
                }`}
              >
                <span
                  className={`mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-xl ${
                    item.active
                      ? "bg-rm-accent text-rm-accent-contrast"
                      : "bg-rm-surface text-rm-accent border border-rm-border"
                  }`}
                >
                  <Icon className="h-4 w-4" />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block text-xs font-semibold text-rm-ink truncate">
                    {isFa ? item.labelFa : item.labelEn}
                  </span>
                  <span className="block text-[10.5px] text-rm-muted truncate mt-0.5">
                    {isFa ? item.descFa : item.descEn}
                  </span>
                </span>
              </button>
            );
          })}
        </div>

        {/* Mobile Ergonomic Controls: Display Mode + Wake Lock + Haptics */}
        <div className="rounded-2xl border border-rm-border bg-rm-canvas/50 p-3 space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-medium text-rm-muted">
              {isFa ? "حالت نمایش محیط کاری" : "Workspace Density"}
            </span>
            <div
              className="grid grid-cols-2 gap-1 rounded-lg border border-rm-border bg-rm-surface p-0.5 w-40"
              role="group"
            >
              <button
                type="button"
                onClick={() => {
                  triggerHaptic("tap");
                  onChangeUiMode("simple");
                }}
                className={`min-h-[34px] rounded-md text-xs font-medium transition-colors ${
                  uiMode === "simple"
                    ? "bg-rm-accent text-rm-accent-contrast"
                    : "text-rm-muted hover:text-rm-ink"
                }`}
              >
                {isFa ? "ساده" : "Simple"}
              </button>
              <button
                type="button"
                onClick={() => {
                  triggerHaptic("tap");
                  onChangeUiMode("advanced");
                }}
                className={`min-h-[34px] rounded-md text-xs font-medium transition-colors ${
                  uiMode === "advanced"
                    ? "bg-rm-accent text-rm-accent-contrast"
                    : "text-rm-muted hover:text-rm-ink"
                }`}
              >
                {isFa ? "پیشرفته" : "Advanced"}
              </button>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2 pt-1">
            {/* Screen Wake Lock Toggle */}
            <button
              type="button"
              onClick={wakeLock.toggle}
              disabled={!wakeLock.supported}
              data-testid="mobile-wake-lock-toggle"
              className={`flex items-center justify-between gap-2 rounded-xl border px-3 min-h-[46px] text-xs font-medium transition-colors active:scale-[0.98] disabled:opacity-45 ${
                wakeLock.enabled
                  ? "border-rm-jade/60 bg-rm-jade/12 text-rm-jade"
                  : "border-rm-border bg-rm-surface text-rm-body"
              }`}
            >
              <span className="inline-flex items-center gap-2 min-w-0">
                <Sun className="h-4 w-4 shrink-0" />
                <span className="truncate">
                  {isFa ? "بیدار ماندن صفحه" : "Keep Awake"}
                </span>
              </span>
              <span className="text-[10px] font-mono font-semibold shrink-0">
                {wakeLock.enabled ? (isFa ? "روشن" : "ON") : isFa ? "خاموش" : "OFF"}
              </span>
            </button>

            {/* Haptic Feedback Toggle */}
            <button
              type="button"
              onClick={handleToggleHaptics}
              disabled={!hapticsSupported}
              data-testid="mobile-haptics-toggle"
              className={`flex items-center justify-between gap-2 rounded-xl border px-3 min-h-[46px] text-xs font-medium transition-colors active:scale-[0.98] disabled:opacity-45 ${
                hapticsOn && hapticsSupported
                  ? "border-rm-accent/60 bg-rm-accent/12 text-rm-accent"
                  : "border-rm-border bg-rm-surface text-rm-body"
              }`}
            >
              <span className="inline-flex items-center gap-2 min-w-0">
                <Vibrate className="h-4 w-4 shrink-0" />
                <span className="truncate">
                  {isFa ? "بازخورد لمسی" : "Haptics"}
                </span>
              </span>
              <span className="text-[10px] font-mono font-semibold shrink-0">
                {hapticsOn && hapticsSupported
                  ? isFa
                    ? "روشن"
                    : "ON"
                  : isFa
                    ? "خاموش"
                    : "OFF"}
              </span>
            </button>
          </div>
        </div>

        {/* PWA Install, Update & Cache Control */}
        <PwaSidebarActions
          update={pwaUpdate}
          lang={lang}
          onActionDone={onClose}
        />

        {/* Quick Utility Bar: Language, Theme, Settings, Sign Out */}
        <div className="flex items-center gap-2 pt-1">
          <button
            type="button"
            onClick={() => {
              triggerHaptic("tap");
              onToggleLang();
            }}
            className="flex-1 inline-flex items-center justify-center gap-1.5 rounded-xl border border-rm-border bg-rm-canvas min-h-[44px] px-3 text-xs font-medium text-rm-body hover:text-rm-ink active:scale-[0.98]"
          >
            <Languages className="h-4 w-4 text-rm-accent" />
            <span>{lang === "fa" ? "English" : "فارسی"}</span>
          </button>

          <ThemeSwitcherMenu
            themeId={themeId}
            customPalette={customPalette}
            onSelectTheme={onSelectTheme}
            onOpenCustomize={() => {
              onOpenCustomizeTheme();
              onClose();
            }}
            lang={lang}
            placement="top"
            compactLabel
            testIdPrefix="mobile-sheet-theme-menu"
          />

          <button
            type="button"
            onClick={() => {
              triggerHaptic("tap");
              onOpenSettings();
              onClose();
            }}
            aria-label={isFa ? "تنظیمات" : "Settings"}
            className="inline-flex items-center justify-center rounded-xl border border-rm-border bg-rm-canvas min-h-[44px] min-w-[44px] text-rm-body hover:text-rm-ink active:scale-95"
          >
            <Settings className="h-4 w-4" />
          </button>

          <button
            type="button"
            onClick={() => {
              triggerHaptic("warning");
              onSignOut();
            }}
            disabled={authBusy}
            aria-label={isFa ? "خروج و قفل" : "Sign out"}
            className="inline-flex items-center justify-center rounded-xl border border-rm-crimson/40 bg-rm-crimson/10 min-h-[44px] min-w-[44px] text-rm-crimson hover:bg-rm-crimson/20 disabled:opacity-50 active:scale-95"
          >
            <LogOut className="h-4 w-4" />
          </button>
        </div>
      </div>
    </DraggableBottomSheet>
  );
};
