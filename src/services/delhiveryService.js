"use strict";

const store = require("../../lib/store");
const delhivery = require("../../lib/delhivery");
const logger = require("../utils/logger");

let syncTimer = null;

/**
 * Synchronises tracking information for all active orders that have a waybill.
 * Runs periodically based on DELHIVERY_SYNC_INTERVAL_MINUTES env (default 30 min).
 */
async function syncShipments() {
  if (!delhivery.configured()) {
    logger.debug("Delhivery not configured, skipping shipment sync.");
    return;
  }

  const activeOrders = store.getOrders().filter(
    order =>
      (order.waybill || order.trackingNumber) &&
      !["delivered", "cancelled", "rto"].includes(order.shipmentStatus)
  );

  if (activeOrders.length === 0) {
    logger.debug("No active shipments to sync.");
    return;
  }

  logger.info(`Syncing ${activeOrders.length} active shipments...`);

  // Import sync helper from order controller (to avoid duplication)
  const { refreshDelhiveryShipment } = require("../controllers/orderController");

  for (const order of activeOrders.slice(0, 50)) { // Limit to 50 per run
    try {
      await refreshDelhiveryShipment(order);
      // Small delay to avoid rate limiting
      await new Promise(resolve => setTimeout(resolve, 500));
    } catch (err) {
      order.shipmentError = err.message;
      order.shipmentLastSyncTime = new Date().toISOString();
      store.saveOrders();
      logger.error(`[delhivery] Scheduled sync failed for ${order.orderNumber}: ${err.message}`);
    }
  }
}

/**
 * Starts the background shipment sync timer.
 * The interval is determined by the environment variable
 * DELHIVERY_SYNC_INTERVAL_MINUTES (default 30 minutes).
 */
function startShipmentSync() {
  if (syncTimer) {
    clearInterval(syncTimer);
  }

  const intervalMinutes = Math.max(5, Number(process.env.DELHIVERY_SYNC_INTERVAL_MINUTES || 30));
  const intervalMs = intervalMinutes * 60 * 1000;

  logger.info(`Starting shipment sync every ${intervalMinutes} minutes.`);
  syncTimer = setInterval(syncShipments, intervalMs);
  syncTimer.unref(); // Allow Node to exit even if timer is running

  // Run once immediately
  syncShipments().catch(err => logger.error(`Initial sync failed: ${err.message}`));
}

/**
 * Stops the background sync timer.
 */
function stopShipmentSync() {
  if (syncTimer) {
    clearInterval(syncTimer);
    syncTimer = null;
    logger.info("Shipment sync stopped.");
  }
}

module.exports = {
  startShipmentSync,
  stopShipmentSync,
  syncShipments,
};