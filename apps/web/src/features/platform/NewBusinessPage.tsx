import {
  BRAND,
  brandPalettes,
  CUSTOM_FIELD_TYPE_LABELS,
  createOrganizationSchema,
  FEATURE_KEYS,
  FEATURES,
  INDUSTRIES,
  INDUSTRY_PRESETS,
  INDUSTRY_SETUP,
  lc,
  SLOT_MINUTES,
  TRIAL_MONTHS,
  WEEKDAY_NAMES,
  WORDING_KEYS,
  WORDING_MAX_LENGTH,
  wordingFor,
  type BrandImageType,
  type CreateOrganizationInput,
  type CustomFieldEntity,
  type DayHours,
  type FeatureKey,
  type Industry,
  type SuggestedField,
  type ThemeMode,
  type Wording,
  type WordingKey,
} from '@salon/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, ArrowRight, Check, ImageIcon, Plus, RefreshCw, Trash2, Upload } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link, useBlocker, useNavigate } from 'react-router';
import { toast } from 'sonner';
import { brandImageProblem, ColourField, readBase64, THEME_MODE_OPTIONS, usableColour, WORD_LABELS } from '@/components/common/BrandFields';
import { Button, IconButton } from '@/components/ui/button';
import { Badge, Card, InlineNotice, Meter, PageHeader } from '@/components/ui/display';
import { Checkbox, DateInput, Field, FormError, Input, Segmented, Select, Switch, TimeInput } from '@/components/ui/form';
import { useConfirm } from '@/components/ui/overlay';
import { api, ApiError } from '@/lib/api';
import { friendlyError } from '@/lib/errors';
import { addDaysTo, fmtDay, todayIn } from '@/lib/format';
import { withCurrent } from '@/lib/timezones';
import { cn } from '@/lib/utils';
import { addMonths, PLATFORM_TZ } from './common';

// The platform's "Add a business" wizard (AMS phase 5). Seven steps: the business, its industry (which fills in the
// steps after it from INDUSTRY_SETUP), features and starting setup, branding with a live preview, locations and the
// owner's login, the plan, and a review. Nothing is saved until "Create business"; the API creates it all at once.

interface Location { name: string; code: string; city: string }
interface PickedField extends SuggestedField { on: boolean }
interface Logo { contentType: BrandImageType; data: string; name: string }

interface Draft {
  name: string; code: string; codeEdited: boolean; legalName: string; taxId: string; contactPerson: string; email: string; phone: string; timezone: string;
  industry: Industry | null;
  featuresOff: FeatureKey[]; slotMinutes: number; bufferMinutes: number; starterCatalogue: boolean; fields: PickedField[];
  themePrimary: string; themeMode: ThemeMode; wording: Partial<Record<WordingKey, string>>; logo: Logo | null;
  locations: Location[]; hours: DayHours[];
  ownerName: string; ownerEmail: string; ownerPhone: string; ownerPassword: string;
  plan: 'trial' | 'paid'; paidUntil: string; maxBranches: string;
}

/** Everything that follows from the industry: chosen again whenever the industry changes. */
function fromIndustry(industry: Industry): Pick<Draft, 'featuresOff' | 'slotMinutes' | 'bufferMinutes' | 'starterCatalogue' | 'fields' | 'hours' | 'wording'> {
  const s = INDUSTRY_SETUP[industry];
  return {
    featuresOff: [...s.featuresOff],
    slotMinutes: s.slotMinutes,
    bufferMinutes: s.bufferMinutes,
    starterCatalogue: true,
    fields: s.fields.map((f) => ({ ...f, on: f.suggested })),
    hours: s.hours.map((h) => ({ ...h })),
    wording: {},
  };
}

const webCode = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 30);

/** A temporary password the owner replaces at first sign-in: easy to read out, with letters and numbers. */
function suggestPassword(): string {
  const pick = (chars: string, n: number) => Array.from(crypto.getRandomValues(new Uint32Array(n)), (x) => chars[x % chars.length]).join('');
  const letters = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ';
  return `${pick(letters, 4)}-${pick('23456789', 4)}-${pick(letters, 4)}`;
}

/** Steps, in order. Each problem the form can have belongs to the step where it is fixed. */
const STEP_KEYS = ['business', 'industry', 'setup', 'look', 'people', 'plan', 'review'] as const;
type StepKey = (typeof STEP_KEYS)[number];
const FIELD_STEP: Record<string, StepKey> = {
  name: 'business', code: 'business', legalName: 'business', taxId: 'business', contactPerson: 'business', email: 'business', phone: 'business', timezone: 'business', country: 'business', currency: 'business',
  industry: 'industry',
  disabledFeatures: 'setup', slotIntervalMinutes: 'setup', defaultBufferMinutes: 'setup', starterCatalogue: 'setup', customFields: 'setup',
  themePrimary: 'look', themeMode: 'look', wording: 'look', logo: 'look',
  firstBranch: 'people', moreBranches: 'people', hours: 'people', owner: 'people',
  subscriptionPlan: 'plan', paidUntil: 'plan', maxBranches: 'plan',
};
const stepOf = (path: string): StepKey => FIELD_STEP[path.split('.')[0] ?? ''] ?? 'plan';

/** The database's "already used" answers, against the box that caused them. */
const CONFLICT_PATH: Record<string, string> = { organizations_code_key: 'code', users_email_unique: 'owner.email', users_phone_unique: 'owner.phone' };

