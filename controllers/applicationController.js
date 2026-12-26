const { isDuplicate } = require('../utils/dbErrors');
const Application = require('../models/Application');
const VolunteerProfile = require('../models/VolunteerProfile');
const Opportunity = require('../models/Opportunity');
const User = require('../models/User');
const { recordCheckoutHours } = require('../utils/checkinHours');
const Qualification = require('../models/Qualification');
const Waiver = require('../models/Waiver');
const SwapRequest = require('../models/SwapRequest');
const MessageThread = require('../models/MessageThread');
const Animal = require('../models/Animal');
const Vetting = require('../models/Vetting');
const BookingPolicy = require('../models/BookingPolicy');
const bookingPolicy = require('../utils/bookingPolicy');
const GuardianConsent = require('../models/GuardianConsent');
const { ageMessage } = require('../utils/ageRules');
const { isWithinCancellationCutoff } = require('../utils/cancellationRules');
const {
  sendEmail,
  sendApplicationConfirmation,
  sendApplicationApproval,
  sendApplicationCancellation,
  sendApplicationRejection,
  sendWaitlistPromotion,
  sendBookingConfirmed,
  sendNoShowFollowUp,
} = require('../utils/emailService');
const waitlistOffers = require('../utils/waitlistOffers');
const { isStaffOrAdmin } = require('../middleware/auth');
const { isTestOrE2EOpportunity } = require('../utils/testOpportunityGuard');
const { markClosedShifts } = require('./closureController');
const { isCheckInOpen, shiftInstant, todayIso } = require('../utils/shelterTime');
const { isEmailConfigured } = require('../utils/emailConfig');
const { isDemoMode } = require('../utils/demoMode');
const { overlapWarning } = require('../utils/shiftOverlap');

function ensureAuthenticated(req, res) {
  if (!req.session || !req.session.userId) {
    res.status(401).json({ error: 'Unauthorized' });
    return false;
  }
  return true;
}

function isAdmin(req) {
  // Staff and admin share application management privileges.
  return isStaffOrAdmin(req);
}

function isAcceptedStatus(status) {
  return status === 'accepted' || status === 'approved';
}

/**
 * When a seat frees, offer it to the first eligible waitlisted volunteer with
 * a time-limited claim link (SL-LATER-23). Booking policy (accepted vs pending)
 * is applied when they claim, not up front.
 */
async function promoteOldestWaitlisted(opportunityId) {
  return waitlistOffers.offerNextWaitlisted(opportunityId);
}

/**
 * Start one timed waitlist offer for a free seat. Further seats are offered
 * after claim or expiry (one active offer per opportunity).
 */
async function fillFromWaitlist(opportunityId) {
  return waitlistOffers.fillFromWaitlist(opportunityId);
}

async function claimWaitlistOffer(req, res) {
  try {
    if (!ensureAuthenticated(req, res)) return;
    const token = String(req.body?.token || '').trim();
    if (!token) {
      return res.status(400).json({ error: 'token is required' });
    }
    const result = await waitlistOffers.claimOfferByToken(token, req.session.userId, {
      confirmOverlap: req.body?.confirm_overlap === true,
    });
    if (result.overlap) return res.status(409).json(result.overlap);
    if (result.error) {
      return res.status(result.status || 400).json({ error: result.error });
    }

    try {
      const email = result.application?.email;
      const title = result.application?.opportunity_title || 'Opportunity';
      if (email) {
        if (result.confirmed) {
          await sendBookingConfirmed(email, title, { fromWaitlist: true });
        } else {
          await sendWaitlistPromotion(email, title);
        }
      }
    } catch (emailError) {
      console.error('[Application] claimWaitlistOffer email error:', emailError.message);
    }

    return res.status(200).json({
      message: result.message,
      status: result.status,
      application: result.application,
    });
  } catch (error) {
    console.error('[Application] claimWaitlistOffer error:', error.message);
    if (error.status === 404) return res.status(404).json({ error: 'Not found' });
    return res.status(500).json({ error: 'Internal server error' });
  }
}

