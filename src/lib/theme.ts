export type ThemeId = "charcoal-gold" | "classic-navy" | "light" | "high-contrast" | "custom";

export interface CustomThemePalette {
  bgCanvas: string;
  bgSurface: string;
  accentPrimary: string;
  textPrimary: string;
  positive: string;
  negative: string;
}

export interface ThemeTokens {
  id: ThemeId;
  isDark: boolean;
  labelFa: string;
  labelEn: string;
  descFa: string;
  descEn: string;
  bgCanvas: string;
  bgSidebar: string;
  bgHeader: string;
  bgSurface: string;
  bgElevated: string;
  bgInput: string;
  borderHairline: string;
  borderStrong: string;
  textPrimary: string;
  textBody: string;
  textMuted: string;
  textSubtle: string;
  accentPrimary: string;
  accentHover: string;
  accentContrast: string;
  accentJade: string;
  accentJadeInk: string;
  accentAmber: string;
  accentAmberInk: string;
  accentCrimson: string;
  accentCrimsonInk: string;
  chartBg: string;
  chartGrid: string;
  chartWatermark: string;
  chartAxisText: string;
  chartLabelBg: string;
  chartBull: string;
  chartBear: string;
}

export interface ThemePresetMeta {
  id: ThemeId;
  labelFa: string;
  labelEn: string;
  descFa: string;
  descEn: string;
  swatches: [string, string, string];
}

export const THEME_ID_STORAGE_KEY = "radar_market_theme_id_v1";
export const CUSTOM_THEME_STORAGE_KEY = "radar_market_custom_theme_v1";
export const THEME_CHANGE_EVENT = "radar-market-theme-change";

export const DEFAULT_THEME_ID: ThemeId = "charcoal-gold";

export const DEFAULT_CUSTOM_PALETTE: CustomThemePalette = {
  bgCanvas: "#121110",
  bgSurface: "#1A1816",
  accentPrimary: "#D4A44A",
  textPrimary: "#F2ECE1",
  positive: "#2F9E7F",
  negative: "#C85A4E",
};

const VALID_THEME_IDS: ThemeId[] = [
  "charcoal-gold",
  "classic-navy",
  "light",
  "high-contrast",
  "custom",
];

export function isValidThemeId(val: unknown): val is ThemeId {
  return typeof val === "string" && (VALID_THEME_IDS as string[]).includes(val);
}

export function normalizeHex(raw: unknown, fallback: string): string {
  if (typeof raw !== "string") return fallback;
  const trimmed = raw.trim();
  const six = /^#?([0-9a-fA-F]{6})$/.exec(trimmed);
  if (six) return `#${six[1].toUpperCase()}`;
  const three = /^#?([0-9a-fA-F]{3})$/.exec(trimmed);
  if (three) {
    const [r, g, b] = three[1].split("");
    return `#${r}${r}${g}${g}${b}${b}`.toUpperCase();
  }
  return fallback;
}

export function hexToRgb(hex: string): { r: number; g: number; b: number } {
  const clean = normalizeHex(hex, "#000000").slice(1);
  return {
    r: parseInt(clean.slice(0, 2), 16),
    g: parseInt(clean.slice(2, 4), 16),
    b: parseInt(clean.slice(4, 6), 16),
  };
}

export function rgbToHex(r: number, g: number, b: number): string {
  const clamp = (n: number) => Math.max(0, Math.min(255, Math.round(n)));
  return (
    "#" +
    [clamp(r), clamp(g), clamp(b)]
      .map((n) => n.toString(16).padStart(2, "0"))
      .join("")
      .toUpperCase()
  );
}

export function mixHex(hexA: string, hexB: string, weightB: number): string {
  const w = Math.max(0, Math.min(1, weightB));
  const a = hexToRgb(hexA);
  const b = hexToRgb(hexB);
  return rgbToHex(
    a.r * (1 - w) + b.r * w,
    a.g * (1 - w) + b.g * w,
    a.b * (1 - w) + b.b * w
  );
}

