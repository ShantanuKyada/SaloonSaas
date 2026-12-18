import { describe, expect, it } from 'vitest';
import { isScreenKey, SCREEN_KEYS, SCREENS, screenDef, screenForApiBase, type ScreenDef } from './screens.js';

describe('screen catalogue', () => {
  it('has a unique key and a label for every screen, grouped for the release screen', () => {
    expect(new Set(SCREEN_KEYS).size).toBe(SCREENS.length);
    for (const screen of SCREENS) {
      expect(screen.key).toMatch(/^[a-z][a-z0-9-]+$/);
      expect(screen.label.length).toBeGreaterThan(2);
      expect(screen.group.length).toBeGreaterThan(2);
      expect(screen.description.length).toBeGreaterThan(5);
    }
  });

  it('delivers the screens salons already use by default, and starts a newer one in development', () => {
    const notYetReleased = SCREENS.filter((s) => s.defaultStatus !== 'live').map((s) => s.key);
    expect(notYetReleased).toEqual(['automations']);
  });

  it('knows its own keys', () => {
    expect(isScreenKey('walk-ins')).toBe(true);
    expect(isScreenKey('not-a-screen')).toBe(false);
    expect(screenDef('offers')?.label).toBe('Offers');
    expect(screenDef('nope')).toBeUndefined();
  });

  it('claims an API base path for one screen only, and matches whole path segments', () => {
    const claimed = SCREENS.flatMap((s) => ((s as ScreenDef).api ?? []).map((prefix) => prefix));
    expect(new Set(claimed).size).toBe(claimed.length);
    expect(screenForApiBase('/offers')).toBe('offers');
    expect(screenForApiBase('/offers/123')).toBe('offers');
    expect(screenForApiBase('/offersx')).toBeNull();
    expect(screenForApiBase('/audit')).toBe('activity-log');
  });

  it('does not claim endpoints that several screens depend on', () => {
    for (const shared of ['/customers', '/billing', '/dashboard', '/reports', '/packages', '/segments', '/walkins', '/appointments', '/branches', '/staff']) {
      expect(screenForApiBase(shared), shared).toBeNull();
    }
  });
});
