# SL-NEXT-26 accessibility and empty-state record

4 December 2026. Checked against the SL-NEXT-18 list in `test/navEmptyStates.test.js` and the changes in #130. The table records a source review of each empty-state branch, its named action and rendered control; same-page fragment targets were checked against the page markup. This is not a claim that every page and every populated data state was exercised in a browser. Static page buttons in these pages were checked for text or an accessible label. The shared empty-state renderer provides the action controls.

A local Chromium run at 390px used a static frontend and intercepted API responses, with no production data. Tab plus Enter/Space was used for dashboard claim, check-in, cancel and Undo, poster check-in and waitlist claim. The dashboard action focus ring and result focus rings were inspected. Claim and check-in now retain a visible focus destination after a board refresh; cancel moves focus to its time-limited Undo and back to Cancel on undo. Poster check-in and waitlist claim focus their result when the submitted button loses focus. These checks do not replace testing with assistive technology or a live shelter account.

| Page | Empty-state check and result / fix |
| --- | --- |
| Staff Today (`admin/dashboard`) | Today and week: Add a shift / Copy last week's rota; recent applications: See your shifts; hours: See hours by team. Corrected the latter two descriptions to name their buttons. Cover heatmap includes a state label and counts. |
| Staff Shifts (`admin/opportunities`) | Open/empty: Add a shift and Copy last week's rota; closed filter: Show all shifts. |
| Staff Volunteers (`admin/volunteers`) | No volunteers: Invite a volunteer opens the invite panel; filtered: Clear filters. |
| Staff week sheet (`admin/week-sheet`) | No shifts: Add a shift and Copy last week's rota. Rota cells, day totals, breakdown and legend include textual cover labels and counts. |
| Staff day sheet (`admin/day-sheet`) | No shifts: Add a shift. |
| Staff sign-in sheet (`admin/sign-in-sheet`) | No shifts: Add a shift; print view uses plain copy. |
| Staff animals (`admin/animals`) | No animals: Add an animal. |
| Staff notices (`admin/announcements`) | No notices: Post a notice. |
| Staff profile questions (`admin/custom-fields`) | No questions: Add a question. |
| Staff events (`admin/events`) | No events: Create an event. |
| Staff induction (`admin/induction`) | No checklist items: Add a checklist item. |
| Staff skills (`admin/qualifications`) | No skills: Add a skill. |
| Staff resources (`admin/resources`) | No resources: Add a link / Upload a file. |
| Staff training (`admin/training`) | No modules: Add a module. |
| Staff waivers (`admin/waivers`) | No waivers: Add a waiver. |
| Staff wishlist (`admin/wishlist`) | No items: Add an item. |
| Staff transport (`admin/transport`) | No runs: Create a run. |
| Staff group bookings (`admin/group-bookings`) | No bookings: Open the group booking page. |
| Staff approve hours (`admin/approve-hours`) | No hours: See hours by team. Corrected both empty branches to name the button. |
| Staff approve mileage (`admin/approve-mileage`) | No claims: Back to Today. Corrected the description to name that action. |
| Staff closures (`admin/closures`) | No closures: Add a closure. |
| Staff shift patterns (`admin/shift-patterns`) | No patterns: Add a weekly pattern. |
| Staff messages (`admin/messages`) | No messages: Write a message. |
| Staff no-shows (`admin/no-shows`) | No matches: Clear filters. |
| Staff fosters (`admin/fosters`) | No requests: Post a foster request. |
| Staff care gaps (`admin/care-gaps`) | No animals: Add an animal. |
| Staff urgent cover (`admin/urgent-cover`) | No open cards: Post an urgent-cover card. Preview and active cards include urgent and need text. |
| Staff reports (`admin/reports`) | No approved hours: Approve hours. |
| Staff applications (`admin/review-applications`) | No waiting applications: See your shifts; other status: Show waiting applications. Corrected waiting copy to name its button. |
| Staff feedback (`admin/feedback`) | No matches: Clear filters. |
| Volunteer My shifts (`volunteer/dashboard`) | No open shifts: Find shifts. Open and urgent cards identify cover in text; keyboard actions checked as above. |
| Volunteer Find shifts (`volunteer/browse-shifts`) | No open shifts: Go to My shifts; filtered: Clear filters. Corrected no-shifts and ineligible-filter copy to name the visible action. |
| Volunteer log hours (`volunteer/log-hours`) | No hours: Log hours. |
| Volunteer mileage (`volunteer/mileage`) | No claims: Claim mileage. |
| Volunteer events (`volunteer/events`) | No events: Find shifts. |
| Volunteer transport (`volunteer/transport`) | No open legs: Find shifts. |
| Volunteer training (`volunteer/training`) | No modules: Find shifts. |
| Volunteer resources (`volunteer/resources`) | No resources: Open messages. |
| Volunteer poster check-in (`volunteer/checkin`) | Labelled code and Check in button; keyboard submit and result focus checked with a local response. |
| Volunteer waitlist claim (`volunteer/claim-waitlist`) | Labelled Claim this place button; keyboard submit and result focus checked with a local response. |

Follow-up proposal: audit the shared convention of links with `role="button"` across the application. Links activate with Enter, but a control announced as a button is also expected to activate with Space. Correcting that convention consistently, including styling and tests outside these flows, should be a separate task.
