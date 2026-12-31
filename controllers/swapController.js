'use strict';

const Application = require('../models/Application');
const Opportunity = require('../models/Opportunity');
const VolunteerProfile = require('../models/VolunteerProfile');
const Qualification = require('../models/Qualification');
const Waiver = require('../models/Waiver');
const SwapRequest = require('../models/SwapRequest');
const Vetting = require('../models/Vetting');
const GuardianConsent = require('../models/GuardianConsent');
const BookingPolicy = require('../models/BookingPolicy');
const bookingPolicy = require('../utils/bookingPolicy');
const { ageMessage } = require('../utils/ageRules');
const { recordAudit } = require('../middleware/auditLog');
const {
  sendSwapOpened,
  sendSwapWaitlistOffer,
  sendSwapClaimedToOriginal,
  sendSwapClaimedToClaimer,
} = require('../utils/emailService');
const {
  toVolunteerSafeSwap,
  toOwnerSafeSwap,
  toVolunteerSafeApplication,
} = require('../utils/contactPrivacy');
const { overlapWarning } = require('../utils/shiftOverlap');

/**
 * Claimer status from shelter booking mode: instant + trusted → accepted;
 * otherwise pending for staff (same rules as waitlist seat claims).
 */
async function resolveClaimerStatus(userId) {
  try {
    const mode = await BookingPolicy.getMode();
    if (mode === 'instant') {
      const trusted = await BookingPolicy.isTrusted(userId);
      return bookingPolicy.promotionStatus({ mode, trusted, eligible: true });
    }
  } catch (policyError) {
    console.error('[Swap] booking policy error:', policyError.message);
  }
  return 'pending';
}

function ensureAuthenticated(req, res) {
  if (!req.session || !req.session.userId) {
    res.status(401).json({ error: 'Unauthorized' });
    return false;
  }
  return true;
}

function isAcceptedStatus(status) {
  return status === 'accepted' || status === 'approved';
}

function appUrl(req) {
  return process.env.APP_URL || `${req.protocol}://${req.get('host')}`;
}

async function requestSwap(req, res) {
  try {
    if (!ensureAuthenticated(req, res)) return;
    const userId = req.session.userId;
    const applicationId = req.params.id;

    const application = await Application.findById(applicationId);
    if (!application) {
      return res.status(404).json({ error: 'Application not found' });
    }
    if (Number(application.user_id) !== Number(userId)) {
      return res.status(403).json({ error: 'Forbidden' });
    }
    if (!isAcceptedStatus(application.status)) {
      return res.status(400).json({ error: 'Only accepted applications can be swapped' });
    }

    const existing = await SwapRequest.findOpenByApplicationId(applicationId);
    if (existing) {
      return res.status(409).json({
        error: 'A swap request is already open for this application',
        swap: toOwnerSafeSwap(existing),
      });
    }

    const opportunity = await Opportunity.findById(application.opportunity_id);
    if (!opportunity) {
      return res.status(404).json({ error: 'Opportunity not found' });
    }

    const waitlisted = await Application.findOldestWaitlisted(application.opportunity_id);
    let swap;
    let waitlistOffered = false;

    if (waitlisted && Number(waitlisted.user_id) !== Number(userId)) {
      const token = SwapRequest.generateClaimToken();
      const expiresAt = SwapRequest.addHours(new Date(), SwapRequest.WAITLIST_OFFER_HOURS);
      swap = await SwapRequest.create(applicationId, {
        waitlistOfferedToUserId: waitlisted.user_id,
        waitlistOfferExpiresAt: expiresAt,
        claimToken: token,
        publicAt: null,
      });
      waitlistOffered = true;

      try {
        const email = waitlisted.email;
        if (email) {
          const claimLink = `${appUrl(req)}/pages/volunteer/claim-swap.html?token=${token}`;
          await sendSwapWaitlistOffer(email, {
            title: opportunity.title,
            claimLink,
            hours: SwapRequest.WAITLIST_OFFER_HOURS,
          });
        }
      } catch (emailError) {
        console.error('[Swap] waitlist offer email error:', emailError.message);
      }
    } else {
      swap = await SwapRequest.create(applicationId, {
        publicAt: new Date(),
      });
    }

    try {
      if (application.email) {
        await sendSwapOpened(application.email, opportunity.title || 'Opportunity');
      }
    } catch (emailError) {
      console.error('[Swap] opened email error:', emailError.message);
    }

    try {
      await recordAudit(req, {
        action: 'swap.request',
        entityType: 'swap_request',
        entityId: swap.id,
        detail: {
          application_id: Number(applicationId),
          opportunity_id: Number(application.opportunity_id),
          waitlist_offered: waitlistOffered,
        },
      });
    } catch (auditError) {
      console.error('[Swap] request audit error:', auditError.message);
    }

    return res.status(201).json({
      message: waitlistOffered
        ? 'Swap opened. The oldest waitlisted volunteer has 12 hours to claim first.'
        : 'Swap opened. Other qualifying volunteers can cover this shift.',
      swap: toOwnerSafeSwap(swap),
      waitlist_offered: waitlistOffered,
    });
  } catch (error) {
    console.error('[Swap] requestSwap error:', error.message);
    if (error.status === 404) return res.status(404).json({ error: 'Not found' });
    return res.status(500).json({ error: 'Internal server error' });
  }
}

