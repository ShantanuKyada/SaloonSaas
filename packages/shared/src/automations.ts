import type { NotificationChannel, NotificationEventType } from './constants.js';
import type { WhatsAppHealth, WhatsAppTemplateState } from './whatsapp.js';

// The automatic messages a salon can switch on or off on one screen (Messages → Automations). Each one is a message
// template per channel; switching a channel on or off switches that template's `isActive`. "Offers" and "We miss you"
// are not listed: they are sent by campaigns, which have their own screen.

export type AutomationHow = 'automatic' | 'button';

export interface AutomationDef {
  eventType: NotificationEventType;
  how: AutomationHow;
  /** When the message goes out, in the words shown on the screen. */
  when: string;
  /** For messages sent by pressing a button: where the button is. */
  buttonAt?: string;
  /** Another screen that changes how this message behaves. */
  settings?: { label: string; to: string };
}

export const AUTOMATIONS: readonly AutomationDef[] = [
  { eventType: 'appointment_confirmation', how: 'automatic', when: 'Right after a booking is made, at the front desk or online.', buttonAt: 'Also: “Send confirmation again” on an appointment.' },
  { eventType: 'appointment_reminder', how: 'automatic', when: 'Before each appointment, at the times you choose.', buttonAt: 'Also: “Send reminder now” on an appointment.', settings: { label: 'Choose the reminder times', to: '/settings?tab=messages' } },
  { eventType: 'appointment_rescheduled', how: 'automatic', when: 'When a booking is moved to another time.' },
  { eventType: 'appointment_cancellation', how: 'automatic', when: 'When a booking is cancelled.' },
  { eventType: 'payment_receipt', how: 'automatic', when: 'When a payment is received.' },
  { eventType: 'visit_thank_you', how: 'automatic', when: 'After a service is finished: a thank-you to bring them back.' },
  { eventType: 'outstanding_reminder', how: 'button', when: 'When someone presses Remind for a customer who owes money.', buttonAt: 'Billing → Pending payments → Remind', settings: { label: 'Automatic reminders for unpaid balances', to: '/settings?tab=messages' } },
  { eventType: 'invoice_sent', how: 'button', when: 'When someone presses “Send bill” on a bill.', buttonAt: 'Billing → Bills → open a bill → Send bill' },
  { eventType: 'birthday', how: 'automatic', when: 'On the customer’s birthday. Only for customers who agreed to offers.' },
];

/** needs_attention: connected, but something stops delivery (see `whatsappIssue` and `whatsappHealth`). */
export type ChannelReadiness = 'ready' | 'test_mode' | 'not_connected' | 'needs_attention';

export interface AutomationChannel {
  channel: NotificationChannel;
  templateId: string | null;
  isActive: boolean;
  /** WhatsApp only: the name Meta approved for this message, needed to send to customers who have not written first. */
  providerTemplateName: string | null;
}

export interface AutomationItem {
  eventType: NotificationEventType;
  label: string;
  how: AutomationHow;
  when: string;
  buttonAt: string | null;
  settings: { label: string; to: string } | null;
  channels: AutomationChannel[];
  /** Messages for this trigger in the last 7 days, by status. */
  last7Days: Record<string, number>;
  /** The WhatsApp message in Meta's numbered form, to paste into Meta's template editor, with the example for each number. */
  whatsappForMeta: { text: string; examples: string[] } | null;
  /** Whether WhatsApp approved this message's wording (submitted automatically once WhatsApp is connected). */
  whatsappTemplate: WhatsAppTemplateState;
}

export interface AutomationOverview {
  /** console: messages are only written to the server log. live: they really go out. */
  mode: 'console' | 'live' | 'disabled';
  channels: Record<NotificationChannel, ChannelReadiness>;
  /** Where Meta must send delivery receipts (path only; the salon's public address goes in front of it). */
  whatsappWebhookPath: string;
  /** What Meta last said about the salon's WhatsApp number; null when WhatsApp is not connected. */
  whatsappHealth: WhatsAppHealth | null;
  /** The WhatsApp connection's latest problem in plain words (token not accepted, Meta unreachable, account blocked…). */
  whatsappIssue: string | null;
  items: AutomationItem[];
}
