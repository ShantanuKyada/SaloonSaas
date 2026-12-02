import { checkCustomValues, formatCustomValue, type CustomFieldDto, type CustomFieldEntity, type CustomValues } from '@salon/shared';
import { useQuery } from '@tanstack/react-query';
import { DateInput, Field, Input, Select, Textarea } from '@/components/ui/form';
import { api, ApiError } from '@/lib/api';
import { fmtDay } from '@/lib/format';
import { cn } from '@/lib/utils';

// A business's own fields on clients and appointments (Settings → Custom fields): the boxes on the forms, and the
// answers on the client and appointment screens. The API checks every answer; the form runs the same check first so
// it can point at the box that needs attention.

/** Answers as the form holds them: text for boxes and lists, true/false/null for yes-or-no. */
export type CustomAnswers = Record<string, string | boolean | null>;

/** The business's fields in use (or all of them, archived too, to show answers already given). */
export function useCustomFields(entity: CustomFieldEntity, opts: { includeArchived?: boolean; enabled?: boolean } = {}) {
  return useQuery({
    queryKey: ['custom-fields', entity, opts.includeArchived ?? false],
    queryFn: () => api.get<CustomFieldDto[]>('/custom-fields', { entity, includeArchived: opts.includeArchived ? 'true' : undefined }),
    staleTime: 60_000,
    enabled: opts.enabled ?? true,
  });
}

/** What the form starts with: the stored answer for each field in use, as its box holds it. */
export function startingAnswers(fields: readonly CustomFieldDto[], stored: CustomValues | undefined): CustomAnswers {
  const out: CustomAnswers = {};
  for (const f of fields) {
    const v = stored?.[f.key];
    out[f.key] = f.type === 'yes_no' ? (typeof v === 'boolean' ? v : null) : v === undefined ? '' : String(v);
  }
  return out;
}

/** Field-level problems before sending ({} when all is well). */
export function checkAnswers(fields: readonly CustomFieldDto[], answers: CustomAnswers, stored?: CustomValues): Record<string, string> {
  return checkCustomValues(fields, answers, stored).errors;
}

/** The API's field-level problems (customValues.<key>), keyed by field. */
export function customFieldErrors(error: unknown): Record<string, string> {
  if (!(error instanceof ApiError)) return {};
  const out: Record<string, string> = {};
  for (const [path, message] of Object.entries(error.fieldErrors)) if (path.startsWith('customValues.')) out[path.slice('customValues.'.length)] = message;
  return out;
}

/** The boxes for a business's own fields, laid out two to a row (long answers take the full row). */
export function CustomFieldInputs({ fields, answers, onChange, errors, className }: { fields: readonly CustomFieldDto[]; answers: CustomAnswers; onChange: (answers: CustomAnswers) => void; errors: Record<string, string>; className?: string }) {
  if (fields.length === 0) return null;
  const set = (key: string, value: string | boolean | null) => onChange({ ...answers, [key]: value });
  return (
    <div className={cn('grid gap-4 sm:grid-cols-2', className)}>
      {fields.map((f) => {
        const value = answers[f.key];
        const text = typeof value === 'string' ? value : '';
        return (
          <Field key={f.id} label={f.label} required={f.required} optional={!f.required} error={errors[f.key]} className={f.type === 'long_text' ? 'sm:col-span-2' : undefined}>
            {f.type === 'long_text' ? (
              <Textarea rows={2} maxLength={2000} value={text} onChange={(e) => set(f.key, e.target.value)} />
            ) : f.type === 'number' ? (
              <Input inputMode="decimal" autoComplete="off" value={text} onChange={(e) => set(f.key, e.target.value)} />
            ) : f.type === 'date' ? (
              <DateInput value={text} onChange={(e) => set(f.key, e.target.value)} />
            ) : f.type === 'yes_no' ? (
              <Select value={value === true ? 'yes' : value === false ? 'no' : ''} onChange={(e) => set(f.key, e.target.value === '' ? null : e.target.value === 'yes')}>
                <option value="">{f.required ? 'Choose…' : 'Not answered'}</option>
                <option value="yes">Yes</option>
                <option value="no">No</option>
              </Select>
            ) : f.type === 'choice' ? (
              <Select value={text} onChange={(e) => set(f.key, e.target.value)}>
                <option value="">{f.required ? 'Choose…' : 'Not answered'}</option>
                {f.options.map((o) => <option key={o} value={o}>{o}</option>)}
                {/* A choice since taken off the list stays on records that have it, until changed. */}
                {text && !f.options.includes(text) && <option value={text}>{text} (no longer offered)</option>}
              </Select>
            ) : (
              <Input maxLength={200} autoComplete="off" value={text} onChange={(e) => set(f.key, e.target.value)} />
            )}
          </Field>
        );
      })}
    </div>
  );
}

/** The answers given, in the business's order; fields without an answer are left out. */
export function CustomAnswerList({ fields, values, timezone, className }: { fields: readonly CustomFieldDto[]; values: CustomValues | undefined; timezone: string; className?: string }) {
  const answered = fields.filter((f) => values?.[f.key] !== undefined && values[f.key] !== '');
  if (answered.length === 0) return null;
  const show = (f: CustomFieldDto) => (f.type === 'date' ? fmtDay(String(values![f.key]), timezone, true) : formatCustomValue(f, values![f.key]));
  return (
    <dl className={cn('space-y-1.5 text-sm', className)}>
      {answered.map((f) =>
        f.type === 'long_text' ? (
          <div key={f.id}>
            <dt className="text-muted">{f.label}</dt>
            <dd className="mt-0.5 whitespace-pre-wrap font-medium">{show(f)}</dd>
          </div>
        ) : (
          <div key={f.id} className="flex justify-between gap-4">
            <dt className="text-muted">{f.label}</dt>
            <dd className="text-right font-medium">{show(f)}</dd>
          </div>
        ),
      )}
    </dl>
  );
}
