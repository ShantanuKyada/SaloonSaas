import { describe, expect, it } from 'vitest';
import { defaultScreenStatus, SCREEN_API, screenForApiBase, screenLabel } from './screen-releases.js';
import { SCREEN_KEYS, screenForPath } from './screens.js';

describe('screen releases', () => {
  it('delivers the screens salons already use by default, and starts a newer one in development', () => {
    const notYetReleased = SCREEN_KEYS.filter((key) => defaultScreenStatus(key) !== 'live');
    expect(notYetReleased).toEqual(['automations']);
  });

  it('knows the Automations screen by its address, like every other screen', () => {
    expect(screenForPath('/notifications/automations')).toBe('automations');
    expect(screenLabel('automations')).toBe('Automations');
    expect(screenLabel('not-a-screen')).toBe('not-a-screen');
  });

  it('claims an API base path for one screen only, and matches whole path segments', () => {
    const claimed = Object.values(SCREEN_API).flat();
    expect(new Set(claimed).size).toBe(claimed.length);
    expect(screenForApiBase('/offers')).toBe('offers');
    expect(screenForApiBase('/offers/123')).toBe('offers');
    expect(screenForApiBase('/offersx')).toBeNull();
    expect(screenForApiBase('/audit')).toBe('activity');
    expect(screenForApiBase('/notification-automations')).toBe('automations');
  });

  it('does not claim endpoints that several screens depend on', () => {
    for (const shared of ['/customers', '/billing', '/dashboard', '/reports', '/packages', '/segments', '/walkins', '/appointments', '/branches', '/staff']) {
      expect(screenForApiBase(shared), shared).toBeNull();
    }
  });
});
