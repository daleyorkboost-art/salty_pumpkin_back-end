"use strict";

const crypto = require("crypto");
const store = require("../../lib/store");
const config = require("../config");
const { getRazorpayCredentials, paymentsConfigured } = require("../config/razorpay");
const razorpayService = require("../services/razorpayService");
const { computeOrderFromCatalog, deferOnlineDeliveryCheck, prepareOrderDelivery, decrementStock, restoreStock } = require("../utils/orderHelpers");
const { publicUser } = require("../middleware/auth");
const logger = require("../utils/logger");

// Helper to find transaction
function findCustomerPaymentTransaction(body, userId) {
  const razorpayOrderId = body.razorpayOrderId || body.razorpay_order_id || "";
  const checkoutId = body.checkoutId || "";
  return store.getTransactions().find(
    item => item.customer === userId &&
      ((razorpayOrderId && item.razorpayOrderId === razorpayOrderId) ||
       (checkoutId && item.checkoutId === checkoutId))
  );
}

// ---------- Controllers ----------

async function createRazorpayOrderController(req, res) {
  if (!paymentsConfigured()) {
    return res.status(503).json({
      success: false,
      message: "Online payment is unavailable because Razorpay keys are missing.",
    });
  }
  const { order: checkoutOrder, error } = computeOrderFromCatalog(req, { ...req.body, paymentMethod: "online" });
  if (error) {
    return res.status(400).json({ success: false, message: error });
  }
  deferOnlineDeliveryCheck(checkoutOrder);
  const amount = Math.round(Number(checkoutOrder.total || 0) * 100);
  if (!Number.isSafeInteger(amount) || amount <= 0) {
    return res.status(400).json({ success: false, message: "Order amount must be greater than zero." });
  }
  let order;
  try {
    const payload = {
      amount,
      currency: req.body.currency || "INR",
      receipt: String(checkoutOrder.orderNumber || checkoutOrder._id).slice(0, 40),
      payment_capture: 1,
      notes: { checkoutId: checkoutOrder._id, customerId: req.user.id },
    };
    const body = await razorpayService.createOrder(payload);
    order = { ...body, success: true, key: getRazorpayCredentials().keyId };
  } catch (err) {
    const reason = err.message || "Razorpay rejected the payment order.";
    logger.error(`[payments] Razorpay order creation failed: ${reason}`);
    return res.status(502).json({
      success: false,
      message: `Razorpay could not create the payment order. ${reason}`,
      code: err.error?.code || err.statusCode || "razorpay_order_failed",
    });
  }
  store.getTransactions().unshift({
    id: order.id,
    checkoutId: checkoutOrder._id,
    orderId: "",
    orderNumber: checkoutOrder.orderNumber,
    customer: req.user.id,
    amount,
    transactionAmount: checkoutOrder.total,
    currency: order.currency || "INR",
    method: "online",
    paymentMethod: "online",
    status: "pending",
    paymentStatus: "pending",
    provider: "razorpay",
    razorpayOrderId: order.id,
    checkout: {
      items: req.body.items,
      shippingAddress: checkoutOrder.shippingAddress,
      paymentMethod: "online",
      pricing: { shippingFee: checkoutOrder.shippingFee },
    },
    createdAt: new Date().toISOString(),
  });
  store.saveTransactions();
  return res.json({ ...order, checkoutId: checkoutOrder._id, orderNumber: checkoutOrder.orderNumber });
}

