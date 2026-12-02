import { BRAND, isOpenTicket, TICKET_CATEGORY_LABELS, TICKET_STATUS_HELP, type SupportTicketDetail } from '@salon/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, CheckCircle2, Send, XCircle } from 'lucide-react';
import { useState } from 'react';
import { Link, useParams } from 'react-router';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Card, ErrorState, InlineNotice, PageHeader, Skeleton } from '@/components/ui/display';
import { Field, Textarea } from '@/components/ui/form';
import { api } from '@/lib/api';
import { useBranch } from '@/lib/branch';
import { friendlyError } from '@/lib/errors';
import { fmtDateTime } from '@/lib/format';
import { Conversation, PriorityBadge, TicketStatusBadge } from './common';

/** One ticket: the conversation with the AMS team, a reply box, and closing it. */
export function Component() {
  const { id = '' } = useParams();
  const client = useQueryClient();
  const { timezone } = useBranch();
  const [reply, setReply] = useState('');
  const q = useQuery({ queryKey: ['support', 'ticket', id], queryFn: () => api.get<SupportTicketDetail>(`/support/tickets/${id}`) });
  // Opening it marks the AMS team's reply as read: refresh the badge.
  const done = async (t: SupportTicketDetail) => { client.setQueryData(['support', 'ticket', id], t); await client.invalidateQueries({ queryKey: ['support', 'tickets'] }); await client.invalidateQueries({ queryKey: ['support', 'summary'] }); };
  const send = useMutation({
    mutationFn: () => api.post<SupportTicketDetail>(`/support/tickets/${id}/messages`, { body: reply.trim() }),
    onSuccess: async (t) => { setReply(''); await done(t); toast.success('Reply sent'); },
    onError: (e) => toast.error(friendlyError(e).message),
  });
  const close = useMutation({
    mutationFn: (status: 'resolved' | 'not_needed') => api.post<SupportTicketDetail>(`/support/tickets/${id}/status`, { status }),
    onSuccess: async (t) => { await done(t); toast.success(t.status === 'resolved' ? 'Marked as resolved' : 'Marked as not needed'); },
    onError: (e) => toast.error(friendlyError(e).message),
  });
  if (q.isLoading) return <div className="space-y-4"><Skeleton className="h-16" /><Skeleton className="h-64" /></div>;
  if (q.isError || !q.data) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const t = q.data;
  const open = isOpenTicket(t.status);

  return (
    <div className="mx-auto max-w-3xl space-y-5">
      <Link to="/support" className="inline-flex items-center gap-1.5 text-sm font-medium text-primary hover:underline"><ArrowLeft className="size-4" aria-hidden />All tickets</Link>
      <PageHeader
        title={t.subject}
        description={`#${t.number} · ${TICKET_CATEGORY_LABELS[t.category]} · raised by ${t.createdByName} on ${fmtDateTime(t.createdAt, timezone)}${t.branchName ? ` · ${t.branchName}` : ''}`}
        actions={<span className="flex flex-wrap gap-1.5"><TicketStatusBadge status={t.status} /><PriorityBadge priority={t.priority} /></span>}
      />
      {t.status === 'pending' && <InlineNotice tone="warning" title="Waiting for your reply">The {BRAND.team} needs something from you to carry on. Reply below.</InlineNotice>}
      {!open && <InlineNotice tone={t.status === 'resolved' ? 'success' : 'info'} title={t.status === 'resolved' ? 'Resolved' : 'Not needed'}>{TICKET_STATUS_HELP[t.status]} Write a reply if you need to raise it again.</InlineNotice>}
      <Card><Conversation messages={t.messages} mySide="salon" tz={timezone} /></Card>
      <Card>
        <Field label={open ? 'Reply' : 'Raise it again'}>
          <Textarea rows={4} value={reply} maxLength={5000} onChange={(e) => setReply(e.target.value)} placeholder={open ? `Write to the ${BRAND.team}…` : 'Tell us what is still not right…'} />
        </Field>
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
          <Button icon={<Send className="size-4" />} loading={send.isPending} disabled={!reply.trim()} onClick={() => send.mutate()}>{open ? 'Send reply' : 'Send and raise again'}</Button>
          {open && (
            <span className="flex flex-wrap gap-2">
              <Button variant="outline" icon={<CheckCircle2 className="size-4" />} loading={close.isPending && close.variables === 'resolved'} onClick={() => close.mutate('resolved')}>It’s sorted</Button>
              <Button variant="ghost" icon={<XCircle className="size-4" />} loading={close.isPending && close.variables === 'not_needed'} onClick={() => close.mutate('not_needed')}>Not needed any more</Button>
            </span>
          )}
        </div>
      </Card>
    </div>
  );
}
