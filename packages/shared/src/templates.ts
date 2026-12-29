import type { NotificationChannel, NotificationEventType } from './constants.js';

// Message templates use {{placeholders}}. Rendering is deliberately logic-less: unknown placeholders render empty,
// so a typo in a template can never leak internal data.

export const TEMPLATE_VARIABLES: Record<NotificationEventType, string[]> = {
  appointment_confirmation: ['customerName', 'salonName', 'branchName', 'services', 'date', 'time', 'staff', 'bookingNumber', 'branchPhone', 'manageLink'],
  appointment_reminder: ['customerName', 'salonName', 'branchName', 'services', 'date', 'time', 'staff', 'bookingNumber', 'branchPhone', 'manageLink'],
  appointment_cancellation: ['customerName', 'salonName', 'branchName', 'services', 'date', 'time', 'bookingNumber', 'branchPhone'],
  appointment_rescheduled: ['customerName', 'salonName', 'branchName', 'services', 'date', 'time', 'staff', 'bookingNumber', 'branchPhone', 'manageLink'],
  payment_receipt: ['customerName', 'salonName', 'branchName', 'amount', 'receiptNumber', 'method', 'date', 'balance'],
  outstanding_reminder: ['customerName', 'salonName', 'branchName', 'amount', 'branchPhone'],
  offer: ['customerName', 'salonName', 'message'],
  birthday: ['customerName', 'salonName', 'message'],
  re_engagement: ['customerName', 'salonName', 'message', 'daysSinceLastVisit'],
  staff_new_booking: ['staffName', 'customerName', 'salonName', 'branchName', 'services', 'date', 'time', 'bookingNumber'],
  visit_thank_you: ['customerName', 'salonName', 'branchName', 'services', 'staff', 'branchPhone'],
  invoice_sent: ['customerName', 'salonName', 'branchName', 'billNumber', 'amount', 'paid', 'balance', 'date', 'branchPhone'],
};

/** Example values for every placeholder: what previews and test messages are filled with. */
export const SAMPLE_TEMPLATE_VALUES: Record<string, string> = {
  customerName: 'Meera',
  salonName: 'Glow Salon',
  branchName: 'Rajkot',
  services: 'Hair Spa',
  date: 'Sat, 15 October',
  time: '5:00 PM',
  staff: 'Rahul',
  bookingNumber: 'BK261015-001',
  branchPhone: '+91 98765 43210',
  manageLink: 'https://example.com/b/abc',
  amount: '₹4,500',
  receiptNumber: 'RCT-RJT-2627-00012',
  billNumber: 'INV-RJT-2627-00012',
  paid: '₹4,000',
  method: 'UPI',
  balance: '₹500',
  message: 'Enjoy 10% off this week.',
  daysSinceLastVisit: '60',
  staffName: 'Rahul',
};

export function renderTemplate(template: string, variables: Record<string, string | number | null | undefined>): string {
  return template.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (_, name: string) => {
    const value = variables[name];
    return value === null || value === undefined ? '' : String(value);
  });
}

/**
 * WhatsApp (Meta) templates number their placeholders {{1}}, {{2}}… in the order they appear. This turns one of our
 * messages into that form so it can be pasted into Meta's template editor; `names` lists which of our placeholders
 * each number stands for (the same one can appear more than once). The order matches what the worker sends.
 */
export function toMetaTemplate(body: string): { text: string; names: string[] } {
  const names: string[] = [];
  const text = body.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (_, name: string) => {
    names.push(name);
    return `{{${names.length}}}`;
  });
  return { text, names };
}

export interface DefaultTemplate {
  eventType: NotificationEventType;
  channel: NotificationChannel;
  name: string;
  subject: string | null;
  body: string;
  /** Messages that were not asked for start switched off; the owner turns them on. */
  isActive: boolean;
}

const whatsappAndSms: Array<[NotificationEventType, string, string, boolean?]> = [
  [
    'appointment_confirmation',
    'Booking confirmation',
    'Hi {{customerName}}, your appointment at {{salonName}} ({{branchName}}) is confirmed.\nService: {{services}}\nDate: {{date}}\nTime: {{time}}\nWith: {{staff}}\nBooking no: {{bookingNumber}}\nSee, change or book again: {{manageLink}}',
  ],
  [
    'appointment_reminder',
    'Appointment reminder',
    'Reminder: {{customerName}}, we look forward to seeing you at {{salonName}} ({{branchName}}) on {{date}} at {{time}} for {{services}}. Need to change it? Call {{branchPhone}}.',
  ],
  [
    'appointment_cancellation',
    'Booking cancelled',
    'Hi {{customerName}}, your appointment at {{salonName}} on {{date}} at {{time}} ({{bookingNumber}}) has been cancelled. Call {{branchPhone}} to book again.',
  ],
  [
    'appointment_rescheduled',
    'Booking moved',
    'Hi {{customerName}}, your appointment at {{salonName}} ({{branchName}}) has moved to {{date}} at {{time}} with {{staff}}. Booking no: {{bookingNumber}}\nSee or change it: {{manageLink}}',
  ],
  [
    'payment_receipt',
    'Payment receipt',
    'Thank you {{customerName}}! We received {{amount}} by {{method}} on {{date}}. Receipt: {{receiptNumber}}. Balance pending: {{balance}}. — {{salonName}}',
  ],
  [
    'outstanding_reminder',
    'Pending payment reminder',
    'Hi {{customerName}}, your outstanding balance of {{amount}} at {{salonName}} is pending. Please contact or visit the salon ({{branchPhone}}) to settle your balance.',
  ],
  // WhatsApp refuses wording that is mostly placeholders, so these wrap the salon's own text in enough words of their own.
  ['offer', 'Offer', 'Hi {{customerName}}, a special offer from {{salonName}} for you: {{message}}'],
  ['birthday', 'Birthday wishes', 'Happy birthday {{customerName}}! Everyone at {{salonName}} wishes you a wonderful year. {{message}}'],
  ['re_engagement', 'We miss you', 'Hi {{customerName}}, we miss you at {{salonName}}! {{message}}'],
  // Sent to the team member, not the customer.
  ['staff_new_booking', 'New booking (team)', 'Hi {{staffName}}, new booking: {{customerName}} for {{services}} on {{date}} at {{time}} ({{branchName}}). Booking no: {{bookingNumber}}'],
  [
    'visit_thank_you',
    'Thank you after the visit',
    'Thank you for visiting {{salonName}} ({{branchName}}), {{customerName}}! We hope you enjoyed your {{services}} with {{staff}}. We would love to see you again.',
    false,
  ],
  [
    'invoice_sent',
    'Bill sent to the customer',
    'Hi {{customerName}}, here is your bill {{billNumber}} from {{salonName}} ({{branchName}}) dated {{date}}: total {{amount}}, paid {{paid}}, balance {{balance}}. Thank you!',
  ],
];

export const DEFAULT_TEMPLATES: DefaultTemplate[] = [
  ...whatsappAndSms.map(([eventType, name, body, active]) => ({ eventType, channel: 'whatsapp' as const, name, subject: null, body, isActive: active ?? true })),
  ...whatsappAndSms.map(([eventType, name, body, active]) => ({ eventType, channel: 'sms' as const, name, subject: null, body, isActive: active ?? true })),
  ...whatsappAndSms.map(([eventType, name, body, active]) => ({
    eventType,
    channel: 'email' as const,
    name,
    subject: eventType === 'staff_new_booking' ? 'New booking — {{salonName}}' : `${name} — {{salonName}}`,
    body,
    isActive: active ?? true,
  })),
];
