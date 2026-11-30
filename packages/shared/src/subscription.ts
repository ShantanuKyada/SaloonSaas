// How a salon pays for SalonOS. Two plans for now: a free trial (the first two months) and the paid plan, each with an
// end date. Where a salon stands is worked out from the plan and its end date, never stored, so it is always current.

export const PLANS = ['trial', 'paid'] as const;
export type PlanKey = (typeof PLANS)[number];
export const PLAN_LABELS: Record<PlanKey, string> = { trial: 'Free trial', paid: 'Paid' };

/** A new salon's free trial. */
export const TRIAL_MONTHS = 2;
/** "Ending soon" means within this many days. */
export const ENDING_SOON_DAYS = 14;

export const SUBSCRIPTION_STATES = ['trial', 'trial_ending', 'trial_ended', 'paid', 'paid_ending', 'paid_ended'] as const;
export type SubscriptionState = (typeof SUBSCRIPTION_STATES)[number];

export const SUBSCRIPTION_STATE_LABELS: Record<SubscriptionState, string> = {
  trial: 'Free trial',
  trial_ending: 'Trial ending soon',
  trial_ended: 'Trial ended',
  paid: 'Paid',
  paid_ending: 'Renewal due soon',
  paid_ended: 'Paid plan expired',
};

export interface SubscriptionInfo {
  plan: PlanKey;
  state: SubscriptionState;
  /** When the trial or the paid period ends (null: no end date set). */
  endsAt: string | null;
  /** Whole days left until it ends (0 on the last day, negative once ended; null without an end date). */
  daysLeft: number | null;
}

const DAY = 86_400_000;

/** Where a salon stands: on trial or paid, and whether that is ending soon or has ended. */
export function subscriptionInfo(plan: string, trialEndsAt: Date | string | null, paidUntil: Date | string | null, now: Date = new Date()): SubscriptionInfo {
  const key: PlanKey = plan === 'paid' ? 'paid' : 'trial';
  const end = key === 'paid' ? paidUntil : trialEndsAt;
  const endsAt = end ? new Date(end) : null;
  if (!endsAt) return { plan: key, state: key, endsAt: null, daysLeft: null };
  const ms = endsAt.getTime() - now.getTime();
  const daysLeft = ms > 0 ? Math.floor(ms / DAY) : -Math.ceil(-ms / DAY);
  const phase = ms <= 0 ? 'ended' : daysLeft < ENDING_SOON_DAYS ? 'ending' : null;
  return { plan: key, state: (phase ? `${key}_${phase}` : key) as SubscriptionState, endsAt: endsAt.toISOString(), daysLeft };
}

/** Ending soon or already ended: the salons that need attention from the platform team. */
export const needsAttention = (state: SubscriptionState): boolean => state !== 'trial' && state !== 'paid';
