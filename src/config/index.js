"use strict";

// Load environment variables based on NODE_ENV
if (process.env.NODE_ENV === "test") {
  require("dotenv").config({ path: ".env.test" });
} else {
  require("dotenv").config();
}

const crypto = require("crypto");
const store = require("../../lib/store");

// ---- Constants and defaults ----
const defaults = {
  NODE_ENV: "development",
  PORT: 5000,
  JWT_SECRET: "",
  JWT_EXPIRES_IN: "7d",
  SECRET_ENCRYPTION_KEY: "",
  DATA_DIR: "./data",
  CORS_ORIGIN: "",
  // ... copy all defaults from the original config (omitted for brevity, but include all)
  payments: {
    razorpayKeyId: "",
    razorpayKeySecret: "",
    razorpayWebhookSecret: "",
    webhookSecret: "",
    enabled: true,
    codEnabled: true,
  },
  content: {
    heroTitle: "Stylish kids clothing for every tiny adventure.",
    // ... all content defaults
  },
  // ... include all other groups (email, otp, storage, shipping, etc.)
};

// Environment variable mapping (overrides defaults)
const envMap = {
  NODE_ENV: "NODE_ENV",
  PORT: "PORT",
  JWT_SECRET: "JWT_SECRET",
  JWT_EXPIRES_IN: "JWT_EXPIRES_IN",
  SECRET_ENCRYPTION_KEY: "SECRET_ENCRYPTION_KEY",
  DATA_DIR: "DATA_DIR",
  CORS_ORIGIN: "CORS_ORIGIN",
  "payments.razorpayKeyId": "RAZORPAY_KEY_ID",
  "payments.razorpayKeySecret": "RAZORPAY_KEY_SECRET",
  "payments.razorpayWebhookSecret": "RAZORPAY_WEBHOOK_SECRET",
  "payments.webhookSecret": "RAZORPAY_WEBHOOK_SECRET",
  // ... map all keys from original envMap
};

// ---- Encryption helpers ----
function encryptionKey() {
  const raw = process.env.SECRET_ENCRYPTION_KEY || "";
  if (!raw) return null;
  if (/^[a-f0-9]{64}$/i.test(raw)) return Buffer.from(raw, "hex");
  try {
    const decoded = Buffer.from(raw, "base64");
    if (decoded.length === 32) return decoded;
  } catch {}
  const utf8 = Buffer.from(raw, "utf8");
  if (utf8.length === 32) return utf8;
  return crypto.createHash("sha256").update(raw).digest();
}

function encryptSecret(value) {
  if (!value) return "";
  const key = encryptionKey();
  if (!key) throw new Error("SECRET_ENCRYPTION_KEY required to save secrets");
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const encrypted = Buffer.concat([cipher.update(String(value), "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `enc:v1:${iv.toString("base64")}:${tag.toString("base64")}:${encrypted.toString("base64")}`;
}

function decryptSecret(value) {
  if (!value || typeof value !== "string") return "";
  if (!value.startsWith("enc:v1:")) return value;
  const key = encryptionKey();
  if (!key) return "";
  const [, , ivRaw, tagRaw, encryptedRaw] = value.split(":");
  try {
    const decipher = crypto.createDecipheriv("aes-256-gcm", key, Buffer.from(ivRaw, "base64"));
    decipher.setAuthTag(Buffer.from(tagRaw, "base64"));
    return Buffer.concat([
      decipher.update(Buffer.from(encryptedRaw, "base64")),
      decipher.final(),
    ]).toString("utf8");
  } catch {
    return "";
  }
}

// ---- Configuration cache ----
let cache = null;
let cacheUntil = 0;
const TTL = 30 * 1000;

function getStoredValue(path) {
  const [group, key] = path.split(".");
  const settings = store.getSettings();
  const value = settings?.[group]?.[key];
  const secretFields = new Set([
    "payments.razorpayKeySecret",
    "payments.razorpayWebhookSecret",
    "payments.webhookSecret",
    "email.smtpPass",
    "otp.otpApiKey",
    "storage.cloudinaryApiSecret",
    "analytics.metaConversionsToken",
    "tracking.metaConversionsToken",
    "delivery.deliveryApiKey",
    "delivery.apiKey",
  ]);
  if (secretFields.has(path)) return decryptSecret(value);
  return value;
}

function get(path) {
  // 1. Environment variable (highest priority)
  const envName = envMap[path];
  if (envName && process.env[envName] !== undefined) {
    return process.env[envName];
  }

  // 2. Stored settings (encrypted secrets decrypted)
  const stored = getStoredValue(path);
  if (stored !== undefined && stored !== null && stored !== "") return stored;

  // 3. Default
  const [group, key] = path.split(".");
  return defaults[group]?.[key];
}

function getConfig(group) {
  const now = Date.now();
  if (cache && cacheUntil > now) return group ? cache[group] || {} : cache;
  const next = {};
  Object.keys(defaults).forEach((groupName) => {
    next[groupName] = {};
    Object.keys(defaults[groupName]).forEach((key) => {
      next[groupName][key] = get(`${groupName}.${key}`);
    });
  });
  cache = next;
  cacheUntil = now + TTL;
  return group ? cache[group] || {} : cache;
}

function invalidate() {
  cache = null;
  cacheUntil = 0;
}

function groupConfigured(group) {
  const cfg = getConfig(group);
  switch (group) {
    case "payments":
      return Boolean(cfg.codEnabled || (cfg.razorpayKeyId && cfg.razorpayKeySecret));
    case "email":
      return Boolean(cfg.smtpHost && cfg.smtpPort && cfg.smtpUser && cfg.smtpPass && cfg.smtpFrom);
    case "otp":
      return Boolean(process.env.MSG91_AUTH_KEY || cfg.otpApiKey);
    case "storage":
      return cfg.imageProvider === "local" || Boolean(cfg.cloudinaryCloudName && cfg.cloudinaryApiKey && cfg.cloudinaryApiSecret);
    case "delivery":
      return cfg.deliveryProvider === "manual" || Boolean(cfg.deliveryApiBaseUrl && cfg.deliveryApiKey);
    case "store":
      return Boolean(cfg.storeName && cfg.supportEmail);
    default:
      return true;
  }
}

function saveSettingsPatch(patch, user) {
  // ... copy the original implementation
}

function publicSettings() {
  // ... copy the original implementation
}

module.exports = {
  get,
  getConfig,
  invalidate,
  groupConfigured,
  encryptSecret,
  decryptSecret,
  defaults,
  saveSettingsPatch,
  publicSettings,
};