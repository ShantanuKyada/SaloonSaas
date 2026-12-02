import {
  checkCustomValues,
  customFieldListQuery,
  customFieldSchema,
  keyFromLabel,
  MAX_CUSTOM_FIELDS,
  reorderCustomFieldsSchema,
  updateCustomFieldSchema,
  type CustomFieldDto,
  type CustomFieldEntity,
  type CustomValues,
} from '@salon/shared';
import { sql } from 'kysely';
import { audit } from '../../core/audit.js';
import { requireOrgId } from '../../core/auth-context.js';
import { AppError, notFound } from '../../core/errors.js';
import { createRouter } from '../../core/router.js';
import type { Tx } from '../../db/tenant.js';

// A business's own questions on clients and appointments. Owners (settings.manage) define them; everyone who works with
// clients or appointments reads them to show the form. Answers are checked here on every write (see checkCustomValues).

const r = createRouter('/custom-fields', 'Custom fields');
const ENTITY_WORDS: Record<CustomFieldEntity, string> = { client: 'client', appointment: 'appointment' };

const COLUMNS = ['id', 'entity', 'key', 'label', 'type', 'options', 'required', 'position', 'status'] as const;

/**
 * custom_values read as text: the query builder's camelCase plugin would otherwise rename the answer keys
 * ("blood_group" → "bloodGroup") inside the JSON. Pass the table alias ('c', 'a') when the query has one.
 */
export function customValuesText(alias?: string) {
  return sql<string>`${sql.ref(alias ? `${alias}.customValues` : 'customValues')}::text`;
}

export function parseCustomValues(text: string | null | undefined): CustomValues {
  try {
    const value: unknown = JSON.parse(text ?? '{}');
    return value && typeof value === 'object' && !Array.isArray(value) ? (value as CustomValues) : {};
  } catch {
    return {};
  }
}

export async function loadCustomFields(t: Tx, orgId: string, entity?: CustomFieldEntity, includeArchived = true): Promise<CustomFieldDto[]> {
  let q = t.selectFrom('customFields').select([...COLUMNS]).where('organizationId', '=', orgId);
  if (entity) q = q.where('entity', '=', entity);
  if (!includeArchived) q = q.where('status', '=', 'active');
  const rows = await q.orderBy('entity').orderBy(sql`status = 'archived'`).orderBy('position').orderBy('createdAt').execute();
  return rows as CustomFieldDto[];
}

/**
 * The answers to store for one client or appointment: checked against the business's fields, with answers to archived
 * fields kept from `previous`. Refuses with field-level messages (customValues.<key>) the form shows beside each box.
 */
export async function resolveCustomValues(t: Tx, orgId: string, entity: CustomFieldEntity, input: Record<string, unknown>, previous: unknown = {}): Promise<CustomValues> {
  const fields = await loadCustomFields(t, orgId, entity);
  const before = previous && typeof previous === 'object' ? (previous as CustomValues) : {};
  const { values, errors } = checkCustomValues(fields, input, before);
  const issues = Object.entries(errors).map(([key, message]) => ({ path: `customValues.${key}`, message }));
  if (issues.length) throw new AppError(400, 'VALIDATION_ERROR', issues.length === 1 ? issues[0]!.message : 'Please check the highlighted fields.', { issues });
  return values;
}

r.get('/', { summary: 'The business’s own client and appointment fields', permissions: ['settings.manage', 'customers.view', 'appointments.view', 'appointments.view_own'], query: customFieldListQuery }, async ({ tx, auth, query }) =>
  tx((t) => loadCustomFields(t, requireOrgId(auth), query.entity, query.includeArchived === 'true')),
);

r.post('/', { summary: 'Add a field to clients or appointments', permissions: ['settings.manage'], body: customFieldSchema }, async ({ tx, auth, body }) =>
  tx(async (t) => {
    const orgId = requireOrgId(auth);
    const existing = await loadCustomFields(t, orgId, body.entity);
    if (existing.filter((f) => f.status === 'active').length >= MAX_CUSTOM_FIELDS) {
      throw new AppError(409, 'CONFLICT', `A business can use up to ${MAX_CUSTOM_FIELDS} ${ENTITY_WORDS[body.entity]} fields at once. Archive one you no longer need first.`);
    }
    if (existing.some((f) => f.status === 'active' && f.label.toLowerCase() === body.label.toLowerCase())) {
      throw new AppError(409, 'CONFLICT', `There is already a ${ENTITY_WORDS[body.entity]} field called “${body.label}”.`);
    }
    const key = keyFromLabel(body.label, new Set(existing.map((f) => f.key)));
    const position = existing.reduce((max, f) => Math.max(max, f.position), -1) + 1;
    const row = await t
      .insertInto('customFields')
      .values({ organizationId: orgId, entity: body.entity, key, label: body.label, type: body.type, options: body.options, required: body.required, position })
      .returning([...COLUMNS])
      .executeTakeFirstOrThrow();
    await audit(t, auth, { action: 'custom_field.created', entityType: 'custom_field', entityId: row.id, summary: `Added the ${ENTITY_WORDS[body.entity]} field “${row.label}”`, after: { label: row.label, type: row.type, required: row.required } });
    return row as CustomFieldDto;
  }),
);

