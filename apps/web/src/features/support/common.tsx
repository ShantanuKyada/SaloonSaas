import { TICKET_PRIORITY_LABELS, TICKET_STATUS_HELP, TICKET_STATUS_LABELS, type SupportMessageDto, type TicketPriority, type TicketStatus } from '@salon/shared';
import { useQuery } from '@tanstack/react-query';
import { Badge, type Tone } from '@/components/ui/display';
import { api } from '@/lib/api';
import { useCan } from '@/lib/auth';
import { fmtDateTime } from '@/lib/format';
import { cn } from '@/lib/utils';

const STATUS_TONE: Record<TicketStatus, Tone> = { raised: 'info', in_progress: 'primary', pending: 'warning', resolved: 'success', not_needed: 'neutral' };

export function TicketStatusBadge({ status }: { status: TicketStatus }) {
  return <span title={TICKET_STATUS_HELP[status]}><Badge tone={STATUS_TONE[status]}>{TICKET_STATUS_LABELS[status]}</Badge></span>;
}

export function PriorityBadge({ priority }: { priority: TicketPriority }) {
  if (priority === 'normal') return null;
  return <Badge tone={priority === 'urgent' ? 'danger' : priority === 'high' ? 'warning' : 'neutral'}>{TICKET_PRIORITY_LABELS[priority].split(':')[0]}</Badge>;
}

/** The thread, one bubble per message; this side's messages on the right. */
export function Conversation({ messages, mySide, tz }: { messages: SupportMessageDto[]; mySide: 'salon' | 'platform'; tz: string }) {
  return (
    <ol className="space-y-3" aria-label="Conversation">
      {messages.map((m) => {
        const mine = m.side === mySide;
        return (
          <li key={m.id} className={cn('flex', mine ? 'justify-end' : 'justify-start')}>
            <div className={cn('max-w-[85%] rounded-2xl px-4 py-3 text-sm sm:max-w-[75%]', mine ? 'bg-primary-soft text-fg' : 'border border-line bg-surface')}>
              <p className="mb-1 text-xs font-medium text-muted">{m.authorName} · {fmtDateTime(m.createdAt, tz)}</p>
              <p className="whitespace-pre-wrap break-words">{m.body}</p>
            </div>
          </li>
        );
      })}
    </ol>
  );
}

export interface SupportSummary { unread: number; open: number; waitingForYou: number }

/** Replies from the SalonOS team that this person has not opened yet (for menu badges). */
export function useSupportSummary() {
  const can = useCan();
  return useQuery({ queryKey: ['support', 'summary'], queryFn: () => api.get<SupportSummary>('/support/summary'), enabled: can(['support.raise', 'support.manage']), refetchInterval: 60_000, staleTime: 30_000 });
}

/** A small count next to "Help & support" when the SalonOS team has replied. */
export function SupportUnreadBadge() {
  const q = useSupportSummary();
  const n = q.data?.unread ?? 0;
  if (!n) return null;
  return <span className="ml-auto rounded-full bg-primary px-1.5 py-0.5 text-[11px] font-semibold leading-none text-primary-fg" aria-label={`${n} new ${n === 1 ? 'reply' : 'replies'}`}>{n}</span>;
}
