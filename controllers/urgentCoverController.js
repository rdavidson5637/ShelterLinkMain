'use strict';

/**
 * Urgent-cover card endpoints (SL-NEXT-14).
 *
 * Reuses existing opportunities, opportunity_qualifications,
 * volunteer_qualifications, applications, and utils/notify (email + push; SMS
 * disabled).
 *
 * Targeting invariant:
 * - Every urgent-cover card MUST require at least one shelter qualification.
 * - Never broadcasts urgent cover to all volunteers.
 * - Only volunteers who hold every required qualification (non-expired) and
 *   have not already applied see the card, and it disappears automatically once
 *   the shift is filled (spots_filled >= max_volunteers).
 */

const { pool } = require('../config/database');
const Opportunity = require('../models/Opportunity');
const Application = require('../models/Application');
const Qualification = require('../models/Qualification');
const Animal = require('../models/Animal');
const VolunteerProfile = require('../models/VolunteerProfile');
const AdminMessage = require('../models/AdminMessage');
const { isStaffOrAdmin } = require('../middleware/auth');
const { notifyUrgentCover } = require('../utils/notify');
const { isEmailConfigured } = require('../utils/emailConfig');
const pushService = require('../utils/pushService');
const { excludeTestOpportunities } = require('../utils/testOpportunityGuard');
const { firstClosedDay, markClosedShifts } = require('./closureController');
const { formatDay } = require('../utils/closureDates');
const { stripAdminFields } = require('./opportunityController');
const {
  isActiveUrgentCoverCard,
  isVolunteerQualifiedForCard,
  formatUrgentCoverCard,
} = require('../utils/urgentCover');

/** Undo a dedupe claim when the post it guarded did not go through. */
async function releaseJobClaim(jobName, runKey) {
  try {
    await pool.execute(`DELETE FROM job_runs WHERE job_name = ? AND run_key = ?`, [jobName, runKey]);
  } catch (error) {
    console.error('[UrgentCover] could not release claim:', error.message);
  }
}

function parsePositiveInt(value) {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  if (!Number.isInteger(n) || n <= 0) return null;
  return n;
}

function parseQualificationIds(bodyOrQuery = {}) {
  const raw = [];
  const multi = bodyOrQuery.qualification_ids ?? bodyOrQuery.qualificationIds;
  const single = bodyOrQuery.qualification_id ?? bodyOrQuery.qualificationId;

  if (Array.isArray(multi)) {
    raw.push(...multi);
  } else if (typeof multi === 'string' && multi.trim()) {
    raw.push(...multi.split(','));
  } else if (typeof multi === 'number') {
    raw.push(multi);
  }

  if (single !== undefined && single !== null && single !== '') {
    raw.push(single);
  }

  const unique = [];
  const seen = new Set();
  for (const item of raw) {
    const val = typeof item === 'object' && item !== null ? item.id ?? item.qualification_id : item;
    const id = parsePositiveInt(String(val ?? '').trim());
    if (id && !seen.has(id)) {
      seen.add(id);
      unique.push(id);
    }
  }
  return unique;
}

function toDateOnly(value) {
  if (!value) return null;
  return String(value).slice(0, 10);
}

async function attachCardRelations(opportunities) {
  if (!opportunities.length) return [];
  const withQuals = await Qualification.attachRequiredQualifications(opportunities);
  const withAnimals = await Animal.attachAnimals(withQuals);
  return markClosedShifts(withAnimals);
}

function compareCardsSoonest(a, b) {
  const aStart = String(a.start_date || '');
  const bStart = String(b.start_date || '');
  if (aStart !== bStart) return aStart.localeCompare(bStart);
  return Number(a.opportunity_id) - Number(b.opportunity_id);
}

/**
 * GET /api/opportunities/urgent-cover
 *
 * - Staff/admin: all active qualification-targeted urgent-cover cards in this shelter.
 * - Volunteer: ONLY active urgent-cover cards for which the signed-in volunteer
 *   is approved, holds every required qualification (non-expired), and has not
 *   already applied. Disappears automatically once filled.
 */
