"use strict";

const rateLimit = require("express-rate-limit");

/**
 * Global rate limiter applied to all API routes.
 * Default: 200 requests per 15 minutes.
 */
const global = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 200,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, message: "Too many requests. Please try again later." },
});

/**
 * Stricter limiter for authentication endpoints (login, register).
 */
const auth = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 50,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, message: "Too many attempts. Please try again later." },
});

/**
 * Limiter for OTP send requests.
 */
const otpSend = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 8,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, message: "Too many OTP requests. Please try again later." },
});

/**
 * Limiter for OTP verification attempts.
 */
const otpVerify = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 20,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, message: "Too many verification attempts. Please try again later." },
});

/**
 * Limiter for contact form submissions.
 */
const contact = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, message: "Too many messages were sent. Please try again later." },
});

/**
 * Limiter for write operations (orders, admin actions).
 */
const write = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 50,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, message: "Too many write requests. Please slow down." },
});

module.exports = {
  global,
  auth,
  otpSend,
  otpVerify,
  contact,
  write,
};