"use strict";

const store = require("../../lib/store");
const delhivery = require("../../lib/delhivery");
const config = require("../config");
const logger = require("../utils/logger");

// Webhook for delivery updates
function webhookController(req, res) {
  const expectedKey = process.env.DELHIVERY_WEBHOOK_SECRET || config.get("delivery.deliveryApiKey");
  if (expectedKey) {
    const provided = req.headers["x-delivery-key"] || req.query.key;
    if (provided !== expectedKey) {
      return res.status(401).json({ success: false, message: "Unauthorized" });
    }
  }
  const order = store.getOrders().find(o => o._id === req.body.orderId);
  if (order) {
    const syncShipmentFields = require("./orderController").syncShipmentFields; // reuse
    syncShipmentFields(order, {
      courierPartner: req.body.provider || "Delhivery",
      trackingNumber: req.body.trackingNumber || req.body.waybill,
      waybill: req.body.waybill || req.body.trackingNumber,
      shipmentId: req.body.shipmentId,
      shipmentStatus: delhivery.normalizeStatus(req.body.status || "in_transit"),
      rawStatus: req.body.status,
      estimatedDeliveryDate: req.body.estimatedDeliveryDate,
      timeline: req.body.timeline,
    });
    store.saveOrders();
  }
  return res.json({ success: true, order });
}

// Check serviceability for a PIN code
async function checkServiceabilityController(req, res) {
  const pincode = String(req.params.pincode || "").replace(/\D/g, "").slice(0, 6);
  if (!/^\d{6}$/.test(pincode)) {
    return res.status(400).json({ success: false, message: "Enter a valid 6-digit PIN code." });
  }
  if (!delhivery.configured()) {
    return res.status(503).json({ success: false, available: false, message: "Delivery validation is temporarily unavailable." });
  }
  try {
    const serviceability = await delhivery.checkServiceability(pincode);
    return res.json({
      success: true,
      available: serviceability.serviceable,
      ...serviceability,
      message: serviceability.serviceable
        ? "Delivery is available for this PIN code."
        : "We do not currently deliver to this PIN code.",
    });
  } catch (err) {
    logger.error(`[delhivery] Serviceability check failed for ${pincode}: ${err.message}`);
    return res.status(502).json({ success: false, available: false, message: "Could not verify delivery right now. Please try again." });
  }
}

module.exports = {
  webhookController,
  checkServiceabilityController,
};