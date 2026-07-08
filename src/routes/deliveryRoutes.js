"use strict";

const express = require("express");
const deliveryController = require("../controllers/deliveryController");

const router = express.Router();

// Public endpoints
router.get("/serviceability/:pincode", deliveryController.checkServiceabilityController);
router.post("/webhook", deliveryController.webhookController);

module.exports = router;