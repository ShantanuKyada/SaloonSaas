import { SCREEN_KEYS, SCREENS, type ScreenKey } from './screens.js';

// Releasing screens. The developer (the platform administrator) decides, per screen and for every salon at once, whether
// it is `live` (everyone whose role allows it sees it) or still `development` (only developers see it, also from inside a
// salon in support mode). This sits on top of the platform's per-salon, per-role hiding in screens.ts: a screen shows only
// when it is live AND not hidden for that role. Screens a salon uses every day are live by default; a screen added later
// should start in development until it has been tested and is ready to deliver.

export const SCREEN_STATUSES = ['development', 'live'] as const;
export type ScreenStatus = (typeof SCREEN_STATUSES)[number];

/** Screens that start in development until the developer releases them. Every other screen starts live. */
const STARTS_IN_DEVELOPMENT: ReadonlySet<ScreenKey> = new Set<ScreenKey>(['automations']);

/** Status of a screen when the developer has not chosen one. */
export function defaultScreenStatus(key: ScreenKey): ScreenStatus {
  return STARTS_IN_DEVELOPMENT.has(key) ? 'development' : 'live';
}

/**
 * API base paths that belong to one screen alone. While the screen is in development the API refuses them for everyone
 * except developers, so holding a screen back is not only cosmetic. Screens whose endpoints other screens also call
 * (walk-ins, packages, reports and segments are used by the quick walk-in button, New bill, the dashboards and Campaigns)
 * are left out, because blocking those would break screens that are live.
 */
export const SCREEN_API: Readonly<Partial<Record<ScreenKey, readonly string[]>>> = {
  offers: ['/offers'],
  templates: ['/notification-templates'],
  automations: ['/notification-automations'],
  campaigns: ['/campaigns'],
  activity: ['/audit'],
};

/** The screen that owns an API base path (such as "/offers"), or null when the endpoints are shared. */
export function screenForApiBase(base: string): ScreenKey | null {
  for (const key of SCREEN_KEYS) {
    if (SCREEN_API[key]?.some((prefix) => base === prefix || base.startsWith(`${prefix}/`))) return key;
  }
  return null;
}

/** One screen as the release page shows it. */
export interface ScreenRelease {
  key: ScreenKey;
  label: string;
  group: string;
  status: ScreenStatus;
  defaultStatus: ScreenStatus;
  /** True when the API also refuses this screen's endpoints to non-developers while it is in development. */
  apiEnforced: boolean;
  note: string | null;
  updatedAt: string | null;
  updatedByName: string | null;
}

/** Label of a screen, for messages; the key itself for anything unknown. */
export function screenLabel(key: string): string {
  return Object.prototype.hasOwnProperty.call(SCREENS, key) ? SCREENS[key as ScreenKey].label : key;
}
