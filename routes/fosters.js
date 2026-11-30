'use strict';

const express = require('express');
const { isAuthenticated, requireStaff } = require('../middleware/auth');
const { auditMutations } = require('../middleware/auditLog');
const {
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
} = require('../controllers/fosterController');

const { validateBody, validateQuery, positiveParam } = require('../middleware/validate');
const { bodies, queries } = require('../validation/bodies');

const router = express.Router();
router.param('id', positiveParam('id'));
router.param('offerId', positiveParam('offerId'));
router.param('userId', positiveParam('userId'));

// Volunteer self-service (sees and edits only their own record)
router.get('/emergency-phone', isAuthenticated, getEmergencyPhone);
router.get('/my-home', isAuthenticated, getMyFosterHome);
router.put('/my-home', isAuthenticated, validateBody(bodies.fosterHomeOffer), saveMyFosterHome);
router.post('/my-home/withdraw', isAuthenticated, validateBody(bodies.empty), withdrawMyFosterHome);
router.get('/matching', isAuthenticated, listMatching);
router.get('/my-placements', isAuthenticated, listMyPlacements);
router.post('/placements/:id/check-in', isAuthenticated, validateBody(bodies.fosterCheckIn), logCheckIn);

// Staff review and per-shelter approval of foster homes
router.get('/homes', isAuthenticated, requireStaff, validateQuery(queries.fosterHomes), listFosterHomes);
router.get('/homes/:userId', isAuthenticated, requireStaff, getFosterHome);
router.put(
  '/homes/:userId/review',
  isAuthenticated,
  requireStaff,
  auditMutations,
  validateBody(bodies.fosterHomeReview),
  reviewFosterHome
);

// Staff placements (record direct placements with start/end dates, list, and end)
router.get(
  '/placements',
  isAuthenticated,
  requireStaff,
  validateQuery(queries.fosterPlacements),
  listActivePlacements
);
router.post(
  '/placements',
  isAuthenticated,
  requireStaff,
  auditMutations,
  validateBody(bodies.fosterPlacementCreate),
  createPlacement
);
router.post(
  '/placements/:id/end',
  isAuthenticated,
  requireStaff,
  auditMutations,
  validateBody(bodies.fosterPlacementEnd),
  endPlacement
);

// Staff foster requests and volunteer offers
router.get('/requests', isAuthenticated, requireStaff, validateQuery(queries.status), listRequests);
router.post('/requests', isAuthenticated, requireStaff, auditMutations, validateBody(bodies.fosterRequest), createRequest);
router.get('/requests/:id', isAuthenticated, requireStaff, getRequest);
router.put('/requests/:id', isAuthenticated, requireStaff, auditMutations, validateBody(bodies.fosterRequest), updateRequest);
router.post(
  '/requests/:id/cancel',
  isAuthenticated,
  requireStaff,
  auditMutations,
  validateBody(bodies.empty),
  cancelRequest
);
router.get('/requests/:id/offers', isAuthenticated, requireStaff, listOffers);
router.post('/requests/:id/offers', isAuthenticated, validateBody(bodies.fosterOffer), createOffer);

router.post(
  '/offers/:offerId/confirm',
  isAuthenticated,
  requireStaff,
  auditMutations,
  validateBody(bodies.fosterOfferConfirm),
  confirmOffer
);

module.exports = router;