async function listUrgentCoverCards(req, res) {
  try {
    const now = new Date();
    const staff = isStaffOrAdmin(req);

    if (!staff) {
      const profile = await VolunteerProfile.findByUserId(req.session.userId);
      if (!profile || !profile.approved) {
        return res.status(200).json({ cards: [], total: 0 });
      }
    }

    let opportunities = await Opportunity.findAll({ status: 'open' });
    if (!staff) {
      opportunities = excludeTestOpportunities(opportunities);
    }

    const urgentCandidates = opportunities.filter((o) => Boolean(Number(o.is_urgent)));
    if (!urgentCandidates.length) {
      return res.status(200).json({ cards: [], total: 0 });
    }

    const enriched = await attachCardRelations(urgentCandidates);

    if (staff) {
      const cards = enriched
        .filter((opp) => isActiveUrgentCoverCard(opp, now))
        .map((opp) => formatUrgentCoverCard(opp, now))
        .sort(compareCardsSoonest);
      return res.status(200).json({ cards, total: cards.length });
    }

    const [heldQualifications, myApplications] = await Promise.all([
      Qualification.findByUserId(req.session.userId),
      Application.findByUserId(req.session.userId),
    ]);

    const appliedOpportunityIds = new Set(
      (Array.isArray(myApplications) ? myApplications : [])
        .map((app) => Number(app.opportunity_id))
        .filter((id) => Number.isFinite(id) && id > 0)
    );

    const cards = enriched
      .filter((opp) =>
        isVolunteerQualifiedForCard(opp, heldQualifications, {
          now,
          appliedOpportunityIds,
        })
      )
      .map((opp) => formatUrgentCoverCard(stripAdminFields(opp, false), now))
      .sort(compareCardsSoonest);

    return res.status(200).json({ cards, total: cards.length });
  } catch (error) {
    console.error('[UrgentCover] listUrgentCoverCards error:', error.message);
    if (error.status === 404) return res.status(404).json({ error: 'Not found' });
    return res.status(500).json({ error: 'Internal server error' });
  }
}

/**
 * GET /api/opportunities/urgent-cover/audience
 * Staff-only preview of how many approved, qualified volunteers in this shelter
 * match the chosen required qualification(s) (never returns volunteer PII).
 */
async function previewUrgentCoverAudience(req, res) {
  try {
    if (!isStaffOrAdmin(req)) {
      return res.status(403).json({ error: 'Forbidden' });
    }

    const qualIds = parseQualificationIds(req.query || {});
    if (!qualIds.length) {
      return res.status(400).json({
        error: 'Select at least one required qualification.',
      });
    }

    const shelterQuals = await Qualification.findAll();
    const byId = new Map(shelterQuals.map((q) => [Number(q.id), q]));
    const matchedQuals = [];
    for (const id of qualIds) {
      const found = byId.get(id);
      if (!found) {
        return res.status(400).json({
          error: 'One or more selected qualifications were not found for this shelter.',
        });
      }
      matchedQuals.push({ id: found.id, name: found.name });
    }

    const opportunityId = parsePositiveInt(req.query?.opportunity_id);
    if (req.query?.opportunity_id && !opportunityId) {
      return res.status(400).json({ error: 'Invalid opportunity_id' });
    }
    if (opportunityId) {
      const opp = await Opportunity.findById(opportunityId);
      if (!opp) {
        return res.status(404).json({ error: 'Opportunity not found' });
      }
    }

    const placeholders = qualIds.map(() => '?').join(', ');
    const params = [...qualIds, qualIds.length];
    let excludeAppliedSql = '';
    if (opportunityId) {
      excludeAppliedSql = `
        AND NOT EXISTS (
          SELECT 1 FROM applications a
          WHERE a.user_id = u.user_id
            AND a.opportunity_id = ?
        )
      `;
      params.push(opportunityId);
    }

    const sql = `
      SELECT COUNT(DISTINCT u.user_id) AS qualified_count
      FROM users u
      INNER JOIN volunteer_profiles vp ON vp.user_id = u.user_id
      WHERE u.role = 'volunteer'
        AND COALESCE(vp.approved, 0) = 1
        AND (vp.away_until IS NULL OR vp.away_until < CURRENT_DATE)
        AND (
          SELECT COUNT(DISTINCT vq.qualification_id)
          FROM volunteer_qualifications vq
          WHERE vq.user_id = u.user_id
            AND vq.qualification_id IN (${placeholders})
            AND (vq.expires_at IS NULL OR vq.expires_at >= CURRENT_DATE)
        ) = ?
        ${excludeAppliedSql}
    `;
    const [rows] = await pool.execute(sql, params);
    const count = Number(rows[0]?.qualified_count || 0);

    return res.status(200).json({
      count,
      qualifications: matchedQuals,
      targeting: 'qualification_only',
      // False when neither email nor push is set up, so nobody would be alerted.
      alerts_on: isEmailConfigured() || pushService.isConfigured(),
    });
  } catch (error) {
    console.error('[UrgentCover] previewUrgentCoverAudience error:', error.message);
    if (error.status === 404) return res.status(404).json({ error: 'Not found' });
    return res.status(500).json({ error: 'Internal server error' });
  }
}