export function relativeLuminance(hex: string): number {
  const { r, g, b } = hexToRgb(hex);
  const channel = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

export function contrastRatio(hexA: string, hexB: string): number {
  const lumA = relativeLuminance(hexA);
  const lumB = relativeLuminance(hexB);
  const lighter = Math.max(lumA, lumB);
  const darker = Math.min(lumA, lumB);
  return (lighter + 0.05) / (darker + 0.05);
}

export function pickAccessibleInk(
  bgHex: string,
  lightInk = "#FFFFFF",
  darkInk = "#121110"
): string {
  return contrastRatio(bgHex, darkInk) >= contrastRatio(bgHex, lightInk)
    ? darkInk
    : lightInk;
}

export function sanitizeCustomPalette(
  raw: Partial<CustomThemePalette> | null | undefined
): CustomThemePalette {
  return {
    bgCanvas: normalizeHex(raw?.bgCanvas, DEFAULT_CUSTOM_PALETTE.bgCanvas),
    bgSurface: normalizeHex(raw?.bgSurface, DEFAULT_CUSTOM_PALETTE.bgSurface),
    accentPrimary: normalizeHex(raw?.accentPrimary, DEFAULT_CUSTOM_PALETTE.accentPrimary),
    textPrimary: normalizeHex(raw?.textPrimary, DEFAULT_CUSTOM_PALETTE.textPrimary),
    positive: normalizeHex(raw?.positive, DEFAULT_CUSTOM_PALETTE.positive),
    negative: normalizeHex(raw?.negative, DEFAULT_CUSTOM_PALETTE.negative),
  };
}

export const PRESET_THEMES: Record<Exclude<ThemeId, "custom">, ThemeTokens> = {
  "charcoal-gold": {
    id: "charcoal-gold",
    isDark: true,
    labelFa: "ذغالی طلایی",
    labelEn: "Charcoal Gold",
    descFa: "اتاق معاملات ذغالی گرم با طلایی و یشمی",
    descEn: "Warm charcoal desk with brass gold & jade",
    bgCanvas: "#121110",
    bgSidebar: "#161412",
    bgHeader: "#141210",
    bgSurface: "#1A1816",
    bgElevated: "#221F1C",
    bgInput: "#121110",
    borderHairline: "#2F2A24",
    borderStrong: "#453E35",
    textPrimary: "#F2ECE1",
    textBody: "#E7E0D3",
    textMuted: "#A69B8A",
    textSubtle: "#847A6C",
    accentPrimary: "#D4A44A",
    accentHover: "#E2B862",
    accentContrast: "#121110",
    accentJade: "#2F9E7F",
    accentJadeInk: "#6FD4B8",
    accentAmber: "#D18A3B",
    accentAmberInk: "#E5B87A",
    accentCrimson: "#C85A4E",
    accentCrimsonInk: "#E59288",
    chartBg: "#121110",
    chartGrid: "#221E1A",
    chartWatermark: "rgba(166, 155, 138, 0.06)",
    chartAxisText: "#847A6C",
    chartLabelBg: "rgba(18, 17, 16, 0.9)",
    chartBull: "#2F9E7F",
    chartBear: "#C85A4E",
  },
  "classic-navy": {
    id: "classic-navy",
    isDark: true,
    labelFa: "سرمه‌ای کلاسیک",
    labelEn: "Classic Navy",
    descFa: "قالب سرمه‌ای و آبی آسمانی قبلی رادار مارکت",
    descEn: "Previous deep slate navy & radar sky theme",
    bgCanvas: "#0B0F14",
    bgSidebar: "#0D131D",
    bgHeader: "#0E141E",
    bgSurface: "#111722",
    bgElevated: "#182132",
    bgInput: "#0B0F14",
    borderHairline: "#1E293B",
    borderStrong: "#334155",
    textPrimary: "#F1F5F9",
    textBody: "#CBD5E1",
    textMuted: "#94A3B8",
    textSubtle: "#64748B",
    accentPrimary: "#38BDF8",
    accentHover: "#7DD3FC",
    accentContrast: "#0B0F14",
    accentJade: "#10B981",
    accentJadeInk: "#6EE7B7",
    accentAmber: "#F59E0B",
    accentAmberInk: "#FCD34D",
    accentCrimson: "#F43F5E",
    accentCrimsonInk: "#FDA4AF",
    chartBg: "#0B0F14",
    chartGrid: "#162030",
    chartWatermark: "rgba(148, 163, 184, 0.06)",
    chartAxisText: "#64748B",
    chartLabelBg: "rgba(11, 15, 20, 0.9)",
    chartBull: "#10B981",
    chartBear: "#F43F5E",
  },
  light: {
    id: "light",
    isDark: false,
    labelFa: "روشن",
    labelEn: "Daylight Light",
    descFa: "تم روز روشن و خوانا برای محیط‌های پرنور",
    descEn: "Crisp ivory daylight theme for bright rooms",
    bgCanvas: "#F4F2EC",
    bgSidebar: "#EAE6DC",
    bgHeader: "#FAF9F5",
    bgSurface: "#FFFFFF",
    bgElevated: "#EFECE4",
    bgInput: "#FFFFFF",
    borderHairline: "#DDD7CA",
    borderStrong: "#BFB6A6",
    textPrimary: "#171512",
    textBody: "#2E2A24",
    textMuted: "#5E574C",
    textSubtle: "#746C5F",
    accentPrimary: "#9A660C",
    accentHover: "#7F5308",
    accentContrast: "#FFFFFF",
    accentJade: "#147A5D",
    accentJadeInk: "#0F5E47",
    accentAmber: "#A85E0B",
    accentAmberInk: "#8A4B06",
    accentCrimson: "#B83529",
    accentCrimsonInk: "#93251B",
    chartBg: "#FAF9F5",
    chartGrid: "#E6E2D8",
    chartWatermark: "rgba(94, 87, 76, 0.08)",
    chartAxisText: "#635C52",
    chartLabelBg: "rgba(255, 255, 255, 0.94)",
    chartBull: "#147A5D",
    chartBear: "#B83529",
  },
  "high-contrast": {
    id: "high-contrast",
    isDark: true,
    labelFa: "کنتراست بالا",
    labelEn: "High Contrast",
    descFa: "مشکی مطلق با خطوط شفاف و بیشترین خوانایی",
    descEn: "Pure black canvas with crisp borders & high-vis ink",
    bgCanvas: "#000000",
    bgSidebar: "#060606",
    bgHeader: "#060606",
    bgSurface: "#0C0C0C",
    bgElevated: "#191919",
    bgInput: "#000000",
    borderHairline: "#52525B",
    borderStrong: "#A1A1AA",
    textPrimary: "#FFFFFF",
    textBody: "#F4F4F5",
    textMuted: "#D4D4D8",
    textSubtle: "#A1A1AA",
    accentPrimary: "#FFD447",
    accentHover: "#FFE380",
    accentContrast: "#000000",
    accentJade: "#34D399",
    accentJadeInk: "#6EE7B7",
    accentAmber: "#FBBF24",
    accentAmberInk: "#FDE68A",
    accentCrimson: "#FF6B6B",
    accentCrimsonInk: "#FCA5A5",
    chartBg: "#000000",
    chartGrid: "#27272A",
    chartWatermark: "rgba(255, 255, 255, 0.07)",
    chartAxisText: "#D4D4D8",
    chartLabelBg: "rgba(0, 0, 0, 0.95)",
    chartBull: "#34D399",
    chartBear: "#FF6B6B",
  },
};

export function buildCustomThemeTokens(rawPalette: CustomThemePalette): ThemeTokens {
  const p = sanitizeCustomPalette(rawPalette);
  const canvasLum = relativeLuminance(p.bgCanvas);
  const isDark = canvasLum < 0.35;

  const bgSidebar = mixHex(p.bgCanvas, p.bgSurface, 0.48);
  const bgHeader = mixHex(p.bgCanvas, p.bgSurface, 0.32);
  const bgElevated = isDark
    ? mixHex(p.bgSurface, "#FFFFFF", 0.065)
    : mixHex(p.bgSurface, "#000000", 0.055);
  const bgInput = mixHex(p.bgCanvas, p.bgSurface, isDark ? 0.2 : 0.7);
  const borderHairline = mixHex(p.bgSurface, p.textPrimary, isDark ? 0.14 : 0.16);
  const borderStrong = mixHex(p.bgSurface, p.textPrimary, isDark ? 0.26 : 0.28);

  const textBody = mixHex(p.textPrimary, p.bgSurface, 0.12);
  const textMuted = mixHex(p.textPrimary, p.bgSurface, 0.36);
  const textSubtle = mixHex(p.textPrimary, p.bgSurface, 0.48);

  const accentHover = isDark
    ? mixHex(p.accentPrimary, "#FFFFFF", 0.18)
    : mixHex(p.accentPrimary, "#000000", 0.14);
  const accentContrast = pickAccessibleInk(p.accentPrimary, "#FFFFFF", "#121110");

  const accentJadeInk = mixHex(p.positive, p.textPrimary, isDark ? 0.34 : 0.25);
  const accentCrimsonInk = mixHex(p.negative, p.textPrimary, isDark ? 0.34 : 0.25);
  const accentAmber = isDark ? "#D18A3B" : "#A85E0B";
  const accentAmberInk = mixHex(accentAmber, p.textPrimary, isDark ? 0.34 : 0.22);

  const rgbMuted = hexToRgb(textMuted);
  const rgbCanvas = hexToRgb(p.bgCanvas);

  return {
    id: "custom",
    isDark,
    labelFa: "تم شخصی‌سازی",
    labelEn: "Custom Theme",
    descFa: "ترکیب رنگ دلخواه شما با تنظیم خودکار کنتراست",
    descEn: "Your personalized colors with auto-balanced contrast",
    bgCanvas: p.bgCanvas,
    bgSidebar,
    bgHeader,
    bgSurface: p.bgSurface,
    bgElevated,
    bgInput,
    borderHairline,
    borderStrong,
    textPrimary: p.textPrimary,
    textBody,
    textMuted,
    textSubtle,
    accentPrimary: p.accentPrimary,
    accentHover,
    accentContrast,
    accentJade: p.positive,
    accentJadeInk,
    accentAmber,
    accentAmberInk,
    accentCrimson: p.negative,
    accentCrimsonInk,
    chartBg: p.bgCanvas,
    chartGrid: mixHex(p.bgCanvas, p.textPrimary, isDark ? 0.08 : 0.09),
    chartWatermark: `rgba(${rgbMuted.r}, ${rgbMuted.g}, ${rgbMuted.b}, 0.07)`,
    chartAxisText: textSubtle,
    chartLabelBg: `rgba(${rgbCanvas.r}, ${rgbCanvas.g}, ${rgbCanvas.b}, 0.92)`,
    chartBull: p.positive,
    chartBear: p.negative,
  };
}

export function resolveThemeTokens(
  themeId: ThemeId,
  customPalette?: Partial<CustomThemePalette> | null
): ThemeTokens {
  if (themeId === "custom") {
    return buildCustomThemeTokens(sanitizeCustomPalette(customPalette));
  }
  const preset = (PRESET_THEMES as Record<string, ThemeTokens>)[themeId];
  return preset ?? PRESET_THEMES["charcoal-gold"];
}

export function getThemePresetList(customPalette?: CustomThemePalette): ThemePresetMeta[] {
  const custom = sanitizeCustomPalette(customPalette);
  return [
    {
      id: "charcoal-gold",
      labelFa: PRESET_THEMES["charcoal-gold"].labelFa,
      labelEn: PRESET_THEMES["charcoal-gold"].labelEn,
      descFa: PRESET_THEMES["charcoal-gold"].descFa,
      descEn: PRESET_THEMES["charcoal-gold"].descEn,
      swatches: ["#121110", "#D4A44A", "#2F9E7F"],
    },
    {
      id: "classic-navy",
      labelFa: PRESET_THEMES["classic-navy"].labelFa,
      labelEn: PRESET_THEMES["classic-navy"].labelEn,
      descFa: PRESET_THEMES["classic-navy"].descFa,
      descEn: PRESET_THEMES["classic-navy"].descEn,
      swatches: ["#0B0F14", "#38BDF8", "#10B981"],
    },
    {
      id: "light",
      labelFa: PRESET_THEMES.light.labelFa,
      labelEn: PRESET_THEMES.light.labelEn,
      descFa: PRESET_THEMES.light.descFa,
      descEn: PRESET_THEMES.light.descEn,
      swatches: ["#F4F2EC", "#9A660C", "#147A5D"],
    },
    {
      id: "high-contrast",
      labelFa: PRESET_THEMES["high-contrast"].labelFa,
      labelEn: PRESET_THEMES["high-contrast"].labelEn,
      descFa: PRESET_THEMES["high-contrast"].descFa,
      descEn: PRESET_THEMES["high-contrast"].descEn,
      swatches: ["#000000", "#FFD447", "#FFFFFF"],
    },
    {
      id: "custom",
      labelFa: "شخصی‌سازی",
      labelEn: "Custom",
      descFa: "طراحی تم اختصاصی با انتخاب رنگ دلخواه",
      descEn: "Pick your own canvas, surface, accent & text colors",
      swatches: [custom.bgCanvas, custom.accentPrimary, custom.positive],
    },
  ];
}

export function loadStoredThemeState(): {
  themeId: ThemeId;
  customPalette: CustomThemePalette;
} {
  if (typeof window === "undefined") {
    return { themeId: DEFAULT_THEME_ID, customPalette: { ...DEFAULT_CUSTOM_PALETTE } };
  }
  let themeId: ThemeId = DEFAULT_THEME_ID;
  let customPalette: CustomThemePalette = { ...DEFAULT_CUSTOM_PALETTE };
  try {
    const rawId = window.localStorage.getItem(THEME_ID_STORAGE_KEY);
    if (isValidThemeId(rawId)) themeId = rawId;
    const rawCustom = window.localStorage.getItem(CUSTOM_THEME_STORAGE_KEY);
    if (rawCustom) {
      customPalette = sanitizeCustomPalette(JSON.parse(rawCustom) as Partial<CustomThemePalette>);
    }
  } catch {
    // ignore storage errors
  }
  return { themeId, customPalette };
}

export function saveStoredThemeState(
  themeId: ThemeId,
  customPalette: CustomThemePalette
): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(THEME_ID_STORAGE_KEY, themeId);
    window.localStorage.setItem(
      CUSTOM_THEME_STORAGE_KEY,
      JSON.stringify(sanitizeCustomPalette(customPalette))
    );
  } catch {
    // ignore storage quota errors
  }
}

