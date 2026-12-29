import { useQuery } from '@tanstack/react-query';
import { Bug, Building2, CalendarCheck, CalendarPlus, CalendarRange, ChevronDown, ChevronRight, DoorOpen, Hammer, Keyboard, KeyRound, LifeBuoy, LogOut, Menu as MenuIcon, Moon, Plus, Receipt, Search, ShieldCheck, Store, Sun, UserPlus, Users, Wallet, X, CalendarDays } from 'lucide-react';
import { Dialog } from 'radix-ui';
import { Suspense, useState } from 'react';
import { Link, NavLink, Outlet, useLocation, useMatches, useNavigate } from 'react-router';
import { Button, ButtonLink, IconButton } from '@/components/ui/button';
import { BrandLockup, useTabTitle } from '@/components/common/Brand';
import { Avatar, Badge, InlineNotice, Spinner } from '@/components/ui/display';
import { Menu } from '@/components/ui/overlay';
import { QuickActionsProvider, useQuickActions } from '@/features/quick/QuickActions';
import { api } from '@/lib/api';
import { useAuth, useCan, useFeature, useReleases, useScreen, useUser } from '@/lib/auth';
import { BRAND, lc, needsAttention, screenForPath, SCREENS } from '@salon/shared';
import { fmtDay } from '@/lib/format';
import { visibleNav } from './nav';
import { BranchProvider, useBranch } from '@/lib/branch';
import { useBusinessLook } from '@/lib/branding';
import { useHotkeys, useTheme } from '@/lib/hooks';
import { cn, initials } from '@/lib/utils';
import { GlobalSearch } from './GlobalSearch';
import { NotificationBell } from './NotificationBell';
import { Sidebar, SidebarContent } from './Sidebar';
import { readStored, writeStored } from '@/lib/storage';
import { useWording, type Crumb } from '@/lib/wording';

function useCrumbs() {
  const w = useWording();
  const matches = useMatches() as Array<{ pathname: string; handle?: { crumb?: Crumb } }>;
  return matches.filter((m) => m.handle?.crumb).map((m) => { const c = m.handle!.crumb!; return { label: typeof c === 'function' ? c(w) : c, to: m.pathname }; });
}

/** Names the browser tab after the open page. */
function TabTitle() {
  useTabTitle(useCrumbs().at(-1)?.label);
  return null;
}

function Breadcrumbs() {
  const crumbs = useCrumbs();
  if (crumbs.length < 2) return <div className="min-w-0 truncate text-sm font-medium text-fg">{crumbs[0]?.label ?? ''}</div>;
  return (
    <nav aria-label="Breadcrumb" className="min-w-0">
      <ol className="flex items-center gap-1 truncate text-sm">
        {crumbs.map((c, i) => (
          <li key={c.to} className="flex items-center gap-1">
            {i > 0 && <ChevronRight className="size-3.5 text-faint" aria-hidden />}
            {i === crumbs.length - 1 ? (
              <span aria-current="page" className="font-medium text-fg">{c.label}</span>
            ) : (
              <Link to={c.to} className="text-muted hover:text-fg">{c.label}</Link>
            )}
          </li>
        ))}
      </ol>
    </nav>
  );
}

function BranchSelector() {
  const { branches, selection, setSelection, canChoose, branch } = useBranch();
  const user = useUser();
  if (!canChoose) {
    return (
      <span className="hidden items-center gap-1.5 text-sm text-muted md:inline-flex">
        <Building2 className="size-4" aria-hidden />
        {branch.name}
      </span>
    );
  }
  return (
    <Menu
      trigger={
        // Allowed to shrink, so on a narrow phone the branch name is shortened instead of pushing the account button off
        // the screen.
        <Button variant="outline" size="sm" className="min-w-0 shrink" icon={<Building2 className="size-4" />}>
          <span className="min-w-0 max-w-32 truncate">{selection === 'all' ? 'All branches' : branch.name}</span>
          <span className="sr-only">, choose branch</span>
          <ChevronDown className="size-4" />
        </Button>
      }
      items={[
        ...(user.allBranches ? [{ label: 'All branches', onSelect: () => setSelection('all'), hint: selection === 'all' ? '✓' : undefined }] : []),
        ...branches.map((b) => ({ label: b.name, onSelect: () => setSelection(b.id), hint: selection === b.id ? '✓' : undefined })),
      ]}
    />
  );
}

function ShortcutsDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const can = useCan();
  const shown = useScreen();
  const w = useWording();
  // Only the keys that work for this person (the same checks as the key handler below).
  const rows = ([
    ['N', 'New appointment', can('appointments.create')],
    ['W', 'Walk-in', (can('walkins.manage') && shown('walk_ins'))],
    ['C', `Find a ${lc(w.client)}`, can('customers.view')],
    ['B', 'Create bill', (can('billing.create') && shown('new_bill'))],
    ['P', 'Collect payment', (can('payments.collect') && shown('collect_payment'))],
    ['/', 'Search anything', true],
    ['?', 'Show these shortcuts', true],
    ['Esc', 'Close a panel or window', true],
  ] as Array<[string, string, boolean]>).filter(([, , ok]) => ok);
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/45" />
        <Dialog.Content aria-describedby={undefined} className="fixed left-1/2 top-1/2 z-50 w-[calc(100vw-2rem)] max-w-sm -translate-x-1/2 -translate-y-1/2 rounded-2xl bg-surface p-5 shadow-pop outline-none">
          <Dialog.Title className="mb-3 text-lg font-semibold">Keyboard shortcuts</Dialog.Title>
          <p className="mb-3 text-sm text-muted">They work anywhere in the app, except while you are typing in a box or a window is open.</p>
          <dl className="space-y-2">
            {rows.map(([k, label]) => (
              <div key={k} className="flex items-center justify-between text-sm">
                <dt className="text-muted">{label}</dt>
                <dd><kbd className="rounded border border-line bg-surface-2 px-2 py-0.5 text-xs font-medium">{k}</kbd></dd>
              </div>
            ))}
          </dl>
          <Dialog.Close asChild>
            <Button className="mt-4 w-full" variant="outline">Got it</Button>
          </Dialog.Close>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function Topbar({ onOpenMenu, onSearch, onShortcuts }: { onOpenMenu: () => void; onSearch: () => void; onShortcuts: () => void }) {
  const user = useUser();
  const { logout } = useAuth();
  const can = useCan();
  const { pathname } = useLocation();
  const shown = useScreen();
  const quick = useQuickActions();
  const navigate = useNavigate();
  const [theme, toggleTheme] = useTheme(user.organization?.theme.mode);
  const w = useWording();
  const { canChoose: canChooseBranch } = useBranch();

  const newItems = [
    { label: 'New appointment', icon: <CalendarPlus className="size-4" />, onSelect: () => quick.newAppointment(), hidden: !can('appointments.create'), hint: 'N' },
    { label: 'Walk-in', icon: <DoorOpen className="size-4" />, onSelect: () => quick.walkIn(), hidden: !(can('walkins.manage') && shown('walk_ins')), hint: 'W' },
    { label: `Add ${lc(w.client)}`, icon: <UserPlus className="size-4" />, onSelect: () => quick.newCustomer(), hidden: !can('customers.create') },
    { label: 'Create bill', icon: <Receipt className="size-4" />, onSelect: () => navigate('/billing/new'), hidden: !(can('billing.create') && shown('new_bill')), hint: 'B' },
    { label: 'Collect payment', icon: <Wallet className="size-4" />, onSelect: () => navigate('/billing/collect'), hidden: !(can('payments.collect') && shown('collect_payment')), hint: 'P' },
  ];

  return (
    <header className="no-print sticky top-0 z-30 flex h-14 items-center gap-2 border-b border-line bg-surface/95 px-3 backdrop-blur md:px-5">
      <IconButton label="Open menu" className="lg:hidden" onClick={onOpenMenu}>
        <MenuIcon className="size-5" />
      </IconButton>
      <div className="min-w-0 flex-1">
        {/* On a phone the branch picker leaves no room for the title, which would shrink to one letter; each page's own
            heading already says where you are. */}
        <div className={canChooseBranch ? 'hidden sm:block' : undefined}>
          <Breadcrumbs />
        </div>
      </div>
      {can(['customers.view', 'appointments.view', 'billing.view']) && (
        <button type="button" onClick={onSearch} className="hidden h-9 w-64 items-center gap-2 rounded-lg border border-line bg-surface-2 px-3 text-sm text-muted hover:border-line-strong md:flex">
          <Search className="size-4" />
          <span className="flex-1 text-left">Find a {lc(w.client)}…</span>
          <kbd className="rounded border border-line px-1.5 text-[11px]">/</kbd>
        </button>
      )}
      <IconButton label="Search" className="md:hidden" onClick={onSearch}>
        <Search className="size-5" />
      </IconButton>
      {can('appointments.create') && (
        <Button size="sm" className="hidden lg:inline-flex" icon={<CalendarPlus className="size-4" />} hotkey="N" onClick={() => quick.newAppointment()}>
          New appointment
        </Button>
      )}
      {(can('walkins.manage') && shown('walk_ins')) && (
        <Button size="sm" variant="outline" className="hidden xl:inline-flex" icon={<DoorOpen className="size-4" />} hotkey="W" onClick={() => quick.walkIn()}>
          Walk-in
        </Button>
      )}
      {newItems.some((i) => !i.hidden) && (
        <Menu label="New…" trigger={<IconButton label="New…" variant="soft"><Plus className="size-5" /></IconButton>} items={newItems} />
      )}
      {user.staffId && <NotificationBell />}
      <BranchSelector />
      <Menu
        label="Account"
        trigger={
          <button type="button" aria-label={`${initials(user.fullName)} account menu`} className="rounded-full">
            <Avatar name={user.fullName} />
          </button>
        }
        items={[
          { label: <span><span className="block font-medium">{user.fullName}</span><span className="block text-xs text-muted">{user.email ?? user.phone}</span></span>, onSelect: () => undefined, disabled: true },
          'separator',
          { label: theme === 'dark' ? 'Light mode' : 'Dark mode', icon: theme === 'dark' ? <Sun className="size-4" /> : <Moon className="size-4" />, onSelect: toggleTheme },
          { label: 'Keyboard shortcuts', icon: <Keyboard className="size-4" />, onSelect: onShortcuts },
          { label: 'Change password', icon: <KeyRound className="size-4" />, onSelect: () => navigate('/change-password') },
          { label: 'Account security', icon: <ShieldCheck className="size-4" />, onSelect: () => navigate('/security') },
          'separator',
          { label: 'Help & support', icon: <LifeBuoy className="size-4" />, onSelect: () => navigate('/support'), hidden: !can(['support.raise', 'support.manage']) },
          { label: 'Report a problem', icon: <Bug className="size-4" />, onSelect: () => navigate(`/support?new=1&from=${encodeURIComponent(pathname)}`), hidden: !can(['support.raise', 'support.manage']) },
          'separator',
          { label: 'Sign out', icon: <LogOut className="size-4" />, tone: 'danger', onSelect: () => void logout() },
        ]}
      />
    </header>
  );
}

