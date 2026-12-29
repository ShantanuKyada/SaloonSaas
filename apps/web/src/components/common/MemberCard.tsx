import type { CustomerMembershipDto } from '@salon/shared';
import { Crown } from 'lucide-react';
import { Meter } from '@/components/ui/display';
import { useBranch } from '@/lib/branch';
import { fmtDay } from '@/lib/format';
import { useMoney } from './badges';

const DAY = 86_400_000;

/** When a member can renew: the last 30 days of the membership (the API enforces the same). */
export function renewFrom(m: Pick<CustomerMembershipDto, 'expiresAt'>): Date {
  return new Date(Date.parse(m.expiresAt) - 30 * DAY);
}

/** A customer's membership at a glance: until when, the discount, free services left and the next spend reward. */
export function MemberCard({ membership: m, compact }: { membership: CustomerMembershipDto; compact?: boolean }) {
  const { timezone } = useBranch();
  const money = useMoney();
  const daysLeft = Math.ceil((Date.parse(m.expiresAt) - Date.now()) / DAY);
  const left = m.freeServices.filter((s) => s.remaining > 0);
  return (
    <section aria-label={`${m.planName} membership`} className="rounded-xl border border-primary/30 bg-primary/5 p-3 text-sm">
      <p className="flex flex-wrap items-center gap-x-2 gap-y-1 font-semibold">
        <Crown className="size-4 text-primary" aria-hidden />
        {m.planName} member
        <span className="font-normal text-muted">until {fmtDay(m.expiresAt, timezone, true)}{daysLeft <= 30 ? ` (${daysLeft} ${daysLeft === 1 ? 'day' : 'days'} left)` : ''}</span>
      </p>
      <ul className="mt-1.5 space-y-0.5 text-muted">
        {m.discountBp ? <li>{m.discountBp / 100}% off services, applied by itself</li> : null}
        {left.length > 0 ? <li>Free: {left.map((s) => `${s.remaining} × ${s.serviceName}`).join(', ')}</li> : m.freeServices.length > 0 ? <li>Free services all used</li> : null}
        {!compact && <li>Spent {money(m.spend)} as a member</li>}
      </ul>
      {m.nextReward && (
        <div className="mt-2">
          <p className="mb-1 text-xs">{money(m.nextReward.toGo)} more to unlock {m.nextReward.quantity} × {m.nextReward.serviceName} free</p>
          <Meter value={m.spend} max={m.nextReward.spendThreshold} label={`Spend towards the next reward: ${money(m.spend)} of ${money(m.nextReward.spendThreshold)}`} />
        </div>
      )}
      {m.renewal ? (
        <p className="mt-2 text-xs text-success">Renewed: {m.renewal.planName} from {fmtDay(m.renewal.startsAt, timezone, true)} to {fmtDay(m.renewal.expiresAt, timezone, true)}</p>
      ) : daysLeft <= 30 ? (
        <p className="mt-2 text-xs font-medium text-warning">Ends soon: it can be renewed now, and the renewal starts when this one ends.</p>
      ) : null}
    </section>
  );
}
