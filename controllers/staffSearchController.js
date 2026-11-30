'use strict';

/**
 * Staff search controller (SL-DAY-26).
 * Read-only search across volunteers, shifts, animals, and events within the
 * authenticated staff member's own shelter only.
 */

const StaffSearch = require('../models/StaffSearch');
const { isStaffOrAdmin } = require('../middleware/auth');

async function searchStaff(req, res) {
  try {
    if (!req.session || !req.session.userId) {
      return res.status(401).json({ error: 'Unauthorized' });
    }
    if (!isStaffOrAdmin(req)) {
      return res.status(403).json({ error: 'Forbidden' });
    }

    const q = req.query && req.query.q != null ? req.query.q : '';
    const limit = req.query && req.query.limit != null ? req.query.limit : undefined;
    const result = await StaffSearch.search({ q, limit });
    return res.status(200).json(result);
  } catch (error) {
    if (error && (error.status === 400 || error.status === 403 || error.status === 404)) {
      return res.status(error.status).json({ error: error.message });
    }
    console.error('[StaffSearch] searchStaff error:', error && error.message ? error.message : error);
    return res.status(500).json({ error: 'Internal server error' });
  }
}

module.exports = {
  searchStaff,
};
