-- Volunteer reference nominations before staff send (SL-DAY-27).
-- Lets an applicant supply a referee's name and email (status = 'pending')
-- without generating a token or sending an email. Staff send the reference
-- request only on an explicit click, issuing a 14-day tokenised link.
--
-- Additive migration on the feature branch only. Do not apply to production
-- directly; sl-merge-green.sh applies pending migrations in order before merge.
--
-- Rollback:
--   ALTER TABLE volunteer_references DROP CONSTRAINT IF EXISTS fk_volunteer_references_requested_by;
--   ALTER TABLE volunteer_references DROP COLUMN IF EXISTS requested_by;
--   ALTER TABLE volunteer_references DROP COLUMN IF EXISTS created_at;
--   -- (Reverting status CHECK or NOT NULL requires removing 'pending' rows first.)

BEGIN;

ALTER TABLE volunteer_references
  ADD COLUMN IF NOT EXISTS created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP;

ALTER TABLE volunteer_references
  ADD COLUMN IF NOT EXISTS requested_by INTEGER DEFAULT NULL;

ALTER TABLE volunteer_references
  ALTER COLUMN requested_at DROP NOT NULL;

ALTER TABLE volunteer_references
  ALTER COLUMN token_hash DROP NOT NULL;

ALTER TABLE volunteer_references
  ALTER COLUMN expires_at DROP NOT NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
      FROM pg_constraint
     WHERE conname = 'fk_volunteer_references_requested_by'
  ) THEN
    ALTER TABLE volunteer_references
      ADD CONSTRAINT fk_volunteer_references_requested_by
      FOREIGN KEY (requested_by) REFERENCES users (user_id)
      ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;

DO $$
DECLARE
  c RECORD;
BEGIN
  FOR c IN
    SELECT conname
      FROM pg_constraint
     WHERE conrelid = 'volunteer_references'::regclass
       AND contype = 'c'
       AND pg_get_constraintdef(oid) ILIKE '%status%'
  LOOP
    EXECUTE format('ALTER TABLE volunteer_references DROP CONSTRAINT IF EXISTS %I', c.conname);
  END LOOP;

  ALTER TABLE volunteer_references
    ADD CONSTRAINT volunteer_references_status_chk
    CHECK (status IN ('pending', 'requested', 'received', 'declined', 'expired'));
END $$;

COMMIT;