function MobileBottomNav({ onMore }: { onMore: () => void }) {
  const can = useCan();
  const shown = useScreen();
  const quick = useQuickActions();
  const staffOnly = can('appointments.view_own') && !can('appointments.view');
  const item = 'flex min-h-14 flex-1 flex-col items-center justify-center gap-0.5 text-[11px] font-medium';
  // Team members work from their phone: their day, their bookings, their schedule and leave.
  if (staffOnly) {
    return (
      <nav aria-label="Quick navigation" className="no-print fixed inset-x-0 bottom-0 z-30 flex items-stretch border-t border-line bg-surface pb-[env(safe-area-inset-bottom)] lg:hidden">
        {shown('my_day') && (
          <NavLink to="/my-day" className={({ isActive }) => cn(item, isActive ? 'text-primary' : 'text-muted')}>
            <CalendarDays className="size-5" aria-hidden />
            My day
          </NavLink>
        )}
        {shown('my_appointments') && (
          <NavLink to="/my-appointments" className={({ isActive }) => cn(item, isActive ? 'text-primary' : 'text-muted')}>
            <CalendarCheck className="size-5" aria-hidden />
            Appointments
          </NavLink>
        )}
        {shown('my_schedule') && (
          <NavLink to="/my-schedule" className={({ isActive }) => cn(item, isActive ? 'text-primary' : 'text-muted')}>
            <CalendarRange className="size-5" aria-hidden />
            Schedule
          </NavLink>
        )}
        <button type="button" onClick={onMore} className={cn(item, 'text-muted')}>
          <MenuIcon className="size-5" aria-hidden />
          More
        </button>
      </nav>
    );
  }
  return (
    <nav aria-label="Quick navigation" className="no-print fixed inset-x-0 bottom-0 z-30 flex items-stretch border-t border-line bg-surface pb-[env(safe-area-inset-bottom)] lg:hidden">
      {shown('front_desk') && (
        <NavLink to="/desk" className={({ isActive }) => cn(item, isActive ? 'text-primary' : 'text-muted')}>
          <Store className="size-5" aria-hidden />
          Desk
        </NavLink>
      )}
      {shown('calendar') && (
        <NavLink to="/appointments/calendar" className={({ isActive }) => cn(item, isActive ? 'text-primary' : 'text-muted')}>
          <CalendarDays className="size-5" aria-hidden />
          Calendar
        </NavLink>
      )}
      {can('appointments.create') ? (
        <button type="button" onClick={() => quick.newAppointment()} className={cn(item, 'text-primary')} aria-label="New appointment">
          <span className="-mt-5 grid size-12 place-items-center rounded-full bg-primary text-primary-fg shadow-pop">
            <Plus className="size-6" />
          </span>
          New
        </button>
      ) : null}
      {shown('customers') && (
        <NavLink to="/customers" className={({ isActive }) => cn(item, isActive ? 'text-primary' : 'text-muted')}>
          <Users className="size-5" aria-hidden />
          Customers
        </NavLink>
      )}
      <button type="button" onClick={onMore} className={cn(item, 'text-muted')}>
        <MenuIcon className="size-5" aria-hidden />
        More
      </button>
    </nav>
  );
}

