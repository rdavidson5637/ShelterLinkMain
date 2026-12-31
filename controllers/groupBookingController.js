'use strict';

const GroupBooking = require('../models/GroupBooking');
const Opportunity = require('../models/Opportunity');
const {
  sendGroupBookingReceived,
  sendGroupBookingConfirmed,
  sendGroupBookingDeclined,
} = require('../utils/emailService');
const { isStaffOrAdmin } = require('../middleware/auth');
const { runWithShelter } = require('../utils/shelterContext');
const { publicShelterId } = require('../middleware/shelter');

const MAX_GROUP_SIZE = 40;
const MAX_NAME_LENGTH = 120;
const MAX_NOTES_LENGTH = 1000;
const MIN_SUBMIT_MS = 3000;
const MAX_FORM_AGE_MS = 12 * 60 * 60 * 1000;

function stripControls(value) {
  return String(value || '').replace(/[\u0000-\u001F\u007F]/g, '').trim();
}

function honeypotTripped(body) {
  return stripControls(body.fax_extension || '').length > 0;
}

function formTimingError(body) {
  const started = Number(body.started_at);
  if (!Number.isFinite(started)) return 'Reload the page and try again.';
  const elapsed = Date.now() - started;
  if (elapsed < MIN_SUBMIT_MS) return 'Please wait a moment and try again.';
  if (elapsed > MAX_FORM_AGE_MS) return 'This form has expired. Reload the page and try again.';
  return null;
}

function ensureStaff(req, res) {
  if (!req.session || !req.session.userId) {
    res.status(401).json({ error: 'Unauthorized' });
    return false;
  }
  if (!isStaffOrAdmin(req)) {
    res.status(403).json({ error: 'Forbidden' });
    return false;
  }
  return true;
}

function isValidEmail(value) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(value || '').trim());
}

// Public form. shelter_slug (or ?shelter=) names the shelter; the
// opportunity is then looked up inside that shelter only, so a slug B form
// can never book a shelter A shift.
async function createGroupBooking(req, res) {
  let shelterId;
  try {
    shelterId = await publicShelterId(req);
  } catch (error) {
    console.error('[GroupBooking] shelter lookup error:', error.message);
    return res.status(500).json({ error: 'Internal server error' });
  }
  if (!shelterId) return res.status(404).json({ error: 'Opportunity not found or not open' });
  return runWithShelter(shelterId, () => createGroupBookingInShelter(req, res));
}

async function createGroupBookingInShelter(req, res) {
  try {
    const {
      opportunity_id: opportunityId,
      group_name: groupName,
      contact_name: contactName,
      contact_email: contactEmail,
      size,
      notes,
    } = req.body || {};

    if (!opportunityId || !groupName || !contactName || !contactEmail || size == null) {
      return res.status(400).json({
        error: 'opportunity_id, group_name, contact_name, contact_email, and size are required',
      });
    }

    const groupSize = Number(size);
    if (!Number.isInteger(groupSize) || groupSize < 1) {
      return res.status(400).json({ error: 'size must be a positive integer' });
    }
    if (groupSize > MAX_GROUP_SIZE) {
      return res.status(400).json({ error: `size cannot exceed ${MAX_GROUP_SIZE}` });
    }

    if (/[\u0000-\u001F\u007F]/.test(String(contactEmail)) || !isValidEmail(stripControls(contactEmail))) {
      return res.status(400).json({ error: 'contact_email is invalid' });
    }

    const cleanGroup = stripControls(groupName);
    const cleanContact = stripControls(contactName);
    const cleanEmail = stripControls(contactEmail).toLowerCase();
    const cleanNotes = notes == null ? '' : stripControls(notes);
    if (!cleanGroup || !cleanContact || !cleanEmail) {
      return res.status(400).json({
        error: 'opportunity_id, group_name, contact_name, contact_email, and size are required',
      });
    }
    if (cleanGroup.length > MAX_NAME_LENGTH || cleanContact.length > MAX_NAME_LENGTH) {
      return res.status(400).json({ error: 'Name is too long' });
    }
    if (cleanNotes.length > MAX_NOTES_LENGTH) {
      return res.status(400).json({ error: 'Notes are too long' });
    }

    if (honeypotTripped(req.body || {})) {
      return res.status(400).json({ error: 'Unable to submit this request.' });
    }
    const timingError = formTimingError(req.body || {});
    if (timingError) return res.status(400).json({ error: timingError });

    const opportunity = await Opportunity.findById(opportunityId);
    if (!opportunity || opportunity.status !== 'open') {
      return res.status(404).json({ error: 'Opportunity not found or not open' });
    }

    if (Opportunity.hasFinished(opportunity)) {
      return res.status(400).json({ error: 'This shift has already finished.' });
    }

    const maxVolunteers = Number(opportunity.max_volunteers);
    if (Number.isFinite(maxVolunteers) && maxVolunteers > 0) {
      const current = await Opportunity.getCurrentCapacity(opportunityId);
      if (current + groupSize > maxVolunteers) {
        return res.status(400).json({
          error: 'Not enough spots remaining for this group size',
          capacity: current,
          remaining: Math.max(maxVolunteers - current, 0),
          group_size: groupSize,
        });
      }
    }

    const booking = await GroupBooking.create({
      opportunityId: Number(opportunityId),
      groupName: cleanGroup,
      contactName: cleanContact,
      contactEmail: cleanEmail,
      size: groupSize,
      notes: cleanNotes || null,
    });

    try {
      await sendGroupBookingReceived(booking.contact_email, {
        contactName: booking.contact_name,
        groupName: booking.group_name,
        opportunityTitle: booking.opportunity_title,
        size: booking.size,
      });
    } catch (emailError) {
      console.error('[GroupBooking] create email error:', emailError.message);
    }

    return res.status(201).json(booking);
  } catch (error) {
    console.error('[GroupBooking] createGroupBooking error:', error.message);
    if (error.status === 404) return res.status(404).json({ error: 'Not found' });
    return res.status(500).json({ error: 'Internal server error' });
  }
}

