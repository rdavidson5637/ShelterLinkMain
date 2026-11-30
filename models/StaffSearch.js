'use strict';

/**
 * Staff search (SL-DAY-26).
 *
 * One read-only query across volunteers, shifts, animals, and events inside
 * the staff member's own shelter only. Every query runs through pool.execute
 * (which sets `app.shelter_id` and `SET LOCAL ROLE shelterlink_tenant` for
 * PostgreSQL RLS) AND repeats an explicit `shelter_id = ?` predicate from
 * AsyncLocalStorage `currentShelterId()` as defence in depth.
 */

const { pool } = require('../config/database');
const { currentShelterId } = require('../utils/shelterContext');

const MIN_QUERY_LENGTH = 2;
const MAX_QUERY_LENGTH = 100;
const DEFAULT_LIMIT = 6;
const MAX_LIMIT = 15;

function fail(status, message) {
  const error = new Error(message);
  error.status = status;
  return error;
}

function requireShelterId() {
  const id = currentShelterId();
  if (!id) {
    throw fail(403, 'Shelter context is missing');
  }
  return id;
}

function normaliseQuery(raw) {
  if (raw == null) return '';
  return String(raw)
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_QUERY_LENGTH);
}

function normaliseLimit(raw) {
  if (raw == null || raw === '') return DEFAULT_LIMIT;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1) return DEFAULT_LIMIT;
  return Math.min(n, MAX_LIMIT);
}

