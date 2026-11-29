'use strict';

const Foster = require('../models/Foster');
const Animal = require('../models/Animal');
const VolunteerProfile = require('../models/VolunteerProfile');
const { isStaffOrAdmin } = require('../middleware/auth');
const { recordAudit } = require('../middleware/auditLog');
const {
  sendFosterPlacementConfirmation,
  sendFosterHomeReviewed,
} = require('../utils/emailService');
const pushService = require('../utils/pushService');
const { buildFosterPayload } = require('../utils/pushPayloads');

function ensureAuth(req, res) {
  if (!req.session?.userId) {
    res.status(401).json({ error: 'Unauthorized' });
    return false;
  }
  return true;
}

function ensureStaff(req, res) {
  if (!ensureAuth(req, res)) return false;
  if (!isStaffOrAdmin(req)) {
    res.status(403).json({ error: 'Forbidden' });
    return false;
  }
  return true;
}

function emergencyPhone() {
  return process.env.SHELTER_EMERGENCY_PHONE || null;
}

async function safeRecordAudit(req, res, payload) {
  try {
    await recordAudit(req, payload);
    if (res && res.locals) {
      res.locals.auditWritten = true;
    }
  } catch (err) {
    console.error('[Foster] audit error:', err.message);
  }
}

// ---------------------------------------------------------------------------
// Volunteer self-service: own foster home offer (SL-DAY-25)
// ---------------------------------------------------------------------------

async function getMyFosterHome(req, res) {
  try {
    if (!ensureAuth(req, res)) return;
    const home = await Foster.findHomeByUserId(req.session.userId, {
      includeStaffNotes: false,
    });
    return res.status(200).json({
      home: home || null,
      emergency_phone: emergencyPhone(),
    });
  } catch (error) {
    if ([400, 403, 404].includes(error.status)) {
      return res.status(error.status).json({ error: error.message });
    }
    console.error('[Foster] getMyFosterHome error:', error.message);
    return res.status(500).json({ error: 'Internal server error' });
  }
}

async function saveMyFosterHome(req, res) {
  try {
    if (!ensureAuth(req, res)) return;
    const home = await Foster.upsertHomeOffer(req.session.userId, req.body || {});
    await safeRecordAudit(req, res, {
      action: 'foster.home.offer',
      entityType: 'foster_home',
      entityId: home?.id || req.session.userId,
      detail: {
        home_type: home?.home_type,
        animals_can_take: home?.animals_can_take,
        status: home?.status,
      },
    });
    return res.status(200).json({
      message: 'Foster home details saved.',
      home,
    });
  } catch (error) {
    if ([400, 403, 404].includes(error.status)) {
      return res.status(error.status).json({ error: error.message });
    }
    console.error('[Foster] saveMyFosterHome error:', error.message);
    return res.status(500).json({ error: 'Internal server error' });
  }
}

async function withdrawMyFosterHome(req, res) {
  try {
    if (!ensureAuth(req, res)) return;
    const home = await Foster.withdrawHomeOffer(req.session.userId);
    if (!home) {
      return res.status(404).json({ error: 'Foster home offer not found' });
    }
    await safeRecordAudit(req, res, {
      action: 'foster.home.withdraw',
      entityType: 'foster_home',
      entityId: home.id,
      detail: { status: home.status },
    });
    return res.status(200).json({
      message: 'Foster home offer withdrawn.',
      home,
    });
  } catch (error) {
    if ([400, 403, 404].includes(error.status)) {
      return res.status(error.status).json({ error: error.message });
    }
    console.error('[Foster] withdrawMyFosterHome error:', error.message);
    return res.status(500).json({ error: 'Internal server error' });
  }
}

// ---------------------------------------------------------------------------
// Staff review & per-shelter approval of foster homes (SL-DAY-25)
// ---------------------------------------------------------------------------

