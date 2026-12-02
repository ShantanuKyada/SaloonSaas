// What the browser remembers for this app (theme, branch, support mode, dismissed banners). Keys used to start with
// "salonos:"; a value saved under the old name is moved to the new one the first time it is read, so nobody loses a
// setting when the name changes. Storage can be missing or blocked (private windows), so every call is guarded.

const PREFIX = 'ams:';
const OLD_PREFIX = 'salonos:';

export function readStored(store: 'local' | 'session', name: string): string | null {
  try {
    const s = store === 'local' ? localStorage : sessionStorage;
    const value = s.getItem(PREFIX + name);
    if (value !== null) return value;
    const old = s.getItem(OLD_PREFIX + name);
    if (old !== null) {
      s.setItem(PREFIX + name, old);
      s.removeItem(OLD_PREFIX + name);
    }
    return old;
  } catch {
    return null;
  }
}

export function writeStored(store: 'local' | 'session', name: string, value: string): void {
  try {
    (store === 'local' ? localStorage : sessionStorage).setItem(PREFIX + name, value);
  } catch {
    /* storage unavailable: the setting lasts for this page only */
  }
}

export function removeStored(store: 'local' | 'session', name: string): void {
  try {
    const s = store === 'local' ? localStorage : sessionStorage;
    s.removeItem(PREFIX + name);
    s.removeItem(OLD_PREFIX + name);
  } catch {
    /* storage unavailable */
  }
}