function OnboardingBanner() {
  const can = useCan();
  const w = useWording();
  const onGuide = useLocation().pathname === '/settings/setup';
  const [dismissed, setDismissed] = useState(() => readStored('session', 'onboarding-dismissed') === '1');
  const { data } = useQuery({
    queryKey: ['onboarding'],
    queryFn: () => api.get<{ completed: number; total: number; completedAt: string | null }>('/organization/onboarding'),
    enabled: can('settings.manage') && !dismissed,
    staleTime: 60_000,
  });
  // Not on the setup guide itself: "Continue setup" would lead to the page already open.
  if (!data || data.completedAt || dismissed || onGuide || data.completed >= data.total) return null;
  return (
    <div className="mb-4">
      <InlineNotice
        tone="info"
        title={`Finish setting up your ${lc(w.business)}: ${data.completed} of ${data.total} done`}
        action={
          <div className="flex gap-2">
            <ButtonLink to="/settings/setup" size="sm">Continue setup</ButtonLink>
            <button type="button" aria-label="Hide for now" className="grid size-8 place-items-center rounded-lg hover:bg-black/5" onClick={() => { writeStored('session', 'onboarding-dismissed', '1'); setDismissed(true); }}>
              <X className="size-4" />
            </button>
          </div>
        }
      >
        You can skip steps and come back to them later.
      </InlineNotice>
    </div>
  );
}

