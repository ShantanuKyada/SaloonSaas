// Every screen of the salon app that can be released separately. The developer (the platform administrator) decides, per
// screen, whether it is `live` (everyone whose role allows it sees it) or still `development` (only developers see it).
// Screens a salon uses every day are `live` by default; a screen added later should start as `development` until it has
// been tested and is ready to deliver.

export const SCREEN_STATUSES = ['development', 'live'] as const;
export type ScreenStatus = (typeof SCREEN_STATUSES)[number];

export interface ScreenDef {
  key: string;
  label: string;
  group: string;
  /** What the screen is for, in the words shown on the release screen. */
  description: string;
  /** Status when the developer has not chosen one. */
  defaultStatus: ScreenStatus;
  /**
   * API base paths that belong to this screen alone. While the screen is in development the API refuses them for everyone
   * except developers, so hiding the screen is not only cosmetic. Left empty wherever another screen calls the same
   * endpoints (walk-ins, packages, reports and segments are used by the quick walk-in button, New bill, the dashboards
   * and Campaigns), because blocking those would break screens that are live.
   */
  api?: readonly string[];
}

const live = 'live' as const;
// A screen added after the first release starts here, hidden from everyone but developers, until it is released.
const development = 'development' as const;

export const SCREENS = [
  { key: 'dashboard', label: 'Business dashboard', group: 'Home', description: 'Owner dashboard across all branches.', defaultStatus: live },
  { key: 'today', label: 'Today at the salon', group: 'Home', description: 'Branch manager home for the day.', defaultStatus: live },
  { key: 'my-day', label: 'My day', group: 'Home', description: 'Stylist home with their own appointments.', defaultStatus: live },
  { key: 'front-desk', label: 'Front desk', group: 'Home', description: 'Receptionist home: book, walk-in, bill.', defaultStatus: live },

  { key: 'calendar', label: 'Calendar', group: 'Appointments', description: 'Day, week and team calendar with drag and drop.', defaultStatus: live },
  { key: 'appointments', label: 'Appointment list', group: 'Appointments', description: 'Search and manage appointments.', defaultStatus: live },
  { key: 'walk-ins', label: 'Walk-ins', group: 'Appointments', description: 'Walk-in queue and assignment board.', defaultStatus: live },

  { key: 'customers', label: 'Customer list', group: 'Customers', description: 'Customer records and the customer 360 view.', defaultStatus: live },
  { key: 'customer-groups', label: 'Customer groups', group: 'Customers', description: 'Segments of customers for campaigns.', defaultStatus: live },

  { key: 'services', label: 'Services', group: 'Services', description: 'Service menu with prices and times.', defaultStatus: live },
  { key: 'service-categories', label: 'Categories', group: 'Services', description: 'Service categories.', defaultStatus: live },
  { key: 'expertise', label: 'Expertise', group: 'Services', description: 'Skills a service can require.', defaultStatus: live },
  { key: 'packages', label: 'Packages & combos', group: 'Services', description: 'Prepaid packages and combos.', defaultStatus: live },
  { key: 'offers', label: 'Offers', group: 'Services', description: 'Discount offers.', defaultStatus: live, api: ['/offers'] },

  { key: 'team', label: 'Team members', group: 'Team', description: 'Team list and profiles.', defaultStatus: live },
  { key: 'staff-schedule', label: 'Schedules & leave', group: 'Team', description: 'Working hours, leave and blocked time.', defaultStatus: live },
  { key: 'attendance', label: 'Attendance', group: 'Team', description: 'Attendance and corrections.', defaultStatus: live },
  { key: 'assign-services', label: 'Assign services', group: 'Team', description: 'Who can do which service.', defaultStatus: live },

  { key: 'new-bill', label: 'New bill', group: 'Billing', description: 'Create a bill.', defaultStatus: live },
  { key: 'bills', label: 'Bills', group: 'Billing', description: 'List and details of bills.', defaultStatus: live },
  { key: 'collect-payment', label: 'Collect payment', group: 'Billing', description: 'Take a payment against pending bills.', defaultStatus: live },
  { key: 'pending-payments', label: 'Pending payments', group: 'Billing', description: 'Outstanding balances and ageing.', defaultStatus: live },
  { key: 'payments-received', label: 'Payments received', group: 'Billing', description: 'Payments list and receipts.', defaultStatus: live },
  { key: 'customer-ledger', label: 'Customer ledger', group: 'Billing', description: 'Ledger of one customer.', defaultStatus: live },

  { key: 'reports', label: 'Reports', group: 'Reports', description: 'Reports with CSV download.', defaultStatus: live },

  { key: 'message-templates', label: 'Message templates', group: 'Messages', description: 'WhatsApp, email and SMS wording.', defaultStatus: live, api: ['/notification-templates'] },
  { key: 'automations', label: 'Automations', group: 'Messages', description: 'Switch the automatic WhatsApp, email and SMS messages on or off, and test each one.', defaultStatus: development, api: ['/notification-automations'] },
  { key: 'campaigns', label: 'Campaigns', group: 'Messages', description: 'Offers sent to customer groups.', defaultStatus: live, api: ['/campaigns'] },
  { key: 'delivery-log', label: 'Delivery log', group: 'Messages', description: 'Sent messages and failures.', defaultStatus: live },

  { key: 'branches', label: 'Branches', group: 'Salon', description: 'Branches, hours and holidays.', defaultStatus: live },
  { key: 'users-roles', label: 'Users & roles', group: 'Salon', description: 'Logins, roles and permissions.', defaultStatus: live },
  { key: 'activity-log', label: 'Activity log', group: 'Salon', description: 'Who changed what and when.', defaultStatus: live, api: ['/audit'] },
  { key: 'settings', label: 'Settings', group: 'Salon', description: 'Salon settings and connections.', defaultStatus: live },
  { key: 'setup-guide', label: 'Setup guide', group: 'Salon', description: 'Guided first-time set-up.', defaultStatus: live },
] as const satisfies readonly ScreenDef[];

export type ScreenKey = (typeof SCREENS)[number]['key'];
export const SCREEN_KEYS = SCREENS.map((s) => s.key) as readonly ScreenKey[];

const byKey = new Map<string, ScreenDef>(SCREENS.map((s) => [s.key, s]));
export const isScreenKey = (value: string): value is ScreenKey => byKey.has(value);
export const screenDef = (key: string): ScreenDef | undefined => byKey.get(key);

/** The screen that owns an API base path (such as "/walkins"), or null when the endpoints are shared. */
export function screenForApiBase(base: string): ScreenKey | null {
  for (const screen of SCREENS) {
    if ((screen as ScreenDef).api?.some((prefix) => base === prefix || base.startsWith(`${prefix}/`))) return screen.key;
  }
  return null;
}

/** One screen as the release screen shows it. */
export interface ScreenRelease {
  key: ScreenKey;
  label: string;
  group: string;
  description: string;
  status: ScreenStatus;
  defaultStatus: ScreenStatus;
  /** True when the API also refuses this screen's endpoints to non-developers while it is in development. */
  apiEnforced: boolean;
  note: string | null;
  updatedAt: string | null;
  updatedByName: string | null;
}
