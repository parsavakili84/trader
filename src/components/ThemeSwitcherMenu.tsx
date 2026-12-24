import React, { useEffect, useRef, useState } from "react";
import { Check, Palette, SlidersHorizontal } from "lucide-react";
import {
  getThemePresetList,
  type CustomThemePalette,
  type ThemeId,
} from "../lib/theme";

interface ThemeSwitcherMenuProps {
  themeId: ThemeId;
  customPalette: CustomThemePalette;
  onSelectTheme: (id: ThemeId) => void;
  onOpenCustomize?: () => void;
  lang: "en" | "fa";
  placement?: "top" | "bottom";
  compactLabel?: boolean;
  testIdPrefix?: string;
}

export const ThemeSwitcherMenu: React.FC<ThemeSwitcherMenuProps> = ({
  themeId,
  customPalette,
  onSelectTheme,
  onOpenCustomize,
  lang,
  placement = "bottom",
  compactLabel = false,
  testIdPrefix = "theme-menu",
}) => {
  const isFa = lang === "fa";
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const presets = getThemePresetList(customPalette);
  const activeMeta = presets.find((p) => p.id === themeId) ?? presets[0];

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("mousedown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("mousedown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  return (
    <div ref={rootRef} className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-haspopup="menu"
        aria-label={isFa ? "انتخاب تم ظاهری" : "Select theme"}
        title={isFa ? `تم فعلی: ${activeMeta.labelFa}` : `Theme: ${activeMeta.labelEn}`}
        data-testid={`${testIdPrefix}-trigger`}
        className="inline-flex items-center gap-1.5 rounded-md border border-rm-border bg-rm-surface px-2.5 py-1.5 text-xs font-medium text-rm-ink hover:border-rm-accent/60 transition-colors whitespace-nowrap"
      >
        <Palette className="h-3.5 w-3.5 text-rm-accent shrink-0" />
        {!compactLabel && (
          <span>{isFa ? activeMeta.labelFa : activeMeta.labelEn}</span>
        )}
      </button>

      {open && (
        <div
          role="menu"
          data-testid={`${testIdPrefix}-popover`}
          className={`absolute z-50 w-56 rounded-lg border border-rm-border bg-rm-surface shadow-2xl p-1.5 space-y-1 ${
            placement === "top"
              ? "bottom-full mb-2 start-0"
              : "top-full mt-2 end-0"
          }`}
        >
          <div className="px-2.5 py-1 text-[11px] font-semibold text-rm-subtle">
            {isFa ? "انتخاب تم رادار مارکت" : "Radar Market Theme"}
          </div>

          {presets.map((preset) => {
            const active = preset.id === themeId;
            return (
              <button
                key={preset.id}
                type="button"
                role="menuitemradio"
                aria-checked={active}
                data-testid={`${testIdPrefix}-option-${preset.id}`}
                onClick={() => {
                  onSelectTheme(preset.id);
                  setOpen(false);
                }}
                className={`w-full flex items-center justify-between gap-2 rounded-md px-2.5 py-2 text-start text-xs transition-colors ${
                  active
                    ? "bg-rm-elevated text-rm-ink font-semibold border border-rm-accent/40"
                    : "text-rm-body hover:bg-rm-elevated/70 border border-transparent"
                }`}
              >
                <span className="flex items-center gap-2 min-w-0">
                  <span className="inline-flex items-center -space-x-1 shrink-0" aria-hidden="true">
                    {preset.swatches.map((hex, i) => (
                      <span
                        key={i}
                        className="h-3.5 w-3.5 rounded-full border border-black/25"
                        style={{ backgroundColor: hex }}
                      />
                    ))}
                  </span>
                  <span className="truncate">{isFa ? preset.labelFa : preset.labelEn}</span>
                </span>
                {active && <Check className="h-3.5 w-3.5 text-rm-accent shrink-0" />}
              </button>
            );
          })}

          {onOpenCustomize && (
            <div className="pt-1 mt-1 border-t border-rm-border">
              <button
                type="button"
                data-testid={`${testIdPrefix}-customize-link`}
                onClick={() => {
                  setOpen(false);
                  onOpenCustomize();
                }}
                className="w-full flex items-center gap-2 rounded-md px-2.5 py-1.5 text-xs text-rm-accent hover:bg-rm-elevated transition-colors"
              >
                <SlidersHorizontal className="h-3.5 w-3.5 shrink-0" />
                <span>{isFa ? "شخصی‌سازی رنگ‌ها در تنظیمات" : "Customize colors in Settings"}</span>
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
