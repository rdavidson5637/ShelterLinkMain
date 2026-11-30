'use strict';

const express = require('express');
const { isAuthenticated, requireStaff } = require('../middleware/auth');
const { auditMutations } = require('../middleware/auditLog');
const { validateBody, positiveParam } = require('../middleware/validate');
const { bodies } = require('../validation/bodies');
const {
  listPatterns,
  getPattern,
  createPattern,
  updatePattern,
  archivePattern,
  generateForPattern,
  generateAllActive,
} = require('../controllers/shiftPatternController');

const router = express.Router();
router.param('id', positiveParam('id'));

router.use(auditMutations);
router.use(isAuthenticated, requireStaff);

router.get('/', listPatterns);
router.post('/', validateBody(bodies.shiftPatternCreate), createPattern);
router.post('/generate', validateBody(bodies.empty), generateAllActive);
router.get('/:id', getPattern);
router.put('/:id', validateBody(bodies.shiftPatternUpdate), updatePattern);
router.post('/:id/generate', validateBody(bodies.empty), generateForPattern);
router.post('/:id/archive', validateBody(bodies.empty), archivePattern);

module.exports = router;
