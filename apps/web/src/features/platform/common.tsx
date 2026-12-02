import { createOrganizationSchema, INDUSTRIES, INDUSTRY_PRESETS, SUBSCRIPTION_STATE_LABELS, TRIAL_MONTHS, type SubscriptionInfo, type SubscriptionState } from '@salon/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Badge, type Tone } from '@/components/ui/display';
import { DateInput, Field, FormError, Input, Select } from '@/components/ui/form';
import { Drawer } from '@/components/ui/overlay';
import { api, ApiError } from '@/lib/api';
import { friendlyError } from '@/lib/errors';
import { addDaysTo, fmtDay, todayIn } from '@/lib/format';
import { withCurrent } from '@/lib/timezones';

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

export function CreateSalonDrawer({ onClose, onCreated }: { onClose: () => void; onCreated?: (id: string) => void }) {
  const client = useQueryClient();
  const today = todayIn(PLATFORM_TZ);
  const [v, setV] = useState({ industry: 'salon', name: '', code: '', email: '', phone: '', timezone: 'Asia/Kolkata', plan: 'trial', paidUntil: addMonths(today, 1), ownerName: '', ownerEmail: '', ownerPhone: '', ownerPassword: '', branchName: '', branchCode: '', branchCity: '' });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const set = (p: Partial<typeof v>) => { setV((x) => ({ ...x, ...p })); setErrors({}); setError(null); };
  const save = useMutation({
    mutationFn: () => {
      const parsed = createOrganizationSchema.safeParse({ industry: v.industry, name: v.name, code: v.code, email: v.email, phone: v.phone, timezone: v.timezone, subscriptionPlan: v.plan, paidUntil: v.plan === 'paid' ? v.paidUntil : undefined, owner: { fullName: v.ownerName, email: v.ownerEmail, phone: v.ownerPhone, password: v.ownerPassword }, firstBranch: { name: v.branchName || v.name, code: v.branchCode, city: v.branchCity } });
      if (!parsed.success) {
        const errs: Record<string, string> = {};
        const map: Record<string, string> = { 'owner.fullName': 'ownerName', 'owner.email': 'ownerEmail', 'owner.phone': 'ownerPhone', 'owner.password': 'ownerPassword', 'firstBranch.name': 'branchName', 'firstBranch.code': 'branchCode', subscriptionPlan: 'plan' };
        for (const i of parsed.error.issues) { const k = i.path.join('.'); errs[map[k] ?? k] ??= i.message; }
        setErrors(errs);
        throw new Error('Please fix the highlighted fields.');
      }
      return api.post<{ organizationId: string }>('/platform/organizations', parsed.data);
    },
    onSuccess: (r) => { void client.invalidateQueries({ queryKey: ['platform'] }); toast.success('Business created. The owner can sign in now and will be asked to choose a new password.'); onCreated?.(r.organizationId); onClose(); },
    onError: (e) => { if (e instanceof ApiError) setErrors((x) => ({ ...x, ...Object.fromEntries(Object.entries(e.fieldErrors).map(([k, m]) => [k, m])) })); setError(e instanceof Error && !(e instanceof ApiError) ? e.message : friendlyError(e).message); },
  });
  return (
    <Drawer open onOpenChange={(o) => !o && onClose()} title="Add a business" description="Creates the business, its owner login and the first branch." size="lg" persistent footer={<><Button variant="outline" onClick={onClose}>Cancel</Button><Button loading={save.isPending} onClick={() => save.mutate()}>Create business</Button></>}>
      <div className="space-y-5">
        <FormError message={error} />
        <section className="grid gap-4 sm:grid-cols-2" aria-label="Business">
          <h3 className="text-sm font-semibold sm:col-span-2">Business</h3>
          <Field label="Industry" error={errors.industry} hint={`Sets the words the app uses: ${INDUSTRY_PRESETS[v.industry as keyof typeof INDUSTRY_PRESETS].wording.clients}, ${INDUSTRY_PRESETS[v.industry as keyof typeof INDUSTRY_PRESETS].wording.locations} …`} className="sm:col-span-2">
            <Select value={v.industry} onChange={(e) => set({ industry: e.target.value })}>{INDUSTRIES.map((i) => <option key={i} value={i}>{INDUSTRY_PRESETS[i].label}</option>)}</Select>
          </Field>
          <Field label="Business name" required error={errors.name}><Input autoFocus value={v.name} onChange={(e) => set({ name: e.target.value, code: v.code || e.target.value.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 30) })} /></Field>
          <Field label="Web code" required error={errors.code} hint="Used in the online booking address."><Input value={v.code} onChange={(e) => set({ code: e.target.value.toLowerCase() })} /></Field>
          <Field label="Email" optional error={errors.email}><Input type="email" value={v.email} onChange={(e) => set({ email: e.target.value })} /></Field>
          <Field label="Phone" optional error={errors.phone}><Input type="tel" value={v.phone} onChange={(e) => set({ phone: e.target.value })} /></Field>
          <Field label="Time zone"><Select value={v.timezone} onChange={(e) => set({ timezone: e.target.value })}>{withCurrent(v.timezone).map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}</Select></Field>
        </section>
        <section className="grid gap-4 sm:grid-cols-2" aria-label="Plan">
          <h3 className="text-sm font-semibold sm:col-span-2">Plan</h3>
          <Field label="Plan" error={errors.plan}>
            <Select value={v.plan} onChange={(e) => set({ plan: e.target.value })}>
              <option value="trial">Free trial ({TRIAL_MONTHS} months)</option>
              <option value="paid">Paid</option>
            </Select>
          </Field>
          {v.plan === 'trial' ? (
            <p className="self-end pb-2 text-sm text-muted">Free until {fmtDay(addMonths(today, TRIAL_MONTHS), PLATFORM_TZ, true)}.</p>
          ) : (
            <Field label="Paid until" error={errors.paidUntil}><DateInput min={addDaysTo(today, 1)} value={v.paidUntil} onChange={(e) => set({ paidUntil: e.target.value })} /></Field>
          )}
        </section>
        <section className="grid gap-4 sm:grid-cols-2" aria-label="Owner login">
          <h3 className="text-sm font-semibold sm:col-span-2">Owner login</h3>
          <Field label="Owner’s full name" required error={errors.ownerName}><Input value={v.ownerName} onChange={(e) => set({ ownerName: e.target.value })} /></Field>
          <Field label="Owner’s email" required error={errors.ownerEmail}><Input type="email" value={v.ownerEmail} onChange={(e) => set({ ownerEmail: e.target.value })} /></Field>
          <Field label="Owner’s mobile" optional error={errors.ownerPhone}><Input type="tel" value={v.ownerPhone} onChange={(e) => set({ ownerPhone: e.target.value })} /></Field>
          <Field label="Temporary password" required error={errors.ownerPassword} hint="At least 10 characters with a letter and a number."><Input autoComplete="off" value={v.ownerPassword} onChange={(e) => set({ ownerPassword: e.target.value })} /></Field>
        </section>
        <section className="grid gap-4 sm:grid-cols-3" aria-label="First branch">
          <h3 className="text-sm font-semibold sm:col-span-3">First branch</h3>
          <Field label="Branch name" error={errors.branchName} hint="Defaults to the business name."><Input value={v.branchName} onChange={(e) => set({ branchName: e.target.value })} /></Field>
          <Field label="Branch code" required error={errors.branchCode} hint="2–10 letters or numbers."><Input className="uppercase" value={v.branchCode} onChange={(e) => set({ branchCode: e.target.value.toUpperCase() })} /></Field>
          <Field label="City" optional><Input value={v.branchCity} onChange={(e) => set({ branchCity: e.target.value })} /></Field>
        </section>
      </div>
    </Drawer>
  );
}