function payloadOf(d: Draft): CreateOrganizationInput {
  const maxBranches = /^\d+$/.test(d.maxBranches.trim()) ? Number(d.maxBranches.trim()) : null;
  const [first, ...more] = d.locations;
  return {
    name: d.name, code: d.code, legalName: d.legalName, taxId: d.taxId, contactPerson: d.contactPerson, email: d.email, phone: d.phone, timezone: d.timezone,
    industry: d.industry ?? undefined,
    subscriptionPlan: d.plan,
    paidUntil: d.plan === 'paid' ? d.paidUntil : undefined,
    maxBranches,
    owner: { fullName: d.ownerName, email: d.ownerEmail, phone: d.ownerPhone, password: d.ownerPassword },
    firstBranch: { name: first?.name.trim() || d.name, code: first?.code ?? '', city: first?.city ?? '' },
    moreBranches: more.map((l) => ({ name: l.name, code: l.code, city: l.city })),
    disabledFeatures: d.featuresOff,
    wording: Object.fromEntries(Object.entries(d.wording).filter(([, v]) => v?.trim())),
    themePrimary: d.themePrimary,
    themeMode: d.themeMode,
    logo: d.logo ? { contentType: d.logo.contentType, data: d.logo.data } : undefined,
    hours: d.hours.map((h) => (h.isClosed ? { weekday: h.weekday, isClosed: true, openTime: null, closeTime: null } : h)),
    slotIntervalMinutes: d.slotMinutes as CreateOrganizationInput['slotIntervalMinutes'],
    defaultBufferMinutes: d.bufferMinutes,
    starterCatalogue: d.starterCatalogue,
    customFields: d.fields.filter((f) => f.on).map((f) => ({ entity: f.entity, label: f.label, type: f.type, options: f.options ? [...f.options] : [], required: !!f.required })),
  };
}

/** Every problem with the draft, keyed by the path of the box it belongs to. */
function problemsOf(d: Draft, w: Wording, today: string): Record<string, string> {
  const out: Record<string, string> = {};
  const parsed = createOrganizationSchema.safeParse(payloadOf(d));
  if (!parsed.success) for (const i of parsed.error.issues) out[i.path.join('.')] ??= i.message;
  if (!d.industry) out.industry = 'Choose the kind of business';
  const max = d.maxBranches.trim();
  if (max && (!/^\d+$/.test(max) || Number(max) < 1 || Number(max) > 1000)) out.maxBranches = 'Enter a whole number from 1 to 1000, or leave it empty';
  else if (max && Number(max) < d.locations.length) out.maxBranches = `This business is being created with ${d.locations.length} ${lc(w.locations)}`;
  if (d.plan === 'paid' && d.paidUntil && d.paidUntil <= today) out.paidUntil = 'Choose a day after today';
  return out;
}

