'use strict';

/**
 * POST /api/admin/volunteers/:userId/password-link  (admin only)
 *
 * A one-time link a volunteer can use to set a new password, for an admin to
 * pass on by phone or text when email is off or not getting through. It uses
 * the forgotten-password token: only a hash is stored, it works once, and
 * using it signs the volunteer out everywhere.
 *
 * Whoever holds the link can take over the account, so:
 * - volunteers of this shelter only, never staff, admins or platform owners,
 *   including someone who is staff or an admin at another shelter
 * - the link is shown once, never logged, and lasts 24 hours
 * - every link is written to the audit log, without the link
 */

const { pool } = require('../config/database');
const { currentShelterId, runWithoutShelter } = require('../utils/shelterContext');
const { createResetToken, productionResetBaseUrl } = require('../utils/resetToken');
const { isPlatformOwnerUser } = require('../middleware/platformOwner');
const { recordAudit } = require('../middleware/auditLog');

const LINK_TTL_HOURS = 24;

async function hasStaffAccessElsewhere(userId) {
  const [rows] = await runWithoutShelter(() => pool.execute(
    `SELECT id FROM memberships WHERE user_id = ? AND role <> 'volunteer' LIMIT 1`,
    [userId]
  ));
  return rows.length > 0;
}

async function createPasswordLink(req, res) {
  try {
    const shelterId = currentShelterId();
    const userId = Number(req.params.userId);
    if (!shelterId) return res.status(403).json({ error: 'Forbidden' });

    const baseUrl = productionResetBaseUrl();
    if (!baseUrl) {
      return res.status(409).json({ error: 'Password links need an https APP_URL before they can be made.' });
    }

    const [rows] = await pool.execute(
      `SELECT user_id FROM users WHERE user_id = ? AND shelter_id = ? AND role = 'volunteer' LIMIT 1`,
      [userId, shelterId]
    );
    if (!rows.length) return res.status(404).json({ error: 'Volunteer not found' });
    if ((await isPlatformOwnerUser(userId)) || (await hasStaffAccessElsewhere(userId))) {
      return res.status(403).json({ error: 'This person has to reset their own password by email.' });
    }

    const { raw, hash } = createResetToken();
    const expires = new Date(Date.now() + LINK_TTL_HOURS * 60 * 60 * 1000);

    // Written first: if it cannot be recorded, no link is made.
    await recordAudit(req, {
      action: 'volunteer.password_link.create',
      entityType: 'volunteer',
      entityId: userId,
      detail: { expires_in_hours: LINK_TTL_HOURS },
    });
    if (res.locals) res.locals.auditWritten = true;

    const [update] = await pool.execute(
      `UPDATE users SET reset_token = ?, reset_token_expires = ?
       WHERE user_id = ? AND shelter_id = ? AND role = 'volunteer'`,
      [hash, expires, userId, shelterId]
    );
    if (!update || !update.affectedRows) return res.status(404).json({ error: 'Volunteer not found' });

    return res.status(201).json({
      link: `${baseUrl}/reset-password.html?token=${raw}`,
      expires_in_hours: LINK_TTL_HOURS,
    });
  } catch (error) {
    console.error('[PasswordLink] error:', error.message);
    if (error.status === 404) return res.status(404).json({ error: 'Not found' });
    return res.status(500).json({ error: 'Internal server error' });
  }
}

module.exports = { LINK_TTL_HOURS, createPasswordLink };
