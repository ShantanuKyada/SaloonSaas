import { FEATURE_KEYS, FEATURES, INDUSTRIES, INDUSTRY_PRESETS, permissionsOffFor, wordingFor, type SupportTicketDto, SCREEN_KEYS, SCREENS, TRIAL_MONTHS, type FeatureKey, type PlanKey, type ScreenKey, type SessionUser } from '@salon/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, LogIn } from 'lucide-react';
import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Badge, Card, CardHeader, EmptyState, ErrorState, InlineNotice, PageHeader, Skeleton, StatCard, TabPanel, Tabs } from '@/components/ui/display';
import { DateInput, Field, Input, Select, Switch } from '@/components/ui/form';
import { NAV } from '@/components/layout/nav';
import { api } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { friendlyError } from '@/lib/errors';
import { addDaysTo, fmtDateTime, fmtDay, localDate, money, todayIn } from '@/lib/format';
import { addMonths, endsText, PLATFORM_TZ, PlanBadge, STATUS, type OrgDetail, type RoleRow } from './common';
import { PriorityBadge, TicketStatusBadge } from '@/features/support/common';

const TABS = [
  { value: 'overview', label: 'Overview' },
  { value: 'plan', label: 'Plan' },
  { value: 'features', label: 'Features' },
  { value: 'screens', label: 'Screens by role' },
  { value: 'support', label: 'Support' },
  { value: 'history', label: 'History' },
];

/** One salon, everything the platform controls about it. */
export function Component() {
  const { id = '' } = useParams();
  const client = useQueryClient();
  const navigate = useNavigate();
  const { enterSupport } = useAuth();
  const [tab, setTab] = useState('overview');
  const q = useQuery({ queryKey: ['platform', 'org', id], queryFn: () => api.get<OrgDetail>(`/platform/organizations/${id}`) });
  const refresh = () => client.invalidateQueries({ queryKey: ['platform'] });
  const update = useMutation({
    mutationFn: (body: Record<string, unknown>) => api.patch(`/platform/organizations/${id}`, body),
    onSuccess: async () => { await refresh(); toast.success('Saved'); },
    onError: (e) => toast.error(friendlyError(e).message),
  });
  const open = useMutation({
    mutationFn: () => api.post<{ accessToken: string; expiresAt: string; user: SessionUser }>(`/platform/organizations/${id}/support`),
    onSuccess: (session) => {
      enterSupport(session);
      toast.success(`You are in ${session.user.organization?.name ?? 'the salon'} (support mode)`);
      navigate('/');
    },
    onError: (e) => toast.error(friendlyError(e).message),
  });

  if (q.isLoading) return <div className="space-y-4"><Skeleton className="h-16" /><Skeleton className="h-64" /></div>;
  if (q.isError || !q.data) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const d = q.data;

  return (
    <div className="space-y-5">
      <Link to="/platform/salons" className="inline-flex items-center gap-1.5 text-sm font-medium text-primary hover:underline"><ArrowLeft className="size-4" aria-hidden />All salons</Link>
      <PageHeader
        title={<span className="flex flex-wrap items-center gap-2">{d.name}<PlanBadge sub={d.subscription} /><Badge tone={STATUS[d.status]?.tone ?? 'neutral'}>{STATUS[d.status]?.label ?? d.status}</Badge></span>}
        description={`${d.code} · joined ${fmtDay(d.createdAt, PLATFORM_TZ, true)} · ${endsText(d.subscription)}`}
        actions={d.status !== 'archived' ? <Button icon={<LogIn className="size-4" />} loading={open.isPending} onClick={() => open.mutate()}>Open salon (support mode)</Button> : undefined}
      />
      <Tabs value={tab} onValueChange={setTab} tabs={TABS}>
        <TabPanel value="overview"><OverviewTab d={d} onPlan={() => setTab('plan')} update={(b) => update.mutate(b)} saving={update.isPending} /></TabPanel>
        <TabPanel value="plan"><PlanTab d={d} onSaved={refresh} /></TabPanel>
        <TabPanel value="features"><FeaturesTab d={d} update={(b) => update.mutate(b)} saving={update.isPending} /></TabPanel>
        <TabPanel value="screens"><ScreensTab d={d} onSaved={refresh} /></TabPanel>
        <TabPanel value="support"><SupportTab orgId={d.id} /></TabPanel>
        <TabPanel value="history"><HistoryTab d={d} /></TabPanel>
      </Tabs>
    </div>
  );
}

