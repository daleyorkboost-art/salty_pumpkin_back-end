"use strict";

const crypto = require("crypto");
const { getClient, isConfigured } = require("../config/razorpay");
const config = require("../config");
const logger = require("../utils/logger");

/**
 * Creates a Razorpay order.
 *
 * @param {Object} payload - Order payload (amount, currency, receipt, etc.).
 * @returns {Object} Razorpay order object.
 * @throws {Error} If Razorpay is not configured or the API call fails.
 */
async function createOrder(payload) {
  const client = getClient();
  if (!client) {
    logger.error("Razorpay client not available");
    throw new Error("Razorpay is not configured.");
  }
  try {
    const order = await client.orders.create(payload);
    logger.info(`Razorpay order created: ${order.id}`);
    return order;
  } catch (err) {
    logger.error(`Razorpay order creation failed: ${err.message}`);
    throw err;
  }
}

/**
 * Verifies the Razorpay payment signature.
 *
 * @param {string} orderId - Razorpay order ID.
 * @param {string} paymentId - Razorpay payment ID.
 * @param {string} signature - Signature from Razorpay.
 * @returns {boolean} True if the signature is valid, false otherwise.
 */
function verifySignature(orderId, paymentId, signature) {
  const secret = config.get("payments.razorpayWebhookSecret") || config.get("payments.webhookSecret");
  if (!secret) {
    logger.warn("Razorpay webhook secret not configured, signature verification disabled.");
    return false;
  }
  try {
    const expected = crypto
      .createHmac("sha256", secret)
      .update(`${orderId}|${paymentId}`)
      .digest("hex");
    return crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(signature));
  } catch (err) {
    logger.error(`Signature verification error: ${err.message}`);
    return false;
  }
}

/**
 * Processes a refund for a Razorpay payment.
 *
 * @param {string} paymentId - Razorpay payment ID.
 * @param {number} [amount] - Amount to refund in paise (optional, full refund if omitted).
 * @returns {Object} Razorpay refund object.
 * @throws {Error} If Razorpay is not configured or the refund fails.
 */
async function refundPayment(paymentId, amount) {
  const client = getClient();
  if (!client) {
    logger.error("Razorpay client not available for refund");
    throw new Error("Razorpay is not configured.");
  }
  try {
    const refund = await client.payments.refund(paymentId, amount ? { amount } : {});
    logger.info(`Refund processed for payment ${paymentId}, refund ID: ${refund.id}`);
    return refund;
  } catch (err) {
    logger.error(`Refund failed for payment ${paymentId}: ${err.message}`);
    throw err;
  }
}

module.exports = {
  createOrder,
  verifySignature,
  refundPayment,
  isConfigured,
};