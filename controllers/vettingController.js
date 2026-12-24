'use strict';

const Vetting = require('../models/Vetting');
const { recordAudit } = require('../middleware/auditLog');
const User = require('../models/User');
const { isStaffOrAdmin, isAdminUser } = require('../middleware/auth');
const emailService = require('../utils/emailService');
const notify = require('../utils/notify');
const { currentShelterName } = require('../utils/shelterBrand');
const { pool } = require('../config/database');
const { currentShelterId, isBypass, runWithShelter, runWithoutShelter } = require('../utils/shelterContext');

function escapeHtmlBasic(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function volunteerDisplayName(volunteer) {
  if (!volunteer) return 'A volunteer';
  const full = `${volunteer.first_name || ''} ${volunteer.last_name || ''}`.trim();
  return full || volunteer.name || 'A volunteer';
}

async function deliverReferenceEmail({ refereeEmail, refereeName, volunteer, link, expiresAt }) {
  const volunteerName = volunteerDisplayName(volunteer);
  const expiresOn = String(expiresAt || '').slice(0, 10);
  if (typeof emailService.sendReferenceRequestEmail === 'function') {
    await emailService.sendReferenceRequestEmail(refereeEmail, {
      refereeName,
      volunteerName,
      link,
      expiresOn,
    });
    return;
  }
  const shelterName = String(await currentShelterName()).replace(/[\r\n]/g, '').trim();
  const shelterLabel = escapeHtmlBasic(shelterName) || 'the shelter';
  await emailService.sendEmail(
    refereeEmail,
    `Reference request - ShelterLink${shelterName ? ` / ${shelterName}` : ''}`,
    `
      <p>Hello ${escapeHtmlBasic(refereeName)},</p>
      <p>${escapeHtmlBasic(volunteerName)} has listed you as a referee for volunteering
      at ${shelterLabel} via ShelterLink.</p>
      <p>Please complete this short confidential form:</p>
      <p><a href="${escapeHtmlBasic(link)}">Provide a reference</a></p>
      <p>This link expires on ${escapeHtmlBasic(expiresOn)}.</p>
      <p>Thank you,<br/>ShelterLink</p>
    `
  );
}

function ensureAuth(req, res) {
  if (!req.session || !req.session.userId) {
    res.status(401).json({ error: 'Unauthorized' });
    return false;
  }
  return true;
}

function buildReferenceLink(token) {
  const base = (process.env.APP_URL || '').replace(/\/$/, '');
  const path = `/pages/public/reference.html?token=${encodeURIComponent(token)}`;
  return base ? `${base}${path}` : path;
}

async function requestReference(req, res) {
  try {
    if (!isStaffOrAdmin(req)) {
      return res.status(403).json({ error: 'Forbidden' });
    }
    const userId = Number(req.params.userId || req.body?.user_id);
    const { referee_name, referee_email, referee_relationship } = req.body || {};
    if (!userId || !Number.isFinite(userId)) {
      return res.status(400).json({ error: 'userId is required' });
    }
    if (!referee_name || !referee_email) {
      return res.status(400).json({ error: 'referee_name and referee_email are required' });
    }
    if (!Vetting.normalizeRefereeEmail(referee_email)) {
      return res.status(400).json({ error: 'A valid referee_email is required' });
    }

    const volunteer = await User.findById(userId);
    if (!volunteer) {
      return res.status(404).json({ error: 'Volunteer not found' });
    }

    const { reference, token } = await Vetting.createReferenceRequest({
      userId,
      refereeName: referee_name,
      refereeEmail: referee_email,
      refereeRelationship: referee_relationship || null,
      requestedBy: req.session?.userId || null,
    });

    const link = buildReferenceLink(token);
    try {
      await deliverReferenceEmail({
        refereeEmail: reference.referee_email,
        refereeName: reference.referee_name,
        volunteer,
        link,
        expiresAt: reference.expires_at,
      });
    } catch (emailError) {
      console.error('[Vetting] reference email failed:', emailError.message);
      await Vetting.markReferenceUnsent(reference.id);
      return res.status(502).json({ error: 'The email did not go out. Check the address, then send it again.', link_sent: false });
    }

    try {
      await recordAudit(req, {
        action: 'volunteer.reference.request',
        entityType: 'volunteer',
        entityId: userId,
        detail: { reference_id: reference.id },
      });
      if (res.locals) res.locals.auditWritten = true;
    } catch (auditError) {
      console.error('[Vetting] reference audit failed:', auditError.message);
    }

    return res.status(201).json({ reference, link_sent: true });
  } catch (error) {
    console.error('[Vetting] requestReference error:', error.message);
    if (error.statusCode) return res.status(error.statusCode).json({ error: error.message });
    if (error.status === 404) return res.status(404).json({ error: 'Not found' });
    return res.status(500).json({ error: 'Internal server error' });
  }
}

/**
 * Staff explicit-click send for an applicant-nominated (pending) or expired
 * reference. Issues a 14-day token and emails the referee. Email only, no SMS.
 */
async function sendReferenceRequest(req, res) {
  try {
    if (!isStaffOrAdmin(req)) {
      return res.status(403).json({ error: 'Forbidden' });
    }
    const userId = Number(req.params.userId);
    const refId = Number(req.params.id);
    if (!Number.isFinite(userId) || !Number.isFinite(refId)) {
      return res.status(400).json({ error: 'Valid userId and reference id are required' });
    }

    const volunteer = await User.findById(userId);
    if (!volunteer) {
      return res.status(404).json({ error: 'Volunteer not found' });
    }

    const existing = await Vetting.findReferenceById(refId);
    if (!existing || Number(existing.user_id) !== userId) {
      return res.status(404).json({ error: 'Reference not found' });
    }

    const issued = await Vetting.issueReferenceRequest(refId, {
      requestedBy: req.session?.userId || null,
    });
    if (!issued.ok) {
      if (issued.error === 'not_found') {
        return res.status(404).json({ error: 'Reference not found' });
      }
      return res.status(409).json({
        error: 'Reference request has already been sent or answered',
      });
    }

    const link = buildReferenceLink(issued.token);
    try {
      await deliverReferenceEmail({
        refereeEmail: issued.reference.referee_email,
        refereeName: issued.reference.referee_name,
        volunteer,
        link,
        expiresAt: issued.reference.expires_at,
      });
    } catch (emailError) {
      console.error('[Vetting] sendReferenceRequest email failed:', emailError.message);
      await Vetting.markReferenceUnsent(refId);
      return res.status(502).json({ error: 'The email did not go out. Check the address, then send it again.', link_sent: false });
    }

    try {
      await recordAudit(req, {
        action: 'volunteer.reference.send',
        entityType: 'volunteer',
        entityId: userId,
        detail: { reference_id: issued.reference.id },
      });
      if (res.locals) res.locals.auditWritten = true;
    } catch (auditError) {
      console.error('[Vetting] reference send audit failed:', auditError.message);
    }

    return res.status(200).json({ reference: issued.reference, link_sent: true });
  } catch (error) {
    console.error('[Vetting] sendReferenceRequest error:', error.message);
    if (error.statusCode) return res.status(error.statusCode).json({ error: error.message });
    if (error.status === 404) return res.status(404).json({ error: 'Not found' });
    return res.status(500).json({ error: 'Internal server error' });
  }
}

/**
 * Applicant nominates a referee (name, email, optional relationship).
 * Never sends an email — staff decide when to send on an explicit click.
 */
async function nominateMyReference(req, res) {
  try {
    if (!ensureAuth(req, res)) return;
    const { referee_name, referee_email, referee_relationship } = req.body || {};
    const reference = await Vetting.nominateReference({
      userId: req.session.userId,
      refereeName: referee_name,
      refereeEmail: referee_email,
      refereeRelationship: referee_relationship || null,
    });
    return res.status(201).json({
      reference,
      message: 'Referee saved. Staff will decide when to send the reference request.',
    });
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json({ error: error.message });
    }
    console.error('[Vetting] nominateMyReference error:', error.message);
    if (error.status === 404) return res.status(404).json({ error: 'Not found' });
    return res.status(500).json({ error: 'Internal server error' });
  }
}

