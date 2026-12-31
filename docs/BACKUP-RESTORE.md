# Backup and restore

The step-by-step runbook is `docs/runbooks/backup-and-restore.md`.
Shell scripts: `scripts/backup-db.sh`, `scripts/restore-db.sh`, `scripts/verify-restore.sh`.

Once a bucket is set up, the app takes an encrypted backup every night at 02:40
and keeps seven daily and five weekly copies. Until then there is no automatic
backup. `npm run backup` takes one by hand. Neither writes a plaintext dump.

Keep a copy of `BACKUP_ENCRYPTION_KEY` somewhere other than Railway. A backup
without the key cannot be restored.

## Restore drill

`npm run backup:drill` on your own computer. This has not been run on a
production backup. Do not offer ShelterLink to another rescue until someone does
it and writes the date here.

| Date | Who | Dump file date | Made by | Restore time | Result | Notes (roles created, errors) |
| --- | --- | --- | --- | --- | --- | --- |
| | | | | | Not done | |

Tested on 31 December 2026 with made-up data only: a database set up like
Supabase was backed up through a local test bucket and restored to a new
Postgres 16 server. All 79 tables matched and the app started on the copy. That
does not replace the drill.

Supabase free tier pauses and has no point-in-time restore. This dump is the
restore path until the project is on a plan that has one.
