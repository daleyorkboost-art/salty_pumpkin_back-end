"use strict";

const express = require("express");
const { requireAuth } = require("../middleware/auth");
const { validate } = require("../middleware/validation");
const orderSchemas = require("../validators/orderSchemas");
const orderController = require("../controllers/orderController");

const router = express.Router();

router.post("/quote", requireAuth, validate(orderSchemas.quoteOrder), orderController.getQuote);
router.post("/", requireAuth, validate(orderSchemas.createOrder), orderController.createOrder);
router.get("/my", requireAuth, orderController.getMyOrders);
router.get("/track", validate(orderSchemas.trackOrder, "query"), orderController.trackOrder);
router.get("/:orderId", requireAuth, orderController.getOrder);
router.post("/:orderId/requests", requireAuth, orderController.createRequest);
router.post("/:orderId/tracking/refresh", requireAuth, orderController.refreshTracking);
router.get("/:orderId/invoice", requireAuth, orderController.getInvoice);

module.exports = router;