async function listFosterHomes(req, res) {
  try {
    if (!ensureStaff(req, res)) return;
    const rawStatus = req.query?.status ? String(req.query.status).trim().toLowerCase() : null;
    const status = rawStatus && rawStatus !== 'all' ? rawStatus : null;
    if (status && !Foster.HOME_STATUSES.has(status)) {
      return res.status(400).json({ error: 'Invalid status filter' });
    }
    const homes = await Foster.listHomes({ status });
    return res.status(200).json({ homes });
  } catch (error) {
    if ([400, 403, 404].includes(error.status)) {
      return res.status(error.status).json({ error: error.message });
    }
    console.error('[Foster] listFosterHomes error:', error.message);
    return res.status(500).json({ error: 'Internal server error' });
  }
}

async function getFosterHome(req, res) {
  try {
    if (!ensureStaff(req, res)) return;
    const home = await Foster.findHomeByUserId(req.params.userId, {
      includeStaffNotes: true,
    });
    if (!home) return res.status(404).json({ error: 'Foster home not found' });
    return res.status(200).json({ home });
  } catch (error) {
    if ([400, 403, 404].includes(error.status)) {
      return res.status(error.status).json({ error: error.message });
    }
    console.error('[Foster] getFosterHome error:', error.message);
    return res.status(500).json({ error: 'Internal server error' });
  }
}

async function reviewFosterHome(req, res) {
  try {
    if (!ensureStaff(req, res)) return;
    const body = req.body || {};
    const home = await Foster.reviewHome(req.params.userId, {
      status: body.status,
      reviewerId: req.session.userId,
      reviewNotes: body.review_notes,
    });
    if (!home) return res.status(404).json({ error: 'Foster home not found' });

    await safeRecordAudit(req, res, {
      action: 'foster.home.review',
      entityType: 'foster_home',
      entityId: home.id,
      detail: {
        volunteer_user_id: home.user_id,
        status: home.status,
      },
    });

    if (home.email && (home.status === 'approved' || home.status === 'declined')) {
      try {
        await sendFosterHomeReviewed(home.email, {
          volunteerName: home.first_name || home.name,
          status: home.status,
        });
      } catch (emailError) {
        console.error('[Foster] reviewFosterHome email error:', emailError.message);
      }
    }

    return res.status(200).json({
      message: `Foster home marked ${home.status}.`,
      home,
    });
  } catch (error) {
    if ([400, 403, 404].includes(error.status)) {
      return res.status(error.status).json({ error: error.message });
    }
    console.error('[Foster] reviewFosterHome error:', error.message);
    return res.status(500).json({ error: 'Internal server error' });
  }
}

// ---------------------------------------------------------------------------
// Direct placement recording & listing (SL-DAY-25)
// ---------------------------------------------------------------------------

async function createPlacement(req, res) {
  try {
    if (!ensureStaff(req, res)) return;
    const body = req.body || {};
    const placement = await Foster.createPlacement({
      animalId: body.animal_id,
      userId: body.user_id,
      startedOn: body.started_on,
      expectedEndOn: body.expected_end_on || null,
      endedOn: body.ended_on || null,
      status: body.status || null,
      notes: body.notes || null,
    });

    await safeRecordAudit(req, res, {
      action: 'foster.placement.create',
      entityType: 'foster_placement',
      entityId: placement?.id || null,
      detail: {
        animal_id: placement?.animal_id,
        volunteer_user_id: placement?.user_id,
        started_on: placement?.started_on,
        expected_end_on: placement?.expected_end_on,
        ended_on: placement?.ended_on,
        status: placement?.status,
      },
    });

    if (placement?.status === 'active' && placement?.email) {
      try {
        await sendFosterPlacementConfirmation(placement.email, {
          volunteerName: placement.first_name || placement.name,
          animalName: placement.animal_name,
          startedOn: placement.started_on,
          expectedEndOn: placement.expected_end_on,
          handlingNotes: placement.animal_handling_notes,
          emergencyPhone: emergencyPhone(),
        });
      } catch (emailError) {
        console.error('[Foster] createPlacement email error:', emailError.message);
      }
    }

    return res.status(201).json({
      placement,
      emergency_phone: emergencyPhone(),
    });
  } catch (error) {
    if ([400, 403, 404, 409].includes(error.status)) {
      return res.status(error.status).json({ error: error.message });
    }
    console.error('[Foster] createPlacement error:', error.message);
    return res.status(500).json({ error: 'Internal server error' });
  }
}

