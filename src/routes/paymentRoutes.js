"use strict";

const express = require("express");
const { requireAuth } = require("../middleware/auth");
const paymentController = require("../controllers/paymentController");

const router = express.Router();

// Authenticated routes
router.post("/create-order", requireAuth, paymentController.createRazorpayOrderController);
router.post("/verify", requireAuth, paymentController.verifyPaymentController);
router.post("/failed", requireAuth, paymentController.paymentFailedController);
router.post("/cancelled", requireAuth, paymentController.paymentCancelledController);
router.post("/refund", requireAuth, paymentController.requestRefundController);

// Webhook (no auth, raw body handled in app)
router.post("/webhook", paymentController.webhookController);

module.exports = router;