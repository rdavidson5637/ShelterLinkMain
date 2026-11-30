'use strict';

const { pool } = require('../config/database');
const { currentShelterId } = require('../utils/shelterContext');

const URGENCIES = new Set(['planned', 'urgent']);
const REQUEST_STATUSES = new Set(['open', 'matched', 'cancelled']);
const OFFER_STATUSES = new Set(['pending', 'accepted', 'withdrawn', 'rejected']);
const PLACEMENT_STATUSES = new Set(['active', 'ended', 'returned_early']);
const HOME_TYPES = new Set(['house', 'flat', 'other']);
const FOSTER_SIZES = new Set(['small', 'medium', 'large']);
const ANIMAL_SPECIES = new Set(['dog', 'cat', 'small_animal', 'other']);
const HOME_STATUSES = new Set(['pending', 'approved', 'declined', 'withdrawn']);
const REVIEW_STATUSES = new Set(['approved', 'declined', 'pending']);
const SIZE_RANK = { small: 1, medium: 2, large: 3 };
const BOOL_REQUIREMENT_KEYS = new Set([
  'has_garden',
  'garden_secure',
  'has_other_dogs',
  'has_other_cats',
  'has_children_under_16',
  'can_medicate',
]);

const OTHER_PETS_MAX = 500;
const NOTES_MAX = 2000;

function fail(status, message) {
  const err = new Error(message);
  err.status = status;
  return err;
}

function requireShelterId() {
  const id = currentShelterId();
  if (!id) throw fail(403, 'Shelter context is missing');
  return id;
}

function normalisePositiveId(value, label) {
  const id = Number(value);
  if (!Number.isInteger(id) || id <= 0) {
    throw fail(400, `${label} is required`);
  }
  return id;
}

function normaliseIsoDate(raw, label, { required = false } = {}) {
  if (raw == null || raw === '') {
    if (required) throw fail(400, `${label} is required`);
    return null;
  }
  const text = String(raw).trim().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) {
    throw fail(400, `${label} must be YYYY-MM-DD`);
  }
  const [y, m, d] = text.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) {
    throw fail(400, `${label} is not a valid date`);
  }
  return text;
}

function normaliseOptionalText(raw, label, maxLen) {
  if (raw == null || raw === '') return null;
  const text = String(raw).trim();
  if (!text) return null;
  if (text.length > maxLen) {
    throw fail(400, `${label} must be ${maxLen} characters or fewer`);
  }
  return text;
}

function coerceOptionalFlag(value) {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value === 'boolean') return value ? 1 : 0;
  const n = Number(value);
  if (n === 0 || n === 1) return n;
  return null;
}

function coerceBoolFlag(value) {
  if (typeof value === 'boolean') return value ? 1 : 0;
  const n = Number(value);
  return n === 1 ? 1 : 0;
}

function parseAnimalsCanTake(raw) {
  if (raw == null || raw === '') return [];
  let list = raw;
  if (typeof raw === 'string') {
    try {
      list = JSON.parse(raw);
    } catch {
      list = raw.split(',').map((s) => s.trim());
    }
  }
  if (!Array.isArray(list)) return [];
  const seen = new Set();
  const out = [];
  for (const item of list) {
    const val = String(item || '').trim().toLowerCase();
    if (ANIMAL_SPECIES.has(val) && !seen.has(val)) {
      seen.add(val);
      out.push(val);
    }
  }
  return out;
}