async function deleteMyPendingReference(req, res) {
  try {
    if (!ensureAuth(req, res)) return;
    const refId = Number(req.params.id);
    if (!Number.isFinite(refId) || refId <= 0) {
      return res.status(400).json({ error: 'Invalid reference id' });
    }
    const deleted = await Vetting.deletePendingReference(refId, req.session.userId);
    if (!deleted) {
      return res.status(404).json({ error: 'Unsent referee not found' });
    }
    return res.status(200).json({ deleted: true });
  } catch (error) {
    console.error('[Vetting] deleteMyPendingReference error:', error.message);
    if (error.status === 404) return res.status(404).json({ error: 'Not found' });
    return res.status(500).json({ error: 'Internal server error' });
  }
}

async function listVolunteerReferences(req, res) {
  try {
    if (!isStaffOrAdmin(req)) {
      return res.status(403).json({ error: 'Forbidden' });
    }
    const userId = Number(req.params.userId);
    const user = await User.findById(userId);
    if (!user) return res.status(404).json({ error: 'Not found' });
    const rows = await Vetting.listReferencesForUser(userId, { includeComments: true });
    return res.status(200).json(rows);
  } catch (error) {
    console.error('[Vetting] listVolunteerReferences error:', error.message);
    if (error.status === 404) return res.status(404).json({ error: 'Not found' });
    return res.status(500).json({ error: 'Internal server error' });
  }
}

