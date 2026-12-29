import { FEATURE_KEYS, type FeatureKey } from '../features.js';
import { SCREEN_KEYS, type ScreenKey } from '../screens.js';
import { PLANS } from '../subscription.js';
import { THEME_MODES, isUsableBrandColor } from '../theme.js';
import { INDUSTRIES, lc, WORDING_KEYS, WORDING_MAX_LENGTH, type Wording, type WordingKey } from '../wording.js';
import { CUSTOM_FIELD_ENTITIES, customFieldSchema, MAX_CUSTOM_FIELDS } from '../custom-fields.js';
import { z } from 'zod';
import { HOME_SCREENS, INTEGRATION_KINDS, TWO_FACTOR_REQUIREMENTS } from '../constants.js';
import { ALL_PERMISSIONS } from '../permissions.js';
import { SCREEN_STATUSES } from '../screen-releases.js';
import {
  optionalEmail,
  optionalId,
  optionalPhone,
  optionalText,
  paginationQuery,
  passwordSchema,
  zColor,
  zEmail,
  zId,
  zMoney,
  zName,
  zDate,
  zTime,
  zWeekday,
  zBasisPoints,
} from './common.js';

// ───────────── Auth ─────────────
export const loginSchema = z.object({
  identifier: z.string().trim().min(3, 'Enter your email or mobile number').max(200),
  password: z.string().min(1, 'Enter your password').max(200),
});
export type LoginInput = z.infer<typeof loginSchema>;

/** A six-digit authenticator code, or a recovery code such as ABCDE-FGH23 (dashes and case are ignored). */
export const twoFactorCodeSchema = z
  .string()
  .trim()
  .min(6, 'Enter the 6-digit code from your authenticator app')
  .max(20)
  .regex(/^[A-Za-z0-9 -]+$/, 'Enter the code exactly as shown');

export const mfaLoginSchema = z.object({
  mfaToken: z.string().min(20).max(2000),
  code: twoFactorCodeSchema,
});
export const mfaEnableSchema = z.object({ code: z.string().trim().regex(/^\d{6}$/, 'Enter the 6-digit code from your authenticator app') });
export const mfaConfirmSchema = z.object({
  password: z.string().min(1, 'Enter your password').max(200),
  code: twoFactorCodeSchema,
});
export type MfaConfirmInput = z.infer<typeof mfaConfirmSchema>;

/** The developer's release switch for one screen. */
export const screenReleaseSchema = z.object({
  status: z.enum(SCREEN_STATUSES),
  note: z.string().trim().max(300).nullish().transform((v) => (v ? v : null)),
});
export type ScreenReleaseInput = z.input<typeof screenReleaseSchema>;

export const changePasswordSchema = z
  .object({
    currentPassword: z.string().min(1).max(200),
    newPassword: passwordSchema,
  })
  .refine((v) => v.currentPassword !== v.newPassword, {
    message: 'Choose a password different from the current one',
    path: ['newPassword'],
  });
export type ChangePasswordInput = z.infer<typeof changePasswordSchema>;

// ───────────── Organizations (platform) ─────────────
export const timezoneSchema = z.string().refine(
  (tz) => {
    try {
      new Intl.DateTimeFormat('en', { timeZone: tz });
      return true;
    } catch {
      return false;
    }
  },
  { message: 'Unknown time zone' },
);

export const orgCodeSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9][a-z0-9-]{1,39}$/, 'Use 2–40 lowercase letters, numbers or dashes');

export const branchCodeSchema = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z0-9]{2,10}$/, 'Use 2–10 letters or numbers');

export const updateOrganizationStatusSchema = z.object({
  status: z.enum(['active', 'suspended', 'archived']).optional(),
  maxBranches: z.number().int().min(1).max(1000).nullish(),
  /** Features switched off for this salon (the rest are on). */
  disabledFeatures: z.array(z.enum(FEATURE_KEYS as [FeatureKey, ...FeatureKey[]])).max(50).optional(),
  /** Switches the business to another industry's words (and that preset's current version). */
  industry: z.enum(INDUSTRIES).optional(),
});

/** The platform moves a salon between the free trial and the paid plan, or changes when either ends. */
export const changePlanSchema = z.object({
  plan: z.enum(PLANS),
  /** The last day of the trial or of the paid period. */
  endsOn: zDate,
  /** For the record, e.g. "Paid ₹2,499 by UPI, ref 1234". */
  note: optionalText(300),
});
export type ChangePlanInput = z.input<typeof changePlanSchema>;

/** Screens the platform hides from one role of a salon (the rest are shown). */
export const roleScreensSchema = z.object({
  hiddenScreens: z.array(z.enum(SCREEN_KEYS as [ScreenKey, ...ScreenKey[]])).max(100),
});

