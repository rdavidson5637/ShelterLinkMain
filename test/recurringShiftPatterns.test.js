'use strict';

const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');

const mock = require('./helpers/mockDb');
const { runWithShelter, TENANT_TABLES } = require('../utils/shelterContext');
const {
  HORIZON_WEEKS,
  parsePatternInput,
  computeOccurrenceDates,
  buildShiftTimestamps,
  weekdayOf,
} = require('../utils/shiftPatternSchedule');
const RecurringShiftPattern = require('../models/RecurringShiftPattern');
const controller = require('../controllers/shiftPatternController');
const { runRecurringShiftPatterns } = require('../jobs/recurringShiftPatterns');
const { inferFromRequest } = require('../middleware/auditLog');
const { bodies } = require('../validation/bodies');

const ROOT = path.join(__dirname, '..');
const MIGRATION_PATH = path.join(ROOT, 'database/075_recurring_shift_patterns.pg.sql');
const SCHEMA_PATH = path.join(ROOT, 'database/schema.pg.sql');
const SETUP_DB_PATH = path.join(ROOT, 'scripts/setup-db.js');
const JOBS_INDEX_PATH = path.join(ROOT, 'jobs/index.js');
const HTML_PATH = path.join(ROOT, 'frontend/pages/admin/shift-patterns.html');
const JS_PATH = path.join(ROOT, 'frontend/js/admin/shift-patterns.js');

const MIGRATION = fs.readFileSync(MIGRATION_PATH, 'utf8');
const SCHEMA = fs.readFileSync(SCHEMA_PATH, 'utf8');
const SETUP_DB = fs.readFileSync(SETUP_DB_PATH, 'utf8');
const JOBS_INDEX = fs.readFileSync(JOBS_INDEX_PATH, 'utf8');
const HTML = fs.readFileSync(HTML_PATH, 'utf8');
const CLIENT_JS = fs.readFileSync(JS_PATH, 'utf8');

function makeRes() {
  const res = { statusCode: 200, body: undefined };
  res.status = (code) => {
    res.statusCode = code;
    return res;
  };
  res.json = (payload) => {
    res.body = payload;
    return res;
  };
  return res;
}

/**
 * Stateful in-memory DB simulator for recurring_shift_patterns,
 * shelter_closures, and opportunities (with bookings/history counters).
 */
