import { describe, expect, it } from 'vitest';
import { checkCustomValues, customFieldSchema, formatCustomValue, keyFromLabel, type CustomFieldDto } from './custom-fields.js';

const field = (f: Partial<CustomFieldDto> & Pick<CustomFieldDto, 'key' | 'type'>): CustomFieldDto => ({
  id: f.key,
  entity: 'client',
  label: f.key,
  options: [],
  required: false,
  position: 0,
  status: 'active',
  ...f,
});

const FIELDS = [
  field({ key: 'allergies', type: 'long_text', label: 'Allergies', required: true }),
  field({ key: 'visits_planned', type: 'number' }),
  field({ key: 'first_visit', type: 'date' }),
  field({ key: 'has_insurance', type: 'yes_no', required: true }),
  field({ key: 'blood_group', type: 'choice', options: ['A+', 'B+', 'O+'] }),
  field({ key: 'old_question', type: 'text', status: 'archived' }),
];

describe('custom fields', () => {
  it('makes a stable key from the label, unique within the business', () => {
    expect(keyFromLabel('Blood group', new Set())).toBe('blood_group');
    expect(keyFromLabel('Blood group', new Set(['blood_group']))).toBe('blood_group_2');
    expect(keyFromLabel('  Café notes! ', new Set())).toBe('cafe_notes');
    expect(keyFromLabel('2nd phone', new Set())).toBe('field_2nd_phone');
    expect(keyFromLabel('—', new Set())).toBe('field');
  });

  it('accepts answers of the right kind and cleans them', () => {
    const { values, errors } = checkCustomValues(FIELDS, { allergies: ' Penicillin ', visits_planned: '1,200', first_visit: '2026-02-28', has_insurance: false, blood_group: 'O+' });
    expect(errors).toEqual({});
    expect(values).toEqual({ allergies: 'Penicillin', visits_planned: 1200, first_visit: '2026-02-28', has_insurance: false, blood_group: 'O+' });
  });

  it('explains what is wrong, field by field', () => {
    const { errors } = checkCustomValues(FIELDS, { allergies: '', visits_planned: 'many', first_visit: '2026-02-30', blood_group: 'Z', colour: 'blue' });
    expect(errors).toEqual({
      allergies: 'Allergies is required.',
      visits_planned: 'Enter a number.',
      first_visit: 'Enter a date.',
      has_insurance: 'has_insurance is required.',
      blood_group: 'Choose one of the options.',
      colour: 'This field is not used by your business.',
    });
  });

  it('keeps answers to archived questions, and a removed choice only while unchanged', () => {
    const previous = { old_question: 'kept', blood_group: 'AB-' };
    const same = checkCustomValues(FIELDS, { allergies: 'None', has_insurance: true, blood_group: 'AB-' }, previous);
    expect(same.errors).toEqual({});
    expect(same.values).toMatchObject({ old_question: 'kept', blood_group: 'AB-' });
    const changed = checkCustomValues(FIELDS, { allergies: 'None', has_insurance: true, blood_group: 'AB+' }, previous);
    expect(changed.errors).toEqual({ blood_group: 'Choose one of the options.' });
  });

  it('shows answers as words', () => {
    expect(formatCustomValue({ type: 'yes_no' }, true)).toBe('Yes');
    expect(formatCustomValue({ type: 'yes_no' }, false)).toBe('No');
    expect(formatCustomValue({ type: 'number' }, 125000)).toBe('1,25,000');
    expect(formatCustomValue({ type: 'text' }, undefined)).toBe('');
  });

  it('a list question needs its choices, each once; other kinds drop them', () => {
    expect(customFieldSchema.safeParse({ entity: 'client', label: 'Blood group', type: 'choice', options: [] }).success).toBe(false);
    expect(customFieldSchema.safeParse({ entity: 'client', label: 'Blood group', type: 'choice', options: ['A+', 'a+'] }).success).toBe(false);
    expect(customFieldSchema.parse({ entity: 'client', label: 'Notes', type: 'text', options: ['x'] }).options).toEqual([]);
  });
});
