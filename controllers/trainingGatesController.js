'use strict';

/**
 * Training gates page (SL-NEXT-23). Read-only endpoints.
 *   GET /api/training-gates/me                 the signed-in volunteer
 *   GET /api/training-gates/volunteers/:userId staff: one volunteer
 *   GET /api/training-gates/blocked            staff: who is blocked from which shifts
 * Nothing here changes a gate. Clearing still happens where it always has:
 * staff award qualifications, record checks and tick the induction checklist.
 */

const TrainingGates = require('../models/TrainingGates');

function sendError(res, error, where) {
  if (error.status === 403) return res.status(403).json({ error: error.message });
  console.error(`[TrainingGates] ${where} error:`, error.message);
  return res.status(500).json({ error: 'Internal server error' });
}

async function getMyGates(req, res) {
  try {
    const result = await TrainingGates.getForVolunteer(req.session.userId, { days: req.query?.days });
    if (!result) {
      return res.status(404).json({ error: 'Training gates are shown for volunteer accounts only.' });
    }
    return res.status(200).json(result);
  } catch (error) {
    return sendError(res, error, 'getMyGates');
  }
}

async function getVolunteerGates(req, res) {
  try {
    const result = await TrainingGates.getForVolunteer(Number(req.params.userId), {
      days: req.query?.days,
    });
    if (!result) return res.status(404).json({ error: 'Volunteer not found' });
    return res.status(200).json(result);
  } catch (error) {
    return sendError(res, error, 'getVolunteerGates');
  }
}

async function getBlocked(req, res) {
  try {
    const result = await TrainingGates.getBlockedRoster({ days: req.query?.days });
    return res.status(200).json(result);
  } catch (error) {
    return sendError(res, error, 'getBlocked');
  }
}

module.exports = { getMyGates, getVolunteerGates, getBlocked };