async function listAvailableSwaps(req, res) {
  try {
    if (!ensureAuthenticated(req, res)) return;
    const userId = req.session.userId;

    await SwapRequest.publishExpiredWaitlistOffers();
    const swaps = await SwapRequest.findOpenPublic();

    const enriched = [];
    for (const swap of swaps) {
      if (Number(swap.original_user_id) === Number(userId)) continue;

      const missing = await Qualification.findMissingForUser(userId, swap.opportunity_id);
      const opportunity = await Opportunity.findById(swap.opportunity_id);
      const checkAssessment = opportunity
        ? await Vetting.assessRequiredCheck(userId, opportunity)
        : { ok: true };
      const claimBlock = checkAssessment.ok
        ? null
        : Vetting.requiredCheckMessage(checkAssessment, 'claim');
      enriched.push(
        toVolunteerSafeSwap({
          ...swap,
          missing_qualifications: missing,
          can_claim: missing.length === 0 && checkAssessment.ok,
          claim_block: claimBlock,
        })
      );
    }

    return res.status(200).json(enriched);
  } catch (error) {
    console.error('[Swap] listAvailableSwaps error:', error.message);
    if (error.status === 404) return res.status(404).json({ error: 'Not found' });
    return res.status(500).json({ error: 'Internal server error' });
  }
}

async function assertClaimerEligible(userId, opportunityId) {
  const profile = await VolunteerProfile.findByUserId(userId);
  if (!profile) {
    return { error: 'Please complete your volunteer profile before claiming a shift.', status: 403 };
  }
  if (!profile.approved) {
    return { error: 'Your profile must be approved before claiming a shift.', status: 403 };
  }

  if (Opportunity.hasFinished(await Opportunity.findById(opportunityId))) {
    return { error: 'This shift has already finished.', status: 400 };
  }

  const pendingWaivers = await Waiver.findPendingForUser(userId);
  if (pendingWaivers.length) {
    const titles = pendingWaivers.map((w) => w.title).join(', ');
    return {
      error: `You must accept the following waiver(s) before claiming: ${titles}`,
      status: 403,
      pending_waivers: pendingWaivers,
    };
  }

  const missingQuals = await Qualification.findMissingForUser(userId, opportunityId);
  if (missingQuals.length) {
    const names = missingQuals.map((q) => q.name).join(', ');
    return {
      error: `You are missing required skills (or they have expired): ${names}`,
      status: 403,
      missing_qualifications: missingQuals,
    };
  }

  const Animal = require('../models/Animal');
  const missingAnimalQuals = await Animal.findMissingQualificationsForUser(
    userId,
    opportunityId
  );
  if (missingAnimalQuals.length) {
    const detail = missingAnimalQuals
      .map((m) => `${m.animal_name} (${m.qualification_name})`)
      .join(', ');
    return {
      error: `You need additional qualifications for animals on this shift: ${detail}`,
      status: 403,
      missing_animal_qualifications: missingAnimalQuals,
    };
  }

  const opportunity = await Opportunity.findById(opportunityId);

  const ageAssessment = await GuardianConsent.assessForBooking(userId, profile, opportunity);
  if (!ageAssessment.ok) {
    return {
      error: ageMessage(ageAssessment, 'claim'),
      status: 403,
      age_rule: ageAssessment.code,
    };
  }

  if (opportunity) {
    const checkAssessment = await Vetting.assessRequiredCheck(userId, opportunity);
    if (!checkAssessment.ok) {
      return {
        error: Vetting.requiredCheckMessage(checkAssessment, 'claim'),
        status: 403,
        required_background_check_type: checkAssessment.checkType,
        check_expires_before_shift: Boolean(checkAssessment.expiresBeforeShift),
      };
    }
  }

  return { ok: true };
}

