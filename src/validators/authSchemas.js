"use strict";

const Joi = require("joi");

// Common patterns
const emailSchema = Joi.string().email().lowercase().required();
const phoneSchema = Joi.string().pattern(/^\+?[0-9]{10,15}$/).required();
const otpSchema = Joi.string().length(6).pattern(/^[0-9]{6}$/).required();
const passwordSchema = Joi.string().min(6).required();
const nameSchema = Joi.string().min(1).max(100).optional();

// Send OTP – either email or phone
const sendOtp = Joi.object({
  email: Joi.string().email().lowercase(),
  countryCode: Joi.string().pattern(/^\+[0-9]{1,4}$/).default("+91"),
  phone: Joi.string().pattern(/^[0-9]{10,12}$/),
}).xor("email", "phone");

// Verify OTP – requires the same identifier plus OTP
const verifyOtp = Joi.object({
  email: Joi.string().email().lowercase(),
  countryCode: Joi.string().pattern(/^\+[0-9]{1,4}$/).default("+91"),
  phone: Joi.string().pattern(/^[0-9]{10,12}$/),
  otp: otpSchema,
}).xor("email", "phone");

// Email/Password login
const emailLogin = Joi.object({
  email: emailSchema,
  password: passwordSchema,
  name: nameSchema, // optional for first-time admin bootstrap
});

// Register with email/password
const register = Joi.object({
  email: emailSchema,
  password: passwordSchema,
  name: nameSchema,
  phone: Joi.string().pattern(/^\+?[0-9]{10,15}$/).optional(),
});

// Firebase session token
const firebaseSession = Joi.object({
  idToken: Joi.string().required(),
});

// Forgot password
const forgotPassword = Joi.object({
  email: emailSchema,
});

// Reset password
const resetPassword = Joi.object({
  token: Joi.string().required(),
  password: passwordSchema,
});

// Update profile (name and phone)
const updateProfile = Joi.object({
  name: Joi.string().min(1).max(100).optional(),
  phone: Joi.string().pattern(/^\+?[0-9]{10,15}$/).optional(),
});

// Sync customer data (wishlist and addresses)
const syncCustomerData = Joi.object({
  wishlist: Joi.array().items(Joi.string()).optional(),
  addresses: Joi.array().items(Joi.object()).optional(),
  profile: Joi.object({
    name: Joi.string().optional(),
    phone: Joi.string().optional(),
  }).optional(),
});

// Address schemas (used in auth and order)
const addressSchema = Joi.object({
  name: Joi.string().min(2).required(),
  phone: Joi.string().pattern(/^[0-9]{10}$/).required(),
  line1: Joi.string().min(3).required(),
  city: Joi.string().required(),
  district: Joi.string().optional(),
  state: Joi.string().required(),
  pincode: Joi.string().pattern(/^[0-9]{6}$/).required(),
  country: Joi.string().default("India"),
  label: Joi.string().optional(),
  isDefault: Joi.boolean().default(false),
});

const addressIdParam = Joi.object({
  addressId: Joi.string().required(),
});

const productIdParam = Joi.object({
  productId: Joi.string().required(),
});

module.exports = {
  sendOtp,
  verifyOtp,
  emailLogin,
  register,
  firebaseSession,
  forgotPassword,
  resetPassword,
  updateProfile,
  syncCustomerData,
  addressSchema,
  addressIdParam,
  productIdParam,
};