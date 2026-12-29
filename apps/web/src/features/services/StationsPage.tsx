import type { ResourceTypeDto, ServiceDto } from '@salon/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Armchair, MoreHorizontal, Pencil, Plus, Trash2 } from 'lucide-react';
import { useMemo, useState } from 'react';
import { toast } from 'sonner';
import { toastError } from '@/app/providers';
import { Button, IconButton } from '@/components/ui/button';
import { Card, EmptyState, ErrorState, InlineNotice, PageHeader, Skeleton } from '@/components/ui/display';
import { Checkbox, Field, FormError, Input } from '@/components/ui/form';
import { Drawer, Menu, useConfirm } from '@/components/ui/overlay';
import { api, ApiError } from '@/lib/api';
import { useCan } from '@/lib/auth';
import { useBranch } from '@/lib/branch';
import { friendlyError } from '@/lib/errors';
import { qk, usePlaces, useServices } from '@/lib/queries';
import { useWording } from '@/lib/wording';

const SUGGESTIONS = ['Hair chair', 'Hair wash basin', 'Facial bed', 'Pedicure station', 'Manicure table', 'Makeup station', 'Spa room'];

/** How many chairs, beds and stations each branch has, so it never books more services at once than it has places. */
export function Component() {
  const w = useWording();
  const manage = useCan()('services.manage');
  const confirm = useConfirm();
  const client = useQueryClient();
  const { branches } = useBranch();
  const q = usePlaces();
  const services = useServices(undefined, { includeInactive: true });
  const [editing, setEditing] = useState<ResourceTypeDto | 'new' | null>(null);
  const remove = useMutation({
    mutationFn: (id: string) => api.delete(`/resources/${id}`),
    onSuccess: () => { void client.invalidateQueries({ queryKey: qk.places }); void client.invalidateQueries({ queryKey: ['services'] }); toast.success('Removed'); },
    onError: toastError,
  });
  const branchName = (id: string) => branches.find((b) => b.id === id)?.name ?? 'Another branch';
  // Same order as the branch switcher, whatever order the numbers were saved in.
  const branchOrder = (q: ResourceTypeDto['quantities']) => [...q].sort((a, b) => branches.findIndex((x) => x.id === a.branchId) - branches.findIndex((x) => x.id === b.branchId));
  const serviceNames = (ids: string[]) => (services.data ?? []).filter((s) => ids.includes(s.id)).map((s) => s.name);

  return (
    <div>
      <PageHeader
        title={w.resources}
        description="How many chairs, beds and stations each branch has. A branch never books more services at once than it has places for them."
        actions={manage && <Button icon={<Plus className="size-4" />} onClick={() => setEditing('new')}>Add chair or station</Button>}
      />
      <InlineNotice tone="info" title="How it works">
        15 stylists but 8 hair chairs? Add “Hair chair”, enter 8 for the branch and tick the services done on it. Booking then never puts a 9th of those services in the same time, and the free times it offers skip the full ones. A chair stays in use until the service’s clean-up time ends. Leave a branch empty for no limit there.
      </InlineNotice>
      <div className="mt-4">
        {q.isLoading && <div role="status" aria-label="Loading chairs and stations" className="space-y-2"><Skeleton className="h-16" /><Skeleton className="h-16" /></div>}
        {q.isError && <ErrorState error={q.error} onRetry={() => void q.refetch()} />}
        {q.data && q.data.length === 0 && (
          <Card>
            <EmptyState icon={<Armchair className="size-6" />} title="No chairs or stations yet" description="Every branch can take as many bookings at once as it has free team members. Add your chairs, beds and stations to set a limit." action={manage && <Button onClick={() => setEditing('new')}>Add chair or station</Button>} />
          </Card>
        )}
        {q.data && q.data.length > 0 && (
          <Card padded={false}>
            <ul className="divide-y divide-line">
              {q.data.map((t) => {
                const names = serviceNames(t.serviceIds);
                return (
                  <li key={t.id} className="flex items-start gap-3 px-4 py-3">
                    <button type="button" className="min-w-0 flex-1 text-left disabled:cursor-default" disabled={!manage} onClick={() => setEditing(t)}>
                      <p className="font-medium">{t.name}</p>
                      <p className="text-sm text-muted">
                        {t.quantities.length ? branchOrder(t.quantities).map((x) => `${x.quantity} at ${branchName(x.branchId)}`).join(' · ') : 'No limit set at any branch'}
                      </p>
                      <p className="mt-0.5 truncate text-xs text-muted">{names.length ? `Needed by ${names.join(', ')}` : 'No services need it yet'}</p>
                    </button>
                    {manage && (
                      <Menu label={`Actions for ${t.name}`} trigger={<IconButton label={`Actions for ${t.name}`} size="sm"><MoreHorizontal className="size-5" /></IconButton>} items={[
                        { label: 'Edit', icon: <Pencil className="size-4" />, onSelect: () => setEditing(t) },
                        { label: 'Remove', icon: <Trash2 className="size-4" />, tone: 'danger', onSelect: async () => { if (await confirm({ title: `Remove “${t.name}”?`, body: `${names.length} service${names.length === 1 ? '' : 's'} will no longer need one, so there is no limit on them. Bookings already made are not affected.`, confirmLabel: 'Remove', cancelLabel: 'Keep it', tone: 'danger' })) remove.mutate(t.id); } },
                      ]} />
                    )}
                  </li>
                );
              })}
            </ul>
          </Card>
        )}
      </div>
      {editing && <PlaceDrawer place={editing === 'new' ? null : editing} all={q.data ?? []} services={(services.data ?? []).filter((s) => s.status !== 'archived')} onClose={() => setEditing(null)} />}
    </div>
  );
}