function createWorld({ closures = [], patterns = [], opportunities = [] } = {}) {
  const state = {
    nextPatternId: patterns.reduce((m, p) => Math.max(m, Number(p.id || 0)), 0) + 1,
    nextOppId: opportunities.reduce((m, o) => Math.max(m, Number(o.opportunity_id || 0)), 0) + 1,
    closures: closures.map((c, idx) => ({ id: idx + 1, ...c })),
    patterns: patterns.map((p) => ({ ...p })),
    opportunities: opportunities.map((o) => ({
      active_booking_count: 0,
      total_history_count: 0,
      spots_filled: 0,
      status: 'open',
      ...o,
    })),
  };

  function handler(sql, params = []) {
    const q = String(sql);

    if (/pg_advisory_xact_lock/i.test(q)) {
      return [[{ pg_advisory_xact_lock: '' }]];
    }

    if (/FROM shelter_closures/i.test(q)) {
      const [toDay, fromDay] = params;
      const rows = state.closures.filter((c) => c.starts_on <= toDay && c.ends_on >= fromDay);
      return [rows];
    }

    if (/INSERT INTO recurring_shift_patterns/i.test(q)) {
      const id = state.nextPatternId++;
      const row = {
        id,
        shelter_id: params[0],
        title: params[1],
        description: params[2],
        requirements: params[3],
        location: params[4],
        weekday: params[5],
        start_time: params[6],
        end_time: params[7],
        max_volunteers: params[8],
        start_date: params[9],
        end_date: params[10],
        cancellation_cutoff_hours: params[11],
        active: params[12],
        archived_at: null,
        created_by: params[13],
        created_at: '2026-12-01 08:00:00',
        updated_at: '2026-12-01 08:00:00',
      };
      state.patterns.push(row);
      const out = [{ id }];
      out.insertId = id;
      out.affectedRows = 1;
      return [out];
    }

    if (/UPDATE recurring_shift_patterns/i.test(q) && /archived_at = COALESCE/i.test(q)) {
      const [shelterId, id] = params;
      const p = state.patterns.find((r) => r.shelter_id === shelterId && r.id === Number(id));
      if (!p) return [{ affectedRows: 0 }];
      p.active = 0;
      p.archived_at = p.archived_at || '2026-12-01 10:00:00';
      return [{ affectedRows: 1 }];
    }

    if (/UPDATE recurring_shift_patterns/i.test(q)) {
      const shelterId = params[12];
      const id = Number(params[13]);
      const p = state.patterns.find((r) => r.shelter_id === shelterId && r.id === id);
      if (!p) return [{ affectedRows: 0 }];
      p.title = params[0];
      p.description = params[1];
      p.requirements = params[2];
      p.location = params[3];
      p.weekday = params[4];
      p.start_time = params[5];
      p.end_time = params[6];
      p.max_volunteers = params[7];
      p.start_date = params[8];
      p.end_date = params[9];
      p.cancellation_cutoff_hours = params[10];
      p.active = params[11];
      return [{ affectedRows: 1 }];
    }

    if (/FROM recurring_shift_patterns p/i.test(q)) {
      const nowSql = params[0];
      const shelterId = params[2];
      const byId = /AND p\.id = \?/i.test(q);
      const idParam = byId ? Number(params[3]) : null;
      const excludeArchived = /AND p\.archived_at IS NULL/i.test(q);

      const rows = state.patterns
        .filter((p) => p.shelter_id === shelterId)
        .filter((p) => (!byId || p.id === idParam))
        .filter((p) => (!excludeArchived || !p.archived_at))
        .map((p) => {
          const linked = state.opportunities.filter(
            (o) => o.pattern_id === p.id && String(o.start_date) > nowSql
          );
          return {
            ...p,
            upcoming_count: linked.filter((o) => o.status === 'open').length,
            booked_upcoming_count: linked.filter((o) => Number(o.active_booking_count) > 0).length,
          };
        });
      return [rows];
    }

    if (/FROM opportunities o/i.test(q) && /active_booking_count/i.test(q)) {
      const [patternId, nowSql, windowStart] = params;
      const rows = state.opportunities
        .filter(
          (o) =>
            o.pattern_id === Number(patternId) &&
            (String(o.start_date) > nowSql ||
              (o.pattern_occurrence_date && o.pattern_occurrence_date >= windowStart))
        )
        .sort((a, b) => String(a.start_date).localeCompare(String(b.start_date)));
      return [rows];
    }

    if (/FROM opportunities o/i.test(q) && /active_bookings/i.test(q)) {
      const [patternId, nowSql] = params;
      const rows = state.opportunities
        .filter((o) => o.pattern_id === Number(patternId) && String(o.start_date) > nowSql)
        .map((o) => ({
          ...o,
          active_bookings: Number(o.active_booking_count || 0),
        }))
        .sort((a, b) => String(a.start_date).localeCompare(String(b.start_date)));
      return [rows];
    }

    if (/INSERT INTO opportunities/i.test(q)) {
      const perRow = 12;
      const inserted = [];
      for (let i = 0; i < params.length; i += perRow) {
        const patternId = params[i + 10];
        const occDate = params[i + 11];
        const duplicate = state.opportunities.some(
          (o) => o.pattern_id === patternId && o.pattern_occurrence_date === occDate
        );
        if (duplicate) continue;
        const oppId = state.nextOppId++;
        state.opportunities.push({
          opportunity_id: oppId,
          title: params[i],
          description: params[i + 1],
          requirements: params[i + 2],
          location: params[i + 3],
          start_date: params[i + 4],
          end_date: params[i + 5],
          max_volunteers: params[i + 6],
          status: 'open',
          created_by: params[i + 7],
          recurrence_rule: 'none',
          check_in_code: params[i + 8],
          cancellation_cutoff_hours: params[i + 9],
          pattern_id: patternId,
          pattern_occurrence_date: occDate,
          active_booking_count: 0,
          total_history_count: 0,
          spots_filled: 0,
        });
        inserted.push({ opportunity_id: oppId });
      }
      inserted.affectedRows = inserted.length;
      return [inserted];
    }

    if (/UPDATE opportunities/i.test(q) && /SET status = 'cancelled'/i.test(q)) {
      const patternId = Number(params[0]);
      const ids = new Set(params.slice(1).map(Number));
      let count = 0;
      for (const o of state.opportunities) {
        if (o.pattern_id === patternId && ids.has(o.opportunity_id) && o.status === 'open') {
          o.status = 'cancelled';
          count += 1;
        }
      }
      return [{ affectedRows: count }];
    }

    if (/UPDATE opportunities/i.test(q)) {
      const oppId = Number(params[8]);
      const patternId = Number(params[9]);
      const o = state.opportunities.find(
        (row) => row.opportunity_id === oppId && row.pattern_id === patternId && row.status === 'open'
      );
      if (!o) return [{ affectedRows: 0 }];
      o.title = params[0];
      o.description = params[1];
      o.requirements = params[2];
      o.location = params[3];
      o.start_date = params[4];
      o.end_date = params[5];
      o.max_volunteers = params[6];
      o.cancellation_cutoff_hours = params[7];
      return [{ affectedRows: 1 }];
    }

    if (/DELETE FROM opportunities/i.test(q)) {
      const patternId = Number(params[0]);
      const ids = new Set(params.slice(1).map(Number));
      const before = state.opportunities.length;
      state.opportunities = state.opportunities.filter(
        (o) => !(o.pattern_id === patternId && ids.has(o.opportunity_id) && o.status === 'open')
      );
      return [{ affectedRows: before - state.opportunities.length }];
    }

    return [[]];
  }

  return { state, handler };
}