/** The platform's list of salons, narrowed by plan or by what needs attention. */
export const PLATFORM_ORG_FILTERS = ['all', 'trial', 'paid', 'attention', 'suspended', 'archived'] as const;
export type PlatformOrgFilter = (typeof PLATFORM_ORG_FILTERS)[number];
export const platformOrgListQuery = paginationQuery.extend({ filter: z.enum(PLATFORM_ORG_FILTERS).default('all') });

export const organizationProfileSchema = z.object({
  name: zName,
  legalName: optionalText(200),
  contactPerson: optionalText(120),
  email: optionalEmail,
  phone: optionalPhone,
  addressLine1: optionalText(200),
  addressLine2: optionalText(200),
  city: optionalText(80),
  state: optionalText(80),
  postalCode: optionalText(20),
  taxId: optionalText(40),
  taxLabel: z.string().trim().min(1).max(20).default('GST'),
  timezone: timezoneSchema,
});
export type OrganizationProfileInput = z.input<typeof organizationProfileSchema>;

/** One of the business's own words. Blank means "use the industry's word". */
const wordSchema = z
  .string()
  .trim()
  .max(WORDING_MAX_LENGTH, `Keep it to ${WORDING_MAX_LENGTH} characters`)
  .regex(/^[^\p{Cc}<>{}]*$/u, 'Use letters, numbers and simple punctuation');

/** The words a business changed; only the ones it filled in are kept. */
export const wordingOverridesSchema = z
  .object(Object.fromEntries(WORDING_KEYS.map((key) => [key, wordSchema.optional()])) as Record<WordingKey, z.ZodOptional<typeof wordSchema>>)
  .strict()
  .transform((words) => Object.fromEntries(Object.entries(words).filter(([, word]) => word)) as Partial<Record<WordingKey, string>>);

export const brandColorSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^#[0-9a-f]{6}$/, 'Use a colour like #6d28d9')
  .refine(isUsableBrandColor, 'White text is hard to read on this colour; pick a darker shade');

/** The business's own look and words: Settings → Business → Branding. */
export const businessBrandingSchema = z.object({
  wording: wordingOverridesSchema,
  /** null or blank: the product colour. */
  themePrimary: z.union([brandColorSchema, z.literal('')]).nullish().transform((v) => v || null),
  /** How the app opens for someone who has not picked light or dark on their device. */
  themeMode: z.enum(THEME_MODES),
});
export type BusinessBrandingInput = z.input<typeof businessBrandingSchema>;

export const BRAND_IMAGE_KINDS = ['logo', 'favicon'] as const;
export type BrandImageKind = (typeof BRAND_IMAGE_KINDS)[number];
/** No SVG: an SVG can carry scripts. */
export const BRAND_IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp'] as const;
export type BrandImageType = (typeof BRAND_IMAGE_TYPES)[number];
export const BRAND_IMAGE_MAX_BYTES = 512 * 1024;

/** An uploaded logo or favicon, base64-encoded (the API checks the bytes really are that kind of image). */
export const brandImageUploadSchema = z.object({
  contentType: z.enum(BRAND_IMAGE_TYPES),
  data: z
    .string()
    .min(4)
    .max(Math.ceil(BRAND_IMAGE_MAX_BYTES / 3) * 4, 'The image is larger than 512 KB')
    .regex(/^[A-Za-z0-9+/]+={0,2}$/, 'The image could not be read'),
});
export type BrandImageUploadInput = z.input<typeof brandImageUploadSchema>;

export const organizationSettingsSchema = z
  .object({
    slotIntervalMinutes: z.union([z.literal(5), z.literal(10), z.literal(15), z.literal(20), z.literal(30), z.literal(60)]),
    defaultBufferMinutes: z.number().int().min(0).max(120),
    allowOutsideHours: z.boolean(),
    minBookingNoticeMinutes: z.number().int().min(0).max(10080),
    maxAdvanceBookingDays: z.number().int().min(1).max(730),
    reminderOffsetsMinutes: z.array(z.number().int().min(15).max(10080)).max(4),
    quietHoursStart: zTime,
    quietHoursEnd: zTime,
    pricesIncludeTax: z.boolean(),
    defaultTaxRateBp: zBasisPoints,
    roundOffToMinor: z.union([z.literal(1), z.literal(5), z.literal(10), z.literal(50), z.literal(100)]),
    creditDueDays: z.number().int().min(0).max(365),
    outstandingReminderEnabled: z.boolean(),
    outstandingReminderMinAmount: zMoney,
    outstandingReminderIntervalDays: z.number().int().min(1).max(90),
    outstandingReminderMaxPerMonth: z.number().int().min(1).max(31),
    staffCanViewCustomerPhone: z.boolean(),
    staffCanViewOwnPerformance: z.boolean(),
    notifyStaffOfBookings: z.boolean(),
    onlineBookingEnabled: z.boolean(),
    twoFactorRequirement: z.enum(TWO_FACTOR_REQUIREMENTS),
    invoicePrefix: z.string().trim().toUpperCase().regex(/^[A-Z0-9]{1,6}$/),
    receiptPrefix: z.string().trim().toUpperCase().regex(/^[A-Z0-9]{1,6}$/),
    bookingPrefix: z.string().trim().toUpperCase().regex(/^[A-Z0-9]{1,6}$/),
    receiptFooter: optionalText(500),
  })
  .partial();
