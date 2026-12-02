import { BRAND, PLATFORM_TICKET_FILTERS, type PlatformTicketFilter, type SupportTicketDto } from '@salon/shared';
import { useQuery } from '@tanstack/react-query';
import { LifeBuoy } from 'lucide-react';
import { useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { Card, EmptyState, PageHeader } from '@/components/ui/display';
import { SearchInput, Segmented } from '@/components/ui/form';
import { DataTable, type Column } from '@/components/ui/table';
import { api } from '@/lib/api';
import { fmtDateTime } from '@/lib/format';
import { useDebounced } from '@/lib/hooks';
import { PriorityBadge, TicketStatusBadge } from '@/features/support/common';
import { PLATFORM_TZ } from './common';

const LABELS: Record<PlatformTicketFilter, string> = { needs_reply: 'Needs a reply', open: 'All open', raised: 'Raised', in_progress: 'In progress', pending: 'Pending', resolved: 'Resolved', not_needed: 'Not needed', all: 'All' };
const isFilter = (v: string | null): v is PlatformTicketFilter => !!v && (PLATFORM_TICKET_FILTERS as readonly string[]).includes(v);

/** Every salon's support tickets, the ones waiting for the AMS team first. */
export function Component() {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const filter: PlatformTicketFilter = isFilter(params.get('status')) ? (params.get('status') as PlatformTicketFilter) : 'needs_reply';
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const term = useDebounced(search);
  const q = useQuery({ queryKey: ['platform', 'support', filter, term, page], queryFn: () => api.list<SupportTicketDto>('/platform/support/tickets', { status: filter, search: term || undefined, page, pageSize: 25 }), placeholderData: (p) => p, refetchInterval: 60_000 });

  const columns: Array<Column<SupportTicketDto>> = [
    { key: 'subject', header: 'Ticket', mobile: 'title', cell: (r) => <div><p className="font-medium">{r.unread && <span className="mr-1.5 inline-block size-2 rounded-full bg-primary align-middle" aria-label="New from the salon" />}{r.subject}</p><p className="text-xs text-muted">#{r.number} · {r.organization?.name}{r.branchName ? ` · ${r.branchName}` : ''} · {r.createdByName}</p></div> },
    { key: 'status', header: 'Status', cell: (r) => <span className="flex flex-wrap gap-1.5"><TicketStatusBadge status={r.status} /><PriorityBadge priority={r.priority} /></span> },
    { key: 'last', header: 'Last message', hideBelow: 'md', cell: (r) => <span className="text-sm">{fmtDateTime(r.lastMessageAt, PLATFORM_TZ)}<span className="block text-xs text-muted">{r.lastMessageSide === 'salon' ? 'From the salon' : `From ${BRAND.name}`}</span></span> },
    { key: 'raised', header: 'Raised', hideBelow: 'lg', cell: (r) => fmtDateTime(r.createdAt, PLATFORM_TZ) },
  ];

  return (
    <div className="space-y-5">
      <PageHeader title="Support" description="Tickets from salons. “Needs a reply” lists what is waiting for us, urgent first, then the longest waiting." />
      <Card padded={false}>
        <div className="flex flex-col gap-3 border-b border-line p-4 lg:flex-row lg:items-center lg:justify-between">
          <div className="overflow-x-auto"><Segmented label="Show" value={filter} onChange={(v) => { setParams(v === 'needs_reply' ? {} : { status: v }, { replace: true }); setPage(1); }} options={PLATFORM_TICKET_FILTERS.map((f) => ({ value: f, label: LABELS[f] }))} /></div>
          <SearchInput value={search} onChange={(v) => { setSearch(v); setPage(1); }} placeholder="Search subject, salon or #number" className="w-full lg:w-72" aria-label="Search tickets" />
        </div>
        <DataTable
          columns={columns}
          rows={q.data?.rows}
          loading={q.isLoading}
          error={q.isError ? q.error : undefined}
          onRetry={() => void q.refetch()}
          rowKey={(r) => r.id}
          onRowClick={(r) => navigate(`/platform/support/${r.id}`)}
          pagination={{ page, pageSize: 25, total: q.data?.meta.total ?? 0, onPageChange: setPage }}
          empty={<EmptyState icon={<LifeBuoy className="size-6" />} title={filter === 'needs_reply' ? 'Nothing is waiting for a reply' : 'No tickets here'} />}
        />
      </Card>
    </div>
  );
}