test('migration 075, schema.pg.sql, setup-db.js, and TENANT_TABLES stay aligned', () => {
  assert.match(MIGRATION, /CREATE TABLE IF NOT EXISTS recurring_shift_patterns/);
  assert.match(MIGRATION, /ALTER TABLE recurring_shift_patterns ENABLE ROW LEVEL SECURITY;/);
  assert.match(MIGRATION, /CREATE POLICY tenant_isolation ON recurring_shift_patterns/);
  assert.match(MIGRATION, /CREATE TRIGGER trg_same_shelter\s+BEFORE INSERT OR UPDATE ON recurring_shift_patterns/);
  assert.match(MIGRATION, /GRANT SELECT, INSERT, UPDATE, DELETE ON recurring_shift_patterns TO shelterlink_tenant;/);
  assert.match(MIGRATION, /GRANT USAGE, SELECT ON SEQUENCE recurring_shift_patterns_id_seq TO shelterlink_tenant;/);
  assert.match(MIGRATION, /ADD COLUMN IF NOT EXISTS pattern_id INTEGER DEFAULT NULL/);
  assert.match(MIGRATION, /ADD COLUMN IF NOT EXISTS pattern_occurrence_date DATE DEFAULT NULL/);
  assert.match(MIGRATION, /uq_opportunities_pattern_occurrence/);
  assert.match(MIGRATION, /trg_same_shelter_pattern/);

  assert.match(SCHEMA, /DROP TABLE IF EXISTS[\s\S]*recurring_shift_patterns/);
  assert.match(SCHEMA, /CREATE TABLE recurring_shift_patterns/);
  assert.match(SCHEMA, /pattern_id\s+INTEGER\s+DEFAULT NULL/);
  assert.match(SCHEMA, /pattern_occurrence_date\s+DATE\s+DEFAULT NULL/);
  assert.match(SETUP_DB, /075_recurring_shift_patterns\.pg\.sql/);
  assert.ok(TENANT_TABLES.includes('recurring_shift_patterns'));
});