async function applyForOpportunity(req, res) {
  try {
    if (!ensureAuthenticated(req, res)) return;
    const userId = req.session.userId;
    const { opportunityId } = req.body || {};

    if (!opportunityId) {
      return res.status(400).json({ error: 'opportunityId is required' });
    }

    const profile = await VolunteerProfile.findByUserId(userId);
    if (!profile) {
      return res.status(403).json({ error: 'Please complete your volunteer profile before applying.' });
    }

    if (!profile.approved) {
      return res.status(403).json({ error: 'Your profile is pending approval. You can apply for shifts once an admin has approved your profile.' });
    }

    const pendingWaivers = await Waiver.findPendingForUser(userId);
    if (pendingWaivers.length) {
      const titles = pendingWaivers.map((w) => w.title).join(', ');
      return res.status(403).json({
        error: `You must accept the following waiver(s) before applying: ${titles}`,
        pending_waivers: pendingWaivers.map((w) => ({
          id: w.id,
          title: w.title,
          version: w.version,
        })),
      });
    }

    const existing = await Application.checkExisting(userId, opportunityId);
    if (existing) {
      return res.status(409).json({ error: 'You have already applied for this opportunity' });
    }

    const opportunity = await Opportunity.findById(opportunityId);
    if (!opportunity) {
      return res.status(404).json({ error: 'Opportunity not found' });
    }
    if (process.env.NODE_ENV === 'production' && isTestOrE2EOpportunity(opportunity)) {
      return res.status(404).json({ error: 'Opportunity not found' });
    }

    if (Opportunity.hasFinished(opportunity)) {
      return res.status(400).json({ error: 'This shift has already finished.' });
    }

    // SL-LATER-30: no new bookings on a day the shelter is closed.
    const [closedCheck] = await markClosedShifts([opportunity]);
    if (closedCheck && closedCheck.closed_reason) {
      return res.status(409).json({
        error: `The shelter is closed that day (${closedCheck.closed_reason}). This shift is not taking bookings.`,
        closed_reason: closedCheck.closed_reason,
      });
    }

    const missingQuals = await Qualification.findMissingForUser(userId, opportunityId);
    if (missingQuals.length) {
      const names = missingQuals.map((q) => q.name).join(', ');
      return res.status(403).json({
        error: `You are missing required skills (or they have expired): ${names}`,
        missing_qualifications: missingQuals,
      });
    }

    const missingAnimalQuals = await Animal.findMissingQualificationsForUser(
      userId,
      opportunityId
    );
    if (missingAnimalQuals.length) {
      const detail = missingAnimalQuals
        .map((m) => `${m.animal_name} (${m.qualification_name})`)
        .join(', ');
      return res.status(403).json({
        error: `You need additional qualifications for animals on this shift: ${detail}`,
        missing_animal_qualifications: missingAnimalQuals,
      });
    }

    const ageAssessment = await GuardianConsent.assessForBooking(userId, profile, opportunity);
    if (!ageAssessment.ok) {
      return res.status(403).json({
        error: ageMessage(ageAssessment, 'apply'),
        age_rule: ageAssessment.code,
      });
    }

    const checkAssessment = await Vetting.assessRequiredCheck(userId, opportunity);
    if (!checkAssessment.ok) {
      return res.status(403).json({
        error: Vetting.requiredCheckMessage(checkAssessment, 'apply'),
        required_background_check_type: checkAssessment.checkType,
        check_expires_before_shift: Boolean(checkAssessment.expiresBeforeShift),
      });
    }

    const maxVolunteers = Number(opportunity.max_volunteers);
    const hasCap = Number.isFinite(maxVolunteers) && maxVolunteers > 0;
    const currentApprovedCount = hasCap
      ? await Opportunity.getCurrentCapacity(opportunityId)
      : 0;
    const isFull = hasCap && currentApprovedCount >= maxVolunteers;

    // Open opportunities always accept; capacity-closed ones still accept waitlist joins.
    const waitlistEligibleClosed = opportunity.status === 'closed' && isFull;
    if (opportunity.status && opportunity.status !== 'open' && !waitlistEligibleClosed) {
      return res.status(400).json({
        error: 'This opportunity is no longer open for applications.',
      });
    }

    const overlap = await overlapWarning({
      userId,
      opportunityId,
      confirmed: req.body?.confirm_overlap,
    });
    if (overlap) return res.status(409).json(overlap);

    let bookingMode = bookingPolicy.DEFAULT_MODE;
    let trusted = false;
    try {
      bookingMode = await BookingPolicy.getMode();
      trusted = bookingMode === 'instant' ? await BookingPolicy.isTrusted(userId) : false;
    } catch (policyError) {
      // Fail safe: if the policy cannot be read, the booking waits for staff.
      console.error('[Application] booking policy read error:', policyError.message);
      bookingMode = bookingPolicy.DEFAULT_MODE;
      trusted = false;
    }
    const wanted = bookingPolicy.initialStatus({ mode: bookingMode, trusted, isFull });

    // Instant bookings start as pending and then claim a seat atomically, so
    // two trusted volunteers cannot both take the last place.
    let initialStatus = wanted === 'accepted' ? 'pending' : wanted;
    let createdApplication = await Application.create(userId, opportunityId, initialStatus);
    if (wanted === 'accepted' && createdApplication) {
      const createdId = createdApplication.application_id || createdApplication.id;
      const claimed = await Application.claimSeat(createdId, opportunityId, 'waitlisted');
      if (claimed) {
        initialStatus = claimed;
        createdApplication = { ...createdApplication, status: claimed };
      }
    }

    try {
      const volunteerEmail = profile?.user_email || (await User.findById(userId))?.email;
      const opportunityTitle = opportunity?.title || createdApplication?.title || 'Opportunity';

      if (volunteerEmail) {
        if (initialStatus === 'accepted') {
          await sendBookingConfirmed(volunteerEmail, opportunityTitle);
        } else {
          await sendApplicationConfirmation(volunteerEmail, opportunityTitle);
        }
      }

      const adminNotifyEmail = process.env.ADMIN_EMAIL || process.env.EMAIL_USER;
      if (adminNotifyEmail) {
        const statusNote =
          initialStatus === 'waitlisted'
            ? ' (waitlisted)'
            : initialStatus === 'accepted'
              ? ' (booked instantly: trusted volunteer)'
              : '';
        await sendEmail(
          adminNotifyEmail,
          'New Volunteer Application Submitted',
          `
            <p>A new application has been submitted${statusNote}.</p>
            <p><strong>Opportunity:</strong> ${opportunityTitle}<br/>
            <strong>Volunteer ID:</strong> ${userId}</p>
          `
        );
      }
    } catch (emailError) {
      console.error('[Application] applyForOpportunity email error:', emailError.message);
    }

    return res.status(201).json({
      message:
        initialStatus === 'waitlisted'
          ? 'Added to the waitlist successfully'
          : initialStatus === 'accepted'
            ? 'You are booked on this shift'
            : 'Application submitted successfully',
      status: initialStatus,
      application: createdApplication,
    });
  } catch (error) {
    // The button pressed twice: the first press booked it.
    if (isDuplicate(error)) {
      return res.status(409).json({ error: 'You have already applied for this opportunity' });
    }
    console.error('[Application] applyForOpportunity error:', error.message);
    if (error.status === 404) return res.status(404).json({ error: 'Not found' });
    return res.status(500).json({ error: 'Internal server error' });
  }
}

