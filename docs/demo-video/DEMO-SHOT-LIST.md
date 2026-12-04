# ShelterLink 5-minute demo: shot list

One page. Full clicks and words are in `docs/demo-video/DEMO-VIDEO-SCRIPT.md`.
Seeded **Crosskennan Demo Shelter** only. Window A = manager (normal window).
Window B = volunteer Sam Brooks (private window). 1280 x 720, zoom 110%.

**Prep:** `DEMO_MODE=true npm run db:demo` (full rebuild) → restart
`npm run dev` → register Alex
Rowan (`alex.rowan@example.com`) → B signed in as demo volunteer → A on `/`,
signed out → note which month **Hours by team** shows rows for.

| # | Time | Win | Screen | Action | Must be in frame | Hold |
|---|---|---|---|---|---|---|
| 1 | 0:00 | A | Landing `/` | None | **Demo mode** bar, "Volunteer at Crosskennan Demo Shelter" | 15s |
| 2 | 0:15 | A | Landing | Scroll to **Try it in 5 minutes** and back | Three numbered steps | 10s |
| 3 | 0:25 | A | Sign in | **Sign in** → **Log in as demo manager** | Both demo buttons | 5s |
| 4 | 0:30 | A | Today | None | Date line, **On today**, **Today's cover**, **Short shifts**, **Urgent** | 10s |
| 5 | 0:40 | A | Today | Point | Morning Dog Walking **1 / 4 Short**, Hannah Reid **Expected**, animals | 10s |
| 6 | 0:50 | A | Today | Point | **Short shifts**, **This week's cover** strip | 10s |
| 7 | 1:00 | B | My shifts | None | **Your next shift**, **Coming up** | 25s |
| 8 | 1:25 | B | My shifts | Scroll | Today's Morning Dog Walking, **Needs cover**, **Claim** | 15s |
| 9 | 1:40 | B | My shifts | **Claim** | "You are booked for Today 9am, Main Kennels" | 20s |
| 10 | 2:00 | A | Today | Refresh | Morning Dog Walking **2 / 4**, **Sam Brooks Expected** | 30s |
| 11 | 2:30 | A | Urgent cover | **Urgent cover** | Form heading | 10s |
| 12 | 2:40 | A | Urgent cover | Shift: tomorrow's **Kennel Care & Cleaning**; people `3`; tick **Kennel Care** | "Targeted to 4 qualified volunteers…", card preview | 25s |
| 13 | 3:05 | A | Urgent cover | **Post urgent-cover card** | "Urgent-cover card posted…", **Active urgent-cover cards** | 10s |
| 14 | 3:15 | B | My shifts | Refresh | **Urgent cover needed** card with **Claim** (do not press) | 15s |
| 15 | 3:30 | B | My shifts | **Check in** | "Checked in for Today 9am, Main Kennels", **Checked in at** time | 15s |
| 16 | 3:45 | A | Today | Refresh | **On today** "1 checked in", **Sam Brooks Checked in** | 15s |
| 17 | 4:00 | A | Hours by team | "More in Shifts" arrow → **Hours by team** | Page heading | 10s |
| 18 | 4:10 | A | Hours by team | Month from prep → **Show hours** | Team rows, **All teams**, **Download CSV** (do not press) | 20s |
| 19 | 4:30 | A | Onboarding | **Today** → **Onboarding** | Five stages, **In onboarding**, **Needs a nudge** | 15s |
| 20 | 4:45 | A | Onboarding | Point | Alex Rowan under **Applied (1)**, next step, owner, **Send nudge** (do not press) | 15s |

**Do not, on camera:** press **Check out** (records no hours under about 8
minutes), press **Send nudge**, press **Download CSV**, or show any page
without the **Demo mode** bar. Type `3` people for urgent cover, not fewer.

**Retake reset:** full `db:demo` rebuild, then register Alex again. Urgent
cover can only be posted once per shift per day, and `db:demo-reset` does
not clear that.