test('computeOccurrenceDates generates up to 8 weeks ahead and skips shelter closures', () => {
  // 2026-12-01 is a Tuesday. Every Wednesday starting 2026-12-01, no end date.
  assert.equal(weekdayOf('2026-12-01'), 'tue');
  assert.equal(weekdayOf('2026-12-02'), 'wed');

  const pattern = {
    weekday: 'wed',
    start_time: '09:00',
    end_time: '12:00',
    start_date: '2026-12-01',
    end_date: null,
    active: 1,
    archived_at: null,
  };
  const closures = [
    { starts_on: '2026-12-23', ends_on: '2026-12-26', reason: 'Christmas' },
    { starts_on: '2027-01-06', ends_on: '2027-01-06', reason: 'Staff training' },
  ];

  const { dates, skippedClosures, windowEnd } = computeOccurrenceDates(pattern, {
    today: '2026-12-01',
    nowTime: '08:00',
    closures,
  });

  assert.equal(HORIZON_WEEKS, 8);
  assert.equal(windowEnd, '2027-01-26');
  // Wednesdays in [2026-12-01..2027-01-26]: Dec 2, 9, 16, (23 closed), 30, (Jan 6 closed), Jan 13, 20.
  assert.deepEqual(dates, [
    '2026-12-02',
    '2026-12-09',
    '2026-12-16',
    '2026-12-30',
    '2027-01-13',
    '2027-01-20',
  ]);
  assert.deepEqual(skippedClosures, [
    { date: '2026-12-23', reason: 'Christmas' },
    { date: '2027-01-06', reason: 'Staff training' },
  ]);
});

test('computeOccurrenceDates honours optional end_date and skips today when start_time has passed', () => {
  const pattern = {
    weekday: 'tue',
    start_time: '09:00',
    end_time: '12:00',
    start_date: '2026-12-01',
    end_date: '2026-12-15',
    active: 1,
    archived_at: null,
  };

  // At 10:00 on Tue 2026-12-01, the 09:00 shift today is in the past -> Dec 8 and Dec 15 only.
  const late = computeOccurrenceDates(pattern, { today: '2026-12-01', nowTime: '10:00' });
  assert.deepEqual(late.dates, ['2026-12-08', '2026-12-15']);

  // At 08:00 on Tue 2026-12-01, today's 09:00 shift is still ahead -> Dec 1, Dec 8, Dec 15.
  const early = computeOccurrenceDates(pattern, { today: '2026-12-01', nowTime: '08:00' });
  assert.deepEqual(early.dates, ['2026-12-01', '2026-12-08', '2026-12-15']);
});

test('parsePatternInput validates role, day, times, places, and date range', () => {
  const good = parsePatternInput({
    role: 'Dog walking',
    weekday: 'sat',
    start_time: '09:30',
    end_time: '12:00',
    places: 5,
    start_date: '2026-12-01',
    location: 'Main kennels',
  });
  assert.equal(good.error, undefined);
  assert.equal(good.value.title, 'Dog walking');
  assert.equal(good.value.max_volunteers, 5);
  assert.equal(good.value.end_date, null);
  assert.deepEqual(buildShiftTimestamps('2026-12-05', '09:30', '12:00'), {
    start_date: '2026-12-05 09:30:00',
    end_date: '2026-12-05 12:00:00',
  });

  assert.match(parsePatternInput({ title: '', weekday: 'mon', start_time: '09:00', end_time: '12:00', places: 2, start_date: '2026-12-01' }).error, /role/i);
  assert.match(parsePatternInput({ title: 'Walk', weekday: 'funday', start_time: '09:00', end_time: '12:00', places: 2, start_date: '2026-12-01' }).error, /day of the week/i);
  assert.match(parsePatternInput({ title: 'Walk', weekday: 'mon', start_time: '12:00', end_time: '09:00', places: 2, start_date: '2026-12-01' }).error, /after start time/i);
  assert.match(parsePatternInput({ title: 'Walk', weekday: 'mon', start_time: '09:00', end_time: '12:00', places: 0, start_date: '2026-12-01' }).error, /Places/i);
  assert.match(parsePatternInput({ title: 'Walk', weekday: 'mon', start_time: '09:00', end_time: '12:00', places: 2, start_date: '2026-12-10', end_date: '2026-12-05' }).error, /on or after/i);
});

