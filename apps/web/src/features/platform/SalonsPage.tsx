import { BRAND, PLATFORM_ORG_FILTERS, type PlatformOrgFilter } from '@salon/shared';
import { useQuery } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import { useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { Button } from '@/components/ui/button';
import { Badge, Card, EmptyState, PageHeader } from '@/components/ui/display';
import { SearchInput, Segmented } from '@/components/ui/form';
import { DataTable, type Column } from '@/components/ui/table';
import { api } from '@/lib/api';
import { fmtDateTime } from '@/lib/format';
import { useDebounced } from '@/lib/hooks';
import { cn } from '@/lib/utils';
import { CreateSalonDrawer, endsText, PLATFORM_TZ, PlanBadge, STATUS, type OrgRow } from './common';

const FILTER_LABELS: Record<PlatformOrgFilter, string> = { all: 'All', trial: 'Free trial', paid: 'Paid', attention: 'Needs attention', suspended: 'Suspended', archived: 'Archived' };
const isFilter = (v: string | null): v is PlatformOrgFilter => !!v && (PLATFORM_ORG_FILTERS as readonly string[]).includes(v);

/** Every salon, narrowed by plan or by what needs attention. */
export function Component() {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const filter: PlatformOrgFilter = isFilter(params.get('filter')) ? (params.get('filter') as PlatformOrgFilter) : 'all';
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [creating, setCreating] = useState(false);
  const term = useDebounced(search);
  const q = useQuery({ queryKey: ['platform', 'orgs', filter, term, page], queryFn: () => api.list<OrgRow>('/platform/organizations', { filter, search: term || undefined, page, pageSize: 25 }), placeholderData: (p) => p });

  const columns: Array<Column<OrgRow>> = [
    { key: 'name', header: 'Salon', mobile: 'title', cell: (r) => <div><p className="font-medium">{r.name}</p><p className="text-xs text-muted">{r.code}{r.ownerName ? ` · ${r.ownerName}` : ''}</p></div> },
    { key: 'plan', header: 'Plan', cell: (r) => <PlanBadge sub={r.subscription} /> },
    { key: 'ends', header: 'Ends', hideBelow: 'md', cell: (r) => <span className={cn('text-sm', r.subscription.daysLeft !== null && r.subscription.daysLeft < 0 && 'text-danger')}>{endsText(r.subscription)}</span> },
    { key: 'status', header: 'Status', cell: (r) => <Badge tone={STATUS[r.status]?.tone ?? 'neutral'}>{STATUS[r.status]?.label ?? r.status}</Badge> },
    { key: 'branches', header: 'Branches', align: 'right', hideBelow: 'lg', cell: (r) => r.branchCount },
    { key: 'users', header: 'Users', align: 'right', hideBelow: 'lg', cell: (r) => r.userCount },
    { key: 'customers', header: 'Customers', align: 'right', hideBelow: 'lg', cell: (r) => r.customerCount.toLocaleString('en-IN') },
    { key: 'active', header: 'Last booking', hideBelow: 'lg', cell: (r) => (r.lastActivityAt ? fmtDateTime(r.lastActivityAt, PLATFORM_TZ) : <span className="text-muted">Never</span>) },
  ];

  return (
    <div className="space-y-5">
      <PageHeader title="Salons" description={`Every salon on ${BRAND.name}. Open one to see its details, plan, features and screens.`} actions={<Button icon={<Plus className="size-4" />} onClick={() => setCreating(true)}>Add a salon</Button>} />
      <Card padded={false}>
        <div className="flex flex-col gap-3 border-b border-line p-4 lg:flex-row lg:items-center lg:justify-between">
          <div className="overflow-x-auto"><Segmented label="Show" value={filter} onChange={(v) => { setParams(v === 'all' ? {} : { filter: v }, { replace: true }); setPage(1); }} options={PLATFORM_ORG_FILTERS.map((f) => ({ value: f, label: FILTER_LABELS[f] }))} /></div>
          <SearchInput value={search} onChange={(v) => { setSearch(v); setPage(1); }} placeholder="Search by salon name, code or email" className="w-full lg:w-80" aria-label="Search salons" />
        </div>
        <DataTable
          columns={columns}
          rows={q.data?.rows}
          loading={q.isLoading}
          error={q.isError ? q.error : undefined}
          onRetry={() => void q.refetch()}
          rowKey={(r) => r.id}
          onRowClick={(r) => navigate(`/platform/salons/${r.id}`)}
          pagination={{ page, pageSize: 25, total: q.data?.meta.total ?? 0, onPageChange: setPage }}
          empty={<EmptyState title={filter === 'all' ? 'No salons found' : `No salons in “${FILTER_LABELS[filter]}”`} description={filter === 'attention' ? 'No trial or paid plan ends in the next 14 days.' : undefined} />}
        />
      </Card>
      {creating && <CreateSalonDrawer onClose={() => setCreating(false)} onCreated={(id) => navigate(`/platform/salons/${id}`)} />}
    </div>
  );
}
