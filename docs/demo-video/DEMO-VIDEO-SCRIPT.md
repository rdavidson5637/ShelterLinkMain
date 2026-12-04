# ShelterLink 5-minute demo video: script

A timed walkthrough for a screen recording. It uses only the seeded
**Crosskennan Demo Shelter** (fictional people, animals and shifts). Ryan or
Michael records it. The one-page shot list is
`docs/demo-video/DEMO-SHOT-LIST.md`.

| Mark | Beat | Who is signed in |
|---|---|---|
| 0:00 | Landing page and Today screen | Manager (window A) |
| 1:00 | Claim a shift | Volunteer (window B), then a glance at A |
| 2:30 | Urgent cover | Manager (A), then volunteer (B) |
| 3:30 | Check in and hours | Volunteer (B), then manager (A) |
| 4:30 | Onboarding pipeline | Manager (A) |

Every click below was walked through once on a freshly built local demo on
4 December 2026. The on-screen text quoted here is what the demo showed.

Bold text in **Click** lines is the exact label on screen. Text in quote
blocks is what to say. Nothing in the spoken words is a price, a statistic
or a quote from a real person. Read the numbers off the screen if you want
to say them, because dates and counts move with the day you record.

---

## Before you record (about 10 minutes, off camera)

Do these in order, on the day you record. Use a local demo database or a
staging demo copy Ryan has already set up. Never production.

1. **Rebuild the demo data from scratch.** On a local demo database:

   ```sh
   DEMO_MODE=true npm run db:demo
   DEMO_MODE=true npm run dev
   ```

   Use `db:demo`, not `db:demo-reset`. Posting urgent cover is limited to
   once per shift per day, and that limit survives `db:demo-reset`. If you
   rehearsed the urgent-cover beat earlier the same day, only a full
   `db:demo` lets you post it again for the take.

   Restart `npm run dev` after the rebuild. One run of this script makes
   about 160 API calls and the default limit is 300 per 15 minutes, so a
   rehearsal plus a take can hit it. On a local demo the counter is held in
   memory and a restart clears it.

   On a staging demo copy, ask Ryan to do this step. Do not change staging
   yourself.

2. **Add one fictional applicant** so the onboarding pipeline has someone
   in it. Open `/register.html` and create:

   | Field | Value |
   |---|---|
   | First name | `Alex` |
   | Last name | `Rowan` |
   | Email address | `alex.rowan@example.com` |
   | Phone number | `07700900123` |
   | Password | `DemoApplicant2026!` (both boxes) |

   Tick **I have read the privacy notice**, press **Create account**. You
   see "Registration successful! Redirecting to login...". Do not sign in
   as Alex. No email is sent on a local demo. The nightly 03:xx demo reset
   and any `db:demo` rebuild remove Alex, so do this after step 1.

3. **Two browser windows, same size, 1280 x 720, zoom 110%:**
   - **Window A**: a normal window on `/` (the landing page). Signed out.
   - **Window B**: a private or incognito window, so it has its own
     sign-in. Open `/login.html`, press **Log in as demo volunteer**. Leave
     it on **My shifts**.
   - Hide the bookmarks bar. Close other tabs. Turn off notifications.

4. **Check the starting state** in window B: **Open shifts to claim**
   lists today's **Morning Dog Walking**, 09:00 - 12:00, marked **Needs
   cover**. If it is missing, go back to step 1.

5. **Check which month has hours.** The seeded hours sit 8 to 25 days
   before the day you rebuild. In window A (sign in as demo manager, then
   sign out again), open **Hours by team** and note which month shows
   rows. Early in a month this is last month. You type that month at 3:30.

Record the whole screen or window A's area. You switch between the two
windows by clicking them, so place them side by side or use one screen and
Cmd-Tab (Alt-Tab on Windows).

---

## 0:00 Landing page and Today screen

**Window A.** Start on the landing page, scrolled to the top. The yellow
**Demo mode** bar is visible.