export type OrganizationSettingsInput = z.input<typeof organizationSettingsSchema>;

// ───────────── Branches ─────────────
export const branchSchema = z.object({
  name: zName,
  code: branchCodeSchema,
  addressLine1: optionalText(200),
  addressLine2: optionalText(200),
  city: optionalText(80),
  state: optionalText(80),
  postalCode: optionalText(20),
  phone: optionalPhone,
  email: optionalEmail,
  timezone: timezoneSchema,
  managerUserId: optionalId,
  status: z.enum(['active', 'inactive', 'archived']).default('active'),
});
export type BranchInput = z.input<typeof branchSchema>;

export const branchHoursSchema = z.object({
  hours: z
    .array(
      z
        .object({
          weekday: zWeekday,
          isClosed: z.boolean(),
          openTime: zTime.nullish(),
          closeTime: zTime.nullish(),
        })
        .refine((h) => h.isClosed || (h.openTime && h.closeTime && h.openTime < h.closeTime), {
          message: 'Opening time must be before closing time',
          path: ['closeTime'],
        }),
    )
    .length(7, 'Provide all seven days'),
});
export type BranchHoursInput = z.input<typeof branchHoursSchema>;

const newBranchSchema = z.object({
  name: zName,
  code: branchCodeSchema,
  city: optionalText(80),
});
const featureKeySchema = z.enum(FEATURE_KEYS as [FeatureKey, ...FeatureKey[]]);
const slotMinutesSchema = z.union([z.literal(5), z.literal(10), z.literal(15), z.literal(20), z.literal(30), z.literal(60)]);
const dayHoursListSchema = branchHoursSchema.shape.hours.refine((days) => new Set(days.map((d) => d.weekday)).size === 7, 'Give each day of the week once');

export const createOrganizationSchema = z.object({
  name: zName,
  code: orgCodeSchema,
  legalName: optionalText(200),
  contactPerson: optionalText(120),
  email: optionalEmail,
  phone: optionalPhone,
  country: z.string().length(2).toUpperCase().default('IN'),
  currency: z.string().length(3).toUpperCase().default('INR'),
  timezone: timezoneSchema.default('Asia/Kolkata'),
  taxId: optionalText(40),
  /** Which industry's words the business uses (Customers or Patients, Branches or Offices …). */
  industry: z.enum(INDUSTRIES).default('salon'),
  /** A new salon starts on the free trial (two months) unless it is paid from the start. */
  subscriptionPlan: z.enum(PLANS).default('trial'),
  /** Paid salons: the last day of the paid period. */
  paidUntil: zDate.optional(),
  maxBranches: z.number().int().min(1).max(1000).nullish(),
  owner: z.object({
    fullName: zName,
    email: zEmail,
    phone: optionalPhone,
    password: passwordSchema,
    /** The password is a temporary one: the owner chooses their own at first sign-in. Only scripts and tests turn it off. */
    mustChangePassword: z.boolean().default(true),
  }),
  firstBranch: newBranchSchema,
  /** More locations created with the business (same hours and time zone). */
  moreBranches: z.array(newBranchSchema).max(19).default([]),

  // The business's starting setup (the "Add a business" wizard). Anything left out takes the industry's default
  // (INDUSTRY_SETUP), so the older one-page form and scripts keep working unchanged.
  /** Features switched off at the start. */
  disabledFeatures: z.array(featureKeySchema).max(50).optional(),
  /** Words changed from the industry's set. */
  wording: wordingOverridesSchema.optional(),
  themePrimary: z.union([brandColorSchema, z.literal('')]).nullish().transform((v) => v || null),
  themeMode: z.enum(THEME_MODES).default('system'),
  logo: brandImageUploadSchema.optional(),
  /** Opening hours for every location created now. */
  hours: dayHoursListSchema.optional(),
  slotIntervalMinutes: slotMinutesSchema.optional(),
  defaultBufferMinutes: z.number().int().min(0).max(120).optional(),
  /** The industry's starter groups for services and skills for providers. */
  starterCatalogue: z.boolean().default(true),
  /** The business's own fields on clients and appointments. */
  customFields: z.array(customFieldSchema).max(MAX_CUSTOM_FIELDS * 2).default([]),
}).superRefine((o, ctx) => {
  const codes = [o.firstBranch, ...o.moreBranches].map((b) => b.code.toUpperCase());
  codes.forEach((code, i) => {
    if (codes.indexOf(code) !== i) ctx.addIssue({ code: 'custom', path: ['moreBranches', i - 1, 'code'], message: 'Each location needs its own code' });
  });
  for (const entity of CUSTOM_FIELD_ENTITIES) {
    const labels = o.customFields.filter((f) => f.entity === entity).map((f) => f.label.toLowerCase());
    if (labels.length > MAX_CUSTOM_FIELDS) ctx.addIssue({ code: 'custom', path: ['customFields'], message: `Up to ${MAX_CUSTOM_FIELDS} ${entity} fields` });
    labels.forEach((label, i) => {
      if (labels.indexOf(label) !== i) ctx.addIssue({ code: 'custom', path: ['customFields'], message: `Two ${entity} fields are called “${label}”` });
    });
  }
});
export type CreateOrganizationInput = z.input<typeof createOrganizationSchema>;