export function Component() {
  const navigate = useNavigate();
  const client = useQueryClient();
  const confirm = useConfirm();
  const today = todayIn(PLATFORM_TZ);
  const [d, setD] = useState<Draft>(() => ({
    name: '', code: '', codeEdited: false, legalName: '', taxId: '', contactPerson: '', email: '', phone: '', timezone: 'Asia/Kolkata',
    industry: null, ...fromIndustry('general'),
    themePrimary: '', themeMode: 'system', logo: null,
    locations: [{ name: '', code: 'MAIN', city: '' }],
    ownerName: '', ownerEmail: '', ownerPhone: '', ownerPassword: suggestPassword(),
    plan: 'trial', paidUntil: addMonths(today, 1), maxBranches: '',
  }));
  const [step, setStep] = useState<StepKey>('business');
  const [reached, setReached] = useState(0);
  const [checked, setChecked] = useState<Set<StepKey>>(new Set());
  const [serverErrors, setServerErrors] = useState<Record<string, string>>({});
  const [dirty, setDirty] = useState(false);
  const created = useRef(false);
  const top = useRef<HTMLHeadingElement>(null);

  const w = useMemo(() => wordingFor(d.industry ?? 'general', d.wording), [d.industry, d.wording]);
  const problems = useMemo(() => problemsOf(d, w, today), [d, w, today]);
  const err = (path: string) => serverErrors[path] ?? (checked.has(stepOf(path)) ? problems[path] : undefined);
  const stepHasProblems = (key: StepKey) => Object.keys(problems).some((p) => stepOf(p) === key);
  const set = (patch: Partial<Draft>) => { setD((x) => ({ ...x, ...patch })); setServerErrors({}); setDirty(true); };
  const index = STEP_KEYS.indexOf(step);

  const titles: Record<StepKey, string> = {
    business: 'Business details',
    industry: 'Industry',
    setup: 'Features and setup',
    look: 'Branding',
    people: `${w.locations} and owner`,
    plan: 'Plan',
    review: 'Review and create',
  };

  // Leaving with work in it asks first.
  const blocker = useBlocker(({ currentLocation, nextLocation }) => dirty && !created.current && currentLocation.pathname !== nextLocation.pathname);
  const blockerRef = useRef(blocker);
  blockerRef.current = blocker;
  useEffect(() => {
    if (blocker.state !== 'blocked') return;
    void confirm({ title: 'Leave without creating the business?', body: 'Nothing has been saved yet. What you entered here will be lost.', confirmLabel: 'Leave', cancelLabel: 'Stay', tone: 'danger' })
      .then((leave) => (leave ? blockerRef.current.proceed?.() : blockerRef.current.reset?.()));
  }, [blocker.state, confirm]);
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  const go = (to: StepKey) => {
    setStep(to);
    setReached((r) => Math.max(r, STEP_KEYS.indexOf(to)));
    requestAnimationFrame(() => top.current?.focus());
  };
  const next = () => {
    setChecked((c) => new Set(c).add(step));
    if (stepHasProblems(step)) return;
    go(STEP_KEYS[index + 1]!);
  };

  const save = useMutation({
    mutationFn: () => api.post<{ organizationId: string }>('/platform/organizations', createOrganizationSchema.parse(payloadOf(d))),
    onSuccess: (r) => {
      created.current = true;
      void client.invalidateQueries({ queryKey: ['platform'] });
      toast.success(`${d.name} created. The owner can sign in now and will be asked to choose a new password.`);
      void navigate(`/platform/salons/${r.organizationId}`);
    },
    onError: (e) => {
      if (!(e instanceof ApiError)) return;
      const found = { ...e.fieldErrors };
      const constraint = typeof e.details.constraint === 'string' ? e.details.constraint : '';
      if (CONFLICT_PATH[constraint]) found[CONFLICT_PATH[constraint]] = constraint === 'organizations_code_key' ? 'This web code is already taken. Try another.' : e.message;
      setServerErrors(found);
      const first = STEP_KEYS.find((k) => Object.keys(found).some((p) => stepOf(p) === k));
      if (first) go(first);
    },
  });
  const create = () => {
    const all = new Set<StepKey>(STEP_KEYS);
    setChecked(all);
    const first = STEP_KEYS.find((k) => stepHasProblems(k));
    if (first) return go(first);
    save.mutate();
  };
  const generalError = save.error && !Object.keys(serverErrors).length ? friendlyError(save.error).message : null;

  return (
    <div className="mx-auto max-w-5xl space-y-5">
      <PageHeader
        title="Add a business"
        description="Set it up in seven steps. Nothing is saved until you create it on the last step."
        back={<Link to="/platform/salons" className="mb-1 inline-block text-sm text-muted hover:text-fg">← All businesses</Link>}
      />
      <div className="grid gap-5 lg:grid-cols-[14rem_1fr]">
        <nav aria-label="Steps" className="lg:sticky lg:top-4 lg:self-start">
          <div className="lg:hidden">
            <p className="text-sm font-medium">Step {index + 1} of {STEP_KEYS.length}: {titles[step]}</p>
            <div className="mt-2"><Meter value={index + 1} max={STEP_KEYS.length} label={`Step ${index + 1} of ${STEP_KEYS.length}`} /></div>
          </div>
          <ol className="hidden space-y-1 lg:block">
            {STEP_KEYS.map((key, i) => {
              const done = i < reached || (i === reached && i < index);
              const flagged = checked.has(key) && stepHasProblems(key) && key !== step;
              return (
                <li key={key}>
                  <button
                    type="button"
                    disabled={i > reached}
                    aria-current={key === step ? 'step' : undefined}
                    onClick={() => go(key)}
                    className={cn('flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left text-sm transition-colors disabled:cursor-not-allowed disabled:opacity-50', key === step ? 'bg-primary-soft font-medium text-primary-soft-fg' : 'text-muted hover:bg-surface-2 hover:text-fg')}
                  >
                    <span className={cn('grid size-6 shrink-0 place-items-center rounded-full border text-xs', flagged ? 'border-danger text-danger' : done ? 'border-success bg-success text-white' : 'border-line')} aria-hidden>
                      {flagged ? '!' : done ? <Check className="size-3.5" /> : i + 1}
                    </span>
                    {titles[key]}
                    {flagged && <span className="sr-only"> (needs attention)</span>}
                  </button>
                </li>
              );
            })}
          </ol>
        </nav>

        <Card className="min-w-0">
          <h2 ref={top} tabIndex={-1} className="text-lg font-semibold outline-none">{titles[step]}</h2>
          <div className="mt-4 space-y-5">
            {step === 'business' && <BusinessStep d={d} set={set} err={err} />}
            {step === 'industry' && <IndustryStep d={d} err={err} touchedLater={reached > 1} onPick={(industry) => set(industry === d.industry ? {} : { industry, ...fromIndustry(industry) })} />}
            {step === 'setup' && <SetupStep d={d} w={w} set={set} />}
            {step === 'look' && <LookStep d={d} w={w} set={set} err={err} />}
            {step === 'people' && <PeopleStep d={d} w={w} set={set} err={err} />}
            {step === 'plan' && <PlanStep d={d} w={w} set={set} err={err} today={today} />}
            {step === 'review' && <ReviewStep d={d} w={w} go={go} titles={titles} />}
            <FormError message={generalError} />
          </div>
          <div className="mt-6 flex flex-wrap items-center justify-between gap-3 border-t border-line pt-4">
            {index > 0 ? <Button variant="outline" icon={<ArrowLeft className="size-4" />} onClick={() => go(STEP_KEYS[index - 1]!)}>Back</Button> : <span />}
            {step === 'review'
              ? <Button loading={save.isPending} icon={<Check className="size-4" />} onClick={create}>Create business</Button>
              : <Button onClick={next}>Next: {titles[STEP_KEYS[index + 1]!]} <ArrowRight className="size-4" /></Button>}
          </div>
        </Card>
      </div>
    </div>
  );
}

type SetDraft = (patch: Partial<Draft>) => void;
type ErrFor = (path: string) => string | undefined;

function Section({ title, description, children }: { title: string; description?: ReactNode; children: ReactNode }) {
  return (
    <section aria-label={title} className="space-y-3">
      <div><h3 className="text-sm font-semibold">{title}</h3>{description && <p className="text-sm text-muted">{description}</p>}</div>
      {children}
    </section>
  );
}

