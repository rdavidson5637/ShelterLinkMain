-- Close five tables to anything but the app (SL-PROD-02).
--
-- Every other table has row level security. These five never got it:
--   platform_owners         who may approve new shelters
--   platform_audit          what they did
--   shelter_applications    names, emails and phone numbers of charities asking to join
--   charity_register_cache  public register data
--   schema_migrations       which of these files have run
--
-- On Supabase a table in `public` without row level security can be read and
-- changed through Supabase's own web API by anyone with the project's anon key,
-- unless that API is off. ShelterLink never uses that API, so its two roles
-- (anon, authenticated) also lose their access to every table here.
--
-- The app's access does not change: it reaches these tables only as
-- shelterlink_platform. Migrations and scripts connect as the owner, which row
-- level security does not apply to.
--
-- No data is changed. Safe to run more than once. Back up first all the same.
-- Requires 062_app_roles_no_bypass.pg.sql.
--
-- Rollback:
--   ALTER TABLE <each of the five> DISABLE ROW LEVEL SECURITY;
--   DROP POLICY IF EXISTS platform_unscoped ON <each of the five>;
-- Nothing in ShelterLink needs the anon and authenticated grants back.

BEGIN;

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'platform_owners', 'platform_audit', 'shelter_applications', 'charity_register_cache', 'schema_migrations'
  ] LOOP
    CONTINUE WHEN to_regclass('public.' || t) IS NULL;
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    CONTINUE WHEN t = 'schema_migrations'; -- no app role reads it
    EXECUTE format('DROP POLICY IF EXISTS platform_unscoped ON public.%I', t);
    EXECUTE format(
      'CREATE POLICY platform_unscoped ON public.%I FOR ALL TO shelterlink_platform USING (true) WITH CHECK (true)', t);
  END LOOP;
END $$;

-- Supabase's API roles. Neither exists on an ordinary Postgres.
DO $$
DECLARE
  r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    CONTINUE WHEN NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r);
    EXECUTE format('REVOKE ALL ON ALL TABLES IN SCHEMA public FROM %I', r);
    EXECUTE format('REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM %I', r);
    -- And on tables this login makes later.
    EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM %I', r);
    EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON SEQUENCES FROM %I', r);
  END LOOP;
END $$;

COMMIT;