async function getMyApplications(req, res) {
  try {
    if (!ensureAuthenticated(req, res)) return;
    const userId = req.session.userId;

    const applications = await Application.findByUserId(userId);
    return res.status(200).json(applications);
  } catch (error) {
    console.error('[Application] getMyApplications error:', error.message);
    if (error.status === 404) return res.status(404).json({ error: 'Not found' });
    return res.status(500).json({ error: 'Internal server error' });
  }
}

async function getAllApplications(req, res) {
  try {
    if (!ensureAuthenticated(req, res)) return;
    if (!isAdmin(req)) {
      return res.status(403).json({ error: 'Forbidden' });
    }

    const { status, limit } = req.query || {};
    const filters = {};
    if (status) {
      filters.status = status;
    }
    const parsedLimit = Number.parseInt(limit, 10);
    if (Number.isInteger(parsedLimit) && parsedLimit > 0) {
      filters.limit = Math.min(parsedLimit, 100);
    }

    const applications = await Application.findAll(filters);
    const userIds = applications.map((app) => app.user_id).filter(Boolean);
    const refsByUser = await Vetting.listReferencesForUsers(userIds, { includeComments: true });
    const enriched = applications.map((app) => ({
      ...app,
      references: refsByUser.get(Number(app.user_id)) || [],
    }));
    return res.status(200).json(enriched);
  } catch (error) {
    console.error('[Application] getAllApplications error:', error.message);
    if (error.status === 404) return res.status(404).json({ error: 'Not found' });
    return res.status(500).json({ error: 'Internal server error' });
  }
}