function Shell() {
  // The business's colour and browser tab icon, while someone works in it.
  useBusinessLook();
  const can = useCan();
  const shown = useScreen();
  const quick = useQuickActions();
  const navigate = useNavigate();
  const [menuOpen, setMenuOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [shortcuts, setShortcuts] = useState(false);

  useHotkeys({
    n: () => can('appointments.create') && quick.newAppointment(),
    w: () => (can('walkins.manage') && shown('walk_ins')) && quick.walkIn(),
    c: () => can('customers.view') && setSearchOpen(true),
    b: () => (can('billing.create') && shown('new_bill')) && navigate('/billing/new'),
    p: () => (can('payments.collect') && shown('collect_payment')) && navigate('/billing/collect'),
    '/': () => setSearchOpen(true),
    '?': () => setShortcuts(true),
  });

  return (
    <div className="min-h-dvh lg:flex">
      <TabTitle />
      <a href="#main" className="no-print sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-[70] focus:rounded-lg focus:bg-primary focus:px-4 focus:py-2 focus:text-primary-fg">
        Skip to main content
      </a>
      <Sidebar />
      <div className="flex min-w-0 flex-1 flex-col">
        <SupportBanner />
        <Topbar onOpenMenu={() => setMenuOpen(true)} onSearch={() => setSearchOpen(true)} onShortcuts={() => setShortcuts(true)} />
        <main id="main" tabIndex={-1} className="min-w-0 flex-1 px-3 py-4 pb-24 outline-none md:px-6 md:py-6 lg:pb-8">
          <PlanBanner />
          <OnboardingBanner />
          <Suspense fallback={<Spinner label="Loading…" />}>
            <ScreenGate />
          </Suspense>
        </main>
      </div>
      <MobileBottomNav onMore={() => setMenuOpen(true)} />
      <Dialog.Root open={menuOpen} onOpenChange={setMenuOpen}>
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-50 bg-black/45 lg:hidden" />
          <Dialog.Content aria-describedby={undefined} className="fixed inset-y-0 left-0 z-50 w-72 max-w-[85vw] bg-surface shadow-pop outline-none lg:hidden">
            <Dialog.Title className="sr-only">Menu</Dialog.Title>
            <SidebarContent onNavigate={() => setMenuOpen(false)} />
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
      <GlobalSearch open={searchOpen} onOpenChange={setSearchOpen} />
      <ShortcutsDialog open={shortcuts} onOpenChange={setShortcuts} />
    </div>
  );
}

/** A platform administrator inside a salon: say so on every screen, and offer the way back. */
function SupportBanner() {
  const user = useUser();
  const { exitSupport } = useAuth();
  const navigate = useNavigate();
  const [leaving, setLeaving] = useState(false);
  if (!user.support) return null;
  const leave = async () => {
    setLeaving(true);
    await exitSupport();
    navigate('/platform');
  };
  return (
    <div role="status" className="no-print flex flex-wrap items-center justify-between gap-2 bg-warning-soft px-3 py-2 text-sm text-warning md:px-5">
      <p><strong className="font-semibold">Support mode: {user.support.organizationName}.</strong> You can see and change everything here; each action is recorded in the salon’s activity log.</p>
      <Button size="sm" variant="outline" loading={leaving} onClick={() => void leave()}>Back to platform</Button>
    </div>
  );
}

export function AppShell() {
  const user = useUser();
  // Platform administrators have no salon, and anyone who still has to set up two-step sign-in can reach nothing but that
  // screen: both get the plain shell without branch/quick-action context.
  // In support mode a platform administrator works in the salon's own screens.
  if ((user.isPlatformAdmin && !user.support) || user.twoFactor.setupRequired) {
    return (
      <BranchProvider>
        <QuickActionsProvider>
          <PlatformShell />
        </QuickActionsProvider>
      </BranchProvider>
    );
  }
  return (
    <BranchProvider>
      <QuickActionsProvider>
        <Shell />
      </QuickActionsProvider>
    </BranchProvider>
  );
}

function PlatformShell() {
  const { logout } = useAuth();
  const user = useUser();
  return (
    <div className="min-h-dvh">
      <TabTitle />
      <header className="flex h-14 items-center justify-between gap-2 border-b border-line bg-surface px-4 md:px-6">
        <div className="flex items-center gap-4 lg:gap-6">
          <Link to={user.isPlatformAdmin ? '/platform' : '/security'} className="flex items-center gap-2">
            <BrandLockup />
            {user.isPlatformAdmin && <span className="hidden lg:inline-flex"><Badge tone="primary">Platform</Badge></span>}
          </Link>
          {user.isPlatformAdmin && (
            <nav aria-label="Platform" className="hidden items-center gap-1 sm:flex">
              <NavLink to="/platform" end className={({ isActive }) => cn('rounded-lg px-3 py-1.5 text-sm font-medium', isActive ? 'bg-primary-soft text-primary-soft-fg' : 'text-muted hover:text-fg')}>Dashboard</NavLink>
              <NavLink to="/platform/salons" className={({ isActive }) => cn('rounded-lg px-3 py-1.5 text-sm font-medium', isActive ? 'bg-primary-soft text-primary-soft-fg' : 'text-muted hover:text-fg')}>Salons</NavLink>
              <NavLink to="/platform/support" className={({ isActive }) => cn('flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm font-medium', isActive ? 'bg-primary-soft text-primary-soft-fg' : 'text-muted hover:text-fg')}>Support<PlatformSupportBadge /></NavLink>
              <NavLink to="/platform/screens" className={({ isActive }) => cn('rounded-lg px-3 py-1.5 text-sm font-medium', isActive ? 'bg-primary-soft text-primary-soft-fg' : 'text-muted hover:text-fg')}>Screens</NavLink>
            </nav>
          )}
        </div>
        {/* The name keeps its full width; below a laptop's width these become icons instead. */}
        <div className="flex shrink-0 items-center gap-1 text-sm text-muted lg:gap-3">
          {user.isPlatformAdmin && (
            <Link to="/security" title="Account security" className="grid size-9 place-items-center rounded-lg font-medium text-primary hover:bg-surface-2 lg:block lg:size-auto lg:hover:bg-transparent lg:hover:underline">
              <ShieldCheck className="size-5 lg:hidden" aria-hidden />
              <span className="sr-only lg:not-sr-only">Account security</span>
            </Link>
          )}
          <span className="hidden whitespace-nowrap lg:inline">{user.fullName}</span>
          <Button variant="outline" size="sm" className="hidden lg:inline-flex" icon={<LogOut className="size-4" />} onClick={() => void logout()}>
            Sign out
          </Button>
          <IconButton label="Sign out" className="lg:hidden" onClick={() => void logout()}><LogOut className="size-5" /></IconButton>
        </div>
      </header>
      {user.isPlatformAdmin && (
        <nav aria-label="Platform sections" className="flex gap-1 overflow-x-auto border-b border-line bg-surface px-4 py-2 sm:hidden">
          <NavLink to="/platform" end className={({ isActive }) => cn('rounded-lg px-3 py-1.5 text-sm font-medium', isActive ? 'bg-primary-soft text-primary-soft-fg' : 'text-muted')}>Dashboard</NavLink>
          <NavLink to="/platform/salons" className={({ isActive }) => cn('rounded-lg px-3 py-1.5 text-sm font-medium', isActive ? 'bg-primary-soft text-primary-soft-fg' : 'text-muted')}>Salons</NavLink>
          <NavLink to="/platform/support" className={({ isActive }) => cn('flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm font-medium', isActive ? 'bg-primary-soft text-primary-soft-fg' : 'text-muted')}>Support<PlatformSupportBadge /></NavLink>
          <NavLink to="/platform/screens" className={({ isActive }) => cn('rounded-lg px-3 py-1.5 text-sm font-medium', isActive ? 'bg-primary-soft text-primary-soft-fg' : 'text-muted')}>Screens</NavLink>
        </nav>
      )}
      <main className="mx-auto max-w-6xl px-4 py-6">
        <Suspense fallback={<Spinner />}>
          <Outlet />
        </Suspense>
      </main>
    </div>
  );
}

/**
 * Screens the platform hid from this role, and screens still in development (for everyone but a developer): the address
 * shows a short explanation instead of the page. The API refuses a screen's own endpoints too while it is in development.
 */
function ScreenGate() {
  const { pathname } = useLocation();
  const shown = useScreen();
  const releases = useReleases();
  const can = useCan();
  const featureOn = useFeature();
  const screen = screenForPath(pathname);
  if (!screen || shown(screen)) return <Outlet />;
  const first = visibleNav((p) => can(p), featureOn, shown)[0]?.items[0];
  const unreleased = !releases.available(screen);
  return (
    <div className="mx-auto max-w-md py-16 text-center">
      {unreleased ? (
        <>
          <span className="mx-auto mb-4 grid size-14 place-items-center rounded-full bg-surface-2 text-muted"><Hammer className="size-6" aria-hidden /></span>
          <h1 className="text-xl font-semibold">{SCREENS[screen].label} is not ready yet</h1>
          <p className="mt-2 text-muted">We are still finishing this part of {BRAND.full}. You will find it here as soon as it is released.</p>
        </>
      ) : (
        <>
          <h1 className="text-xl font-semibold">This screen is not available for your role</h1>
          <p className="mt-2 text-muted">{SCREENS[screen].label} is switched off for your role in this salon. Ask your salon owner if you need it.</p>
        </>
      )}
      {first && <div className="mt-6"><ButtonLink to={first.to}>Go to {first.label}</ButtonLink></div>}
    </div>
  );
}

/** The salon owner hears about the plan before it runs out, and after. */
function PlanBanner() {
  const user = useUser();
  const sub = user.organization?.subscription;
  const [dismissed, setDismissed] = useState(() => readStored('session', 'plan-banner') === sub?.endsAt);
  if (!sub || user.support || user.role?.key !== 'owner' || !needsAttention(sub.state)) return null;
  const ended = sub.state === 'trial_ended' || sub.state === 'paid_ended';
  if (dismissed && !ended) return null;
  const tz = user.organization?.timezone ?? 'Asia/Kolkata';
  const on = sub.endsAt ? fmtDay(sub.endsAt, tz, true) : '';
  const left = sub.daysLeft === 0 ? 'today' : `in ${sub.daysLeft} ${sub.daysLeft === 1 ? 'day' : 'days'}`;
  const text = {
    trial_ending: [`Your free trial ends ${left} (${on}).`, `To keep using ${BRAND.full}, ask our support team to move you to the paid plan.`],
    trial_ended: [`Your free trial ended on ${on}.`, `To keep using ${BRAND.full}, ask our support team to move you to the paid plan.`],
    paid_ending: [`Your ${BRAND.full} plan is due for renewal ${left} (${on}).`, 'Contact our support team to renew.'],
    paid_ended: [`Your ${BRAND.full} plan ended on ${on}.`, 'Contact our support team to renew it.'],
  }[sub.state as 'trial_ending' | 'trial_ended' | 'paid_ending' | 'paid_ended'];
  const dismiss = () => {
    writeStored('session', 'plan-banner', sub.endsAt ?? ''); // if storage is unavailable it just shows again next time
    setDismissed(true);
  };
  return (
    <div className="no-print mb-4">
      <InlineNotice tone={ended ? 'danger' : 'warning'} title={text[0]} action={!ended ? <button type="button" onClick={dismiss} className="text-sm font-medium underline">Hide for now</button> : undefined}>
        {text[1]}
      </InlineNotice>
    </div>
  );
}

/** Tickets waiting for the AMS team, next to "Support" in the platform header. */
function PlatformSupportBadge() {
  const q = useQuery({ queryKey: ['platform', 'support', 'summary'], queryFn: () => api.get<{ needsReply: number; open: number; urgent: number }>('/platform/support/summary'), refetchInterval: 60_000 });
  const n = q.data?.needsReply ?? 0;
  if (!n) return null;
  return <span className={cn('rounded-full px-1.5 py-0.5 text-[11px] font-semibold leading-none', q.data?.urgent ? 'bg-danger text-white' : 'bg-primary text-primary-fg')} aria-label={`${n} waiting for a reply`}>{n}</span>;
}