async function listGroupBookings(req, res) {
  try {
    if (!ensureStaff(req, res)) return;
    const status = req.query.status || null;
    const rows = await GroupBooking.findAll({ status });
    return res.status(200).json(rows);
  } catch (error) {
    console.error('[GroupBooking] listGroupBookings error:', error.message);
    if (error.status === 404) return res.status(404).json({ error: 'Not found' });
    return res.status(500).json({ error: 'Internal server error' });
  }
}

async function confirmGroupBooking(req, res) {
  try {
    if (!ensureStaff(req, res)) return;
    const { id } = req.params;
    const booking = await GroupBooking.findById(id);
    if (!booking) {
      return res.status(404).json({ error: 'Group booking not found' });
    }
    if (booking.status === 'confirmed') {
      return res.status(200).json(booking);
    }
    if (booking.status === 'cancelled') {
      return res.status(400).json({ error: 'Cancelled bookings cannot be confirmed' });
    }

    const opportunity = await Opportunity.findById(booking.opportunity_id);
    if (!opportunity) {
      return res.status(404).json({ error: 'Opportunity not found' });
    }

    const maxVolunteers = Number(opportunity.max_volunteers);
    if (Number.isFinite(maxVolunteers) && maxVolunteers > 0) {
      const current = await Opportunity.getCurrentCapacity(booking.opportunity_id);
      if (current + Number(booking.size) > maxVolunteers) {
        return res.status(400).json({
          error: 'Confirming this group would exceed opportunity capacity',
          capacity: current,
          max_volunteers: maxVolunteers,
          group_size: booking.size,
        });
      }
    }

    const updated = await GroupBooking.confirmWithSeats(id, booking.opportunity_id, booking.size);
    if (updated?.full) {
      return res.status(400).json({ error: 'Confirming this group would exceed opportunity capacity' });
    }
    if (!updated) {
      return res.status(409).json({ error: 'This booking has just been changed by someone else. Reload the page.' });
    }

    try {
      await sendGroupBookingConfirmed(updated.contact_email, {
        contactName: updated.contact_name,
        groupName: updated.group_name,
        opportunityTitle: updated.opportunity_title,
        startDate: updated.opportunity_start_date,
      });
    } catch (emailError) {
      console.error('[GroupBooking] confirm email error:', emailError.message);
    }

    return res.status(200).json(updated);
  } catch (error) {
    console.error('[GroupBooking] confirmGroupBooking error:', error.message);
    if (error.status === 404) return res.status(404).json({ error: 'Not found' });
    return res.status(500).json({ error: 'Internal server error' });
  }
}

async function declineGroupBooking(req, res) {
  try {
    if (!ensureStaff(req, res)) return;
    const { id } = req.params;
    const booking = await GroupBooking.findById(id);
    if (!booking) {
      return res.status(404).json({ error: 'Group booking not found' });
    }
    if (booking.status === 'cancelled') {
      return res.status(200).json(booking);
    }

    const updated = await GroupBooking.updateStatus(id, 'cancelled');

    try {
      await sendGroupBookingDeclined(updated.contact_email, {
        contactName: updated.contact_name,
        groupName: updated.group_name,
        opportunityTitle: updated.opportunity_title,
      });
    } catch (emailError) {
      console.error('[GroupBooking] decline email error:', emailError.message);
    }

    return res.status(200).json(updated);
  } catch (error) {
    console.error('[GroupBooking] declineGroupBooking error:', error.message);
    if (error.status === 404) return res.status(404).json({ error: 'Not found' });
    return res.status(500).json({ error: 'Internal server error' });
  }
}

module.exports = {
  createGroupBooking,
  listGroupBookings,
  confirmGroupBooking,
  declineGroupBooking,
};
