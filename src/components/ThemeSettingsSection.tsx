import React from "react";
import { Check, Palette, RotateCcw } from "lucide-react";
import {
  PRESET_THEMES,
  contrastRatio,
  getThemePresetList,
  normalizeHex,
  resolveThemeTokens,
  type CustomThemePalette,
  type ThemeId,
} from "../lib/theme";

interface ThemeSettingsSectionProps {
  themeId: ThemeId;
  customPalette: CustomThemePalette;
  onChangeThemeId: (id: ThemeId) => void;
  onChangeCustomPalette: (next: CustomThemePalette) => void;
  lang: "en" | "fa";
}

const CUSTOM_FIELDS: Array<{
  key: keyof CustomThemePalette;
  labelFa: string;
  labelEn: string;
}> = [
  { key: "bgCanvas", labelFa: "پس‌زمینه اصلی", labelEn: "Canvas Background" },
  { key: "bgSurface", labelFa: "پس‌زمینه کارت‌ها", labelEn: "Card Surface" },
  { key: "accentPrimary", labelFa: "رنگ تاکیدی و دکمه‌ها", labelEn: "Primary Accent" },
  { key: "textPrimary", labelFa: "رنگ متن اصلی", labelEn: "Primary Text" },
  { key: "positive", labelFa: "رنگ سیگنال مثبت", labelEn: "Positive / Buy" },
  { key: "negative", labelFa: "رنگ سیگنال منفی", labelEn: "Negative / Sell" },
];

