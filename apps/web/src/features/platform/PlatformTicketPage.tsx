import { isOpenTicket, TICKET_CATEGORY_LABELS, TICKET_PRIORITIES, TICKET_PRIORITY_LABELS, TICKET_STATUS_HELP, TICKET_STATUS_LABELS, TICKET_STATUSES, type SupportTicketDetail, type TicketPriority, type TicketStatus } from '@salon/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Send } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Card, CardHeader, ErrorState, PageHeader, Skeleton } from '@/components/ui/display';
import { Field, Select, Textarea } from '@/components/ui/form';
import { api } from '@/lib/api';
import { friendlyError } from '@/lib/errors';
import { fmtDateTime } from '@/lib/format';
import { Conversation, PriorityBadge, TicketStatusBadge } from '@/features/support/common';
import { PLATFORM_TZ } from './common';

/** One ticket for the SalonOS team: the thread, a reply, and where the ticket goes next. */
export function Component() {
  const { id = '' } = useParams();
  const client = useQueryClient();
  const q = useQuery({ queryKey: ['platform', 'ticket', id], queryFn: () => api.get<SupportTicketDetail>(`/platform/support/tickets/${id}`) });
  const [reply, setReply] = useState('');
  const [status, setStatus] = useState<TicketStatus>('pending');
  const [priority, setPriority] = useState<TicketPriority>('normal');
  const t = q.data;
  // After a reply the ball is usually in the salon's court: "Pending" unless the ticket is already closed.
  useEffect(() => {
    if (!t) return;
    setStatus(isOpenTicket(t.status) ? 'pending' : t.status);
    setPriority(t.priority);
  }, [t?.id, t?.status, t?.priority]);
  const save = useMutation({
    mutationFn: () => api.post<SupportTicketDetail>(`/platform/support/tickets/${id}/reply`, { body: reply.trim() || undefined, status: status !== t!.status ? status : undefined, priority: priority !== t!.priority ? priority : undefined }),
    onSuccess: async (next) => { setReply(''); client.setQueryData(['platform', 'ticket', id], next); await client.invalidateQueries({ queryKey: ['platform', 'support'] }); toast.success(reply.trim() ? 'Reply sent' : 'Ticket updated'); },
    onError: (e) => toast.error(friendlyError(e).message),
  });
  if (q.isLoading) return <div className="space-y-4"><Skeleton className="h-16" /><Skeleton className="h-64" /></div>;
  if (q.isError || !t) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const changed = !!reply.trim() || status !== t.status || priority !== t.priority;

  return (
    <div className="space-y-5">
      <Link to="/platform/support" className="inline-flex items-center gap-1.5 text-sm font-medium text-primary hover:underline"><ArrowLeft className="size-4" aria-hidden />Support</Link>
      <PageHeader
        title={t.subject}
        description={`#${t.number} · ${TICKET_CATEGORY_LABELS[t.category]} · raised by ${t.createdByName} on ${fmtDateTime(t.createdAt, PLATFORM_TZ)}`}
        actions={<span className="flex flex-wrap gap-1.5"><TicketStatusBadge status={t.status} /><PriorityBadge priority={t.priority} /></span>}
      />
      <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_18rem]">
        <div className="space-y-5">
          <Card><Conversation messages={t.messages} mySide="platform" tz={PLATFORM_TZ} /></Card>
          <Card>
            <Field label="Reply to the salon" optional><Textarea rows={5} value={reply} maxLength={5000} onChange={(e) => setReply(e.target.value)} placeholder="Write a reply…" /></Field>
            <div className="mt-3 grid gap-3 sm:grid-cols-2">
              <Field label="Status after this" hint={TICKET_STATUS_HELP[status]}><Select value={status} onChange={(e) => setStatus(e.target.value as TicketStatus)}>{TICKET_STATUSES.map((s) => <option key={s} value={s}>{TICKET_STATUS_LABELS[s]}</option>)}</Select></Field>
              <Field label="Priority"><Select value={priority} onChange={(e) => setPriority(e.target.value as TicketPriority)}>{TICKET_PRIORITIES.map((p) => <option key={p} value={p}>{TICKET_PRIORITY_LABELS[p]}</option>)}</Select></Field>
            </div>
            <Button className="mt-3" icon={<Send className="size-4" />} loading={save.isPending} disabled={!changed} onClick={() => save.mutate()}>{reply.trim() ? 'Send reply' : 'Save'}</Button>
          </Card>
        </div>
        <Card>
          <CardHeader title="Salon" />
          {t.organization && <p className="text-sm"><Link to={`/platform/salons/${t.organization.id}`} className="font-medium text-primary hover:underline">{t.organization.name}</Link><span className="block text-xs text-muted">{t.organization.code}{t.branchName ? ` · ${t.branchName}` : ''}</span></p>}
          <dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
            <dt className="text-muted">From</dt><dd>{t.createdByName}</dd>
            <dt className="text-muted">Messages</dt><dd>{t.messageCount}</dd>
            {t.pageUrl && <><dt className="text-muted">Screen</dt><dd className="break-all">{t.pageUrl}</dd></>}
            {t.closedAt && <><dt className="text-muted">Closed</dt><dd>{fmtDateTime(t.closedAt, PLATFORM_TZ)}</dd></>}
          </dl>
        </Card>
      </div>
    </div>
  );
}