function OverviewTab({ d, onPlan, update, saving }: { d: OrgDetail; onPlan: () => void; update: (body: Record<string, unknown>) => void; saving: boolean }) {
  const c = d.counts;
  // This business's own words, so the numbers read the way its people talk (Patients, Lawyers …).
  const w = wordingFor(d.industry, d.wording);
  return (
    <div className="space-y-5">
      <div className="grid items-start gap-4 lg:grid-cols-3">
        <Card>
          <CardHeader title="Plan" actions={<Button size="sm" variant="outline" onClick={onPlan}>Change plan</Button>} />
          <div className="space-y-2">
            <PlanBadge sub={d.subscription} />
            <p className="text-sm">{endsText(d.subscription)}</p>
            {d.subscription.state === 'trial_ended' && <p className="text-sm text-muted">The free trial is over. Move the salon to the paid plan, extend the trial, or suspend it.</p>}
            {d.subscription.state === 'paid_ended' && <p className="text-sm text-muted">The paid period is over. Renew it, or suspend the salon.</p>}
          </div>
        </Card>
        <Card>
          <CardHeader title={d.owners.length > 1 ? 'Owners' : 'Owner'} />
          {d.owners.length === 0 ? <p className="text-sm text-muted">No owner login.</p> : (
            <ul className="space-y-3 text-sm">
              {d.owners.map((u) => (
                <li key={u.id}>
                  <p className="font-medium">{u.fullName}{u.status !== 'active' && <Badge className="ml-2">{u.status}</Badge>}</p>
                  <p className="text-muted">{[u.phone, u.email].filter(Boolean).join(' · ')}</p>
                  <p className="text-xs text-muted">{u.lastLoginAt ? `Last signed in ${fmtDateTime(u.lastLoginAt, PLATFORM_TZ)}` : 'Never signed in'}</p>
                </li>
              ))}
            </ul>
          )}
        </Card>
        <Card>
          <CardHeader title="Salon" />
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-sm">
            <dt className="text-muted">Code</dt><dd>{d.code}</dd>
            <dt className="text-muted">Email</dt><dd className="truncate">{d.email ?? '—'}</dd>
            <dt className="text-muted">Phone</dt><dd>{d.phone ?? '—'}</dd>
            <dt className="text-muted">GSTIN</dt><dd>{d.taxId ?? '—'}</dd>
            <dt className="text-muted">Setup</dt><dd>{d.onboardingCompletedAt ? 'Complete' : 'In progress'}</dd>
          </dl>
        </Card>
      </div>

      <section aria-label="Usage" className="grid grid-cols-2 gap-3 md:grid-cols-3 lg:grid-cols-6">
        <StatCard label={w.locations} value={c.branches} />
        <StatCard label="Users" value={c.users} />
        <StatCard label={w.providers} value={c.staff} />
        <StatCard label={w.clients} value={c.customers.toLocaleString('en-IN')} />
        <StatCard label="Bookings (30 days)" value={c.appointmentsLast30Days.toLocaleString('en-IN')} />
        <StatCard label="Billed (30 days)" value={money(c.billedLast30Days)} />
      </section>
      <p className="text-sm text-muted">Last booking: {c.lastActivityAt ? fmtDateTime(c.lastActivityAt, PLATFORM_TZ) : 'never'} · Last sign-in by anyone: {c.lastLoginAt ? fmtDateTime(c.lastLoginAt, PLATFORM_TZ) : 'never'}</p>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader title="Access" />
          <div className="space-y-4">
            {d.status === 'suspended' && <InlineNotice tone="danger" title="This salon is suspended">Nobody from this salon can sign in until it is reactivated.</InlineNotice>}
            {d.status !== 'archived' && <Switch checked={d.status === 'active'} disabled={saving} onCheckedChange={(on) => update({ status: on ? 'active' : 'suspended' })} label="Salon is active" description="Switch off to suspend: all logins are blocked, data is kept." />}
            <Field label="Industry" hint="Sets the words everyone in this business sees. Words they changed themselves are kept.">
              <Select value={d.industry} disabled={saving} onChange={(e) => update({ industry: e.target.value })}>
                {INDUSTRIES.map((i) => <option key={i} value={i}>{INDUSTRY_PRESETS[i].label}</option>)}
              </Select>
            </Field>
            <Field label="Branch limit" hint="Empty means unlimited."><Input type="number" min={1} defaultValue={d.maxBranches ?? ''} onBlur={(e) => { const next = e.target.value === '' ? null : Number(e.target.value); if (next !== d.maxBranches) update({ maxBranches: next }); }} /></Field>
          </div>
        </Card>
        <Card>
          <CardHeader title="Branches" />
          <ul className="divide-y divide-line text-sm">{d.branches.map((b) => <li key={b.id} className="flex items-center justify-between py-2"><span>{b.name}{b.city ? `, ${b.city}` : ''}</span><span className="flex gap-2">{b.status !== 'active' && <Badge>{b.status}</Badge>}<Badge>{b.code}</Badge></span></li>)}</ul>
        </Card>
      </div>
    </div>
  );
}

