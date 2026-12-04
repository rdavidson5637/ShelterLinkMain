'use strict';

const express = require('express');
const { isAuthenticated, requireStaff } = require('../middleware/auth');
const { validateBody, validateQuery } = require('../middleware/validate');
const { bodies, queries } = require('../validation/bodies');
const {
  getMyCheckin,
  submitMyCheckin,
  dismissMyCheckin,
  listCheckins,
} = require('../controllers/volunteerCheckinController');

// SL-DAY-28: optional volunteer feedback check-ins. In-app only.
const router = express.Router();

router.get('/me', isAuthenticated, getMyCheckin);

router.post(
  '/me',
  isAuthenticated,
  validateBody(bodies.volunteerCheckinSubmit),
  submitMyCheckin
);

router.post('/me/dismiss', isAuthenticated, dismissMyCheckin);

router.get(
  '/',
  isAuthenticated,
  requireStaff,
  validateQuery(queries.volunteerCheckins),
  listCheckins
);

module.exports = router;
