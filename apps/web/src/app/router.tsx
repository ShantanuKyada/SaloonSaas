import type { Permission, ScreenKey } from '@salon/shared';
import { createBrowserRouter, type RouteObject } from 'react-router';
import { AppShell } from '@/components/layout/AppShell';
import { Forbidden, HomeRedirect, NotFound, RequireAuth, RequirePermission, RequirePlatformAdmin } from './guards';
import { RouteError } from './RouteError';

// Every screen is its own chunk, loaded when first visited, so the front desk opens fast on a modest phone.
// `lazy` modules export a `Component`. `handle.crumb` feeds the breadcrumb in the top bar; `handle.screen` names the
// releasable screen, so a screen still in development shows "not ready yet" to everyone except developers.

const page = (load: () => Promise<{ Component: React.ComponentType }>, crumb?: string, screen?: ScreenKey): RouteObject => ({ lazy: load, handle: crumb || screen ? { crumb, screen } : undefined });
const guarded = (any: Permission[], children: RouteObject[], crumb?: string, path?: string): RouteObject => ({ path, handle: crumb ? { crumb } : undefined, element: <RequirePermission any={any} />, children });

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
          guarded(['dashboard.business'], [{ path: 'dashboard', ...page(() => import('@/features/dashboards/OwnerDashboardPage'), 'Dashboard', 'dashboard') }]),
          guarded(['dashboard.branch'], [{ path: 'today', ...page(() => import('@/features/dashboards/TodayPage'), 'Today at the salon', 'today') }]),
          guarded(['appointments.view_own'], [{ path: 'my-day', ...page(() => import('@/features/dashboards/MyDayPage'), 'My day', 'my-day') }]),
          guarded(['appointments.create', 'walkins.manage', 'billing.create'], [{ path: 'desk', ...page(() => import('@/features/desk/FrontDeskPage'), 'Front desk', 'front-desk') }]),

          // Appointments
          guarded(['appointments.view'], [
            { path: 'appointments/calendar', ...page(() => import('@/features/appointments/CalendarPage'), 'Calendar', 'calendar') },
            { path: 'appointments', ...page(() => import('@/features/appointments/AppointmentListPage'), 'Appointments', 'appointments') },
            { path: 'appointments/:id', ...page(() => import('@/features/appointments/AppointmentListPage'), 'Appointments', 'appointments') },
          ]),
          guarded(['walkins.manage', 'appointments.view'], [{ path: 'walk-ins', ...page(() => import('@/features/walkins/WalkInsPage'), 'Walk-ins', 'walk-ins') }]),

          // Customers
          guarded(['customers.view'], [
            { path: 'customers', ...page(() => import('@/features/customers/CustomersPage'), 'Customers', 'customers') },
            { path: 'customers/segments', ...page(() => import('@/features/customers/SegmentsPage'), 'Customer groups', 'customer-groups') },
            { path: 'customers/:id', ...page(() => import('@/features/customers/Customer360Page'), 'Customer', 'customers') },
          ]),

          // Services
          guarded(['services.view'], [{ path: 'services', ...page(() => import('@/features/services/ServicesPage'), 'Services', 'services') }]),
          guarded(['services.manage'], [
            { path: 'services/categories', ...page(() => import('@/features/services/CategoriesPage'), 'Categories', 'service-categories') },
            { path: 'services/expertise', ...page(() => import('@/features/services/ExpertisePage'), 'Expertise', 'expertise') },
          ]),
          guarded(['packages.manage'], [{ path: 'services/packages', ...page(() => import('@/features/services/PackagesPage'), 'Packages and combos', 'packages') }]),
          guarded(['offers.manage'], [{ path: 'services/offers', ...page(() => import('@/features/services/OffersPage'), 'Offers', 'offers') }]),

          // Team
          guarded(['staff.view'], [
            { path: 'staff', ...page(() => import('@/features/staff/StaffListPage'), 'Team', 'team') },
            { path: 'staff/schedule', ...page(() => import('@/features/staff/StaffSchedulePage'), 'Schedules and leave', 'staff-schedule') },
            { path: 'staff/:id', ...page(() => import('@/features/staff/StaffProfilePage'), 'Team member', 'team') },
          ]),
          guarded(['staff.manage'], [{ path: 'staff/mapping', ...page(() => import('@/features/staff/StaffMappingPage'), 'Assign services', 'assign-services') }]),
          guarded(['attendance.view', 'attendance.manage'], [{ path: 'staff/attendance', ...page(() => import('@/features/staff/AttendancePage'), 'Attendance', 'attendance') }]),

          // Billing
          guarded(['billing.create'], [{ path: 'billing/new', ...page(() => import('@/features/billing/NewBillPage'), 'New bill', 'new-bill') }]),
          guarded(['billing.view'], [
            { path: 'billing/bills', ...page(() => import('@/features/billing/BillsPage'), 'Bills', 'bills') },
            { path: 'billing/bills/:id', ...page(() => import('@/features/billing/BillDetailPage'), 'Bill', 'bills') },
          ]),
          guarded(['payments.collect'], [{ path: 'billing/collect', ...page(() => import('@/features/billing/CollectPaymentPage'), 'Collect payment', 'collect-payment') }]),
          guarded(['ledger.view', 'reports.financial'], [{ path: 'billing/pending', ...page(() => import('@/features/billing/PendingPaymentsPage'), 'Pending payments', 'pending-payments') }]),
          guarded(['billing.view', 'payments.collect'], [
            { path: 'billing/payments', lazy: async () => ({ Component: (await import('@/features/billing/BillsPage')).PaymentsComponent }), handle: { crumb: 'Payments received', screen: 'payments-received' satisfies ScreenKey } },
            { path: 'billing/payments/:id', ...page(() => import('@/features/billing/PaymentDetailPage'), 'Payment', 'payments-received') },
          ]),
          guarded(['ledger.view'], [{ path: 'billing/ledger', ...page(() => import('@/features/billing/LedgerPage'), 'Customer ledger', 'customer-ledger') }]),

          // Reports
          guarded(['reports.operations', 'reports.financial', 'reports.staff', 'attendance.view', 'ledger.view'], [
            { path: 'reports', ...page(() => import('@/features/reports/ReportsPage'), 'Reports', 'reports') },
            { path: 'reports/:key', ...page(() => import('@/features/reports/ReportViewerPage'), 'Report', 'reports') },
          ]),

          // Messages
          guarded(['notifications.view', 'notifications.manage'], [
            { path: 'notifications/automations', ...page(() => import('@/features/notifications/AutomationsPage'), 'Automations', 'automations') },
            { path: 'notifications/templates', ...page(() => import('@/features/notifications/TemplatesPage'), 'Message templates', 'message-templates') },
            { path: 'notifications/logs', ...page(() => import('@/features/notifications/DeliveryLogPage'), 'Delivery', 'delivery-log') },
          ]),
          guarded(['campaigns.manage', 'notifications.view'], [{ path: 'notifications/campaigns', ...page(() => import('@/features/notifications/CampaignsPage'), 'Campaigns', 'campaigns') }]),

          // Salon administration
          guarded(['branches.manage'], [{ path: 'branches', ...page(() => import('@/features/admin/BranchesPage'), 'Branches', 'branches') }]),
          guarded(['users.manage', 'roles.manage'], [{ path: 'users', ...page(() => import('@/features/admin/UsersPage'), 'Users and roles', 'users-roles') }]),
          guarded(['audit.view'], [{ path: 'activity', ...page(() => import('@/features/admin/ActivityLogPage'), 'Activity log', 'activity-log') }]),
          guarded(['settings.manage', 'integrations.manage'], [{ path: 'settings', ...page(() => import('@/features/admin/SettingsPage'), 'Settings', 'settings') }]),
          guarded(['settings.manage'], [{ path: 'settings/setup', ...page(() => import('@/features/admin/SetupGuidePage'), 'Setup guide', 'setup-guide') }]),

          // Platform operator
          { element: <RequirePlatformAdmin />, children: [{ path: 'platform', ...page(() => import('@/features/admin/PlatformPage'), 'Platform') }] },

          { path: '*', element: <NotFound /> },
        ],
      },
    ],
  },
  { path: '*', element: <NotFound /> },
];

export const router = createBrowserRouter(routes);