async function listMyReferences(req, res) {
  try {
    if (!ensureAuth(req, res)) return;
    // Never include referee comments on volunteer-facing APIs.
    const rows = await Vetting.listReferencesForUser(req.session.userId, {
      includeComments: false,
    });
    return res.status(200).json(rows);
  } catch (error) {
    console.error('[Vetting] listMyReferences error:', error.message);
    if (error.status === 404) return res.status(404).json({ error: 'Not found' });
    return res.status(500).json({ error: 'Internal server error' });
  }
}

function checkVisibility(req) {
  const admin = isAdminUser(req);
  return { includeReference: admin, includeNotes: admin };
}

function storedText(value) {
  if (value == null) return '';
  return String(value);
}

async function listBackgroundChecks(req, res) {
  try {
    if (!isStaffOrAdmin(req)) {
      return res.status(403).json({ error: 'Forbidden' });
    }
    const userId = Number(req.params.userId);
    const user = await User.findById(userId);
    if (!user) return res.status(404).json({ error: 'Not found' });
    const rows = await Vetting.listBackgroundChecksForUser(userId, checkVisibility(req));
    return res.status(200).json(rows);
  } catch (error) {
    console.error('[Vetting] listBackgroundChecks error:', error.message);
    if (error.status === 404) return res.status(404).json({ error: 'Not found' });
    return res.status(500).json({ error: 'Internal server error' });
  }
}

async function listMyBackgroundChecks(req, res) {
  try {
    if (!ensureAuth(req, res)) return;
    const rows = await Vetting.listBackgroundChecksForUser(req.session.userId, {
      includeReference: true,
    });
    return res.status(200).json(rows);
  } catch (error) {
    console.error('[Vetting] listMyBackgroundChecks error:', error.message);
    if (error.status === 404) return res.status(404).json({ error: 'Not found' });
    return res.status(500).json({ error: 'Internal server error' });
  }
}