// ───────────── 1. Business details ─────────────
function BusinessStep({ d, set, err }: { d: Draft; set: SetDraft; err: ErrFor }) {
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <Field label="Business name" required error={err('name')}>
        <Input autoFocus value={d.name} onChange={(e) => set({ name: e.target.value, ...(d.codeEdited ? {} : { code: webCode(e.target.value) }) })} />
      </Field>
      <Field label="Web code" required error={err('code')} hint={d.code ? `Online booking: /book/${d.code}` : 'Used in the online booking address.'}>
        <Input value={d.code} onChange={(e) => set({ code: e.target.value.toLowerCase(), codeEdited: true })} />
      </Field>
      <Field label="Email" optional error={err('email')}><Input type="email" value={d.email} onChange={(e) => set({ email: e.target.value })} /></Field>
      <Field label="Phone" optional error={err('phone')}><Input type="tel" value={d.phone} onChange={(e) => set({ phone: e.target.value })} /></Field>
      <Field label="Legal name" optional error={err('legalName')} hint="As on bills, if different."><Input value={d.legalName} onChange={(e) => set({ legalName: e.target.value })} /></Field>
      <Field label="Tax ID" optional error={err('taxId')} hint="GSTIN or similar."><Input value={d.taxId} onChange={(e) => set({ taxId: e.target.value })} /></Field>
      <Field label="Contact person" optional error={err('contactPerson')}><Input value={d.contactPerson} onChange={(e) => set({ contactPerson: e.target.value })} /></Field>
      <Field label="Time zone" error={err('timezone')}>
        <Select value={d.timezone} onChange={(e) => set({ timezone: e.target.value })}>{withCurrent(d.timezone).map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}</Select>
      </Field>
    </div>
  );
}

// ───────────── 2. Industry ─────────────
/** "Mon–Fri 09:00–18:00 · Sat 09:00–14:00 · closed Sun": days with the same hours run together. */
function hoursSummary(hours: readonly DayHours[]): string {
  const short = (weekday: number) => WEEKDAY_NAMES[weekday]!.slice(0, 3);
  const same = (a: DayHours, b: DayHours) => a.isClosed === b.isClosed && (a.isClosed || (a.openTime === b.openTime && a.closeTime === b.closeTime));
  const parts: string[] = [];
  for (let i = 0; i < hours.length; ) {
    const h = hours[i]!;
    let j = i;
    while (j + 1 < hours.length && same(hours[j + 1]!, h)) j++;
    const days = i === j ? short(h.weekday) : `${short(h.weekday)}–${short(hours[j]!.weekday)}`;
    parts.push(h.isClosed ? `closed ${days}` : `${days} ${h.openTime}–${h.closeTime}`);
    i = j + 1;
  }
  return parts.join(' · ');
}

function IndustryStep({ d, err, touchedLater, onPick }: { d: Draft; err: ErrFor; touchedLater: boolean; onPick: (i: Industry) => void }) {
  return (
    <>
      <p className="text-sm text-muted">The industry sets the words the screens use and fills in the next steps: features, booking times, starter lists, suggested fields and opening hours. You can change any of them.</p>
      {touchedLater && d.industry && <InlineNotice tone="warning">Choosing another industry starts the next steps again from its defaults. Your colour and logo stay.</InlineNotice>}
      <div role="radiogroup" aria-label="Industry" aria-describedby={err('industry') ? 'industry-err' : undefined} className="grid gap-3 sm:grid-cols-2">
        {INDUSTRIES.map((i) => {
          const p = INDUSTRY_PRESETS[i];
          const s = INDUSTRY_SETUP[i];
          const chosen = d.industry === i;
          return (
            <button
              key={i}
              type="button"
              role="radio"
              aria-checked={chosen}
              onClick={() => onPick(i)}
              className={cn('rounded-xl border p-4 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring', chosen ? 'border-primary bg-primary-soft/50 ring-1 ring-primary' : 'border-line hover:border-line-strong hover:bg-surface-2')}
            >
              <span className="flex items-center justify-between gap-2">
                <span className="font-semibold">{p.label}</span>
                {chosen && <Check className="size-4 text-primary" aria-hidden />}
              </span>
              <span className="mt-1 block text-sm text-muted">{p.wording.clients} · {p.wording.providers} · {p.wording.services} · {p.wording.locations}</span>
              <span className="mt-2 block text-xs text-muted">{s.featuresOff.length ? `Off at the start: ${s.featuresOff.map((f) => FEATURES[f].label).join(', ')}` : 'Every feature on'}</span>
              <span className="block text-xs text-muted">{hoursSummary(s.hours)} · {s.slotMinutes}-minute slots</span>
            </button>
          );
        })}
      </div>
      {err('industry') && <p id="industry-err" role="alert" className="text-sm font-medium text-danger">{err('industry')}</p>}
    </>
  );
}

