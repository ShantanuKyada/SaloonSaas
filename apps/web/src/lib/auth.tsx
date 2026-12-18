import type { LoginResponse, MfaChallenge, Permission, ScreenKey, SessionUser } from '@salon/shared';
import { useQueryClient } from '@tanstack/react-query';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { api, getAccessToken, getActingOrganization, onSessionLost, onUserStale, refreshSession, setAccessToken, setActingOrganization, setRefreshHandler, type RefreshResult } from './api';

type Status = 'loading' | 'anonymous' | 'authenticated';

interface AuthContextValue {
  status: Status;
  user: SessionUser | null;
  sessionExpired: boolean;
  /** Resolves with the signed-in user, or with a challenge when the second step (a code) is still needed. */
  login: (identifier: string, password: string) => Promise<SessionUser | MfaChallenge>;
  /** Finishes a sign-in that asked for a code (an authenticator code or a recovery code). */
  completeMfa: (mfaToken: string, code: string) => Promise<SessionUser>;
  logout: () => Promise<void>;
  reloadUser: () => Promise<void>;
  /** Developers only: work inside a salon with the owner's rights (recorded in the activity log). */
  openSalon: (id: string) => Promise<void>;
  /** Back to the platform view after working inside a salon. */
  leaveSalon: () => Promise<void>;
}

/** A remembered salon that the server no longer honours (not a developer any more, salon gone) is forgotten. */
function settle(user: SessionUser): SessionUser {
  if (getActingOrganization() && !user.actingAs) setActingOrganization(null);
  return user;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<Status>('loading');
  const [user, setUser] = useState<SessionUser | null>(null);
  const [sessionExpired, setSessionExpired] = useState(false);
  const client = useQueryClient();
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const schedule = useCallback((expiresIn: number) => {
    if (timer.current) clearTimeout(timer.current);
    // Renew a minute before the access token expires so a working receptionist is never interrupted.
    timer.current = setTimeout(() => void refreshSession(), Math.max((expiresIn - 60) * 1000, 30_000));
  }, []);

  const apply = useCallback(
    (r: RefreshResult | LoginResponse) => {
      setAccessToken(r.accessToken);
      setUser(settle(r.user as SessionUser));
      setStatus('authenticated');
      setSessionExpired(false);
      schedule(r.expiresIn);
    },
    [schedule],
  );

  useEffect(() => {
    setRefreshHandler(apply);
    const stop = onSessionLost(() => {
      setAccessToken(null);
      setActingOrganization(null);
      setUser(null);
      setStatus('anonymous');
      setSessionExpired(true);
      client.clear();
    });
    const reload = () => void api.get<SessionUser>('/auth/me').then((u) => setUser(settle(u)), () => undefined);
    const stopStale = onUserStale(reload);
    // Which screens are released can change while the app is open: look again when the person comes back to the tab.
    let lastLook = Date.now();
    const onVisible = () => {
      if (document.visibilityState !== 'visible' || !getAccessToken() || Date.now() - lastLook < 60_000) return;
      lastLook = Date.now();
      reload();
    };
    document.addEventListener('visibilitychange', onVisible);
    void refreshSession().then((ok) => {
      if (!ok) setStatus('anonymous');
    });
    return () => {
      stop();
      stopStale();
      document.removeEventListener('visibilitychange', onVisible);
      if (timer.current) clearTimeout(timer.current);
    };
  }, [apply, client]);

  const value = useMemo<AuthContextValue>(
    () => ({
      status,
      user,
      sessionExpired,
      async login(identifier, password) {
        const res = await api.post<LoginResponse | MfaChallenge>('/auth/login', { identifier, password });
        if ('mfaRequired' in res) return res;
        client.clear();
        apply(res);
        return res.user;
      },
      async completeMfa(mfaToken, code) {
        const res = await api.post<LoginResponse>('/auth/login/mfa', { mfaToken, code });
        client.clear();
        apply(res);
        return res.user;
      },
      async logout() {
        await api.post('/auth/logout').catch(() => undefined);
        if (timer.current) clearTimeout(timer.current);
        setAccessToken(null);
        setActingOrganization(null);
        setUser(null);
        setStatus('anonymous');
        setSessionExpired(false);
        client.clear();
      },
      async reloadUser() {
        setUser(settle(await api.get<SessionUser>('/auth/me')));
      },
      async openSalon(id) {
        await api.post(`/platform/organizations/${id}/open`);
        setActingOrganization(id);
        client.clear();
        setUser(settle(await api.get<SessionUser>('/auth/me')));
      },
      async leaveSalon() {
        setActingOrganization(null);
        client.clear();
        setUser(await api.get<SessionUser>('/auth/me'));
      },
    }),
    [status, user, sessionExpired, apply, client],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}

/** The signed-in user; only call inside routes behind the authentication guard. */
export function useUser(): SessionUser {
  const { user } = useAuth();
  if (!user) throw new Error('No signed-in user');
  return user;
}

export function useCan(): (permission: Permission | Permission[]) => boolean {
  const { user } = useAuth();
  const set = useMemo(() => new Set(user?.permissions ?? []), [user]);
  return useCallback((p) => (Array.isArray(p) ? p.some((x) => set.has(x)) : set.has(p)), [set]);
}

/** Which screens are still in development: everyone but a developer is kept away from them. */
export function useScreens() {
  const { user } = useAuth();
  return useMemo(() => {
    const unfinished = new Set<string>(user?.developmentScreens ?? []);
    const developer = user?.developer ?? false;
    return {
      developer,
      /** Still in development (a developer sees these marked, nobody else sees them at all). */
      inDevelopment: (key: ScreenKey) => unfinished.has(key),
      /** May this person open the screen? */
      available: (key: ScreenKey) => developer || !unfinished.has(key),
    };
  }, [user]);
}

export function Can({ permission, children, fallback = null }: { permission: Permission | Permission[]; children: ReactNode; fallback?: ReactNode }) {
  const can = useCan();
  return <>{can(permission) ? children : fallback}</>;
}

/** Where each role lands after signing in. */
export function homePath(user: SessionUser): string {
  if (user.isPlatformAdmin && !user.actingAs) return '/platform';
  switch (user.role?.homeScreen) {
    case 'owner_dashboard':
      return '/dashboard';
    case 'branch_dashboard':
      return '/today';
    case 'my_day':
      return '/my-day';
    default:
      return '/desk';
  }
}