async function finalizeClaim(result) {
  const title = result.opportunityTitle || 'Opportunity';
  const confirmed = result.confirmed === true;
  try {
    if (result.original?.email) {
      await sendSwapClaimedToOriginal(result.original.email, title);
    }
  } catch (emailError) {
    console.error('[Swap] claim email (original) error:', emailError.message);
  }
  try {
    if (result.claimerApplication?.email) {
      await sendSwapClaimedToClaimer(result.claimerApplication.email, title, { confirmed });
    }
  } catch (emailError) {
    console.error('[Swap] claim email (claimer) error:', emailError.message);
  }

  const claimerName =
    result.claimerApplication?.name ||
    [result.claimerApplication?.first_name, result.claimerApplication?.last_name].filter(Boolean).join(' ') ||
    `user #${result.claimerApplication?.user_id}`;
  const originalName =
    result.original?.name ||
    [result.original?.first_name, result.original?.last_name].filter(Boolean).join(' ') ||
    `user #${result.original?.user_id}`;

  const claimerOutcome = confirmed ? 'accepted' : 'pending staff approval';
  try {
    await Opportunity.appendActivityNote(
      result.opportunityId,
      `Shift swap claimed: ${originalName} cancelled; ${claimerName} ${claimerOutcome} (swap #${result.swap?.id}).`
    );
  } catch (noteError) {
    console.error('[Swap] activity note error:', noteError.message);
  }
}

function mapClaimError(error, res) {
  const code = error.code;
  if (code === 'NOT_FOUND') return res.status(404).json({ error: error.message });
  if (code === 'NOT_OPEN' || code === 'NOT_PUBLIC' || code === 'BAD_TOKEN' || code === 'OWN_SWAP' || code === 'ALREADY_ACCEPTED' || code === 'RACE') {
    return res.status(400).json({ error: error.message });
  }
  console.error('[Swap] claim error:', error.message);
  if (error.status === 404) return res.status(404).json({ error: 'Not found' });
  return res.status(500).json({ error: 'Internal server error' });
}

async function claimSwap(req, res) {
  try {
    if (!ensureAuthenticated(req, res)) return;
    const userId = req.session.userId;
    const swapId = req.params.id;

    const swap = await SwapRequest.findById(swapId);
    if (!swap) {
      return res.status(404).json({ error: 'Swap not found' });
    }

    const eligibility = await assertClaimerEligible(userId, swap.opportunity_id);
    if (!eligibility.ok) {
      return res.status(eligibility.status).json({
        error: eligibility.error,
        missing_qualifications: eligibility.missing_qualifications,
        pending_waivers: eligibility.pending_waivers,
        required_background_check_type: eligibility.required_background_check_type,
        check_expires_before_shift: eligibility.check_expires_before_shift,
        age_rule: eligibility.age_rule,
      });
    }

    const overlap = await overlapWarning({
      userId,
      opportunityId: swap.opportunity_id,
      confirmed: req.body?.confirm_overlap,
    });
    if (overlap) return res.status(409).json(overlap);

    await SwapRequest.publishExpiredWaitlistOffers();

    const claimerStatus = await resolveClaimerStatus(userId);
    const result = await SwapRequest.claimAtomically(swapId, userId, { claimerStatus });
    await finalizeClaim(result);

    try {
      await recordAudit(req, {
        action: 'swap.claim',
        entityType: 'swap_request',
        entityId: result.swap?.id || swapId,
        detail: {
          opportunity_id: Number(result.opportunityId),
          claimer_status: result.claimerStatus,
          confirmed: result.confirmed === true,
        },
      });
    } catch (auditError) {
      console.error('[Swap] claim audit error:', auditError.message);
    }

    return res.status(200).json({
      message: result.confirmed
        ? 'Shift claimed successfully'
        : 'Cover request submitted. Staff will review it before it is confirmed.',
      swap: toOwnerSafeSwap(result.swap),
      application: toVolunteerSafeApplication(result.claimerApplication),
      confirmed: result.confirmed === true,
      status: result.claimerStatus,
    });
  } catch (error) {
    return mapClaimError(error, res);
  }
}

