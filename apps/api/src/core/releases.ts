import { defaultScreenStatus, isScreenKey, SCREEN_KEYS, type ScreenKey, type ScreenStatus } from '@salon/shared';
import { withSystem } from '../db/tenant.js';

// Which screens are live and which are still in development. Read on almost every request, so it is cached briefly;
// the instance that changes a screen drops its own cache at once, others catch up within CACHE_TTL_MS.

const CACHE_TTL_MS = 5_000;
let cache: { map: ReadonlyMap<ScreenKey, ScreenStatus>; expires: number } | null = null;

export async function getReleaseMap(): Promise<ReadonlyMap<ScreenKey, ScreenStatus>> {
  if (cache && cache.expires > Date.now()) return cache.map;
  const rows = await withSystem((tx) => tx.selectFrom('screenReleases').select(['screenKey', 'status']).execute());
  const map = new Map<ScreenKey, ScreenStatus>(SCREEN_KEYS.map((key) => [key, defaultScreenStatus(key)]));
  for (const row of rows) {
    if (isScreenKey(row.screenKey) && (row.status === 'live' || row.status === 'development')) map.set(row.screenKey, row.status);
  }
  cache = { map, expires: Date.now() + CACHE_TTL_MS };
  return map;
}

export function invalidateReleases(): void {
  cache = null;
}

export async function isScreenLive(key: ScreenKey): Promise<boolean> {
  return (await getReleaseMap()).get(key) !== 'development';
}

/** Screens still in development, in catalogue order. */
export async function developmentScreens(): Promise<ScreenKey[]> {
  const map = await getReleaseMap();
  return SCREEN_KEYS.filter((key) => map.get(key) === 'development');
}
