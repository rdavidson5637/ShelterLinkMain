-- ============================================================================
-- ShelterLink — Seeded Demo Shelter (SL-NEXT-10)
-- ----------------------------------------------------------------------------
-- Loads "Crosskennan Demo Shelter" (slug: crosskennan-demo) into an already
-- migrated database for demo/staging instances (DEMO_MODE=true only).
--
-- NEVER run this against production. scripts/setup-db.js --demo and
-- utils/demoReset.js both refuse unless DEMO_MODE=true, APP_URL is not
-- shelterlink.online, and every existing account is fictional (@example.com
-- or @shelterlink.org).
--
-- Demo accounts (clearly fictional names, @example.com emails, Ofcom drama
-- phone numbers; one-click buttons on /login.html when DEMO_MODE=true):
--   Demo Manager    ->  demo.manager@example.com    /  DemoManager2026!
--   Demo Volunteer  ->  demo.volunteer@example.com  /  DemoVolunteer2026!
--   Other 5 Demo Volunteers (@example.com below)    /  DemoVolunteer2026!
--
-- Seed summary:
--   - 1 demo shelter: Crosskennan Demo Shelter (booking_mode = 'instant')
--   - 1 demo manager + 6 demo volunteers (all with qualifications)
--   - 12 open shifts across the next 7 days (days 0..6):
--       4 Dog Walking, 4 Kennel Care & Cleaning, 4 Cattery Care & Socialisation
--   - 2 shifts already short (is_urgent = 1, 1/4 filled -> amber "Short"):
--       Day 0 Morning Dog Walking (09:00-12:00, code DWK42A) — ready for
--       demo volunteer Sam Brooks to claim instantly and check in!
--       Day +1 Kennel Care & Cleaning (09:00-12:00, code KEN84C)
--   - 2 past completed shifts (-8d, -12d) + approved hours for dashboard stats
--   - 4 fictional demo animals, shift note, and demo announcement
-- ============================================================================

BEGIN;

-- Name shelter 1 as the clearly marked demo shelter.
UPDATE shelters
   SET name = 'Crosskennan Demo Shelter',
       slug = 'crosskennan-demo',
       status = 'active',
       primary_colour = NULL,
       logo = NULL,
       logo_mime = NULL,
       logo_storage_key = NULL
 WHERE id = 1;

-- Scope all subsequent defaults and RLS checks to shelter 1.
SELECT set_config('app.shelter_id', '1', true);

-- Clear prior demo rows safely inside the transaction.
TRUNCATE TABLE
  session,
  shelter_announcements,
  shift_notes,
  animal_activity,
  opportunity_animals,
  transport_legs,
  transport_runs,
  incidents,
  animals,
  shift_feedback,
  swap_requests,
  volunteer_hours,
  applications,
  group_bookings,
  opportunity_qualifications,
  volunteer_qualifications,
  volunteer_tags,
  opportunity_tags,
  opportunity_match_queue,
  tag_digest_log,
  opportunity_templates,
  trusted_volunteers,
  shelter_booking_policy,
  volunteer_profiles,
  opportunities,
  qualifications,
  memberships,
  users
RESTART IDENTITY CASCADE;