// ---------------------------------------------------------------------------
// Requests, offers, and placements
// ---------------------------------------------------------------------------

async function createRequest(req, res) {
  try {
    if (!ensureStaff(req, res)) return;
    const body = req.body || {};
    const animal = await Animal.findById(body.animal_id);
    if (!animal) return res.status(404).json({ error: 'Animal not found' });

    const request = await Foster.createRequest({
      animalId: body.animal_id,
      createdBy: req.session.userId,
      urgency: body.urgency,
      neededFrom: body.needed_from,
      expectedDurationDays: body.expected_duration_days,
      requirements: body.requirements || body.requirements_json,
      description: body.description,
    });
    try {
      const userIds = await Foster.listMatchingVolunteerIds(request);
      await pushService.sendToUsers(
        userIds,
        buildFosterPayload({
          species: request.animal_species,
          needed_from: request.needed_from,
          requestId: request.id,
        }),
        { category: 'fosters' }
      );
    } catch (pushError) {
      console.error('[Foster] push failed:', pushError.message);
    }
    return res.status(201).json(request);
  } catch (error) {
    if ([400, 409].includes(error.status)) {
      return res.status(error.status).json({ error: error.message });
    }
    console.error('[Foster] createRequest error:', error.message);
    if (error.status === 404) return res.status(404).json({ error: 'Not found' });
    return res.status(500).json({ error: 'Internal server error' });
  }
}

async function listRequests(req, res) {
  try {
    if (!ensureStaff(req, res)) return;
    const requests = await Foster.listRequests({ status: req.query.status || null });
    return res.status(200).json(requests);
  } catch (error) {
    console.error('[Foster] listRequests error:', error.message);
    if (error.status === 404) return res.status(404).json({ error: 'Not found' });
    return res.status(500).json({ error: 'Internal server error' });
  }
}

async function getRequest(req, res) {
  try {
    if (!ensureStaff(req, res)) return;
    const request = await Foster.findRequestById(req.params.id);
    if (!request) return res.status(404).json({ error: 'Foster request not found' });
    const offers = await Foster.listOffersForRequest(request.id);
    return res.status(200).json({ ...request, offers });
  } catch (error) {
    console.error('[Foster] getRequest error:', error.message);
    if (error.status === 404) return res.status(404).json({ error: 'Not found' });
    return res.status(500).json({ error: 'Internal server error' });
  }
}

async function updateRequest(req, res) {
  try {
    if (!ensureStaff(req, res)) return;
    const request = await Foster.updateRequest(req.params.id, req.body || {});
    if (!request) return res.status(404).json({ error: 'Foster request not found' });
    return res.status(200).json(request);
  } catch (error) {
    if (error.status === 400) return res.status(400).json({ error: error.message });
    console.error('[Foster] updateRequest error:', error.message);
    if (error.status === 404) return res.status(404).json({ error: 'Not found' });
    return res.status(500).json({ error: 'Internal server error' });
  }
}

async function cancelRequest(req, res) {
  try {
    if (!ensureStaff(req, res)) return;
    const request = await Foster.cancelRequest(req.params.id);
    if (!request) return res.status(404).json({ error: 'Foster request not found' });
    return res.status(200).json(request);
  } catch (error) {
    if (error.status === 400) return res.status(400).json({ error: error.message });
    console.error('[Foster] cancelRequest error:', error.message);
    if (error.status === 404) return res.status(404).json({ error: 'Not found' });
    return res.status(500).json({ error: 'Internal server error' });
  }
}

async function listOffers(req, res) {
  try {
    if (!ensureStaff(req, res)) return;
    const request = await Foster.findRequestById(req.params.id);
    if (!request) return res.status(404).json({ error: 'Foster request not found' });
    const offers = await Foster.listOffersForRequest(request.id);
    return res.status(200).json(offers);
  } catch (error) {
    console.error('[Foster] listOffers error:', error.message);
    if (error.status === 404) return res.status(404).json({ error: 'Not found' });
    return res.status(500).json({ error: 'Internal server error' });
  }
}