// ───────────── 3. Features and setup ─────────────
function SetupStep({ d, w, set }: { d: Draft; w: Wording; set: SetDraft }) {
  const setup = INDUSTRY_SETUP[d.industry ?? 'general'];
  const label = INDUSTRY_PRESETS[d.industry ?? 'general'].label;
  const toggleField = (i: number, on: boolean) => set({ fields: d.fields.map((f, j) => (j === i ? { ...f, on } : f)) });
  const fieldGroup = (entity: CustomFieldEntity, title: string) => {
    const list = d.fields.map((f, i) => ({ f, i })).filter(({ f }) => f.entity === entity);
    if (!list.length) return null;
    return (
      <div className="space-y-2">
        <p className="text-sm font-medium">{title}</p>
        {list.map(({ f, i }) => (
          <Checkbox key={f.label} checked={f.on} onCheckedChange={(on) => toggleField(i, on)} label={f.label} description={`${CUSTOM_FIELD_TYPE_LABELS[f.type]}${f.options ? `: ${f.options.join(', ')}` : ''}`} />
        ))}
      </div>
    );
  };
  return (
    <>
      <Section title="Features" description={`Set for a ${lc(label)}. The platform can switch any of them on or off later from the business’s page.`}>
        <div className="divide-y divide-line rounded-xl border border-line">
          {FEATURE_KEYS.map((key) => (
            <div key={key} className="px-3 py-2.5">
              <Switch
                checked={!d.featuresOff.includes(key)}
                onCheckedChange={(on) => set({ featuresOff: on ? d.featuresOff.filter((f) => f !== key) : [...d.featuresOff, key] })}
                label={FEATURES[key].label}
                description={FEATURES[key].description}
              />
            </div>
          ))}
        </div>
      </Section>

      <Section title="Booking times" description="The owner can change these in Settings.">
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Bookable start times" hint="How far apart the times offered for booking are.">
            <Select value={d.slotMinutes} onChange={(e) => set({ slotMinutes: Number(e.target.value) })}>
              {SLOT_MINUTES.map((m) => <option key={m} value={m}>Every {m} minutes</option>)}
            </Select>
          </Field>
          <Field label={w.buffer} hint="Kept free after each appointment.">
            <Select value={d.bufferMinutes} onChange={(e) => set({ bufferMinutes: Number(e.target.value) })}>
              {[...new Set([0, 5, 10, 15, 20, 30, 45, 60, d.bufferMinutes])].sort((a, b) => a - b).map((m) => <option key={m} value={m}>{m === 0 ? 'None' : `${m} minutes`}</option>)}
            </Select>
          </Field>
        </div>
      </Section>

      <Section title="Starter lists" description="Ready-made lists the owner can rename, add to or archive.">
        <Switch
          checked={d.starterCatalogue}
          onCheckedChange={(starterCatalogue) => set({ starterCatalogue })}
          label={`Add starter groups and ${lc(w.skills)}`}
          description={`Groups: ${setup.categories.map((c) => c.name).join(', ')}. ${w.skills}: ${setup.skills.join(', ')}.`}
        />
      </Section>

      <Section title="Fields" description={setup.fields.length ? `Extra things to record, suggested for a ${lc(label)}. Ticked ones are created with the business; more can be added in Settings → Custom fields.` : undefined}>
        {setup.fields.length ? (
          <div className="grid gap-4 sm:grid-cols-2">
            {fieldGroup('client', `${w.client} fields`)}
            {fieldGroup('appointment', 'Appointment fields')}
          </div>
        ) : <p className="text-sm text-muted">No suggestions for this industry. The owner can add fields in Settings → Custom fields.</p>}
      </Section>
    </>
  );
}

// ───────────── 4. Branding ─────────────
function LookStep({ d, w, set, err }: { d: Draft; w: Wording; set: SetDraft; err: ErrFor }) {
  const preset = INDUSTRY_PRESETS[d.industry ?? 'general'];
  const [dark, setDark] = useState(d.themeMode === 'dark');
  const [logoError, setLogoError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const changed = WORDING_KEYS.filter((k) => d.wording[k]?.trim()).length;

  async function pick(file: File) {
    setLogoError(null);
    const problem = brandImageProblem(file);
    if (problem) return setLogoError(problem);
    try {
      set({ logo: { contentType: file.type as BrandImageType, data: await readBase64(file), name: file.name } });
    } catch {
      setLogoError('The file could not be read. Try another image.');
    }
  }

  return (
    <>
      <div className="grid gap-6 lg:grid-cols-[1fr_19rem]">
        <div className="space-y-5">
          <Section title="Logo" description="Shown in the menu for everyone in the business. PNG, JPEG or WebP, up to 512 KB. The browser tab icon can be added later in Settings → Branding.">
            <div className="flex items-start gap-4">
              <div className="grid size-16 shrink-0 place-items-center overflow-hidden rounded-xl border border-line bg-white">
                {d.logo ? <img src={`data:${d.logo.contentType};base64,${d.logo.data}`} alt="Chosen logo" className="max-h-14 max-w-14 object-contain" /> : <ImageIcon className="size-6 text-faint" aria-hidden />}
              </div>
              <div className="min-w-0">
                {d.logo && <p className="truncate text-sm text-fg">{d.logo.name}</p>}
                <div className="mt-1 flex flex-wrap gap-2">
                  <Button size="sm" variant="outline" icon={<Upload className="size-4" />} onClick={() => input.current?.click()}>{d.logo ? 'Replace' : 'Attach logo'}</Button>
                  {d.logo && <Button size="sm" variant="ghost" icon={<Trash2 className="size-4" />} onClick={() => set({ logo: null })}>Remove</Button>}
                </div>
                <input ref={input} type="file" accept="image/png,image/jpeg,image/webp" className="sr-only" tabIndex={-1} aria-label="Choose a logo image" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void pick(f); }} />
                {(logoError || err('logo')) && <p role="alert" className="mt-1.5 text-sm text-danger">{logoError ?? err('logo')}</p>}
              </div>
            </div>
          </Section>
          <Section title="Colour" description="Used for buttons, links and highlights. Light and dark shades are worked out from it.">
            <ColourField value={d.themePrimary} error={err('themePrimary')} onChange={(themePrimary) => set({ themePrimary })} preview={false} />
          </Section>
          <Section title="Light or dark" description="For anyone who has not picked one in the app. Each person can still switch.">
            <Segmented label="Light or dark" value={d.themeMode} onChange={(themeMode) => { set({ themeMode }); if (themeMode !== 'system') setDark(themeMode === 'dark'); }} options={THEME_MODE_OPTIONS} />
          </Section>
        </div>
        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <p className="text-sm font-medium">Preview</p>
            <Segmented size="sm" label="Preview in" value={dark ? 'dark' : 'light'} onChange={(v) => setDark(v === 'dark')} options={[{ value: 'light', label: 'Light' }, { value: 'dark', label: 'Dark' }]} />
          </div>
          <BusinessPreview d={d} w={w} dark={dark} />
        </div>
      </div>

      <details className="rounded-xl border border-line" open={changed > 0 || Object.keys(d.wording).some((k) => err(`wording.${k}`))}>
        <summary className="cursor-pointer px-4 py-3 text-sm font-medium">Words{changed > 0 ? ` (${changed} changed)` : ''} <span className="font-normal text-muted">— optional, if this business says it differently from a {lc(preset.label)}</span></summary>
        <div className="grid gap-4 border-t border-line p-4 sm:grid-cols-2">
          {WORDING_KEYS.map((key) => (
            <Field key={key} label={WORD_LABELS[key]} optional error={err(`wording.${key}`)}>
              <Input maxLength={WORDING_MAX_LENGTH} placeholder={preset.wording[key]} value={d.wording[key] ?? ''} onChange={(e) => set({ wording: { ...d.wording, [key]: e.target.value } })} />
            </Field>
          ))}
        </div>
      </details>
    </>
  );
}