-- ----------------------------------------------------------------------------
-- Users (1 demo manager + 6 demo volunteers — all fictional names & @example.com)
--   Manager password   = DemoManager2026!
--   Volunteer password = DemoVolunteer2026!
-- ----------------------------------------------------------------------------
INSERT INTO users
  (user_id, shelter_id, first_name, last_name, name, phone, email, password, role,
   consent_given_at, privacy_notice_version, created_at) VALUES
  (1, 1, 'Jordan', 'Vance',     'Jordan Vance',     '028 9000 0100', 'demo.manager@example.com',
     '$2b$12$BEjqlipwXrfDOOIh6onG7eKIsLHVWea18MuhC9FpcGI/HSIW2hI3O', 'admin',
     CURRENT_TIMESTAMP, '2026-10-25', CURRENT_TIMESTAMP + INTERVAL '-90 days'),
  (2, 1, 'Sam',    'Brooks',    'Sam Brooks',       '07700 900301',  'demo.volunteer@example.com',
     '$2b$12$yg9JJqoztCVT.x11C9rNg.tTvujskBVHEFwec9.6e3VwgV/xZYfYi', 'volunteer',
     CURRENT_TIMESTAMP, '2026-10-25', CURRENT_TIMESTAMP + INTERVAL '-80 days'),
  (3, 1, 'Hannah', 'Reid',      'Hannah Reid',      '07700 900302',  'hannah.reid@example.com',
     '$2b$12$yg9JJqoztCVT.x11C9rNg.tTvujskBVHEFwec9.6e3VwgV/xZYfYi', 'volunteer',
     CURRENT_TIMESTAMP, '2026-10-25', CURRENT_TIMESTAMP + INTERVAL '-72 days'),
  (4, 1, 'Callum', 'Boyd',      'Callum Boyd',      '07700 900303',  'callum.boyd@example.com',
     '$2b$12$yg9JJqoztCVT.x11C9rNg.tTvujskBVHEFwec9.6e3VwgV/xZYfYi', 'volunteer',
     CURRENT_TIMESTAMP, '2026-10-25', CURRENT_TIMESTAMP + INTERVAL '-65 days'),
  (5, 1, 'Priya',  'Patel',     'Priya Patel',      '07700 900304',  'priya.patel@example.com',
     '$2b$12$yg9JJqoztCVT.x11C9rNg.tTvujskBVHEFwec9.6e3VwgV/xZYfYi', 'volunteer',
     CURRENT_TIMESTAMP, '2026-10-25', CURRENT_TIMESTAMP + INTERVAL '-55 days'),
  (6, 1, 'Owen',   'Gallagher', 'Owen Gallagher',   '07700 900305',  'owen.gallagher@example.com',
     '$2b$12$yg9JJqoztCVT.x11C9rNg.tTvujskBVHEFwec9.6e3VwgV/xZYfYi', 'volunteer',
     CURRENT_TIMESTAMP, '2026-10-25', CURRENT_TIMESTAMP + INTERVAL '-45 days'),
  (7, 1, 'Tessa',  'Morgan',    'Tessa Morgan',     '07700 900306',  'tessa.morgan@example.com',
     '$2b$12$yg9JJqoztCVT.x11C9rNg.tTvujskBVHEFwec9.6e3VwgV/xZYfYi', 'volunteer',
     CURRENT_TIMESTAMP, '2026-10-25', CURRENT_TIMESTAMP + INTERVAL '-30 days');

-- ----------------------------------------------------------------------------
-- Instant booking policy for trusted volunteers so the demo volunteer
-- (Sam Brooks) can claim an open shift and check in immediately.
-- ----------------------------------------------------------------------------
INSERT INTO shelter_booking_policy (shelter_id, booking_mode, updated_by, updated_at) VALUES
  (1, 'instant', 1, CURRENT_TIMESTAMP);

INSERT INTO trusted_volunteers (shelter_id, user_id, granted_by, granted_at) VALUES
  (1, 2, 1, CURRENT_TIMESTAMP + INTERVAL '-60 days'),
  (1, 3, 1, CURRENT_TIMESTAMP + INTERVAL '-50 days'),
  (1, 4, 1, CURRENT_TIMESTAMP + INTERVAL '-40 days');

-- ----------------------------------------------------------------------------
-- Volunteer profiles (all 6 demo volunteers approved; fictional Ofcom numbers)
-- ----------------------------------------------------------------------------
INSERT INTO volunteer_profiles
  (shelter_id, user_id, date_of_birth, address,
   emergency_contact, emergency_contact_name, emergency_contact_relationship, emergency_contact_phone,
   skills, availability, approved, volunteer_type, required_hours) VALUES
  (1, 2, '1994-05-12', '10 Demo Lane, Antrim, BT41 1AA',
   'Alex Brooks - 07700 900311', 'Alex Brooks', 'Partner', '07700 900311',
   'Dog walking, kennel care, cattery support', 'Weekday mornings, weekends', 1, 'regular', NULL),
  (1, 3, '1990-08-21', '22 Sample Road, Ballymena, BT42 2BB',
   'Claire Reid - 07700 900312', 'Claire Reid', 'Sister', '07700 900312',
   'Large-breed lead handling, kennel cleaning', 'Mornings and Saturdays', 1, 'regular', NULL),
  (1, 4, '1998-02-19', '5 Orchard Way, Randalstown, BT41 3CC',
   'Neil Boyd - 07700 900313', 'Neil Boyd', 'Father', '07700 900313',
   'Cat socialisation, quiet enrichment', 'Afternoons and weekends', 1, 'regular', NULL),
  (1, 5, '1987-11-03', '14 Meadow Close, Templepatrick, BT39 4DD',
   'Dev Patel - 07700 900314', 'Dev Patel', 'Spouse', '07700 900314',
   'Kennel morning routine, feeding, laundry', 'Weekdays', 1, 'regular', NULL),
  (1, 6, '1995-07-28', '8 Bridge Street, Crumlin, BT29 5EE',
   'Maeve Gallagher - 07700 900315', 'Maeve Gallagher', 'Mother', '07700 900315',
   'Cattery hygiene, kennel prep, supplies', 'Flexible', 1, 'regular', NULL),
  (1, 7, '1999-04-16', '31 Station Road, Carrickfergus, BT38 6FF',
   'Gareth Morgan - 07700 900316', 'Gareth Morgan', 'Brother', '07700 900316',
   'Dog walking, weekend cover', 'Afternoons and Sundays', 1, 'regular', NULL);

