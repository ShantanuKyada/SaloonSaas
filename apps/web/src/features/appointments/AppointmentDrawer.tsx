import type { AppointmentDto, AppointmentEventDto, CustomFieldDto } from '@salon/shared';
import { APPOINTMENT_SOURCE_LABELS } from '@salon/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Clock, Copy, MessageCircle, Package, Pencil, Phone, Receipt } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { Money, PaymentBadge, PendingChip, StatusBadge } from '@/components/common/badges';
import { checkAnswers, CustomAnswerList, CustomFieldInputs, customFieldErrors, startingAnswers, useCustomFields, type CustomAnswers } from '@/components/common/CustomFields';
import { Button } from '@/components/ui/button';
import { Avatar, Badge, ErrorState, InlineNotice, Skeleton } from '@/components/ui/display';
import { Drawer, Menu, Modal } from '@/components/ui/overlay';
import { Input } from '@/components/ui/form';
import { toast } from 'sonner';
import { toastError } from '@/app/providers';
import { api } from '@/lib/api';
import { useCan, useFeature, useUser } from '@/lib/auth';
import { Field, Textarea } from '@/components/ui/form';
import { RepeatDialog, everyLabel } from './RepeatDialog';
import { useBranch } from '@/lib/branch';
import { fmtDateTime, fmtDay, fmtDuration, fmtTime } from '@/lib/format';
import { useAppointment } from '@/lib/queries';
import { nextActions, useAppointmentActions, useRefreshAppointments } from './actions';
import { friendlyError } from '@/lib/errors';

const EVENT_LABEL: Record<string, string> = { created: 'Booked', status_changed: 'Status changed', rescheduled: 'Moved to a new time', staff_changed: 'Team member changed', services_changed: 'Services changed', restored: 'Restored', billed: 'Billing', note: 'Note' };

