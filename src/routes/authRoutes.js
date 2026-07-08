"use strict";

const express = require("express");
const { validate } = require("../middleware/validation");
const { requireAuth, requireAdmin } = require("../middleware/auth");
const rateLimiter = require("../middleware/rateLimiter");
const authSchemas = require("../validators/authSchemas");
const authController = require("../controllers/authController");

const router = express.Router();

router.post("/send-otp", rateLimiter.otpSend, validate(authSchemas.sendOtp), authController.sendOtpController);
router.post("/verify-otp", rateLimiter.otpVerify, validate(authSchemas.verifyOtp), authController.verifyOtpController);
router.post("/email-login", validate(authSchemas.emailLogin), authController.emailLoginController);
router.post("/register", validate(authSchemas.register), authController.registerController);
router.post("/firebase-session", validate(authSchemas.firebaseSession), authController.firebaseSessionController);
router.get("/me", requireAuth, authController.getMe);
router.post("/logout", authController.logout);
router.post("/forgot-password", authController.forgotPassword);
router.post("/reset-password", authController.resetPassword);
router.put("/profile", requireAuth, authController.updateProfile);
router.post("/addresses", requireAuth, authController.addAddress);
router.put("/addresses/:addressId", requireAuth, authController.updateAddress);
router.delete("/addresses/:addressId", requireAuth, authController.deleteAddress);
router.put("/addresses/:addressId/default", requireAuth, authController.setDefaultAddress);
router.get("/wishlist", requireAuth, authController.getWishlist);
router.put("/wishlist/:productId", requireAuth, authController.addToWishlist);
router.delete("/wishlist/:productId", requireAuth, authController.removeFromWishlist);
router.post("/sync-customer-data", requireAuth, authController.syncCustomerData);

module.exports = router;