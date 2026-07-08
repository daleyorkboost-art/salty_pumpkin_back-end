"use strict";

const Joi = require("joi");

// Address schema (reused from authSchemas, but we duplicate for clarity)
const addressSchema = Joi.object({
  name: Joi.string().min(2).required(),
  phone: Joi.string().pattern(/^[0-9]{10}$/).required(),
  line1: Joi.string().min(3).required(),
  city: Joi.string().required(),
  district: Joi.string().optional(),
  state: Joi.string().required(),
  pincode: Joi.string().pattern(/^[0-9]{6}$/).required(),
  country: Joi.string().default("India"),
});

// Order item schema (product reference + quantity + variant selection)
const itemSchema = Joi.object({
  _id: Joi.string().required(),
  productId: Joi.string().optional(),
  slug: Joi.string().optional(),
  qty: Joi.number().integer().min(1).default(1),
  quantity: Joi.number().integer().min(1).optional(),
  variantSku: Joi.string().optional(),
  size: Joi.string().optional(),
  colour: Joi.string().optional(),
}).xor("_id", "productId", "slug");

// Create order (COD or online)
const createOrder = Joi.object({
  items: Joi.array().items(itemSchema).min(1).required(),
  shippingAddress: addressSchema.required(),
  paymentMethod: Joi.string().valid("cod", "online").default("cod"),
  // Optional fields for online orders
  currency: Joi.string().default("INR"),
});

// Quote order (same as create but without actually placing)
const quoteOrder = createOrder; // same validation

// Track order by lookup and contact
const trackOrder = Joi.object({
  lookup: Joi.string().required(),
  contact: Joi.string().required(),
});

// Order ID param
const orderIdParam = Joi.object({
  orderId: Joi.string().required(),
});

// Customer request (return/exchange/cancel)
const orderRequestSchema = Joi.object({
  type: Joi.string().valid("return", "exchange", "cancel").required(),
  reason: Joi.string().min(5).max(1200).required(),
});

// Admin order status update
const orderStatusUpdate = Joi.object({
  status: Joi.string().valid(
    "confirmed", "pending", "processed", "shipped", "out_for_delivery", "delivered", "cancelled", "rto"
  ).required(),
});

// Admin tracking update
const trackingUpdate = Joi.object({
  trackingNumber: Joi.string().optional(),
  waybill: Joi.string().optional(),
  provider: Joi.string().optional(),
  status: Joi.string().optional(),
  shipmentId: Joi.string().optional(),
});

module.exports = {
  addressSchema,
  itemSchema,
  createOrder,
  quoteOrder,
  trackOrder,
  orderIdParam,
  orderRequestSchema,
  orderStatusUpdate,
  trackingUpdate,
};