| Time | Click | Say |
|---|---|---|
| 0:00 | Nothing. Let the page sit. | "This is ShelterLink, a volunteer system for animal shelters. Everything you'll see is a demo shelter called Crosskennan, with made-up people, animals and shifts. That yellow bar is on every page to say so." |
| 0:15 | Scroll slowly to **Try it in 5 minutes**, then back up. | "A volunteer lands here, sees open shifts, and registers. Today I'll show both sides: the manager running the day, and a volunteer picking up a shift." |
| 0:25 | **Sign in** (top right), then **Log in as demo manager**. | "I'm signing in as the demo manager." |
| 0:30 | You land on **Today**. Point at the date line under the heading, then the four boxes **On today**, **Today's cover**, **Short shifts**, **Urgent**. | "This is the first screen a manager sees in the morning. Who's on today, how much of today is covered, and what's short." |
| 0:40 | Point at **Who is on today**, then the **Morning Dog Walking** row: **1 / 4**, **Short**, Hannah Reid **Expected**, **Animals: Bramble, Milo**. | "Each shift shows who's booked, whether they've arrived, and which animals they'll be working with. This morning's dog walk has one person out of four." |
| 0:50 | Point at **Short shifts** and **This week's cover**. | "Short shifts are pulled out on their own, and the week strip shows which days need people. No spreadsheet, no group chat." |

## 1:00 Claim a shift as the demo volunteer

**Switch to window B** (already signed in as Sam Brooks, on **My shifts**).

| Time | Click | Say |
|---|---|---|
| 1:00 | Nothing yet. Let **My shifts** sit. | "Now the volunteer's side. This is Sam, a demo volunteer, on their phone or laptop." |
| 1:10 | Point at **Signed in as Sam. Next shift first, one tap to act.**, then **Your next shift** and **Coming up**. | "Sam sees their next shift first, then everything else they've booked." |
| 1:25 | Scroll to **Open shifts to claim**. Point at today's **Morning Dog Walking**, **Needs cover**, **3 places left**. | "Below that are open shifts Sam can take. This one is the dog walk we just saw was short. It's marked as needing cover, so it sits at the top." |
| 1:40 | Press **Claim** on that row. | "One tap." |
| 1:45 | Point at the message **You are booked for Today 9am, Main Kennels**, then at **Your next shift**, which now shows **Today**, **Morning Dog Walking**, **Poster code: DWK42A** and **Check in**. | "Sam's booked straight away. This shelter lets trusted volunteers book instantly, so there's no waiting for a reply. A shelter can switch that to staff approval instead." |
| 2:00 | **Switch to window A.** Press the browser refresh. | "Back on the manager's screen." |
| 2:10 | Point at **Morning Dog Walking**: now **2 / 4**, **Partly filled**, with **Sam Brooks Expected**. | "Sam's already on today's list as expected. The manager didn't have to do anything." |
| 2:20 | Pause. | (silence, two seconds) |

## 2:30 Urgent cover

**Window A** (manager, on **Today**).

| Time | Click | Say |
|---|---|---|
| 2:30 | In the links under the heading, press **Urgent cover**. | "Tomorrow morning's kennel shift is still short. When someone drops out, this is where the manager asks for help." |
| 2:40 | Leave **Existing shift on the rota** selected. In **Shift**, choose **Kennel Care & Cleaning · Tomorrow, 09:00 - 12:00 (1/4, 3 needed)**. | "Pick the shift." |
| 2:45 | In **Number of people needed**, type `3`. Under **Required qualification**, tick **Kennel Care**. | "Say how many people, and which qualification they need." |
| 2:55 | Point at the line **Targeted to 4 qualified volunteers (Kennel Care only). Unqualified volunteers will not see this card.**, then at **Volunteer card preview**. | "It tells me exactly who this goes to: only volunteers who hold that qualification. It's never sent to everyone. And here's what they'll see." |
| 3:05 | Press **Post urgent-cover card**. Point at **Urgent-cover card posted: Tomorrow 9am, Kennel Care & Cleaning, need 3 people, Kennel Care only.** and the card under **Active urgent-cover cards**. | "Posted. On a live shelter it also goes out by email and push notification. On this demo nothing is sent." |
| 3:15 | **Switch to window B.** Refresh. Point at **Urgent cover needed** at the top of **My shifts**, and its **Claim** button. Do not press it. | "And on Sam's side it's right at the top, with one tap to take a place. The card disappears once the shift is full." |

Type `3`, not `2`. Posting urgent cover never shrinks a shift. On this
shift 3 places are already open, so the posted card says "need 3 people"
whatever smaller number you type, and a mismatch on camera looks like a
bug.

## 3:30 Check in and hours

**Window B** (volunteer, on **My shifts**).

