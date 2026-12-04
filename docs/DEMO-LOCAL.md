# Local demo (Assisi)

Run ShelterLink on your own machine against a local Postgres, with the demo
data loaded and the Assisi shelter renamed for the demo. Nothing here
touches staging or production.

Checked on macOS with Postgres 16 and Node 22, 9 Nov 2026.

## 1. Postgres

```sh
brew install postgresql@16
brew services start postgresql@16
createdb shelterlink
```

## 2. `.env`

```sh
cp .env.example .env
```

Then edit `.env`:

- Leave `DATABASE_URL=` blank. The app then uses `DB_HOST`, `DB_PORT`,
  `DB_USER`, `DB_PASSWORD` and `DB_NAME`.
- Set `DB_USER` to your Mac user name (Homebrew Postgres has no `postgres`
  user by default), leave `DB_PASSWORD` blank, and keep `DB_NAME=shelterlink`.
- Set `SESSION_SECRET` to any long random string, for example the output of
  `openssl rand -hex 32`.
- Keep `NODE_ENV=development` and `APP_URL=http://localhost:3000`.
- Leave the `EMAIL_*` settings blank. No email is sent locally.

Never put a staging or production `DATABASE_URL` in this file for a demo:
the next step deletes every table in the database it points at.

## 3. Load the demo data

```sh
npm install
npm run db:reset
```

`db:reset` drops and rebuilds every table in that database, then loads
the sample data. It refuses to run when `NODE_ENV=production`. The demo
logins are listed at the top of `database/seed.pg.sql`:

| Who | Email | Password |
|---|---|---|
| Admin | `admin@shelterlink.org` | `Admin123!` |
| Volunteers | any volunteer email in the seed file | `Password1` |

## 4. Name the shelter

`db:reset` already creates Assisi as shelter 1 (slug `assisi`). Rename it
for the demo with `--update`:

```sh
node scripts/create-shelter.js --update --slug assisi --name "Assisi demo"
```

Leaving out `--update` does not work here: without it the script tries to
create a new shelter, which needs `--admin-name`, `--admin-email` and
`--admin-password`, and the `assisi` slug is already taken anyway. Add
`--logo ./logo.png` (PNG or JPEG, under 512 KB) to set a logo too.

## 5. Run it

```sh
npm run dev
```

Open <http://localhost:3000>:

- `/login.html`: sign in as the admin above.
- `/s/assisi`: the public page, showing "Assisi demo".
- `/s/assisi/opportunities`: the public shift board.

## Optional: the platform owner queue

To show `/platform/shelters` as well, make the demo admin a platform owner
on this local database:

```sh
node scripts/platform-owner.js add --email admin@shelterlink.org
```

The script refuses production and any database that is not on localhost.

## Starting again

Run `npm run db:reset` and step 4 again. To remove the database
completely: `dropdb shelterlink`.

---

## Seeded Demo Mode (Crosskennan Demo Shelter — SL-NEXT-10)

For a self-contained demo copy with one-click manager and volunteer logins,
12 open shifts across the next 7 days (kennels, cattery, and dog walking),
6 fictional demo volunteers with qualifications, and 2 short shifts so the
amber/green coverage colours show up immediately:

1. Point `.env` at a local or dedicated staging database (never live
   production — `db:demo` refuses on `shelterlink.online` or any database
   containing non-fictional accounts):

   ```sh
   DEMO_MODE=true npm run db:demo
   DEMO_MODE=true npm run dev
   ```

2. Open <http://localhost:3000> (or `/s/crosskennan-demo`):
   - A **Demo mode** banner marks every page clearly as fictional data.
   - The homepage photo frame shows a plain labelled placeholder awaiting
     written sanctuary permission and credit (no stock photo).

3. Open <http://localhost:3000/login.html>:
   - **Log in as demo manager** (`demo.manager@example.com`, Jordan Vance) —
     opens the staff dashboard, Day Sheet (today's cover), and Week Sheet
     (amber `Short` cover on today and tomorrow; green `Partly filled` across
     the rest of the 7-day schedule).
   - **Log in as demo volunteer** (`demo.volunteer@example.com`, Sam Brooks) —
     approved and trusted for instant booking; can claim today's short
     Morning Dog Walking shift (`DWK42A`) and check in immediately.

4. To refresh the demo dataset in place without dropping the schema:

   ```sh
   DEMO_MODE=true npm run db:demo-reset
   ```

   When `DEMO_MODE=true`, the `demoReset` scheduled job also refreshes the
   demo data automatically in the 03:xx hour (shelter time).
