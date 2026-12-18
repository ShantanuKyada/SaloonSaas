import { NOTIFICATION_CHANNEL_LABELS, WHATSAPP_TEMPLATE_CATEGORY, type AutomationItem, type AutomationOverview, type ChannelReadiness, type NotificationChannel, type WhatsAppTemplateState } from '@salon/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, Copy, Pencil, Send } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { toast } from 'sonner';
import { toastError } from '@/app/providers';
import { Button, ButtonLink } from '@/components/ui/button';
import { Badge, Card, ErrorState, InlineNotice, PageHeader, Skeleton, type Tone } from '@/components/ui/display';
import { Field, FormError, Input, Select, Switch } from '@/components/ui/form';
import { Modal } from '@/components/ui/overlay';
import { api, ApiError } from '@/lib/api';
import { useCan } from '@/lib/auth';
import { friendlyError } from '@/lib/errors';

interface TestResult { id: string; status: string; statusReason: string | null; lastError: string | null; provider: string | null; sentAt: string | null }

const READINESS: Record<ChannelReadiness, { label: string; tone: Tone; hint: string }> = {
  ready: { label: 'Connected', tone: 'success', hint: 'Messages go out for real.' },
  test_mode: { label: 'Test mode', tone: 'warning', hint: 'Nothing is sent to phones yet: messages are only written to the server log.' },
  not_connected: { label: 'Not connected', tone: 'neutral', hint: 'Connect it under Settings → Connections first.' },
  needs_attention: { label: 'Needs attention', tone: 'danger', hint: 'Connected, but messages may not arrive. The reason is shown below.' },
};

/** What each WhatsApp approval state means for the person reading it. */
const APPROVAL: Record<WhatsAppTemplateState['status'], { label: string; tone: Tone }> = {
  approved: { label: 'Approved by WhatsApp', tone: 'success' },
  pending: { label: 'Waiting for WhatsApp approval', tone: 'warning' },
  not_submitted: { label: 'Being sent for approval', tone: 'warning' },
  rejected: { label: 'Rejected by WhatsApp', tone: 'danger' },
  paused: { label: 'Paused by WhatsApp', tone: 'danger' },
  disabled: { label: 'Disabled by WhatsApp', tone: 'danger' },
  error: { label: 'Needs rewording', tone: 'danger' },
  manual: { label: 'Uses your own Meta template', tone: 'neutral' },
  not_connected: { label: 'Sent for approval once WhatsApp is working', tone: 'neutral' },
};
const TEST_NUMBER_KEY = 'salonos:test-recipient';

async function copy(text: string, what: string) {
  try {
    await navigator.clipboard.writeText(text);
    toast.success(`${what} copied`);
  } catch {
    toast.error('Could not copy. Select the text and copy it by hand.');
  }
}

function lastWeek(counts: Record<string, number>): string {
  const sent = (counts.sent ?? 0) + (counts.delivered ?? 0) + (counts.read ?? 0);
  const waiting = (counts.queued ?? 0) + (counts.processing ?? 0);
  const parts = [sent && `${sent} sent`, waiting && `${waiting} waiting`, counts.failed && `${counts.failed} failed`, counts.skipped && `${counts.skipped} skipped`].filter(Boolean);
  return parts.length ? `Last 7 days: ${parts.join(', ')}` : 'Nothing sent in the last 7 days';
}

