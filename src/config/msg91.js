"use strict";

const config = require("./index");

function getMsg91Config() {
  const otpConfig = config.getConfig("otp");
  return {
    authKey: process.env.MSG91_AUTH_KEY || otpConfig.otpApiKey || "",
    templateId: process.env.MSG91_TEMPLATE_ID || otpConfig.otpTemplateId || "",
    senderId: process.env.MSG91_SENDER_ID || otpConfig.otpSenderId || "",
    phoneFormat: process.env.MSG91_PHONE_FORMAT || "local_for_india",
    baseUrl: process.env.MSG91_API_BASE_URL || otpConfig.otpApiBaseUrl || "https://api.msg91.com/api/v5/otp",
  };
}

function isConfigured() {
  const cfg = getMsg91Config();
  return Boolean(cfg.authKey);
}

module.exports = {
  getMsg91Config,
  isConfigured,
};