import { zodResolver } from '@hookform/resolvers/zod';
import { MEMBERSHIP_MONTHS, membershipPlanSchema, type MemberRowDto, type MembershipPlanDto } from '@salon/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Archive, ArchiveRestore, Crown, Gift, MoreHorizontal, Pencil, Percent, Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { Link } from 'react-router';
import { toast } from 'sonner';
import type { z } from 'zod';
import { toastError } from '@/app/providers';
import { Money, useMoney } from '@/components/common/badges';
import { MultiSelectList } from '@/components/common/MultiSelectList';
import { Button, IconButton } from '@/components/ui/button';
import { Badge, Card, EmptyState, ErrorState, InlineNotice, PageHeader, Skeleton, type Tone } from '@/components/ui/display';
import { Field, FormError, Input, MoneyInput, SearchInput, Segmented, Select, Switch, Textarea } from '@/components/ui/form';
import { Drawer, Menu, useConfirm } from '@/components/ui/overlay';
import { DataTable } from '@/components/ui/table';
import { api, ApiError } from '@/lib/api';
import { useCan } from '@/lib/auth';
import { useBranch } from '@/lib/branch';
import { friendlyError } from '@/lib/errors';
import { fmtDay, monthsLabel } from '@/lib/format';
import { qk, useServices } from '@/lib/queries';

type FormIn = z.input<typeof membershipPlanSchema>;
type FormOut = z.output<typeof membershipPlanSchema>;

const STATE: Record<MemberRowDto['state'], { label: string; tone: Tone }> = {
  current: { label: 'Member', tone: 'success' },
  renewal: { label: 'Renewed, starts later', tone: 'info' },
  ended: { label: 'Ended', tone: 'neutral' },
  cancelled: { label: 'Cancelled', tone: 'neutral' },
};

/** Memberships: plans customers buy for a time, with a member discount, free services and rewards for spending. */
export function Component() {
  const [view, setView] = useState<'plans' | 'members' | 'archived'>('plans');
  return (
    <div>
      <PageHeader title="Memberships" description="Plans your regular customers buy for a time, with perks: a discount, free services, and more free services when they spend." />
      <div className="mb-4"><Segmented label="What to show" value={view} onChange={setView} options={[{ value: 'plans', label: 'Plans' }, { value: 'members', label: 'Members' }, { value: 'archived', label: 'Archived plans' }]} /></div>
      {view === 'members' ? <Members /> : <Plans archived={view === 'archived'} />}
    </div>
  );
}