/** Every automatic message in one place: switch each channel on or off, see how it is doing, and try it on your own phone. */
export function Component() {
  const manage = useCan()('notifications.manage');
  const canConnect = useCan()('integrations.manage');
  const client = useQueryClient();
  const [testing, setTesting] = useState<AutomationItem | null>(null);
  const [forMeta, setForMeta] = useState<AutomationItem | null>(null);
  const q = useQuery({ queryKey: ['notification-automations'], queryFn: () => api.get<AutomationOverview>('/notification-automations') });
  const toggle = useMutation({
    mutationFn: (v: { eventType: string; channel: NotificationChannel; on: boolean }) => api.put(`/notification-automations/${v.eventType}`, { [v.channel]: v.on }),
    onSuccess: () => { void client.invalidateQueries({ queryKey: ['notification-automations'] }); void client.invalidateQueries({ queryKey: ['notification-templates'] }); },
    onError: toastError,
  });

  if (q.isLoading) return <div role="status" aria-label="Loading automations" className="space-y-3"><Skeleton className="h-28" /><Skeleton className="h-48" /><Skeleton className="h-48" /></div>;
  if (q.isError || !q.data) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const o = q.data;
  const automatic = o.items.filter((i) => i.how === 'automatic');
  const buttons = o.items.filter((i) => i.how === 'button');
  const webhook = `${window.location.origin}${o.whatsappWebhookPath}`;

  const card = (item: AutomationItem) => (
    <li key={item.eventType}>
      <Card>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1 basis-72">
            <h3 className="font-semibold">{item.label}</h3>
            <p className="text-sm text-muted">{item.when}</p>
            {item.buttonAt && <p className="text-xs text-muted">{item.buttonAt}</p>}
            {item.settings && <Link to={item.settings.to} className="text-xs font-medium text-primary hover:underline">{item.settings.label}</Link>}
          </div>
          {manage && (
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant="outline" icon={<Send className="size-4" />} onClick={() => setTesting(item)}><span aria-hidden>Send a test</span><span className="sr-only">Send a test of {item.label}</span></Button>
              <ButtonLink to="/notifications/templates" size="sm" variant="ghost" icon={<Pencil className="size-4" />}><span aria-hidden>Edit wording</span><span className="sr-only">Edit the wording of {item.label}</span></ButtonLink>
            </div>
          )}
        </div>
        <div className="mt-4 grid gap-3 sm:grid-cols-3">
          {item.channels.map((c) => (
            <div key={c.channel} className="rounded-lg border border-line p-3">
              <Switch
                checked={c.isActive}
                disabled={!manage || !c.templateId || toggle.isPending}
                onCheckedChange={(on) => toggle.mutate({ eventType: item.eventType, channel: c.channel, on })}
                label={<>{NOTIFICATION_CHANNEL_LABELS[c.channel]}<span className="sr-only"> for {item.label}</span></>}
                description={c.isActive ? 'On' : 'Off'}
              />
              {c.channel === 'whatsapp' && o.mode === 'live' && (
                <div className="mt-2 space-y-1">
                  <Badge tone={APPROVAL[item.whatsappTemplate.status].tone}>{c.providerTemplateName ? `Meta name: ${c.providerTemplateName}` : APPROVAL[item.whatsappTemplate.status].label}</Badge>
                  {item.whatsappTemplate.usingEarlierWording && <p className="text-xs text-muted">The earlier approved wording is used until WhatsApp approves the new one.</p>}
                  {item.whatsappTemplate.reason && <p className="text-xs text-danger">{item.whatsappTemplate.reason}</p>}
                </div>
              )}
            </div>
          ))}
        </div>
        <p className="mt-3 text-xs text-muted">{lastWeek(item.last7Days)}</p>
      </Card>
    </li>
  );

  return (
    <div className="space-y-5">
      <PageHeader title="Automations" description="The messages your salon sends by itself, or when someone presses a button. Switch each one on or off for WhatsApp, email and SMS." />

      <Card>
        <h2 className="mb-3 text-base font-semibold">Where messages go</h2>
        <ul className="grid gap-3 sm:grid-cols-3">
          {(['whatsapp', 'email', 'sms'] as const).map((channel) => {
            const r = READINESS[o.channels[channel]];
            return (
              <li key={channel} className="rounded-lg border border-line p-3">
                <div className="flex items-center justify-between gap-2"><span className="font-medium">{NOTIFICATION_CHANNEL_LABELS[channel]}</span><Badge tone={r.tone} dot>{r.label}</Badge></div>
                <p className="mt-1 text-xs text-muted">{r.hint}</p>
              </li>
            );
          })}
        </ul>
        {o.whatsappHealth && o.whatsappHealth.problems.length > 0 && (
          <div className="mt-3">
            <InlineNotice tone={o.whatsappHealth.canSend === 'BLOCKED' ? 'danger' : 'warning'} title={o.whatsappHealth.canSend === 'BLOCKED' ? 'WhatsApp is not delivering your messages yet' : 'WhatsApp reports'}>
              <ul className="list-disc space-y-1 pl-4">{o.whatsappHealth.problems.map((p, i) => <li key={i}>{p.message}{p.fix && <span className="block text-xs">What to do: {p.fix}</span>}</li>)}</ul>
            </InlineNotice>
          </div>
        )}
        {o.whatsappIssue && !o.whatsappHealth?.problems.length && (
          <div className="mt-3">
            <InlineNotice tone="danger" title="WhatsApp messages may not arrive">
              {o.whatsappIssue}{' '}
              {canConnect && <Link to="/settings?tab=connections" className="font-medium underline">Open the WhatsApp connection</Link>}
            </InlineNotice>
          </div>
        )}
        {canConnect && <div className="mt-3"><ButtonLink to="/settings?tab=connections" size="sm" variant="outline">Connect WhatsApp, email or SMS</ButtonLink></div>}
        <details className="mt-4 rounded-lg border border-line bg-surface-2 p-3 text-sm">
          <summary className="cursor-pointer font-medium">How to set up WhatsApp (2 values to paste)</summary>
          <ol className="mt-3 list-decimal space-y-2 pl-5 text-muted">
            <li>In Meta (business.facebook.com): a verified business, a payment method, and your salon number added to WhatsApp Manager.</li>
            <li>Copy the number’s <strong className="text-fg">Phone number ID</strong> and a <strong className="text-fg">permanent access token</strong>, and paste them under <Link to="/settings?tab=connections" className="font-medium text-primary hover:underline">Settings → Connections</Link>.</li>
            <li>That is all. The number is checked straight away, and every message switched on below is sent to WhatsApp for approval by itself. Each one shows when it is approved, usually within minutes.</li>
          </ol>
          <p className="mt-3 text-muted">Messages that arrive while WhatsApp is still reviewing the wording wait (for up to a day) and go out as soon as it is approved.</p>
          {o.items.some((i) => i.whatsappForMeta) && <p className="mt-2 text-muted">Prefer to create templates in Meta yourself? <Button size="sm" variant="ghost" onClick={() => setForMeta(o.items.find((i) => i.whatsappForMeta) ?? null)}>Show the wording in Meta’s format</Button></p>}
          <p className="mt-2 text-muted">Platform-wide delivery receipts address: <code className="rounded bg-surface px-1.5 py-0.5 text-xs text-fg">{webhook}</code> <Button size="sm" variant="ghost" icon={<Copy className="size-3.5" />} onClick={() => void copy(webhook, 'Address')}>Copy address</Button></p>
        </details>
      </Card>

      <section aria-labelledby="auto-heading" className="space-y-3">
        <h2 id="auto-heading" className="text-base font-semibold">Sent automatically</h2>
        <ul className="space-y-3">{automatic.map(card)}</ul>
      </section>
      <section aria-labelledby="button-heading" className="space-y-3">
        <h2 id="button-heading" className="text-base font-semibold">Sent when someone presses a button</h2>
        <ul className="space-y-3">{buttons.map(card)}</ul>
      </section>

      {testing && <TestModal item={testing} mode={o.mode} onClose={() => setTesting(null)} />}
      {forMeta && <MetaModal items={o.items.filter((i) => i.whatsappForMeta)} initial={forMeta} onClose={() => setForMeta(null)} />}
    </div>
  );
}