async function upsertBackgroundCheck(req, res) {
  try {
    if (!isStaffOrAdmin(req)) {
      return res.status(403).json({ error: 'Forbidden' });
    }
    const userId = Number(req.params.userId);
    const body = req.body || {};
    const checkType = Vetting.normalizeCheckType(body.check_type || body.checkType);
    if (!checkType) {
      return res.status(400).json({ error: 'Valid check_type is required' });
    }
    const user = await User.findById(userId);
    if (!user) return res.status(404).json({ error: 'Not found' });
    const status = Vetting.normalizeCheckStatus(body.status) || 'pending';
    const admin = isAdminUser(req);
    let referenceNumber = admin ? (body.reference_number || body.referenceNumber || null) : null;
    let notes = admin ? (body.notes || null) : null;
    const checkId = body.id ? Number(body.id) : null;
    let existing = null;
    if (checkId) {
      existing = await Vetting.findBackgroundCheckById(checkId, { full: true });
      if (!existing || Number(existing.user_id) !== userId) {
        return res.status(404).json({ error: 'Background check not found' });
      }
    }
    if (!admin) {
      referenceNumber = existing ? existing.reference_number : null;
      notes = existing ? existing.notes : null;
    }
    const row = await Vetting.upsertBackgroundCheck({
      id: checkId,
      userId,
      checkType,
      referenceNumber,
      issuedOn: body.issued_on || body.issuedOn || null,
      expiresOn: body.expires_on || body.expiresOn || null,
      status,
      notes,
      updatedBy: req.session.userId,
    });
    if (!row) {
      return res.status(404).json({ error: 'Background check not found' });
    }
    if (admin) {
      const referenceChanged = storedText(existing && existing.reference_number) !== storedText(referenceNumber);
      const notesChanged = storedText(existing && existing.notes) !== storedText(notes);
      if (referenceChanged || notesChanged) {
        try {
          await recordAudit(req, {
            action: 'background_check.sensitive_update',
            entityType: 'background_check',
            entityId: row.id,
            detail: {
              user_id: userId,
              reference_changed: referenceChanged,
              notes_changed: notesChanged,
            },
          });
        } catch (auditError) {
          console.error('[Vetting] sensitive audit failed:', auditError.message);
        }
      }
    }
    return res.status(body.id ? 200 : 201).json(Vetting.toSafeCheck(row, checkVisibility(req)));
  } catch (error) {
    console.error('[Vetting] upsertBackgroundCheck error:', error.message);
    return res.status(500).json({ error: error.message || 'Internal server error' });
  }
}

async function listExpiringChecks(req, res) {
  try {
    if (!isStaffOrAdmin(req)) {
      return res.status(403).json({ error: 'Forbidden' });
    }
    const rows = await Vetting.findChecksNeedingStaffWarning();
    return res.status(200).json(rows.map((row) => ({
      user_id: row.user_id,
      first_name: row.first_name,
      last_name: row.last_name,
      check_type: row.check_type,
      status: row.status,
      expires_on: row.expires_on,
    })));
  } catch (error) {
    console.error('[Vetting] listExpiringChecks error:', error.message);
    if (error.status === 404) return res.status(404).json({ error: 'Not found' });
    return res.status(500).json({ error: 'Internal server error' });
  }
}

async function getOnboardingChecklist(req, res) {
  try {
    if (!ensureAuth(req, res)) return;
    const checklist = await Vetting.getOnboardingChecklist(req.session.userId);
    return res.status(200).json(checklist);
  } catch (error) {
    console.error('[Vetting] getOnboardingChecklist error:', error.message);
    if (error.status === 404) return res.status(404).json({ error: 'Not found' });
    return res.status(500).json({ error: 'Internal server error' });
  }
}

async function getOnboardingPipeline(req, res) {
  try {
    if (!ensureAuth(req, res)) return;
    if (!isStaffOrAdmin(req)) {
      return res.status(403).json({ error: 'Forbidden' });
    }
    const pipeline = await Vetting.getOnboardingPipeline();
    return res.status(200).json(pipeline);
  } catch (error) {
    console.error('[Vetting] getOnboardingPipeline error:', error.message);
    if (error.status === 404) return res.status(404).json({ error: 'Not found' });
    return res.status(500).json({ error: 'Internal server error' });
  }
}

function buildAppLink(targetPath) {
  const safePath =
    typeof targetPath === 'string' && targetPath.startsWith('/') && !targetPath.startsWith('//')
      ? targetPath
      : '/pages/volunteer/dashboard.html';
  const base = (process.env.APP_URL || '').replace(/\/$/, '');
  return base ? `${base}${safePath}` : safePath;
}

/**
 * Staff explicit-click onboarding nudge for a non-ready applicant.
 * Email + push only (SMS remains disabled). Audited in audit_log with a 24h cooldown.
 */
