import React from "react";
import {
  Bot,
  Crosshair,
  Layers,
  LayoutDashboard,
  Menu,
  Trophy,
  Wrench,
} from "lucide-react";
import type { WorkspaceTab } from "../quant/types";

export interface MobileNavVisibility {
  overview: boolean;
  arena: boolean;
  fvg: boolean;
  mirza: boolean;
  aat: boolean;
  tools: boolean;
}

interface MobileBottomNavProps {
  activeTab: WorkspaceTab;
  isToolsTabActive: boolean;
  visibility: MobileNavVisibility;
  firstVisibleToolsTab: WorkspaceTab | null;
  hasAppUpdate: boolean;
  lang: "fa" | "en";
  onSelectTab: (tab: WorkspaceTab) => void;
  onOpenMoreMenu: () => void;
}

interface NavSlot {
  key: string;
  testId: string;
  labelFa: string;
  labelEn: string;
  active: boolean;
  icon: React.ComponentType<{ className?: string }>;
  onClick: () => void;
}

export const MobileBottomNav: React.FC<MobileBottomNavProps> = ({
  activeTab,
  isToolsTabActive,
  visibility,
  firstVisibleToolsTab,
  hasAppUpdate,
  lang,
  onSelectTab,
  onOpenMoreMenu,
}) => {
  const isFa = lang === "fa";

  const candidateSlots: Array<NavSlot & { enabled: boolean }> = [
    {
      key: "overview",
      testId: "mobile-bottom-tab-overview",
      labelFa: "نمای کلی",
      labelEn: "Home",
      active: activeTab === "overview",
      enabled: visibility.overview,
      icon: LayoutDashboard,
      onClick: () => onSelectTab("overview"),
    },
    {
      key: "arena",
      testId: "mobile-bottom-tab-arena",
      labelFa: "آرنا",
      labelEn: "Arena",
      active: activeTab === "arena",
      enabled: visibility.arena,
      icon: Trophy,
      onClick: () => onSelectTab("arena"),
    },
    {
      key: "fvg",
      testId: "mobile-bottom-tab-fvg",
      labelFa: "FVG",
      labelEn: "FVG",
      active: activeTab === "fvg",
      enabled: visibility.fvg,
      icon: Crosshair,
      onClick: () => onSelectTab("fvg"),
    },
    {
      key: "mirza",
      testId: "mobile-bottom-tab-mirza",
      labelFa: "میرزا",
      labelEn: "Mirza",
      active: activeTab === "mirza",
      enabled: visibility.mirza,
      icon: Layers,
      onClick: () => onSelectTab("mirza"),
    },
    {
      key: "aat",
      testId: "mobile-bottom-tab-aat",
      labelFa: "AAT",
      labelEn: "AAT",
      active: activeTab === "aat",
      enabled: visibility.aat,
      icon: Bot,
      onClick: () => onSelectTab("aat"),
    },
    {
      key: "tools",
      testId: "mobile-bottom-tab-tools",
      labelFa: "ابزارها",
      labelEn: "Tools",
      active: isToolsTabActive,
      enabled: visibility.tools && firstVisibleToolsTab !== null,
      icon: Wrench,
      onClick: () => {
        if (firstVisibleToolsTab) onSelectTab(firstVisibleToolsTab);
      },
    },
  ];

  // Pick up to 4 primary destinations so total bar stays at a clean 5-slot thumb grid (4 + More)
  const primarySlots = candidateSlots.filter((s) => s.enabled).slice(0, 4);
  const primaryKeys = new Set(primarySlots.map((s) => s.key));

  const isMoreActive =
    activeTab === "admin" ||
    (activeTab === "aat" && !primaryKeys.has("aat")) ||
    (isToolsTabActive && !primaryKeys.has("tools")) ||
    (activeTab === "mirza" && !primaryKeys.has("mirza")) ||
    (activeTab === "fvg" && !primaryKeys.has("fvg"));

  const moreAlertCount = hasAppUpdate ? 1 : 0;

  return (
    <nav
      dir={isFa ? "rtl" : "ltr"}
      data-testid="mobile-bottom-nav"
      aria-label={isFa ? "ناوبری سریع موبایل" : "Mobile quick navigation"}
      className="lg:hidden fixed bottom-0 inset-x-0 z-40 border-t border-rm-border bg-rm-header/95 backdrop-blur-md pb-safe"
    >
      <div
        className="mx-auto grid h-14 max-w-lg items-stretch"
        style={{
          gridTemplateColumns: `repeat(${primarySlots.length + 1}, minmax(0, 1fr))`,
        }}
      >
        {primarySlots.map((slot) => {
          const Icon = slot.icon;
          return (
            <button
              key={slot.key}
              type="button"
              onClick={slot.onClick}
              data-testid={slot.testId}
              aria-current={slot.active ? "page" : undefined}
              className={`relative flex flex-col items-center justify-center gap-0.5 min-h-[48px] px-1 transition-colors active:opacity-80 ${
                slot.active
                  ? "text-rm-accent"
                  : "text-rm-muted hover:text-rm-ink"
              }`}
            >
              {slot.active && (
                <span
                  aria-hidden="true"
                  className="absolute top-0 inset-x-4 h-[2px] rounded-b-full bg-rm-accent"
                />
              )}
              <Icon className="h-[19px] w-[19px] shrink-0" />
              <span className="text-[10.5px] leading-none font-medium tracking-tight whitespace-nowrap truncate max-w-full">
                {isFa ? slot.labelFa : slot.labelEn}
              </span>
            </button>
          );
        })}

        {/* 5th Slot: Full Drawer (AAT, Tools, Admin, Settings, Theme, PWA Update) */}
        <button
          type="button"
          onClick={onOpenMoreMenu}
          data-testid="mobile-bottom-tab-more"
          aria-label={isFa ? "منوی بیشتر و تنظیمات" : "More sections & settings"}
          className={`relative flex flex-col items-center justify-center gap-0.5 min-h-[48px] px-1 transition-colors active:opacity-80 ${
            isMoreActive
              ? "text-rm-accent"
              : "text-rm-muted hover:text-rm-ink"
          }`}
        >
          {isMoreActive && (
            <span
              aria-hidden="true"
              className="absolute top-0 inset-x-4 h-[2px] rounded-b-full bg-rm-accent"
            />
          )}
          <span className="relative inline-flex">
            <Menu className="h-[19px] w-[19px] shrink-0" />
            {moreAlertCount > 0 && (
              <span className="absolute -top-1.5 -end-2.5 min-w-[14px] h-[14px] px-1 rounded-full bg-rm-jade text-[9px] font-mono font-bold text-rm-accent-contrast flex items-center justify-center tabular-nums">
                {moreAlertCount}
              </span>
            )}
          </span>
          <span className="text-[10.5px] leading-none font-medium tracking-tight whitespace-nowrap truncate max-w-full">
            {isFa ? "بیشتر" : "More"}
          </span>
        </button>
      </div>
    </nav>
  );
};