async function updateApplicationStatus(req, res) {
  try {
    if (!ensureAuthenticated(req, res)) return;
    if (!isAdmin(req)) {
      return res.status(403).json({ error: 'Forbidden' });
    }

    const { id } = req.params;
    const { status, notes } = req.body || {};

    if (!status) {
      return res.status(400).json({ error: 'status is required' });
    }

    if (!['accepted', 'rejected', 'pending'].includes(status)) {
      return res.status(400).json({ error: 'Invalid status. Must be accepted, rejected, or pending' });
    }

    const existingApplication = await Application.findById(id);
    if (!existingApplication) {
      return res.status(404).json({ error: 'Application not found' });
    }

    const isAccepting = status === 'accepted';
    const alreadyAccepted = isAcceptedStatus(existingApplication.status);
    const wasAccepted = isAcceptedStatus(existingApplication.status);

    if (isAccepting && !alreadyAccepted) {
      const opportunity = await Opportunity.findById(existingApplication.opportunity_id);
      if (!opportunity) {
        return res.status(404).json({ error: 'Opportunity not found' });
      }

      // An early answer before the other checks. acceptWithSeat below decides.
      const maxVolunteers = Number(opportunity.max_volunteers);
      if (Number.isFinite(maxVolunteers) && maxVolunteers > 0) {
        const currentApprovedCount = await Opportunity.getCurrentCapacity(existingApplication.opportunity_id);
        if (currentApprovedCount >= maxVolunteers) {
          // Accept pressed twice: the first press took the place being counted.
          const latest = await Application.findById(id);
          if (isAcceptedStatus(latest?.status)) return res.status(200).json(latest);
          return res.status(400).json({ error: 'This opportunity is at full capacity' });
        }
      }

      const volunteerProfile = await VolunteerProfile.findByUserId(existingApplication.user_id);
      const ageAssessment = await GuardianConsent.assessForBooking(
        existingApplication.user_id,
        volunteerProfile,
        opportunity
      );
      if (!ageAssessment.ok) {
        return res.status(400).json({
          error: ageMessage(ageAssessment, 'accept'),
          age_rule: ageAssessment.code,
        });
      }

      const checkAssessment = await Vetting.assessRequiredCheck(
        existingApplication.user_id,
        opportunity
      );
      if (!checkAssessment.ok) {
        return res.status(400).json({
          error: Vetting.requiredCheckMessage(checkAssessment, 'accept'),
          required_background_check_type: checkAssessment.checkType,
          check_expires_before_shift: Boolean(checkAssessment.expiresBeforeShift),
        });
      }

      const overlap = await overlapWarning({
        userId: existingApplication.user_id,
        opportunityId: existingApplication.opportunity_id,
        confirmed: req.body?.confirm_overlap,
        forStaff: true,
      });
      if (overlap) return res.status(409).json(overlap);
    }

    // Pass rejection reason through to model
    const rejectionReason = status === 'rejected' ? (notes || null) : null;
    const application = isAccepting && !alreadyAccepted
      ? await Application.acceptWithSeat(id, existingApplication.opportunity_id)
      : await Application.updateStatus(id, status, rejectionReason);
    if (application?.full) {
      return res.status(400).json({ error: 'This opportunity is at full capacity' });
    }
    if (!application) {
      return res.status(404).json({ error: 'Application not found' });
    }

    // Keep opportunity open when full so volunteers can still join the waitlist.
    // Soft-close only if an admin has already closed it — do not auto-close on fill.

    // Send status emails
    try {
      if (application.email) {
        if (status === 'accepted' || status === 'approved') {
          await sendApplicationApproval(application.email, application.opportunity_title || 'Opportunity');
        } else if (status === 'rejected') {
          await sendApplicationRejection(
            application.email,
            application.opportunity_title || 'Opportunity',
            rejectionReason
          );
        }
      }
    } catch (emailError) {
      console.error('[Application] updateApplicationStatus email error:', emailError.message);
    }

    if (status === 'rejected' && wasAccepted) {
      await fillFromWaitlist(application.opportunity_id);
      try {
        await MessageThread.removeParticipantForOpportunity(
          application.opportunity_id,
          application.user_id
        );
      } catch (threadError) {
        console.error('[Application] revoke thread access error:', threadError.message);
      }
    }

    return res.status(200).json(application);
  } catch (error) {
    console.error('[Application] updateApplicationStatus error:', error.message);
    if (error.status === 404) return res.status(404).json({ error: 'Not found' });
    return res.status(500).json({ error: 'Internal server error' });
  }
}