function Plans({ archived }: { archived: boolean }) {
  const manage = useCan()('packages.manage');
  const confirm = useConfirm();
  const client = useQueryClient();
  const [editing, setEditing] = useState<MembershipPlanDto | 'new' | null>(null);
  const q = useQuery({ queryKey: [...qk.memberships, 'plans', archived ? 'archived' : 'current'], queryFn: () => api.get<MembershipPlanDto[]>('/memberships/plans', archived ? { archived: 'true' } : undefined) });
  const changed = () => { void client.invalidateQueries({ queryKey: qk.memberships }); void client.invalidateQueries({ queryKey: qk.offers }); };
  const archive = useMutation({ mutationFn: (p: MembershipPlanDto) => api.delete(`/memberships/plans/${p.id}`), onSuccess: (_, p) => { changed(); toast.success(`${p.name} archived`, { description: 'Current members keep their perks until their membership ends.' }); }, onError: toastError });
  const restore = useMutation({ mutationFn: (p: MembershipPlanDto) => api.post<MembershipPlanDto>(`/memberships/plans/${p.id}/restore`), onSuccess: (p) => { changed(); toast.success(`${p.name} is on sale again`); }, onError: toastError });

  return (
    <>
      {!archived && manage && (
        <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
          <InlineNotice tone="info" title="How memberships work">
            Sell a plan on the bill like a package. While it runs, the member discount comes off their services by itself, their free services can be used like package sessions, and spending unlocks more free services. A member can renew in the last 30 days; the renewal starts when the current one ends.
          </InlineNotice>
          <Button icon={<Plus className="size-4" />} onClick={() => setEditing('new')}>Create plan</Button>
        </div>
      )}
      {q.isLoading && <div role="status" aria-label="Loading membership plans" className="grid gap-3 md:grid-cols-2"><Skeleton className="h-48" /><Skeleton className="h-48" /></div>}
      {q.isError && <ErrorState error={q.error} onRetry={() => void q.refetch()} />}
      {q.data && q.data.length === 0 && (archived
        ? <Card><EmptyState title="No archived plans" description="Plans you archive appear here, so you can sell them again." /></Card>
        : <Card><EmptyState icon={<Crown className="size-6" />} title="No membership plans yet" description="Create a plan such as “Gold: ₹5,000 a year, 10% off every service, 2 free hair spas, a free facial after ₹10,000 spent”." action={manage && <Button onClick={() => setEditing('new')}>Create plan</Button>} /></Card>)}
      <ul className="grid gap-3 md:grid-cols-2">
        {q.data?.map((p) => (
          <li key={p.id}>
            <Card className="h-full">
              <div className="flex items-start gap-3">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="font-semibold">{p.name}</h2>
                    {p.status === 'active' ? <Badge tone="success">On sale</Badge> : p.status === 'inactive' ? <Badge tone="neutral">Paused</Badge> : <Badge tone="neutral">Archived</Badge>}
                  </div>
                  <p className="mt-1 text-xl font-semibold"><Money value={p.price} /><span className="ml-1.5 text-sm font-normal text-muted">for {monthsLabel(p.months)}</span></p>
                  <ul className="mt-2 space-y-1 text-sm">
                    {p.discountBp ? <li className="flex items-center gap-2"><Percent className="size-4 shrink-0 text-primary" aria-hidden />{p.discountBp / 100}% off every service</li> : null}
                    {p.items.map((i) => <li key={i.serviceId} className="flex items-center gap-2"><Gift className="size-4 shrink-0 text-primary" aria-hidden />{i.quantity} × {i.serviceName} free</li>)}
                    {p.rewards.map((r) => <li key={r.id} className="flex items-center gap-2"><Crown className="size-4 shrink-0 text-primary" aria-hidden /><span>Spend <Money value={r.spendThreshold} />: {r.quantity} × {r.serviceName} free</span></li>)}
                    {!p.discountBp && !p.items.length && !p.rewards.length && <li className="text-muted">No perks yet. Edit the plan to add some.</li>}
                  </ul>
                  <p className="mt-2 text-xs text-muted">{p.activeMembers} {p.activeMembers === 1 ? 'member' : 'members'} now · {p.soldCount} sold{p.saleLimitTotal ? ` of ${p.saleLimitTotal}` : ''}</p>
                </div>
                {manage && !archived && (
                  <Menu label={`Actions for ${p.name}`} trigger={<IconButton label={`Actions for ${p.name}`} size="sm"><MoreHorizontal className="size-5" /></IconButton>} items={[
                    { label: 'Edit', icon: <Pencil className="size-4" />, onSelect: () => setEditing(p) },
                    { label: 'Archive', icon: <Archive className="size-4" />, tone: 'danger', onSelect: async () => { if (await confirm({ title: `Archive “${p.name}”?`, body: 'It can no longer be sold. Current members keep their discount, free services and rewards until their membership ends. You can sell it again from Archived plans.', confirmLabel: 'Archive plan', cancelLabel: 'Keep plan', tone: 'danger' })) archive.mutate(p); } },
                  ]} />
                )}
                {manage && archived && <Button size="sm" variant="outline" icon={<ArchiveRestore className="size-4" />} loading={restore.isPending && restore.variables?.id === p.id} onClick={() => restore.mutate(p)}>Restore</Button>}
              </div>
            </Card>
          </li>
        ))}
      </ul>
      {editing && <PlanDrawer plan={editing === 'new' ? null : editing} onClose={() => setEditing(null)} onSaved={changed} />}
    </>
  );
}

