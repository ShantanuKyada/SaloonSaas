import { CUSTOM_FIELD_TYPE_LABELS, CUSTOM_FIELD_TYPES, lc, MAX_CUSTOM_FIELDS, type CustomFieldDto, type CustomFieldEntity, type CustomFieldType } from '@salon/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Archive, ArchiveRestore, ArrowDown, ArrowUp, Pencil, Plus } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { toastError } from '@/app/providers';
import { useCustomFields } from '@/components/common/CustomFields';
import { Button, IconButton } from '@/components/ui/button';
import { Badge, Card, CardHeader, ErrorState, Skeleton } from '@/components/ui/display';
import { Field, FormError, Input, Select, Switch, Textarea } from '@/components/ui/form';
import { Modal, useConfirm } from '@/components/ui/overlay';
import { api, ApiError } from '@/lib/api';
import { friendlyError } from '@/lib/errors';
import { useWording } from '@/lib/wording';

// Settings → Custom fields: the business's own fields on clients and appointments ("Allergies", "Matter number").
// Each kind has its own list, in the order the forms show them. Archiving hides a field and keeps the answers given.

export function CustomFieldsPanel() {
  const w = useWording();
  const client = lc(w.client);
  return (
    <div className="space-y-5">
      <FieldList
        entity="client"
        title={`${w.client} fields`}
        description={`Extra things you record about each ${client}, such as allergies or how they heard of you. They appear on the ${client} form and the ${client}’s page.`}
        requiredHint={`Must be filled in on the ${client} form. Adding someone quickly while booking still only needs a name and mobile number.`}
      />
      <FieldList
        entity="appointment"
        title="Appointment fields"
        description="Extra details taken when booking, such as who referred them or a reference number. They appear on the booking form and the appointment."
        requiredHint={`Must be filled in when booking from the appointment form. Walk-ins and online bookings by ${lc(w.clients)} skip them; fill them in later on the appointment.`}
      />
    </div>
  );
}

function FieldList({ entity, title, description, requiredHint }: { entity: CustomFieldEntity; title: string; description: string; requiredHint: string }) {
  const queryClient = useQueryClient();
  const confirm = useConfirm();
  const q = useCustomFields(entity, { includeArchived: true });
  const [editing, setEditing] = useState<CustomFieldDto | 'new' | null>(null);
  const all = q.data ?? [];
  const active = all.filter((f) => f.status === 'active');
  const archived = all.filter((f) => f.status === 'archived');
  const full = active.length >= MAX_CUSTOM_FIELDS;
  const refresh = () => queryClient.invalidateQueries({ queryKey: ['custom-fields'] });

  const move = useMutation({
    mutationFn: (ids: string[]) => api.put<CustomFieldDto[]>('/custom-fields/order', { entity, ids }),
    onSuccess: refresh,
    onError: toastError,
  });
  const setStatus = useMutation({
    mutationFn: ({ field, status }: { field: CustomFieldDto; status: 'active' | 'archived' }) => api.patch<CustomFieldDto>(`/custom-fields/${field.id}`, { status }),
    onSuccess: async (f) => {
      await refresh();
      toast.success(f.status === 'archived' ? `“${f.label}” archived` : `“${f.label}” is back on the form`);
    },
    onError: toastError,
  });
  const swap = (i: number, j: number) => {
    const ids = active.map((f) => f.id);
    [ids[i], ids[j]] = [ids[j]!, ids[i]!];
    move.mutate(ids);
  };
  const archive = async (field: CustomFieldDto) => {
    const ok = await confirm({
      title: `Archive “${field.label}”?`,
      body: 'It comes off the form. Answers already given are kept, and come back if you bring the field back.',
      confirmLabel: 'Archive field',
    });
    if (ok) setStatus.mutate({ field, status: 'archived' });
  };

  return (
    <Card>
      <CardHeader
        title={title}
        description={description}
        actions={<Button size="sm" icon={<Plus className="size-4" />} disabled={full || q.isLoading} onClick={() => setEditing('new')}>Add field</Button>}
      />
      {q.isLoading && <Skeleton className="h-24" />}
      {q.isError && <ErrorState error={q.error} onRetry={() => void q.refetch()} compact />}
      {q.data && active.length === 0 && <p className="rounded-lg bg-surface-2 px-3 py-2.5 text-sm text-muted">No fields yet. The form shows only the usual details.</p>}
      {active.length > 0 && (
        <ul className="divide-y divide-line rounded-xl border border-line" aria-label={title}>
          {active.map((f, i) => (
            <li key={f.id} className="flex items-center gap-3 px-3 py-2.5">
              <div className="min-w-0 flex-1">
                <p className="flex flex-wrap items-center gap-2 text-sm font-medium text-fg">
                  {f.label}
                  {f.required && <Badge tone="primary">Required</Badge>}
                </p>
                <p className="truncate text-xs text-muted">
                  {CUSTOM_FIELD_TYPE_LABELS[f.type]}
                  {f.type === 'choice' && `: ${f.options.join(', ')}`}
                </p>
              </div>
              <div className="flex shrink-0 items-center">
                <IconButton label={`Move “${f.label}” up`} size="sm" disabled={i === 0 || move.isPending} onClick={() => swap(i, i - 1)}><ArrowUp className="size-4" /></IconButton>
                <IconButton label={`Move “${f.label}” down`} size="sm" disabled={i === active.length - 1 || move.isPending} onClick={() => swap(i, i + 1)}><ArrowDown className="size-4" /></IconButton>
                <IconButton label={`Edit “${f.label}”`} size="sm" onClick={() => setEditing(f)}><Pencil className="size-4" /></IconButton>
                <IconButton label={`Archive “${f.label}”`} size="sm" onClick={() => void archive(f)}><Archive className="size-4" /></IconButton>
              </div>
            </li>
          ))}
        </ul>
      )}
      {q.data && <p className="mt-2 text-xs text-muted">{active.length} of {MAX_CUSTOM_FIELDS} in use{full ? '. Archive a field to add another.' : '.'}</p>}
      {archived.length > 0 && (
        <details className="mt-4">
          <summary className="cursor-pointer text-sm font-medium text-primary">Archived ({archived.length})</summary>
          <ul className="mt-2 divide-y divide-line rounded-xl border border-line">
            {archived.map((f) => (
              <li key={f.id} className="flex items-center gap-3 px-3 py-2">
                <div className="min-w-0 flex-1">
                  <p className="text-sm text-fg">{f.label}</p>
                  <p className="text-xs text-muted">{CUSTOM_FIELD_TYPE_LABELS[f.type]} · answers kept</p>
                </div>
                <Button size="sm" variant="outline" icon={<ArchiveRestore className="size-4" />} disabled={full} loading={setStatus.isPending && setStatus.variables?.field.id === f.id} onClick={() => setStatus.mutate({ field: f, status: 'active' })}>Bring back</Button>
              </li>
            ))}
          </ul>
        </details>
      )}
      {editing && <FieldDialog entity={entity} field={editing === 'new' ? null : editing} requiredHint={requiredHint} onClose={() => setEditing(null)} />}
    </Card>
  );
}

