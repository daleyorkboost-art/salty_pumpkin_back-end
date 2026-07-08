"use strict";

const Joi = require("joi");

// Create Razorpay order
const createPaymentOrder = Joi.object({
  items: Joi.array().items(require("./orderSchemas").itemSchema).min(1).required(),
  shippingAddress: require("./orderSchemas").addressSchema.required(),
  currency: Joi.string().default("INR"),
});

// Verify payment (from Razorpay callback)
const verifyPayment = Joi.object({
  razorpay_order_id: Joi.string().required(),
  razorpay_payment_id: Joi.string().required(),
  razorpay_signature: Joi.string().required(),
});

// Payment failed/cancelled
const paymentFailed = Joi.object({
  orderId: Joi.string().required(),
  paymentId: Joi.string().optional(),
  reason: Joi.string().optional(),
  razorpayOrderId: Joi.string().optional(),
  checkoutId: Joi.string().optional(),
});

// Refund request
const refundRequest = Joi.object({
  paymentId: Joi.string().required(),
  amount: Joi.number().min(0).optional(),
  orderId: Joi.string().optional(),
  notes: Joi.string().optional(),
});

// Admin refund update
const refundUpdate = Joi.object({
  status: Joi.string().valid("pending", "processed", "failed", "cancelled").required(),
  notes: Joi.string().optional(),
});

module.exports = {
  createPaymentOrder,
  verifyPayment,
  paymentFailed,
  refundRequest,
  refundUpdate,
};