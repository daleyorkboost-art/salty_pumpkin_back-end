"use strict";

const crypto = require("crypto");
const jwt = require("jsonwebtoken");
const config = require("../config");

/**
 * Hashes a password using scrypt with a random salt.
 * Returns a string in the format: "scrypt:salt:hash".
 */
function hashPassword(password, salt = crypto.randomBytes(16).toString("hex")) {
  const hash = crypto.scryptSync(String(password), salt, 64).toString("hex");
  return `scrypt:${salt}:${hash}`;
}

/**
 * Verifies a password against a stored hash (format: "scrypt:salt:hash").
 * Uses constant‑time comparison to prevent timing attacks.
 */
function verifyPassword(password, stored) {
  if (!stored || !stored.startsWith("scrypt:")) return false;
  const [, salt, hash] = stored.split(":");
  const candidate = hashPassword(password, salt).split(":")[2];
  return crypto.timingSafeEqual(Buffer.from(candidate), Buffer.from(hash));
}

/**
 * Creates a JWT token for a user.
 * The token is signed with JWT_SECRET and expires after JWT_EXPIRES_IN.
 */
function createToken(user) {
  return jwt.sign(user, config.get("JWT_SECRET"), { expiresIn: config.get("JWT_EXPIRES_IN") });
}

/**
 * Hashes an OTP together with its target (email/phone) and a secret key.
 * Used to store OTP hashes instead of plain OTPs.
 */
function otpHash(target, otp) {
  return crypto.createHash("sha256").update(`${target}:${otp}:${config.get("JWT_SECRET")}`).digest("hex");
}

/**
 * Generates a random 6‑digit numeric OTP.
 */
function randomOtp() {
  return String(crypto.randomInt(100000, 1000000));
}

/**
 * Computes the SHA‑256 hash of a string.
 * Used for Meta Conversions API and other hashing needs.
 */
function sha256(value) {
  if (!value) return undefined;
  return crypto.createHash("sha256").update(String(value).trim().toLowerCase()).digest("hex");
}

module.exports = {
  hashPassword,
  verifyPassword,
  createToken,
  otpHash,
  randomOtp,
  sha256,
};