-- ----------------------------------------------------------------------------
-- Qualifications (all 6 demo volunteers hold relevant qualifications)
-- ----------------------------------------------------------------------------
INSERT INTO qualifications (id, shelter_id, name, description, validity_months, created_at) VALUES
  (1, 1, 'Dog Walking Level 1', 'Lead handling, kennel exit routine, and reading dog body language.', 24, CURRENT_TIMESTAMP + INTERVAL '-120 days'),
  (2, 1, 'Kennel Care', 'Safe kennel cleaning, feeding checks, and barrier hygiene.', 24, CURRENT_TIMESTAMP + INTERVAL '-120 days'),
  (3, 1, 'Cattery Care', 'Cattery hygiene, gentle handling, and settling shy cats.', 24, CURRENT_TIMESTAMP + INTERVAL '-120 days');

INSERT INTO volunteer_qualifications
  (shelter_id, user_id, qualification_id, awarded_at, expires_at, awarded_by) VALUES
  -- Sam Brooks (demo volunteer): qualified for all 3 areas
  (1, 2, 1, CURRENT_DATE + INTERVAL '-75 days', CURRENT_DATE + INTERVAL '300 days', 1),
  (1, 2, 2, CURRENT_DATE + INTERVAL '-75 days', CURRENT_DATE + INTERVAL '300 days', 1),
  (1, 2, 3, CURRENT_DATE + INTERVAL '-75 days', CURRENT_DATE + INTERVAL '300 days', 1),
  -- Hannah Reid
  (1, 3, 1, CURRENT_DATE + INTERVAL '-60 days', CURRENT_DATE + INTERVAL '320 days', 1),
  (1, 3, 2, CURRENT_DATE + INTERVAL '-60 days', CURRENT_DATE + INTERVAL '320 days', 1),
  -- Callum Boyd
  (1, 4, 3, CURRENT_DATE + INTERVAL '-50 days', CURRENT_DATE + INTERVAL '340 days', 1),
  (1, 4, 2, CURRENT_DATE + INTERVAL '-50 days', CURRENT_DATE + INTERVAL '340 days', 1),
  -- Priya Patel
  (1, 5, 2, CURRENT_DATE + INTERVAL '-45 days', CURRENT_DATE + INTERVAL '330 days', 1),
  (1, 5, 1, CURRENT_DATE + INTERVAL '-45 days', CURRENT_DATE + INTERVAL '330 days', 1),
  -- Owen Gallagher
  (1, 6, 3, CURRENT_DATE + INTERVAL '-35 days', CURRENT_DATE + INTERVAL '350 days', 1),
  (1, 6, 2, CURRENT_DATE + INTERVAL '-35 days', CURRENT_DATE + INTERVAL '350 days', 1),
  -- Tessa Morgan (expiring in 18 days so staff dashboard shows training expiry)
  (1, 7, 1, CURRENT_DATE + INTERVAL '-347 days', CURRENT_DATE + INTERVAL '18 days', 1);