test('create generates shifts up to 8 weeks ahead and skips shelter closure dates', async () => {
  mock.resetCalls();
  const world = createWorld({
    closures: [
      { starts_on: '2026-12-24', ends_on: '2026-12-26', reason: 'Christmas' },
    ],
  });
  mock.setHandler(world.handler);

  // Fixed UTC time 2026-12-01 08:00:00 (Tuesday in Europe/London, GMT+0)
  const now = new Date('2026-12-01T08:00:00Z');
  const result = await runWithShelter(1, () =>
    RecurringShiftPattern.create(
      {
        title: 'Cattery morning care',
        location: 'Cattery',
        weekday: 'fri',
        start_time: '09:00',
        end_time: '11:30',
        places: 3,
        start_date: '2026-12-01',
        end_date: null,
      },
      { createdBy: 7, now }
    )
  );

  // Fridays in [2026-12-01..2027-01-26]: Dec 4, 11, 18, (25 closed!), Jan 1, 8, 15, 22 => 7 shifts.
  assert.equal(result.summary.created, 7);
  assert.deepEqual(result.summary.skipped_closures, [{ date: '2026-12-25', reason: 'Christmas' }]);
  assert.equal(world.state.opportunities.length, 7);
  assert.ok(world.state.opportunities.every((o) => o.pattern_occurrence_date !== '2026-12-25'));
  assert.ok(world.state.opportunities.every((o) => o.max_volunteers === 3 && o.title === 'Cattery morning care'));
  assert.equal(world.state.opportunities[0].start_date, '2026-12-04 09:00:00');
  assert.equal(world.state.opportunities[0].end_date, '2026-12-04 11:30:00');
});