/** A small picture of the business's screens: its logo, colour and words, in light or dark. */
function BusinessPreview({ d, w, dark }: { d: Draft; w: Wording; dark: boolean }) {
  const palettes = brandPalettes(usableColour(d.themePrimary));
  const p = dark ? palettes.dark : palettes.light;
  const c = dark ? { bg: '#0b0f19', surface: '#111827', fg: '#f1f5f9', muted: '#94a3b8', line: '#1f2937' } : { bg: '#f8fafc', surface: '#ffffff', fg: '#0f172a', muted: '#64748b', line: '#e2e8f0' };
  const nav = ['Dashboard', 'Calendar', w.clients, w.services, w.team, w.locations];
  return (
    <div role="img" aria-label={`Preview of ${d.name || 'the business'} in ${dark ? 'dark' : 'light'}`} className="overflow-hidden rounded-xl border border-line text-[11px] shadow-card" style={{ background: c.bg, color: c.fg }}>
      <div className="flex items-center gap-2 border-b px-3 py-2" style={{ borderColor: c.line, background: c.surface }}>
        {d.logo ? <img src={`data:${d.logo.contentType};base64,${d.logo.data}`} alt="" className="size-5 rounded object-contain" /> : <span className="grid size-5 place-items-center rounded text-[10px] font-bold" style={{ background: p.primary, color: p.primaryFg }}>{(d.name || 'A').slice(0, 1).toUpperCase()}</span>}
        <span className="truncate font-semibold">{d.name || 'Your business'}</span>
      </div>
      <div className="flex">
        <ul className="w-24 shrink-0 space-y-0.5 border-r p-1.5" style={{ borderColor: c.line, background: c.surface }}>
          {nav.map((item, i) => <li key={item} className="truncate rounded px-1.5 py-1" style={i === 1 ? { background: p.primarySoft, color: p.primarySoftFg, fontWeight: 600 } : { color: c.muted }}>{item}</li>)}
        </ul>
        <div className="min-w-0 flex-1 space-y-2 p-2.5">
          <div className="flex items-center justify-between gap-1">
            <span className="font-semibold">Today</span>
            <span className="rounded px-1.5 py-1 font-medium" style={{ background: p.primary, color: p.primaryFg }}>New appointment</span>
          </div>
          {[['10:30', 'Asha Mehta'], ['11:15', 'Rohan Shah']].map(([time, who], i) => (
            <div key={time} className="rounded-md border p-1.5" style={{ borderColor: c.line, background: c.surface }}>
              <p className="flex items-center justify-between gap-1"><span className="truncate font-medium">{time} · {who}</span><span className="shrink-0 rounded-full px-1.5" style={i === 0 ? { background: p.primarySoft, color: p.primarySoftFg } : { color: c.muted }}>{i === 0 ? 'Confirmed' : 'Booked'}</span></p>
              <p className="truncate" style={{ color: c.muted }}>{w.client} · with a {lc(w.provider)}</p>
            </div>
          ))}
          <p className="font-medium underline" style={{ color: p.primary }}>All {lc(w.clients)}</p>
        </div>
      </div>
    </div>
  );
}

