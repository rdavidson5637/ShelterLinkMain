# Assisi pilot: manager trial script

For a shelter manager trying ShelterLink during the one-week trial. It uses
only the fictional **Crosskennan Demo Shelter**. Nothing you do here reaches
a real person, and the demo data resets every night.

Setup is in `docs/pilot/ASSISI-PILOT-RUNBOOK.md`. Markings:

- **[demo-only]**: safe on the demo copy at any time.
- **[needs-Ryan-first]**: Ryan has to set this up or approve it first.

It takes about 15 minutes. Jot down anything that surprises you. The
feedback form asks for it at the end of the week.

## Before you start

1. **[needs-Ryan-first]** Ryan has given you the demo address: either Ryan's
   laptop (`http://localhost:3000`) or a staging demo link. Nobody is sent
   a link until Ryan decides the trial is going ahead.
2. **[demo-only]** Every page shows a **Demo mode** banner. If you do not
   see it, stop and tell Ryan. You may be on the wrong site.

## 1. Sign in

1. **[demo-only]** Open `/login.html` and press **Log in as demo manager**.
   You are now Jordan Vance, the demo manager.

## 2. Open the Today screen

1. **[demo-only]** You land on **Today**. If you don't, choose **Today**
   in the top navigation. The four items there are Today, Shifts,
   Volunteers and Settings.
2. **[demo-only]** Read the date line under the heading, then **Today at a
   glance**: the cover numbers for the day.
3. **[demo-only]** Look at **Who is on today**. It lists the demo
   volunteers booked on today's shifts.

What to notice: could you tell at a glance whether today is covered?

## 3. Spot the short shifts

1. **[demo-only]** Find **Short shifts** on the Today screen. Two shifts
   should be listed:
   - Today, **Morning Dog Walking**, 09:00–12:00, 1 of 4 filled.
   - Tomorrow, **Kennel Care & Cleaning**, 09:00–12:00, 1 of 4 filled.
2. **[demo-only]** Scroll to **This week's cover**. Today and tomorrow show
   amber **Short**. The other days show **Partly filled**.
3. **[demo-only]** Optional: open **Week sheet** from the quick links for
   the same 7 days as a printable sheet.

What to notice: would you have spotted the gaps this fast on paper or
WhatsApp?

## 4. Post one urgent-cover card

1. **[demo-only]** Choose **Urgent cover**, either from the quick links on
   Today or under **Today** in the navigation.
2. **[demo-only]** Under **Which shift needs cover?**, keep **Existing shift
   on the rota**.
3. **[demo-only]** In **Shift**, pick tomorrow's **Kennel Care & Cleaning**.
4. **[demo-only]** Set **Number of people needed** to `2`.
5. **[demo-only]** Under **Required qualification**, tick **Kennel Care**.
   The line below says how many approved demo volunteers hold it.
6. **[demo-only]** Check the **Volunteer card preview**, then press **Post
   urgent-cover card**.
7. **[demo-only]** The card appears under **Active urgent-cover cards**.

Posting a card also sends email and push to the qualified volunteers. On
the demo copy, email and push are switched off and every demo address is
`@example.com`, so nothing is delivered. **[needs-Ryan-first]**: never post
urgent cover on a copy where Ryan has not confirmed this.

What to notice: was it clear who the card would go to?

If the volunteer tester is trying the app at the same time, they will see
your card under **Urgent cover needed** on their **My shifts** screen.

## 5. Check the hours report

1. **[demo-only]** In the navigation open **Shifts**, then **Hours by
   team**.
2. **[demo-only]** Pick a month and press **Show hours**. The table shows
   approved hours by team (Main Kennels, Cattery Block, Walking Paddocks)
   with an **All teams** row.
   - The seeded hours are 8 to 25 days old. Early in a month, choose last
     month to see them.
   - Hours from a volunteer checking out today appear in this month, but
     only after they have been checked in for at least 8 minutes.
3. **[demo-only]** Press **Download CSV**. The file has the same rows as
   the table. It holds only fictional demo data.

What to notice: is this the report you would give a trustee or funder? What
is missing?

## 6. Finish

1. **[demo-only]** Press **Logout**.
2. **[needs-Ryan-first]** Fill in `docs/pilot/ASSISI-FEEDBACK-FORM.md` at
   the end of the week. Ryan collects it. Anything you entered in the demo
   is cleared overnight.