test('editing a pattern only changes unbooked future shifts and leaves booked and past shifts untouched', async () => {
  mock.resetCalls();
  const now = new Date('2026-12-01T08:00:00Z');
  const world = createWorld({
    patterns: [
      {
        id: 10,
        shelter_id: 1,
        title: 'Dog walking',
        description: 'Original desc',
        requirements: null,
        location: 'Kennels',
        weekday: 'fri',
        start_time: '09:00',
        end_time: '11:00',
        max_volunteers: 4,
        start_date: '2026-11-20',
        end_date: '2026-12-25',
        cancellation_cutoff_hours: 24,
        active: 1,
        archived_at: null,
        created_by: 1,
      },
    ],
    opportunities: [
      // Past shift (must never change)
      {
        opportunity_id: 100,
        pattern_id: 10,
        pattern_occurrence_date: '2026-11-27',
        title: 'Dog walking',
        location: 'Kennels',
        start_date: '2026-11-27 09:00:00',
        end_date: '2026-11-27 11:00:00',
        max_volunteers: 4,
        status: 'open',
        active_booking_count: 0,
        total_history_count: 0,
      },
      // Booked future shift (must stay exactly as booked!)
      {
        opportunity_id: 101,
        pattern_id: 10,
        pattern_occurrence_date: '2026-12-04',
        title: 'Dog walking',
        location: 'Kennels',
        start_date: '2026-12-04 09:00:00',
        end_date: '2026-12-04 11:00:00',
        max_volunteers: 4,
        status: 'open',
        active_booking_count: 2,
        total_history_count: 2,
      },
      // Unbooked future shift (MUST be updated)
      {
        opportunity_id: 102,
        pattern_id: 10,
        pattern_occurrence_date: '2026-12-11',
        title: 'Dog walking',
        location: 'Kennels',
        start_date: '2026-12-11 09:00:00',
        end_date: '2026-12-11 11:00:00',
        max_volunteers: 4,
        status: 'open',
        active_booking_count: 0,
        total_history_count: 0,
      },
      // Unbooked future shift that will fall past the new end_date (MUST be deleted)
      {
        opportunity_id: 103,
        pattern_id: 10,
        pattern_occurrence_date: '2026-12-18',
        title: 'Dog walking',
        location: 'Kennels',
        start_date: '2026-12-18 09:00:00',
        end_date: '2026-12-18 11:00:00',
        max_volunteers: 4,
        status: 'open',
        active_booking_count: 0,
        total_history_count: 0,
      },
      // Unbooked future shift with historical rejected/cancelled application (MUST be cancelled, not hard-deleted)
      {
        opportunity_id: 104,
        pattern_id: 10,
        pattern_occurrence_date: '2026-12-25',
        title: 'Dog walking',
        location: 'Kennels',
        start_date: '2026-12-25 09:00:00',
        end_date: '2026-12-25 11:00:00',
        max_volunteers: 4,
        status: 'open',
        active_booking_count: 0,
        total_history_count: 1,
      },
    ],
  });
  mock.setHandler(world.handler);

  const res = await runWithShelter(1, () =>
    RecurringShiftPattern.update(
      10,
      {
        title: 'Morning dog walking',
        location: 'Back paddock',
        start_time: '10:00',
        end_time: '12:30',
        places: 6,
        end_date: '2026-12-11',
      },
      { updatedBy: 2, now }
    )
  );

  assert.equal(res.summary.updated, 1);
  assert.equal(res.summary.removed, 2);
  assert.equal(res.summary.preserved_booked, 1);
  assert.equal(res.summary.created, 0);

  // Past shift untouched
  const past = world.state.opportunities.find((o) => o.opportunity_id === 100);
  assert.equal(past.title, 'Dog walking');
  assert.equal(past.start_date, '2026-11-27 09:00:00');
  assert.equal(past.max_volunteers, 4);

  // Booked future shift untouched!
  const booked = world.state.opportunities.find((o) => o.opportunity_id === 101);
  assert.equal(booked.title, 'Dog walking');
  assert.equal(booked.location, 'Kennels');
  assert.equal(booked.start_date, '2026-12-04 09:00:00');
  assert.equal(booked.end_date, '2026-12-04 11:00:00');
  assert.equal(booked.max_volunteers, 4);

  // Unbooked future shift within schedule updated!
  const unbooked = world.state.opportunities.find((o) => o.opportunity_id === 102);
  assert.equal(unbooked.title, 'Morning dog walking');
  assert.equal(unbooked.location, 'Back paddock');
  assert.equal(unbooked.start_date, '2026-12-11 10:00:00');
  assert.equal(unbooked.end_date, '2026-12-11 12:30:00');
  assert.equal(unbooked.max_volunteers, 6);

  // Clean unbooked future shift past end_date hard-deleted
  assert.equal(world.state.opportunities.find((o) => o.opportunity_id === 103), undefined);

  // Unbooked future shift with application history cancelled rather than deleted
  const withHistory = world.state.opportunities.find((o) => o.opportunity_id === 104);
  assert.equal(withHistory.status, 'cancelled');
});

