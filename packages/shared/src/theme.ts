// A business's brand colour and the light and dark palettes the app derives from it. The business picks one colour;
// the app works out the hover, soft-background and dark-mode shades, each checked for contrast, so a brand colour can
// never make buttons or links hard to read.

export const THEME_MODES = ['system', 'light', 'dark'] as const;
export type ThemeMode = (typeof THEME_MODES)[number];

export function isThemeMode(value: unknown): value is ThemeMode {
  return typeof value === 'string' && (THEME_MODES as readonly string[]).includes(value);
}

/** The product colour, used when a business has not picked its own. */
export const DEFAULT_PRIMARY = '#6d28d9';
/** WCAG AA for normal text: white button text on the brand colour must reach this. */
export const MIN_TEXT_CONTRAST = 4.5;

const WHITE = '#ffffff';
const BLACK = '#000000';
/** The dark theme's card surface (see --surface in the web app's styles). */
const DARK_SURFACE = '#171726';

type Rgb = readonly [number, number, number];

export function isHexColor(value: unknown): value is string {
  return typeof value === 'string' && /^#[0-9a-fA-F]{6}$/.test(value);
}

function parse(hex: string): Rgb {
  const n = Number.parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function format([r, g, b]: Rgb): string {
  return `#${[r, g, b].map((c) => Math.round(c).toString(16).padStart(2, '0')).join('')}`;
}

/** `share` of `to` mixed into `from`: 0 keeps `from`, 1 gives `to`. */
export function mixColors(from: string, to: string, share: number): string {
  const a = parse(from);
  const b = parse(to);
  return format([0, 1, 2].map((i) => a[i]! + (b[i]! - a[i]!) * share) as unknown as Rgb);
}

function luminance(hex: string): number {
  const [r, g, b] = parse(hex).map((c) => {
    const s = c / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  }) as unknown as Rgb;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** The WCAG contrast ratio between two colours, from 1 (same) to 21 (black on white). */
export function contrastRatio(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

/** A brand colour works when white text on it is readable (buttons use white text in the light theme). */
export function isUsableBrandColor(hex: string): boolean {
  return isHexColor(hex) && contrastRatio(hex, WHITE) >= MIN_TEXT_CONTRAST;
}

/** Moves `color` towards `target` in small steps until it reaches `ratio` against `against`. */
function untilContrast(color: string, target: string, against: string, ratio: number): string {
  for (let share = 0; share <= 1; share += 0.05) {
    const next = mixColors(color, target, share);
    if (contrastRatio(next, against) >= ratio) return next;
  }
  return target;
}

export interface ThemePalette {
  primary: string;
  primaryHover: string;
  primaryFg: string;
  primarySoft: string;
  primarySoftFg: string;
  ring: string;
}

/** The light and dark palettes for a brand colour (pass a colour that `isUsableBrandColor` accepts). */
export function brandPalettes(hex: string): { light: ThemePalette; dark: ThemePalette } {
  const base = hex.toLowerCase();
  const lightSoft = mixColors(base, WHITE, 0.9);
  const light: ThemePalette = {
    primary: base,
    primaryHover: mixColors(base, BLACK, 0.18),
    primaryFg: WHITE,
    primarySoft: lightSoft,
    primarySoftFg: untilContrast(mixColors(base, BLACK, 0.35), BLACK, lightSoft, MIN_TEXT_CONTRAST),
    ring: mixColors(base, WHITE, 0.25),
  };
  // Dark theme: a lighter step of the colour, readable on the dark cards, with dark text on buttons.
  const darkPrimary = untilContrast(mixColors(base, WHITE, 0.3), WHITE, DARK_SURFACE, MIN_TEXT_CONTRAST);
  const darkSoft = mixColors(base, DARK_SURFACE, 0.75);
  const dark: ThemePalette = {
    primary: darkPrimary,
    primaryHover: mixColors(darkPrimary, WHITE, 0.25),
    primaryFg: untilContrast(mixColors(base, BLACK, 0.8), BLACK, darkPrimary, MIN_TEXT_CONTRAST),
    primarySoft: darkSoft,
    primarySoftFg: untilContrast(mixColors(base, WHITE, 0.75), WHITE, darkSoft, MIN_TEXT_CONTRAST),
    ring: darkPrimary,
  };
  return { light, dark };
}
