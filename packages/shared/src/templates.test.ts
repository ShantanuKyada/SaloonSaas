import { describe, expect, it } from 'vitest';
import { AUTOMATIONS } from './automations.js';
import { NOTIFICATION_EVENT_TYPES } from './constants.js';
import { DEFAULT_TEMPLATES, renderTemplate, TEMPLATE_VARIABLES, toMetaTemplate } from './templates.js';

describe('Meta template form', () => {
  it('numbers every placeholder in the order it appears, repeats included', () => {
    const { text, names } = toMetaTemplate('Hi {{customerName}}, {{ services }} on {{date}} at {{time}}. See you, {{customerName}}!');
    expect(text).toBe('Hi {{1}}, {{2}} on {{3}} at {{4}}. See you, {{5}}!');
    expect(names).toEqual(['customerName', 'services', 'date', 'time', 'customerName']);
  });

  it('leaves a message without placeholders alone', () => {
    expect(toMetaTemplate('Thank you!')).toEqual({ text: 'Thank you!', names: [] });
  });

  it('gives the same values in the same order that rendering the original message would', () => {
    const body = 'Hi {{customerName}}, your bill {{billNumber}} is {{amount}}.';
    const values = { customerName: 'Meera', billNumber: 'INV-1', amount: '₹500' };
    const { text, names } = toMetaTemplate(body);
    const filled = text.replace(/\{\{(\d+)\}\}/g, (_, n: string) => values[names[Number(n) - 1] as keyof typeof values]);
    expect(filled).toBe(renderTemplate(body, values));
  });
});

describe('default messages', () => {
  it('exist for every event on every channel, and only use placeholders their event offers', () => {
    for (const eventType of NOTIFICATION_EVENT_TYPES) {
      for (const channel of ['whatsapp', 'email', 'sms'] as const) {
        const template = DEFAULT_TEMPLATES.find((t) => t.eventType === eventType && t.channel === channel);
        expect(template, `${eventType} ${channel}`).toBeDefined();
        const used = [...template!.body.matchAll(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g)].map((m) => m[1]!);
        for (const name of used) expect(TEMPLATE_VARIABLES[eventType], `${eventType} uses ${name}`).toContain(name);
      }
    }
  });

  it('start the thank-you off, because nobody asked for it, and everything else on', () => {
    expect(DEFAULT_TEMPLATES.filter((t) => t.eventType === 'visit_thank_you').every((t) => !t.isActive)).toBe(true);
    expect(DEFAULT_TEMPLATES.filter((t) => t.eventType !== 'visit_thank_you').every((t) => t.isActive)).toBe(true);
  });
});

describe('automation catalogue', () => {
  it('lists each trigger once, with real events only', () => {
    const events = AUTOMATIONS.map((a) => a.eventType);
    expect(new Set(events).size).toBe(events.length);
    for (const event of events) expect(NOTIFICATION_EVENT_TYPES).toContain(event);
  });

  it('keeps campaign messages off the automations screen', () => {
    const events = AUTOMATIONS.map((a) => a.eventType);
    expect(events).not.toContain('offer');
    expect(events).not.toContain('re_engagement');
  });

  it('names where the button is for every button-triggered message', () => {
    for (const a of AUTOMATIONS.filter((x) => x.how === 'button')) expect(a.buttonAt, a.eventType).toBeTruthy();
  });
});
