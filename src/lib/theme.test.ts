import test from "node:test";
import assert from "node:assert/strict";
import {
  PRESET_THEMES,
  buildCustomThemeTokens,
  contrastRatio,
  getThemePresetList,
  isValidThemeId,
  normalizeHex,
  pickAccessibleInk,
  resolveThemeTokens,
  sanitizeCustomPalette,
} from "./theme";

test("preset themes cover all 4 fixed palettes and meet WCAG AA contrast on primary CTA and primary text", () => {
  const ids = ["charcoal-gold", "classic-navy", "light", "high-contrast"] as const;
  for (const id of ids) {
    const t = PRESET_THEMES[id];
    assert.equal(t.id, id);
    const textOnSurface = contrastRatio(t.textPrimary, t.bgSurface);
    assert.ok(
      textOnSurface >= 7,
      `${id} primary text on surface contrast (${textOnSurface.toFixed(2)}) must be >= 7`
    );
    const ctaContrast = contrastRatio(t.accentContrast, t.accentPrimary);
    assert.ok(
      ctaContrast >= 4.5,
      `${id} CTA text on accent contrast (${ctaContrast.toFixed(2)}) must be >= 4.5`
    );
  }
  assert.equal(PRESET_THEMES.light.isDark, false);
  assert.equal(PRESET_THEMES["classic-navy"].accentPrimary, "#38BDF8");
  assert.equal(PRESET_THEMES["charcoal-gold"].accentPrimary, "#D4A44A");
  assert.equal(PRESET_THEMES["high-contrast"].bgCanvas, "#000000");
});

test("buildCustomThemeTokens derives light vs dark modes and accessible CTA ink automatically", () => {
  const lightCustom = buildCustomThemeTokens({
    bgCanvas: "#F8F7F4",
    bgSurface: "#FFFFFF",
    accentPrimary: "#FFE066",
    textPrimary: "#111111",
    positive: "#0D9488",
    negative: "#DC2626",
  });
  assert.equal(lightCustom.isDark, false);
  assert.equal(lightCustom.accentContrast, "#121110");
  assert.ok(contrastRatio(lightCustom.accentContrast, lightCustom.accentPrimary) >= 4.5);

  const darkCustom = buildCustomThemeTokens({
    bgCanvas: "#0F172A",
    bgSurface: "#1E293B",
    accentPrimary: "#1D4ED8",
    textPrimary: "#F8FAFC",
    positive: "#22C55E",
    negative: "#EF4444",
  });
  assert.equal(darkCustom.isDark, true);
  assert.equal(darkCustom.accentContrast, "#FFFFFF");
  assert.ok(contrastRatio(darkCustom.accentContrast, darkCustom.accentPrimary) >= 4.5);
});

test("normalizeHex, sanitizeCustomPalette, and theme ID guards reject malformed values cleanly", () => {
  assert.equal(normalizeHex("#abc", "#000000"), "#AABBCC");
  assert.equal(normalizeHex("invalid-color", "#121110"), "#121110");
  assert.equal(isValidThemeId("classic-navy"), true);
  assert.equal(isValidThemeId("unknown"), false);

  const sanitized = sanitizeCustomPalette({
    bgCanvas: "not-hex",
    accentPrimary: "#38bdf8",
  });
  assert.equal(sanitized.bgCanvas, "#121110");
  assert.equal(sanitized.accentPrimary, "#38BDF8");

  assert.equal(pickAccessibleInk("#FFFFFF"), "#121110");
  assert.equal(pickAccessibleInk("#000000"), "#FFFFFF");

  const resolved = resolveThemeTokens("custom", { bgCanvas: "#0E1116", accentPrimary: "#F59E0B" });
  assert.equal(resolved.id, "custom");
  assert.equal(resolved.accentPrimary, "#F59E0B");

  const list = getThemePresetList(sanitized);
  assert.equal(list.length, 5);
  assert.deepEqual(
    list.map((p) => p.id),
    ["charcoal-gold", "classic-navy", "light", "high-contrast", "custom"]
  );
});