/** Escape PostgreSQL ILIKE wildcards so `%`, `_`, and `\` match literally. */
function escapeLike(text) {
  return String(text || '').replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

function volunteerDisplayName(row) {
  const parts = [row.first_name, row.last_name].filter(Boolean).join(' ').trim();
  return parts || (row.name ? String(row.name).trim() : '') || row.email || 'Volunteer';
}

function todayIso() {
  return new Date().toISOString().slice(0, 10);
}

function mapVolunteer(row) {
  const id = Number(row.user_id);
  const awayUntil = row.away_until ? String(row.away_until).slice(0, 10) : null;
  return {
    id,
    name: volunteerDisplayName(row),
    email: row.email || null,
    phone: row.phone || null,
    approved: Number(row.approved) === 1,
    away_until: awayUntil && awayUntil >= todayIso() ? awayUntil : null,
    href: `/pages/admin/volunteers.html?user=${id}`,
  };
}

function mapShift(row) {
  const id = Number(row.opportunity_id);
  return {
    id,
    title: row.title || 'Untitled shift',
    location: row.location || null,
    start_date: row.start_date || null,
    end_date: row.end_date || null,
    status: row.status || 'open',
    is_urgent: Number(row.is_urgent) === 1,
    href: `/pages/admin/opportunities.html?opportunity=${id}`,
  };
}

function mapAnimal(row) {
  const id = Number(row.id);
  return {
    id,
    name: row.name || 'Unnamed animal',
    species: row.species || 'other',
    breed: row.breed || null,
    kennel_ref: row.kennel_ref || null,
    status: row.status || 'available',
    href: `/pages/admin/animals.html?animal=${id}`,
  };
}

function mapEvent(row) {
  const id = Number(row.id);
  const eventDate = row.event_date ? String(row.event_date).slice(0, 10) : null;
  const archived = Boolean(row.archived_at);
  const past = !archived && eventDate != null && eventDate < todayIso();
  return {
    id,
    title: row.title || 'Untitled event',
    event_date: eventDate,
    location: row.location || null,
    capacity: Number(row.capacity) || 0,
    archived,
    status: archived ? 'archived' : past ? 'past' : 'upcoming',
    href: `/pages/admin/events.html?event=${id}`,
  };
}

async function searchVolunteers(shelterId, contains, prefix, limit) {
  const [rows] = await pool.execute(
    `
      SELECT
        u.user_id,
        u.first_name,
        u.last_name,
        u.name,
        u.email,
        u.phone,
        COALESCE(vp.approved, 0) AS approved,
        vp.away_until
      FROM users u
      LEFT JOIN volunteer_profiles vp
        ON vp.user_id = u.user_id
       AND vp.shelter_id = u.shelter_id
      WHERE u.shelter_id = ?
        AND u.role = 'volunteer'
        AND u.archived_at IS NULL
        AND u.anonymised_at IS NULL
        AND (
          (COALESCE(u.first_name, '') || ' ' || COALESCE(u.last_name, '')) ILIKE ? ESCAPE '\\'
          OR COALESCE(u.name, '') ILIKE ? ESCAPE '\\'
          OR u.email ILIKE ? ESCAPE '\\'
          OR COALESCE(u.phone, '') ILIKE ? ESCAPE '\\'
        )
      ORDER BY
        CASE
          WHEN COALESCE(u.first_name, '') ILIKE ? ESCAPE '\\'
            OR COALESCE(u.last_name, '') ILIKE ? ESCAPE '\\'
            OR COALESCE(u.name, '') ILIKE ? ESCAPE '\\'
          THEN 0
          ELSE 1
        END,
        LOWER(COALESCE(u.first_name, u.name, u.email)),
        LOWER(COALESCE(u.last_name, '')),
        u.user_id ASC
      LIMIT ?
    `,
    [shelterId, contains, contains, contains, contains, prefix, prefix, prefix, limit]
  );
  return rows.map(mapVolunteer);
}

async function searchShifts(shelterId, contains, prefix, limit) {
  const [rows] = await pool.execute(
    `
      SELECT
        o.opportunity_id,
        o.title,
        o.location,
        o.start_date,
        o.end_date,
        o.status,
        o.is_urgent
      FROM opportunities o
      WHERE o.shelter_id = ?
        AND (
          o.title ILIKE ? ESCAPE '\\'
          OR COALESCE(o.location, '') ILIKE ? ESCAPE '\\'
          OR COALESCE(o.description, '') ILIKE ? ESCAPE '\\'
        )
      ORDER BY
        CASE WHEN o.status = 'open' THEN 0 ELSE 1 END,
        CASE WHEN o.title ILIKE ? ESCAPE '\\' THEN 0 ELSE 1 END,
        o.start_date DESC NULLS LAST,
        o.opportunity_id DESC
      LIMIT ?
    `,
    [shelterId, contains, contains, contains, prefix, limit]
  );
  return rows.map(mapShift);
}

async function searchAnimals(shelterId, contains, prefix, limit) {
  const [rows] = await pool.execute(
    `
      SELECT
        a.id,
        a.name,
        a.species,
        a.breed,
        a.kennel_ref,
        a.status
      FROM animals a
      WHERE a.shelter_id = ?
        AND (
          a.name ILIKE ? ESCAPE '\\'
          OR COALESCE(a.breed, '') ILIKE ? ESCAPE '\\'
          OR COALESCE(a.species, '') ILIKE ? ESCAPE '\\'
          OR COALESCE(a.kennel_ref, '') ILIKE ? ESCAPE '\\'
        )
      ORDER BY
        CASE WHEN a.name ILIKE ? ESCAPE '\\' THEN 0 ELSE 1 END,
        LOWER(a.name) ASC,
        a.id ASC
      LIMIT ?
    `,
    [shelterId, contains, contains, contains, contains, prefix, limit]
  );
  return rows.map(mapAnimal);
}

async function searchEvents(shelterId, contains, prefix, limit) {
  const [rows] = await pool.execute(
    `
      SELECT
        e.id,
        e.title,
        e.event_date,
        e.location,
        e.capacity,
        e.archived_at
      FROM shelter_events e
      WHERE e.shelter_id = ?
        AND (
          e.title ILIKE ? ESCAPE '\\'
          OR COALESCE(e.location, '') ILIKE ? ESCAPE '\\'
          OR COALESCE(e.description, '') ILIKE ? ESCAPE '\\'
        )
      ORDER BY
        CASE WHEN e.archived_at IS NULL THEN 0 ELSE 1 END,
        CASE WHEN e.title ILIKE ? ESCAPE '\\' THEN 0 ELSE 1 END,
        e.event_date DESC,
        e.id DESC
      LIMIT ?
    `,
    [shelterId, contains, contains, contains, prefix, limit]
  );
  return rows.map(mapEvent);
}

async function search({ q = '', limit = DEFAULT_LIMIT } = {}) {
  const shelterId = requireShelterId();
  const query = normaliseQuery(q);
  const perGroup = normaliseLimit(limit);

  if (query.length < MIN_QUERY_LENGTH) {
    return {
      query,
      min_length: MIN_QUERY_LENGTH,
      total: 0,
      groups: {
        volunteers: [],
        shifts: [],
        animals: [],
        events: [],
      },
    };
  }

  const escaped = escapeLike(query);
  const contains = `%${escaped}%`;
  const prefix = `${escaped}%`;

  const [volunteers, shifts, animals, events] = await Promise.all([
    searchVolunteers(shelterId, contains, prefix, perGroup),
    searchShifts(shelterId, contains, prefix, perGroup),
    searchAnimals(shelterId, contains, prefix, perGroup),
    searchEvents(shelterId, contains, prefix, perGroup),
  ]);

  return {
    query,
    min_length: MIN_QUERY_LENGTH,
    total: volunteers.length + shifts.length + animals.length + events.length,
    groups: {
      volunteers,
      shifts,
      animals,
      events,
    },
  };
}

module.exports = {
  MIN_QUERY_LENGTH,
  MAX_QUERY_LENGTH,
  DEFAULT_LIMIT,
  MAX_LIMIT,
  normaliseQuery,
  normaliseLimit,
  escapeLike,
  mapVolunteer,
  mapShift,
  mapAnimal,
  mapEvent,
  search,
};