/** Add a field, or change one's label, choices and whether it is required. Its kind of answer is fixed once added. */
function FieldDialog({ entity, field, requiredHint, onClose }: { entity: CustomFieldEntity; field: CustomFieldDto | null; requiredHint: string; onClose: () => void }) {
  const queryClient = useQueryClient();
  const [label, setLabel] = useState(field?.label ?? '');
  const [type, setType] = useState<CustomFieldType>(field?.type ?? 'text');
  const [choices, setChoices] = useState((field?.options ?? []).join('\n'));
  const [required, setRequired] = useState(field?.required ?? false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const options = choices.split('\n').map((c) => c.trim()).filter(Boolean);

  const save = useMutation({
    mutationFn: () =>
      field
        ? api.patch<CustomFieldDto>(`/custom-fields/${field.id}`, { label, required, ...(field.type === 'choice' ? { options } : {}) })
        : api.post<CustomFieldDto>('/custom-fields', { entity, label, type, required, options: type === 'choice' ? options : [] }),
    onSuccess: async (f) => {
      await queryClient.invalidateQueries({ queryKey: ['custom-fields'] });
      toast.success(field ? `“${f.label}” saved` : `“${f.label}” added`);
      onClose();
    },
    onError: (e) => {
      const fieldErrors = e instanceof ApiError ? e.fieldErrors : {};
      setErrors({ label: fieldErrors.label ?? '', options: Object.entries(fieldErrors).find(([p]) => p.startsWith('options'))?.[1] ?? '' });
    },
  });
  const submit = () => {
    const problems: Record<string, string> = {};
    if (!label.trim()) problems.label = 'Give the field a name';
    if (type === 'choice' && options.length === 0) problems.options = 'Add at least one choice';
    else if (new Set(options.map((o) => o.toLowerCase())).size !== options.length) problems.options = 'Each choice only once';
    setErrors(problems);
    if (Object.keys(problems).length === 0) save.mutate();
  };
  const err = save.error && !errors.label && !errors.options ? friendlyError(save.error).message : null;

  return (
    <Modal open onOpenChange={(o) => !o && onClose()} title={field ? 'Edit field' : 'Add field'} persistent
      footer={<><Button variant="outline" onClick={onClose}>Cancel</Button><Button loading={save.isPending} onClick={submit}>{field ? 'Save field' : 'Add field'}</Button></>}>
      <form className="space-y-4" noValidate onSubmit={(e) => { e.preventDefault(); submit(); }}>
        <FormError message={err} />
        <Field label="Label" required error={errors.label} hint="What the form asks, e.g. “Allergies” or “Referred by”.">
          <Input autoFocus maxLength={60} value={label} onChange={(e) => setLabel(e.target.value)} />
        </Field>
        <Field label="Kind of answer" hint={field ? 'Fixed once the field is added, so answers already given stay valid.' : undefined}>
          <Select value={type} disabled={!!field} onChange={(e) => setType(e.target.value as CustomFieldType)}>
            {CUSTOM_FIELD_TYPES.map((t) => <option key={t} value={t}>{CUSTOM_FIELD_TYPE_LABELS[t]}</option>)}
          </Select>
        </Field>
        {type === 'choice' && (
          <Field label="Choices" required error={errors.options} hint={field ? 'One per line. A choice you remove stays on records that already have it.' : 'One per line.'}>
            <Textarea rows={5} value={choices} onChange={(e) => setChoices(e.target.value)} placeholder={'A+\nB+\nO+'} />
          </Field>
        )}
        <Switch checked={required} onCheckedChange={setRequired} label="Required" description={requiredHint} />
      </form>
    </Modal>
  );
}
