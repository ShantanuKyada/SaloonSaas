-- The default WhatsApp wording of the offer and birthday messages was almost all placeholders
-- ("Hi {{customerName}}, {{message}} — {{salonName}}"), which WhatsApp refuses to approve. Salons that never changed it get
-- the new default (the same as packages/shared/src/templates.ts). Wording a salon edited itself is left alone.
update notification_templates
   set body = 'Hi {{customerName}}, a special offer from {{salonName}} for you: {{message}}', updated_at = now()
 where channel = 'whatsapp' and event_type = 'offer' and body = 'Hi {{customerName}}, {{message}} — {{salonName}}';

update notification_templates
   set body = 'Happy birthday {{customerName}}! Everyone at {{salonName}} wishes you a wonderful year. {{message}}', updated_at = now()
 where channel = 'whatsapp' and event_type = 'birthday' and body = 'Happy birthday {{customerName}}! {{message}} — {{salonName}}';