/** Free trial or paid, until which day. Presets cover the usual: extend a trial, move to paid, renew. */
function PlanTab({ d, onSaved }: { d: OrgDetail; onSaved: () => Promise<unknown> }) {
  const today = todayIn(PLATFORM_TZ);
  const current = d.subscription;
  const currentEnd = current.endsAt ? localDate(new Date(current.endsAt), PLATFORM_TZ) : null;
  const [plan, setPlan] = useState<PlanKey>(current.plan);
  const [endsOn, setEndsOn] = useState(currentEnd ?? addMonths(today, 1));
  const [note, setNote] = useState('');
  // Presets count from the current end when the same plan is still running, otherwise from today.
  const base = plan === current.plan && currentEnd && currentEnd > today ? currentEnd : today;
  const presets = plan === 'trial'
    ? [{ label: '+7 days', date: addDaysTo(base, 7) }, { label: '+14 days', date: addDaysTo(base, 14) }, { label: '+1 month', date: addMonths(base, 1) }]
    : [1, 3, 6, 12].map((m) => ({ label: `${m} ${m === 1 ? 'month' : 'months'}`, date: addMonths(base, m) }));
  const on = fmtDay(endsOn, PLATFORM_TZ, true);
  const later = !currentEnd || endsOn > currentEnd;
  const action =
    current.plan === 'trial' && plan === 'paid' ? `Move to paid until ${on}`
      : current.plan === 'paid' && plan === 'trial' ? `Move back to free trial until ${on}`
        : plan === 'paid' ? (later ? `Renew until ${on}` : `Change end to ${on}`)
          : later ? `Extend trial to ${on}` : `Change trial end to ${on}`;
  const save = useMutation({
    mutationFn: () => api.put(`/platform/organizations/${d.id}/plan`, { plan, endsOn, note: note.trim() || undefined }),
    onSuccess: async () => { await onSaved(); setNote(''); toast.success('Plan saved'); },
    onError: (e) => toast.error(friendlyError(e).message),
  });
  const history = d.history.filter((h) => h.action === 'platform.plan_changed');

  return (
    <div className="grid gap-5 lg:grid-cols-2">
      <Card>
        <CardHeader title="Change plan" description={`Now: ${current.plan === 'paid' ? 'Paid' : 'Free trial'} · ${endsText(current)}. New salons get ${TRIAL_MONTHS} months free.`} />
        <div className="space-y-4">
          <Field label="Plan">
            <Select value={plan} onChange={(e) => setPlan(e.target.value as PlanKey)}>
              <option value="trial">Free trial</option>
              <option value="paid">Paid</option>
            </Select>
          </Field>
          <div>
            <p className="mb-2 text-sm font-medium">{plan === 'paid' ? 'Paid for' : 'Extend by'}</p>
            <div className="flex flex-wrap gap-2">
              {presets.map((p) => <Button key={p.label} size="sm" variant={endsOn === p.date ? 'primary' : 'outline'} onClick={() => setEndsOn(p.date)}>{p.label}</Button>)}
            </div>
          </div>
          <Field label={plan === 'paid' ? 'Paid until (last day)' : 'Free until (last day)'}><DateInput value={endsOn} onChange={(e) => setEndsOn(e.target.value)} /></Field>
          <Field label="Note" optional hint="For your records, e.g. “Paid ₹2,499 by UPI, ref 1234”."><Input value={note} maxLength={300} onChange={(e) => setNote(e.target.value)} /></Field>
          {endsOn < today && <InlineNotice tone="warning">That day is in the past: the salon will show as ended.</InlineNotice>}
          <Button loading={save.isPending} disabled={!endsOn} onClick={() => save.mutate()}>{action}</Button>
        </div>
      </Card>
      <Card>
        <CardHeader title="Plan history" />
        {history.length === 0 ? <p className="text-sm text-muted">No plan changes yet.</p> : (
          <ol className="space-y-3 text-sm">
            {history.map((h) => <li key={h.id}><p>{h.summary}</p><p className="text-xs text-muted">{fmtDateTime(h.createdAt, PLATFORM_TZ)}{h.userName ? ` · ${h.userName}` : ''}</p></li>)}
          </ol>
        )}
      </Card>
    </div>
  );
}

