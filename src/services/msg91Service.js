"use strict";

const config = require("../config/msg91");
const logger = require("../utils/logger");

/**
 * Sends an OTP via MSG91 API.
 *
 * @param {string} mobile - Mobile number in E.164 format without '+' (e.g., '919876543210').
 * @returns {Object} { requestId: string }
 * @throws {Error} If MSG91 auth key is missing or the API returns an error.
 */
async function sendOtp(mobile) {
  const cfg = config.getMsg91Config();
  if (!cfg.authKey) {
    logger.error("MSG91 auth key missing");
    throw new Error("MSG91 auth key is not configured.");
  }

  const url = `${cfg.baseUrl}/generate`;
  const payload = {
    mobile,
    template_id: cfg.templateId,
    sender: cfg.senderId || "SALTYP",
  };

  const response = await fetch(url, {
    method: "POST",
    headers: {
      "authkey": cfg.authKey,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(10000), // 10 second timeout
  });

  const text = await response.text();
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    body = { raw: text };
  }

  if (!response.ok || body.type !== "success") {
    const message = body.message || body.error || text || "MSG91 OTP send failed";
    logger.error(`MSG91 send error: ${message}`);
    throw new Error(message);
  }

  logger.info(`MSG91 OTP sent to ${mobile}, requestId: ${body.request_id}`);
  return { requestId: body.request_id };
}

/**
 * Verifies an OTP via MSG91 API.
 *
 * @param {string} mobile - Mobile number in E.164 format without '+'.
 * @param {string} otp - 6-digit OTP.
 * @returns {Object} The API response body.
 * @throws {Error} If the OTP is invalid, expired, or verification fails.
 */
async function verifyOtp(mobile, otp) {
  const cfg = config.getMsg91Config();
  if (!cfg.authKey) {
    logger.error("MSG91 auth key missing");
    throw new Error("MSG91 auth key is not configured.");
  }

  const url = `${cfg.baseUrl}/verify`;
  const payload = { mobile, otp };

  const response = await fetch(url, {
    method: "POST",
    headers: {
      "authkey": cfg.authKey,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(10000),
  });

  const text = await response.text();
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    body = { raw: text };
  }

  if (!response.ok || body.type !== "success") {
    const message = body.message || body.error || text || "Invalid OTP";
    logger.warn(`MSG91 verify failed for ${mobile}: ${message}`);
    throw new Error(message);
  }

  logger.info(`MSG91 OTP verified for ${mobile}`);
  return body;
}

module.exports = { sendOtp, verifyOtp };