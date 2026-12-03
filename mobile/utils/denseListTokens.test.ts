import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { contrastRatio } from "./colorContrast.ts";
import {
  AVATAR_TONES,
  AVATAR_TONES_DARK,
  AVATAR_TONE_INK,
  AVATAR_TONE_INK_DARK,
  DENSE_AVATAR_SIZE,
  DENSE_AVATAR_TITLE_GAP,
  DENSE_CARD_GAP,
  DENSE_CARD_PADDING_H,
  DENSE_CARD_PADDING_V,
  DENSE_HOME_HEADER_BOTTOM,
  DENSE_HOME_HEADER_LINE_GAP,
  DENSE_ROW_MIN_HEIGHT,
  DENSE_SECTION_HEADER_PADDING_BOTTOM,
  DENSE_SECTION_HEADER_PADDING_TOP,
  DENSE_STACK_AVATAR_SIZE,
  DENSE_STACK_MAX,
  DENSE_STACK_OVERLAP,
  DENSE_STACK_RING,
  DENSE_TITLE_SUBLINE_GAP,
  DENSE_TX_STACK_MAX,
  avatarInitialsFontSize,
  avatarToneFill,
  avatarToneInk,
  denseCountChipPalette,
  denseStackReservedWidth,
} from "./denseListTokens.ts";

Deno.test("dense cards use roomier row, gap, and avatar tokens", () => {
  assertEquals(DENSE_ROW_MIN_HEIGHT, 76);
  assertEquals(DENSE_CARD_GAP, 12);
  assertEquals(DENSE_CARD_PADDING_H, 16);
  assertEquals(DENSE_CARD_PADDING_V, 14);
  assertEquals(DENSE_AVATAR_SIZE, 36);
  assertEquals(DENSE_STACK_AVATAR_SIZE, 36);
  assertEquals(DENSE_STACK_OVERLAP, 10);
  assertEquals(DENSE_AVATAR_TITLE_GAP, 12);
  assertEquals(DENSE_TITLE_SUBLINE_GAP, 4);
  assertEquals(DENSE_SECTION_HEADER_PADDING_TOP, 24);
  assertEquals(DENSE_SECTION_HEADER_PADDING_BOTTOM, 8);
  assertEquals(DENSE_HOME_HEADER_LINE_GAP, 8);
  assertEquals(DENSE_HOME_HEADER_BOTTOM, 20);
});

Deno.test("transaction stacks cap at one face plus a count chip slot", () => {
  assertEquals(DENSE_TX_STACK_MAX, 1);
  assertEquals(DENSE_TX_STACK_MAX < DENSE_STACK_MAX, true);
  assertEquals(DENSE_STACK_RING, 2);
  const reserved = denseStackReservedWidth(DENSE_AVATAR_SIZE);
  const step = DENSE_AVATAR_SIZE - DENSE_STACK_OVERLAP;
  assertEquals(step, 26);
  assertEquals(reserved, 62);
  assertEquals(reserved, DENSE_AVATAR_SIZE + DENSE_TX_STACK_MAX * step);
});

Deno.test("count chip uses a soft fill with no stroke", () => {
  const dark = denseCountChipPalette({
    dark: true,
    colors: { onSurfaceVariant: "#C4C8D0", elevation: { level4: "#343A44" } },
  });
  const light = denseCountChipPalette({
    dark: false,
    colors: { onSurfaceVariant: "#5B6776" },
  });
  assertEquals(dark.fill, "#343A44");
  assertEquals(dark.ink, "#C4C8D0");
  assertEquals(light.fill, "#E4EAF1");
  assertEquals(light.ink, "#17202A");
  assertEquals(dark.fill === "#8B94A3", false);
  assertEquals("border" in dark, false);
  assertEquals("border" in light, false);
});

Deno.test("dark avatars keep a per-person tint, not one shared blue", () => {
  assertEquals(AVATAR_TONES_DARK.length, AVATAR_TONES.length);
  assertEquals(new Set(AVATAR_TONES_DARK).size, AVATAR_TONES_DARK.length);
  assertEquals(new Set(AVATAR_TONES).size, AVATAR_TONES.length);
  assertEquals(avatarToneFill(false, 0), AVATAR_TONES[0]);
  assertEquals(avatarToneFill(true, 0), AVATAR_TONES_DARK[0]);
  assertEquals(avatarToneFill(true, 0) === avatarToneFill(true, 1), false);
  assertEquals(avatarToneInk(true) === avatarToneInk(false), false);
});

