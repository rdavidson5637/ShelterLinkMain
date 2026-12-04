'use strict';

const express = require('express');
const { isAuthenticated, requireStaff } = require('../middleware/auth');
const { validateQuery, positiveParam } = require('../middleware/validate');
const { queries } = require('../validation/bodies');
const {
  getMyGates,
  getVolunteerGates,
  getBlocked,
} = require('../controllers/trainingGatesController');

const router = express.Router();
router.param('userId', positiveParam('userId'));

// Read-only. No route here awards, clears or waives a gate.
router.get('/me', isAuthenticated, validateQuery(queries.trainingGates), getMyGates);
router.get('/blocked', isAuthenticated, requireStaff, validateQuery(queries.trainingGates), getBlocked);
router.get(
  '/volunteers/:userId',
  isAuthenticated,
  requireStaff,
  validateQuery(queries.trainingGates),
  getVolunteerGates
);

module.exports = router;