async function cancelApplication(req, res) {
  try {
    if (!ensureAuthenticated(req, res)) return;

    const applicationId = req.params.id;
    const userId = req.session.userId;
    const admin = isAdmin(req);

    const existing = await Application.findById(applicationId);
    if (!existing) {
      return res.status(404).json({ error: 'Application not found' });
    }

    if (!admin && Number(existing.user_id) !== Number(userId)) {
      return res.status(403).json({ error: 'Forbidden' });
    }

    if (!admin && isAcceptedStatus(existing.status)) {
      const opportunity = await Opportunity.findById(existing.opportunity_id);
      const cutoff = Number(opportunity?.cancellation_cutoff_hours ?? 24);
      if (isWithinCancellationCutoff(opportunity?.start_date, cutoff)) {
        return res.status(400).json({
          error: 'Too close to the shift to cancel. Please request a swap instead.',
          must_request_swap: true,
          cancellation_cutoff_hours: cutoff,
        });
      }
    }

    const result = await Application.cancelApplication(applicationId, userId, { asAdmin: admin });

    if (!result) {
      return res.status(404).json({ error: 'Application not found' });
    }

    if (result.forbidden) {
      return res.status(403).json({ error: 'Forbidden' });
    }

    if (result.invalidStatus) {
      return res.status(400).json({ error: 'Application cannot be cancelled in its current status' });
    }

    const priorStatus = result.prior_status;
    const freedSeat = isAcceptedStatus(priorStatus);

    try {
      await SwapRequest.cancelOpenForApplication(applicationId);
    } catch (swapError) {
      console.error('[Application] cancel open swap error:', swapError.message);
    }

    try {
      if (result.email) {
        await sendApplicationCancellation(
          result.email,
          result.opportunity_title || 'Opportunity'
        );
      }
    } catch (emailError) {
      console.error('[Application] cancelApplication email error:', emailError.message);
    }

    if (freedSeat) {
      await fillFromWaitlist(result.opportunity_id);
      try {
        await MessageThread.removeParticipantForOpportunity(result.opportunity_id, result.user_id);
      } catch (threadError) {
        console.error('[Application] revoke thread access error:', threadError.message);
      }
    }

    return res.status(200).json({ message: 'Cancellation confirmed' });
  } catch (error) {
    console.error('[Application] cancelApplication error:', error.message);
    if (error.status === 404) return res.status(404).json({ error: 'Not found' });
    return res.status(500).json({ error: 'Internal server error' });
  }
}