async function sendOnboardingNudge(req, res) {
  try {
    if (!ensureAuth(req, res)) return;
    if (!isStaffOrAdmin(req)) {
      return res.status(403).json({ error: 'Forbidden' });
    }
    const userId = Number(req.params.userId);
    if (!Number.isInteger(userId) || userId <= 0) {
      return res.status(400).json({ error: 'Valid volunteer id is required' });
    }

    const entry = await Vetting.getOnboardingPipelineForUser(userId);
    if (!entry) {
      return res.status(404).json({ error: 'Volunteer not found' });
    }
    if (entry.visible_stage === 'ready') {
      return res.status(400).json({ error: 'This volunteer is already ready for shifts.' });
    }
    if (!entry.can_send_nudge) {
      return res.status(400).json({
        error: `This step is owned by ${entry.owner}. Open the volunteer record to continue.`,
      });
    }
    if (entry.recently_nudged) {
      return res.status(409).json({
        error: 'A nudge was already sent for this volunteer in the last 24 hours.',
      });
    }

    let recipient = null;
    let recipientRole = 'applicant';
    let forVolunteerName = null;
    if (entry.owner_role === 'buddy' && entry.buddy_user_id) {
      recipient = await User.findById(entry.buddy_user_id);
      recipientRole = 'buddy';
      forVolunteerName = entry.name;
    } else {
      recipient = await User.findById(userId);
    }
    if (!recipient) {
      return res.status(404).json({ error: 'Recipient not found' });
    }

    const targetPath = entry.nudge_target_path || '/pages/volunteer/dashboard.html';
    const nextStepText =
      recipientRole === 'buddy'
        ? entry.next_step
        : entry.volunteer_next_step || entry.next_step;

    const delivery = await notify.notifyOnboardingNudge(recipient, {
      stageLabel: entry.visible_stage_label,
      nextStep: nextStepText,
      link: buildAppLink(targetPath),
      targetPath,
      forVolunteerName,
    });

    const nudgedAt = new Date().toISOString();
    try {
      await recordAudit(req, {
        action: 'onboarding.pipeline.nudge',
        entityType: 'volunteer',
        entityId: String(userId),
        detail: {
          stage: entry.visible_stage,
          owner_role: entry.owner_role,
          recipient_role: recipientRole,
          recipient_user_id: Number(recipient.user_id),
          next_step: nextStepText,
          email_sent: delivery.email.sent,
          push_sent: delivery.push.sent,
        },
      });
      if (res.locals) res.locals.auditWritten = true;
    } catch (auditError) {
      console.error('[Vetting] onboarding nudge audit failed:', auditError.message);
    }

    const recipientLabel =
      recipientRole === 'buddy'
        ? entry.buddy_name || 'their assigned buddy'
        : entry.name;
    const message = delivery.delivered
      ? `Nudge sent to ${recipientLabel} for ${entry.visible_stage_label}.`
      : `Nudge recorded for ${recipientLabel} (email and push are not configured in this environment).`;

    return res.status(200).json({
      nudged: true,
      user_id: userId,
      stage: entry.visible_stage,
      stage_label: entry.visible_stage_label,
      owner: entry.owner,
      recipient_role: recipientRole,
      next_step: nextStepText,
      delivered: delivery.delivered,
      channels: {
        email: delivery.email,
        push: delivery.push,
        sms: delivery.sms,
      },
      nudged_at: nudgedAt,
      message,
    });
  } catch (error) {
    console.error('[Vetting] sendOnboardingNudge error:', error.message);
    if (error.status === 404) return res.status(404).json({ error: 'Not found' });
    return res.status(500).json({ error: 'Internal server error' });
  }
}

async function getPublicReference(req, res) {
  if (!currentShelterId() && !isBypass()) {
    return runWithoutShelter(() => getPublicReference(req, res));
  }
  try {
    const token = req.params.token;
    const row = await Vetting.findReferenceByToken(token);
    if (!row) {
      return res.status(404).json({ error: 'Reference request not found' });
    }
    if (row.status === 'expired' || (row.expires_at && new Date(row.expires_at) < new Date())) {
      return res.status(410).json({ error: 'This reference link has expired' });
    }
    if (row.status !== 'requested') {
      return res.status(410).json({ error: 'This reference has already been submitted' });
    }
    let shelterName = '';
    let hasLogo = false;
    let volunteerName = '';
    if (row.shelter_id) {
      const ctxData = await runWithShelter(row.shelter_id, async () => {
        const [shelters] = await pool.execute(
          `SELECT name, (logo IS NOT NULL AND octet_length(logo) > 0) AS has_logo
             FROM shelters WHERE id = ? LIMIT 1`,
          [row.shelter_id]
        );
        const [volRows] = await pool.execute(
          `SELECT first_name, last_name, name FROM users WHERE user_id = ? LIMIT 1`,
          [row.user_id]
        );
        return { brand: shelters[0] || null, vol: volRows[0] || null };
      });
      shelterName = ctxData.brand && ctxData.brand.name ? String(ctxData.brand.name) : '';
      hasLogo = Boolean(ctxData.brand && ctxData.brand.has_logo);
      if (ctxData.vol) {
        const full = `${ctxData.vol.first_name || ''} ${ctxData.vol.last_name || ''}`.trim();
        volunteerName = full || (ctxData.vol.name ? String(ctxData.vol.name) : '');
      }
    }
    return res.status(200).json({
      referee_name: row.referee_name,
      referee_relationship: row.referee_relationship,
      volunteer_name: volunteerName || null,
      expires_at: row.expires_at,
      status: row.status,
      shelter_name: shelterName,
      has_logo: hasLogo,
    });
  } catch (error) {
    console.error('[Vetting] getPublicReference error:', error.message);
    if (error.status === 404) return res.status(404).json({ error: 'Not found' });
    return res.status(500).json({ error: 'Internal server error' });
  }
}

