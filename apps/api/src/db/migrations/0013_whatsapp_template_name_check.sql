-- 0012 checked template names with the regular expression '^[a-z0-9_]{1,512}$'. PostgreSQL allows a repeat count of at most
-- 255, so that check failed on every insert ("invalid repetition count(s)"). Same rule, written so PostgreSQL accepts it.
alter table whatsapp_templates drop constraint whatsapp_templates_name_check;
alter table whatsapp_templates add constraint whatsapp_templates_name_check check (name ~ '^[a-z0-9_]+$' and length(name) <= 512);