export const ThemeSettingsSection: React.FC<ThemeSettingsSectionProps> = ({
  themeId,
  customPalette,
  onChangeThemeId,
  onChangeCustomPalette,
  lang,
}) => {
  const isFa = lang === "fa";
  const presets = getThemePresetList(customPalette);
  const resolved = resolveThemeTokens(themeId, customPalette);

  const textContrast = contrastRatio(resolved.textPrimary, resolved.bgSurface);
  const ctaContrast = contrastRatio(resolved.accentContrast, resolved.accentPrimary);

  const seedFromPreset = (presetKey: Exclude<ThemeId, "custom">) => {
    const p = PRESET_THEMES[presetKey];
    onChangeThemeId("custom");
    onChangeCustomPalette({
      bgCanvas: p.bgCanvas,
      bgSurface: p.bgSurface,
      accentPrimary: p.accentPrimary,
      textPrimary: p.textPrimary,
      positive: p.accentJade,
      negative: p.accentCrimson,
    });
  };

  return (
    <div className="space-y-3" data-testid="theme-settings-section">
      <div className="flex items-center justify-between gap-2">
        <label className="flex items-center gap-1.5 text-xs font-semibold text-rm-subtle">
          <Palette className="h-3.5 w-3.5 text-rm-accent" />
          <span>{isFa ? "۱. تم و ظاهر برنامه" : "1. Theme & Appearance"}</span>
        </label>
        <span className="text-[11px] text-rm-muted">
          {isFa ? "ذخیره محلی در مرورگر" : "Saved locally in browser"}
        </span>
      </div>

      {/* 5 Theme Preset Cards */}
      <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
        {presets.map((preset) => {
          const active = preset.id === themeId;
          return (
            <button
              key={preset.id}
              type="button"
              data-testid={`settings-theme-${preset.id}`}
              onClick={() => onChangeThemeId(preset.id)}
              className={`rounded-md border px-2.5 py-2.5 text-start transition-colors flex flex-col justify-between gap-2 ${
                active
                  ? "border-rm-accent bg-rm-accent/12 text-rm-ink"
                  : "border-rm-border bg-rm-canvas text-rm-muted hover:border-rm-border-strong hover:text-rm-ink"
              }`}
            >
              <div className="flex items-center justify-between gap-1">
                <div className="flex items-center gap-1" aria-hidden="true">
                  {preset.swatches.map((hex, idx) => (
                    <span
                      key={idx}
                      className="h-3.5 w-3.5 rounded-full border border-black/25"
                      style={{ backgroundColor: hex }}
                    />
                  ))}
                </div>
                {active && <Check className="h-3.5 w-3.5 text-rm-accent shrink-0" />}
              </div>
              <div>
                <div className="text-xs font-semibold leading-snug">
                  {isFa ? preset.labelFa : preset.labelEn}
                </div>
              </div>
            </button>
          );
        })}
      </div>

      {/* Custom Theme Builder Studio */}
      {themeId === "custom" && (
        <div
          data-testid="custom-theme-builder"
          className="rounded-lg border border-rm-border bg-rm-canvas p-4 space-y-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h4 className="text-xs font-semibold text-rm-ink">
                {isFa ? "استودیوی شخصی‌سازی رنگ‌ها" : "Custom Palette Studio"}
              </h4>
              <p className="text-[11px] text-rm-muted">
                {isFa
                  ? "رنگ‌ها بلافاصله در کل صفحه پیش‌نمایش می‌شوند و با ذخیره نهایی ثبت می‌گردند."
                  : "Changes preview live across the app and persist when you save."}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-[10.5px] text-rm-subtle">
                {isFa ? "شروع از:" : "Start from:"}
              </span>
              {(["charcoal-gold", "classic-navy", "light", "high-contrast"] as const).map((k) => (
                <button
                  key={k}
                  type="button"
                  onClick={() => seedFromPreset(k)}
                  className="rounded border border-rm-border bg-rm-surface px-2 py-1 text-[10.5px] text-rm-body hover:border-rm-accent/60 transition-colors"
                >
                  {isFa ? PRESET_THEMES[k].labelFa : PRESET_THEMES[k].labelEn}
                </button>
              ))}
              <button
                type="button"
                onClick={() => seedFromPreset("charcoal-gold")}
                title={isFa ? "بازنشانی به پیش‌فرض" : "Reset to default"}
                className="inline-flex items-center gap-1 rounded border border-rm-border bg-rm-surface px-2 py-1 text-[10.5px] text-rm-muted hover:text-rm-ink"
              >
                <RotateCcw className="h-3 w-3" />
                <span>{isFa ? "بازنشانی" : "Reset"}</span>
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {CUSTOM_FIELDS.map((field) => {
              const val = customPalette[field.key];
              return (
                <div
                  key={field.key}
                  className="flex items-center justify-between gap-2 rounded-md border border-rm-border bg-rm-surface px-2.5 py-2"
                >
                  <label
                    htmlFor={`custom-color-${field.key}`}
                    className="text-[11.5px] font-medium text-rm-body truncate"
                  >
                    {isFa ? field.labelFa : field.labelEn}
                  </label>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <input
                      id={`custom-color-${field.key}`}
                      data-testid={`custom-picker-${field.key}`}
                      type="color"
                      value={val}
                      onChange={(e) =>
                        onChangeCustomPalette({
                          ...customPalette,
                          [field.key]: normalizeHex(e.target.value, val),
                        })
                      }
                      className="h-7 w-7 cursor-pointer rounded border border-rm-border bg-transparent p-0"
                    />
                    <input
                      type="text"
                      dir="ltr"
                      maxLength={7}
                      aria-label={`${field.labelEn} hex`}
                      value={val}
                      onChange={(e) => {
                        const raw = e.target.value;
                        if (/^#[0-9a-fA-F]{6}$/.test(raw)) {
                          onChangeCustomPalette({
                            ...customPalette,
                            [field.key]: raw.toUpperCase(),
                          });
                        }
                      }}
                      onBlur={(e) =>
                        onChangeCustomPalette({
                          ...customPalette,
                          [field.key]: normalizeHex(e.target.value, val),
                        })
                      }
                      className="w-[74px] rounded border border-rm-border bg-rm-input px-1.5 py-1 text-[11px] font-mono text-rm-ink focus:border-rm-accent focus:outline-none"
                    />
                  </div>
                </div>
              );
            })}
          </div>

          {/* Contrast Health Strip */}
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-rm-border pt-2.5 text-[11px]">
            <div className="flex items-center gap-3">
              <span className={textContrast >= 4.5 ? "text-rm-jade-ink" : "text-rm-crimson-ink"}>
                {isFa ? "کنتراست متن:" : "Text contrast:"}{" "}
                <span dir="ltr" className="font-mono font-semibold">
                  {textContrast.toFixed(1)}:1
                </span>
              </span>
              <span className={ctaContrast >= 4.5 ? "text-rm-jade-ink" : "text-rm-amber-ink"}>
                {isFa ? "کنتراست دکمه:" : "Button contrast:"}{" "}
                <span dir="ltr" className="font-mono font-semibold">
                  {ctaContrast.toFixed(1)}:1
                </span>
              </span>
            </div>
            <span className="text-rm-subtle">
              {textContrast >= 4.5
                ? isFa
                  ? "خوانایی استاندارد تایید شده"
                  : "AA legibility passed"
                : isFa
                  ? "توصیه می‌شود تضاد متن و کارت را بیشتر کنید"
                  : "Increase contrast between text & card"}
            </span>
          </div>
        </div>
      )}
    </div>
  );
};