async function confirmOffer(req, res) {
  try {
    if (!ensureStaff(req, res)) return;
    const body = req.body || {};
    const result = await Foster.confirmOffer(req.params.offerId, {
      startedOn: body.started_on,
      expectedEndOn: body.expected_end_on,
      notes: body.notes,
    });

    try {
      const placement = result.placement;
      if (placement?.email) {
        await sendFosterPlacementConfirmation(placement.email, {
          volunteerName: placement.first_name || placement.name,
          animalName: placement.animal_name,
          startedOn: placement.started_on,
          expectedEndOn: placement.expected_end_on,
          handlingNotes: placement.animal_handling_notes,
          emergencyPhone: emergencyPhone(),
        });
      }
    } catch (emailError) {
      console.error('[Foster] confirmOffer email error:', emailError.message);
    }

    return res.status(200).json({
      ...result,
      emergency_phone: emergencyPhone(),
    });
  } catch (error) {
    if ([400, 404, 409].includes(error.status)) {
      return res.status(error.status).json({ error: error.message });
    }
    console.error('[Foster] confirmOffer error:', error.message);
    if (error.status === 404) return res.status(404).json({ error: 'Not found' });
    return res.status(500).json({ error: 'Internal server error' });
  }
}

async function listActivePlacements(req, res) {
  try {
    if (!ensureStaff(req, res)) return;
    const query = req.query || {};
    let status = 'active';
    if (query.status) {
      const s = String(query.status).trim().toLowerCase();
      if (s !== 'all' && !Foster.PLACEMENT_STATUSES.has(s)) {
        return res.status(400).json({ error: 'Invalid status filter' });
      }
      status = s;
    } else if (query.active === '0' || query.active === 'false') {
      status = 'all';
    }
    const placements = await Foster.listPlacements({ status });
    return res.status(200).json({
      placements,
      emergency_phone: emergencyPhone(),
    });
  } catch (error) {
    console.error('[Foster] listActivePlacements error:', error.message);
    if (error.status === 404) return res.status(404).json({ error: 'Not found' });
    return res.status(500).json({ error: 'Internal server error' });
  }
}

async function endPlacement(req, res) {
  try {
    if (!ensureStaff(req, res)) return;
    const body = req.body || {};
    const placement = await Foster.endPlacement(req.params.id, {
      endedOn: body.ended_on || null,
      status: body.status || 'ended',
      notes: body.notes,
      animalStatus: body.animal_status || 'available',
    });
    await safeRecordAudit(req, res, {
      action: 'foster.placement.end',
      entityType: 'foster_placement',
      entityId: placement?.id || req.params.id,
      detail: {
        animal_id: placement?.animal_id,
        ended_on: placement?.ended_on,
        status: placement?.status,
        animal_status: body.animal_status || 'available',
      },
    });
    return res.status(200).json(placement);
  } catch (error) {
    if (error.status === 400 || error.status === 404) {
      return res.status(error.status).json({ error: error.message });
    }
    console.error('[Foster] endPlacement error:', error.message);
    if (error.status === 404) return res.status(404).json({ error: 'Not found' });
    return res.status(500).json({ error: 'Internal server error' });
  }
}

async function listMatching(req, res) {
  try {
    if (!ensureAuth(req, res)) return;
    const requests = await Foster.listOpenMatchingForUser(req.session.userId);
    return res.status(200).json({
      requests,
      emergency_phone: emergencyPhone(),
    });
  } catch (error) {
    console.error('[Foster] listMatching error:', error.message);
    if (error.status === 404) return res.status(404).json({ error: 'Not found' });
    return res.status(500).json({ error: 'Internal server error' });
  }
}

async function createOffer(req, res) {
  try {
    if (!ensureAuth(req, res)) return;
    const offer = await Foster.createOffer({
      requestId: Number(req.params.id),
      userId: req.session.userId,
      note: req.body?.note,
    });
    await safeRecordAudit(req, res, {
      action: 'foster.offer.create',
      entityType: 'foster_offer',
      entityId: offer?.id || null,
      detail: { request_id: Number(req.params.id) },
    });
    return res.status(201).json(offer);
  } catch (error) {
    if ([400, 403, 404, 409].includes(error.status)) {
      return res.status(error.status).json({ error: error.message });
    }
    console.error('[Foster] createOffer error:', error.message);
    if (error.status === 404) return res.status(404).json({ error: 'Not found' });
    return res.status(500).json({ error: 'Internal server error' });
  }
}

