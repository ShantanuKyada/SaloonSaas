import { DEFAULT_TEMPLATES, INDUSTRY_PRESETS, INDUSTRY_SETUP, keyFromLabel, ROLE_TEMPLATES, TRIAL_MONTHS, type createOrganizationSchema } from '@salon/shared';
import { DateTime } from 'luxon';
import type { z } from 'zod';
import { audit } from '../../core/audit.js';
import type { AuthContext } from '../../core/auth-context.js';
import { endOfLocalDay } from '../../core/time.js';
import { hashPassword } from '../../core/passwords.js';
import type { Tx } from '../../db/tenant.js';
import { callingCodeFor, normalizePhoneOrThrow } from '../../core/validation.js';
import { AppError } from '../../core/errors.js';
import { decodeBrandImage, saveBrandImage } from '../branding/routes.js';

// Editable starter data so a new business is usable immediately (requirement 86.22): its industry's groups, skills,
// hours and booking times (INDUSTRY_SETUP), or what the platform chose in the "Add a business" wizard. Nothing here is
// hard-coded business logic: every row can be renamed, archived or extended by the owner.

export type ProvisionInput = z.output<typeof createOrganizationSchema>;

export interface ProvisionResult {
  organizationId: string;
  ownerUserId: string;
  branchId: string;
  roleIds: Record<string, string>;
}

