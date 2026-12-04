# Assisi pilot: volunteer trial script

For a volunteer trying ShelterLink on a phone during the one-week trial. It
uses only the fictional **Crosskennan Demo Shelter**. You sign in as Sam
Brooks, a demo volunteer. Nothing you do here reaches a real person, and
the demo data resets every night.

Setup is in `docs/pilot/ASSISI-PILOT-RUNBOOK.md`. Markings:

- **[demo-only]**: safe on the demo copy at any time.
- **[needs-Ryan-first]**: Ryan has to set this up or approve it first.

It takes about 15 minutes, including an 8-minute wait between checking in
and checking out.

## Before you start

1. **[needs-Ryan-first]** Ryan has given you the demo address. On Ryan's
   laptop it is `http://localhost:3000`. A phone can only open it if Ryan
   has set up a staging demo link.
2. **[demo-only]** Every page shows a **Demo mode** banner. If you do not
   see it, stop and tell Ryan.

## 1. Sign in

1. **[demo-only]** Open `/login.html` and press **Log in as demo
   volunteer**. You land on **My shifts**.
2. **[demo-only]** Look at **Your next shift** and **Coming up**. Sam is
   already booked on three shifts later this week.

## 2. Claim a shift

1. **[demo-only]** Scroll to **Open shifts to claim**.
2. **[demo-only]** Find today's **Morning Dog Walking** (09:00–12:00). It is
   short: 1 of 4 places filled.
3. **[demo-only]** Press **Claim**. You should see "You are booked for…"
   straight away, with no wait for staff. The demo shelter lets trusted
   volunteers book instantly.
4. **[demo-only]** The shift moves to **Your next shift** with the label
   **Today**.

What to notice: was it obvious which shift needed you most?

## 3. Check in

1. **[demo-only]** On today's Morning Dog Walking, press **Check in**. You
   should see "Checked in for…" and the label changes to **Checked in**.
   In demo mode you can check in at any time on the shift's day, not only
   from an hour before.
2. **[demo-only]** Optional: wait at least 8 minutes, then press **Check
   out**. You should see "Checked out of… Hours recorded." Checking out
   sooner records no hours, because time is rounded to the nearest quarter
   hour. The manager can then find these hours on **Hours by team**.

## 4. Cancel, then undo

You can only cancel a booked shift more than 24 hours before it starts.
Inside 24 hours you see **Offer swap** instead, so use a shift later in the
week.

1. **[demo-only]** Under **Coming up**, find Sam's **Kennel Care &
   Cleaning** shift five days from today (09:00–12:00).
2. **[demo-only]** Press **Cancel**. A message says "Cancelled…" with an
   **Undo** button.
3. **[demo-only]** Press **Undo** within 6 seconds. The message changes to
   "Kept…" and the shift is still in **Coming up**.
4. **[demo-only]** Optional: press **Cancel** again and let the 6 seconds
   run out. The cancel is then saved and the place goes back on the open
   list. It returns at the overnight reset.

What to notice: did you feel safe pressing Cancel, knowing Undo was there?

## 5. If the manager posted urgent cover

1. **[demo-only]** If the manager tester has just posted an urgent-cover
   card, it shows under **Urgent cover needed** at the top of **My
   shifts**. Sam holds Kennel Care, so Sam can claim it with one tap.

## 6. Finish

1. **[demo-only]** Log out.
2. **[needs-Ryan-first]** Fill in `docs/pilot/ASSISI-FEEDBACK-FORM.md` at
   the end of the week. Ryan collects it. Anything you did in the demo is
   cleared overnight.