| Time | Click | Say |
|---|---|---|
| 3:30 | Scroll to **Your next shift** (today's **Morning Dog Walking**). Press **Check in**. | "When Sam arrives for the dog walk, they check in from the same screen." |
| 3:35 | Point at **Checked in for Today 9am, Main Kennels**, the label **Checked in**, and the line **Checked in at** with the time. | "That's it. Or they can type the poster code on the shelter's sign-in poster." |
| 3:45 | **Switch to window A.** In the links under the heading press **Today** if you are not on it, or refresh. Point at **On today** (**1 checked in**) and **Sam Brooks Checked in** on the dog walk. | "The manager can see Sam has arrived, without a paper sign-in sheet." |
| 4:00 | In the left navigation, press the arrow next to **Shifts** (its label is "More in Shifts"), then choose **Hours by team**. | "When Sam checks out, the time between check-in and check-out becomes their hours, rounded to the nearest quarter hour. Nobody types them in." |
| 4:10 | In **Month**, enter the month you noted in prep step 5. Press **Show hours**. Point at the team rows and **All teams**. | "This is the hours report for a month, team by team." |
| 4:20 | Point at **Download CSV**. Do not press it. | "And it downloads as a spreadsheet for a trustee paper or a funding report, with the same rows and no names." |

Do not press **Check out** on camera. Hours are only recorded after about 8
minutes checked in, so a check-out during the take records nothing, and
that is not what you want viewers to see.

## 4:30 Onboarding pipeline

**Window A** (manager).

| Time | Click | Say |
|---|---|---|
| 4:30 | In the left navigation press **Today**, then in the links under the heading press **Onboarding**. | "Last thing: new volunteers." |
| 4:35 | Point at the stage row **Applied**, **Reference**, **Induction booked**, **Shadow shift**, **Ready**, and the boxes **In onboarding** and **Needs a nudge**. | "Everyone who's signed up is on one board, from applied to ready, and anyone stuck for more than three days gets flagged." |
| 4:45 | Point at **Alex Rowan** under **Applied (1)**: **Next step** "Complete volunteer profile and emergency contact", **Owner** "Applicant", and **Send nudge**. | "Alex signed up today. The board says what Alex needs to do next and whose job it is, and I can send a nudge from here. No more wondering why someone signed up and never came in." |
| 4:55 | Stop on this screen. | "That's ShelterLink: the day at a glance, shifts claimed in one tap, cover sent to the right people, and hours that add themselves up. Thanks for watching." |
| 5:00 | End. | |

Do not press **Send nudge** on camera. It was not part of the
walkthrough, and the point is made by showing the button.

---

## If something goes wrong during the take

| What you see | Why | What to do |
|---|---|---|
| No **Demo mode** bar | Wrong site, or `DEMO_MODE` is off | Stop. Do not record. |
| Today's Morning Dog Walking is not in **Open shifts to claim** | Already claimed, or data from an earlier run | Run `DEMO_MODE=true npm run db:demo` again and redo prep step 2. |
| "Urgent cover was already posted for this shift in the last 24 hours." | You posted it in a rehearsal today | Full `db:demo` rebuild (not `db:demo-reset`), then redo prep step 2. |
| Pages show "Failed to load" or stay on "Loading..." | API rate limit after several runs | Wait 15 minutes, or restart `npm run dev` on a local demo. |
| Hours by team says "No approved hours yet" | Wrong month | Pick the month before. |
| **Applied (0)** on the onboarding board | Alex was not added, or a reset ran | Redo prep step 2 and refresh. |
| You are signed out of window A | Staff sessions end after an hour idle | Press **Log in as demo manager** again. |

## What the lane did not do

- No video was recorded. Ryan or Michael records it.
- Nothing was run against production or staging. The walkthrough used a
  throwaway local database built with `npm run db:demo`.
- No one was contacted.

## Related

- `ASSISI-VIDEO.md` (repo root) is an older, longer 7-minute cut aimed at
  Assisi staff. This script replaces it for the 5-minute demo.
- `docs/pilot/ASSISI-MANAGER-TRIAL-SCRIPT.md` and
  `docs/pilot/ASSISI-VOLUNTEER-TRIAL-SCRIPT.md` cover the same screens as a
  self-guided trial.
- `docs/DEMO-LOCAL.md` explains the seeded demo mode setup.
