// The screens of a salon's app, for the platform to show or hide per salon and per role. Hiding a screen takes it out of
// the menu and blocks its address for that role; what the role is allowed to do (its permissions) is unchanged, so a
// hidden screen is about what people see, not a security boundary. Whole features (FEATURES) are switched off with
// their permissions, for everyone in the salon.

interface ScreenDef {
  label: string;
  group: string;
  /** Route prefixes this screen covers (the most specific prefix wins). */
  paths: readonly string[];
}

export const SCREENS = {
  dashboard: { label: 'Dashboard', group: 'Home', paths: ['/dashboard'] },
  branch_dashboard: { label: 'Branch dashboard', group: 'Home', paths: ['/today'] },
  front_desk: { label: 'Front desk', group: 'Home', paths: ['/desk'] },
  my_day: { label: 'My day', group: 'Team member’s own', paths: ['/my-day'] },
  my_appointments: { label: 'My appointments', group: 'Team member’s own', paths: ['/my-appointments'] },
  my_schedule: { label: 'My schedule & leave', group: 'Team member’s own', paths: ['/my-schedule'] },
  calendar: { label: 'Calendar', group: 'Appointments', paths: ['/appointments/calendar'] },
  appointments: { label: 'Appointment list', group: 'Appointments', paths: ['/appointments'] },
  walk_ins: { label: 'Walk-ins', group: 'Appointments', paths: ['/walk-ins'] },
  customers: { label: 'Customer list and profiles', group: 'Customers', paths: ['/customers'] },
  customer_groups: { label: 'Customer groups', group: 'Customers', paths: ['/customers/segments'] },
  services: { label: 'Services', group: 'Services', paths: ['/services'] },
  categories: { label: 'Categories', group: 'Services', paths: ['/services/categories'] },
  expertise: { label: 'Expertise', group: 'Services', paths: ['/services/expertise'] },
  stations: { label: 'Chairs & stations', group: 'Services', paths: ['/services/stations'] },
  packages: { label: 'Packages & combos', group: 'Services', paths: ['/services/packages'] },
  memberships: { label: 'Memberships', group: 'Services', paths: ['/services/memberships'] },
  offers: { label: 'Offers', group: 'Services', paths: ['/services/offers'] },
  team: { label: 'Team members', group: 'Team', paths: ['/staff'] },
  schedules: { label: 'Schedules & leave', group: 'Team', paths: ['/staff/schedule'] },
  attendance: { label: 'Attendance', group: 'Team', paths: ['/staff/attendance'] },
  assign_services: { label: 'Assign services', group: 'Team', paths: ['/staff/mapping'] },
  new_bill: { label: 'New bill', group: 'Billing', paths: ['/billing/new'] },
  bills: { label: 'Bills', group: 'Billing', paths: ['/billing/bills'] },
  collect_payment: { label: 'Collect payment', group: 'Billing', paths: ['/billing/collect'] },
  pending_payments: { label: 'Pending payments', group: 'Billing', paths: ['/billing/pending'] },
  payments: { label: 'Payments received', group: 'Billing', paths: ['/billing/payments'] },
  ledger: { label: 'Customer ledger', group: 'Billing', paths: ['/billing/ledger'] },
  reports: { label: 'Reports', group: 'Reports', paths: ['/reports'] },
  templates: { label: 'Message templates', group: 'Messages', paths: ['/notifications/templates'] },
  automations: { label: 'Automations', group: 'Messages', paths: ['/notifications/automations'] },
  campaigns: { label: 'Campaigns', group: 'Messages', paths: ['/notifications/campaigns'] },
  delivery_log: { label: 'Delivery log', group: 'Messages', paths: ['/notifications/logs'] },
  branches: { label: 'Branches', group: 'Salon', paths: ['/branches'] },
  users: { label: 'Users & roles', group: 'Salon', paths: ['/users'] },
  activity: { label: 'Activity log', group: 'Salon', paths: ['/activity'] },
  settings: { label: 'Settings and setup guide', group: 'Salon', paths: ['/settings'] },
  support: { label: 'Help & support', group: 'Salon', paths: ['/support'] },
} as const satisfies Record<string, ScreenDef>;

export type ScreenKey = keyof typeof SCREENS;
export const SCREEN_KEYS = Object.keys(SCREENS) as ScreenKey[];

export function isScreenKey(value: string): value is ScreenKey {
  return Object.prototype.hasOwnProperty.call(SCREENS, value);
}

/** The screen an address belongs to (the most specific match), or null for addresses no screen covers. */
export function screenForPath(pathname: string): ScreenKey | null {
  let best: { key: ScreenKey; length: number } | null = null;
  for (const key of SCREEN_KEYS) {
    for (const p of SCREENS[key].paths) {
      if ((pathname === p || pathname.startsWith(`${p}/`)) && (!best || p.length > best.length)) best = { key, length: p.length };
    }
  }
  return best?.key ?? null;
}