test('changing pattern weekday preserves booked shift on old weekday and generates new weekday shifts', async () => {
  mock.resetCalls();
  const now = new Date('2026-12-01T08:00:00Z');
  const world = createWorld({
    closures: [{ starts_on: '2026-12-19', ends_on: '2026-12-19', reason: 'Closed Saturday' }],
    patterns: [
      {
        id: 20,
        shelter_id: 1,
        title: 'Kennel clean',
        description: null,
        requirements: null,
        location: 'Block A',
        weekday: 'fri',
        start_time: '08:30',
        end_time: '10:30',
        max_volunteers: 3,
        start_date: '2026-12-01',
        end_date: '2026-12-20',
        cancellation_cutoff_hours: 24,
        active: 1,
        archived_at: null,
        created_by: 1,
      },
    ],
    opportunities: [
      {
        opportunity_id: 201,
        pattern_id: 20,
        pattern_occurrence_date: '2026-12-04',
        title: 'Kennel clean',
        start_date: '2026-12-04 08:30:00',
        end_date: '2026-12-04 10:30:00',
        max_volunteers: 3,
        status: 'open',
        active_booking_count: 1,
        total_history_count: 1,
      },
      {
        opportunity_id: 202,
        pattern_id: 20,
        pattern_occurrence_date: '2026-12-11',
        title: 'Kennel clean',
        start_date: '2026-12-11 08:30:00',
        end_date: '2026-12-11 10:30:00',
        max_volunteers: 3,
        status: 'open',
        active_booking_count: 0,
        total_history_count: 0,
      },
    ],
  });
  mock.setHandler(world.handler);

  const res = await runWithShelter(1, () =>
    RecurringShiftPattern.update(20, { weekday: 'sat' }, { updatedBy: 1, now })
  );

  // Saturdays in [2026-12-01..2026-12-20]: Dec 5, Dec 12, (Dec 19 closed!) -> 2 created.
  assert.equal(res.summary.preserved_booked, 1);
  assert.equal(res.summary.removed, 1);
  assert.equal(res.summary.created, 2);
  assert.deepEqual(res.summary.skipped_closures, [{ date: '2026-12-19', reason: 'Closed Saturday' }]);
  assert.ok(world.state.opportunities.some((o) => o.opportunity_id === 201));
  assert.ok(!world.state.opportunities.some((o) => o.opportunity_id === 202));
  assert.deepEqual(
    world.state.opportunities.filter((o) => o.opportunity_id > 202).map((o) => o.pattern_occurrence_date),
    ['2026-12-05', '2026-12-12']
  );
});

test('archive removes unbooked future shifts while keeping booked shifts', async () => {
  mock.resetCalls();
  const now = new Date('2026-12-01T08:00:00Z');
  const world = createWorld({
    patterns: [
      {
        id: 30,
        shelter_id: 1,
        title: 'Reception',
        weekday: 'mon',
        start_time: '09:00',
        end_time: '12:00',
        max_volunteers: 2,
        start_date: '2026-12-01',
        end_date: null,
        cancellation_cutoff_hours: 24,
        active: 1,
        archived_at: null,
        created_by: 1,
      },
    ],
    opportunities: [
      {
        opportunity_id: 301,
        pattern_id: 30,
        pattern_occurrence_date: '2026-12-07',
        title: 'Reception',
        start_date: '2026-12-07 09:00:00',
        end_date: '2026-12-07 12:00:00',
        max_volunteers: 2,
        status: 'open',
        active_booking_count: 1,
        total_history_count: 1,
      },
      {
        opportunity_id: 302,
        pattern_id: 30,
        pattern_occurrence_date: '2026-12-14',
        title: 'Reception',
        start_date: '2026-12-14 09:00:00',
        end_date: '2026-12-14 12:00:00',
        max_volunteers: 2,
        status: 'open',
        active_booking_count: 0,
        total_history_count: 0,
      },
    ],
  });
  mock.setHandler(world.handler);

  const res = await runWithShelter(1, () => RecurringShiftPattern.archive(30, { now }));
  assert.ok(res.pattern.archived_at);
  assert.equal(res.pattern.active, false);
  assert.equal(res.summary.removed, 1);
  assert.equal(res.summary.preserved_booked, 1);
  assert.equal(world.state.opportunities.length, 1);
  assert.equal(world.state.opportunities[0].opportunity_id, 301);
});

test('daily job tops up active patterns idempotently as weeks roll forward', async () => {
  mock.resetCalls();
  const world = createWorld({
    patterns: [
      {
        id: 40,
        shelter_id: 1,
        title: 'Puppy socialising',
        weekday: 'thu',
        start_time: '13:00',
        end_time: '15:00',
        max_volunteers: 2,
        start_date: '2026-12-01',
        end_date: null,
        cancellation_cutoff_hours: 24,
        active: 1,
        archived_at: null,
        created_by: 1,
      },
    ],
  });
  mock.setHandler(world.handler);

  const week1Now = new Date('2026-12-01T02:10:00Z');
  const firstRun = await runWithShelter(1, () => runRecurringShiftPatterns({ now: week1Now }));
  assert.equal(firstRun.patterns_checked, 1);
  assert.equal(firstRun.created, 8);

  // Running again on the same day creates zero duplicates.
  const secondRun = await runWithShelter(1, () => runRecurringShiftPatterns({ now: week1Now }));
  assert.equal(secondRun.created, 0);

  // One week later, one new Thursday enters the 8-week horizon.
  const week2Now = new Date('2026-12-08T02:10:00Z');
  const thirdRun = await runWithShelter(1, () => runRecurringShiftPatterns({ now: week2Now }));
  assert.equal(thirdRun.created, 1);
  assert.equal(world.state.opportunities.length, 9);
});

