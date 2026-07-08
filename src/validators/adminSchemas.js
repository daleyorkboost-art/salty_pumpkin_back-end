"use strict";

const Joi = require("joi");

// Settings update (dynamic keys, but we validate the structure)
const settingsUpdate = Joi.object({
  settings: Joi.object().pattern(
    Joi.string(),
    Joi.object().pattern(Joi.string(), Joi.any())
  ).required(),
});

// Integration test param
const testIntegrationParam = Joi.object({
  integration: Joi.string().valid("payments", "delivery", "email", "storage", "otp").required(),
});

// Customer status update
const customerStatusUpdate = Joi.object({
  status: Joi.string().valid("active", "banned").required(),
});

// Order request update (admin)
const orderRequestUpdate = Joi.object({
  status: Joi.string().valid("submitted", "approved", "rejected", "completed").required(),
  adminNote: Joi.string().optional(),
});

// Product import via file is validated by multer, but we can add a schema for the body if needed

module.exports = {
  settingsUpdate,
  testIntegrationParam,
  customerStatusUpdate,
  orderRequestUpdate,
};