export function applyThemeToDocument(tokens: ThemeTokens): void {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  root.dataset.theme = tokens.id;
  root.classList.toggle("dark", tokens.isDark);
  root.style.colorScheme = tokens.isDark ? "dark" : "light";

  const vars: Record<string, string> = {
    "--bg-canvas": tokens.bgCanvas,
    "--bg-sidebar": tokens.bgSidebar,
    "--bg-header": tokens.bgHeader,
    "--bg-surface": tokens.bgSurface,
    "--bg-elevated": tokens.bgElevated,
    "--bg-input": tokens.bgInput,
    "--border-hairline": tokens.borderHairline,
    "--border-strong": tokens.borderStrong,
    "--text-primary": tokens.textPrimary,
    "--text-body": tokens.textBody,
    "--text-muted": tokens.textMuted,
    "--text-subtle": tokens.textSubtle,
    "--accent-primary": tokens.accentPrimary,
    "--accent-hover": tokens.accentHover,
    "--accent-contrast": tokens.accentContrast,
    "--accent-gold": tokens.accentPrimary,
    "--accent-gold-hover": tokens.accentHover,
    "--accent-jade": tokens.accentJade,
    "--accent-jade-ink": tokens.accentJadeInk,
    "--accent-amber": tokens.accentAmber,
    "--accent-amber-ink": tokens.accentAmberInk,
    "--accent-crimson": tokens.accentCrimson,
    "--accent-crimson-ink": tokens.accentCrimsonInk,
  };

  for (const [k, v] of Object.entries(vars)) {
    root.style.setProperty(k, v);
  }

  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent(THEME_CHANGE_EVENT, { detail: tokens }));
  }
}