function parseRequirements(raw) {
  if (raw == null || raw === '') return {};
  if (typeof raw === 'object' && !Array.isArray(raw)) return raw;
  try {
    const parsed = JSON.parse(String(raw));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function stringifyRequirements(requirements) {
  if (requirements == null) return null;
  if (typeof requirements === 'string') {
    parseRequirements(requirements);
    return requirements;
  }
  return JSON.stringify(requirements);
}

function displayName(row) {
  if (!row) return null;
  const joined = [row.first_name, row.last_name].filter(Boolean).join(' ').trim();
  return joined || row.name || null;
}

function mapHome(row, { includeStaffNotes = false } = {}) {
  if (!row) return null;
  const animalsCanTake = parseAnimalsCanTake(
    row.animals_can_take_json ?? row.animals_can_take
  );
  const mapped = {
    id: row.id == null ? null : Number(row.id),
    shelter_id: row.shelter_id == null ? null : Number(row.shelter_id),
    user_id: Number(row.user_id),
    home_type: row.home_type || null,
    has_garden: row.has_garden == null ? null : Number(row.has_garden),
    garden_secure: row.garden_secure == null ? null : Number(row.garden_secure),
    has_other_dogs: Number(row.has_other_dogs) === 1 ? 1 : 0,
    has_other_cats: Number(row.has_other_cats) === 1 ? 1 : 0,
    other_pets: row.other_pets || null,
    has_children_under_16:
      row.has_children_under_16 == null ? null : Number(row.has_children_under_16),
    can_medicate: row.can_medicate == null ? null : Number(row.can_medicate),
    max_foster_size: row.max_foster_size || null,
    animals_can_take: animalsCanTake,
    notes: row.notes || null,
    status: row.status || 'pending',
    foster_approved: row.status === 'approved',
    reviewed_at: row.reviewed_at || null,
    created_at: row.created_at || null,
    updated_at: row.updated_at || null,
  };

  if (includeStaffNotes) {
    mapped.reviewed_by = row.reviewed_by == null ? null : Number(row.reviewed_by);
    mapped.review_notes = row.review_notes || null;
    if (
      row.reviewer_first_name !== undefined ||
      row.reviewer_last_name !== undefined ||
      row.reviewer_name !== undefined
    ) {
      mapped.reviewer_name =
        [row.reviewer_first_name, row.reviewer_last_name].filter(Boolean).join(' ').trim() ||
        row.reviewer_name ||
        null;
    }
    if (row.first_name !== undefined || row.last_name !== undefined || row.name !== undefined) {
      mapped.first_name = row.first_name || null;
      mapped.last_name = row.last_name || null;
      mapped.name = displayName(row);
    }
    if (row.email !== undefined) mapped.email = row.email || null;
    if (row.phone !== undefined) mapped.phone = row.phone || null;
    if (row.active_placements !== undefined) {
      mapped.active_placements = Number(row.active_placements) || 0;
    }
  }

  return mapped;
}

function mapRequest(row) {
  if (!row) return null;
  return {
    ...row,
    id: Number(row.id),
    animal_id: Number(row.animal_id),
    created_by: Number(row.created_by),
    expected_duration_days:
      row.expected_duration_days == null ? null : Number(row.expected_duration_days),
    requirements: parseRequirements(row.requirements_json),
  };
}

function mapOffer(row) {
  if (!row) return null;
  return {
    ...row,
    id: Number(row.id),
    request_id: Number(row.request_id),
    user_id: Number(row.user_id),
  };
}

function mapPlacement(row) {
  if (!row) return null;
  return {
    ...row,
    id: Number(row.id),
    animal_id: Number(row.animal_id),
    user_id: Number(row.user_id),
    request_id: row.request_id == null ? null : Number(row.request_id),
  };
}

function computePlacementDays(placement) {
  const start = placement.started_on
    ? new Date(`${String(placement.started_on).slice(0, 10)}T00:00:00Z`)
    : null;
  if (!start || Number.isNaN(start.getTime())) return null;
  let end;
  if (placement.status !== 'active' && placement.ended_on) {
    end = new Date(`${String(placement.ended_on).slice(0, 10)}T00:00:00Z`);
  } else {
    end = new Date();
    end.setUTCHours(0, 0, 0, 0);
  }
  if (Number.isNaN(end.getTime())) return null;
  return Math.max(0, Math.floor((end - start) / (24 * 60 * 60 * 1000)));
}

function matchRequestToProfile(requirements, profile) {
  if (!profile) return false;
  const approved =
    Number(profile.foster_approved) === 1 ||
    profile.foster_approved === true ||
    profile.status === 'approved';
  if (!approved) {
    return false;
  }

  const reqs = parseRequirements(requirements);
  for (const [key, expected] of Object.entries(reqs)) {
    if (expected == null || expected === '') continue;

    if (key === 'home_type') {
      if (profile.home_type !== expected) return false;
      continue;
    }

    if (key === 'species') {
      const canTake = parseAnimalsCanTake(
        profile.animals_can_take ?? profile.animals_can_take_json
      );
      if (canTake.length && !canTake.includes(String(expected).toLowerCase())) {
        return false;
      }
      continue;
    }

    if (key === 'max_foster_size') {
      const needed = SIZE_RANK[expected];
      const have = SIZE_RANK[profile.max_foster_size];
      if (!needed || !have || have < needed) return false;
      continue;
    }

    if (BOOL_REQUIREMENT_KEYS.has(key)) {
      if (profile[key] == null || Number(profile[key]) !== Number(expected)) {
        return false;
      }
    }
  }

  return true;
}

// ---------------------------------------------------------------------------
// Per-shelter foster homes (SL-DAY-25)
// ---------------------------------------------------------------------------

async function findHomeByUserId(userId, { includeStaffNotes = false } = {}) {
  const shelterId = requireShelterId();
  const uid = normalisePositiveId(userId, 'user_id');

  const sql = includeStaffNotes
    ? `
      SELECT fh.*,
             u.first_name, u.last_name, u.name, u.email, u.phone,
             r.first_name AS reviewer_first_name,
             r.last_name AS reviewer_last_name,
             r.name AS reviewer_name,
             (SELECT COUNT(*)::int FROM foster_placements fp
              WHERE fp.user_id = fh.user_id AND fp.status = 'active') AS active_placements
      FROM foster_homes fh
      INNER JOIN users u ON u.user_id = fh.user_id
      LEFT JOIN users r ON r.user_id = fh.reviewed_by
      WHERE fh.shelter_id = ? AND fh.user_id = ?
      LIMIT 1
    `
    : `
      SELECT fh.id, fh.shelter_id, fh.user_id, fh.home_type,
             fh.has_garden, fh.garden_secure, fh.has_other_dogs, fh.has_other_cats,
             fh.other_pets, fh.has_children_under_16, fh.can_medicate,
             fh.max_foster_size, fh.animals_can_take_json, fh.notes,
             fh.status, fh.reviewed_at, fh.created_at, fh.updated_at
      FROM foster_homes fh
      WHERE fh.shelter_id = ? AND fh.user_id = ?
      LIMIT 1
    `;

  const [rows] = await pool.execute(sql, [shelterId, uid]);
  return mapHome(rows[0], { includeStaffNotes });
}

async function syncProfileFosterFields(userId, fields) {
  try {
    await pool.execute(
      `
        UPDATE volunteer_profiles
        SET home_type = ?,
            has_garden = ?,
            garden_secure = ?,
            has_other_dogs = ?,
            has_other_cats = ?,
            has_children_under_16 = ?,
            can_medicate = ?,
            max_foster_size = ?,
            foster_notes = ?
        WHERE user_id = ?
      `,
      [
        fields.home_type,
        fields.has_garden,
        fields.garden_secure,
        fields.has_other_dogs,
        fields.has_other_cats,
        fields.has_children_under_16,
        fields.can_medicate,
        fields.max_foster_size,
        fields.notes,
        userId,
      ]
    );
  } catch {
    // volunteer_profiles row may not exist yet; foster_homes is authoritative.
  }
}

async function upsertHomeOffer(userId, data = {}) {
  const shelterId = requireShelterId();
  const uid = normalisePositiveId(userId, 'user_id');

  const homeType = String(data.home_type || '').trim().toLowerCase();
  if (!HOME_TYPES.has(homeType)) {
    throw fail(400, 'Choose a home type (house, flat, or other)');
  }

  const animalsCanTake = parseAnimalsCanTake(data.animals_can_take);
  if (!animalsCanTake.length) {
    throw fail(400, 'Choose at least one animal type you can foster');
  }

  const maxSizeRaw =
    data.max_foster_size == null || data.max_foster_size === ''
      ? null
      : String(data.max_foster_size).trim().toLowerCase();
  if (maxSizeRaw != null && !FOSTER_SIZES.has(maxSizeRaw)) {
    throw fail(400, 'Invalid max_foster_size');
  }

  const hasGarden = coerceOptionalFlag(data.has_garden);
  const gardenSecure = hasGarden === 0 ? 0 : coerceOptionalFlag(data.garden_secure);
  const hasOtherDogs = coerceBoolFlag(data.has_other_dogs);
  const hasOtherCats = coerceBoolFlag(data.has_other_cats);
  const otherPets = normaliseOptionalText(data.other_pets, 'Other pets', OTHER_PETS_MAX);
  const hasChildren = coerceOptionalFlag(data.has_children_under_16);
  const canMedicate = coerceOptionalFlag(data.can_medicate);
  const notes = normaliseOptionalText(data.notes, 'Notes', NOTES_MAX);
  const animalsJson = JSON.stringify(animalsCanTake);

  const [existingRows] = await pool.execute(
    `SELECT id, status FROM foster_homes WHERE shelter_id = ? AND user_id = ? LIMIT 1`,
    [shelterId, uid]
  );
  const existing = existingRows[0];

  if (existing) {
    const reopen = existing.status === 'declined' || existing.status === 'withdrawn';
    const nextStatus = reopen ? 'pending' : existing.status;
    await pool.execute(
      `
        UPDATE foster_homes
        SET home_type = ?,
            has_garden = ?,
            garden_secure = ?,
            has_other_dogs = ?,
            has_other_cats = ?,
            other_pets = ?,
            has_children_under_16 = ?,
            can_medicate = ?,
            max_foster_size = ?,
            animals_can_take_json = ?,
            notes = ?,
            status = ?,
            reviewed_by = CASE WHEN ? = 1 THEN NULL ELSE reviewed_by END,
            reviewed_at = CASE WHEN ? = 1 THEN NULL ELSE reviewed_at END,
            review_notes = CASE WHEN ? = 1 THEN NULL ELSE review_notes END,
            updated_at = CURRENT_TIMESTAMP
        WHERE shelter_id = ? AND user_id = ?
      `,
      [
        homeType,
        hasGarden,
        gardenSecure,
        hasOtherDogs,
        hasOtherCats,
        otherPets,
        hasChildren,
        canMedicate,
        maxSizeRaw,
        animalsJson,
        notes,
        nextStatus,
        reopen ? 1 : 0,
        reopen ? 1 : 0,
        reopen ? 1 : 0,
        shelterId,
        uid,
      ]
    );
  } else {
    await pool.execute(
      `
        INSERT INTO foster_homes
          (shelter_id, user_id, home_type, has_garden, garden_secure,
           has_other_dogs, has_other_cats, other_pets, has_children_under_16,
           can_medicate, max_foster_size, animals_can_take_json, notes, status)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending')
      `,
      [
        shelterId,
        uid,
        homeType,
        hasGarden,
        gardenSecure,
        hasOtherDogs,
        hasOtherCats,
        otherPets,
        hasChildren,
        canMedicate,
        maxSizeRaw,
        animalsJson,
        notes,
      ]
    );
  }

  await syncProfileFosterFields(uid, {
    home_type: homeType,
    has_garden: hasGarden,
    garden_secure: gardenSecure,
    has_other_dogs: hasOtherDogs,
    has_other_cats: hasOtherCats,
    has_children_under_16: hasChildren,
    can_medicate: canMedicate,
    max_foster_size: maxSizeRaw,
    notes,
  });

  return findHomeByUserId(uid, { includeStaffNotes: false });
}

async function withdrawHomeOffer(userId) {
  const shelterId = requireShelterId();
  const uid = normalisePositiveId(userId, 'user_id');

  const [result] = await pool.execute(
    `
      UPDATE foster_homes
      SET status = 'withdrawn', updated_at = CURRENT_TIMESTAMP
      WHERE shelter_id = ? AND user_id = ?
    `,
    [shelterId, uid]
  );
  if (!result.affectedRows) return null;

  try {
    await pool.execute(`UPDATE volunteer_profiles SET foster_approved = 0 WHERE user_id = ?`, [
      uid,
    ]);
  } catch {
    /* ignore if profile row missing */
  }

  return findHomeByUserId(uid, { includeStaffNotes: false });
}

async function listHomes({ status = null } = {}) {
  const shelterId = requireShelterId();
  const where = ['fh.shelter_id = ?'];
  const params = [shelterId];
  if (status && HOME_STATUSES.has(status)) {
    where.push('fh.status = ?');
    params.push(status);
  }

  const [rows] = await pool.execute(
    `
      SELECT fh.*,
             u.first_name, u.last_name, u.name, u.email, u.phone,
             r.first_name AS reviewer_first_name,
             r.last_name AS reviewer_last_name,
             r.name AS reviewer_name,
             (SELECT COUNT(*)::int FROM foster_placements fp
              WHERE fp.user_id = fh.user_id AND fp.status = 'active') AS active_placements
      FROM foster_homes fh
      INNER JOIN users u ON u.user_id = fh.user_id
      LEFT JOIN users r ON r.user_id = fh.reviewed_by
      WHERE ${where.join(' AND ')}
        AND u.archived_at IS NULL
        AND u.anonymised_at IS NULL
      ORDER BY
        CASE fh.status
          WHEN 'pending' THEN 0
          WHEN 'approved' THEN 1
          WHEN 'declined' THEN 2
          ELSE 3
        END,
        fh.updated_at DESC,
        fh.id DESC
    `,
    params
  );
  return rows.map((row) => mapHome(row, { includeStaffNotes: true }));
}

async function reviewHome(userId, { status, reviewerId, reviewNotes = null } = {}) {
  const shelterId = requireShelterId();
  const uid = normalisePositiveId(userId, 'user_id');
  const revId = normalisePositiveId(reviewerId, 'reviewer_id');

  const nextStatus = String(status || '').trim().toLowerCase();
  if (!REVIEW_STATUSES.has(nextStatus)) {
    throw fail(400, 'status must be approved, declined, or pending');
  }
  const notes = normaliseOptionalText(reviewNotes, 'Review notes', NOTES_MAX);

  const [result] = await pool.execute(
    `
      UPDATE foster_homes
      SET status = ?,
          reviewed_by = ?,
          reviewed_at = CURRENT_TIMESTAMP,
          review_notes = ?,
          updated_at = CURRENT_TIMESTAMP
      WHERE shelter_id = ? AND user_id = ?
    `,
    [nextStatus, revId, notes, shelterId, uid]
  );
  if (!result.affectedRows) return null;

  try {
    await pool.execute(`UPDATE volunteer_profiles SET foster_approved = ? WHERE user_id = ?`, [
      nextStatus === 'approved' ? 1 : 0,
      uid,
    ]);
  } catch {
    /* ignore if profile row missing */
  }

  return findHomeByUserId(uid, { includeStaffNotes: true });
}

async function syncApprovalFromProfile(userId, fosterApproved, reviewerId = null) {
  const shelterId = currentShelterId();
  if (!shelterId) return;
  const uid = Number(userId);
  if (!Number.isInteger(uid) || uid <= 0) return;

  const status = fosterApproved ? 'approved' : 'declined';
  try {
    await pool.execute(
      `
        UPDATE foster_homes
        SET status = ?,
            reviewed_by = COALESCE(?, reviewed_by),
            reviewed_at = CURRENT_TIMESTAMP,
            updated_at = CURRENT_TIMESTAMP
        WHERE shelter_id = ? AND user_id = ?
      `,
      [status, reviewerId || null, shelterId, uid]
    );
  } catch {
    /* ignore if foster_homes row does not exist yet */
  }
}

// ---------------------------------------------------------------------------
// Direct placement recording & listing (SL-DAY-25)
// ---------------------------------------------------------------------------

async function createPlacement({
  animalId,
  userId,
  startedOn,
  expectedEndOn = null,
  endedOn = null,
  status = null,
  notes = null,
} = {}) {
  const shelterId = requireShelterId();
  const aid = normalisePositiveId(animalId, 'animal_id');
  const uid = normalisePositiveId(userId, 'user_id');
  const start = normaliseIsoDate(startedOn, 'started_on', { required: true });
  const expectedEnd = normaliseIsoDate(expectedEndOn, 'expected_end_on', { required: false });
  const actualEnd = normaliseIsoDate(endedOn, 'ended_on', { required: false });
  const cleanNotes = normaliseOptionalText(notes, 'notes', NOTES_MAX);

  if (expectedEnd && expectedEnd < start) {
    throw fail(400, 'expected_end_on cannot be before started_on');
  }
  if (actualEnd && actualEnd < start) {
    throw fail(400, 'ended_on cannot be before started_on');
  }

  let placementStatus = 'active';
  if (actualEnd) {
    if (status && status !== 'ended' && status !== 'returned_early') {
      throw fail(400, 'status must be ended or returned_early when ended_on is set');
    }
    placementStatus = status === 'returned_early' ? 'returned_early' : 'ended';
  } else if (status && status !== 'active') {
    throw fail(400, 'ended_on is required when recording an ended placement');
  }

  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();

    const [animalRows] = await connection.execute(
      `SELECT id, status FROM animals WHERE id = ? LIMIT 1 FOR UPDATE`,
      [aid]
    );
    if (!animalRows.length) {
      throw fail(404, 'Animal not found');
    }

    const [homeRows] = await connection.execute(
      `SELECT status FROM foster_homes WHERE shelter_id = ? AND user_id = ? LIMIT 1`,
      [shelterId, uid]
    );
    let isApproved = false;
    if (homeRows.length) {
      isApproved = homeRows[0].status === 'approved';
    } else {
      const [profileRows] = await connection.execute(
        `SELECT foster_approved FROM volunteer_profiles WHERE user_id = ? LIMIT 1`,
        [uid]
      );
      isApproved = profileRows.length > 0 && Number(profileRows[0].foster_approved) === 1;
    }

    if (!isApproved) {
      throw fail(400, 'Volunteer is not approved to foster at this shelter');
    }

    if (placementStatus === 'active') {
      const [activeRows] = await connection.execute(
        `SELECT id FROM foster_placements WHERE animal_id = ? AND status = 'active' FOR UPDATE`,
        [aid]
      );
      if (activeRows.length) {
        throw fail(409, 'This animal already has an active foster placement');
      }
    }

    const [insertResult] = await connection.execute(
      `
        INSERT INTO foster_placements
          (animal_id, user_id, request_id, started_on, expected_end_on, ended_on, status, notes)
        VALUES (?, ?, NULL, ?, ?, ?, ?, ?)
      `,
      [aid, uid, start, expectedEnd, actualEnd, placementStatus, cleanNotes]
    );

    if (placementStatus === 'active') {
      await connection.execute(`UPDATE animals SET status = 'foster' WHERE id = ?`, [aid]);
    }

    await connection.commit();
    return findPlacementById(insertResult.insertId);
  } catch (error) {
    try {
      await connection.rollback();
    } catch {
      /* ignore */
    }
    throw error;
  } finally {
    connection.release();
  }
}

// ---------------------------------------------------------------------------
// Existing requests, offers, and placements
// ---------------------------------------------------------------------------

async function findRequestById(id) {
  const [rows] = await pool.execute(
    `
      SELECT fr.*, a.name AS animal_name, a.species AS animal_species,
             a.status AS animal_status, a.handling_notes AS animal_handling_notes
      FROM foster_requests fr
      INNER JOIN animals a ON a.id = fr.animal_id
      WHERE fr.id = ?
      LIMIT 1
    `,
    [id]
  );
  return mapRequest(rows[0]);
}

async function createRequest({
  animalId,
  createdBy,
  urgency = 'planned',
  neededFrom,
  expectedDurationDays = null,
  requirements = null,
  description = null,
} = {}) {
  const animalIdNum = Number(animalId);
  if (!Number.isFinite(animalIdNum) || animalIdNum <= 0) {
    throw fail(400, 'animal_id is required');
  }
  if (!createdBy) {
    throw fail(400, 'created_by is required');
  }
  if (!neededFrom) {
    throw fail(400, 'needed_from is required');
  }
  const [activePlacement] = await pool.execute(
    `SELECT id FROM foster_placements WHERE animal_id = ? AND status = 'active' LIMIT 1`,
    [animalIdNum]
  );
  if (activePlacement.length) {
    throw fail(409, 'This animal already has an active foster placement');
  }

  const urg = URGENCIES.has(urgency) ? urgency : 'planned';
  const duration =
    expectedDurationDays == null || expectedDurationDays === ''
      ? null
      : Number(expectedDurationDays);
  if (duration != null && (!Number.isFinite(duration) || duration < 0)) {
    throw fail(400, 'expected_duration_days must be a non-negative number');
  }

  const [result] = await pool.execute(
    `
      INSERT INTO foster_requests
        (animal_id, created_by, urgency, needed_from, expected_duration_days,
         requirements_json, description, status)
      VALUES (?, ?, ?, ?, ?, ?, ?, 'open')
    `,
    [
      animalIdNum,
      createdBy,
      urg,
      neededFrom,
      duration,
      stringifyRequirements(requirements),
      description || null,
    ]
  );
  return findRequestById(result.insertId);
}

async function listRequests({ status = null } = {}) {
  const where = [];
  const params = [];
  if (status && REQUEST_STATUSES.has(status)) {
    where.push('fr.status = ?');
    params.push(status);
  }
  const [rows] = await pool.execute(
    `
      SELECT fr.*, a.name AS animal_name, a.species AS animal_species,
             a.status AS animal_status,
             (SELECT COUNT(*)::int FROM foster_offers fo
              WHERE fo.request_id = fr.id AND fo.status = 'pending') AS pending_offers
      FROM foster_requests fr
      INNER JOIN animals a ON a.id = fr.animal_id
      ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
      ORDER BY
        CASE fr.urgency WHEN 'urgent' THEN 0 ELSE 1 END,
        fr.needed_from ASC,
        fr.id DESC
    `,
    params
  );
  return rows.map(mapRequest);
}

async function updateRequest(id, data = {}) {
  const assignments = [];
  const values = [];

  if (typeof data.urgency !== 'undefined') {
    if (!URGENCIES.has(data.urgency)) {
      throw fail(400, 'Invalid urgency');
    }
    assignments.push('urgency = ?');
    values.push(data.urgency);
  }
  if (typeof data.needed_from !== 'undefined') {
    if (!data.needed_from) {
      throw fail(400, 'needed_from is required');
    }
    assignments.push('needed_from = ?');
    values.push(data.needed_from);
  }
  if (typeof data.expected_duration_days !== 'undefined') {
    const duration =
      data.expected_duration_days == null || data.expected_duration_days === ''
        ? null
        : Number(data.expected_duration_days);
    if (duration != null && (!Number.isFinite(duration) || duration < 0)) {
      throw fail(400, 'expected_duration_days must be a non-negative number');
    }
    assignments.push('expected_duration_days = ?');
    values.push(duration);
  }
  if (typeof data.requirements !== 'undefined' || typeof data.requirements_json !== 'undefined') {
    assignments.push('requirements_json = ?');
    values.push(
      stringifyRequirements(
        typeof data.requirements !== 'undefined' ? data.requirements : data.requirements_json
      )
    );
  }
  if (typeof data.description !== 'undefined') {
    assignments.push('description = ?');
    values.push(data.description || null);
  }
  if (typeof data.status !== 'undefined') {
    if (!REQUEST_STATUSES.has(data.status)) {
      throw fail(400, 'Invalid status');
    }
    assignments.push('status = ?');
    values.push(data.status);
  }

  if (!assignments.length) {
    throw fail(400, 'No request fields provided for update');
  }

  values.push(id);
  const [result] = await pool.execute(
    `UPDATE foster_requests SET ${assignments.join(', ')} WHERE id = ?`,
    values
  );
  if (!result.affectedRows) return null;
  return findRequestById(id);
}

async function cancelRequest(id) {
  return updateRequest(id, { status: 'cancelled' });
}

async function resolveProfileForMatching(userId) {
  const shelterId = currentShelterId();
  if (shelterId) {
    const home = await findHomeByUserId(userId, { includeStaffNotes: false });
    if (home) {
      return {
        ...home,
        foster_approved: home.status === 'approved' ? 1 : 0,
      };
    }
  }
  const VolunteerProfile = require('./VolunteerProfile');
  return VolunteerProfile.findByUserId(userId);
}

async function listOpenMatchingForUser(userId) {
  const profile = await resolveProfileForMatching(userId);
  if (!profile || Number(profile.foster_approved) !== 1) {
    return [];
  }

  const [rows] = await pool.execute(
    `
      SELECT fr.*, a.name AS animal_name, a.species AS animal_species,
             a.status AS animal_status,
             fo.id AS my_offer_id, fo.status AS my_offer_status
      FROM foster_requests fr
      INNER JOIN animals a ON a.id = fr.animal_id
      LEFT JOIN foster_offers fo
        ON fo.request_id = fr.id AND fo.user_id = ?
      WHERE fr.status = 'open'
      ORDER BY
        CASE fr.urgency WHEN 'urgent' THEN 0 ELSE 1 END,
        fr.needed_from ASC,
        fr.id DESC
    `,
    [userId]
  );

  return rows
    .map(mapRequest)
    .filter((req) => {
      const reqs = {
        ...parseRequirements(req.requirements_json || req.requirements),
      };
      if (req.animal_species && !reqs.species) {
        reqs.species = req.animal_species;
      }
      return matchRequestToProfile(reqs, profile);
    })
    .map((req) => {
      const { my_offer_id, my_offer_status, ...rest } = req;
      return {
        ...rest,
        my_offer:
          my_offer_id != null
            ? { id: Number(my_offer_id), status: my_offer_status }
            : null,
      };
    });
}

async function listMatchingVolunteerIds(request, now = new Date()) {
  const { todayIso } = require('../utils/shelterTime');
  const today = todayIso(now);
  const [rows] = await pool.execute(
    `
      SELECT vp.*
      FROM volunteer_profiles vp
      WHERE vp.foster_approved = 1
    `
  );
  return rows
    .filter((profile) => {
      if (profile.away_until) {
        const away = String(profile.away_until).slice(0, 10);
        if (away >= today) return false;
      }
      return matchRequestToProfile(request.requirements_json || request.requirements, profile);
    })
    .map((profile) => Number(profile.user_id));
}

async function findOfferById(id) {
  const [rows] = await pool.execute(
    `
      SELECT fo.*, u.first_name, u.last_name, u.name, u.email,
             fr.animal_id, fr.status AS request_status, fr.needed_from,
             fr.expected_duration_days, a.name AS animal_name
      FROM foster_offers fo
      INNER JOIN foster_requests fr ON fr.id = fo.request_id
      INNER JOIN animals a ON a.id = fr.animal_id
      INNER JOIN users u ON u.user_id = fo.user_id
      WHERE fo.id = ?
      LIMIT 1
    `,
    [id]
  );
  return mapOffer(rows[0]);
}

async function listOffersForRequest(requestId) {
  const [rows] = await pool.execute(
    `
      SELECT fo.*, u.first_name, u.last_name, u.name, u.email, u.phone,
             vp.home_type, vp.has_garden, vp.garden_secure, vp.has_other_dogs,
             vp.has_other_cats, vp.has_children_under_16, vp.can_medicate,
             vp.max_foster_size, vp.foster_notes, vp.foster_approved
      FROM foster_offers fo
      INNER JOIN users u ON u.user_id = fo.user_id
      LEFT JOIN volunteer_profiles vp ON vp.user_id = fo.user_id
      WHERE fo.request_id = ?
      ORDER BY fo.created_at ASC, fo.id ASC
    `,
    [requestId]
  );
  return rows.map(mapOffer);
}

async function createOffer({ requestId, userId, note = null } = {}) {
  if (!requestId || !userId) {
    throw fail(400, 'request_id and user_id are required');
  }

  const request = await findRequestById(requestId);
  if (!request) {
    throw fail(404, 'Foster request not found');
  }
  if (request.status !== 'open') {
    throw fail(400, 'Foster request is not open');
  }

  const profile = await resolveProfileForMatching(userId);
  const reqs = { ...parseRequirements(request.requirements_json || request.requirements) };
  if (request.animal_species && !reqs.species) {
    reqs.species = request.animal_species;
  }
  if (!matchRequestToProfile(reqs, profile)) {
    throw fail(403, 'You do not match the requirements for this foster request');
  }

  try {
    const [result] = await pool.execute(
      `
        INSERT INTO foster_offers (request_id, user_id, note, status)
        VALUES (?, ?, ?, 'pending')
      `,
      [requestId, userId, note || null]
    );
    return findOfferById(result.insertId);
  } catch (error) {
    if (error.code === '23505' || /unique|duplicate/i.test(error.message || '')) {
      throw fail(409, 'You have already offered on this request');
    }
    throw error;
  }
}

async function confirmOffer(offerId, { startedOn = null, expectedEndOn = null, notes = null } = {}) {
  const cleanStartedOn = startedOn ? normaliseIsoDate(startedOn, 'started_on') : null;
  const cleanExpectedEndOn = expectedEndOn
    ? normaliseIsoDate(expectedEndOn, 'expected_end_on')
    : null;

  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();

    const [offerRows] = await connection.execute(
      `
        SELECT fo.*, fr.animal_id, fr.status AS request_status,
               fr.needed_from, fr.expected_duration_days
        FROM foster_offers fo
        INNER JOIN foster_requests fr ON fr.id = fo.request_id
        WHERE fo.id = ?
        LIMIT 1
        FOR UPDATE
      `,
      [offerId]
    );
    const offer = offerRows[0];
    if (!offer) {
      throw fail(404, 'Offer not found');
    }
    if (offer.status !== 'pending') {
      throw fail(400, 'Offer is not pending');
    }
    if (offer.request_status !== 'open') {
      throw fail(400, 'Foster request is not open');
    }

    const [activeRows] = await connection.execute(
      `SELECT id FROM foster_placements WHERE animal_id = ? AND status = 'active' FOR UPDATE`,
      [offer.animal_id]
    );
    if (activeRows.length) {
      throw fail(409, 'This animal already has an active foster placement');
    }

    const start =
      cleanStartedOn ||
      (offer.needed_from
        ? String(offer.needed_from).slice(0, 10)
        : new Date().toISOString().slice(0, 10));

    let endOn = cleanExpectedEndOn || null;
    if (!endOn && offer.expected_duration_days != null) {
      const startDate = new Date(`${start}T00:00:00Z`);
      startDate.setUTCDate(startDate.getUTCDate() + Number(offer.expected_duration_days));
      endOn = startDate.toISOString().slice(0, 10);
    }
    if (endOn && endOn < start) {
      throw fail(400, 'expected_end_on cannot be before started_on');
    }

    const [placementResult] = await connection.execute(
      `
        INSERT INTO foster_placements
          (animal_id, user_id, request_id, started_on, expected_end_on, status, notes)
        VALUES (?, ?, ?, ?, ?, 'active', ?)
      `,
      [offer.animal_id, offer.user_id, offer.request_id, start, endOn, notes || null]
    );

    await connection.execute(`UPDATE animals SET status = 'foster' WHERE id = ?`, [
      offer.animal_id,
    ]);
    await connection.execute(`UPDATE foster_requests SET status = 'matched' WHERE id = ?`, [
      offer.request_id,
    ]);
    await connection.execute(`UPDATE foster_offers SET status = 'accepted' WHERE id = ?`, [
      offerId,
    ]);
    await connection.execute(
      `
        UPDATE foster_offers
        SET status = 'rejected'
        WHERE request_id = ? AND id <> ? AND status = 'pending'
      `,
      [offer.request_id, offerId]
    );

    await connection.commit();

    const placement = await findPlacementById(placementResult.insertId);
    return {
      placement,
      offer: await findOfferById(offerId),
      request: await findRequestById(offer.request_id),
    };
  } catch (error) {
    try {
      await connection.rollback();
    } catch {
      /* ignore */
    }
    throw error;
  } finally {
    connection.release();
  }
}