export const holidaySchema = z.object({
  date: zDate,
  name: z.string().trim().min(2).max(80),
  branchId: optionalId,
});
export type HolidayInput = z.input<typeof holidaySchema>;

// ───────────── Users & roles ─────────────
export const createUserSchema = z
  .object({
    fullName: zName,
    email: optionalEmail,
    phone: optionalPhone,
    roleId: zId,
    allBranches: z.boolean().default(false),
    branchIds: z.array(zId).default([]),
    password: passwordSchema,
    staffId: optionalId,
  })
  .refine((v) => v.email || v.phone, { message: 'Give an email or a mobile number to log in with', path: ['email'] })
  .refine((v) => v.allBranches || v.branchIds.length > 0, { message: 'Choose at least one branch', path: ['branchIds'] });
export type CreateUserInput = z.input<typeof createUserSchema>;

export const updateUserSchema = z.object({
  fullName: zName.optional(),
  email: optionalEmail.optional(),
  phone: optionalPhone.optional(),
  roleId: zId.optional(),
  allBranches: z.boolean().optional(),
  branchIds: z.array(zId).optional(),
  status: z.enum(['active', 'disabled']).optional(),
  staffId: optionalId.optional(),
});
export type UpdateUserInput = z.input<typeof updateUserSchema>;

export const resetPasswordSchema = z.object({ password: passwordSchema });

export const roleSchema = z.object({
  name: z.string().trim().min(2).max(60),
  description: optionalText(300),
  homeScreen: z.enum(HOME_SCREENS),
  permissions: z.array(z.enum(ALL_PERMISSIONS as [string, ...string[]])).max(200),
});
export type RoleInput = z.input<typeof roleSchema>;

// ───────────── Integrations ─────────────
export const integrationSchema = z.object({
  kind: z.enum(INTEGRATION_KINDS),
  provider: z.string().trim().min(2).max(40),
  displayName: z.string().trim().min(2).max(80),
  branchId: optionalId,
  config: z.record(z.string(), z.union([z.string().max(500), z.number(), z.boolean()])).default({}),
  /** Write-only. Stored encrypted; never returned by the API. */
  secrets: z.record(z.string(), z.string().max(2000)).optional(),
  status: z.enum(['active', 'inactive']).default('active'),
});
export type IntegrationInput = z.input<typeof integrationSchema>;

// ───────────── Onboarding ─────────────
export const ONBOARDING_STEPS = [
  'salon',
  'branches',
  'services',
  'staff',
  'expertise',
  'hours',
  'messaging',
  'ready',
] as const;
export type OnboardingStep = (typeof ONBOARDING_STEPS)[number];
/** The setup checklist's step names in the business's own words ("Clinic information", "Practitioners" …). */
export function onboardingStepLabels(w: Wording): Record<OnboardingStep, string> {
  return {
    salon: `${w.business} information`,
    branches: w.locations,
    services: w.services,
    staff: w.providers,
    expertise: `Who does which ${lc(w.service)}`,
    hours: 'Working hours',
    messaging: 'WhatsApp & email',
    ready: 'Ready to use',
  };
}

export const onboardingStepSchema = z.object({
  step: z.enum(ONBOARDING_STEPS),
  status: z.enum(['done', 'skipped']),
});

export const quickColorSchema = zColor;