/**
 * POST /api/opportunities/urgent-cover
 *
 * Manager posts an urgent-cover card naming job, time, number needed, and
 * required qualification(s) — either for an existing open upcoming shift
 * (opportunity_id) or as a new shift created on the spot.
 *
 * Always targets qualified volunteers ONLY (never broadcasts to all volunteers).
 * Sends email + push via utils/notify (SMS stays disabled).
 */
async function postUrgentCoverCard(req, res) {
  try {
    if (!isStaffOrAdmin(req)) {
      return res.status(403).json({ error: 'Forbidden' });
    }

    const body = req.body || {};
    const placesNeeded = parsePositiveInt(body.places_needed);
    if (!placesNeeded || placesNeeded > 100) {
      return res.status(400).json({
        error: 'Number of volunteers needed must be between 1 and 100.',
      });
    }

    const qualIds = parseQualificationIds(body);
    if (!qualIds.length) {
      return res.status(400).json({
        error:
          'Select at least one required qualification. Urgent cover goes to qualified volunteers only.',
      });
    }

    const shelterQuals = await Qualification.findAll();
    const byId = new Map(shelterQuals.map((q) => [Number(q.id), q]));
    for (const id of qualIds) {
      if (!byId.has(id)) {
        return res.status(400).json({
          error: 'One or more selected qualifications were not found for this shelter.',
        });
      }
    }

    const existingId = parsePositiveInt(body.opportunity_id);
    if (body.opportunity_id != null && body.opportunity_id !== '' && !existingId) {
      return res.status(400).json({ error: 'Invalid opportunity_id' });
    }

    const { claimJobRun } = require('../utils/jobLog');
    const dayKey = new Date().toISOString().slice(0, 10);
    let targetOpp = null;
    let createdNew = false;
    let changes = null;

    if (existingId) {
      const existing = await Opportunity.findById(existingId);
      if (!existing) {
        return res.status(404).json({ error: 'Opportunity not found' });
      }
      if (existing.status !== 'open') {
        return res.status(400).json({ error: 'Only open shifts can be posted for urgent cover.' });
      }
      if (!Opportunity.isUpcoming(existing)) {
        return res.status(400).json({ error: 'Only upcoming shifts can be posted for urgent cover.' });
      }
      if (!Opportunity.canReflagUrgent(existing)) {
        return res.status(429).json({
          error: 'Urgent cover was already posted for this shift in the last 24 hours.',
        });
      }

      // Work out and validate every change BEFORE claiming today's dedupe key,
      // so a rejected request never burns the one post allowed per day.
      const edits = {};
      for (const field of ['title', 'location', 'start_date', 'end_date']) {
        if (typeof body[field] === 'string' && body[field].trim()) {
          edits[field] = body[field].trim();
        }
      }
      const effectiveStart = edits.start_date || existing.start_date;
      const effectiveEnd = edits.end_date || existing.end_date;
      for (const field of ['start_date', 'end_date']) {
        if (edits[field] && Number.isNaN(new Date(edits[field]).getTime())) {
          return res.status(400).json({ error: 'Start and end times must be valid dates.' });
        }
      }
      if (effectiveStart && effectiveEnd && new Date(effectiveStart) > new Date(effectiveEnd)) {
        return res.status(400).json({ error: 'End time must be on or after start time.' });
      }
      if (
        (edits.start_date || edits.end_date) &&
        !Opportunity.isUpcoming({ start_date: effectiveStart, end_date: effectiveEnd })
      ) {
        return res.status(400).json({ error: 'Urgent cover shifts must be upcoming.' });
      }

      const startDay = toDateOnly(effectiveStart);
      if (startDay) {
        const closedHit = await firstClosedDay([startDay]);
        if (closedHit) {
          return res.status(409).json({
            error: closedHit.message || `The shelter is closed on ${formatDay(closedHit.day)}.`,
            closed_date: closedHit.day,
          });
        }
      }

      // Never shrink the shift: places already open stay open. Only raise the
      // capacity when the places asked for are not already available.
      const filled = Math.max(0, Number(existing.spots_filled || 0));
      const currentMax = Math.max(0, Number(existing.max_volunteers) || 0);
      const newMax = Math.max(currentMax, filled + placesNeeded);

      const runKey = `opp:${existingId}:${dayKey}`;
      const claimed = await claimJobRun('urgentCoverBroadcast', runKey);
      if (!claimed) {
        return res.status(429).json({
          error: 'Urgent cover was already posted for this shift in the last 24 hours.',
        });
      }

      // Capacity, qualifications and the urgent flag change together or not at all.
      let flagged = false;
      let addedQualIds = [];
      const connection = await pool.getConnection();
      try {
        await connection.beginTransaction();

        const setParts = ['max_volunteers = ?'];
        const setValues = [newMax];
        for (const field of ['title', 'location', 'start_date', 'end_date']) {
          if (edits[field] !== undefined) {
            setParts.push(`${field} = ?`);
            setValues.push(edits[field]);
          }
        }
        await connection.execute(
          `UPDATE opportunities SET ${setParts.join(', ')} WHERE opportunity_id = ?`,
          [...setValues, existingId]
        );

        // Add the chosen qualifications to the shift without removing any it
        // already requires, so posting urgent cover can only tighten who may
        // book it, never silently loosen it.
        const [beforeRows] = await connection.execute(
          `SELECT qualification_id FROM opportunity_qualifications WHERE opportunity_id = ?`,
          [existingId]
        );
        const before = new Set((beforeRows || []).map((r) => Number(r.qualification_id)));
        addedQualIds = qualIds.filter((id) => !before.has(id));
        const placeholders = qualIds.map(() => '(?, ?)').join(', ');
        await connection.execute(
          `INSERT INTO opportunity_qualifications (opportunity_id, qualification_id) VALUES ${placeholders} ON CONFLICT (opportunity_id, qualification_id) DO NOTHING`,
          qualIds.flatMap((qid) => [existingId, qid])
        );

        const stamp = new Date().toISOString().slice(0, 19).replace('T', ' ');
        const [flagResult] = await connection.execute(
          `UPDATE opportunities SET is_urgent = 1, urgent_flagged_at = ? WHERE opportunity_id = ? AND (urgent_flagged_at IS NULL OR urgent_flagged_at <= (?::timestamp - interval '24 hours'))`,
          [stamp, existingId, stamp]
        );
        flagged = Boolean(flagResult && flagResult.affectedRows);
        if (!flagged) {
          await connection.rollback();
        } else {
          await connection.commit();
        }
      } catch (txError) {
        try { await connection.rollback(); } catch { /* already aborted */ }
        await releaseJobClaim('urgentCoverBroadcast', runKey);
        throw txError;
      } finally {
        connection.release();
      }

      if (!flagged) {
        return res.status(429).json({
          error: 'Urgent cover was already posted for this shift in the last 24 hours.',
        });
      }
      targetOpp = await Opportunity.findById(existingId);
      if (!targetOpp) {
        return res.status(404).json({ error: 'Opportunity not found' });
      }
      changes = {
        max_volunteers: { from: currentMax, to: newMax },
        added_qualification_ids: addedQualIds,
        edited_fields: Object.keys(edits),
      };
    } else {
      const title = String(body.title || '').trim();
      const startDate = String(body.start_date || '').trim();
      const endDate = String(body.end_date || '').trim();
      const location = String(body.location || '').trim() || title;
      const description =
        String(body.description || '').trim() || `Urgent cover needed for ${title}.`;

      if (!title || !startDate || !endDate) {
        return res.status(400).json({
          error: 'Job title, start time, and end time are required.',
        });
      }
      const parsedStart = new Date(startDate);
      const parsedEnd = new Date(endDate);
      if (Number.isNaN(parsedStart.getTime()) || Number.isNaN(parsedEnd.getTime())) {
        return res.status(400).json({ error: 'Start and end times must be valid dates.' });
      }
      if (parsedStart > parsedEnd) {
        return res.status(400).json({ error: 'End time must be on or after start time.' });
      }
      if (!Opportunity.isUpcoming({ start_date: startDate, end_date: endDate })) {
        return res.status(400).json({ error: 'Urgent cover shifts must be upcoming.' });
      }

      const closedHit = await firstClosedDay([toDateOnly(startDate)]);
      if (closedHit) {
        return res.status(409).json({
          error: closedHit.message || `The shelter is closed on ${formatDay(closedHit.day)}.`,
          closed_date: closedHit.day,
        });
      }

      const created = await Opportunity.create({
        title,
        description,
        location,
        start_date: startDate,
        end_date: endDate,
        max_volunteers: placesNeeded,
        status: 'open',
        created_by: req.session.userId,
        recurrence_rule: 'none',
        recurrence_until: null,
        parent_opportunity_id: null,
      });
      const newId = created.opportunity_id || created.id;
      await Qualification.setRequiredForOpportunity(newId, qualIds);
      await claimJobRun('urgentCoverBroadcast', `opp:${newId}:${dayKey}`);
      targetOpp = (await Opportunity.flagUrgentIfAllowed(newId)) || created;
      createdNew = true;
    }

    const oppId = Number(targetOpp.opportunity_id || targetOpp.id);
    const [enriched] = await attachCardRelations([targetOpp]);

    // Defence in depth: never resolve or notify recipients unless at least one
    // required qualification is attached to the shift.
    const attachedQuals = Array.isArray(enriched.required_qualifications)
      ? enriched.required_qualifications
      : [];
    if (!attachedQuals.length) {
      return res.status(400).json({
        error: 'Urgent cover requires at least one qualification.',
      });
    }

    const card = formatUrgentCoverCard(enriched);
    const recipients = await Opportunity.resolveUrgentCoverRecipients(oppId, { limit: 200 });
    const whenLabel = String(enriched.start_date || '').slice(0, 10);
    const subject = `Urgent cover: ${card.summary_line || enriched.title || 'shift'}`;

    const delivery = await notifyUrgentCover({
      recipients,
      opportunity: {
        id: oppId,
        title: enriched.title,
        location: enriched.location,
        placesNeeded: card.places_needed,
        qualificationNames: card.qualification_names,
        summaryLine: card.summary_line,
        url: '/pages/volunteer/dashboard.html#urgentCoverSection',
      },
      subject,
      whenLabel,
    });

    const { sent, failed } = delivery.email;
    await AdminMessage.createMessageLog({
      adminId: req.session.userId,
      subject,
      body: card.summary_line || `Urgent cover for opportunity ${oppId}`,
      filter: {
        type: 'urgent_cover',
        targeting: 'qualification_only',
        opportunityId: oppId,
        qualificationIds: qualIds,
      },
      recipientCount: sent,
    });

    return res.status(createdNew ? 201 : 200).json({
      card,
      opportunity: enriched,
      targeting: {
        mode: 'qualification_only',
        qualification_ids: qualIds,
        qualification_names: card.qualification_names,
      },
      recipients: recipients.length,
      sent,
      failed,
      changes,
      push: delivery.push,
      skippedQuiet: delivery.skippedQuiet || 0,
      skippedPref: delivery.skippedPref || 0,
    });
  } catch (error) {
    console.error('[UrgentCover] postUrgentCoverCard error:', error.message);
    if (error.status === 404) return res.status(404).json({ error: 'Not found' });
    return res.status(500).json({ error: 'Internal server error' });
  }
}

module.exports = {
  listUrgentCoverCards,
  previewUrgentCoverAudience,
  postUrgentCoverCard,
};