/** Creates a fully isolated tenant. Must run in a platform-scoped transaction. */
export async function provisionOrganization(tx: Tx, input: ProvisionInput, actor: AuthContext): Promise<ProvisionResult> {
  const callingCode = callingCodeFor(input.country);
  const setup = INDUSTRY_SETUP[input.industry];
  const locations = [input.firstBranch, ...input.moreBranches];
  if (input.maxBranches && locations.length > input.maxBranches) {
    throw new AppError(400, 'VALIDATION_ERROR', `This business may have up to ${input.maxBranches} locations; ${locations.length} were given.`, { issues: [{ path: 'moreBranches', message: `Up to ${input.maxBranches} locations` }] });
  }
  // Checked before anything is written, so a bad image changes nothing.
  const logo = input.logo ? { contentType: input.logo.contentType, ...decodeBrandImage(input.logo) } : null;
  const disabledFeatures = [...new Set(input.disabledFeatures ?? setup.featuresOff)];
  const hours = input.hours ?? setup.hours;
  const org = await tx
    .insertInto('organizations')
    .values({
      code: input.code,
      name: input.name,
      legalName: input.legalName,
      contactPerson: input.contactPerson ?? input.owner.fullName,
      email: input.email ?? input.owner.email,
      phone: input.phone ? normalizePhoneOrThrow(input.phone, callingCode, 'phone') : null,
      country: input.country,
      currency: input.currency,
      timezone: input.timezone,
      taxId: input.taxId,
      industry: input.industry,
      presetVersion: INDUSTRY_PRESETS[input.industry].version,
      wording: JSON.stringify(input.wording ?? {}),
      themePrimary: input.themePrimary,
      themeMode: input.themeMode,
      disabledFeatures,
      subscriptionPlan: input.subscriptionPlan,
      subscriptionStatus: input.subscriptionPlan === 'trial' ? 'trialing' : 'active',
      // The free trial runs for TRIAL_MONTHS from today; a salon paid from the start runs to its paid-until day.
      trialEndsAt: input.subscriptionPlan === 'trial' ? DateTime.now().setZone(input.timezone).plus({ months: TRIAL_MONTHS }).endOf('day').toJSDate() : null,
      currentPeriodEndsAt: input.subscriptionPlan === 'paid' ? endOfLocalDay(input.paidUntil ?? DateTime.now().setZone(input.timezone).plus({ months: 1 }).toISODate()!, input.timezone) : null,
      maxBranches: input.maxBranches ?? null,
      onboardingState: JSON.stringify({ salon: 'done', branches: 'done' }),
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  const organizationId = org.id;

  await tx
    .insertInto('organizationSettings')
    .values({ organizationId, slotIntervalMinutes: input.slotIntervalMinutes ?? setup.slotMinutes, defaultBufferMinutes: input.defaultBufferMinutes ?? setup.bufferMinutes })
    .execute();

  const roleIds: Record<string, string> = {};
  for (const template of ROLE_TEMPLATES) {
    const role = await tx
      .insertInto('roles')
      .values({
        organizationId,
        key: template.key,
        name: template.name,
        description: template.description,
        isSystem: true,
        isLocked: template.locked,
        homeScreen: template.homeScreen,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    roleIds[template.key] = role.id;
    if (template.permissions.length) {
      await tx
        .insertInto('rolePermissions')
        .values(template.permissions.map((permissionKey) => ({ organizationId, roleId: role.id, permissionKey })))
        .execute();
    }
  }

  const branchIds: string[] = [];
  for (const location of locations) {
    const branch = await tx
      .insertInto('branches')
      .values({
        organizationId,
        code: location.code,
        name: location.name,
        city: location.city,
        timezone: input.timezone,
        phone: input.phone ? normalizePhoneOrThrow(input.phone, callingCode, 'phone') : null,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    await tx
      .insertInto('branchHours')
      .values(hours.map((h) => ({ organizationId, branchId: branch.id, weekday: h.weekday, isClosed: h.isClosed, openTime: h.isClosed ? null : h.openTime, closeTime: h.isClosed ? null : h.closeTime })))
      .execute();
    branchIds.push(branch.id);
  }

  const owner = await tx
    .insertInto('users')
    .values({
      organizationId,
      roleId: roleIds.owner!,
      email: input.owner.email.toLowerCase(),
      phone: input.owner.phone ? normalizePhoneOrThrow(input.owner.phone, callingCode, 'owner.phone') : null,
      fullName: input.owner.fullName,
      passwordHash: await hashPassword(input.owner.password),
      mustChangePassword: input.owner.mustChangePassword,
      allBranches: true,
      createdBy: actor.userId || null,
    })
    .returning('id')
    .executeTakeFirstOrThrow();

  if (input.starterCatalogue) {
    await tx
      .insertInto('serviceCategories')
      .values(setup.categories.map((c, i) => ({ organizationId, name: c.name, color: c.color, sortOrder: i })))
      .execute();
    await tx
      .insertInto('expertise')
      .values(setup.skills.map((name) => ({ organizationId, name })))
      .execute();
  }
  // The business's own fields, each kind in the order given.
  const keys = new Set<string>();
  const positions = { client: 0, appointment: 0 };
  for (const field of input.customFields) {
    const key = keyFromLabel(field.label, keys);
    keys.add(key);
    await tx
      .insertInto('customFields')
      .values({ organizationId, entity: field.entity, key, label: field.label, type: field.type, options: field.options, required: field.required, position: positions[field.entity]++ })
      .execute();
  }
  if (logo) await saveBrandImage(tx, organizationId, 'logo', logo.contentType, logo);
  await tx
    .insertInto('notificationTemplates')
    .values(
      DEFAULT_TEMPLATES.map((t) => ({
        organizationId,
        eventType: t.eventType,
        channel: t.channel,
        name: t.name,
        subject: t.subject,
        body: t.body,
        isActive: t.isActive,
      })),
    )
    .execute();

  await audit(tx, actor, {
    organizationId,
    action: 'organization.created',
    entityType: 'organization',
    entityId: organizationId,
    summary: `Business "${input.name}" (${INDUSTRY_PRESETS[input.industry].label}) onboarded with ${locations.length === 1 ? `location ${input.firstBranch.name}` : `${locations.length} locations`}`,
    after: {
      code: input.code,
      name: input.name,
      industry: input.industry,
      plan: input.subscriptionPlan,
      ownerEmail: input.owner.email,
      locations: locations.map((l) => l.name).join(', '),
      featuresOff: disabledFeatures.join(', ') || 'none',
      customFields: input.customFields.map((f) => f.label).join(', ') || 'none',
    },
  });

  return { organizationId, ownerUserId: owner.id, branchId: branchIds[0]!, roleIds };
}
