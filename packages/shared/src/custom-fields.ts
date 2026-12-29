// Custom fields: a business's own questions on clients and appointments ("Allergies", "Matter number", "Referred by
// doctor"). The definitions are rows of custom_fields; the answers live on the client or appointment as
// { [field key]: value }. The same checks run in the browser (to show what is missing) and in the API (which decides).

import { z } from 'zod';
import { zId } from './schemas/common.js';

export const CUSTOM_FIELD_ENTITIES = ['client', 'appointment'] as const;
export type CustomFieldEntity = (typeof CUSTOM_FIELD_ENTITIES)[number];

export const CUSTOM_FIELD_TYPES = ['text', 'long_text', 'number', 'date', 'yes_no', 'choice'] as const;
export type CustomFieldType = (typeof CUSTOM_FIELD_TYPES)[number];

export const CUSTOM_FIELD_TYPE_LABELS: Record<CustomFieldType, string> = {
  text: 'Short answer',
  long_text: 'Long answer',
  number: 'Number',
  date: 'Date',
  yes_no: 'Yes or no',
  choice: 'Pick one from a list',
};

/** Fields in use at once, per kind (clients or appointments): enough for real needs, short enough for a form. */
export const MAX_CUSTOM_FIELDS = 30;
const MAX_TEXT = 200;
const MAX_LONG_TEXT = 2000;

export type CustomValue = string | number | boolean;
export type CustomValues = Record<string, CustomValue>;

export interface CustomFieldDto {
  id: string;
  entity: CustomFieldEntity;
  key: string;
  label: string;
  type: CustomFieldType;
  options: string[];
  required: boolean;
  position: number;
  status: 'active' | 'archived';
}

/** The key stored with each answer, made from the label: "Blood group" → "blood_group" (blood_group_2 if taken). */
export function keyFromLabel(label: string, taken: ReadonlySet<string>): string {
  let base = label
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 34);
  if (!/^[a-z]/.test(base)) base = `field_${base}`.replace(/_+$/, '').slice(0, 34);
  let key = base;
  for (let n = 2; taken.has(key); n++) key = `${base}_${n}`;
  return key;
}

const isEmpty = (v: unknown) => v === undefined || v === null || (typeof v === 'string' && v.trim() === '');

/**
 * Checks the answers sent for one client or appointment against the business's fields.
 * - Only fields in use can be answered; a key the business does not have is refused.
 * - Required fields must be answered (for yes/no, "No" is an answer).
 * - Answers to archived fields are kept as they were (`previous`), so archiving never loses data.
 * - A choice that was later removed from the list is accepted only if it is unchanged.
 */
export function checkCustomValues(
  fields: readonly CustomFieldDto[],
  input: Readonly<Record<string, unknown>>,
  previous: Readonly<CustomValues> = {},
): { values: CustomValues; errors: Record<string, string> } {
  const errors: Record<string, string> = {};
  const values: CustomValues = {};
  const active = fields.filter((f) => f.status === 'active');
  const archivedKeys = new Set(fields.filter((f) => f.status === 'archived').map((f) => f.key));
  for (const [key, value] of Object.entries(previous)) if (archivedKeys.has(key)) values[key] = value;
  const known = new Set(active.map((f) => f.key));
  for (const key of Object.keys(input)) if (!known.has(key) && !archivedKeys.has(key)) errors[key] = 'This field is not used by your business.';

  for (const field of active) {
    const raw = input[field.key];
    if (isEmpty(raw)) {
      if (field.required) errors[field.key] = `${field.label} is required.`;
      continue;
    }
    switch (field.type) {
      case 'text':
      case 'long_text': {
        const max = field.type === 'text' ? MAX_TEXT : MAX_LONG_TEXT;
        if (typeof raw !== 'string') errors[field.key] = 'Enter text.';
        else if (raw.trim().length > max) errors[field.key] = `Keep it to ${max} characters.`;
        else values[field.key] = raw.trim();
        break;
      }
      case 'number': {
        const n = typeof raw === 'number' ? raw : typeof raw === 'string' ? Number(raw.trim().replace(/,/g, '')) : Number.NaN;
        if (!Number.isFinite(n) || Math.abs(n) > 1e12) errors[field.key] = 'Enter a number.';
        else values[field.key] = n;
        break;
      }
      case 'date': {
        const ok = typeof raw === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(raw) && !Number.isNaN(Date.parse(`${raw}T00:00:00Z`)) && new Date(`${raw}T00:00:00Z`).toISOString().startsWith(raw);
        if (!ok) errors[field.key] = 'Enter a date.';
        else values[field.key] = raw;
        break;
      }
      case 'yes_no': {
        if (typeof raw !== 'boolean') errors[field.key] = 'Choose yes or no.';
        else values[field.key] = raw;
        break;
      }
      case 'choice': {
        if (typeof raw !== 'string' || !(field.options.includes(raw) || previous[field.key] === raw)) errors[field.key] = 'Choose one of the options.';
        else values[field.key] = raw;
        break;
      }
    }
  }
  return { values, errors };
}