-- ----------------------------------------------------------------------------
-- Opportunities
--   1..12  : 12 OPEN shifts across the next 7 days (Day 0 .. Day +6)
--            4 Dog Walking, 4 Kennel Care & Cleaning, 4 Cattery Care & Socialisation
--            #1 (Day 0) and #3 (Day +1) are SHORT (1/4 filled, is_urgent = 1)
--            so the amber "Short" and green "Partly filled" cover colours show up!
--   13..14 : 2 completed past shifts (-8d, -12d) for realistic hours history
-- ----------------------------------------------------------------------------
INSERT INTO opportunities
  (opportunity_id, shelter_id, title, description, requirements, location,
   start_date, end_date, max_volunteers, status, is_urgent, created_by, created_at,
   recurrence_rule, recurrence_until, parent_opportunity_id, check_in_code) VALUES
  -- Day 0 (Today) — SHORT #1 (1/4 filled, urgent) — Sam Brooks can claim & check in!
  (1, 1, 'Morning Dog Walking',
      'Walk the kennel dogs on the morning paddock loop and refresh water bowls before midday.',
      'Dog Walking Level 1 required. Waterproof footwear recommended.',
      'Main Kennels, Crosskennan Demo Shelter',
      (CURRENT_DATE + TIME '09:00:00'), (CURRENT_DATE + TIME '12:00:00'),
      4, 'open', 1, 1, CURRENT_TIMESTAMP + INTERVAL '-10 days',
      'none', NULL, NULL, 'DWK42A'),
  -- Day 0 (Today) — Cattery #1 (2/3 filled)
  (2, 1, 'Cattery Care & Socialisation',
      'Clean cat pens, refresh litter and water, and spend quiet social time with shy cats.',
      'Calm handling. Cattery Care induction.',
      'Cattery Block, Crosskennan Demo Shelter',
      (CURRENT_DATE + TIME '13:00:00'), (CURRENT_DATE + TIME '16:00:00'),
      3, 'open', 0, 1, CURRENT_TIMESTAMP + INTERVAL '-10 days',
      'none', NULL, NULL, 'CAT73B'),

  -- Day +1 (Tomorrow) — SHORT #2 (1/4 filled, urgent)
  (3, 1, 'Kennel Care & Cleaning',
      'Morning kennel wash-down, fresh bedding, and breakfast rounds for the main kennel block.',
      'Kennel Care induction. PPE and boots provided.',
      'Main Kennels, Crosskennan Demo Shelter',
      ((CURRENT_DATE + INTERVAL '1 day') + TIME '09:00:00'), ((CURRENT_DATE + INTERVAL '1 day') + TIME '12:00:00'),
      4, 'open', 1, 1, CURRENT_TIMESTAMP + INTERVAL '-9 days',
      'none', NULL, NULL, 'KEN84C'),
  -- Day +1 (Tomorrow) — Dog Walking #2 (2/3 filled)
  (4, 1, 'Afternoon Dog Walking',
      'Afternoon exercise walks and quiet enrichment for dogs waiting on adoption.',
      'Dog Walking Level 1 required.',
      'Walking Paddocks, Crosskennan Demo Shelter',
      ((CURRENT_DATE + INTERVAL '1 day') + TIME '13:00:00'), ((CURRENT_DATE + INTERVAL '1 day') + TIME '16:00:00'),
      3, 'open', 0, 1, CURRENT_TIMESTAMP + INTERVAL '-9 days',
      'none', NULL, NULL, 'DWK59D'),

  -- Day +2 — Kennels #2 (2/3 filled)
  (5, 1, 'Kennel Care & Cleaning',
      'Morning kennel clean, laundry rotation, and exercise yard tidy.',
      'Kennel Care induction.',
      'Main Kennels, Crosskennan Demo Shelter',
      ((CURRENT_DATE + INTERVAL '2 days') + TIME '09:00:00'), ((CURRENT_DATE + INTERVAL '2 days') + TIME '12:00:00'),
      3, 'open', 0, 1, CURRENT_TIMESTAMP + INTERVAL '-8 days',
      'none', NULL, NULL, 'KEN36E'),
  -- Day +2 — Cattery #2 (2/3 filled)
  (6, 1, 'Cattery Care & Socialisation',
      'Afternoon feeding, pen refresh, and gentle socialisation in the quiet cattery wing.',
      'Cattery Care induction.',
      'Cattery Block, Crosskennan Demo Shelter',
      ((CURRENT_DATE + INTERVAL '2 days') + TIME '13:00:00'), ((CURRENT_DATE + INTERVAL '2 days') + TIME '16:00:00'),
      3, 'open', 0, 1, CURRENT_TIMESTAMP + INTERVAL '-8 days',
      'none', NULL, NULL, 'CAT28F'),

  -- Day +3 — Dog Walking #3 (3/4 filled)
  (7, 1, 'Morning Dog Walking',
      'Morning paddock and lane walks for resident dogs, including harness checks.',
      'Dog Walking Level 1 required.',
      'Main Kennels, Crosskennan Demo Shelter',
      ((CURRENT_DATE + INTERVAL '3 days') + TIME '09:00:00'), ((CURRENT_DATE + INTERVAL '3 days') + TIME '12:00:00'),
      4, 'open', 0, 1, CURRENT_TIMESTAMP + INTERVAL '-7 days',
      'none', NULL, NULL, 'DWK64G'),
  -- Day +3 — Kennels #3 (2/3 filled)
  (8, 1, 'Kennel Care & Cleaning',
      'Afternoon kennel refresh, bowl sanitising, and blanket restock.',
      'Kennel Care induction.',
      'Main Kennels, Crosskennan Demo Shelter',
      ((CURRENT_DATE + INTERVAL '3 days') + TIME '13:00:00'), ((CURRENT_DATE + INTERVAL '3 days') + TIME '16:00:00'),
      3, 'open', 0, 1, CURRENT_TIMESTAMP + INTERVAL '-7 days',
      'none', NULL, NULL, 'KEN95H'),

  -- Day +4 — Cattery #3 (2/3 filled)
  (9, 1, 'Cattery Care & Socialisation',
      'Morning cattery feeds, fresh bedding, and enrichment toys.',
      'Cattery Care induction.',
      'Cattery Block, Crosskennan Demo Shelter',
      ((CURRENT_DATE + INTERVAL '4 days') + TIME '09:00:00'), ((CURRENT_DATE + INTERVAL '4 days') + TIME '12:00:00'),
      3, 'open', 0, 1, CURRENT_TIMESTAMP + INTERVAL '-6 days',
      'none', NULL, NULL, 'CAT47J'),
  -- Day +4 — Dog Walking #4 (2/4 filled)
  (10, 1, 'Afternoon Dog Walking',
      'Afternoon walks and calm enrichment sessions for kennel dogs.',
      'Dog Walking Level 1 required.',
      'Walking Paddocks, Crosskennan Demo Shelter',
      ((CURRENT_DATE + INTERVAL '4 days') + TIME '13:00:00'), ((CURRENT_DATE + INTERVAL '4 days') + TIME '16:00:00'),
      4, 'open', 0, 1, CURRENT_TIMESTAMP + INTERVAL '-6 days',
      'none', NULL, NULL, 'DWK83K'),

  -- Day +5 — Kennels #4 (2/3 filled)
  (11, 1, 'Kennel Care & Cleaning',
      'Morning kennel clean, bedding change, and water checks across the main block.',
      'Kennel Care induction.',
      'Main Kennels, Crosskennan Demo Shelter',
      ((CURRENT_DATE + INTERVAL '5 days') + TIME '09:00:00'), ((CURRENT_DATE + INTERVAL '5 days') + TIME '12:00:00'),
      3, 'open', 0, 1, CURRENT_TIMESTAMP + INTERVAL '-5 days',
      'none', NULL, NULL, 'KEN52M'),

  -- Day +6 — Cattery #4 (2/3 filled)
  (12, 1, 'Cattery Care & Socialisation',
      'Late-morning cattery care, feeding, and quiet time with long-stay cats.',
      'Cattery Care induction.',
      'Cattery Block, Crosskennan Demo Shelter',
      ((CURRENT_DATE + INTERVAL '6 days') + TIME '10:00:00'), ((CURRENT_DATE + INTERVAL '6 days') + TIME '13:00:00'),
      3, 'open', 0, 1, CURRENT_TIMESTAMP + INTERVAL '-4 days',
      'none', NULL, NULL, 'CAT69N'),

  -- Past completed shifts (outside the 7-day window) for realistic logged hours
  (13, 1, 'Morning Dog Walking',
      'Completed demo shift from last week.',
      'Dog Walking Level 1 required.',
      'Main Kennels, Crosskennan Demo Shelter',
      ((CURRENT_DATE + INTERVAL '-8 days') + TIME '09:00:00'), ((CURRENT_DATE + INTERVAL '-8 days') + TIME '12:00:00'),
      4, 'completed', 0, 1, CURRENT_TIMESTAMP + INTERVAL '-20 days',
      'none', NULL, NULL, 'DWK11P'),
  (14, 1, 'Cattery Care & Socialisation',
      'Completed demo shift from last week.',
      'Cattery Care induction.',
      'Cattery Block, Crosskennan Demo Shelter',
      ((CURRENT_DATE + INTERVAL '-12 days') + TIME '13:00:00'), ((CURRENT_DATE + INTERVAL '-12 days') + TIME '16:00:00'),
      3, 'completed', 0, 1, CURRENT_TIMESTAMP + INTERVAL '-24 days',
      'none', NULL, NULL, 'CAT12Q');

