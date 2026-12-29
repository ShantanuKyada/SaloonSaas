import { describe, expect, it } from 'vitest';
import { screenForPath } from './screens.js';
import { needsAttention, subscriptionInfo } from './subscription.js';

const now = new Date('2026-12-01T06:30:00Z'); // 12:00 in India
const endOfDay = (date: string) => new Date(`${date}T18:29:59.999Z`); // 23:59:59 in India

describe('subscriptionInfo', () => {
  it('counts days left to the end of the last day, and flags the last 14 days', () => {
    expect(subscriptionInfo('trial', endOfDay('2027-01-31'), null, now)).toMatchObject({ plan: 'trial', state: 'trial', daysLeft: 61 });
    expect(subscriptionInfo('trial', endOfDay('2026-12-15'), null, now)).toMatchObject({ state: 'trial', daysLeft: 14 });
    expect(subscriptionInfo('trial', endOfDay('2026-12-14'), null, now)).toMatchObject({ state: 'trial_ending', daysLeft: 13 });
    expect(subscriptionInfo('trial', endOfDay('2026-12-01'), null, now)).toMatchObject({ state: 'trial_ending', daysLeft: 0 });
    expect(subscriptionInfo('trial', endOfDay('2026-11-30'), null, now)).toMatchObject({ state: 'trial_ended', daysLeft: -1 });
  });

  it('uses the paid-until date for paid salons, and no end date means no warning', () => {
    expect(subscriptionInfo('paid', endOfDay('2026-11-01'), endOfDay('2026-12-05'), now)).toMatchObject({ plan: 'paid', state: 'paid_ending', daysLeft: 4 });
    expect(subscriptionInfo('paid', null, endOfDay('2026-11-20'), now)).toMatchObject({ state: 'paid_ended' });
    expect(subscriptionInfo('paid', null, null, now)).toEqual({ plan: 'paid', state: 'paid', endsAt: null, daysLeft: null });
    expect(subscriptionInfo('starter', null, null, now).plan).toBe('trial'); // anything unknown is treated as the trial
  });

  it('needs attention only when ending soon or ended', () => {
    expect(['trial', 'paid'].map((s) => needsAttention(s as never))).toEqual([false, false]);
    expect(['trial_ending', 'trial_ended', 'paid_ending', 'paid_ended'].every((s) => needsAttention(s as never))).toBe(true);
  });
});

describe('screenForPath', () => {
  it('finds the most specific screen for an address', () => {
    expect(screenForPath('/appointments/calendar')).toBe('calendar');
    expect(screenForPath('/appointments/123')).toBe('appointments');
    expect(screenForPath('/customers/segments')).toBe('customer_groups');
    expect(screenForPath('/customers/abc')).toBe('customers');
    expect(screenForPath('/billing/bills/9')).toBe('bills');
    expect(screenForPath('/settings/setup')).toBe('settings');
    expect(screenForPath('/security')).toBeNull();
    expect(screenForPath('/staffing')).toBeNull();
  });
});