async function verifyPaymentController(req, res) {
  if (!paymentsConfigured()) {
    return res.status(503).json({
      success: false,
      verified: false,
      message: "Payment verification is unavailable because Razorpay keys are missing.",
    });
  }
  if (!req.body.razorpay_order_id || !req.body.razorpay_payment_id || !req.body.razorpay_signature) {
    return res.status(400).json({ success: false, verified: false, message: "Incomplete Razorpay payment response." });
  }
  const transaction = store.getTransactions().find(
    item => item.razorpayOrderId === req.body.razorpay_order_id && item.customer === req.user.id
  );
  if (!transaction) {
    return res.status(404).json({ success: false, verified: false, message: "Payment session not found." });
  }
  if (transaction.paymentStatus === "success" && transaction.orderId) {
    const existingOrder = store.getOrders().find(o => o._id === transaction.orderId);
    if (existingOrder) {
      return res.json({ success: true, verified: true, duplicate: true, order: existingOrder });
    }
  }
  const verified = razorpayService.verifySignature(
    req.body.razorpay_order_id,
    req.body.razorpay_payment_id,
    req.body.razorpay_signature
  );
  if (!verified) {
    transaction.paymentId = req.body.razorpay_payment_id;
    transaction.status = "failed";
    transaction.paymentStatus = "failed";
    transaction.reason = "Payment signature verification failed";
    transaction.updatedAt = new Date().toISOString();
    store.saveTransactions();
    return res.status(400).json({ success: false, verified: false, message: "Payment verification failed" });
  }
  // Check duplicate payment
  const duplicatePayment = store.getOrders().find(o => o.paymentId === req.body.razorpay_payment_id);
  if (duplicatePayment) {
    if (duplicatePayment.user === req.user.id) {
      transaction.orderId = duplicatePayment._id;
      transaction.status = "success";
      transaction.paymentStatus = "success";
      store.saveTransactions();
      return res.json({ success: true, verified: true, duplicate: true, order: duplicatePayment });
    }
    return res.status(409).json({ success: false, verified: false, message: "This payment was already used." });
  }
  const { order: placedOrder, error } = computeOrderFromCatalog(req, transaction.checkout || {});
  if (error) {
    transaction.status = "failed";
    transaction.paymentStatus = "failed";
    transaction.reason = error;
    transaction.updatedAt = new Date().toISOString();
    store.saveTransactions();
    return res.status(409).json({ success: false, verified: false, message: error });
  }
  await prepareOrderDelivery(placedOrder, transaction.checkout?.pricing);
  const verifiedAmount = Math.round(Number(placedOrder.total || 0) * 100);
  if (verifiedAmount !== Number(transaction.amount)) {
    transaction.status = "failed";
    transaction.paymentStatus = "failed";
    transaction.reason = "Order amount changed before verification.";
    transaction.updatedAt = new Date().toISOString();
    store.saveTransactions();
    return res.status(409).json({ success: false, verified: false, message: "The cart total changed. Please restart checkout." });
  }
  const paymentTimestamp = new Date().toISOString();
  placedOrder._id = transaction.checkoutId || placedOrder._id;
  placedOrder.orderNumber = transaction.orderNumber || placedOrder.orderNumber;
  placedOrder.paymentMethod = "online";
  placedOrder.paymentStatus = "paid";
  placedOrder.status = "confirmed";
  placedOrder.razorpayOrderId = req.body.razorpay_order_id;
  placedOrder.paymentId = req.body.razorpay_payment_id;
  placedOrder.razorpaySignature = req.body.razorpay_signature;
  placedOrder.transactionAmount = placedOrder.total;
  placedOrder.paymentTimestamp = paymentTimestamp;
  placedOrder.updatedAt = paymentTimestamp;
  placedOrder.shipmentStatus = "pending";
  placedOrder.courierPartner = "Delhivery";
  store.getOrders().unshift(placedOrder);
  store.saveOrders();
  decrementStock(placedOrder);
  // Create shipment (async)
  const delhivery = require("../../lib/delhivery");
  let fulfillment = { success: false, pending: true };
  if (delhivery.configured()) {
    try {
      const { syncShipmentFields } = require("./orderController");
      const shipment = await delhivery.createShipment(placedOrder);
      syncShipmentFields(placedOrder, shipment);
      store.saveOrders();
      fulfillment = { success: true, shipment };
    } catch (err) {
      placedOrder.shipmentError = err.message;
      placedOrder.shipmentLastSyncTime = new Date().toISOString();
      store.saveOrders();
      logger.error(`[delhivery] Shipment creation failed for ${placedOrder.orderNumber}: ${err.message}`);
      fulfillment = { success: false, pending: true, message: err.message };
    }
  }
  transaction.orderId = placedOrder._id;
  transaction.paymentId = req.body.razorpay_payment_id;
  transaction.razorpaySignature = req.body.razorpay_signature;
  transaction.status = "success";
  transaction.paymentStatus = "success";
  transaction.transactionAmount = placedOrder.total;
  transaction.paymentTimestamp = paymentTimestamp;
  transaction.updatedAt = paymentTimestamp;
  store.saveTransactions();
  return res.json({ success: true, verified: true, order: placedOrder, fulfillment });
}

function paymentFailedController(req, res) {
  const order = store.getOrders().find(o => o._id === req.body.orderId && o.user === req.user.id);
  const transaction = findCustomerPaymentTransaction(req.body, req.user.id);
  if (!order && !transaction) {
    return res.status(404).json({ success: false, message: "Payment session not found" });
  }
  if (order && ["success", "paid"].includes(order.paymentStatus)) {
    return res.status(409).json({ success: false, message: "A successful payment cannot be marked as failed." });
  }
  if (order) {
    order.paymentStatus = "failed";
    order.status = "payment_failed";
    order.paymentFailureReason = req.body.reason || "Payment failed";
    order.paymentId = req.body.paymentId || order.paymentId || "";
    order.updatedAt = new Date().toISOString();
    restoreStock(order);
    store.saveOrders();
  }
  if (transaction) {
    transaction.paymentId = req.body.paymentId || transaction.paymentId || "";
    transaction.status = "failed";
    transaction.paymentStatus = "failed";
    transaction.reason = req.body.reason || "Payment failed";
    transaction.updatedAt = new Date().toISOString();
  }
  store.saveTransactions();
  return res.json({ success: true, order: order || null });
}