export function AppointmentDrawer({ id, onClose }: { id: string; onClose: () => void }) {
  const { timezone } = useBranch();
  const can = useCan();
  const q = useAppointment(id);
  const actions = useAppointmentActions(timezone);
  const [showHistory, setShowHistory] = useState(false);
  const events = useQuery({ queryKey: ['appointment', id, 'events'], queryFn: () => api.get<AppointmentEventDto[]>(`/appointments/${id}/events`), enabled: showHistory });
  const a = q.data;
  const list = a ? nextActions(a, (p) => can(p), actions) : [];
  const primary = list.find((x) => x.primary);
  // The customer's private link (their booking and, with self-service, their other visits), to send by hand.
  const [link, setLink] = useState<string | null>(null);
  const makeLink = useMutation({ mutationFn: () => api.post<{ url: string }>(`/appointments/${id}/customer-link`), onSuccess: (r) => setLink(r.url), onError: toastError });
  const canLink = !!a && a.status !== 'waiting' && can('appointments.create');
  // Repeating visits: set up a repeat, or stop this visit and the later ones.
  const featureOn = useFeature();
  const [repeating, setRepeating] = useState(false);
  const [stopping, setStopping] = useState(false);
  // The business's own fields: answers given at booking (archived fields too), editable while the visit is open.
  const customFields = useCustomFields('appointment', { includeArchived: true });
  const allFields = customFields.data ?? [];
  const activeFields = allFields.filter((f) => f.status === 'active');
  const [editingDetails, setEditingDetails] = useState(false);
  const answered = !!a && allFields.some((f) => a.customValues[f.key] !== undefined);
  const canEditDetails = !!a && activeFields.length > 0 && can('appointments.update') && !['cancelled', 'no_show'].includes(a.status);
  const upcoming = !!a && ['scheduled', 'confirmed'].includes(a.status) && !!a.startAt;
  const canRepeat = upcoming && !a!.series && can('appointments.create') && featureOn('recurring');
  const canStop = upcoming && (a!.series?.later ?? 0) > 0 && can('appointments.cancel');
  const secondary = [
    ...list.filter((x) => !x.primary),
    ...(canRepeat ? [{ label: 'Repeat this booking…', run: () => setRepeating(true), tone: undefined }] : []),
    ...(canLink ? [{ label: 'Customer’s booking link', run: () => makeLink.mutate(), tone: undefined }] : []),
    ...(canStop ? [{ label: 'Cancel this and later visits…', run: () => setStopping(true), tone: 'danger' as const }] : []),
  ];

  return (
    <>
      <Drawer
        open
        onOpenChange={(o) => !o && onClose()}
        title={a ? `Booking ${a.bookingNumber}` : 'Appointment'}
        description={a ? `${APPOINTMENT_SOURCE_LABELS[a.source]}${a.queueNumber ? ` · Queue #${a.queueNumber}` : ''} · ${a.branchName}` : undefined}
        footer={
          a && (primary || secondary.length > 0) ? (
            <div className="flex w-full flex-wrap items-center justify-between gap-2">
              <Menu align="start" label="More actions" trigger={<Button variant="outline">More actions</Button>} items={secondary.map((s) => ({ label: s.label, onSelect: s.run, tone: s.tone }))} />
              {primary && (
                <Button onClick={primary.run} loading={actions.busy} icon={primary.key === 'bill' ? <Receipt className="size-4" /> : undefined}>
                  {primary.label}
                </Button>
              )}
            </div>
          ) : undefined
        }
      >
        {q.isLoading && <div className="space-y-3"><Skeleton className="h-16" /><Skeleton className="h-32" /></div>}
        {q.isError && <ErrorState error={q.error} onRetry={() => void q.refetch()} compact />}
        {a && (
          <div className="space-y-5">
            <div className="flex flex-wrap items-center gap-2">
              <StatusBadge status={a.status} />
              {a.paymentStatus && <PaymentBadge status={a.paymentStatus} />}
              {a.rescheduleCount > 0 && <Badge tone="neutral">Rescheduled {a.rescheduleCount}×</Badge>}
              {a.series && <Badge tone="info">{everyLabel(a.series.everyWeeks)}{a.series.position ? ` · visit ${a.series.position} of ${a.series.count}` : ''}</Badge>}
            </div>

            <div className="flex items-start gap-3 rounded-xl border border-line p-3">
              <Avatar name={a.customer.fullName} />
              <div className="min-w-0 flex-1">
                <Link to={`/customers/${a.customer.id}`} onClick={onClose} className="font-semibold text-fg hover:underline">{a.customer.fullName}</Link>
                <p className="flex flex-wrap items-center gap-x-3 text-xs text-muted">
                  <span>{a.customer.customerCode}</span>
                  {a.customer.mobile && <span className="inline-flex items-center gap-1"><Phone className="size-3" aria-hidden />{a.customer.mobile}</span>}
                </p>
              </div>
              <PendingChip amount={a.customer.outstanding} />
            </div>

            <div>
              <p className="mb-2 flex items-center gap-2 text-sm font-semibold"><Clock className="size-4 text-muted" aria-hidden />{a.startAt ? `${fmtDay(a.startAt, timezone, true)}, ${fmtTime(a.startAt, timezone)}–${fmtTime(a.endAt, timezone)}` : 'Waiting for a team member'}</p>
              <ul className="divide-y divide-line rounded-xl border border-line">
                {a.items.map((i) => (
                  <li key={i.id} className="flex items-center gap-3 px-3 py-2.5">
                    <span className="h-9 w-1 rounded-full" style={{ background: i.staffColor ?? i.categoryColor }} aria-hidden />
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-medium text-fg">{i.serviceName}</p>
                      <p className="text-xs text-muted">{i.staffName ?? 'No team member yet'}{i.startAt ? ` · ${fmtTime(i.startAt, timezone)}` : ''} · {fmtDuration(i.durationMinutes)}</p>
                    </div>
                    {i.buyPackageName ? <Badge tone="success"><Package className="size-3" aria-hidden /> {i.buyPackageName} (bought at this visit)</Badge> : i.customerPackageItemId ? <Badge tone="success"><Package className="size-3" aria-hidden /> Package</Badge> : <Money value={i.price} className="text-sm" />}
                  </li>
                ))}
              </ul>
              <p className="mt-2 flex justify-between text-sm"><span className="text-muted">Estimated total</span><Money value={a.estimatedAmount} className="font-semibold" /></p>
            </div>

            {a.invoiceNumber && (
              <InlineNotice tone="success" title={`Billed: ${a.invoiceNumber}`} action={a.invoiceId ? <Link to={`/billing/bills/${a.invoiceId}`} onClick={onClose} className="text-sm font-medium underline">View bill</Link> : undefined} />
            )}
            {(answered || canEditDetails) && (
              <div>
                <div className="mb-1.5 flex items-center justify-between gap-2">
                  <p className="text-xs font-medium text-muted">Details</p>
                  {canEditDetails && <Button size="sm" variant="ghost" icon={<Pencil className="size-3.5" />} onClick={() => setEditingDetails(true)}>{answered ? 'Edit' : 'Add details'}</Button>}
                </div>
                {answered ? <CustomAnswerList fields={allFields} values={a.customValues} timezone={timezone} className="rounded-xl border border-line p-3" /> : <p className="text-sm text-muted">Nothing filled in yet.</p>}
              </div>
            )}
            {a.notes && (
              <div>
                <p className="text-xs font-medium text-muted">Notes</p>
                <p className="mt-0.5 whitespace-pre-wrap text-sm">{a.notes}</p>
              </div>
            )}
            {a.internalNotes && can('appointments.view') && (
              <div>
                <p className="text-xs font-medium text-muted">Internal remarks</p>
                <p className="mt-0.5 whitespace-pre-wrap text-sm">{a.internalNotes}</p>
              </div>
            )}
            {a.cancellationReason && ['cancelled', 'no_show'].includes(a.status) && <InlineNotice tone="warning" title="Why">{a.cancellationReason}</InlineNotice>}

            <div>
              <button type="button" onClick={() => setShowHistory((s) => !s)} className="text-sm font-medium text-primary hover:underline">{showHistory ? 'Hide history' : 'Show history'}</button>
              {showHistory && (
                <ol className="mt-3 space-y-3 border-l border-line pl-4">
                  {events.isLoading && <Skeleton className="h-10" />}
                  {events.data?.map((e) => (
                    <li key={e.id} className="relative text-sm">
                      <span className="absolute -left-[21px] top-1.5 size-2 rounded-full bg-primary" aria-hidden />
                      <p className="font-medium text-fg">{EVENT_LABEL[e.eventType] ?? e.eventType}{e.toStatus ? `: ${e.toStatus.replace('_', ' ')}` : ''}</p>
                      <p className="text-xs text-muted">{fmtDateTime(e.createdAt, timezone)}{e.actorName ? ` · ${e.actorName}` : ''}</p>
                    </li>
                  ))}
                </ol>
              )}
            </div>
          </div>
        )}
      </Drawer>
      {actions.dialogs}
      {link && a && <BookingLinkDialog url={link} customerName={a.customer.fullName} mobile={a.customer.mobile} onClose={() => setLink(null)} />}
      {repeating && a && <RepeatDialog appointment={a} timezone={timezone} onClose={() => setRepeating(false)} />}
      {editingDetails && a && <DetailsDialog appointment={a} fields={activeFields} onClose={() => setEditingDetails(false)} />}
      {stopping && a?.series && <StopRepeatsDialog id={a.id} later={a.series.later} onClose={() => setStopping(false)} />}
    </>
  );
}

/** A fresh private link for the customer: copy it, or send it on WhatsApp with a short note. */
function BookingLinkDialog({ url, customerName, mobile, onClose }: { url: string; customerName: string; mobile: string | null; onClose: () => void }) {
  const salon = useUser().organization?.name ?? 'the salon';
  const phone = mobile && /^[+\d\s-]+$/.test(mobile) ? mobile.replace(/[^\d]/g, '') : '';
  const text = encodeURIComponent(`Hi ${customerName.split(' ')[0]}, here is your booking at ${salon}. You can see it, change it or book again here: ${url}`);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      toast.success('Link copied');
    } catch {
      toast.error('Could not copy. Select the link and copy it yourself.');
    }
  };
  return (
    <Modal open onOpenChange={(o) => !o && onClose()} title="Customer’s booking link" description={`A private link for ${customerName}. It opens this booking and their other visits. Anyone with the link can see them, so send it only to the customer.`} size="sm"
      footer={<><Button variant="outline" icon={<Copy className="size-4" />} onClick={() => void copy()}>Copy link</Button>{phone.length >= 10 && <a className="inline-flex h-10 items-center gap-2 rounded-lg bg-primary px-4 text-sm font-semibold text-primary-fg hover:opacity-90" href={`https://wa.me/${phone}?text=${text}`} target="_blank" rel="noreferrer"><MessageCircle className="size-4" aria-hidden />Send on WhatsApp</a>}</>}>
      <Input readOnly value={url} aria-label="Booking link" onFocus={(e) => e.currentTarget.select()} />
    </Modal>
  );
}

