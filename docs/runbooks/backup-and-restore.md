# Backup and restore

ShelterLink stores personal data in Postgres. The dump is the copy you can
rebuild from. Supabase's free project does not give you point-in-time restore.
This runbook is the restore path.

The database is Postgres. The scripts use `pg_dump` and `psql`. `pg_dump`
reads one consistent snapshot and includes functions and triggers.

## Nightly backup (the one that matters)

At 02:40 the app dumps the database, encrypts it and puts it in a storage
bucket. It reads the copy back and checks it decrypts before calling it done.
It is off until these are set on Railway:

| Variable | What |
|---|---|
| `BACKUP_ENCRYPTION_KEY` | At least 16 characters. Keep a second copy somewhere that is not Railway. Without it no backup can be opened |
| `BACKUP_STORAGE_ENDPOINT` | The bucket's S3 address |
| `BACKUP_STORAGE_BUCKET` | Bucket name. Private, and used for nothing else |
| `BACKUP_STORAGE_ACCESS_KEY_ID` | A key that can only read and write that bucket |
| `BACKUP_STORAGE_SECRET_ACCESS_KEY` | |

Optional: `BACKUP_STORAGE_REGION` (default `auto`) and
`BACKUP_STORAGE_FORCE_PATH_STYLE` (default `true`).

- **Is it on?** The start-up log says `Nightly off-site backup is off until
  these are set` and names what is missing. Once on, look for
  `[Job:offsiteBackup] stored` after 02:40. A failure is logged as an error.
- **What is kept.** Seven daily copies and five weekly ones. Names are reused,
  so the oldest is about five weeks old. Someone who has been erased can still
  be in a backup for that long. If a backup is ever restored for real, erase
  them again.
- **What is in it.** The `public` schema only, which is all of ShelterLink.
  Files in a separate `OBJECT_STORAGE_*` bucket are not included.

## Drill: prove it restores

On your own computer, with Postgres running and the same five variables in
`.env`:

```bash
npm run backup:drill
```

It fetches the newest backup, loads it into a new local database, checks every
table has the number of rows the backup holds, and drops the copy. It ignores
`DATABASE_URL` and refuses any Postgres that is not on this computer. Set
`DRILL_DATABASE_URL` if yours needs a user name or password.

Needs `psql` at the same major version as the live database or newer. If it
says `invalid command \restrict`, update your Postgres tools. The computer
should have disk encryption: for a minute it holds real personal data.

Write the date in `docs/BACKUP-RESTORE.md`. Run it again after any change to
how backups are taken, and every few months.

## Take one by hand

```bash
npm run backup -- --check
npm run backup
```

The check changes nothing and says whether the key, `pg_dump`, the database and
the folder are ready. The backup goes in `backups/`, or `BACKUP_DIR` if set, and
copies older than 14 days are deleted. On Railway that folder is lost on the
next deploy, so run this on another machine.

To drill a file made this way: `npm run backup:drill -- backups/<file>`.

## Backups made before January 2027

Do not rely on them. They held Supabase's own schemas as well, and loading one
into an ordinary Postgres stops at `role "supabase_admin" does not exist`.
Found on 31 December 2026 with a local database set up like Supabase. The
24 December test passed because its database had none of Supabase's extras.

## Restore

You need the encrypted file and the same `BACKUP_ENCRYPTION_KEY`.

1. Create an empty database. Do not use the live database name.
2. Run:

```bash
./scripts/restore-db.sh /path/shelterlink-YYYY-MM-DD-HHMMSS.sql.gz.enc scratch_db_name
```

The script refuses if the target name is the one in `DATABASE_URL` or `DB_NAME`,
and it refuses if that database already has a `users` table. The override is
`--i-know-this-is-production`. Do not use that override for a drill.

## Check that the restore worked

```bash
BACKUP_DIR=/var/backups/shelterlink ./scripts/verify-restore.sh
```

This creates a scratch database, restores the latest dump, compares row counts
for users, profiles, shifts, applications, hours, animals, and group bookings,
prints pass or fail, and drops the scratch database. The read against the
source database is counts only.

If `createdb` fails, the host does not let this login create databases. That
is normal on the Supabase pooler. Run the drill against a local Postgres, with
`DATABASE_URL` pointed at that local server and the dump file you copied off
production.

## Encrypting backups

The dump contains names, emails, phone numbers, addresses, dates of birth, and
emergency contacts. `backup-db.sh` will not leave a plaintext file. Keep
`BACKUP_ENCRYPTION_KEY` somewhere that is not the server that holds the dumps.
A backup without the key cannot be restored. Losing the key and the server
together means the data is gone.

`verify-restore.sh` compares the scratch copy with the database named by
`DATABASE_URL` on the same server. That is only a useful comparison when that
server already holds a full copy. For the drill below, where a production dump
is loaded onto a separate local Postgres, use `npm run backup:drill`
instead. Never run `verify-restore.sh` with `DATABASE_URL` pointing at
production: it runs `createdb` and a restore on whatever server that URL names.

## Still to confirm

- Which bucket to use, and who besides Ryan holds `BACKUP_ENCRYPTION_KEY`.
- Whether five weeks is how long Assisi wants copies kept.
- The date a drill was first run on a real backup.