// ───────────── 5. Locations and owner ─────────────
function PeopleStep({ d, w, set, err }: { d: Draft; w: Wording; set: SetDraft; err: ErrFor }) {
  const locErr = (i: number, key: keyof Location) => err(i === 0 ? `firstBranch.${key}` : `moreBranches.${i - 1}.${key}`);
  const setLoc = (i: number, patch: Partial<Location>) => set({ locations: d.locations.map((l, j) => (j === i ? { ...l, ...patch } : l)) });
  const setDay = (weekday: number, patch: Partial<DayHours>) => set({ hours: d.hours.map((h) => (h.weekday === weekday ? { ...h, ...patch } : h)) });
  const usual = d.hours.find((h) => !h.isClosed) ?? { openTime: '09:00', closeTime: '18:00' };
  return (
    <>
      <Section title={w.locations} description={`The first is required. Every ${lc(w.location)} added here gets the opening hours below; each can be changed later.`}>
        {err('moreBranches') && <p role="alert" className="text-sm font-medium text-danger">{err('moreBranches')}</p>}
        <ol className="space-y-3">
          {d.locations.map((l, i) => (
            <li key={i} aria-label={`${w.location} ${i + 1}`} className="grid gap-3 rounded-xl border border-line p-3 sm:grid-cols-[1fr_8rem_1fr_auto]">
              <Field label={`${w.location} name`} required={i > 0} error={locErr(i, 'name')} hint={i === 0 ? 'Empty: the business name.' : undefined}>
                <Input value={l.name} placeholder={i === 0 ? d.name : undefined} onChange={(e) => setLoc(i, { name: e.target.value })} />
              </Field>
              <Field label="Code" required error={locErr(i, 'code')} hint="2–10 letters or numbers.">
                <Input className="uppercase" value={l.code} onChange={(e) => setLoc(i, { code: e.target.value.toUpperCase() })} />
              </Field>
              <Field label="City" optional error={locErr(i, 'city')}><Input value={l.city} onChange={(e) => setLoc(i, { city: e.target.value })} /></Field>
              {i > 0 ? <IconButton className="self-end" label={`Remove ${lc(w.location)} ${i + 1}`} onClick={() => set({ locations: d.locations.filter((_, j) => j !== i) })}><Trash2 className="size-4" /></IconButton> : <span />}
            </li>
          ))}
        </ol>
        {d.locations.length < 20 && <Button size="sm" variant="outline" icon={<Plus className="size-4" />} onClick={() => set({ locations: [...d.locations, { name: '', code: '', city: '' }] })}>Add another {lc(w.location)}</Button>}
      </Section>

      <Section title="Opening hours" description={`From the ${lc(INDUSTRY_PRESETS[d.industry ?? 'general'].label)} defaults.`}>
        <div className="divide-y divide-line rounded-xl border border-line" role="group" aria-label="Opening hours">
          {d.hours.map((h, i) => {
            const day = WEEKDAY_NAMES[h.weekday]!;
            const problem = err(`hours.${i}.closeTime`) ?? err(`hours.${i}.openTime`);
            return (
              <div key={h.weekday} className="flex flex-wrap items-center gap-3 px-3 py-2">
                <span className="w-24 text-sm font-medium">{day}</span>
                <Checkbox checked={!h.isClosed} onCheckedChange={(open) => setDay(h.weekday, open ? { isClosed: false, openTime: h.openTime ?? usual.openTime, closeTime: h.closeTime ?? usual.closeTime } : { isClosed: true })} label={<>Open<span className="sr-only"> on {day}</span></>} />
                {!h.isClosed && (
                  <span className="flex w-full items-center gap-2 sm:w-auto">
                    <TimeInput aria-label={`${day} opens`} className="min-w-0 flex-1 sm:w-36 sm:flex-none" value={h.openTime ?? ''} invalid={!!problem} onChange={(e) => setDay(h.weekday, { openTime: e.target.value })} />
                    <span className="text-muted">to</span>
                    <TimeInput aria-label={`${day} closes`} className="min-w-0 flex-1 sm:w-36 sm:flex-none" value={h.closeTime ?? ''} invalid={!!problem} onChange={(e) => setDay(h.weekday, { closeTime: e.target.value })} />
                  </span>
                )}
                {h.isClosed && <span className="text-sm text-muted">Closed</span>}
                {problem && <p role="alert" className="w-full text-xs font-medium text-danger">{problem}</p>}
              </div>
            );
          })}
        </div>
        {err('hours') && <p role="alert" className="text-sm font-medium text-danger">{err('hours')}</p>}
      </Section>

      <Section title="Owner’s login" description="The owner signs in with this email and is asked to choose a new password straight away.">
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Owner’s full name" required error={err('owner.fullName')}><Input value={d.ownerName} onChange={(e) => set({ ownerName: e.target.value })} /></Field>
          <Field label="Owner’s email" required error={err('owner.email')}><Input type="email" value={d.ownerEmail} onChange={(e) => set({ ownerEmail: e.target.value })} /></Field>
          <Field label="Owner’s mobile" optional error={err('owner.phone')}><Input type="tel" value={d.ownerPhone} onChange={(e) => set({ ownerPhone: e.target.value })} /></Field>
          <div className="flex items-end gap-2">
            <Field label="Temporary password" required error={err('owner.password')} hint="At least 10 characters with a letter and a number." className="min-w-0 flex-1">
              <Input autoComplete="off" className="font-mono" value={d.ownerPassword} onChange={(e) => set({ ownerPassword: e.target.value })} />
            </Field>
            <IconButton className={err('owner.password') ? 'mb-6' : 'mb-5'} label="Suggest another password" onClick={() => set({ ownerPassword: suggestPassword() })}><RefreshCw className="size-4" /></IconButton>
          </div>
        </div>
      </Section>
    </>
  );
}

// ───────────── 6. Plan ─────────────
function PlanStep({ d, w, set, err, today }: { d: Draft; w: Wording; set: SetDraft; err: ErrFor; today: string }) {
  return (
    <>
      <Section title="Plan">
        <Segmented label="Plan" value={d.plan} onChange={(plan) => set({ plan })} options={[{ value: 'trial', label: `Free trial (${TRIAL_MONTHS} months)` }, { value: 'paid', label: 'Paid' }]} />
        {d.plan === 'trial' ? (
          <p className="text-sm text-muted">Free until {fmtDay(addMonths(today, TRIAL_MONTHS), PLATFORM_TZ, true)}. It can be extended or moved to paid at any time.</p>
        ) : (
          <div className="flex flex-wrap items-end gap-3">
            <Field label="Paid until" error={err('paidUntil')}><DateInput min={addDaysTo(today, 1)} value={d.paidUntil} onChange={(e) => set({ paidUntil: e.target.value })} /></Field>
            <div className="mb-0.5 flex flex-wrap gap-2">
              {[1, 3, 6, 12].map((m) => <Button key={m} size="sm" variant="outline" onClick={() => set({ paidUntil: addMonths(today, m) })}>{m} {m === 1 ? 'month' : 'months'}</Button>)}
            </div>
          </div>
        )}
      </Section>
      <Section title={`Most ${lc(w.locations)}`}>
        <Field label={`How many ${lc(w.locations)} it may have`} optional error={err('maxBranches')} hint="Empty: no limit." className="max-w-xs">
          <Input inputMode="numeric" value={d.maxBranches} onChange={(e) => set({ maxBranches: e.target.value })} />
        </Field>
      </Section>
    </>
  );
}