function FeaturesTab({ d, update, saving }: { d: OrgDetail; update: (body: Record<string, unknown>) => void; saving: boolean }) {
  const off = new Set(d.disabledFeatures);
  const toggle = (key: FeatureKey, on: boolean) => {
    const next = new Set(off);
    if (on) next.delete(key);
    else next.add(key);
    update({ disabledFeatures: [...next] });
  };
  return (
    <Card>
      <CardHeader title="Features" description="A switched-off feature disappears for everyone in this salon, its owner included, along with its screens and actions." />
      <div className="grid gap-4 md:grid-cols-2">
        {FEATURE_KEYS.map((key) => <Switch key={key} checked={!off.has(key)} disabled={saving} onCheckedChange={(on) => toggle(key, on)} label={FEATURES[key].label} description={FEATURES[key].description} />)}
      </div>
    </Card>
  );
}

/** For each screen: the menu item that opens it, so the grid knows which permissions and feature it needs. */
const NAV_BY_SCREEN = new Map(NAV.flatMap((g) => g.items).map((i) => [i.screen, i]));
const GROUPS = [...new Set(SCREEN_KEYS.map((k) => SCREENS[k].group))];

/** Screens by role: a grid of every screen against every role of this salon. */
function ScreensTab({ d, onSaved }: { d: OrgDetail; onSaved: () => Promise<unknown> }) {
  // The tick changes at once; it goes back if saving fails.
  const [pending, setPending] = useState<Record<string, boolean>>({});
  const featureOff = new Set(d.disabledFeatures);
  const permsOff = permissionsOffFor(d.disabledFeatures);
  const save = useMutation({
    mutationFn: ({ role, hidden }: { role: RoleRow; hidden: string[]; cell: string }) => api.put(`/platform/organizations/${d.id}/roles/${role.id}/screens`, { hiddenScreens: hidden }),
    onSuccess: async () => { await onSaved(); toast.success('Screens saved'); },
    onError: (e) => toast.error(friendlyError(e).message),
    onSettled: (_r, _e, v) => setPending(({ [v.cell]: _done, ...rest }) => rest),
  });
  const cell = (role: RoleRow, key: ScreenKey): 'feature_off' | 'not_allowed' | 'shown' | 'hidden' => {
    const item = NAV_BY_SCREEN.get(key);
    if (item?.feature && featureOff.has(item.feature)) return 'feature_off';
    const perms = new Set(role.permissions.filter((p) => !permsOff.has(p as never)));
    const allowed = item ? (!item.any || item.any.some((p) => perms.has(p))) && (!item.unless || !item.unless.some((p) => perms.has(p))) : true;
    if (!allowed) return item?.any?.every((p) => permsOff.has(p)) ? 'feature_off' : 'not_allowed';
    return role.hiddenScreens.includes(key) ? 'hidden' : 'shown';
  };
  const toggle = (role: RoleRow, key: ScreenKey, show: boolean) => {
    // Build on the ticks still being saved for this role, so quick clicks don't undo each other.
    const current = new Set(role.hiddenScreens);
    for (const [cellKey, shown] of Object.entries(pending)) {
      const [roleId, screen] = cellKey.split(':');
      if (roleId === role.id) (shown ? current.delete(screen!) : current.add(screen!));
    }
    if (show) current.delete(key);
    else current.add(key);
    const cellKey = `${role.id}:${key}`;
    setPending((p) => ({ ...p, [cellKey]: show }));
    save.mutate({ role, hidden: [...current], cell: cellKey });
  };

  if (d.roles.length === 0) return <EmptyState title="This salon has no roles yet" />;
  return (
    <Card padded={false}>
      <div className="p-4 pb-2">
        <CardHeader title="Screens by role" description="Untick a screen to hide it from that role in this salon: it leaves their menu and its page shows “not available”. A role only ever sees screens its permissions allow (— means not allowed for that role); hiding works on top of that." />
      </div>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[640px] text-sm">
          <thead>
            <tr className="border-y border-line bg-surface-2 text-left">
              <th scope="col" className="sticky left-0 bg-surface-2 px-4 py-2.5 font-medium">Screen</th>
              {d.roles.map((r) => <th key={r.id} scope="col" className="px-3 py-2.5 text-center font-medium"><span className="block">{r.name}</span><span className="block text-xs font-normal text-muted">{r.userCount} {r.userCount === 1 ? 'user' : 'users'}</span></th>)}
            </tr>
          </thead>
          <tbody>
            {GROUPS.map((group) => (
              <FragmentRows key={group} group={group} colSpan={d.roles.length + 1}>
                {SCREEN_KEYS.filter((k) => SCREENS[k].group === group).map((key) => (
                  <tr key={key} className="border-b border-line">
                    <th scope="row" className="sticky left-0 bg-surface px-4 py-2 text-left font-normal">{SCREENS[key].label}</th>
                    {d.roles.map((role) => {
                      const state = cell(role, key);
                      const label = `${SCREENS[key].label} for ${role.name}`;
                      return (
                        <td key={role.id} className="px-3 py-2 text-center">
                          {state === 'feature_off' ? <span className="text-xs text-muted" title="The feature is switched off for this salon">Feature off</span>
                            : state === 'not_allowed' ? <span className="text-muted" title="This role's permissions don't include this screen"><span aria-hidden>—</span><span className="sr-only">{label}: not allowed for this role</span></span>
                              : <input type="checkbox" className="size-4 accent-primary" aria-label={label} checked={pending[`${role.id}:${key}`] ?? state === 'shown'} onChange={(e) => toggle(role, key, e.target.checked)} />}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </FragmentRows>
            ))}
          </tbody>
        </table>
      </div>
    </Card>
  );
}

function FragmentRows({ group, colSpan, children }: { group: string; colSpan: number; children: React.ReactNode }) {
  return (
    <>
      <tr><th scope="colgroup" colSpan={colSpan} className="bg-surface-2/60 px-4 py-1.5 text-left text-xs font-semibold uppercase tracking-wide text-muted">{group}</th></tr>
      {children}
    </>
  );
}

function HistoryTab({ d }: { d: OrgDetail }) {
  if (d.history.length === 0) return <EmptyState title="Nothing yet" description="Plan changes, features, screens and support visits will show here." />;
  return (
    <Card>
      <CardHeader title="What the platform team did here" />
      <ol className="space-y-3 text-sm">
        {d.history.map((h) => <li key={h.id}><p>{h.summary}</p><p className="text-xs text-muted">{fmtDateTime(h.createdAt, PLATFORM_TZ)}{h.userName ? ` · ${h.userName}` : ''}</p></li>)}
      </ol>
    </Card>
  );
}

/** This salon's support tickets, newest first. */
function SupportTab({ orgId }: { orgId: string }) {
  const q = useQuery({ queryKey: ['platform', 'support', 'org', orgId], queryFn: () => api.list<SupportTicketDto>('/platform/support/tickets', { status: 'all', organizationId: orgId, pageSize: 50 }) });
  if (q.isLoading) return <Skeleton className="h-40" />;
  const rows = q.data?.rows ?? [];
  if (rows.length === 0) return <EmptyState title="No support tickets from this salon" />;
  return (
    <Card padded={false}>
      <ul className="divide-y divide-line">
        {rows.map((t) => (
          <li key={t.id}>
            <Link to={`/platform/support/${t.id}`} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 hover:bg-surface-2">
              <span className="min-w-0"><span className="block truncate font-medium">{t.unread && <span className="mr-1.5 inline-block size-2 rounded-full bg-primary align-middle" aria-label="New from the salon" />}{t.subject}</span><span className="block text-xs text-muted">#{t.number} · {t.createdByName} · last message {fmtDateTime(t.lastMessageAt, PLATFORM_TZ)}</span></span>
              <span className="flex gap-1.5"><TicketStatusBadge status={t.status} /><PriorityBadge priority={t.priority} /></span>
            </Link>
          </li>
        ))}
      </ul>
    </Card>
  );
}
