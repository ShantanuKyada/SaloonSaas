import { lc, type FeatureKey, type Permission } from '@salon/shared';
import { createBrowserRouter, type RouteObject } from 'react-router';
import { AppShell } from '@/components/layout/AppShell';
import { Forbidden, HomeRedirect, NotFound, RequireAuth, RequirePermission, RequirePlatformAdmin } from './guards';
import type { Crumb } from '@/lib/wording';
import { RouteError } from './RouteError';

// Every screen is its own chunk, loaded when first visited, so the front desk opens fast on a modest phone.
// `lazy` modules export a `Component`. `handle.crumb` feeds the breadcrumb in the top bar: a label, or the label in the
// business's own words (see INDUSTRY_PRESETS).

const page = (load: () => Promise<{ Component: React.ComponentType }>, crumb?: Crumb): RouteObject => ({ lazy: load, handle: crumb ? { crumb } : undefined });
const guarded = (any: Permission[], children: RouteObject[], crumb?: Crumb, path?: string, feature?: FeatureKey): RouteObject => ({ path, handle: crumb ? { crumb } : undefined, element: <RequirePermission any={any} feature={feature} />, children });

const routes: RouteObject[] = [
  { path: '/login', lazy: () => import('@/features/auth/LoginPage'), errorElement: <RouteError /> },
  // Public online booking (no sign-in)
  { path: '/book/manage/:token', lazy: () => import('@/features/public/ManageBookingPage'), errorElement: <RouteError /> },
  { path: '/book/:code', lazy: () => import('@/features/public/PublicBookingPage'), errorElement: <RouteError /> },
  {
    element: <RequireAuth />,
    errorElement: <RouteError />,
    children: [
      {
        element: <AppShell />,
        errorElement: <RouteError />,
        children: [
          { index: true, element: <HomeRedirect /> },
          { path: 'change-password', ...page(() => import('@/features/auth/ChangePasswordPage'), 'Change password') },
          { path: 'security', ...page(() => import('@/features/auth/SecurityPage'), 'Account security') },
          { path: 'forbidden', element: <Forbidden /> },

          // Dashboards and the front desk
          guarded(['dashboard.business'], [{ path: 'dashboard', ...page(() => import('@/features/dashboards/OwnerDashboardPage'), 'Dashboard') }]),
          guarded(['dashboard.branch'], [{ path: 'today', ...page(() => import('@/features/dashboards/TodayPage'), (w) => `${w.location} dashboard`) }]),
          guarded(['appointments.view_own'], [
            { path: 'my-day', ...page(() => import('@/features/dashboards/MyDayPage'), 'My day') },
            { path: 'my-appointments', ...page(() => import('@/features/me/MyAppointmentsPage'), 'My appointments') },
            { path: 'my-schedule', ...page(() => import('@/features/me/MySchedulePage'), 'My schedule & leave') },
          ], undefined, undefined, 'staff_app'),
          guarded(['appointments.create', 'walkins.manage', 'billing.create'], [{ path: 'desk', ...page(() => import('@/features/desk/FrontDeskPage'), 'Front desk') }]),

          // Appointments
          guarded(['appointments.view'], [
            { path: 'appointments/calendar', ...page(() => import('@/features/appointments/CalendarPage'), 'Calendar') },
            { path: 'appointments', ...page(() => import('@/features/appointments/AppointmentListPage'), 'Appointments') },
            { path: 'appointments/:id', ...page(() => import('@/features/appointments/AppointmentListPage'), 'Appointments') },
          ]),
          guarded(['walkins.manage', 'appointments.view'], [{ path: 'walk-ins', ...page(() => import('@/features/walkins/WalkInsPage'), 'Walk-ins') }], undefined, undefined, 'walk_ins'),

          // Customers
          guarded(['customers.view'], [
            { path: 'customers', ...page(() => import('@/features/customers/CustomersPage'), (w) => w.clients) },
            { path: 'customers/segments', ...page(() => import('@/features/customers/SegmentsPage'), (w) => `${w.client} groups`) },
            { path: 'customers/:id', ...page(() => import('@/features/customers/Customer360Page'), (w) => w.client) },
          ]),

          // Services
          guarded(['services.view'], [{ path: 'services', ...page(() => import('@/features/services/ServicesPage'), (w) => w.services) }]),
          guarded(['services.manage'], [
            { path: 'services/categories', ...page(() => import('@/features/services/CategoriesPage'), 'Categories') },
            { path: 'services/expertise', ...page(() => import('@/features/services/ExpertisePage'), (w) => w.skills) },
            { path: 'services/stations', ...page(() => import('@/features/services/StationsPage'), (w) => w.resources) },
          ]),
          guarded(['packages.manage'], [{ path: 'services/packages', ...page(() => import('@/features/services/PackagesPage'), 'Packages and combos') }]),
          guarded(['packages.manage'], [{ path: 'services/memberships', ...page(() => import('@/features/services/MembershipsPage'), 'Memberships') }], undefined, undefined, 'memberships'),
          guarded(['offers.manage'], [{ path: 'services/offers', ...page(() => import('@/features/services/OffersPage'), 'Offers') }]),

          // Team
          guarded(['staff.view'], [
            { path: 'staff', ...page(() => import('@/features/staff/StaffListPage'), (w) => w.team) },
            { path: 'staff/schedule', ...page(() => import('@/features/staff/StaffSchedulePage'), 'Schedules and leave') },
            { path: 'staff/:id', ...page(() => import('@/features/staff/StaffProfilePage'), (w) => w.provider) },
          ]),
          guarded(['staff.manage'], [{ path: 'staff/mapping', ...page(() => import('@/features/staff/StaffMappingPage'), (w) => `Assign ${lc(w.services)}`) }]),
          guarded(['attendance.view', 'attendance.manage'], [{ path: 'staff/attendance', ...page(() => import('@/features/staff/AttendancePage'), 'Attendance') }]),

          // Billing
          guarded(['billing.create'], [{ path: 'billing/new', ...page(() => import('@/features/billing/NewBillPage'), 'New bill') }]),
          guarded(['billing.view'], [
            { path: 'billing/bills', ...page(() => import('@/features/billing/BillsPage'), 'Bills') },
            { path: 'billing/bills/:id', ...page(() => import('@/features/billing/BillDetailPage'), 'Bill') },
          ]),
          guarded(['payments.collect'], [{ path: 'billing/collect', ...page(() => import('@/features/billing/CollectPaymentPage'), 'Collect payment') }]),
          guarded(['ledger.view', 'reports.financial'], [{ path: 'billing/pending', ...page(() => import('@/features/billing/PendingPaymentsPage'), 'Pending payments') }]),
          guarded(['billing.view', 'payments.collect'], [
            { path: 'billing/payments', lazy: async () => ({ Component: (await import('@/features/billing/BillsPage')).PaymentsComponent }), handle: { crumb: 'Payments received' } },
            { path: 'billing/payments/:id', ...page(() => import('@/features/billing/PaymentDetailPage'), 'Payment') },
          ]),
          guarded(['ledger.view'], [{ path: 'billing/ledger', ...page(() => import('@/features/billing/LedgerPage'), (w) => `${w.client} ledger`) }]),

          // Reports
          guarded(['reports.operations', 'reports.financial', 'reports.staff', 'attendance.view', 'ledger.view'], [
            { path: 'reports', ...page(() => import('@/features/reports/ReportsPage'), 'Reports') },
            { path: 'reports/:key', ...page(() => import('@/features/reports/ReportViewerPage'), 'Report') },
          ], undefined, undefined, 'reports'),

          // Messages
          guarded(['notifications.view', 'notifications.manage'], [
            { path: 'notifications/automations', ...page(() => import('@/features/notifications/AutomationsPage'), 'Automations') },
            { path: 'notifications/templates', ...page(() => import('@/features/notifications/TemplatesPage'), 'Message templates') },
            { path: 'notifications/logs', ...page(() => import('@/features/notifications/DeliveryLogPage'), 'Delivery') },
          ]),
          guarded(['campaigns.manage', 'notifications.view'], [{ path: 'notifications/campaigns', ...page(() => import('@/features/notifications/CampaignsPage'), 'Campaigns') }]),

          // Salon administration
          guarded(['branches.manage'], [{ path: 'branches', ...page(() => import('@/features/admin/BranchesPage'), (w) => w.locations) }]),
          guarded(['users.manage', 'roles.manage'], [{ path: 'users', ...page(() => import('@/features/admin/UsersPage'), 'Users and roles') }]),
          guarded(['audit.view'], [{ path: 'activity', ...page(() => import('@/features/admin/ActivityLogPage'), 'Activity log') }]),
          guarded(['settings.manage', 'integrations.manage'], [{ path: 'settings', ...page(() => import('@/features/admin/SettingsPage'), 'Settings') }]),
          guarded(['settings.manage'], [{ path: 'settings/setup', ...page(() => import('@/features/admin/SetupGuidePage'), 'Setup guide') }]),
          guarded(['support.raise', 'support.manage'], [
            { path: 'support', ...page(() => import('@/features/support/SupportPage'), 'Help & support') },
            { path: 'support/:id', ...page(() => import('@/features/support/SupportTicketPage'), 'Ticket') },
          ]),

          // Platform operator
          {
            element: <RequirePlatformAdmin />,
            children: [
              { path: 'platform', ...page(() => import('@/features/platform/PlatformDashboardPage'), 'Platform') },
              { path: 'platform/salons', ...page(() => import('@/features/platform/SalonsPage'), 'Salons') },
              { path: 'platform/salons/new', ...page(() => import('@/features/platform/NewBusinessPage'), 'Add a business') },
              { path: 'platform/salons/:id', ...page(() => import('@/features/platform/SalonDetailPage'), 'Salon') },
              { path: 'platform/support', ...page(() => import('@/features/platform/SupportInboxPage'), 'Support') },
              { path: 'platform/support/:id', ...page(() => import('@/features/platform/PlatformTicketPage'), 'Ticket') },
              { path: 'platform/screens', ...page(() => import('@/features/platform/ScreenReleasesPage'), 'Screen releases') },
            ],
          },

          { path: '*', element: <NotFound /> },
        ],
      },
    ],
  },
  { path: '*', element: <NotFound /> },
];

export const router = createBrowserRouter(routes);
