'use strict';

/**
 * Volunteer feedback check-ins (SL-DAY-28).
 *   GET  /api/volunteer-checkins/me          volunteer: is a check-in due?
 *   POST /api/volunteer-checkins/me          volunteer: send answers
 *   POST /api/volunteer-checkins/me/dismiss  volunteer: not now
 *   GET  /api/volunteer-checkins             staff: responses for this shelter
 *
 * Offered after the 3rd and every 10th completed shift. Optional, in-app only.
 * Staff see responses with volunteer names hidden unless ?show_names=1.
 * No scores or rankings. No email or SMS is sent.
 */

const VolunteerCheckin = require('../models/VolunteerCheckin');
const AuditLog = require('../models/AuditLog');

function sendError(res, error, label) {
  if ([400, 403, 404, 409].includes(error.status)) {
    return res.status(error.status).json({ error: error.message });
  }
  console.error(`[VolunteerCheckin] ${label} error:`, error.message);
  return res.status(500).json({ error: 'Internal server error' });
}

function requireVolunteer(req, res) {
  if (req.session?.role !== 'volunteer') {
    res.status(403).json({ error: 'Check-ins are for volunteers' });
    return false;
  }
  return true;
}

async function getMyCheckin(req, res) {
  if (!requireVolunteer(req, res)) return undefined;
  try {
    const status = await VolunteerCheckin.statusForUser(req.session.userId);
    return res.status(200).json(status);
  } catch (error) {
    return sendError(res, error, 'status');
  }
}

async function submitMyCheckin(req, res) {
  if (!requireVolunteer(req, res)) return undefined;
  try {
    const item = await VolunteerCheckin.submit(req.session.userId, req.body || {});
    return res.status(201).json({ message: 'Thanks. Your shelter team will read this.', item });
  } catch (error) {
    return sendError(res, error, 'submit');
  }
}

async function dismissMyCheckin(req, res) {
  if (!requireVolunteer(req, res)) return undefined;
  try {
    const item = await VolunteerCheckin.dismiss(req.session.userId);
    return res.status(200).json({ message: 'No problem.', item });
  } catch (error) {
    return sendError(res, error, 'dismiss');
  }
}

function wantsNames(query = {}) {
  const v = String(query.show_names || '').toLowerCase();
  return v === '1' || v === 'true';
}

async function listCheckins(req, res) {
  try {
    const showNames = wantsNames(req.query);
    const items = await VolunteerCheckin.listForShelter({
      showNames,
      limit: req.query?.limit,
    });
    if (showNames) {
      // Showing names is a deliberate choice; leave a trail of who looked.
      try {
        await AuditLog.create({
          userId: req.session?.userId || null,
          action: 'volunteer_checkin.show_names',
          entityType: 'volunteer_checkin',
          detail: { count: items.length },
        });
      } catch (auditError) {
        console.error('[VolunteerCheckin] audit error:', auditError.message);
      }
    }
    return res.status(200).json({
      items,
      total: items.length,
      names_shown: showNames,
      options: VolunteerCheckin.HOW_OPTIONS,
    });
  } catch (error) {
    return sendError(res, error, 'list');
  }
}

module.exports = {
  getMyCheckin,
  submitMyCheckin,
  dismissMyCheckin,
  listCheckins,
};