async function markApplicationNoShow(req, res) {
  try {
    if (!ensureAuthenticated(req, res)) return;
    if (!isAdmin(req)) {
      return res.status(403).json({ error: 'Forbidden' });
    }

    const { id } = req.params;
    const application = await Application.findById(id);
    if (!application) {
      return res.status(404).json({ error: 'Application not found' });
    }

    if (!isAcceptedStatus(application.status)) {
      return res.status(400).json({ error: 'Only accepted applications can be marked as no-show' });
    }

    const start = application.opportunity_start_date || application.opportunity_end_date;
    if (!start) {
      return res.status(400).json({ error: 'Opportunity date is missing' });
    }
    const startsAt = shiftInstant(start);
    if (!startsAt || todayIso(startsAt) >= todayIso()) {
      return res.status(400).json({ error: 'No-show can only be marked for past opportunities' });
    }

    const updated = await Application.markNoShow(id, true);
    return res.status(200).json(updated);
  } catch (error) {
    console.error('[Application] markApplicationNoShow error:', error.message);
    if (error.status === 404) return res.status(404).json({ error: 'Not found' });
    return res.status(500).json({ error: 'Internal server error' });
  }
}

/**
 * Staff queue of recent no-shows for this shelter. No scores or labels.
 */
async function listNoShows(req, res) {
  try {
    if (!ensureAuthenticated(req, res)) return;
    if (!isAdmin(req)) {
      return res.status(403).json({ error: 'Forbidden' });
    }

    const contactedRaw = String(req.query.contacted || 'open').toLowerCase();
    const contacted = ['open', 'contacted', 'all'].includes(contactedRaw) ? contactedRaw : 'open';
    const days = req.query.days != null ? Number(req.query.days) : 90;
    const limit = req.query.limit != null ? Number(req.query.limit) : 100;

    const items = await Application.listRecentNoShows({ days, contacted, limit });
    return res.status(200).json({ items, contacted, days });
  } catch (error) {
    console.error('[Application] listNoShows error:', error.message);
    return res.status(500).json({ error: 'Internal server error' });
  }
}

/**
 * Mark a no-show as contacted. Optionally send a follow-up email when staff
 * explicitly sets send_email. Never auto-sends. Email only (no SMS).
 */
async function markNoShowContacted(req, res) {
  try {
    if (!ensureAuthenticated(req, res)) return;
    if (!isAdmin(req)) {
      return res.status(403).json({ error: 'Forbidden' });
    }

    const { id } = req.params;
    const application = await Application.findById(id);
    if (!application) {
      return res.status(404).json({ error: 'Application not found' });
    }
    if (!Number(application.no_show)) {
      return res.status(400).json({ error: 'Application is not marked as a no-show' });
    }

    const rawSend = req.body?.send_email;
    const sendEmailFlag =
      rawSend === true ||
      rawSend === 1 ||
      rawSend === '1' ||
      String(rawSend || '').toLowerCase() === 'true';
    const message = req.body?.message != null ? String(req.body.message).trim().slice(0, 2000) : '';

    let emailSent = false;
    if (sendEmailFlag) {
      const to = application.email;
      if (!to) {
        return res.status(400).json({ error: 'Volunteer has no email address' });
      }
      if (!isEmailConfigured()) {
        return res.status(503).json({
          error: 'Email is not set up yet, so nothing was sent.',
          code: 'email_not_configured',
        });
      }
      try {
        await sendNoShowFollowUp(to, {
          volunteerName: application.name,
          opportunityTitle: application.opportunity_title,
          shiftDate: application.opportunity_start_date,
          message: message || undefined,
        });
        emailSent = true;
      } catch (emailError) {
        console.error('[Application] no-show follow-up email error:', emailError.message);
        return res.status(502).json({ error: 'Failed to send follow-up email' });
      }
    }

    const updated = await Application.markNoShowContacted(id, {
      contactedBy: req.session.userId,
      followupSent: emailSent,
    });
    if (!updated) {
      return res.status(404).json({ error: 'Application not found' });
    }

    return res.status(200).json({ application: updated, email_sent: emailSent });
  } catch (error) {
    console.error('[Application] markNoShowContacted error:', error.message);
    if (error.status === 404) return res.status(404).json({ error: 'Not found' });
    return res.status(500).json({ error: 'Internal server error' });
  }
}

