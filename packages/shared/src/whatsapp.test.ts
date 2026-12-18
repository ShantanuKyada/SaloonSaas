import { describe, expect, it } from 'vitest';
import { NOTIFICATION_EVENT_TYPES } from './constants.js';
import { DEFAULT_TEMPLATES, SAMPLE_TEMPLATE_VALUES } from './templates.js';
import { buildMetaTemplate, isMessageTemplateName, metaTemplateName, WHATSAPP_TEMPLATE_CATEGORY } from './whatsapp.js';

describe('turning a message into the wording submitted to WhatsApp', () => {
  it('numbers the placeholders in order and remembers which value goes where', () => {
    expect(buildMetaTemplate('Hi {{customerName}}, see you on {{ date }} at {{time}}. Thanks, {{customerName}}!')).toEqual({
      text: 'Hi {{1}}, see you on {{2}} at {{3}}. Thanks, {{4}}!',
      params: ['customerName', 'date', 'time', 'customerName'],
      problems: [],
    });
  });

  it('fixes what WhatsApp refuses but a person would not notice', () => {
    // Placeholders side by side, a placeholder at the very end, and runs of blank lines.
    expect(buildMetaTemplate('Hi {{customerName}}{{salonName}}\n\n\n\nBooked for {{date}}').text).toBe('Hi {{1}} {{2}}\n\nBooked for {{3}}.');
  });

  it('explains wording WhatsApp would reject instead of submitting it', () => {
    expect(buildMetaTemplate('{{customerName}}, your booking is confirmed.').problems[0]).toContain('starts with a placeholder');
    expect(buildMetaTemplate('Hi {{customerName}}, {{message}} {{salonName}}').problems[0]).toContain('mostly placeholders');
    expect(buildMetaTemplate(`Hi {{customerName}}, ${'very long '.repeat(110)}`).problems[0]).toContain('1024');
  });

  it('keeps every default WhatsApp message submittable, with an example for each value', () => {
    const whatsapp = DEFAULT_TEMPLATES.filter((t) => t.channel === 'whatsapp');
    expect(whatsapp.map((t) => t.eventType).sort()).toEqual([...NOTIFICATION_EVENT_TYPES].sort());
    for (const t of whatsapp) {
      const draft = buildMetaTemplate(t.body);
      expect({ event: t.eventType, problems: draft.problems }).toEqual({ event: t.eventType, problems: [] });
      for (const p of draft.params) expect({ event: t.eventType, param: p, example: SAMPLE_TEMPLATE_VALUES[p] ?? null }).not.toMatchObject({ example: null });
    }
  });

  it('files promotional messages as Marketing and service messages as Utility', () => {
    expect(WHATSAPP_TEMPLATE_CATEGORY.appointment_confirmation).toBe('UTILITY');
    expect(WHATSAPP_TEMPLATE_CATEGORY.payment_receipt).toBe('UTILITY');
    expect(WHATSAPP_TEMPLATE_CATEGORY.offer).toBe('MARKETING');
    expect(WHATSAPP_TEMPLATE_CATEGORY.visit_thank_you).toBe('MARKETING');
    expect(Object.keys(WHATSAPP_TEMPLATE_CATEGORY).sort()).toEqual([...NOTIFICATION_EVENT_TYPES].sort());
  });
});

describe('the name a wording is filed under at Meta', () => {
  it('is the same for the same wording and different for new wording or another language', () => {
    const a = metaTemplateName('appointment_confirmation', 'Hi {{1}}, you are booked.', 'en');
    expect(a).toMatch(/^salonos_appointment_confirmation_[0-9a-f]{8}$/);
    expect(metaTemplateName('appointment_confirmation', 'Hi {{1}}, you are booked.', 'en')).toBe(a);
    expect(metaTemplateName('appointment_confirmation', 'Hi {{1}}, you are all booked.', 'en')).not.toBe(a);
    expect(metaTemplateName('appointment_confirmation', 'Hi {{1}}, you are booked.', 'hi')).not.toBe(a);
  });

  it('keeps campaign wording apart from automatic messages', () => {
    const campaign = metaTemplateName('offer', 'Hi {{1}}, 20% off this week.', 'en', 'campaign');
    expect(campaign).toMatch(/^salonos_campaign_offer_[0-9a-f]{8}$/);
    expect(isMessageTemplateName(campaign, 'offer')).toBe(false);
    expect(isMessageTemplateName(metaTemplateName('offer', 'Hi {{1}}, 20% off this week.', 'en'), 'offer')).toBe(true);
    expect(isMessageTemplateName(metaTemplateName('appointment_reminder', 'x', 'en'), 'appointment_confirmation')).toBe(false);
  });
});