function paymentCancelledController(req, res) {
  const order = store.getOrders().find(o => o._id === req.body.orderId && o.user === req.user.id);
  const transaction = findCustomerPaymentTransaction(req.body, req.user.id);
  if (!order && !transaction) {
    return res.status(404).json({ success: false, message: "Payment session not found" });
  }
  if (order && ["success", "paid"].includes(order.paymentStatus)) {
    return res.status(409).json({ success: false, message: "A successful payment cannot be cancelled." });
  }
  const reason = req.body.reason || "Payment cancelled by customer";
  if (order) {
    order.paymentStatus = "cancelled";
    order.status = "payment_cancelled";
    order.paymentFailureReason = reason;
    order.updatedAt = new Date().toISOString();
    restoreStock(order);
    store.saveOrders();
  }
  if (transaction) {
    transaction.status = "cancelled";
    transaction.paymentStatus = "cancelled";
    transaction.reason = reason;
    transaction.updatedAt = new Date().toISOString();
  }
  store.saveTransactions();
  return res.json({ success: true, order: order || null });
}

function webhookController(req, res) {
  const { webhookSecret } = getRazorpayCredentials();
  const signature = req.headers["x-razorpay-signature"];
  const bodyText = Buffer.isBuffer(req.body) ? req.body.toString("utf8") : JSON.stringify(req.body || {});
  if (!webhookSecret) {
    return res.status(503).json({ success: false, message: "Razorpay webhook secret is not configured." });
  }
  if (!signature) {
    return res.status(400).json({ success: false, message: "Missing webhook signature" });
  }
  const expected = crypto.createHmac("sha256", webhookSecret).update(bodyText).digest("hex");
  if (!crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(signature))) {
    return res.status(400).json({ success: false, message: "Invalid webhook signature" });
  }
  let payload = {};
  try { payload = JSON.parse(bodyText); } catch { payload = {}; }
  const payment = payload?.payload?.payment?.entity;
  const webhookPaymentStatus = payment?.status === "captured" ? "paid" : payment?.status === "failed" ? "failed" : "pending";
  const order = payment?.order_id ? store.getOrders().find(o => o.razorpayOrderId === payment.order_id) : null;
  if (order && !["success", "paid"].includes(order.paymentStatus)) {
    order.paymentStatus = webhookPaymentStatus;
    order.status = webhookPaymentStatus === "paid" ? "confirmed" : webhookPaymentStatus === "failed" ? "payment_failed" : order.status;
    order.paymentId = payment.id || order.paymentId || "";
    order.paymentFailureReason = payment.error_description || order.paymentFailureReason || "";
    order.updatedAt = new Date().toISOString();
    store.saveOrders();
  }
  const pendingTransaction = payment?.order_id ? store.getTransactions().find(item => item.razorpayOrderId === payment.order_id) : null;
  if (pendingTransaction && pendingTransaction.paymentStatus !== "success") {
    pendingTransaction.paymentId = payment?.id || pendingTransaction.paymentId || "";
    pendingTransaction.providerStatus = payment?.status || "received";
    pendingTransaction.webhookVerifiedAt = new Date().toISOString();
    pendingTransaction.updatedAt = new Date().toISOString();
    if (webhookPaymentStatus === "failed") {
      pendingTransaction.status = "failed";
      pendingTransaction.paymentStatus = "failed";
      pendingTransaction.reason = payment?.error_description || "Razorpay reported a failed payment.";
    }
  }
  store.getTransactions().unshift({
    id: payment?.id || `webhook_${Date.now()}`,
    orderId: order?._id || "",
    razorpayOrderId: payment?.order_id || "",
    paymentId: payment?.id || "",
    event: payload.event || "razorpay.webhook",
    provider: "razorpay",
    status: payment?.status || "received",
    paymentStatus: webhookPaymentStatus,
    createdAt: new Date().toISOString(),
  });
  store.saveTransactions();
  return res.json({ success: true });
}

async function requestRefundController(req, res) {
  try {
    const { paymentId, amount, orderId, notes } = req.body;
    if (!razorpayService.isConfigured()) {
      return res.status(503).json({ success: false, message: "Refund is unavailable because Razorpay keys are missing." });
    }
    if (!paymentId) {
      return res.status(400).json({ success: false, message: "Razorpay payment ID is required for a refund." });
    }
    const refundAmount = amount ? Math.round(Number(amount) * 100) : undefined;
    const providerRefund = await razorpayService.refundPayment(paymentId, refundAmount);
    const status = providerRefund.status || "processed";
    const order = orderId ? store.getOrders().find(o => o._id === orderId) : null;
    if (order) {
      order.paymentStatus = "refunded";
      order.refundStatus = status;
      order.updatedAt = new Date().toISOString();
      store.saveOrders();
    }
    const refund = {
      id: providerRefund?.id || `rfnd_${Date.now()}`,
      orderId: orderId || "",
      paymentId: paymentId,
      amount: refundAmount,
      refundStatus: status,
      status: "refunded",
      providerStatus: status,
      notes: notes || "",
      requestedBy: req.user.id,
      createdAt: new Date().toISOString(),
    };
    store.getTransactions().unshift(refund);
    store.saveTransactions();
    return res.json({ success: true, refund });
  } catch (err) {
    return res.status(502).json({ success: false, message: err.message || "Refund failed" });
  }
}

// ---------- Exports ----------
module.exports = {
  createRazorpayOrderController,
  verifyPaymentController,
  paymentFailedController,
  paymentCancelledController,
  webhookController,       
  requestRefundController,
};