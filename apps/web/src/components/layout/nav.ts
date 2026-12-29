import { lc, wordingFor, type FeatureKey, type Permission, type ScreenKey, type Wording } from '@salon/shared';
import { BarChart3, Bell, Building2, CalendarCheck, CalendarDays, CalendarRange, DoorOpen, LayoutDashboard, LifeBuoy, ListChecks, Receipt, Scissors, Settings, ShieldCheck, Sparkles, Store, UserCog, Users, Wallet, type LucideIcon } from 'lucide-react';

// Sidebar structure from the product brief, in the business's own words (see INDUSTRY_PRESETS). An item shows when the user has ANY of
// its permissions; the API enforces the same permissions, so hiding is only about keeping screens uncluttered.

export interface NavItem {
  label: string;
  to: string;
  icon?: LucideIcon;
  /** Needs any of these. */
  any?: Permission[];
  /** Needs none of these (e.g. the staff-only home). */
  unless?: Permission[];
  /** Only while this feature is switched on for the salon. */
  feature?: FeatureKey;
  /** The screen it opens: hidden when the platform hides that screen from the user's role. */
  screen: ScreenKey;
  end?: boolean;
}
export interface NavGroup {
  label?: string;
  icon?: LucideIcon;
  items: NavItem[];
}

export function buildNav(w: Wording): NavGroup[] {
  return [
  {
    items: [
      { label: 'Dashboard', to: '/dashboard', screen: 'dashboard', icon: LayoutDashboard, any: ['dashboard.business'] },
      { label: `${w.location} dashboard`, to: '/today', screen: 'branch_dashboard', icon: LayoutDashboard, any: ['dashboard.branch'], unless: ['dashboard.business'] },
      { label: 'Front desk', to: '/desk', screen: 'front_desk', icon: Store, any: ['appointments.create', 'walkins.manage', 'billing.create'] },
      { label: 'My day', to: '/my-day', screen: 'my_day', icon: CalendarDays, any: ['appointments.view_own'], unless: ['appointments.view'] },
      { label: 'My appointments', to: '/my-appointments', screen: 'my_appointments', icon: CalendarCheck, any: ['appointments.view_own'], unless: ['appointments.view'] },
      { label: 'My schedule & leave', to: '/my-schedule', screen: 'my_schedule', icon: CalendarRange, any: ['appointments.view_own'], unless: ['appointments.view'] },
    ],
  },
  {
    label: 'Appointments',
    icon: CalendarDays,
    items: [
      { label: 'Calendar', to: '/appointments/calendar', screen: 'calendar', any: ['appointments.view'] },
      { label: 'Appointment list', to: '/appointments', screen: 'appointments', any: ['appointments.view'], end: true },
      { label: 'Walk-ins', to: '/walk-ins', screen: 'walk_ins', icon: DoorOpen, any: ['walkins.manage', 'appointments.view'], feature: 'walk_ins' },
    ],
  },
  {
    label: w.clients,
    icon: Users,
    items: [
      { label: `${w.client} list`, to: '/customers', screen: 'customers', any: ['customers.view'], end: true },
      { label: `${w.client} groups`, to: '/customers/segments', screen: 'customer_groups', any: ['customers.view'] },
    ],
  },
  {
    label: w.services,
    icon: Scissors,
    items: [
      { label: w.services, to: '/services', screen: 'services', any: ['services.view'], end: true },
      { label: 'Categories', to: '/services/categories', screen: 'categories', any: ['services.manage'] },
      { label: w.skills, to: '/services/expertise', screen: 'expertise', any: ['services.manage'] },
      { label: w.resources, to: '/services/stations', screen: 'stations', any: ['services.manage'] },
      { label: 'Packages & combos', to: '/services/packages', screen: 'packages', any: ['packages.manage'] },
      { label: 'Memberships', to: '/services/memberships', screen: 'memberships', any: ['packages.manage'], feature: 'memberships' },
      { label: 'Offers', to: '/services/offers', screen: 'offers', any: ['offers.manage'] },
    ],
  },
  {
    label: w.team,
    icon: UserCog,
    items: [
      { label: w.providers, to: '/staff', screen: 'team', any: ['staff.view'], end: true },
      { label: 'Schedules & leave', to: '/staff/schedule', screen: 'schedules', any: ['staff.view'] },
      { label: 'Attendance', to: '/staff/attendance', screen: 'attendance', any: ['attendance.view'] },
      { label: `Assign ${lc(w.services)}`, to: '/staff/mapping', screen: 'assign_services', any: ['staff.manage'] },
    ],
  },
  {
    label: 'Billing',
    icon: Receipt,
    items: [
      { label: 'New bill', to: '/billing/new', screen: 'new_bill', icon: Sparkles, any: ['billing.create'] },
      { label: 'Bills', to: '/billing/bills', screen: 'bills', any: ['billing.view'] },
      { label: 'Collect payment', to: '/billing/collect', screen: 'collect_payment', icon: Wallet, any: ['payments.collect'] },
      { label: 'Pending payments', to: '/billing/pending', screen: 'pending_payments', any: ['ledger.view', 'reports.financial'] },
      { label: 'Payments received', to: '/billing/payments', screen: 'payments', any: ['billing.view', 'payments.collect'] },
      { label: `${w.client} ledger`, to: '/billing/ledger', screen: 'ledger', any: ['ledger.view'] },
    ],
  },
  {
    items: [{ label: 'Reports', to: '/reports', screen: 'reports', icon: BarChart3, any: ['reports.operations', 'reports.financial', 'reports.staff', 'attendance.view'], feature: 'reports' }],
  },
  {
    label: 'Messages',
    icon: Bell,
    items: [
      { label: 'Automations', to: '/notifications/automations', screen: 'automations', any: ['notifications.view', 'notifications.manage'] },
      { label: 'Message templates', to: '/notifications/templates', screen: 'templates', any: ['notifications.view', 'notifications.manage'] },
      { label: 'Campaigns', to: '/notifications/campaigns', screen: 'campaigns', any: ['campaigns.manage'] },
      { label: 'Delivery log', to: '/notifications/logs', screen: 'delivery_log', any: ['notifications.view'] },
    ],
  },
  {
    label: w.business,
    icon: Building2,
    items: [
      { label: w.locations, to: '/branches', screen: 'branches', icon: Building2, any: ['branches.manage'] },
      { label: 'Users & roles', to: '/users', screen: 'users', icon: ShieldCheck, any: ['users.manage', 'roles.manage'] },
      { label: 'Activity log', to: '/activity', screen: 'activity', icon: ListChecks, any: ['audit.view'] },
      { label: 'Settings', to: '/settings', screen: 'settings', icon: Settings, any: ['settings.manage', 'integrations.manage'] },
      { label: 'Help & support', to: '/support', screen: 'support', icon: LifeBuoy, any: ['support.raise', 'support.manage'] },
    ],
  },
  ];
}

/** The menu in the default (Salon) words, for screens outside any one business such as the platform's screen grid. */
export const NAV: NavGroup[] = buildNav(wordingFor(null));

export function visibleNav(
  can: (p: Permission[]) => boolean,
  featureOn: (f: FeatureKey) => boolean = () => true,
  screenOn: (s: ScreenKey) => boolean = () => true,
  w: Wording = wordingFor(null),
): NavGroup[] {
  return buildNav(w).map((g) => ({
    ...g,
    items: g.items.filter((i) => (!i.any || can(i.any)) && (!i.unless || !can(i.unless)) && (!i.feature || featureOn(i.feature)) && screenOn(i.screen)),
  })).filter((g) => g.items.length > 0);
}