async function listMyPlacements(req, res) {
  try {
    if (!ensureAuth(req, res)) return;
    const activeOnly = req.query.active === '1' || req.query.active === 'true';
    const placements = await Foster.listPlacementsForUser(req.session.userId, { activeOnly });
    return res.status(200).json({
      placements,
      emergency_phone: emergencyPhone(),
    });
  } catch (error) {
    console.error('[Foster] listMyPlacements error:', error.message);
    if (error.status === 404) return res.status(404).json({ error: 'Not found' });
    return res.status(500).json({ error: 'Internal server error' });
  }
}

async function logCheckIn(req, res) {
  try {
    if (!ensureAuth(req, res)) return;
    const userId = req.session.userId;
    const placement = await Foster.findPlacementById(req.params.id);
    if (!placement) return res.status(404).json({ error: 'Placement not found' });
    if (Number(placement.user_id) !== Number(userId)) {
      return res.status(403).json({ error: 'Forbidden' });
    }
    if (placement.status !== 'active') {
      return res.status(400).json({ error: 'Placement is not active' });
    }

    const activityType = req.body?.activity_type || 'other';
    if (!Animal.ACTIVITY_TYPES.has(activityType)) {
      return res.status(400).json({ error: 'Invalid activity_type' });
    }

    const row = await Animal.logActivity({
      animalId: placement.animal_id,
      userId,
      applicationId: null,
      activityType,
      notes: req.body?.notes || req.body?.note || 'Foster check-in',
    });
    return res.status(201).json(row);
  } catch (error) {
    if (error.status === 400) return res.status(400).json({ error: error.message });
    console.error('[Foster] logCheckIn error:', error.message);
    if (error.status === 404) return res.status(404).json({ error: 'Not found' });
    return res.status(500).json({ error: 'Internal server error' });
  }
}

async function getEmergencyPhone(req, res) {
  try {
    if (!ensureAuth(req, res)) return;
    return res.status(200).json({ emergency_phone: emergencyPhone() });
  } catch (error) {
    console.error('[Foster] getEmergencyPhone error:', error.message);
    if (error.status === 404) return res.status(404).json({ error: 'Not found' });
    return res.status(500).json({ error: 'Internal server error' });
  }
}

async function updateFosterApproval(req, res) {
  try {
    if (!ensureStaff(req, res)) return;
    const { foster_approved } = req.body || {};
    if (typeof foster_approved !== 'boolean' && foster_approved !== 0 && foster_approved !== 1) {
      return res.status(400).json({ error: 'foster_approved must be a boolean' });
    }
    const result = await VolunteerProfile.updateFosterApproved(
      req.params.userId,
      Boolean(foster_approved)
    );
    if (!result) return res.status(404).json({ error: 'Profile not found' });
    await Foster.syncApprovalFromProfile(
      req.params.userId,
      Boolean(foster_approved),
      req.session.userId
    );
    return res.status(200).json({
      message: `Foster ${foster_approved ? 'approved' : 'unapproved'} successfully`,
      foster_approved: Boolean(foster_approved),
      profile: result,
    });
  } catch (error) {
    console.error('[Foster] updateFosterApproval error:', error.message);
    if (error.status === 404) return res.status(404).json({ error: 'Not found' });
    return res.status(500).json({ error: 'Internal server error' });
  }
}

module.exports = {
  getMyFosterHome,
  saveMyFosterHome,
  withdrawMyFosterHome,
  listFosterHomes,
  getFosterHome,
  reviewFosterHome,
  createPlacement,
  createRequest,
  listRequests,
  getRequest,
  updateRequest,
  cancelRequest,
  listOffers,
  confirmOffer,
  listActivePlacements,
  endPlacement,
  listMatching,
  createOffer,
  listMyPlacements,
  logCheckIn,
  getEmergencyPhone,
  updateFosterApproval,
};
