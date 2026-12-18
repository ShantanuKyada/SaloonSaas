import { screenDef, type Permission, type ScreenKey } from '@salon/shared';
import { Hammer, Lock } from 'lucide-react';
import { Link, Navigate, Outlet, useLocation, useMatches } from 'react-router';
import { Spinner } from '@/components/ui/display';
import { ButtonLink } from '@/components/ui/button';
import { visibleNav } from '@/components/layout/nav';
import { homePath, useAuth, useCan, useScreens, useUser } from '@/lib/auth';

/** Everything behind sign-in. Remembers where the person was going so sign-in can take them back. */
export function RequireAuth() {
  const { status, user } = useAuth();
  const location = useLocation();
  if (status === 'loading') return <div className="grid min-h-dvh place-items-center"><Spinner label="Opening your salon…" /></div>;
  if (status === 'anonymous' || !user) return <Navigate to="/login" replace state={{ from: `${location.pathname}${location.search}` }} />;
  if (user.mustChangePassword && location.pathname !== '/change-password') return <Navigate to="/change-password" replace />;
  // The salon requires two-step sign-in and it is not set up yet: the server only allows the account and security
  // routes until it is, so the app sends the person straight to the screen that sets it up.
  if (user.twoFactor.setupRequired && location.pathname !== '/security' && location.pathname !== '/change-password') return <Navigate to="/security" replace />;
  return <Outlet />;
}

export function Forbidden() {
  const user = useUser();
  return (
    <div className="mx-auto max-w-md py-16 text-center">
      <span className="mx-auto mb-4 grid size-14 place-items-center rounded-full bg-surface-2 text-muted"><Lock className="size-6" aria-hidden /></span>
      <h1 className="text-xl font-semibold">This page is not part of your role</h1>
      <p className="mt-2 text-muted">If you think you should have access, ask the owner or manager to update your role.</p>
      <div className="mt-6"><ButtonLink to={homePath(user)}>Go to my home screen</ButtonLink></div>
    </div>
  );
}

/** Shows the page only to people holding at least one of the listed permissions (the API enforces the same rules). */
export function RequirePermission({ any }: { any: Permission[] }) {
  const can = useCan();
  const user = useUser();
  // A developer outside any salon has no salon screens; inside one they are held to the owner's permissions like anyone.
  if (user.isPlatformAdmin && !user.actingAs) return <Forbidden />;
  return can(any) ? <Outlet /> : <Forbidden />;
}

/** What everyone but a developer sees at the address of a screen that is still being finished. */
export function NotReleased({ screen }: { screen: ScreenKey }) {
  const can = useCan();
  const screens = useScreens();
  const label = screenDef(screen)?.label ?? 'This screen';
  const first = visibleNav(can, screens.available)[0]?.items[0];
  return (
    <div className="mx-auto max-w-md py-16 text-center">
      <span className="mx-auto mb-4 grid size-14 place-items-center rounded-full bg-surface-2 text-muted"><Hammer className="size-6" aria-hidden /></span>
      <h1 className="text-xl font-semibold">{label} is not ready yet</h1>
      <p className="mt-2 text-muted">We are still finishing this part of SalonOS. You will find it here as soon as it is released.</p>
      {first && <div className="mt-6"><ButtonLink to={first.to}>Go to {first.label}</ButtonLink></div>}
    </div>
  );
}

/**
 * Renders the screen, unless it is still in development and the person is not a developer. The screen a route belongs to
 * is named in the route's `handle.screen` (see router.tsx); the API refuses the matching endpoints too.
 */
export function ScreenGate() {
  const matches = useMatches() as Array<{ handle?: { screen?: ScreenKey } }>;
  const screens = useScreens();
  const screen = [...matches].reverse().find((m) => m.handle?.screen)?.handle?.screen;
  if (screen && !screens.available(screen)) return <NotReleased screen={screen} />;
  return <Outlet />;
}

export function RequirePlatformAdmin() {
  const user = useUser();
  return user.isPlatformAdmin ? <Outlet /> : <Forbidden />;
}

/** The "/" address sends each person to the screen their role starts on. */
export function HomeRedirect() {
  const user = useUser();
  return <Navigate to={homePath(user)} replace />;
}

export function NotFound() {
  const { status, user } = useAuth();
  return (
    <div className="mx-auto max-w-md px-4 py-20 text-center">
      <p className="text-5xl font-semibold text-primary">404</p>
      <h1 className="mt-3 text-xl font-semibold">We could not find that page</h1>
      <p className="mt-2 text-muted">The address may be mistyped, or the page may have moved.</p>
      <div className="mt-6">{status === 'authenticated' && user ? <ButtonLink to={homePath(user)}>Go to my home screen</ButtonLink> : <Link className="font-medium text-primary hover:underline" to="/login">Go to sign in</Link>}</div>
    </div>
  );
}