/** Cancels this visit and the later ones of its series, with one message to the customer. */
function StopRepeatsDialog({ id, later, onClose }: { id: string; later: number; onClose: () => void }) {
  const client = useQueryClient();
  const [reason, setReason] = useState('');
  const stop = useMutation({
    mutationFn: () => api.post<{ cancelled: number }>(`/appointments/${id}/cancel-following`, { reason: reason.trim() || undefined }),
    onSuccess: async (r) => { toast.success(r.cancelled === 1 ? '1 visit cancelled' : `${r.cancelled} visits cancelled`); await client.invalidateQueries(); onClose(); },
    onError: toastError,
  });
  return (
    <Modal open onOpenChange={(o) => !o && onClose()} title="Cancel this and later visits?" description={`This visit and the ${later === 1 ? 'next one' : `${later} after it`} will be cancelled. Earlier visits stay booked.`} size="sm"
      footer={<><Button variant="outline" onClick={onClose}>Keep them</Button><Button variant="danger" loading={stop.isPending} onClick={() => stop.mutate()}>Cancel {later + 1} visits</Button></>}>
      <Field label="Reason" optional><Textarea rows={2} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="For example: moving away" /></Field>
    </Modal>
  );
}

/** Change the answers to the business's own appointment fields. No message goes to the customer. */
function DetailsDialog({ appointment, fields, onClose }: { appointment: AppointmentDto; fields: CustomFieldDto[]; onClose: () => void }) {
  const refresh = useRefreshAppointments();
  const [answers, setAnswers] = useState<CustomAnswers>(() => startingAnswers(fields, appointment.customValues));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const save = useMutation({
    mutationFn: () => api.put<AppointmentDto>(`/appointments/${appointment.id}`, { version: appointment.version, notifyCustomer: false, customValues: answers }),
    onSuccess: () => { refresh(); toast.success('Details saved'); onClose(); },
    onError: (e) => setErrors(customFieldErrors(e)),
  });
  const submit = () => {
    const problems = checkAnswers(fields, answers, appointment.customValues);
    setErrors(problems);
    if (Object.keys(problems).length === 0) save.mutate();
  };
  const err = save.error && Object.keys(errors).length === 0 ? friendlyError(save.error) : null;
  return (
    <Modal open onOpenChange={(o) => !o && onClose()} title="Booking details" description={`${appointment.customer.fullName} · ${appointment.bookingNumber}`} persistent
      footer={<><Button variant="outline" onClick={onClose}>Cancel</Button><Button loading={save.isPending} onClick={submit}>Save details</Button></>}>
      <div className="space-y-4">
        {err && <InlineNotice tone="danger" title={err.title}>{err.message}</InlineNotice>}
        <CustomFieldInputs fields={fields} answers={answers} onChange={setAnswers} errors={errors} />
      </div>
    </Modal>
  );
}