/** An answer as words, for screens and exports: "Yes", "1,250", "O+". Dates stay as YYYY-MM-DD for the caller to format. */
export function formatCustomValue(field: Pick<CustomFieldDto, 'type'>, value: CustomValue | undefined): string {
  if (value === undefined || value === '') return '';
  if (field.type === 'yes_no') return value === true ? 'Yes' : 'No';
  if (field.type === 'number' && typeof value === 'number') return value.toLocaleString('en-IN');
  return String(value);
}

// ───────────── Input schemas ─────────────
/** Answers as sent by a form; checked against the business's fields by `checkCustomValues`. */
export const customValuesInput = z
  .record(z.string().max(40), z.union([z.string().max(MAX_LONG_TEXT), z.number(), z.boolean(), z.null()]))
  .refine((values) => Object.keys(values).length <= 100, 'Too many answers');

const optionSchema = z.string().trim().min(1).max(60);

export const customFieldSchema = z
  .object({
    entity: z.enum(CUSTOM_FIELD_ENTITIES),
    label: z.string().trim().min(1, 'Required').max(60),
    type: z.enum(CUSTOM_FIELD_TYPES),
    options: z.array(optionSchema).max(50).default([]),
    required: z.boolean().default(false),
  })
  .superRefine((f, ctx) => {
    if (f.type === 'choice' && f.options.length === 0) ctx.addIssue({ code: 'custom', path: ['options'], message: 'Add at least one choice' });
    if (new Set(f.options.map((o) => o.toLowerCase())).size !== f.options.length) ctx.addIssue({ code: 'custom', path: ['options'], message: 'Each choice only once' });
  })
  .transform((f) => ({ ...f, options: f.type === 'choice' ? f.options : [] }));
export type CustomFieldInput = z.input<typeof customFieldSchema>;

/** The kind and key of a field never change (stored answers point at the key); its wording, choices and status can. */
export const updateCustomFieldSchema = z
  .object({
    label: z.string().trim().min(1, 'Required').max(60).optional(),
    options: z.array(optionSchema).max(50).optional(),
    required: z.boolean().optional(),
    status: z.enum(['active', 'archived']).optional(),
  })
  .refine((f) => !f.options || new Set(f.options.map((o) => o.toLowerCase())).size === f.options.length, { path: ['options'], message: 'Each choice only once' });
export type UpdateCustomFieldInput = z.input<typeof updateCustomFieldSchema>;

export const reorderCustomFieldsSchema = z.object({
  entity: z.enum(CUSTOM_FIELD_ENTITIES),
  ids: z.array(zId).min(1).max(200),
});

export const customFieldListQuery = z.object({
  entity: z.enum(CUSTOM_FIELD_ENTITIES).optional(),
  includeArchived: z.enum(['true', 'false']).optional(),
});
