# Assisi pilot runbook

Two parts. **Part A** is the live pilot, on shelterlink.online with real
people. It has not started and must not start until every gate below passes or
Ryan has signed off the exception. **Part B** is the one-week demo trial with
made-up data, prepared earlier.

ShelterLink is free for shelters. There is no paid version.

# Part A: live pilot

Updated 24 December 2026. Nothing here has been agreed with Assisi. Anything
in `[square brackets]` is for Ryan to fill in. Keep real names, phone numbers
and email addresses out of this file: the repo is public. Write them in a
private note and put only the role here.

## A1. Who is involved

| Role | Who |
|---|---|
| Pilot lead | [Ryan to confirm] |
| Manager at the shelter | [name in private note] |
| Volunteers taking part | [number, names in private note] |
| Watches the first live admin login | [name] |

- Start date: [date]
- End date: [date]
- What counts as success: [agreed with the shelter]
- In the trial: [rota, sign-up, hours]
- Left out of the trial: [for example fostering, urgent cover, email]

## A2. Support route

- How people report a problem: [phone, email or message, and to whom]
- When someone will answer: [hours]
- If ShelterLink is down: the shelter uses [paper rota or their current way].
  Print the week sheet at the start of each week so there is always a copy.
- Forgotten password: until email is set up, nobody can reset their own. The
  page says so. [Who they contact]

## A3. Deploying

- Merging to `main` deploys to Railway straight away. Treat a merge as a deploy.
- Deploys do not run migrations. The start-up log says
  `[Schema] All migrations applied.` or names the missing ones.
- After each deploy: Railway says success, `npm run smoke` passes, and the
  start-up log is read.
- Do not deploy while a shift is being checked in.

## A4. Rolling back

Every pilot change is one PR with no database change, so undoing it is a
revert of that PR. Use the Revert button on GitHub, then merge the revert.
Revert the newest first.

If live is broken and there is no time for that, open the last good deployment
in Railway and choose Rollback. Then revert the PR as well, or the next merge
brings the problem back.

| PR | What it did |
|---|---|
| #140 | Test with a fixed date |
| #141 | Dashboard stays open when a panel fails |
| #142 | Busy is not signed out, limit per person |
| #143 | Start-up log names missing migrations |
| #144 | Overlapping shift warning |
| #145 | Shift list visible on phones |
| #146 | Phone calendar, contrast and accessibility |
| #147 | Says so when email is off |
| later PRs | Backup check, alert states, this runbook, private caching |

## A5. First live admin login

Railway keeps logs for 7 days, so do this within 7 days of the deploy.

1. Open Railway logs for `shelterlink-web`.
2. Sign in as an admin on live. Stay on Today for a minute, then reload it
   five times.
3. Pass: Today stays open, no jump to login, no "Something went wrong" page.
4. In the logs, filter by level `error`. A failed request writes a
   `[Request] 500` line naming the route, and the line above it with the same
   `requestId` names the cause.
5. If a banner says something did not load, note the time and the panel. The
   log line at that time names the cause.
6. Write the date and result here: [date, result]