async function claimSwapByToken(req, res) {
  try {
    if (!ensureAuthenticated(req, res)) return;
    const userId = req.session.userId;
    const token = String(req.body?.token || req.query?.token || '').trim();
    if (!token) {
      return res.status(400).json({ error: 'token is required' });
    }

    const swap = await SwapRequest.findByClaimToken(token);
    if (!swap) {
      return res.status(404).json({ error: 'Invalid or expired claim link' });
    }
    if (Number(swap.waitlist_offered_to_user_id) !== Number(userId)) {
      return res.status(403).json({ error: 'This claim link was sent to a different volunteer' });
    }

    const eligibility = await assertClaimerEligible(userId, swap.opportunity_id);
    if (!eligibility.ok) {
      return res.status(eligibility.status).json({
        error: eligibility.error,
        missing_qualifications: eligibility.missing_qualifications,
        pending_waivers: eligibility.pending_waivers,
        required_background_check_type: eligibility.required_background_check_type,
        check_expires_before_shift: eligibility.check_expires_before_shift,
        age_rule: eligibility.age_rule,
      });
    }

    const overlap = await overlapWarning({
      userId,
      opportunityId: swap.opportunity_id,
      confirmed: req.body?.confirm_overlap,
    });
    if (overlap) return res.status(409).json(overlap);

    const claimerStatus = await resolveClaimerStatus(userId);
    const result = await SwapRequest.claimAtomically(swap.id, userId, {
      viaToken: token,
      claimerStatus,
    });
    await finalizeClaim(result);

    try {
      await recordAudit(req, {
        action: 'swap.claim',
        entityType: 'swap_request',
        entityId: result.swap?.id || swap.id,
        detail: {
          opportunity_id: Number(result.opportunityId),
          claimer_status: result.claimerStatus,
          confirmed: result.confirmed === true,
          via_token: true,
        },
      });
    } catch (auditError) {
      console.error('[Swap] claim-by-token audit error:', auditError.message);
    }

    return res.status(200).json({
      message: result.confirmed
        ? 'Shift claimed successfully from waitlist offer'
        : 'Cover request submitted from waitlist offer. Staff will review it before it is confirmed.',
      swap: toOwnerSafeSwap(result.swap),
      application: toVolunteerSafeApplication(result.claimerApplication),
      confirmed: result.confirmed === true,
      status: result.claimerStatus,
    });
  } catch (error) {
    return mapClaimError(error, res);
  }
}

async function cancelSwap(req, res) {
  try {
    if (!ensureAuthenticated(req, res)) return;
    const userId = req.session.userId;
    const swapId = req.params.id;

    const result = await SwapRequest.cancelById(swapId, userId);
    if (!result) {
      return res.status(404).json({ error: 'Swap not found' });
    }
    if (result.forbidden) {
      return res.status(403).json({ error: 'Forbidden' });
    }
    if (result.invalidStatus) {
      return res.status(400).json({ error: 'Swap cannot be cancelled in its current status' });
    }

    try {
      await recordAudit(req, {
        action: 'swap.cancel',
        entityType: 'swap_request',
        entityId: result.id || swapId,
        detail: { application_id: Number(result.application_id) },
      });
    } catch (auditError) {
      console.error('[Swap] cancel audit error:', auditError.message);
    }

    return res.status(200).json({ message: 'Swap cancelled', swap: toOwnerSafeSwap(result) });
  } catch (error) {
    console.error('[Swap] cancelSwap error:', error.message);
    if (error.status === 404) return res.status(404).json({ error: 'Not found' });
    return res.status(500).json({ error: 'Internal server error' });
  }
}

module.exports = {
  requestSwap,
  listAvailableSwaps,
  claimSwap,
  claimSwapByToken,
  cancelSwap,
};