function Members() {
  const { timezone } = useBranch();
  const [state, setState] = useState<'current' | 'renewal' | 'ended'>('current');
  const [search, setSearch] = useState('');
  const q = useQuery({ queryKey: [...qk.memberships, 'members', state, search], queryFn: () => api.get<MemberRowDto[]>('/memberships/members', { state, search: search.trim() || undefined }) });
  return (
    <>
      <div className="mb-3 flex flex-wrap items-center gap-3">
        <Segmented label="Which members" size="sm" value={state} onChange={setState} options={[{ value: 'current', label: 'Members now' }, { value: 'renewal', label: 'Renewed ahead' }, { value: 'ended', label: 'Ended (last year)' }]} />
        <SearchInput className="w-full sm:w-64" aria-label="Search members" placeholder="Name or mobile" value={search} onChange={setSearch} />
      </div>
      <Card padded={false}>
        <DataTable
          caption="Members"
          rows={q.data ?? []}
          rowKey={(r) => r.id}
          loading={q.isLoading}
          loadingLabel="Loading members"
          error={q.error}
          onRetry={() => void q.refetch()}
          empty={<EmptyState icon={<Crown className="size-6" />} title={state === 'current' ? 'No members yet' : state === 'renewal' ? 'No renewals waiting to start' : 'No memberships ended in the last year'} description={state === 'current' ? 'Sell a membership on a customer’s bill to make them a member.' : undefined} />}
          columns={[
            { key: 'name', header: 'Customer', mobile: 'title', cell: (r) => <Link className="font-medium text-primary hover:underline" to={`/customers/${r.customerId}`}>{r.customerName}</Link> },
            { key: 'phone', header: 'Mobile', hideBelow: 'md', cell: (r) => r.customerPhone ?? '—' },
            { key: 'plan', header: 'Plan', cell: (r) => <span className="inline-flex flex-wrap items-center gap-2">{r.planName}<Badge tone={STATE[r.state].tone}>{STATE[r.state].label}</Badge></span> },
            { key: 'dates', header: 'Runs', mobile: 'meta', cell: (r) => `${fmtDay(r.startsAt, timezone, true)} – ${fmtDay(r.expiresAt, timezone, true)}` },
            { key: 'spend', header: 'Spent as a member', align: 'right', cell: (r) => <Money value={r.spend} /> },
          ]}
        />
      </Card>
    </>
  );
}

