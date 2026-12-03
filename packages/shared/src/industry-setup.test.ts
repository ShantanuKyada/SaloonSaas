import { describe, expect, it } from 'vitest';
import { customFieldSchema } from './custom-fields.js';
import { FEATURE_KEYS } from './features.js';
import { INDUSTRY_SETUP, SLOT_MINUTES } from './industry-setup.js';
import { INDUSTRIES } from './wording.js';

// Each industry's starting setup must be something the "Add a business" wizard can send as it is.

describe('INDUSTRY_SETUP', () => {
  it.each(INDUSTRIES)('%s is complete and valid', (industry) => {
    const s = INDUSTRY_SETUP[industry];
    expect(s.hours.map((d) => d.weekday)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    for (const d of s.hours) {
      if (d.isClosed) expect([d.openTime, d.closeTime]).toEqual([null, null]);
      else expect(d.openTime! < d.closeTime!).toBe(true);
    }
    expect(s.hours.some((d) => !d.isClosed)).toBe(true);
    for (const f of s.featuresOff) expect(FEATURE_KEYS).toContain(f);
    expect(SLOT_MINUTES).toContain(s.slotMinutes);
    expect(s.bufferMinutes).toBeGreaterThanOrEqual(0);
    expect(new Set(s.categories.map((c) => c.name.toLowerCase())).size).toBe(s.categories.length);
    expect(new Set(s.skills.map((k) => k.toLowerCase())).size).toBe(s.skills.length);
    for (const c of s.categories) expect(c.color).toMatch(/^#[0-9a-f]{6}$/);
    for (const entity of ['client', 'appointment'] as const) {
      const labels = s.fields.filter((f) => f.entity === entity).map((f) => f.label.toLowerCase());
      expect(new Set(labels).size).toBe(labels.length);
    }
    for (const { suggested: _s, ...f } of s.fields) expect(customFieldSchema.safeParse({ ...f, options: f.options ? [...f.options] : [] }).success).toBe(true);
  });

  it('starts a salon with every feature on', () => {
    expect(INDUSTRY_SETUP.salon.featuresOff).toEqual([]);
  });
});