function TestModal({ item, mode, onClose }: { item: AutomationItem; mode: AutomationOverview['mode']; onClose: () => void }) {
  const available = item.channels.filter((c) => c.templateId);
  const [channel, setChannel] = useState<NotificationChannel>(available.find((c) => c.channel === 'whatsapp')?.channel ?? available[0]!.channel);
  const [to, setTo] = useState(() => { try { return localStorage.getItem(TEST_NUMBER_KEY) ?? ''; } catch { return ''; } });
  const [error, setError] = useState<string | null>(null);
  const [sentId, setSentId] = useState<string | null>(null);
  const send = useMutation({
    mutationFn: () => api.post<{ id: string }>('/notification-automations/test', { eventType: item.eventType, channel, to }),
    onSuccess: (r) => { try { localStorage.setItem(TEST_NUMBER_KEY, to); } catch { /* not remembered */ } setSentId(r.id); },
    onError: (e) => setError(e instanceof ApiError && e.fieldErrors.to ? e.fieldErrors.to : friendlyError(e).message),
  });
  const result = useQuery({
    queryKey: ['automation-test', sentId],
    queryFn: () => api.get<TestResult>(`/notification-automations/test/${sentId}`),
    enabled: !!sentId,
    refetchInterval: (query) => (['queued', 'processing'].includes(query.state.data?.status ?? 'queued') ? 1500 : false),
  });
  const status = result.data?.status;
  const done = status === 'sent' || status === 'delivered' || status === 'read';
  useEffect(() => { setError(null); }, [to, channel]);

  return (
    <Modal
      open
      onOpenChange={(o) => !o && onClose()}
      title={`Send a test: ${item.label}`}
      description="You receive the real wording, filled in with sample details such as “Meera” and “Glow Salon”."
      size="sm"
      footer={<><Button variant="outline" onClick={onClose}>Close</Button>{!sentId && <Button icon={<Send className="size-4" />} loading={send.isPending} disabled={to.trim().length < 5} onClick={() => send.mutate()}>Send test</Button>}</>}
    >
      <div className="space-y-4">
        <FormError message={error} />
        {!sentId ? (
          <>
            <Field label="Send it on">
              <Select value={channel} onChange={(e) => setChannel(e.target.value as NotificationChannel)}>
                {available.map((c) => <option key={c.channel} value={c.channel}>{NOTIFICATION_CHANNEL_LABELS[c.channel]}</option>)}
              </Select>
            </Field>
            <Field label={channel === 'email' ? 'Email address' : 'Mobile number'} hint={channel === 'email' ? undefined : 'With or without +91, for example 98765 43210.'}>
              <Input autoFocus type={channel === 'email' ? 'email' : 'tel'} inputMode={channel === 'email' ? 'email' : 'tel'} autoComplete="off" value={to} onChange={(e) => setTo(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && to.trim().length >= 5) send.mutate(); }} />
            </Field>
            {mode === 'console' && <InlineNotice tone="warning" title="Test mode">Nothing will reach the phone yet: the message is only written to the server log. It goes out for real once your administrator switches on live sending.</InlineNotice>}
          </>
        ) : (
          <div role="status" aria-live="polite">
            {!status || status === 'queued' || status === 'processing' ? <p className="text-sm text-muted">Waiting for the message to be sent…</p> : null}
            {done && <InlineNotice tone="success" title={<span className="inline-flex items-center gap-2"><CheckCircle2 className="size-5" aria-hidden />{mode === 'console' ? 'Test recorded' : 'Sent'}</span>}>{mode === 'console' ? 'Test mode: it was written to the server log, nothing reached the phone.' : `On its way to ${to}. It should arrive within a minute.`}</InlineNotice>}
            {status === 'failed' && <InlineNotice tone="danger" title="It could not be sent">{result.data?.lastError ?? result.data?.statusReason ?? 'The provider refused the message.'} <Link to="/notifications/logs" className="font-medium underline">See the delivery log</Link></InlineNotice>}
            {status === 'skipped' && <InlineNotice tone="warning" title="It was skipped">{result.data?.statusReason}</InlineNotice>}
          </div>
        )}
      </div>
    </Modal>
  );
}