The cause of the 9 December admin loop was never proven. Two causes were fixed
(#141 and #142). This check is what shows whether live is right.

## A6. Pilot gate

| Gate | Pass means | State on 24 December 2026 |
|---|---|---|
| Live matches `main` | Same commit, all migrations recorded, start-up log agrees | [check on the day] |
| Admin login on live | A5 done and passed | Not yet |
| Rota on desktop and phone | Add, edit, sign up, accept, cancel, overlap warning | Pass on a local copy |
| Auth, data, accessibility, speed | Checks pass, or Ryan accepts the exception | Pass on a local copy |
| Email | A real reset email arrives, or email is left out with Ryan's sign-off | Not yet |
| Backup | Key set, a backup taken and copied off the server | Not yet |
| Restore | Drill done on a production dump and written in `docs/BACKUP-RESTORE.md` | Not yet |
| People | A1 and A2 filled in | Not yet |
| Changes | Every live change is a merged PR Ryan approved | [check on the day] |

Do not call the pilot ready until every row says pass, or Ryan has written the
exception next to it.

# Part B: one-week demo trial

Prepared for SL-NEXT-21, 4 December 2026. This is preparation only. No one
has been contacted, no trial has started, and nothing here has been run
against production.

The trial uses only the seeded **Crosskennan Demo Shelter** from SL-NEXT-10
(`database/demo-seed.pg.sql`). It has fictional people and animals, 12 open
shifts across the next 7 days, 6 demo volunteers and a demo manager, and
one-click demo logins. Demo mode works only on a local or staging copy. It
cannot be turned on at shelterlink.online (`utils/demoMode.js`).

Files in this pack:

| File | Who uses it |
|---|---|
| `docs/pilot/ASSISI-PILOT-RUNBOOK.md` (this file) | Ryan, to set up and run the week |
| `docs/pilot/ASSISI-MANAGER-TRIAL-SCRIPT.md` | A shelter manager trying the staff side |
| `docs/pilot/ASSISI-VOLUNTEER-TRIAL-SCRIPT.md` | A volunteer trying the phone side |
| `docs/pilot/ASSISI-FEEDBACK-FORM.md` | Both, at the end of the week |

## How steps are marked

- **[demo-only]**: safe to do at any time. It touches only a local or demo
  database full of fictional `@example.com` accounts. It contacts no one and
  costs nothing.
- **[needs-Ryan-first]**: Ryan must decide or do this personally before it
  happens. This covers anything that contacts a person, changes Railway
  staging, spends money, or starts the trial.

If a step is not marked, treat it as **[needs-Ryan-first]**.

## 0. Before anything else

1. **[needs-Ryan-first]** Decide whether to run the trial. Nobody at Assisi
   has been told about it. Agents must not email, message or call Assisi
   staff or volunteers.
2. **[needs-Ryan-first]** Choose where the demo copy runs:
   - **Local** (Ryan's laptop, screen-shared or in person). Nothing to
     approve beyond this choice. See section 1.
   - **Staging demo copy** on Railway, so the shelter can open it on their
     own phones during the week. Railway staging changes need Ryan, and an
     extra service may cost money. See section 2.
3. **[needs-Ryan-first]** Decide who at the shelter takes part: one manager
   and one or two volunteers is enough. Do not write their names into the
   repo.

## 1. Local demo copy

These steps match `docs/DEMO-LOCAL.md` ("Seeded Demo Mode").

1. **[demo-only]** Create a throwaway local database (`createdb
   shelterlink_demo`) and set `.env` so `DATABASE_URL` is blank and
   `DB_NAME=shelterlink_demo`. Never put a staging or production
   `DATABASE_URL` here: the next step rebuilds every table in whatever
   database `.env` points at.
2. **[demo-only]** Leave every `EMAIL_*` setting and the VAPID push keys
   blank. With them blank, no email or push leaves the machine.
3. **[demo-only]** Keep `NODE_ENV=development` and
   `APP_URL=http://localhost:3000`.
4. **[demo-only]** Load the demo shelter:

   ```sh
   DEMO_MODE=true npm run db:demo
   ```

   It refuses if `APP_URL` is shelterlink.online, if `DEMO_MODE` is not
   `true`, or if the database holds any account that is not `@example.com`
   or `@shelterlink.org`.
5. **[demo-only]** Start the app:

   ```sh
   DEMO_MODE=true npm run dev
   ```

6. **[demo-only]** Open <http://localhost:3000/login.html>. Check that the
   **Demo mode** banner shows and that the two buttons appear: **Log in as
   demo manager** (Jordan Vance) and **Log in as demo volunteer** (Sam
   Brooks).

## 2. Staging demo copy (only if Ryan chooses it)

1. **[needs-Ryan-first]** Create or reuse a separate Railway service and a
   separate, empty database for the demo. Never point a demo copy at the
   production database (`mrfuvdugcjiqzviaixjr`) or at the normal staging
   database if it holds real accounts. `db:demo` refuses a database with
   real accounts, but do not rely on that alone.
2. **[needs-Ryan-first]** Set `DEMO_MODE=true`, `NODE_ENV=staging` and an
   `APP_URL` that is not shelterlink.online. One-click demo logins are
   refused when `NODE_ENV=production`.
3. **[needs-Ryan-first]** Leave `EMAIL_*` and VAPID keys unset on the demo
   service. Posting urgent cover sends email and push to qualified
   volunteers (`controllers/urgentCoverController.js` → `utils/notify`).
   The demo addresses are `@example.com`, which never deliver, but an
   unset provider means nothing is attempted at all. SMS stays off: no
   Twilio.
4. **[needs-Ryan-first]** Run `npm run migrate`, then `DEMO_MODE=true npm
   run db:demo` once against that demo database.
5. **[needs-Ryan-first]** Share the demo URL with the shelter. This is the
   point where the trial starts and someone is contacted, so only Ryan does
   it.

## 3. What the demo data looks like

Shifts are created relative to the day the data is loaded, so "today" in
the demo is always the real today.

| Day | Shift | Time | Filled | Notes |
|---|---|---|---|---|
| Today | Morning Dog Walking (`DWK42A`) | 09:00–12:00 | 1 of 4 | **Short**, urgent. Sam can claim it and check in. Needs Dog Walking Level 1 |
| Today | Cattery Care & Socialisation (`CAT73B`) | 13:00–16:00 | 2 of 3 | Partly filled |
| Tomorrow | Kennel Care & Cleaning (`KEN84C`) | 09:00–12:00 | 1 of 4 | **Short**, urgent |
| Tomorrow | Afternoon Dog Walking (`DWK59D`) | 13:00–16:00 | 2 of 3 | Needs Dog Walking Level 1 |
| +2 to +6 days | 8 more kennel, cattery and dog-walking shifts | | 2 of 3, 3 of 4 or 2 of 4 | Partly filled |

Sam Brooks (demo volunteer) is already booked on the +2 day cattery shift,
the +3 day morning dog walk and the +5 day kennel shift. The other five demo
volunteers are Hannah Reid, Callum Boyd, Priya Patel, Owen Gallagher and
Tessa Morgan. Tessa's Dog Walking Level 1 expires in 18 days, so the expiry
warnings have something to show.

Passwords, if the one-click buttons are not used: `DemoManager2026!` for
`demo.manager@example.com` and `DemoVolunteer2026!` for every volunteer
(see the header of `database/demo-seed.pg.sql`).

## 4. Running the week

The demo data resets itself every night in the 03:00 hour (shelter time)
while `DEMO_MODE=true` (`jobs/demoReset.js`, `utils/demoReset.js`). Each
morning the shelter starts again with the same 12 shifts, two of them short.
Anything entered the day before is gone, which is why feedback is collected
on the form in `ASSISI-FEEDBACK-FORM.md`, not inside the app.

| Day | What happens | Mark |
|---|---|---|
| Before day 1 | Ryan walks both scripts on the demo copy and notes anything that does not match | **[demo-only]** |
| Day 1 | Manager runs the manager script once with Ryan watching. Volunteer runs the volunteer script once | **[needs-Ryan-first]** (this is the trial starting) |
| Days 2–6 | They use the demo whenever they like. Either script can be repeated each day because the data resets overnight | **[needs-Ryan-first]** (only once day 1 has happened) |
| Day 7 | Each person fills in the feedback form. Ryan collects it | **[needs-Ryan-first]** |
| After day 7 | Ryan copies the answers into a private note. Do not commit names or answers that identify anyone to the repo | **[needs-Ryan-first]** |

To refresh the data by hand mid-day, run this. It refuses on production or
on a database with real accounts:

```sh
DEMO_MODE=true npm run db:demo-reset
```

**[demo-only]** on a local copy. **[needs-Ryan-first]** on a staging copy.

## 5. Things the trial does not cover

Do not promise these during the week. They are outside the demo or
deliberately later:

- Real Assisi data, real volunteers, real animals or photos. The homepage
  photo frame shows a labelled placeholder until a partner shelter gives
  written permission.
- SMS. It stays behind a disabled provider.
- Email and push delivery. They are off on the demo copy (see 2.3).
- Prices. The only pricing text in the repo is
  `docs/PRICING-NOTE-SMALL-SHELTERS.md`. Do not quote anything beyond it.

## 6. Stopping the trial

1. **[needs-Ryan-first]** Tell the shelter the demo is ending.
2. **[demo-only]** Local copy: stop `npm run dev` and `dropdb
   shelterlink_demo`.
3. **[needs-Ryan-first]** Staging copy: remove the demo service and its
   database on Railway, or set `DEMO_MODE` to `false`.

## Known catches found while writing the scripts

- **Check-out needs a few minutes.** Hours from check-out are rounded to
  the nearest quarter hour, and a zero result saves nothing
  (`utils/checkinHours.js`). Wait at least 8 minutes between Check in and
  Check out, or no hours appear on the hours report.
- **Cancel only shows more than 24 hours ahead.** Within 24 hours of a
  booked shift's start, the volunteer sees **Offer swap** instead of **Cancel**
  (`frontend/js/utils/myShiftsModel.js`, `getShiftActions`). The volunteer
  script therefore cancels the +5 day shift, not today's.
- **Undo lasts 6 seconds.** After Cancel, the Undo button stays for 6
  seconds (`UNDO_CANCEL_WINDOW_MS`). After that the cancel is saved.
- **Hours report is by month.** The seeded hours are 8 to 25 days old, so
  early in a month they sit in the previous month. New check-out hours land
  in the current month.
