import { BRAND, createTicketSchema, TICKET_CATEGORIES, TICKET_CATEGORY_LABELS, TICKET_PRIORITIES, TICKET_PRIORITY_LABELS, type SupportTicketDetail, type SupportTicketDto } from '@salon/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { LifeBuoy, Plus } from 'lucide-react';
import { useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Card, EmptyState, PageHeader } from '@/components/ui/display';
import { Field, FormError, Input, Segmented, Select, Textarea } from '@/components/ui/form';
import { Drawer } from '@/components/ui/overlay';
import { DataTable, type Column } from '@/components/ui/table';
import { api, ApiError } from '@/lib/api';
import { useBranch } from '@/lib/branch';
import { friendlyError } from '@/lib/errors';
import { fmtDateTime } from '@/lib/format';
import { PriorityBadge, TicketStatusBadge, useSupportSummary } from './common';

const FILTERS = [
  { value: 'open', label: 'Open' },
  { value: 'resolved', label: 'Resolved' },
  { value: 'not_needed', label: 'Not needed' },
  { value: 'all', label: 'All' },
] as const;
type Filter = (typeof FILTERS)[number]['value'];

/** Help & support: the business's tickets to the AMS team, and a way to raise a new one. */
export function Component() {
  const navigate = useNavigate();
  const { timezone } = useBranch();
  const [params, setParams] = useSearchParams();
  const filter = (FILTERS.find((f) => f.value === params.get('status'))?.value ?? 'open') as Filter;
  const [page, setPage] = useState(1);
  const [raising, setRaising] = useState(params.get('new') === '1');
  const summary = useSupportSummary();
  const q = useQuery({ queryKey: ['support', 'tickets', filter, page], queryFn: () => api.list<SupportTicketDto>('/support/tickets', { status: filter, page, pageSize: 25 }), placeholderData: (p) => p });

  const columns: Array<Column<SupportTicketDto>> = [
    { key: 'subject', header: 'Ticket', mobile: 'title', cell: (r) => <div><p className="font-medium">{r.unread && <span className="mr-1.5 inline-block size-2 rounded-full bg-primary align-middle" aria-label="New reply" />}{r.subject}</p><p className="text-xs text-muted">#{r.number} · {r.createdByName}{r.branchName ? ` · ${r.branchName}` : ''}</p></div> },
    { key: 'status', header: 'Status', cell: (r) => <span className="flex flex-wrap gap-1.5"><TicketStatusBadge status={r.status} /><PriorityBadge priority={r.priority} /></span> },
    { key: 'last', header: 'Last update', hideBelow: 'md', cell: (r) => <span className="text-sm">{fmtDateTime(r.lastMessageAt, timezone)}<span className="block text-xs text-muted">{r.lastMessageSide === 'platform' ? `${BRAND.team} replied` : 'You wrote'}</span></span> },
  ];

  return (
    <div className="space-y-5">
      <PageHeader title="Help & support" description={`Ask the ${BRAND.team} a question, report a problem or suggest an idea. We reply here.`} actions={<Button icon={<Plus className="size-4" />} onClick={() => setRaising(true)}>Raise a ticket</Button>} />
      {summary.data && summary.data.waitingForYou > 0 && filter === 'open' && (
        <p className="rounded-xl border border-warning/30 bg-warning-soft px-4 py-3 text-sm text-warning">{summary.data.waitingForYou === 1 ? 'One ticket is waiting for your reply.' : `${summary.data.waitingForYou} tickets are waiting for your reply.`}</p>
      )}
      <Card padded={false}>
        <div className="border-b border-line p-4"><Segmented label="Show" value={filter} onChange={(v) => { setParams(v === 'open' ? {} : { status: v }, { replace: true }); setPage(1); }} options={FILTERS.map((f) => ({ value: f.value, label: f.label }))} /></div>
        <DataTable
          columns={columns}
          rows={q.data?.rows}
          loading={q.isLoading}
          error={q.isError ? q.error : undefined}
          onRetry={() => void q.refetch()}
          rowKey={(r) => r.id}
          onRowClick={(r) => navigate(`/support/${r.id}`)}
          pagination={{ page, pageSize: 25, total: q.data?.meta.total ?? 0, onPageChange: setPage }}
          empty={<EmptyState icon={<LifeBuoy className="size-6" />} title={filter === 'open' ? 'No open tickets' : 'No tickets here'} description={`Something not working, or not sure how to do something? Raise a ticket and the ${BRAND.team} will reply here.`} action={<Button onClick={() => setRaising(true)}>Raise a ticket</Button>} />}
        />
      </Card>
      {raising && <RaiseTicket onClose={() => { setRaising(false); if (params.get('new')) setParams({}, { replace: true }); }} onRaised={(id) => navigate(`/support/${id}`)} />}
    </div>
  );
}

function RaiseTicket({ onClose, onRaised }: { onClose: () => void; onRaised: (id: string) => void }) {
  const client = useQueryClient();
  const { branchId } = useBranch();
  const [params] = useSearchParams();
  const [v, setV] = useState({ category: 'question', priority: 'normal', subject: '', body: '' });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const set = (p: Partial<typeof v>) => { setV((x) => ({ ...x, ...p })); setErrors({}); setError(null); };
  const save = useMutation({
    mutationFn: () => {
      const parsed = createTicketSchema.safeParse({ ...v, branchId: branchId || undefined, pageUrl: params.get('from') ?? undefined });
      if (!parsed.success) {
        setErrors(Object.fromEntries(parsed.error.issues.map((i) => [i.path.join('.'), i.message])));
        throw new Error('Please fix the highlighted fields.');
      }
      return api.post<SupportTicketDetail>('/support/tickets', parsed.data);
    },
    onSuccess: async (t) => { await client.invalidateQueries({ queryKey: ['support'] }); toast.success(`Ticket #${t.number} raised. The ${BRAND.team} will reply here.`); onRaised(t.id); },
    onError: (e) => { if (e instanceof ApiError) setErrors(e.fieldErrors); setError(e instanceof ApiError ? friendlyError(e).message : (e as Error).message); },
  });
  return (
    <Drawer open onOpenChange={(o) => !o && onClose()} title="Raise a ticket" description="Tell us what happened or what you need. The more detail, the faster we can help." size="md" footer={<><Button variant="outline" onClick={onClose}>Cancel</Button><Button loading={save.isPending} onClick={() => save.mutate()}>Send to {BRAND.support}</Button></>}>
      <div className="space-y-4">
        <FormError message={error} />
        <Field label="What is it about?"><Select value={v.category} onChange={(e) => set({ category: e.target.value })}>{TICKET_CATEGORIES.map((c) => <option key={c} value={c}>{TICKET_CATEGORY_LABELS[c]}</option>)}</Select></Field>
        <Field label="Title" required error={errors.subject} hint="A few words, e.g. “Bill prints twice”."><Input value={v.subject} maxLength={200} onChange={(e) => set({ subject: e.target.value })} /></Field>
        <Field label="Details" required error={errors.body} hint={v.category === 'bug' ? 'What did you do, what did you expect, and what happened instead? Which screen?' : undefined}><Textarea rows={6} value={v.body} maxLength={5000} onChange={(e) => set({ body: e.target.value })} /></Field>
        <Field label="How urgent?"><Select value={v.priority} onChange={(e) => set({ priority: e.target.value })}>{TICKET_PRIORITIES.map((p) => <option key={p} value={p}>{TICKET_PRIORITY_LABELS[p]}</option>)}</Select></Field>
      </div>
    </Drawer>
  );
}