r.put('/order', { summary: 'Put the fields in a new order', permissions: ['settings.manage'], body: reorderCustomFieldsSchema, status: 200 }, async ({ tx, auth, body }) =>
  tx(async (t) => {
    const orgId = requireOrgId(auth);
    const fields = await loadCustomFields(t, orgId, body.entity);
    const ids = new Set(fields.map((f) => f.id));
    if (body.ids.some((id) => !ids.has(id)) || new Set(body.ids).size !== body.ids.length) throw new AppError(400, 'VALIDATION_ERROR', 'The list of fields has changed. Reload and try again.');
    // Listed first, in the order given; any not listed keep their order after them.
    const order = [...body.ids, ...fields.map((f) => f.id).filter((id) => !body.ids.includes(id))];
    for (const [position, id] of order.entries()) await t.updateTable('customFields').set({ position, updatedAt: new Date() }).where('id', '=', id).where('organizationId', '=', orgId).execute();
    await audit(t, auth, { action: 'custom_field.reordered', entityType: 'custom_field', summary: `Reordered the ${ENTITY_WORDS[body.entity]} fields` });
    return loadCustomFields(t, orgId, body.entity);
  }),
);

r.patch('/:id', { summary: 'Change a field’s label, choices, whether it is required, or archive it', permissions: ['settings.manage'], body: updateCustomFieldSchema, status: 200 }, async ({ tx, auth, params, body }) =>
  tx(async (t) => {
    const orgId = requireOrgId(auth);
    const before = await t.selectFrom('customFields').select([...COLUMNS]).where('organizationId', '=', orgId).where('id', '=', params.id!).executeTakeFirst();
    if (!before) throw notFound('Field');
    if (body.options && before.type === 'choice' && body.options.length === 0) throw new AppError(400, 'VALIDATION_ERROR', 'Add at least one choice.', { issues: [{ path: 'options', message: 'Add at least one choice' }] });
    const entity = before.entity as CustomFieldEntity;
    if (body.status === 'active' && before.status === 'archived') {
      const active = await t.selectFrom('customFields').select((eb) => eb.fn.countAll<number>().as('n')).where('organizationId', '=', orgId).where('entity', '=', entity).where('status', '=', 'active').executeTakeFirstOrThrow();
      if (Number(active.n) >= MAX_CUSTOM_FIELDS) throw new AppError(409, 'CONFLICT', `A business can use up to ${MAX_CUSTOM_FIELDS} ${ENTITY_WORDS[entity]} fields at once. Archive another one first.`);
    }
    const label = body.label ?? before.label;
    if (label.toLowerCase() !== before.label.toLowerCase() || (body.status === 'active' && before.status === 'archived')) {
      const clash = await t
        .selectFrom('customFields')
        .select('id')
        .where('organizationId', '=', orgId)
        .where('entity', '=', entity)
        .where('status', '=', 'active')
        .where('id', '!=', before.id)
        .where(sql<boolean>`lower(label) = ${label.toLowerCase()}`)
        .executeTakeFirst();
      if (clash) throw new AppError(409, 'CONFLICT', `There is already a ${ENTITY_WORDS[entity]} field called “${label}”.`);
    }
    const after = await t
      .updateTable('customFields')
      .set({
        updatedAt: new Date(),
        ...(body.label !== undefined ? { label: body.label } : {}),
        ...(body.options !== undefined && before.type === 'choice' ? { options: body.options } : {}),
        ...(body.required !== undefined ? { required: body.required } : {}),
        ...(body.status !== undefined ? { status: body.status } : {}),
      })
      .where('id', '=', before.id)
      .returning([...COLUMNS])
      .executeTakeFirstOrThrow();
    const what = body.status && body.status !== before.status ? (body.status === 'archived' ? 'Archived' : 'Brought back') : 'Changed';
    await audit(t, auth, {
      action: 'custom_field.updated',
      entityType: 'custom_field',
      entityId: after.id,
      summary: `${what} the ${ENTITY_WORDS[entity]} field “${after.label}”`,
      before: { label: before.label, options: before.options.join(', '), required: before.required, status: before.status },
      after: { label: after.label, options: after.options.join(', '), required: after.required, status: after.status },
    });
    return after as CustomFieldDto;
  }),
);

export const customFieldRoutes = r;