async function submitPublicReference(req, res) {
  if (!currentShelterId() && !isBypass()) {
    return runWithoutShelter(() => submitPublicReference(req, res));
  }
  try {
    const token = req.params.token;
    const body = req.body || {};
    const declined = Boolean(body.declined);
    const raw = body.is_suitable ?? body.isSuitable;
    // Tri-state: undefined/null (field omitted) must stay distinct from an
    // explicit "0"/false — the former is "no answer", not "not suitable".
    const isSuitable =
      raw === true || raw === 1 || raw === '1'
        ? true
        : raw === false || raw === 0 || raw === '0'
          ? false
          : null;

    const result = await Vetting.submitReferenceResponse(token, {
      declined,
      isSuitable: declined ? null : isSuitable,
      comments: body.comments || null,
    });

    if (!result.ok) {
      const map = {
        not_found: [404, 'Reference request not found'],
        expired: [410, 'This reference link has expired'],
        already_responded: [410, 'This reference has already been submitted'],
      };
      const [code, message] = map[result.error] || [400, 'Unable to submit reference'];
      return res.status(code).json({ error: message });
    }

    return res.status(200).json({ message: 'Thank you. Your reference has been recorded.' });
  } catch (error) {
    console.error('[Vetting] submitPublicReference error:', error.message);
    if (error.status === 404) return res.status(404).json({ error: 'Not found' });
    return res.status(500).json({ error: 'Internal server error' });
  }
}

async function getPublicReferenceLogo(req, res) {
  if (!currentShelterId() && !isBypass()) {
    return runWithoutShelter(() => getPublicReferenceLogo(req, res));
  }
  try {
    const row = await Vetting.findReferenceByToken(req.params.token);
    if (!row || !row.shelter_id) return res.status(404).json({ error: 'Not found' });
    const logo = await runWithShelter(row.shelter_id, async () => {
      const [shelters] = await pool.execute(
        'SELECT logo, logo_mime FROM shelters WHERE id = ? LIMIT 1',
        [row.shelter_id]
      );
      return shelters[0] || null;
    });
    const mime = String(logo && logo.logo_mime || '').toLowerCase();
    if (!logo || !logo.logo || !['image/jpeg', 'image/png'].includes(mime)) {
      return res.status(404).json({ error: 'Not found' });
    }
    res.setHeader('Content-Type', mime);
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    return res.status(200).send(logo.logo);
  } catch (error) {
    console.error('[Vetting] getPublicReferenceLogo error:', error.message);
    if (error.status === 404) return res.status(404).json({ error: 'Not found' });
    return res.status(500).json({ error: 'Internal server error' });
  }
}

module.exports = {
  requestReference,
  sendReferenceRequest,
  nominateMyReference,
  deleteMyPendingReference,
  listVolunteerReferences,
  listMyReferences,
  listBackgroundChecks,
  listMyBackgroundChecks,
  listExpiringChecks,
  upsertBackgroundCheck,
  getOnboardingChecklist,
  getOnboardingPipeline,
  sendOnboardingNudge,
  getPublicReference,
  getPublicReferenceLogo,
  submitPublicReference,
};