-- Qualification gates on dog walking shifts (Sam Brooks holds Dog Walking Level 1)
INSERT INTO opportunity_qualifications (shelter_id, opportunity_id, qualification_id) VALUES
  (1, 1, 1),
  (1, 4, 1),
  (1, 7, 1),
  (1, 10, 1);

-- ----------------------------------------------------------------------------
-- Applications
--   Shift #1 (Day 0 Morning Dog Walking):   1/4 filled -> SHORT (amber)
--   Shift #2 (Day 0 Cattery):               2/3 filled -> Partly filled
--   Shift #3 (Day +1 Kennel Care):          1/4 filled -> SHORT (amber)
--   Shift #4 (Day +1 Afternoon Dog Walk):   2/3 filled -> Partly filled
--   Shifts #5..#12 (Days +2..+6):           2/3, 3/4, or 2/4 -> Partly filled (green)
--   Note: Sam Brooks (user 2) is NOT booked on Day 0 (#1 or #2) so the
--         5-minute test can claim Day 0 Morning Dog Walking and check in!
-- ----------------------------------------------------------------------------
INSERT INTO applications
  (application_id, shelter_id, user_id, opportunity_id, status, applied_at, rejection_reason) VALUES
  -- Day 0: Shift #1 SHORT (1/4)
  (1,  1, 3, 1,  'accepted', CURRENT_TIMESTAMP + INTERVAL '-5 days', NULL),
  -- Day 0: Shift #2 (2/3)
  (2,  1, 4, 2,  'accepted', CURRENT_TIMESTAMP + INTERVAL '-5 days', NULL),
  (3,  1, 6, 2,  'accepted', CURRENT_TIMESTAMP + INTERVAL '-4 days', NULL),
  -- Day +1: Shift #3 SHORT (1/4)
  (4,  1, 5, 3,  'accepted', CURRENT_TIMESTAMP + INTERVAL '-4 days', NULL),
  -- Day +1: Shift #4 (2/3)
  (5,  1, 3, 4,  'accepted', CURRENT_TIMESTAMP + INTERVAL '-4 days', NULL),
  (6,  1, 7, 4,  'accepted', CURRENT_TIMESTAMP + INTERVAL '-3 days', NULL),
  -- Day +2: Shift #5 (2/3)
  (7,  1, 5, 5,  'accepted', CURRENT_TIMESTAMP + INTERVAL '-4 days', NULL),
  (8,  1, 6, 5,  'accepted', CURRENT_TIMESTAMP + INTERVAL '-3 days', NULL),
  -- Day +2: Shift #6 (2/3)
  (9,  1, 4, 6,  'accepted', CURRENT_TIMESTAMP + INTERVAL '-4 days', NULL),
  (10, 1, 2, 6,  'accepted', CURRENT_TIMESTAMP + INTERVAL '-3 days', NULL),
  -- Day +3: Shift #7 (3/4)
  (11, 1, 3, 7,  'accepted', CURRENT_TIMESTAMP + INTERVAL '-3 days', NULL),
  (12, 1, 2, 7,  'accepted', CURRENT_TIMESTAMP + INTERVAL '-3 days', NULL),
  (13, 1, 7, 7,  'accepted', CURRENT_TIMESTAMP + INTERVAL '-2 days', NULL),
  -- Day +3: Shift #8 (2/3)
  (14, 1, 5, 8,  'accepted', CURRENT_TIMESTAMP + INTERVAL '-3 days', NULL),
  (15, 1, 6, 8,  'accepted', CURRENT_TIMESTAMP + INTERVAL '-2 days', NULL),
  -- Day +4: Shift #9 (2/3)
  (16, 1, 4, 9,  'accepted', CURRENT_TIMESTAMP + INTERVAL '-3 days', NULL),
  (17, 1, 6, 9,  'accepted', CURRENT_TIMESTAMP + INTERVAL '-2 days', NULL),
  -- Day +4: Shift #10 (2/4)
  (18, 1, 3, 10, 'accepted', CURRENT_TIMESTAMP + INTERVAL '-2 days', NULL),
  (19, 1, 7, 10, 'accepted', CURRENT_TIMESTAMP + INTERVAL '-2 days', NULL),
  -- Day +5: Shift #11 (2/3)
  (20, 1, 5, 11, 'accepted', CURRENT_TIMESTAMP + INTERVAL '-2 days', NULL),
  (21, 1, 2, 11, 'accepted', CURRENT_TIMESTAMP + INTERVAL '-2 days', NULL),
  -- Day +6: Shift #12 (2/3)
  (22, 1, 4, 12, 'accepted', CURRENT_TIMESTAMP + INTERVAL '-2 days', NULL),
  (23, 1, 6, 12, 'accepted', CURRENT_TIMESTAMP + INTERVAL '-1 day', NULL),
  -- Past completed shifts (#13, #14)
  (24, 1, 2, 13, 'approved', CURRENT_TIMESTAMP + INTERVAL '-14 days', NULL),
  (25, 1, 3, 13, 'approved', CURRENT_TIMESTAMP + INTERVAL '-14 days', NULL),
  (26, 1, 4, 14, 'approved', CURRENT_TIMESTAMP + INTERVAL '-18 days', NULL),
  (27, 1, 6, 14, 'approved', CURRENT_TIMESTAMP + INTERVAL '-18 days', NULL);

-- ----------------------------------------------------------------------------
-- Volunteer hours (from past demo shifts)
-- ----------------------------------------------------------------------------
INSERT INTO volunteer_hours
  (shelter_id, user_id, opportunity_id, date, hours, approved, created_at) VALUES
  (1, 2, 13, CURRENT_DATE + INTERVAL '-8 days',  3.00, 1, CURRENT_TIMESTAMP + INTERVAL '-8 days'),
  (1, 2, NULL, CURRENT_DATE + INTERVAL '-25 days', 6.00, 1, CURRENT_TIMESTAMP + INTERVAL '-25 days'),
  (1, 3, 13, CURRENT_DATE + INTERVAL '-8 days',  3.00, 1, CURRENT_TIMESTAMP + INTERVAL '-8 days'),
  (1, 4, 14, CURRENT_DATE + INTERVAL '-12 days', 3.00, 1, CURRENT_TIMESTAMP + INTERVAL '-12 days'),
  (1, 5, NULL, CURRENT_DATE + INTERVAL '-15 days', 4.00, 1, CURRENT_TIMESTAMP + INTERVAL '-15 days'),
  (1, 6, 14, CURRENT_DATE + INTERVAL '-12 days', 3.00, 1, CURRENT_TIMESTAMP + INTERVAL '-12 days'),
  (1, 7, NULL, CURRENT_DATE + INTERVAL '-10 days', 3.00, 1, CURRENT_TIMESTAMP + INTERVAL '-10 days');

-- ----------------------------------------------------------------------------
-- Tags (ids seeded in schema.pg.sql: 1 dogs, 2 cats, 4 cleaning)
-- ----------------------------------------------------------------------------
INSERT INTO volunteer_tags (shelter_id, user_id, tag_id) VALUES
  (1, 2, 1), (1, 2, 2), (1, 2, 4),
  (1, 3, 1), (1, 3, 4),
  (1, 4, 2),
  (1, 5, 4), (1, 5, 1),
  (1, 6, 2), (1, 6, 4),
  (1, 7, 1);

INSERT INTO opportunity_tags (shelter_id, opportunity_id, tag_id) VALUES
  (1, 1, 1), (1, 2, 2), (1, 3, 4), (1, 4, 1),
  (1, 5, 4), (1, 6, 2), (1, 7, 1), (1, 8, 4),
  (1, 9, 2), (1, 10, 1), (1, 11, 4), (1, 12, 2);

-- ----------------------------------------------------------------------------
-- Fictional demo animals (linked to today's and this week's shifts)
-- ----------------------------------------------------------------------------
INSERT INTO animals
  (id, shelter_id, name, species, breed, sex, arrival_date, status, kennel_ref, handling_notes, requires_qualification_id) VALUES
  (1, 1, 'Bramble', 'dog', 'Collie cross', 'male', CURRENT_DATE + INTERVAL '-28 days', 'available', 'K1',
   'Uses a front-clip harness. Happy on the paddock loop; check gate latch before release.', 1),
  (2, 1, 'Milo', 'dog', 'Terrier cross', 'male', CURRENT_DATE + INTERVAL '-16 days', 'available', 'K2',
   'Prefers quiet solo walks. Give space passing other dogs.', 1),
  (3, 1, 'Clover', 'cat', 'Domestic short hair', 'female', CURRENT_DATE + INTERVAL '-21 days', 'available', 'C1',
   'Gentle and curious. Enjoys a quiet brush after breakfast.', NULL),
  (4, 1, 'Fern', 'cat', 'Tabby', 'female', CURRENT_DATE + INTERVAL '-11 days', 'available', 'C2',
   'Shy with new visitors. Sit quietly by the pen door and let her approach.', NULL);

INSERT INTO opportunity_animals (shelter_id, opportunity_id, animal_id) VALUES
  (1, 1, 1), (1, 1, 2),
  (1, 2, 3), (1, 2, 4),
  (1, 4, 1),
  (1, 6, 3),
  (1, 7, 1), (1, 7, 2),
  (1, 9, 4),
  (1, 10, 2),
  (1, 12, 3);

-- ----------------------------------------------------------------------------
-- Shift note on today's shift + demo shelter announcement
-- ----------------------------------------------------------------------------
INSERT INTO shift_notes (shelter_id, opportunity_id, author_id, body, notify, created_at) VALUES
  (1, 1, 1, 'Paddock paths are damp today — waterproof boots and spare harnesses are by the kennel door.', 0, CURRENT_TIMESTAMP + INTERVAL '-2 hours');

INSERT INTO shelter_announcements
  (shelter_id, title, body, posted_on, expires_on, created_by) VALUES
  (1, 'Demo shelter notice',
   'You are viewing Crosskennan Demo Shelter. All people, animals, and shifts here are fictional demo data for testing ShelterLink.',
   CURRENT_DATE, CURRENT_DATE + INTERVAL '30 days', 1);

-- Keep IDENTITY sequences in sync with explicit ids.
SELECT setval(pg_get_serial_sequence('users', 'user_id'), COALESCE((SELECT MAX(user_id) FROM users), 1), (SELECT COUNT(*) > 0 FROM users));
SELECT setval(pg_get_serial_sequence('opportunities', 'opportunity_id'), COALESCE((SELECT MAX(opportunity_id) FROM opportunities), 1), (SELECT COUNT(*) > 0 FROM opportunities));
SELECT setval(pg_get_serial_sequence('applications', 'application_id'), COALESCE((SELECT MAX(application_id) FROM applications), 1), (SELECT COUNT(*) > 0 FROM applications));
SELECT setval(pg_get_serial_sequence('qualifications', 'id'), COALESCE((SELECT MAX(id) FROM qualifications), 1), (SELECT COUNT(*) > 0 FROM qualifications));
SELECT setval(pg_get_serial_sequence('volunteer_profiles', 'profile_id'), COALESCE((SELECT MAX(profile_id) FROM volunteer_profiles), 1), (SELECT COUNT(*) > 0 FROM volunteer_profiles));
SELECT setval(pg_get_serial_sequence('volunteer_hours', 'record_id'), COALESCE((SELECT MAX(record_id) FROM volunteer_hours), 1), (SELECT COUNT(*) > 0 FROM volunteer_hours));
SELECT setval(pg_get_serial_sequence('volunteer_qualifications', 'id'), COALESCE((SELECT MAX(id) FROM volunteer_qualifications), 1), (SELECT COUNT(*) > 0 FROM volunteer_qualifications));
SELECT setval(pg_get_serial_sequence('animals', 'id'), COALESCE((SELECT MAX(id) FROM animals), 1), (SELECT COUNT(*) > 0 FROM animals));
SELECT setval(pg_get_serial_sequence('shift_notes', 'id'), COALESCE((SELECT MAX(id) FROM shift_notes), 1), (SELECT COUNT(*) > 0 FROM shift_notes));
SELECT setval(pg_get_serial_sequence('shelter_announcements', 'id'), COALESCE((SELECT MAX(id) FROM shelter_announcements), 1), (SELECT COUNT(*) > 0 FROM shelter_announcements));

COMMIT;