function PlanDrawer({ plan, onClose, onSaved }: { plan: MembershipPlanDto | null; onClose: () => void; onSaved: () => void }) {
  const { branches } = useBranch();
  const money = useMoney();
  const services = useServices();
  const [error, setError] = useState<string | null>(null);
  const form = useForm<FormIn, unknown, FormOut>({
    resolver: zodResolver(membershipPlanSchema),
    defaultValues: {
      code: plan?.code ?? '',
      name: plan?.name ?? '',
      description: plan?.description ?? '',
      price: plan?.price ?? 0,
      taxRateBp: plan?.taxRateBp ?? null,
      months: plan?.months ?? 12,
      discountBp: plan?.discountBp ?? 1000,
      items: plan?.items.map((i) => ({ serviceId: i.serviceId, quantity: i.quantity })) ?? [],
      rewards: plan?.rewards.map((r) => ({ id: r.id, spendThreshold: r.spendThreshold, serviceId: r.serviceId, quantity: r.quantity })) ?? [],
      allBranches: plan?.allBranches ?? true,
      branchIds: plan?.branchIds ?? [],
      saleLimitTotal: plan?.saleLimitTotal ?? null,
      status: plan?.status === 'inactive' ? 'inactive' : 'active',
    },
  });
  const v = form.watch();
  const errors = form.formState.errors;
  const set = <K extends keyof FormIn>(key: K, value: FormIn[K]) => form.setValue(key, value as never, { shouldDirty: true, shouldValidate: form.formState.isSubmitted });
  const items = v.items ?? [];
  const rewards = v.rewards ?? [];
  const all = services.data ?? [];
  const byId = new Map(all.map((s) => [s.id, s]));
  const freeValue = items.reduce((a, i) => a + (byId.get(i.serviceId)?.price ?? 0) * i.quantity, 0);
  const months = [...new Set([...MEMBERSHIP_MONTHS, v.months ?? 12])].sort((a, b) => a - b);

  const save = useMutation({
    mutationFn: (body: FormOut) => (plan ? api.put<MembershipPlanDto>(`/memberships/plans/${plan.id}`, body) : api.post<MembershipPlanDto>('/memberships/plans', body)),
    onSuccess: (p) => { onSaved(); toast.success(plan ? `${p.name} saved` : `${p.name} created`, { description: p.discountBp ? `The ${p.discountBp / 100}% member discount is applied by itself on members’ bills.` : undefined }); onClose(); },
    onError: (e) => {
      if (e instanceof ApiError) for (const [path, message] of Object.entries(e.fieldErrors)) form.setError(path as keyof FormIn, { message });
      setError(friendlyError(e).message);
    },
  });
  const submit = form.handleSubmit((body) => { setError(null); save.mutate(body); });

  return (
    <Drawer open onOpenChange={(o) => !o && onClose()} title={plan ? `Edit ${plan.name}` : 'Create membership plan'} size="lg" persistent footer={<><Button variant="outline" onClick={onClose}>Cancel</Button><Button onClick={submit} loading={save.isPending}>{plan ? 'Save changes' : 'Create plan'}</Button></>}>
      <form onSubmit={submit} className="space-y-6" noValidate>
        <FormError message={error} />
        {plan && plan.activeMembers > 0 && <InlineNotice tone="info">Changes apply to new members. The {plan.activeMembers} current {plan.activeMembers === 1 ? 'member keeps' : 'members keep'} the free services they bought; the discount and rewards follow the plan.</InlineNotice>}
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Plan name" required error={errors.name?.message} className="sm:col-span-2"><Input autoFocus placeholder="e.g. Gold" {...form.register('name')} /></Field>
          <Field label="Short code" required error={errors.code?.message}><Input className="uppercase" placeholder="e.g. GOLD" {...form.register('code')} /></Field>
          <Field label="Lasts" required><Select value={String(v.months ?? 12)} onChange={(e) => set('months', Number(e.target.value))}>{months.map((m) => <option key={m} value={m}>{monthsLabel(m)}</option>)}</Select></Field>
          <Field label="Price" required error={errors.price?.message}><MoneyInput value={v.price ?? 0} onChange={(m) => set('price', m ?? 0)} /></Field>
          <Field label="Tax rate" optional hint="Leave empty to use the salon’s default."><Input type="number" min={0} max={100} step={0.5} suffix="%" value={v.taxRateBp == null ? '' : v.taxRateBp / 100} onChange={(e) => set('taxRateBp', e.target.value === '' ? null : Math.round(Number(e.target.value) * 100))} /></Field>
        </div>

        <fieldset className="space-y-2">
          <legend className="text-sm font-semibold">Member discount</legend>
          <Field label="Discount on every service" optional error={errors.discountBp?.message} hint="Comes off members’ services by itself. Leave empty or 0 for none.">
            <Input className="w-32" type="number" min={0} max={100} step={0.5} suffix="%" value={v.discountBp == null ? '' : v.discountBp / 100} onChange={(e) => set('discountBp', e.target.value === '' ? null : Math.round(Number(e.target.value) * 100))} />
          </Field>
          <p className="text-xs text-muted">For more member offers (say “members: 20% off spa in March”), create an offer for “Members only” under Offers.</p>
        </fieldset>

        <fieldset className="space-y-2">
          <legend className="text-sm font-semibold">Free services included</legend>
          <p className="text-xs text-muted">Used like package sessions during the membership.{freeValue > 0 ? ` Worth ${money(freeValue)} at today’s prices.` : ''}</p>
          <ul className="space-y-2">
            {items.map((item, idx) => (
              <li key={item.serviceId} className="flex items-center gap-3 rounded-lg border border-line p-2.5">
                <span className="min-w-0 flex-1 truncate text-sm font-medium">{byId.get(item.serviceId)?.name ?? 'Service'}</span>
                <label className="flex items-center gap-2 text-sm text-muted">Times<Input type="number" min={1} max={100} className="w-20" aria-label={`Times for ${byId.get(item.serviceId)?.name ?? 'service'}`} value={item.quantity} onChange={(e) => set('items', items.map((x, i) => (i === idx ? { ...x, quantity: Math.max(1, Number(e.target.value) || 1) } : x)))} /></label>
                <IconButton label={`Remove ${byId.get(item.serviceId)?.name ?? 'service'}`} size="sm" onClick={() => set('items', items.filter((_, i) => i !== idx))}><Trash2 className="size-4" /></IconButton>
              </li>
            ))}
          </ul>
          <Select aria-label="Add a free service" value="" onChange={(e) => e.target.value && set('items', [...items, { serviceId: e.target.value, quantity: 1 }])}><option value="">Add a free service…</option>{all.filter((s) => !items.some((i) => i.serviceId === s.id)).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</Select>
          <FormError message={errors.items?.message ?? (errors.items as { root?: { message?: string } } | undefined)?.root?.message} />
        </fieldset>

        <fieldset className="space-y-2">
          <legend className="text-sm font-semibold">Rewards for spending</legend>
          <p className="text-xs text-muted">When a member’s bills during the membership reach an amount, free services are added to their membership. Memberships and packages they buy don’t count.</p>
          <ul className="space-y-2">
            {rewards.map((r, idx) => (
              <li key={r.id ?? `new-${idx}`} className="grid gap-2 rounded-lg border border-line p-2.5 sm:grid-cols-[1fr_1.4fr_auto_auto] sm:items-end">
                <Field label="After spending" error={errors.rewards?.[idx]?.spendThreshold?.message}><MoneyInput aria-label={`Reward ${idx + 1}: after spending`} value={r.spendThreshold} onChange={(m) => set('rewards', rewards.map((x, i) => (i === idx ? { ...x, spendThreshold: m ?? 0 } : x)))} /></Field>
                <Field label="Free service"><Select aria-label={`Reward ${idx + 1}: free service`} value={r.serviceId} onChange={(e) => set('rewards', rewards.map((x, i) => (i === idx ? { ...x, serviceId: e.target.value } : x)))}>{all.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</Select></Field>
                <Field label="Times"><Input aria-label={`Reward ${idx + 1}: times`} type="number" min={1} max={20} className="w-20" value={r.quantity} onChange={(e) => set('rewards', rewards.map((x, i) => (i === idx ? { ...x, quantity: Math.min(20, Math.max(1, Number(e.target.value) || 1)) } : x)))} /></Field>
                <IconButton label={`Remove reward ${idx + 1}`} size="sm" onClick={() => set('rewards', rewards.filter((_, i) => i !== idx))}><Trash2 className="size-4" /></IconButton>
              </li>
            ))}
          </ul>
          {rewards.length < 10 && all.length > 0 && <Button variant="outline" size="sm" icon={<Plus className="size-4" />} onClick={() => set('rewards', [...rewards, { spendThreshold: (rewards.at(-1)?.spendThreshold ?? 0) + 500000, serviceId: all[0]!.id, quantity: 1 }])}>Add a reward</Button>}
        </fieldset>

        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Total available to sell" optional><Input type="number" min={1} value={v.saleLimitTotal ?? ''} onChange={(e) => set('saleLimitTotal', e.target.value === '' ? null : Number(e.target.value))} /></Field>
        </div>
        <Field label="Description" optional hint="Shown to the front desk when they sell it."><Textarea rows={2} {...form.register('description')} /></Field>

        {branches.length > 1 && (
          <fieldset className="space-y-2">
            <legend className="text-sm font-semibold">Where is it sold?</legend>
            <Switch checked={!!v.allBranches} onCheckedChange={(x) => set('allBranches', x)} label="At every branch" description="Members get their perks at every branch either way." />
            {!v.allBranches && <><MultiSelectList items={branches.map((b) => ({ id: b.id, label: b.name }))} selected={v.branchIds ?? []} onChange={(ids) => set('branchIds', ids)} /><FormError message={errors.branchIds?.message} /></>}
          </fieldset>
        )}
        <Switch checked={v.status === 'active'} onCheckedChange={(x) => set('status', x ? 'active' : 'inactive')} label="On sale" description="Switch off to pause sales. Current members keep their perks." />
      </form>
    </Drawer>
  );
}