Deno.test("avatar palettes stay in the muted blue/sand/teal/purple family (#606)", () => {
  assertEquals([...AVATAR_TONES], [
    "#DCE6FF",
    "#F3E8D2",
    "#D2EAEE",
    "#EAE1F7",
    "#D2DDE8",
  ]);
  assertEquals([...AVATAR_TONES_DARK], [
    "#3D4F73",
    "#645539",
    "#345763",
    "#564272",
    "#445364",
  ]);
});

function parseRgb(hex: string): { r: number; g: number; b: number } {
  const clean = hex.trim().replace("#", "");
  return {
    r: Number.parseInt(clean.slice(0, 2), 16),
    g: Number.parseInt(clean.slice(2, 4), 16),
    b: Number.parseInt(clean.slice(4, 6), 16),
  };
}

function colorMetrics(hex: string): {
  hue: number;
  hslSat: number;
  hsvSat: number;
  r: number;
  g: number;
  b: number;
} {
  const { r, g, b } = parseRgb(hex);
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const d = max - min;
  const l = (max + min) / 2;
  const hslSat = d === 0 ? 0 : d / (l > 0.5 ? 2 - max - min : max + min);
  const hsvSat = max === 0 ? 0 : d / max;
  let hue = 0;
  if (d !== 0) {
    if (max === rn) hue = ((gn - bn) / d + (gn < bn ? 6 : 0)) * 60;
    else if (max === gn) hue = ((bn - rn) / d + 2) * 60;
    else hue = ((rn - gn) / d + 4) * 60;
  }
  return { hue, hslSat, hsvSat, r, g, b };
}

Deno.test("avatar tones avoid red, green, and pink and meet AA initials contrast", () => {
  const legacyStatusHexes = new Set(["#F8E2E8", "#DFF6EF", "#6B4450", "#2F5A4C"]);

  for (const tone of AVATAR_TONES) {
    assert(!legacyStatusHexes.has(tone), `${tone} is a legacy pink/green status tone`);
    const { hue, hsvSat, g, b } = colorMetrics(tone);
    assert(hue >= 25 && hue < 290, `light tone ${tone} hue ${hue.toFixed(1)} reads red/pink`);
    assert(
      !(hue >= 70 && hue <= 175) && !(hue >= 120 && g > b),
      `light tone ${tone} hue ${hue.toFixed(1)} reads green`,
    );
    assert(hsvSat <= 0.2, `light tone ${tone} saturation ${hsvSat.toFixed(2)} is too vivid`);
    const contrast = contrastRatio(AVATAR_TONE_INK, tone);
    assert(contrast >= 4.5, `light tone ${tone} contrast ${contrast.toFixed(2)} < 4.5`);
  }

  for (const tone of AVATAR_TONES_DARK) {
    assert(!legacyStatusHexes.has(tone), `${tone} is a legacy wine/green status tone`);
    const { hue, hslSat, g, b } = colorMetrics(tone);
    assert(hue >= 25 && hue < 290, `dark tone ${tone} hue ${hue.toFixed(1)} reads red/pink`);
    assert(
      !(hue >= 70 && hue <= 175) && !(hue >= 120 && g > b),
      `dark tone ${tone} hue ${hue.toFixed(1)} reads green`,
    );
    assert(hslSat <= 0.35, `dark tone ${tone} saturation ${hslSat.toFixed(2)} is too vivid`);
    const contrast = contrastRatio(AVATAR_TONE_INK_DARK, tone);
    assert(contrast >= 4.5, `dark tone ${tone} contrast ${contrast.toFixed(2)} < 4.5`);
  }
});

Deno.test("initials font shrinks with the inner circle", () => {
  assertEquals(avatarInitialsFontSize(32) <= 10, true);
  assertEquals(avatarInitialsFontSize(40) >= avatarInitialsFontSize(32), true);
});
