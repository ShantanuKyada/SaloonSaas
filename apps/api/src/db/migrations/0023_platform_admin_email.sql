-- 0023 The platform administrator's sign-in email follows the product's name: admin@salonos.test becomes admin@ams.test.
-- Only the email changes; the password, two-step sign-in and open sessions stay. Does nothing on a new database, or when
-- the new address is already taken.
update users
   set email = 'admin@ams.test'
 where email = 'admin@salonos.test'
   and is_platform_admin
   and not exists (select 1 from users where email = 'admin@ams.test');
