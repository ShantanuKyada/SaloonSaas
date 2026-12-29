-- WhatsApp connections made before per-salon webhooks had no verify token for Meta's webhook handshake. Give each one a
-- random token (two random UUIDs, 244 random bits), so the connection card can show it without the salon saving again.
update organization_integrations
   set webhook_secret = replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '')
 where kind = 'whatsapp' and provider = 'meta_cloud' and webhook_secret is null;
