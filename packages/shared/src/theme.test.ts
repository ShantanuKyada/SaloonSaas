import { describe, expect, it } from 'vitest';
import { brandPalettes, contrastRatio, DEFAULT_PRIMARY, isUsableBrandColor, MIN_TEXT_CONTRAST, mixColors } from './theme.js';
import { brandColorSchema, businessBrandingSchema } from './schemas/admin.js';

describe('brand colour', () => {
  it('measures contrast the WCAG way', () => {
    expect(contrastRatio('#000000', '#ffffff')).toBeCloseTo(21, 5);
    expect(contrastRatio('#777777', '#777777')).toBe(1);
    expect(mixColors('#000000', '#ffffff', 0.5)).toBe('#808080');
  });

  it('accepts colours white text can sit on, and refuses light ones', () => {
    expect(isUsableBrandColor(DEFAULT_PRIMARY)).toBe(true);
    expect(isUsableBrandColor('#0f766e')).toBe(true);
    expect(isUsableBrandColor('#fde047')).toBe(false);
    expect(isUsableBrandColor('#ffffff')).toBe(false);
    expect(isUsableBrandColor('red')).toBe(false);
  });

  it('derives readable light and dark palettes from any usable colour', () => {
    for (const color of [DEFAULT_PRIMARY, '#0f766e', '#b91c1c', '#1e3a8a', '#000000', '#5b5b5b']) {
      const { light, dark } = brandPalettes(color);
      expect(light.primary).toBe(color);
      expect(contrastRatio(light.primaryFg, light.primary)).toBeGreaterThanOrEqual(MIN_TEXT_CONTRAST);
      expect(contrastRatio(light.primarySoftFg, light.primarySoft)).toBeGreaterThanOrEqual(MIN_TEXT_CONTRAST);
      expect(contrastRatio(dark.primary, '#171726')).toBeGreaterThanOrEqual(MIN_TEXT_CONTRAST);
      expect(contrastRatio(dark.primaryFg, dark.primary)).toBeGreaterThanOrEqual(MIN_TEXT_CONTRAST);
      expect(contrastRatio(dark.primarySoftFg, dark.primarySoft)).toBeGreaterThanOrEqual(MIN_TEXT_CONTRAST);
    }
  });

  it('the branding form keeps only the words a business filled in, and lower-cases the colour', () => {
    const parsed = businessBrandingSchema.parse({ wording: { client: ' Guest ', clients: '', location: 'Studio' }, themePrimary: '#0F766E', themeMode: 'dark' });
    expect(parsed).toEqual({ wording: { client: 'Guest', location: 'Studio' }, themePrimary: '#0f766e', themeMode: 'dark' });
    expect(businessBrandingSchema.parse({ wording: {}, themePrimary: '', themeMode: 'system' }).themePrimary).toBeNull();
    expect(businessBrandingSchema.safeParse({ wording: { colour: 'Blue' }, themeMode: 'system' }).success).toBe(false);
    expect(businessBrandingSchema.safeParse({ wording: { client: '<b>' }, themeMode: 'system' }).success).toBe(false);
    expect(brandColorSchema.safeParse('#fde047').success).toBe(false);
  });
});