// ───────────── 7. Review ─────────────
function ReviewStep({ d, w, go, titles }: { d: Draft; w: Wording; go: (s: StepKey) => void; titles: Record<StepKey, string> }) {
  const today = todayIn(PLATFORM_TZ);
  const on = FEATURE_KEYS.filter((k) => !d.featuresOff.includes(k));
  const fields = d.fields.filter((f) => f.on);
  const words = WORDING_KEYS.filter((k) => d.wording[k]?.trim());
  const setup = INDUSTRY_SETUP[d.industry ?? 'general'];
  const block = (key: StepKey, rows: Array<[string, ReactNode]>) => (
    <section aria-label={titles[key]} className="rounded-xl border border-line">
      <div className="flex items-center justify-between gap-2 border-b border-line px-4 py-2.5">
        <h3 className="text-sm font-semibold">{titles[key]}</h3>
        <Button size="sm" variant="ghost" onClick={() => go(key)}>Change<span className="sr-only"> {titles[key].toLowerCase()}</span></Button>
      </div>
      <dl className="grid gap-x-4 gap-y-2 px-4 py-3 text-sm sm:grid-cols-[11rem_1fr]">
        {rows.map(([k, v]) => <div key={k} className="contents"><dt className="text-muted">{k}</dt><dd className="min-w-0 break-words">{v}</dd></div>)}
      </dl>
    </section>
  );
  return (
    <div className="space-y-4">
      <p className="text-sm text-muted">Check everything once more. Creating the business saves it all and lets the owner sign in.</p>
      {block('business', [
        ['Name', d.name],
        ['Web code', <span key="c">{d.code} <span className="text-muted">(online booking: /book/{d.code})</span></span>],
        ['Contact', [d.email, d.phone, d.contactPerson].filter(Boolean).join(' · ') || '—'],
        ['Legal name and tax ID', [d.legalName, d.taxId].filter(Boolean).join(' · ') || '—'],
        ['Time zone', d.timezone],
      ])}
      {block('industry', [
        ['Industry', d.industry ? INDUSTRY_PRESETS[d.industry].label : '—'],
        ['Words', `${w.clients}, ${w.providers}, ${w.services}, ${w.locations}`],
      ])}
      {block('setup', [
        ['Features on', on.length === FEATURE_KEYS.length ? 'All' : on.map((k) => FEATURES[k].label).join(', ') || 'None'],
        ['Features off', d.featuresOff.map((k) => FEATURES[k].label).join(', ') || 'None'],
        ['Booking times', `Every ${d.slotMinutes} minutes · ${w.buffer.toLowerCase()}: ${d.bufferMinutes ? `${d.bufferMinutes} minutes` : 'none'}`],
        ['Starter lists', d.starterCatalogue ? `${setup.categories.length} groups, ${setup.skills.length} ${lc(w.skills)}` : 'None'],
        ['Fields', fields.length ? fields.map((f) => `${f.label} (${f.entity === 'client' ? lc(w.client) : 'appointment'})`).join(', ') : 'None'],
      ])}
      {block('look', [
        ['Logo', d.logo ? <img key="l" src={`data:${d.logo.contentType};base64,${d.logo.data}`} alt="Chosen logo" className="h-8 max-w-24 rounded border border-line bg-white object-contain" /> : 'None yet'],
        ['Colour', d.themePrimary ? <span key="c" className="inline-flex items-center gap-2"><span className="size-4 rounded border border-line" style={{ background: usableColour(d.themePrimary) }} />{d.themePrimary}</span> : `The ${BRAND.name} colour`],
        ['Light or dark', THEME_MODE_OPTIONS.find((m) => m.value === d.themeMode)?.label ?? d.themeMode],
        ['Words changed', words.length ? words.map((k) => `${WORD_LABELS[k]}: ${d.wording[k]}`).join(' · ') : 'None'],
      ])}
      {block('people', [
        [w.locations, d.locations.map((l, i) => `${(i === 0 && !l.name.trim() ? d.name : l.name) || '—'} (${l.code}${l.city ? `, ${l.city}` : ''})`).join(' · ')],
        ['Opening hours', hoursSummary(d.hours)],
        ['Owner', [d.ownerName, d.ownerEmail, d.ownerPhone].filter(Boolean).join(' · ')],
        ['Temporary password', <span key="p"><span className="font-mono">{d.ownerPassword}</span> <span className="text-muted">— pass it on; the owner changes it at first sign-in</span></span>],
      ])}
      {block('plan', [
        ['Plan', d.plan === 'trial' ? `Free trial until ${fmtDay(addMonths(today, TRIAL_MONTHS), PLATFORM_TZ, true)}` : `Paid until ${fmtDay(d.paidUntil, PLATFORM_TZ, true)}`],
        [`Most ${lc(w.locations)}`, d.maxBranches.trim() || 'No limit'],
      ])}
      <p className="flex items-center gap-2 text-sm text-muted"><Badge tone="info">Next</Badge> The owner’s setup guide lists what is left: {lc(w.services)}, {lc(w.providers)} and their hours.</p>
    </div>
  );
}