function isWithinCheckInWindow(opportunityStart, now = new Date()) {
  return isCheckInOpen(opportunityStart, now, { wholeDay: isDemoMode() });
}

async function checkInApplication(req, res) {
  try {
    if (!ensureAuthenticated(req, res)) return;
    const userId = req.session.userId;
    const { id } = req.params;
    const code = String(req.body?.code || '').trim().toUpperCase();

    if (!code) {
      return res.status(400).json({ error: 'Check-in code is required' });
    }

    const application = await Application.findById(id);
    if (!application) {
      return res.status(404).json({ error: 'Application not found' });
    }
    if (Number(application.user_id) !== Number(userId)) {
      return res.status(403).json({ error: 'Forbidden' });
    }
    if (!isAcceptedStatus(application.status)) {
      return res.status(400).json({ error: 'Only accepted applications can check in' });
    }
    if (application.checked_in_at) {
      return res.status(400).json({ error: 'Already checked in' });
    }
    if (!application.check_in_code || application.check_in_code.toUpperCase() !== code) {
      return res.status(400).json({ error: 'Incorrect check-in code' });
    }
    if (!isWithinCheckInWindow(application.opportunity_start_date)) {
      return res.status(400).json({ error: 'Check-in is only available from 1 hour before the shift until end of day' });
    }

    const updated = await Application.setCheckIn(id);
    if (!updated) {
      return res.status(400).json({ error: 'Already checked in' });
    }
    return res.status(200).json(updated);
  } catch (error) {
    console.error('[Application] checkInApplication error:', error.message);
    if (error.status === 404) return res.status(404).json({ error: 'Not found' });
    return res.status(500).json({ error: 'Internal server error' });
  }
}

async function checkOutApplication(req, res) {
  try {
    if (!ensureAuthenticated(req, res)) return;
    const userId = req.session.userId;
    const { id } = req.params;
    const code = String(req.body?.code || '').trim().toUpperCase();

    if (!code) {
      return res.status(400).json({ error: 'Check-in code is required' });
    }

    const application = await Application.findById(id);
    if (!application) {
      return res.status(404).json({ error: 'Application not found' });
    }
    if (Number(application.user_id) !== Number(userId)) {
      return res.status(403).json({ error: 'Forbidden' });
    }
    if (!application.checked_in_at) {
      return res.status(400).json({ error: 'Check in before checking out' });
    }
    if (application.checked_out_at) {
      return res.status(400).json({ error: 'Already checked out' });
    }
    if (!application.check_in_code || application.check_in_code.toUpperCase() !== code) {
      return res.status(400).json({ error: 'Incorrect check-in code' });
    }
    if (!isWithinCheckInWindow(application.opportunity_start_date)) {
      return res.status(400).json({ error: 'Check-out is only available until end of the shift day' });
    }

    const updated = await Application.setCheckOut(id);
    if (!updated) {
      return res.status(400).json({ error: 'Unable to check out' });
    }

    const hoursRecord = await recordCheckoutHours({ ...updated, user_id: updated.user_id ?? userId });

    return res.status(200).json({ application: updated, hours: hoursRecord });
  } catch (error) {
    console.error('[Application] checkOutApplication error:', error.message);
    if (error.status === 404) return res.status(404).json({ error: 'Not found' });
    return res.status(500).json({ error: 'Internal server error' });
  }
}

module.exports = {
  applyForOpportunity,
  getMyApplications,
  getAllApplications,
  updateApplicationStatus,
  cancelApplication,
  promoteOldestWaitlisted,
  fillFromWaitlist,
  claimWaitlistOffer,
  markApplicationNoShow,
  listNoShows,
  markNoShowContacted,
  checkInApplication,
  checkOutApplication,
  isWithinCheckInWindow,
};