async function findPlacementById(id) {
  const [rows] = await pool.execute(
    `
      SELECT fp.*, a.name AS animal_name, a.species AS animal_species,
             a.handling_notes AS animal_handling_notes, a.status AS animal_status,
             u.first_name, u.last_name, u.name, u.email, u.phone
      FROM foster_placements fp
      INNER JOIN animals a ON a.id = fp.animal_id
      INNER JOIN users u ON u.user_id = fp.user_id
      WHERE fp.id = ?
      LIMIT 1
    `,
    [id]
  );
  return mapPlacement(rows[0]);
}

async function listPlacements({ status = 'active' } = {}) {
  const where = [];
  const params = [];
  if (status && status !== 'all' && PLACEMENT_STATUSES.has(status)) {
    where.push('fp.status = ?');
    params.push(status);
  }
  const [rows] = await pool.execute(
    `
      SELECT fp.*, a.name AS animal_name, a.species AS animal_species,
             a.handling_notes AS animal_handling_notes, a.status AS animal_status,
             u.first_name, u.last_name, u.name, u.email, u.phone
      FROM foster_placements fp
      INNER JOIN animals a ON a.id = fp.animal_id
      INNER JOIN users u ON u.user_id = fp.user_id
      ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
      ORDER BY
        CASE fp.status WHEN 'active' THEN 0 ELSE 1 END,
        fp.started_on DESC,
        fp.id DESC
    `,
    params
  );
  return rows.map((row) => {
    const placement = mapPlacement(row);
    placement.days_elapsed = computePlacementDays(placement);
    return placement;
  });
}

