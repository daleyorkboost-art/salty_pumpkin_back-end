"use strict";

const nodemailer = require("nodemailer");
const config = require("../config");
const logger = require("../utils/logger");

/**
 * Sends an OTP via email using the configured SMTP settings.
 * Uses Nodemailer for robust, reliable email delivery.
 *
 * @param {string} email - Recipient email address.
 * @param {string} otp - 6-digit OTP to send.
 * @throws {Error} If SMTP settings are missing or sending fails.
 */
async function sendEmailOtp(email, otp) {
  const emailConfig = config.getConfig("email");
  if (!emailConfig.smtpHost || !emailConfig.smtpPort || !emailConfig.smtpUser || !emailConfig.smtpPass || !emailConfig.smtpFrom) {
    logger.error("SMTP settings are incomplete. Cannot send email OTP.");
    throw new Error("SMTP settings are not configured.");
  }

  const transporter = nodemailer.createTransport({
    host: emailConfig.smtpHost,
    port: Number(emailConfig.smtpPort),
    secure: Number(emailConfig.smtpPort) === 465, // true for port 465, false for others
    auth: {
      user: emailConfig.smtpUser,
      pass: emailConfig.smtpPass,
    },
    tls: {
      rejectUnauthorized: false, // Allow self-signed certs for testing
    },
  });

  const mailOptions = {
    from: emailConfig.smtpFrom,
    to: email,
    subject: "Your Salty Pumpkin OTP",
    text: `Your Salty Pumpkin sign-in OTP is ${otp}. This code expires in 5 minutes. If you did not request it, ignore this email.`,
    html: `<p>Your Salty Pumpkin sign-in OTP is <strong>${otp}</strong>.</p>
           <p>This code expires in 5 minutes. If you did not request it, ignore this email.</p>`,
  };

  try {
    await transporter.sendMail(mailOptions);
    logger.info(`Email OTP sent to ${email}`);
  } catch (err) {
    logger.error(`Failed to send email OTP to ${email}: ${err.message}`);
    throw new Error(`Email OTP could not be sent: ${err.message}`);
  }
}

module.exports = { sendEmailOtp };