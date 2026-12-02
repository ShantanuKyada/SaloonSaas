import { BRAND, SUBSCRIPTION_STATE_LABELS, SUBSCRIPTION_STATES, type SubscriptionState } from '@salon/shared';
import { useQuery } from '@tanstack/react-query';
import { AlertTriangle, Plus } from 'lucide-react';
import { useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { Button } from '@/components/ui/button';
import { Card, CardHeader, EmptyState, ErrorState, PageHeader, Skeleton, StatCard } from '@/components/ui/display';
import { DataTable, type Column } from '@/components/ui/table';
import { api } from '@/lib/api';
import { fmtDateTime, fmtDay } from '@/lib/format';
import { cn } from '@/lib/utils';
import { CreateSalonDrawer, endsText, PLATFORM_TZ, PlanBadge, stateTone, type Brief, type Overview } from './common';

/** The platform team's home: how many salons, on which plan, and who needs a call this week. */
export function Component() {
  const navigate = useNavigate();
  const [creating, setCreating] = useState(false);
  const q = useQuery({ queryKey: ['platform', 'overview'], queryFn: () => api.get<Overview>('/platform/overview') });
  const support = useQuery({ queryKey: ['platform', 'support', 'summary'], queryFn: () => api.get<{ needsReply: number; open: number; urgent: number }>('/platform/support/summary') });
  const o = q.data;
  const attention = o ? o.states.trial_ending + o.states.trial_ended + o.states.paid_ending + o.states.paid_ended : 0;

  const columns: Array<Column<Brief>> = [
    { key: 'salon', header: 'Salon', mobile: 'title', cell: (r) => <div><p className="font-medium">{r.name}</p><p className="text-xs text-muted">{r.code}</p></div> },
    { key: 'plan', header: 'Plan', cell: (r) => <PlanBadge sub={r.subscription} /> },
    { key: 'ends', header: 'When', cell: (r) => <span className={cn('text-sm', r.subscription.daysLeft !== null && r.subscription.daysLeft < 0 && 'text-danger')}>{endsText(r.subscription)}</span> },
    { key: 'owner', header: 'Owner', hideBelow: 'md', cell: (r) => (r.ownerName ? <div className="text-sm"><p>{r.ownerName}</p><p className="text-xs text-muted">{[r.ownerPhone, r.ownerEmail].filter(Boolean).join(' · ')}</p></div> : <span className="text-muted">—</span>) },
    { key: 'active', header: 'Last booking', hideBelow: 'lg', cell: (r) => (r.lastActivityAt ? fmtDateTime(r.lastActivityAt, PLATFORM_TZ) : <span className="text-muted">Never</span>) },
  ];

  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  return (
    <div className="space-y-6">
      <PageHeader title="Platform" description={`Every salon on ${BRAND.name}: plans, renewals and who needs attention.`} actions={<Button icon={<Plus className="size-4" />} onClick={() => setCreating(true)}>Add a salon</Button>} />

      <section aria-label="Salons" className="grid grid-cols-2 gap-3 md:grid-cols-3 lg:grid-cols-6">
        <StatCard label="Salons" value={o?.salons.total ?? '…'} loading={q.isLoading} hint={o ? `${o.salons.joinedThisMonth} joined this month` : undefined} to="/platform/salons" />
        <StatCard label="Active" value={o?.salons.active ?? '…'} loading={q.isLoading} to="/platform/salons" />
        <StatCard label="On free trial" value={o?.salons.onTrial ?? '…'} loading={q.isLoading} tone="info" to="/platform/salons?filter=trial" />
        <StatCard label="Paid" value={o?.salons.paid ?? '…'} loading={q.isLoading} tone="success" to="/platform/salons?filter=paid" />
        <StatCard label="Need attention" value={o ? attention : '…'} loading={q.isLoading} tone={attention ? 'warning' : 'neutral'} hint="Ending in 14 days or ended" to="/platform/salons?filter=attention" />
        <StatCard label="Suspended" value={o?.salons.suspended ?? '…'} loading={q.isLoading} tone={o?.salons.suspended ? 'danger' : 'neutral'} to="/platform/salons?filter=suspended" />
      </section>

      <section aria-label="Usage" className="grid grid-cols-2 gap-3 lg:grid-cols-5">
        <StatCard label="Support: needs a reply" value={support.data?.needsReply ?? '…'} loading={support.isLoading} tone={support.data?.urgent ? 'danger' : support.data?.needsReply ? 'warning' : 'neutral'} hint={support.data ? `${support.data.open} open${support.data.urgent ? ` · ${support.data.urgent} urgent` : ''}` : undefined} to="/platform/support" />
        <StatCard label="Users" value={o ? o.users.toLocaleString('en-IN') : '…'} loading={q.isLoading} />
        <StatCard label="Branches" value={o ? o.branches.toLocaleString('en-IN') : '…'} loading={q.isLoading} />
        <StatCard label="Customers" value={o ? o.customers.toLocaleString('en-IN') : '…'} loading={q.isLoading} />
        <StatCard label="Bookings (30 days)" value={o ? o.appointmentsLast30Days.toLocaleString('en-IN') : '…'} loading={q.isLoading} />
      </section>

      <Card padded={false}>
        <div className="p-4 pb-0">
          <CardHeader title="Needs attention" description="Trials and paid plans ending in the next 14 days, or already ended. Ended first." actions={attention > 0 ? <Link to="/platform/salons?filter=attention" className="text-sm font-medium text-primary hover:underline">See all</Link> : undefined} />
        </div>
        <DataTable
          columns={columns}
          rows={o?.attention}
          loading={q.isLoading}
          rowKey={(r) => r.id}
          onRowClick={(r) => navigate(`/platform/salons/${r.id}`)}
          empty={<EmptyState icon={<AlertTriangle className="size-6" />} title="Nothing needs attention" description="No trial or paid plan ends in the next 14 days." />}
        />
      </Card>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader title="Plans at a glance" description="Where every salon stands today." />
          {q.isLoading ? <Skeleton className="h-40" /> : (
            <ul className="divide-y divide-line">
              {SUBSCRIPTION_STATES.map((s: SubscriptionState) => (
                <li key={s}>
                  <Link to={`/platform/salons?filter=${s.startsWith('trial') ? (s === 'trial' ? 'trial' : 'attention') : s === 'paid' ? 'paid' : 'attention'}`} className="flex items-center justify-between gap-3 py-2.5 text-sm hover:text-primary">
                    <span className="flex items-center gap-2"><span className={cn('size-2 rounded-full', { info: 'bg-info', warning: 'bg-warning', danger: 'bg-danger', success: 'bg-success', neutral: 'bg-muted', primary: 'bg-primary' }[stateTone(s)])} aria-hidden />{SUBSCRIPTION_STATE_LABELS[s]}</span>
                    <span className="font-semibold tabular-nums">{o?.states[s] ?? 0}</span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </Card>
        <Card>
          <CardHeader title="Newest salons" actions={<Link to="/platform/salons" className="text-sm font-medium text-primary hover:underline">All salons</Link>} />
          {q.isLoading ? <Skeleton className="h-40" /> : o && o.recent.length > 0 ? (
            <ul className="divide-y divide-line">
              {o.recent.map((r) => (
                <li key={r.id}>
                  <Link to={`/platform/salons/${r.id}`} className="flex items-center justify-between gap-3 py-2.5 hover:text-primary">
                    <span className="min-w-0"><span className="block truncate font-medium">{r.name}</span><span className="block text-xs text-muted">Joined {fmtDay(r.createdAt, PLATFORM_TZ, true)}{r.ownerName ? ` · ${r.ownerName}` : ''}</span></span>
                    <PlanBadge sub={r.subscription} />
                  </Link>
                </li>
              ))}
            </ul>
          ) : <EmptyState title="No salons yet" action={<Button onClick={() => setCreating(true)}>Add a salon</Button>} />}
        </Card>
      </div>

      {creating && <CreateSalonDrawer onClose={() => setCreating(false)} onCreated={(id) => navigate(`/platform/salons/${id}`)} />}
    </div>
  );
}