/** For salons that create templates in Meta themselves: every message's wording in Meta's numbered form. */
function MetaModal({ items, initial, onClose }: { items: AutomationItem[]; initial: AutomationItem; onClose: () => void }) {
  const [eventType, setEventType] = useState(initial.eventType);
  const item = items.find((i) => i.eventType === eventType) ?? initial;
  const meta = item.whatsappForMeta!;
  return (
    <Modal open onOpenChange={(o) => !o && onClose()} title={`Text for Meta: ${item.label}`} description="Not needed normally: this exact wording is sent to WhatsApp for approval automatically. Use it only if you create templates in Meta yourself." size="md" footer={<Button onClick={onClose}>Done</Button>}>
      <div className="space-y-4 text-sm">
        <Field label="Message">
          <Select value={eventType} onChange={(e) => setEventType(e.target.value as AutomationItem['eventType'])}>
            {items.map((i) => <option key={i.eventType} value={i.eventType}>{i.label}</option>)}
          </Select>
        </Field>
        <div>
          <p className="mb-1 font-medium">Message text</p>
          <pre className="whitespace-pre-wrap rounded-lg border border-line bg-surface-2 p-3 font-sans">{meta.text}</pre>
          <Button className="mt-2" size="sm" variant="outline" icon={<Copy className="size-4" />} onClick={() => void copy(meta.text, 'Message text')}>Copy text</Button>
        </div>
        {meta.examples.length > 0 && (
          <div>
            <p className="mb-1 font-medium">Examples Meta asks for</p>
            <ol className="list-decimal space-y-0.5 pl-5 text-muted">{meta.examples.map((e, i) => <li key={i}>{`{{${i + 1}}}`} → <span className="text-fg">{e}</span></li>)}</ol>
          </div>
        )}
        <ul className="list-disc space-y-1 pl-5 text-muted">
          <li>Category: <strong className="text-fg">{WHATSAPP_TEMPLATE_CATEGORY[item.eventType] === 'MARKETING' ? 'Marketing' : 'Utility'}</strong>. Language: the one in your connection (English by default).</li>
          <li>Once Meta approves it, paste the template’s name into <Link to="/notifications/templates" className="font-medium text-primary hover:underline">Message templates</Link> → Edit → <em>WhatsApp approved template name</em>.</li>
        </ul>
      </div>
    </Modal>
  );
}