async function listActivePlacements() {
  return listPlacements({ status: 'active' });
}

async function listPlacementsForUser(userId, { activeOnly = false } = {}) {
  const where = ['fp.user_id = ?'];
  const params = [userId];
  if (activeOnly) {
    where.push(`fp.status = 'active'`);
  }
  const [rows] = await pool.execute(
    `
      SELECT fp.*, a.name AS animal_name, a.species AS animal_species,
             a.handling_notes AS animal_handling_notes, a.status AS animal_status
      FROM foster_placements fp
      INNER JOIN animals a ON a.id = fp.animal_id
      WHERE ${where.join(' AND ')}
      ORDER BY
        CASE fp.status WHEN 'active' THEN 0 ELSE 1 END,
        fp.started_on DESC,
        fp.id DESC
    `,
    params
  );
  return rows.map(mapPlacement);
}

async function findActivePlacementForUserAnimal(userId, animalId) {
  const [rows] = await pool.execute(
    `
      SELECT fp.*
      FROM foster_placements fp
      WHERE fp.user_id = ? AND fp.animal_id = ? AND fp.status = 'active'
      LIMIT 1
    `,
    [userId, animalId]
  );
  return mapPlacement(rows[0]);
}

async function endPlacement(
  id,
  { endedOn = null, status = 'ended', notes = null, animalStatus = 'available' } = {}
) {
  const Animal = require('./Animal');
  if (!PLACEMENT_STATUSES.has(status) || status === 'active') {
    throw fail(400, 'status must be ended or returned_early');
  }
  if (!Animal.STATUSES.has(animalStatus)) {
    throw fail(400, 'Invalid animal status');
  }
  const explicitEndDate = endedOn ? normaliseIsoDate(endedOn, 'ended_on') : null;
  const cleanNotes = normaliseOptionalText(notes, 'notes', NOTES_MAX);

  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();

    const [rows] = await connection.execute(
      `SELECT * FROM foster_placements WHERE id = ? LIMIT 1 FOR UPDATE`,
      [id]
    );
    const placement = rows[0];
    if (!placement) {
      throw fail(404, 'Placement not found');
    }
    if (placement.status !== 'active') {
      throw fail(400, 'Placement is not active');
    }

    const endDate = explicitEndDate || new Date().toISOString().slice(0, 10);
    if (placement.started_on) {
      const startedIso = String(placement.started_on).slice(0, 10);
      if (endDate < startedIso) {
        throw fail(400, 'ended_on cannot be before started_on');
      }
    }

    await connection.execute(
      `
        UPDATE foster_placements
        SET ended_on = ?, status = ?, notes = COALESCE(?, notes)
        WHERE id = ?
      `,
      [endDate, status, cleanNotes, id]
    );
    await connection.execute(`UPDATE animals SET status = ? WHERE id = ?`, [
      animalStatus,
      placement.animal_id,
    ]);

    await connection.commit();
    return findPlacementById(id);
  } catch (error) {
    try {
      await connection.rollback();
    } catch {
      /* ignore */
    }
    throw error;
  } finally {
    connection.release();
  }
}

module.exports = {
  URGENCIES,
  REQUEST_STATUSES,
  OFFER_STATUSES,
  PLACEMENT_STATUSES,
  HOME_TYPES,
  FOSTER_SIZES,
  ANIMAL_SPECIES,
  HOME_STATUSES,
  REVIEW_STATUSES,
  parseRequirements,
  parseAnimalsCanTake,
  matchRequestToProfile,
  findHomeByUserId,
  upsertHomeOffer,
  withdrawHomeOffer,
  listHomes,
  reviewHome,
  syncApprovalFromProfile,
  createPlacement,
  createRequest,
  findRequestById,
  listRequests,
  updateRequest,
  cancelRequest,
  listOpenMatchingForUser,
  listMatchingVolunteerIds,
  createOffer,
  findOfferById,
  listOffersForRequest,
  confirmOffer,
  findPlacementById,
  listPlacements,
  listActivePlacements,
  listPlacementsForUser,
  findActivePlacementForUserAnimal,
  endPlacement,
};