test('model refuses to run without shelter context', async () => {
  await assert.rejects(() => RecurringShiftPattern.list(), (err) => err.status === 403);
});

test('controller enforces staff/admin RBAC and validation schemas reject bad fields', async () => {
  const volunteerReq = { session: { userId: 9, role: 'volunteer' }, body: {}, params: { id: '1' }, query: {} };
  for (const fn of [
    controller.listPatterns,
    controller.getPattern,
    controller.createPattern,
    controller.updatePattern,
    controller.archivePattern,
    controller.generateForPattern,
    controller.generateAllActive,
  ]) {
    const res = makeRes();
    await fn(volunteerReq, res);
    assert.equal(res.statusCode, 403);
  }

  // Zod schemas accept valid bodies and reject unknown keys.
  assert.equal(
    bodies.shiftPatternCreate.safeParse({
      title: 'Dog walking',
      weekday: 'mon',
      start_time: '09:00',
      end_time: '12:00',
      places: 4,
      start_date: '2026-12-01',
      end_date: '',
    }).success,
    true
  );
  assert.equal(
    bodies.shiftPatternCreate.safeParse({
      title: 'Dog walking',
      weekday: 'mon',
      start_time: '09:00',
      end_time: '12:00',
      places: 4,
      start_date: '2026-12-01',
      unexpected_field: 'nope',
    }).success,
    false
  );
});

test('auditLog maps shift-pattern routes and daily job is registered in jobs/index.js', () => {
  assert.equal(inferFromRequest({ method: 'POST', originalUrl: '/api/shift-patterns' }).action, 'shift_pattern.create');
  assert.equal(inferFromRequest({ method: 'PUT', originalUrl: '/api/shift-patterns/4' }).action, 'shift_pattern.update');
  assert.equal(inferFromRequest({ method: 'POST', originalUrl: '/api/shift-patterns/4/archive' }).action, 'shift_pattern.archive');
  assert.equal(inferFromRequest({ method: 'POST', originalUrl: '/api/shift-patterns/generate' }).action, 'shift_pattern.generate');
  assert.match(JOBS_INDEX, /recurringShiftPatterns/);
  assert.match(JOBS_INDEX, /runRecurringShiftPatterns/);
});

test('nav and UI follow design brief (no card grids, emoji grids, gradient blobs, em dashes, or SMS)', async () => {
  const { ADMIN_NAV_ITEMS, filterNavForRole } = await import('../frontend/js/components/navConfig.js');
  assert.ok(ADMIN_NAV_ITEMS.some((item) => item.id === 'shift-patterns' && item.href === '/pages/admin/shift-patterns.html'));
  assert.ok(filterNavForRole(ADMIN_NAV_ITEMS, 'staff').some((item) => item.id === 'shift-patterns'));
  assert.ok(filterNavForRole(ADMIN_NAV_ITEMS, 'admin').some((item) => item.id === 'shift-patterns'));

  assert.doesNotMatch(HTML, /—/);
  assert.doesNotMatch(HTML, /linear-gradient|radial-gradient|rounded-2xl|twilio|sms/i);
  assert.doesNotMatch(CLIENT_JS, /twilio|\bsms\b/i);
  assert.match(HTML, /<h1[^>]*>Shift patterns<\/h1>/);
  assert.match(HTML, /8 weeks ahead/i);
  assert.match(HTML, /unbooked future shifts/i);
  assert.match(HTML, /shelter closure dates/i);
});