function PlaceDrawer({ place, all, services, onClose }: { place: ResourceTypeDto | null; all: ResourceTypeDto[]; services: ServiceDto[]; onClose: () => void }) {
  const client = useQueryClient();
  const { branches } = useBranch();
  const [name, setName] = useState(place?.name ?? '');
  const [counts, setCounts] = useState<Record<string, string>>(() => Object.fromEntries(branches.map((b) => [b.id, String(place?.quantities.find((x) => x.branchId === b.id)?.quantity ?? '')])));
  const [picked, setPicked] = useState<string[]>(place?.serviceIds ?? []);
  const [error, setError] = useState<string | null>(null);
  const [nameError, setNameError] = useState<string | undefined>();
  const otherOwner = useMemo(() => new Map(all.filter((t) => t.id !== place?.id).flatMap((t) => t.serviceIds.map((id) => [id, t.name] as const))), [all, place?.id]);
  const groups = useMemo(() => {
    const m = new Map<string, ServiceDto[]>();
    for (const s of services) m.set(s.categoryName, [...(m.get(s.categoryName) ?? []), s]);
    return [...m.entries()];
  }, [services]);
  const badCount = branches.find((b) => counts[b.id] !== '' && !(Number.isInteger(Number(counts[b.id])) && Number(counts[b.id]) >= 0 && Number(counts[b.id]) <= 500));
  const save = useMutation({
    mutationFn: () => {
      const body = { name: name.trim(), quantities: branches.map((b) => ({ branchId: b.id, quantity: counts[b.id] === '' ? null : Number(counts[b.id]) })), serviceIds: picked };
      return place ? api.put<ResourceTypeDto>(`/resources/${place.id}`, body) : api.post<ResourceTypeDto>('/resources', body);
    },
    onSuccess: (t) => { void client.invalidateQueries({ queryKey: qk.places }); void client.invalidateQueries({ queryKey: ['services'] }); toast.success(place ? `${t.name} saved` : `${t.name} added`); onClose(); },
    onError: (e) => {
      if (e instanceof ApiError && e.fieldErrors.name) setNameError(e.fieldErrors.name);
      setError(friendlyError(e).message);
    },
  });
  const submit = (e?: React.FormEvent) => {
    e?.preventDefault();
    setError(null);
    if (name.trim().length < 2) { setNameError('At least 2 characters'); return; }
    if (badCount) { setError(`Enter a whole number from 0 to 500 for ${badCount.name}, or leave it empty for no limit.`); return; }
    save.mutate();
  };
  const toggle = (ids: string[], on: boolean) => setPicked((p) => (on ? [...new Set([...p, ...ids])] : p.filter((x) => !ids.includes(x))));

  return (
    <Drawer open onOpenChange={(o) => !o && onClose()} title={place ? `Edit ${place.name}` : 'Add chair or station'} size="lg" persistent footer={<><Button variant="outline" onClick={onClose}>Cancel</Button><Button onClick={() => submit()} loading={save.isPending}>{place ? 'Save changes' : 'Add'}</Button></>}>
      <form onSubmit={submit} className="space-y-5" noValidate>
        <FormError message={error} />
        <Field label="Name" required error={nameError} hint="What the front desk will read, e.g. “No Hair chair is free at 11:00 AM”.">
          <Input autoFocus value={name} maxLength={60} placeholder="e.g. Hair chair" onChange={(e) => { setName(e.target.value); setNameError(undefined); }} />
        </Field>
        {!place && (
          <div className="-mt-2 flex flex-wrap gap-2" aria-label="Suggestions">
            {SUGGESTIONS.filter((s) => !all.some((t) => t.name.toLowerCase() === s.toLowerCase())).map((s) => (
              <button key={s} type="button" onClick={() => { setName(s); setNameError(undefined); }} className="rounded-full border border-line px-3 py-1 text-sm hover:border-primary/50 max-md:min-h-10">{s}</button>
            ))}
          </div>
        )}

        <fieldset>
          <legend className="text-sm font-semibold">How many at each branch?</legend>
          <p className="mb-2 text-xs text-muted">Leave empty for no limit at that branch. 0 means the branch has none, so these services can’t be booked there.</p>
          <ul className="space-y-2">
            {branches.map((b) => (
              <li key={b.id} className="flex items-center gap-3">
                <label htmlFor={`count-${b.id}`} className="min-w-0 flex-1 text-sm">{b.name}</label>
                <Input id={`count-${b.id}`} className="w-28" type="number" inputMode="numeric" min={0} max={500} step={1} placeholder="No limit" value={counts[b.id] ?? ''} onChange={(e) => setCounts((c) => ({ ...c, [b.id]: e.target.value }))} />
              </li>
            ))}
          </ul>
        </fieldset>

        <fieldset>
          <legend className="text-sm font-semibold">Services done on it</legend>
          <p className="mb-2 text-xs text-muted">A service needs one place while it is done. Choosing a service here moves it from any other chair or station.</p>
          {groups.length === 0 && <p className="text-sm text-muted">Add services first.</p>}
          <div className="space-y-4">
            {groups.map(([category, rows]) => {
              const ids = rows.map((s) => s.id);
              const on = ids.filter((id) => picked.includes(id)).length;
              return (
                <div key={category} className="rounded-lg border border-line p-3">
                  <Checkbox checked={on === 0 ? false : on === ids.length ? true : 'indeterminate'} onCheckedChange={(v) => toggle(ids, v)} label={<span className="font-medium">{category}</span>} />
                  <ul className="mt-2 grid gap-1.5 pl-6 sm:grid-cols-2">
                    {rows.map((s) => (
                      <li key={s.id}>
                        <Checkbox checked={picked.includes(s.id)} onCheckedChange={(v) => toggle([s.id], v)} label={s.name} description={otherOwner.has(s.id) && !picked.includes(s.id) ? `Now: ${otherOwner.get(s.id)}` : undefined} />
                      </li>
                    ))}
                  </ul>
                </div>
              );
            })}
          </div>
        </fieldset>
      </form>
    </Drawer>
  );
}
