import { SUBSCRIPTION_STATE_LABELS, type SubscriptionInfo, type SubscriptionState } from '@salon/shared';
import { Badge, type Tone } from '@/components/ui/display';
import { fmtDay } from '@/lib/format';

/** The platform team works in Indian time. */
export const PLATFORM_TZ = 'Asia/Kolkata';

export interface Brief { id: string; code: string; name: string; status: string; subscription: SubscriptionInfo; ownerName: string | null; ownerEmail: string | null; ownerPhone: string | null; lastActivityAt: string | null; createdAt: string }
export interface Overview {
  salons: { total: number; active: number; suspended: number; archived: number; onTrial: number; paid: number; joinedThisMonth: number };
  states: Record<SubscriptionState, number>;
  users: number;
  branches: number;
  customers: number;
  appointmentsLast30Days: number;
  attention: Brief[];
  recent: Brief[];
}
export interface OrgRow { id: string; code: string; name: string; email: string | null; phone: string | null; status: string; subscription: SubscriptionInfo; ownerName: string | null; createdAt: string; onboardingCompletedAt: string | null; branchCount: number; userCount: number; customerCount: number; lastActivityAt: string | null }
export interface RoleRow { id: string; key: string; name: string; isSystem: boolean; hiddenScreens: string[]; userCount: number; permissions: string[] }
export interface OrgDetail {
  id: string; code: string; name: string; email: string | null; phone: string | null; status: string; timezone: string; createdAt: string; onboardingCompletedAt: string | null; maxBranches: number | null; disabledFeatures: string[]; taxId: string | null; contactPerson: string | null;
  industry: string; wording: Record<string, string>;
  subscription: SubscriptionInfo;
  branches: Array<{ id: string; code: string; name: string; city: string | null; status: string }>;
  owners: Array<{ id: string; fullName: string; email: string | null; phone: string | null; lastLoginAt: string | null; status: string }>;
  roles: RoleRow[];
  counts: { branches: number; users: number; staff: number; customers: number; appointmentsLast30Days: number; billedLast30Days: number; lastActivityAt: string | null; lastLoginAt: string | null };
  history: Array<{ id: string; action: string; summary: string | null; createdAt: string; userName: string | null }>;
}

export const STATUS: Record<string, { label: string; tone: Tone }> = { active: { label: 'Active', tone: 'success' }, suspended: { label: 'Suspended', tone: 'danger' }, archived: { label: 'Archived', tone: 'neutral' } };

const STATE_TONE: Record<SubscriptionState, Tone> = { trial: 'info', trial_ending: 'warning', trial_ended: 'danger', paid: 'success', paid_ending: 'warning', paid_ended: 'danger' };
export const stateTone = (s: SubscriptionState): Tone => STATE_TONE[s];

export function PlanBadge({ sub }: { sub: SubscriptionInfo }) {
  return <Badge tone={STATE_TONE[sub.state]}>{SUBSCRIPTION_STATE_LABELS[sub.state]}</Badge>;
}

/** "Ends 12 Jan 2027 · in 5 days", "Ended 2 Jan 2027 · 9 days ago", "No end date". */
export function endsText(sub: SubscriptionInfo): string {
  if (!sub.endsAt || sub.daysLeft === null) return 'No end date';
  const on = fmtDay(sub.endsAt, PLATFORM_TZ, true);
  if (sub.daysLeft < 0) return `Ended ${on} · ${-sub.daysLeft} ${sub.daysLeft === -1 ? 'day' : 'days'} ago`;
  if (sub.daysLeft === 0) return `Ends today (${on})`;
  return `Ends ${on} · in ${sub.daysLeft} ${sub.daysLeft === 1 ? 'day' : 'days'}`;
}

/** Adds the platform's months to a date (end-of-month safe enough for plan dates). */
export function addMonths(date: string, months: number): string {
  const d = new Date(`${date}T12:00:00Z`);
  const day = d.getUTCDate();
  d.setUTCMonth(d.getUTCMonth() + months);
  if (d.getUTCDate() < day) d.setUTCDate(0);
  return d.toISOString().slice(0, 10);
}
