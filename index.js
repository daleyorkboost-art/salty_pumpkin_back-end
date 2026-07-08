"use strict";

const express = require("express");
const cors = require("cors");
const crypto = require("crypto");
const fs = require("fs");
const net = require("net");
const path = require("path");
const tls = require("tls");
const helmet = require("helmet");
const compression = require("compression");
const rateLimit = require("express-rate-limit");
const jwt = require("jsonwebtoken");
const multer = require("multer");
const PDFDocument = require("pdfkit");
const Razorpay = require("razorpay");
const XLSX = require("xlsx");
const { cert, getApps: getFirebaseAdminApps, initializeApp: initializeFirebaseAdminApp } = require("firebase-admin/app");
const { getAuth: getFirebaseAdminAuth } = require("firebase-admin/auth");
require("dotenv").config();

const store = require("./lib/store");
const config = require("./lib/config");
const delhivery = require("./lib/delhivery");

const app = express();
function firebaseAdminOptions() {
  const serviceAccount = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
  const projectId = process.env.GOOGLE_CLOUD_PROJECT || process.env.FIREBASE_PROJECT_ID || process.env.VITE_FIREBASE_PROJECT_ID || "salty-pumpkin";
  if (!serviceAccount) return { projectId };
  try {
    return { credential: cert(JSON.parse(serviceAccount)), projectId };
  } catch {
    console.warn("[auth] FIREBASE_SERVICE_ACCOUNT_JSON is invalid. Phone users cannot receive Firebase custom tokens.");
    return { projectId };
  }
}
const firebaseAdminApp = getFirebaseAdminApps().length
  ? getFirebaseAdminApps()[0]
  : initializeFirebaseAdminApp(firebaseAdminOptions());
let firebaseCertCache = { expiresAt: 0, certs: {} };
app.set("trust proxy", 1); // Hostinger terminates TLS at a proxy
const redirectFile = path.join(store.dataDir, "redirects.json");
const uploadsDir = path.join(__dirname, "public", "uploads");
const upload = multer({
  storage: multer.diskStorage({
    destination(req, file, cb) {
      fs.mkdirSync(uploadsDir, { recursive: true });
      cb(null, uploadsDir);
    },
    filename(req, file, cb) {
      const ext = path.extname(file.originalname || "").toLowerCase() || ".jpg";
      const base = path
        .basename(file.originalname || "product", ext)
        .replace(/[^a-z0-9_-]+/gi, "-")
        .replace(/^-|-$/g, "")
        .slice(0, 80) || "product";
      cb(null, `${base}-${Date.now()}-${crypto.randomBytes(4).toString("hex")}${ext}`);
    },
  }),
  limits: { fileSize: 8 * 1024 * 1024, files: 80 },
  fileFilter(req, file, cb) {
    cb(null, /^image\/(png|jpe?g|webp|gif)$/i.test(file.mimetype));
  },
});
const importUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 20 * 1024 * 1024, files: 1 },
  fileFilter(req, file, cb) {
    cb(null, /\.(xlsx|xls|csv)$/i.test(file.originalname || ""));
  },
});
const customerMediaUpload = multer({
  storage: multer.diskStorage({
    destination(req, file, cb) {
      fs.mkdirSync(uploadsDir, { recursive: true });
      cb(null, uploadsDir);
    },
    filename(req, file, cb) {
      const ext = path.extname(file.originalname || "").toLowerCase() || (file.mimetype.startsWith("video/") ? ".mp4" : ".jpg");
      const base = path
        .basename(file.originalname || "customer-media", ext)
        .replace(/[^a-z0-9_-]+/gi, "-")
        .replace(/^-|-$/g, "")
        .slice(0, 64) || "customer-media";
      cb(null, `${base}-${Date.now()}-${crypto.randomBytes(4).toString("hex")}${ext}`);
    },
  }),
  limits: { fileSize: 30 * 1024 * 1024, files: 6 },
  fileFilter(req, file, cb) {
    cb(null, /^(image\/(png|jpe?g|webp|gif)|video\/(mp4|webm|quicktime))$/i.test(file.mimetype));
  },
});

const AGE_GROUPS = [
  "18-24M",
  "2-3Y",
  "3-4Y",
  "4-5Y",
  "5-6Y",
  "6-7Y",
  "7-8Y",
  "8-9Y",
  "9-10Y",
  "10-11Y",
  "11-12Y",
  "12-13Y",
  "13-14Y",
  "14-15Y",
  "15-16Y",
];
const CATEGORY_TREE = {
  Boys: ["T-Shirts", "Shirts", "Shorts", "Jeans", "Ethnic Wear", "Jackets", "Co-Ords"],
  Girls: ["Dresses", "Tops", "Skirts", "Shorts", "Ethnic Wear", "Jumpsuits", "Co-Ords"],
};

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------
const NODE_ENV = process.env.NODE_ENV || "development";

function fallbackJwtSecret() {
  const secretPath = path.join(store.dataDir, ".jwt-secret");
  try {
    const existing = require("fs").readFileSync(secretPath, "utf8").trim();
    if (existing.length >= 32) return existing;
  } catch {
    // Create the fallback below.
  }
  const generated = crypto.randomBytes(48).toString("hex");
  try {
    require("fs").writeFileSync(secretPath, generated, { mode: 0o600 });
    return generated;
  } catch {
    return generated;
  }
}

let JWT_SECRET = process.env.JWT_SECRET;
if (!JWT_SECRET) {
  JWT_SECRET = fallbackJwtSecret();
  console.warn(
    "[auth] JWT_SECRET is not set. A strong fallback secret was generated in the data directory. " +
      "Set JWT_SECRET in Hostinger for best production hygiene."
  );
}
const JWT_EXPIRES_IN = process.env.JWT_EXPIRES_IN || "7d";

// Operators define exactly who is an admin. The server never infers admin
// status from a loose email/phone pattern.
const adminEmails = (process.env.ADMIN_EMAILS || "")
  .split(",")
  .map((s) => s.trim().toLowerCase())
  .filter(Boolean);
const adminPhones = (process.env.ADMIN_PHONES || "")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);
if (adminEmails.length === 0 && adminPhones.length === 0) {
  console.warn(
    "[auth] No ADMIN_EMAILS / ADMIN_PHONES configured. No users will receive admin role until these env vars are set."
  );
}

// --------------------------------------------------------------
// Razorpay – no hardcoded fallback, strictly from env/config
// --------------------------------------------------------------
function getRazorpayCredentials() {
  const paymentConfig = config.getConfig("payments");
  const keyId = process.env.RAZORPAY_KEY_ID || paymentConfig.razorpayKeyId;
  const keySecret = process.env.RAZORPAY_KEY_SECRET || paymentConfig.razorpayKeySecret;
  const webhookSecret = process.env.RAZORPAY_WEBHOOK_SECRET || paymentConfig.razorpayWebhookSecret;
  
  if (!keyId || !keySecret) {
    console.warn("[payments] Razorpay credentials missing. Online payments will be disabled.");
    return { keyId: "", keySecret: "", webhookSecret: "" };
  }
  return { keyId, keySecret, webhookSecret };
}

function paymentsConfigured() {
  const { keyId, keySecret } = getRazorpayCredentials();
  return Boolean(keyId && keySecret);
}

function razorpayClient() {
  const { keyId, keySecret } = getRazorpayCredentials();
  if (!keyId || !keySecret) return null;
  return new Razorpay({ key_id: keyId, key_secret: keySecret });
}
if (!paymentsConfigured()) {
  console.warn(
    "[payments] Razorpay is disabled because RAZORPAY_KEY_ID / RAZORPAY_KEY_SECRET are not configured."
  );
}

function redactKnownSecrets(value) {
  let text = String(value || "");
  [
    process.env.RAZORPAY_KEY_SECRET,
    process.env.RAZORPAY_WEBHOOK_SECRET,
    process.env.MSG91_AUTH_KEY,
  ].filter(Boolean).forEach((secret) => {
    text = text.replaceAll(secret, "[redacted]");
  });
  return text.replace(/[a-f0-9]{32,}/gi, "[redacted]").slice(0, 240);
}

function providerErrorMessage(err, fallback = "Provider rejected the request.") {
  const raw =
    err?.error?.description ||
    err?.error?.reason ||
    err?.error?.code ||
    err?.description ||
    err?.reason ||
    err?.message ||
    fallback;
  return redactKnownSecrets(raw);
}

async function createRazorpayOrder(payload) {
  const client = razorpayClient();
  let sdkError = null;
  if (client) {
    try {
      return await client.orders.create(payload);
    } catch (err) {
      sdkError = err;
      console.warn(`[payments] Razorpay SDK order creation failed: ${providerErrorMessage(err)}`);
    }
  }

  const { keyId, keySecret } = getRazorpayCredentials();
  const auth = Buffer.from(`${keyId}:${keySecret}`).toString("base64");
  const response = await fetch("https://api.razorpay.com/v1/orders", {
    method: "POST",
    headers: {
      Authorization: `Basic ${auth}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(payload),
  });
  const text = await response.text();
  let body = {};
  try {
    body = text ? JSON.parse(text) : {};
  } catch {
    body = { raw: text };
  }
  if (!response.ok) {
    const error = new Error(body?.error?.description || body?.message || text || sdkError?.message || "Razorpay rejected the order request.");
    error.statusCode = response.status;
    error.error = body?.error;
    throw error;
  }
  return body;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
function resolveRole({ email, phone }) {
  const e = (email || "").toLowerCase();
  const p = phone || "";
  return adminEmails.includes(e) || adminPhones.includes(p) ? "admin" : "user";
}

function createToken(user) {
  // Sign the user claims so the token cannot be forged or tampered with.
  return jwt.sign(user, JWT_SECRET, { expiresIn: JWT_EXPIRES_IN });
}

function getUserFromToken(req) {
  const header = req.headers.authorization || "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : "";
  if (!token) return null;
  try {
    const payload = jwt.verify(token, JWT_SECRET);
    delete payload.iat;
    delete payload.exp;
    const storedUser = store.getUsers().find((user) => user.id === payload.id);
    if (storedUser) return publicUser(storedUser);
    return payload;
  } catch {
    return null;
  }
}

function requireAuth(req, res, next) {
  const user = getUserFromToken(req);
  if (!user) {
    res.status(401).json({ success: false, message: "Unauthorized" });
    return;
  }
  req.user = user;
  next();
}

function requireAdmin(req, res, next) {
  if (!req.user || req.user.role !== "admin") {
    res.status(403).json({ success: false, message: "Forbidden" });
    return;
  }
  next();
}

// Length-safe constant-time comparison (prevents the RangeError crash that the
// original timingSafeEqual call threw on mismatched-length signatures).
function safeEqualHex(a, b) {
  const bufA = Buffer.from(String(a), "utf8");
  const bufB = Buffer.from(String(b), "utf8");
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function verifyRazorpaySignature(orderId, paymentId, signature) {
  const { keySecret } = getRazorpayCredentials();
  if (!keySecret || !orderId || !paymentId || !signature) return false;
  const expected = crypto
    .createHmac("sha256", keySecret)
    .update(`${orderId}|${paymentId}`)
    .digest("hex");
  return safeEqualHex(expected, signature);
}

async function getFirebasePublicCert(kid) {
  const now = Date.now();
  if (!firebaseCertCache.certs[kid] || firebaseCertCache.expiresAt <= now) {
    const response = await fetch("https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com");
    if (!response.ok) throw new Error("Could not load Firebase public certificates");
    const cacheControl = response.headers.get("cache-control") || "";
    const maxAge = Number(cacheControl.match(/max-age=(\d+)/)?.[1] || 3600);
    firebaseCertCache = { certs: await response.json(), expiresAt: now + maxAge * 1000 };
  }
  const cert = firebaseCertCache.certs[kid];
  if (!cert) throw new Error("Firebase token signing certificate was not found");
  return cert;
}

async function verifyFirebaseIdToken(idToken) {
  try {
    return await getFirebaseAdminAuth(firebaseAdminApp).verifyIdToken(idToken);
  } catch (adminError) {
    const decodedHeader = jwt.decode(idToken, { complete: true });
    const kid = decodedHeader?.header?.kid;
    if (!kid) throw adminError;
    const projectId = process.env.GOOGLE_CLOUD_PROJECT || process.env.FIREBASE_PROJECT_ID || process.env.VITE_FIREBASE_PROJECT_ID || "salty-pumpkin";
    const cert = await getFirebasePublicCert(kid);
    return jwt.verify(idToken, cert, {
      algorithms: ["RS256"],
      audience: projectId,
      issuer: `https://securetoken.google.com/${projectId}`,
    });
  }
}

// --------------------------------------------------------------
// MSG91 OTP Configuration and Helpers
// --------------------------------------------------------------
function msg91Config() {
  const otpConfig = config.getConfig("otp");
  return {
    authKey: process.env.MSG91_AUTH_KEY || otpConfig.otpApiKey || "",
    templateId: process.env.MSG91_TEMPLATE_ID || otpConfig.otpTemplateId || "",
    senderId: process.env.MSG91_SENDER_ID || otpConfig.otpSenderId || "",
    phoneFormat: process.env.MSG91_PHONE_FORMAT || "local_for_india",
    baseUrl: process.env.MSG91_API_BASE_URL || otpConfig.otpApiBaseUrl || "https://api.msg91.com/api/v5/otp",
  };
}

function formatPhoneNumber(phoneData, format = "local_for_india") {
  if (format === "e164") {
    return phoneData.e164; // e.g., "919876543210"
  }
  // local_for_india – just the 10-digit number
  if (phoneData.countryCode === "+91") {
    return phoneData.local.slice(-10);
  }
  return phoneData.providerPhone;
}

async function sendMsg91Otp({ authKey, mobile, templateId, senderId }) {
  const url = `https://api.msg91.com/api/v5/otp/generate`;
  const payload = {
    mobile: mobile,
    template_id: templateId,
    sender: senderId || "SALTYP",
  };

  const response = await fetch(url, {
    method: "POST",
    headers: {
      "authkey": authKey,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(payload),
  });

  const text = await response.text();
  let body = {};
  try {
    body = text ? JSON.parse(text) : {};
  } catch {
    body = { raw: text };
  }

  if (!response.ok || body.type !== "success") {
    const message = body.message || body.error || text || "MSG91 rejected the OTP request.";
    throw new Error(message);
  }

  return { payload: body, requestId: body.request_id };
}

async function verifyMsg91Otp({ authKey, mobile, otp }) {
  const url = `https://api.msg91.com/api/v5/otp/verify`;
  const payload = {
    mobile: mobile,
    otp: otp,
  };

  const response = await fetch(url, {
    method: "POST",
    headers: {
      "authkey": authKey,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(payload),
  });

  const text = await response.text();
  let body = {};
  try {
    body = text ? JSON.parse(text) : {};
  } catch {
    body = { raw: text };
  }

  if (!response.ok || body.type !== "success") {
    const message = body.message || body.error || text || "Invalid OTP or expired.";
    throw new Error(message);
  }

  return body;
}

function sha256(value) {
  if (!value) return undefined;
  return crypto.createHash("sha256").update(String(value).trim().toLowerCase()).digest("hex");
}

function clientIp(req) {
  return String(req.headers["x-forwarded-for"] || req.socket.remoteAddress || "").split(",")[0].trim();
}

// Fields the server always controls — applied AFTER spreading the request body
// so a client can never set them (e.g. forging paymentStatus: "paid").
function publicUser(user) {
  if (!user) return null;
  const { passwordHash, ...safe } = user;
  return safe;
}

function hashPassword(password, salt = crypto.randomBytes(16).toString("hex")) {
  const hash = crypto.scryptSync(String(password), salt, 64).toString("hex");
  return `scrypt:${salt}:${hash}`;
}

function verifyPassword(password, stored) {
  if (!stored || !stored.startsWith("scrypt:")) return false;
  const [, salt, hash] = stored.split(":");
  const candidate = hashPassword(password, salt).split(":")[2];
  return safeEqualHex(candidate, hash);
}

function findUserByEmail(email) {
  const lower = String(email || "").toLowerCase();
  return store.getUsers().find((user) => user.email === lower);
}

function normalizeIdentityPhone(value, countryCode = "+91") {
  const digits = String(value || "").replace(/\D/g, "");
  if (!digits) return "";
  if (String(value || "").trim().startsWith("+")) return `+${digits}`;
  if (digits.length === 10) return `${countryCode}${digits}`;
  return digits.length > 10 ? `+${digits}` : digits;
}

function findUserByPhone(phone) {
  const normalized = normalizeIdentityPhone(phone);
  if (!normalized) return null;
  const tail = normalized.replace(/\D/g, "").slice(-10);
  return store.getUsers().find((user) => {
    const candidate = normalizeIdentityPhone(user.phone || "").replace(/\D/g, "");
    return candidate && (candidate === normalized.replace(/\D/g, "") || (tail.length === 10 && candidate.endsWith(tail)));
  });
}

function upsertBootstrapAdmin(email, name, password) {
  const users = store.getUsers();
  const lower = String(email || "").toLowerCase();
  let user = users.find((item) => item.email === lower);
  if (!user) {
    user = {
      id: crypto.randomUUID(),
      email: lower,
      phone: "",
      name: name || lower.split("@")[0],
      role: resolveRole({ email: lower }),
      passwordHash: hashPassword(password),
      addresses: [],
      createdAt: new Date().toISOString(),
    };
    users.push(user);
    store.saveUsers();
  } else if (resolveRole({ email: lower }) === "admin" && user.role !== "admin") {
    user.role = "admin";
    store.saveUsers();
  }
  return user;
}

function readVariantStock(product, requestItem) {
  if (!requestItem.variantSku && !requestItem.size && !requestItem.colour) {
    return { variant: null, stock: Number(product.stock ?? 999999) };
  }
  const variant = (product.variants || []).find((item) => {
    const skuOk = !requestItem.variantSku || item.sku === requestItem.variantSku;
    const sizeOk = !requestItem.size || item.size === requestItem.size;
    const colourOk = !requestItem.colour || item.colour === requestItem.colour;
    return skuOk && sizeOk && colourOk;
  });
  return { variant, stock: Number(variant?.stock ?? 0) };
}

function normalizeShippingAddress(input = {}) {
  return {
    name: String(input.name || "").trim(),
    phone: String(input.phone || "").replace(/\D/g, "").slice(-10),
    line1: String(input.line1 || input.address || "").trim(),
    city: String(input.city || "").trim(),
    district: String(input.district || "").trim(),
    state: String(input.state || "").trim(),
    pincode: String(input.pincode || input.pinCode || "").replace(/\D/g, "").slice(0, 6),
    country: String(input.country || "India").trim() || "India",
  };
}

function validateShippingAddress(address) {
  if (!address.name || !address.line1 || !address.city || !address.state) {
    return "Complete the name, address, city, and state before checkout.";
  }
  if (!/^\d{10}$/.test(address.phone)) return "Enter a valid 10-digit mobile number.";
  if (!/^\d{6}$/.test(address.pincode)) return "Enter a valid 6-digit PIN code.";
  return "";
}

function computeOrderFromCatalog(req, body = req.body || {}) {
  const requestedItems = Array.isArray(body.items) ? body.items : [];
  if (requestedItems.length === 0) return { error: "Cart is empty" };
  const shippingAddress = normalizeShippingAddress(body.shippingAddress);
  const addressError = validateShippingAddress(shippingAddress);
  if (addressError) return { error: addressError };
  const products = store.getProducts();
  const resolvedItems = [];
  let subtotal = 0;

  for (const item of requestedItems) {
    const product = products.find(
      (candidate) =>
        candidate._id === item._id ||
        candidate._id === item.productId ||
        candidate.id === item.id ||
        candidate.slug === item.slug
    );
    if (!product || product.isPublished === false) return { error: `Product unavailable: ${item.name || item._id}` };
    const qty = Math.max(1, Number(item.qty || item.quantity || 1));
    const { variant, stock } = readVariantStock(product, item);
    if (stock < qty) return { error: `Insufficient stock for ${product.name}` };
    const unitPrice = Number(product.price || 0);
    subtotal += unitPrice * qty;
    resolvedItems.push({
      productId: product._id,
      slug: product.slug,
      name: product.name,
      image: product.images?.[0] || "",
      qty,
      price: unitPrice,
      size: item.size || variant?.size || "",
      colour: item.colour || variant?.colour || "",
      variantSku: item.variantSku || variant?.sku || "",
    });
  }

  const shipping = config.getConfig("shipping");
  const freeThreshold = Number(shipping.freeShippingThreshold || 0);
  const flatShippingFee = Number(shipping.flatShippingFee || 0);
  const codExtraFee = body.paymentMethod === "cod" ? Number(shipping.codExtraFee || 0) : 0;
  const gstPercent = Number(shipping.gstPercent || 0);
  const shippingFee = freeThreshold > 0 && subtotal >= freeThreshold ? 0 : flatShippingFee;
  const gst = Math.round((subtotal * gstPercent) / 100);
  const total = subtotal + shippingFee + codExtraFee + gst;
  const orderNumber = `SP-${new Date().toISOString().slice(0, 10).replace(/-/g, "")}-${crypto.randomBytes(3).toString("hex").toUpperCase()}`;

  return {
    order: {
      _id: crypto.randomUUID(),
      orderNumber,
      user: req.user.id,
      items: resolvedItems,
      subtotal,
      shippingFee,
      codExtraFee,
      gst,
      total,
      amount: total,
      shippingAddress,
      paymentMethod: body.paymentMethod || "cod",
      status: "confirmed",
      paymentStatus: "pending",
      createdAt: new Date().toISOString(),
    },
  };
}

function orderWeightGrams(order) {
  const fallback = delhivery.config().defaultWeightGrams;
  return Math.max(
    fallback,
    (order.items || []).reduce(
      (sum, item) => sum + Math.max(1, Number(item.qty || 1)) * Math.max(1, Number(item.weightGrams || fallback)),
      0
    )
  );
}

function applyPricingSnapshot(order, pricing = {}) {
  if (!Number.isFinite(Number(pricing.shippingFee))) return;
  order.shippingFee = Math.max(0, Number(pricing.shippingFee));
  order.total = Number(order.subtotal || 0) + Number(order.shippingFee || 0) + Number(order.codExtraFee || 0) + Number(order.gst || 0);
  order.amount = order.total;
}

async function prepareOrderDelivery(order, pricingSnapshot) {
  order.shipmentWeightGrams = orderWeightGrams(order);
  if (pricingSnapshot) {
    applyPricingSnapshot(order, pricingSnapshot);
    return;
  }
  if (!delhivery.configured()) {
    order.serviceabilityStatus = "not_configured";
    return;
  }
  try {
    const serviceability = await delhivery.checkServiceability(order.shippingAddress.pincode);
    order.serviceability = serviceability;
    order.serviceabilityStatus = serviceability.serviceable ? "serviceable" : "unserviceable";
    if (!serviceability.serviceable) {
      const error = new Error("Delivery is not available for this PIN code.");
      error.code = "UNSERVICEABLE_PINCODE";
      throw error;
    }
    if (order.paymentMethod === "cod" && !serviceability.codAvailable) {
      const error = new Error("Cash on Delivery is not available for this PIN code. Please choose online payment.");
      error.code = "COD_UNAVAILABLE";
      throw error;
    }
    const charge = await delhivery.calculateShipping({
      destinationPincode: order.shippingAddress.pincode,
      paymentMode: order.paymentMethod === "cod" ? "COD" : "Pre-paid",
      weightGrams: order.shipmentWeightGrams,
    });
    if (charge !== null) applyPricingSnapshot(order, { shippingFee: charge });
  } catch (err) {
    if (["UNSERVICEABLE_PINCODE", "COD_UNAVAILABLE"].includes(err.code)) throw err;
    order.serviceabilityStatus = "pending";
    order.shippingApiError = err.message;
    console.error(`[delhivery] Serviceability/rate check failed for ${order.orderNumber}: ${err.message}`);
  }
}

function deferOnlineDeliveryCheck(order) {
  order.shipmentWeightGrams = orderWeightGrams(order);
  order.serviceabilityStatus = "payment_pending";
}

function appendShipmentTimeline(order, item) {
  const timeline = Array.isArray(order.shipmentTimeline) ? order.shipmentTimeline : [];
  const fingerprint = `${item.status}|${item.createdAt}|${item.location || ""}`;
  if (!timeline.some((entry) => `${entry.status}|${entry.createdAt}|${entry.location || ""}` === fingerprint)) {
    timeline.push(item);
  }
  order.shipmentTimeline = timeline.sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
}

function syncShipmentFields(order, shipment) {
  const now = new Date().toISOString();
  order.trackingNumber = shipment.trackingNumber || shipment.waybill || order.trackingNumber || "";
  order.shipmentId = shipment.shipmentId || order.shipmentId || "";
  order.waybill = shipment.waybill || order.waybill || order.trackingNumber || "";
  order.courierPartner = shipment.courierPartner || "Delhivery";
  order.shipmentStatus = shipment.shipmentStatus || order.shipmentStatus || "pending";
  order.estimatedDeliveryDate = shipment.estimatedDeliveryDate || order.estimatedDeliveryDate || "";
  order.shipmentLastSyncTime = now;
  order.shipmentError = "";
  order.delivery = {
    ...(order.delivery || {}),
    provider: order.courierPartner,
    trackingNumber: order.trackingNumber,
    waybill: order.waybill,
    shipmentId: order.shipmentId,
    status: order.shipmentStatus,
    estimatedDeliveryDate: order.estimatedDeliveryDate,
    updatedAt: now,
  };
  if (["picked_up", "in_transit", "out_for_delivery", "delivered", "cancelled", "rto"].includes(order.shipmentStatus)) {
    order.status = order.shipmentStatus;
  }
  for (const item of shipment.timeline || []) appendShipmentTimeline(order, item);
  if (!(shipment.timeline || []).length) {
    appendShipmentTimeline(order, {
      status: order.shipmentStatus,
      label: shipment.rawStatus || "Shipment created",
      location: "",
      createdAt: now,
    });
  }
  order.updatedAt = now;
}

async function createDelhiveryShipment(order) {
  if (!delhivery.configured()) {
    order.shipmentStatus = "pending";
    order.shipmentError = "Delhivery is not configured.";
    store.saveOrders();
    return { success: false, pending: true, message: order.shipmentError };
  }
  try {
    const shipment = await delhivery.createShipment(order);
    syncShipmentFields(order, shipment);
    store.saveOrders();
    return { success: true, shipment };
  } catch (err) {
    order.shipmentStatus = "pending";
    order.courierPartner = "Delhivery";
    order.shipmentError = err.message;
    order.shipmentLastSyncTime = new Date().toISOString();
    store.saveOrders();
    console.error(`[delhivery] Shipment creation failed for ${order.orderNumber}: ${err.message}`);
    return { success: false, pending: true, message: err.message };
  }
}

async function refreshDelhiveryShipment(order) {
  const waybill = order.waybill || order.trackingNumber || order.delivery?.trackingNumber;
  if (!waybill) throw new Error("This order does not have a Delhivery waybill yet.");
  const shipment = await delhivery.trackShipment(waybill);
  syncShipmentFields(order, shipment);
  store.saveOrders();
  return shipment;
}

function decrementStock(order) {
  const products = store.getProducts();
  order.items.forEach((item) => {
    const product = products.find((candidate) => candidate._id === item.productId);
    if (!product) return;
    if (item.variantSku || item.size || item.colour) {
      const variant = (product.variants || []).find((candidate) => {
        const skuOk = !item.variantSku || candidate.sku === item.variantSku;
        const sizeOk = !item.size || candidate.size === item.size;
        const colourOk = !item.colour || candidate.colour === item.colour;
        return skuOk && sizeOk && colourOk;
      });
      if (variant) variant.stock = Math.max(0, Number(variant.stock || 0) - item.qty);
    }
    product.stock = Math.max(0, Number(product.stock || 0) - item.qty);
  });
  store.saveProducts();
}

function restoreStock(order) {
  if (order.stockRestored) return;
  const products = store.getProducts();
  order.items.forEach((item) => {
    const product = products.find((candidate) => candidate._id === item.productId);
    if (!product) return;
    if (item.variantSku || item.size || item.colour) {
      const variant = (product.variants || []).find((candidate) => {
        const skuOk = !item.variantSku || candidate.sku === item.variantSku;
        const sizeOk = !item.size || candidate.size === item.size;
        const colourOk = !item.colour || candidate.colour === item.colour;
        return skuOk && sizeOk && colourOk;
      });
      if (variant) variant.stock = Number(variant.stock || 0) + item.qty;
    }
    product.stock = Number(product.stock || 0) + item.qty;
  });
  order.stockRestored = true;
  store.saveProducts();
}

function slugify(value) {
  return String(value || "product")
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}

function uniqueSlug(name, products, currentId) {
  const base = slugify(name);
  const taken = new Set(
    products
      .filter((product) => product._id !== currentId && product.id !== currentId)
      .map((product) => product.slug)
  );
  if (!taken.has(base)) return base;
  let suffix = 2;
  while (taken.has(`${base}-${suffix}`)) suffix += 1;
  return `${base}-${suffix}`;
}

function parseList(value) {
  if (Array.isArray(value)) return value.map(String).map((item) => item.trim()).filter(Boolean);
  if (value === null || value === undefined) return [];
  return String(value)
    .split(/[,\n|]+/)
    .map((item) => item.trim())
    .filter(Boolean);
}

function pickField(input, names) {
  for (const name of names) {
    if (input[name] !== undefined && input[name] !== null && input[name] !== "") return input[name];
    const match = Object.keys(input).find((key) => key.toLowerCase().replace(/[^a-z0-9]/g, "") === name.toLowerCase().replace(/[^a-z0-9]/g, ""));
    if (match && input[match] !== undefined && input[match] !== null && input[match] !== "") return input[match];
  }
  return "";
}

function normalizeImages(images) {
  if (Array.isArray(images)) return images.map(String).map((item) => item.trim()).filter(Boolean);
  if (typeof images === "string") {
    return images
      .split(/[,\n|]+/)
      .map((item) => item.trim())
      .filter(Boolean);
  }
  return [];
}

function uploadedMedia() {
  try {
    fs.mkdirSync(uploadsDir, { recursive: true });
    return fs
      .readdirSync(uploadsDir)
      .filter((file) => /\.(png|jpe?g|webp|gif)$/i.test(file))
      .map((file) => {
        const base = path.basename(file, path.extname(file));
        const code = base.split(/[-_\s.]+/).find((part) => /\d/.test(part)) || base;
        return { filename: file, code, url: `/uploads/${file}` };
      });
  } catch {
    return [];
  }
}

function resolveImageCode(code, media = uploadedMedia()) {
  const wanted = String(code || "").trim();
  if (!wanted) return "";
  const normalized = wanted.toLowerCase().replace(/\.[a-z0-9]+$/i, "");
  const match = media.find((item) => {
    const filename = item.filename.toLowerCase();
    const base = path.basename(item.filename, path.extname(item.filename)).toLowerCase();
    return item.code.toLowerCase() === normalized || base === normalized || base.startsWith(`${normalized}-`) || base.startsWith(`${normalized}_`) || filename.includes(normalized);
  });
  return match?.url || "";
}

function imagePriorityScore(image, modelReference = "") {
  const text = `${image} ${modelReference}`.toLowerCase();
  if (modelReference && image.toLowerCase().includes(String(modelReference).toLowerCase())) return -30;
  if (/(model|child|kid|wear|worn|front|look)/i.test(text)) return -20;
  if (/(flat|back|detail|close|fabric|tag)/i.test(text)) return 10;
  return 0;
}

function uniqueValues(values) {
  return [...new Set(values.map(String).map((item) => item.trim()).filter(Boolean))];
}

function resolveProductImages(input) {
  const media = uploadedMedia();
  const imageCodes = parseList(pickField(input, ["imageCodes", "imageCode", "imagesCode", "image code", "image codes"]));
  const modelImageCode = String(pickField(input, ["modelImageCode", "featuredImageCode", "primaryImageCode", "model image code", "featured image code"]) || "").trim();
  const directImages = normalizeImages(input.images || input.imageUrls || input.imageURL || input.image);
  const missingImageCodes = [];
  const mapped = imageCodes.map((code) => {
    const url = resolveImageCode(code, media);
    if (!url) missingImageCodes.push(code);
    return url;
  }).filter(Boolean);
  const modelUrl = modelImageCode ? resolveImageCode(modelImageCode, media) : "";
  if (modelImageCode && !modelUrl) missingImageCodes.push(modelImageCode);
  const images = uniqueValues([modelUrl, ...mapped, ...directImages])
    .sort((a, b) => imagePriorityScore(a, modelImageCode) - imagePriorityScore(b, modelImageCode));
  return { images, imageCodes, modelImageCode, missingImageCodes: uniqueValues(missingImageCodes) };
}

function normalizeCategory(input) {
  const rawParent = String(pickField(input, ["parentCategory", "parent category", "gender", "department"]) || "").trim();
  const rawChild = String(pickField(input, ["childCategory", "child category", "subcategory", "sub category", "category"]) || "").trim();
  const legacyCategory = String(input.category || "").trim();
  let parentCategory = Object.keys(CATEGORY_TREE).find((item) => item.toLowerCase() === rawParent.toLowerCase()) || "";
  let childCategory = rawChild;

  if (!parentCategory) {
    parentCategory = Object.keys(CATEGORY_TREE).find((parent) =>
      [rawChild, legacyCategory, ...(input.tags || [])].join(" ").toLowerCase().includes(parent.toLowerCase())
    ) || "";
  }
  if (!parentCategory) parentCategory = /boy/i.test(legacyCategory) ? "Boys" : /girl/i.test(legacyCategory) ? "Girls" : "Girls";

  const allowed = CATEGORY_TREE[parentCategory] || [];
  const matchedChild = allowed.find((item) => item.toLowerCase() === childCategory.toLowerCase());
  if (matchedChild) childCategory = matchedChild;
  if (!childCategory || !allowed.includes(childCategory)) {
    childCategory = allowed.find((item) => item.toLowerCase() === legacyCategory.toLowerCase()) || allowed[0] || "Kidswear";
  }
  return { parentCategory, childCategory, category: childCategory };
}

function normalizeColorImages(input, defaultImages) {
  let raw = input.colorImages || input.colorWiseImages || input.galleryByColor || {};
  if (typeof raw === "string" && raw.trim().startsWith("{")) {
    try {
      raw = JSON.parse(raw);
    } catch {
      raw = {};
    }
  }
  const media = uploadedMedia();
  const result = {};
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    Object.entries(raw).forEach(([color, value]) => {
      const codesOrUrls = parseList(value);
      const missing = [];
      const resolved = codesOrUrls.map((item) => {
        if (/^(https?:)?\/\//i.test(item) || item.startsWith("/uploads/")) return item;
        const url = resolveImageCode(item, media);
        if (!url) missing.push(item);
        return url;
      }).filter(Boolean);
      result[color] = uniqueValues(resolved.length ? resolved : defaultImages).sort((a, b) => imagePriorityScore(a) - imagePriorityScore(b));
    });
  }
  Object.keys(input).forEach((key) => {
    const match = key.match(/^(.+?)\s*(?:images|image codes|gallery)$/i);
    if (!match) return;
    const color = match[1].trim();
    if (!color || /^(product|image|model|featured|primary)$/i.test(color)) return;
    const resolved = parseList(input[key]).map((item) => resolveImageCode(item, media) || item).filter(Boolean);
    if (resolved.length) result[color] = uniqueValues(resolved).sort((a, b) => imagePriorityScore(a) - imagePriorityScore(b));
  });
  return result;
}

function normalizeVariants(input, sku, price) {
  const incoming = Array.isArray(input.variants) ? input.variants : [];
  const colors = uniqueValues([
    ...parseList(input.colors || input.colours || input.color || input.colour),
    ...incoming.map((variant) => variant.color || variant.colour).filter(Boolean),
  ]);
  const ageGroups = uniqueValues([
    ...parseList(input.ageGroups || input.sizes || input.size || input.ageGroup),
    ...incoming.map((variant) => variant.ageGroup || variant.size).filter(Boolean),
  ]).filter((item) => AGE_GROUPS.includes(item));
  const finalColors = colors.length ? colors : uniqueValues(incoming.map((variant) => variant.color || variant.colour).filter(Boolean));
  const finalAgeGroups = ageGroups.length ? ageGroups : uniqueValues(incoming.map((variant) => variant.ageGroup || variant.size).filter(Boolean)).filter(Boolean);
  const sourceStock = Number(input.stock || 0);

  const generated = [];
  if (finalColors.length && finalAgeGroups.length) {
    finalColors.forEach((color) => {
      finalAgeGroups.forEach((ageGroup) => {
        const existing = incoming.find((variant) =>
          String(variant.color || variant.colour || "").toLowerCase() === color.toLowerCase() &&
          String(variant.ageGroup || variant.size || "").toLowerCase() === ageGroup.toLowerCase()
        );
        generated.push({
          ageGroup,
          size: ageGroup,
          color,
          colour: color,
          stock: Number(existing?.stock ?? sourceStock),
          sku: String(existing?.sku || `${sku}_${ageGroup}`).trim(),
          priceOverride: existing?.priceOverride !== undefined && existing?.priceOverride !== "" ? Number(existing.priceOverride) : undefined,
        });
      });
    });
  } else {
    incoming.forEach((variant, index) => {
      const ageGroup = variant.ageGroup || variant.size || "";
      const color = variant.color || variant.colour || "";
      generated.push({
        ...variant,
        ageGroup,
        size: ageGroup,
        color,
        colour: color,
        stock: Number(variant.stock || 0),
        sku: String(variant.sku || `${sku}_${ageGroup || index + 1}`).trim(),
        priceOverride: variant.priceOverride !== undefined && variant.priceOverride !== "" ? Number(variant.priceOverride) : undefined,
      });
    });
  }
  const seen = new Set();
  const variants = generated.filter((variant) => {
    const key = `${variant.color}|${variant.ageGroup}|${variant.sku}`.toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return variant.ageGroup || variant.color || variant.sku;
  });
  return {
    variants,
    colors: uniqueValues([...finalColors, ...variants.map((variant) => variant.color).filter(Boolean)]),
    ageGroups: uniqueValues([...finalAgeGroups, ...variants.map((variant) => variant.ageGroup).filter(Boolean)]),
    stock: variants.length ? variants.reduce((sum, variant) => sum + Number(variant.stock || 0), 0) : Number(input.stock || 0),
  };
}

function normalizeProduct(input, products, currentId) {
  const name = String(input.name || "").trim();
  if (!name) return null;
  const now = new Date().toISOString();
  const id = currentId || `PRD-${Date.now()}-${crypto.randomBytes(3).toString("hex")}`;
  const price = Number(input.price || 0);
  const sku = String(input.sku || pickField(input, ["productCode", "styleCode", "code"]) || id).trim();
  const productNumber = String(
    input.productNumber ||
    pickField(input, ["product number", "productNumber", "productNo", "product code"]) ||
    sku
  ).trim();
  const tags = Array.isArray(input.tags)
    ? input.tags
    : parseList(input.tags);
  const category = normalizeCategory({ ...input, tags });
  const imageInfo = resolveProductImages(input);
  const variantInfo = normalizeVariants(input, sku, price);
  const colorImages = normalizeColorImages(input, imageInfo.images);
  return {
    ...input,
    _id: id,
    name,
    slug: uniqueSlug(input.slug || name, products, id),
    sku,
    productNumber,
    ...category,
    price,
    mrp: Number(input.mrp || price),
    stock: variantInfo.stock,
    images: imageInfo.images,
    imageCodes: imageInfo.imageCodes,
    modelImageCode: imageInfo.modelImageCode,
    missingImageCodes: imageInfo.missingImageCodes,
    colorImages,
    colors: variantInfo.colors,
    ageGroups: variantInfo.ageGroups,
    variants: variantInfo.variants,
    tags,
    isPublished: input.isPublished !== undefined ? String(input.isPublished).toLowerCase() !== "false" : true,
    updatedAt: now,
    createdAt: input.createdAt || now,
    importWarnings: imageInfo.missingImageCodes.length ? [`Missing image codes: ${imageInfo.missingImageCodes.join(", ")}`] : [],
  };
}

function duplicateProductIdentifier(products, product, currentId = "") {
  const productNumber = String(product.productNumber || "").trim().toLowerCase();
  const sku = String(product.sku || "").trim().toLowerCase();
  return products.find((item) => {
    if (item._id === currentId || item.id === currentId) return false;
    const existingNumber = String(item.productNumber || item.sku || "").trim().toLowerCase();
    const existingSku = String(item.sku || "").trim().toLowerCase();
    return (productNumber && existingNumber === productNumber) || (sku && existingSku === sku);
  });
}

function isNewArrivalProduct(product) {
  if (product.newArrival === true || product.isNew === true) return true;
  if ((product.tags || []).some((tag) => /new\s*arrival/i.test(String(tag)))) return true;
  const createdAt = Date.parse(product.createdAt || "");
  return Number.isFinite(createdAt) && Date.now() - createdAt <= 120 * 24 * 60 * 60 * 1000;
}

function matchesProductCategory(product, category) {
  const wanted = String(category || "").trim().toLowerCase();
  if (!wanted || wanted === "all") return true;
  if (wanted === "new arrivals" || wanted === "new-arrivals") return isNewArrivalProduct(product);
  return [product.category, product.parentCategory, product.childCategory]
    .some((value) => String(value || "").trim().toLowerCase() === wanted);
}

function normalizeSavedAddresses(addresses = []) {
  const normalized = addresses
    .filter((address) => address && typeof address === "object")
    .map((address) => ({
      ...address,
      id: address.id || crypto.randomUUID(),
      ...normalizeShippingAddress(address),
      label: String(address.label || "").trim(),
      isDefault: Boolean(address.isDefault),
    }))
    .slice(0, 20);
  if (normalized.length && !normalized.some((address) => address.isDefault)) {
    normalized[0].isDefault = true;
  }
  let foundDefault = false;
  normalized.forEach((address) => {
    if (address.isDefault && !foundDefault) {
      foundDefault = true;
      return;
    }
    address.isDefault = false;
  });
  return normalized.sort((a, b) => Number(b.isDefault) - Number(a.isDefault));
}

function customerSummary(user) {
  const orders = store.getOrders().filter((order) => order.user === user.id);
  const totalSpent = orders.reduce((sum, order) => sum + Number(order.total || order.amount || 0), 0);
  return {
    ...publicUser(user),
    status: user.status || "active",
    orderCount: orders.length,
    totalSpent,
    lastOrderAt: orders[0]?.createdAt || "",
  };
}

function writeInvoicePdf(res, order, user) {
  const doc = new PDFDocument({ margin: 48, size: "A4" });
  const invoiceId = `INV-${order.orderNumber || order._id}`;
  const shipping = config.getConfig("shipping");
  const gstPercent = Number(order.gstPercent ?? shipping.gstPercent ?? 0);
  const taxableValue = Number(order.subtotal || 0);
  const gstAmount = Number(order.gst || (gstPercent ? taxableValue * gstPercent / 100 : 0));
  res.setHeader("Content-Type", "application/pdf");
  res.setHeader("Content-Disposition", `attachment; filename=${invoiceId}.pdf`);
  doc.pipe(res);
  doc.fontSize(22).fillColor("#df3f63").text("Salty Pumpkin", { continued: false });
  doc.moveDown(0.3).fontSize(10).fillColor("#555").text("SAURYAINSTA FASHIONS PRIVATE LIMITED");
  doc.text("Premium kidswear India");
  if (shipping.gstin) doc.text(`GSTIN: ${shipping.gstin}`);
  doc.moveDown();
  doc.fontSize(16).fillColor("#111").text("Tax Invoice");
  doc.fontSize(10).fillColor("#555").text(`Invoice: ${invoiceId}`);
  doc.text(`Date: ${new Date(order.createdAt || Date.now()).toLocaleDateString("en-IN")}`);
  doc.text(`Order: ${order.orderNumber || order._id}`);
  doc.moveDown();
  doc.fontSize(12).fillColor("#111").text("Customer Details");
  doc.fontSize(10).fillColor("#555").text(user?.name || order.shippingAddress?.name || order.user || "Customer");
  doc.text(user?.email || "");
  doc.text(order.shippingAddress?.phone || user?.phone || "");
  doc.moveDown();
  doc.fontSize(12).fillColor("#111").text("Shipping Address");
  doc.fontSize(10).fillColor("#555").text([
    order.shippingAddress?.line1,
    order.shippingAddress?.city,
    order.shippingAddress?.state,
    order.shippingAddress?.pincode,
  ].filter(Boolean).join(", ") || "Not provided");
  doc.moveDown();
  doc.fontSize(12).fillColor("#111").text("Items");
  doc.moveDown(0.4);
  (order.items || []).forEach((item) => {
    doc.fontSize(10).fillColor("#222").text(`${item.name} x ${item.qty}`, { continued: true });
    doc.text(`Rs. ${Number(item.price * item.qty || 0).toLocaleString("en-IN")}`, { align: "right" });
  });
  doc.moveDown();
  [
    ["Subtotal", order.subtotal],
    [`GST (${gstPercent || 0}%)`, gstAmount],
    ["Shipping", order.shippingFee],
    ["COD Fee", order.codExtraFee],
    ["Discount", order.discount || 0],
    ["Grand Total", order.total || order.amount],
  ].forEach(([label, value]) => {
    doc.fontSize(label === "Grand Total" ? 12 : 10).fillColor(label === "Grand Total" ? "#111" : "#555");
    doc.text(label, { continued: true });
    doc.text(`Rs. ${Number(value || 0).toLocaleString("en-IN")}`, { align: "right" });
  });
  doc.moveDown();
  doc.fontSize(10).fillColor("#555").text(`Payment Method: ${order.paymentMethod || "cod"}`);
  doc.text(`Payment Status: ${order.paymentStatus || "pending"}`);
  doc.text(`Taxable Value: Rs. ${Number(taxableValue || 0).toLocaleString("en-IN")}`);
  if (order.paymentId) doc.text(`Razorpay Payment ID: ${order.paymentId}`);
  doc.moveDown().text("Thank you for shopping with Salty Pumpkin.");
  doc.end();
}

// ---------------------------------------------------------------------------
// Global middleware
// ---------------------------------------------------------------------------
app.use(
  helmet({
    contentSecurityPolicy: false,
    crossOriginOpenerPolicy: { policy: "same-origin-allow-popups" },
    crossOriginEmbedderPolicy: false,
    crossOriginResourcePolicy: false,
  })
);
app.use(compression());

// Always enforce CORS with strict origin checking
app.use((req, res, next) => {
  const allowedOrigins = String(config.get("domain.allowedOrigins") || "")
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean);

  const finalOrigins = allowedOrigins.length > 0 ? allowedOrigins : [];

  cors({
    origin(origin, callback) {
      if (!origin) return callback(null, true);
      if (finalOrigins.length === 0) {
        return callback(new Error("CORS not allowed for this origin"));
      }
      if (finalOrigins.includes(origin)) {
        callback(null, true);
      } else {
        callback(new Error("Not allowed by CORS"));
      }
    },
    credentials: true,
  })(req, res, next);
});

// Razorpay webhook needs raw body
app.use((req, res, next) => {
  if (req.originalUrl === "/api/payments/webhook") {
    next();
    return;
  }
  express.json({ limit: "25mb" })(req, res, next);
});

// ---- Rate Limiters ----
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 50,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, message: "Too many attempts. Please try again later." },
});
app.use("/api/auth", authLimiter);

const otpSendLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 8,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, message: "Too many OTP requests. Please try again later." },
});
const otpVerifyLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 20,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, message: "Too many verification attempts. Please try again later." },
});
const contactLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, message: "Too many messages were sent. Please try again later." },
});

const apiLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 200,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, message: "Too many requests. Please try again later." },
});
const writeLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 50,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, message: "Too many write requests. Please slow down." },
});

app.use("/api", apiLimiter);
app.use("/api/orders", writeLimiter);
app.use("/api/payments", writeLimiter);
app.use("/api/admin", writeLimiter);
app.use("/api/contact", contactLimiter);

// Redirects (optional)
app.use((req, res, next) => {
  if (req.path.startsWith("/api/")) {
    next();
    return;
  }
  try {
    const redirects = JSON.parse(fs.readFileSync(redirectFile, "utf8"));
    const currentPath = req.path.replace(/\/+$/, "") || "/";
    const match = Array.isArray(redirects)
      ? redirects.find((item) => {
        const oldPath = String(item.oldUrl || item.old || "").replace(/^https?:\/\/[^/]+/i, "").replace(/\/+$/, "") || "/";
        return oldPath === currentPath;
      })
      : null;
    if (match?.newUrl || match?.new) {
      res.redirect(Number(match.status) === 302 ? 302 : 301, match.newUrl || match.new);
      return;
    }
  } catch {
    // Redirect map is optional.
  }
  next();
});

// ---------------------------------------------------------------------------
// Health
// ---------------------------------------------------------------------------
app.get("/api/health", (req, res) => {
  res.json({
    success: true,
    status: "ok",
    uptime: process.uptime(),
    env: NODE_ENV,
    persistent: store.isPersistent(),
    paymentsConfigured: paymentsConfigured(),
    delhiveryConfigured: delhivery.configured(),
  });
});

app.get("/api/storefront/settings", (req, res) => {
  const settings = config.publicSettings();
  res.json({
    success: true,
    settings: {
      content: settings.content,
      coupons: settings.coupons,
      categories: settings.categories,
      cms: settings.cms,
      filters: settings.filters,
      sizeCharts: settings.sizeCharts,
      seo: settings.seo,
      tracking: settings.tracking,
      analytics: settings.analytics,
      store: settings.store,
      publish: settings.publish,
    },
  });
});

app.get("/api/location/pincode/:pincode", async (req, res) => {
  const pincode = String(req.params.pincode || "").trim();
  if (!/^\d{6}$/.test(pincode)) {
    res.status(400).json({ success: false, message: "Enter a valid 6-digit PIN code." });
    return;
  }
  try {
    const response = await fetch(`https://api.postalpincode.in/pincode/${pincode}`);
    if (!response.ok) throw new Error(`PIN service returned ${response.status}`);
    const payload = await response.json();
    const office = payload?.[0]?.PostOffice?.[0];
    if (!office) {
      res.status(404).json({ success: false, message: "PIN code not found." });
      return;
    }
    res.json({
      success: true,
      location: {
        city: office.Block || office.Name || office.Division || "",
        district: office.District || "",
        state: office.State || "",
        pincode,
        country: "India",
      },
    });
  } catch (err) {
    console.warn(`[location] PIN lookup failed: ${err.message}`);
    res.status(502).json({ success: false, message: "PIN lookup is temporarily unavailable. Enter the address manually." });
  }
});

app.get("/api/delivery/serviceability/:pincode", async (req, res) => {
  const pincode = String(req.params.pincode || "").replace(/\D/g, "").slice(0, 6);
  if (!/^\d{6}$/.test(pincode)) {
    res.status(400).json({ success: false, message: "Enter a valid 6-digit PIN code." });
    return;
  }
  if (!delhivery.configured()) {
    res.status(503).json({ success: false, available: false, message: "Delivery validation is temporarily unavailable." });
    return;
  }
  try {
    const serviceability = await delhivery.checkServiceability(pincode);
    res.json({
      success: true,
      available: serviceability.serviceable,
      ...serviceability,
      message: serviceability.serviceable
        ? "Delivery is available for this PIN code."
        : "We do not currently deliver to this PIN code.",
    });
  } catch (err) {
    console.error(`[delhivery] Serviceability check failed for ${pincode}: ${err.message}`);
    res.status(502).json({ success: false, available: false, message: "Could not verify delivery right now. Please try again." });
  }
});

app.post("/api/contact", contactLimiter, (req, res) => {
  const name = String(req.body.name || "").trim();
  const email = String(req.body.email || "").trim().toLowerCase();
  const phone = String(req.body.phone || "").replace(/\D/g, "").slice(-10);
  const subject = String(req.body.subject || "General enquiry").trim();
  const message = String(req.body.message || "").trim();
  if (!name || !message || (!email && !phone)) {
    res.status(400).json({
      success: false,
      message: "Enter your name, message, and either an email address or phone number.",
    });
    return;
  }
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    res.status(400).json({ success: false, message: "Enter a valid email address." });
    return;
  }
  const contactMessage = {
    id: crypto.randomUUID(),
    name,
    email,
    phone,
    subject,
    message: message.slice(0, 5000),
    smsNotificationTo: config.get("content.contactSmsRecipient") || config.get("store.supportPhone") || "",
    status: "new",
    createdAt: new Date().toISOString(),
  };
  store.getContactMessages().unshift(contactMessage);
  store.saveContactMessages();
  res.status(201).json({
    success: true,
    reference: contactMessage.id,
    message: "Thanks. Your message has been sent to the Salty Pumpkin team.",
  });
});

// ---------------------------------------------------------------------------
// Auth
// ---------------------------------------------------------------------------
app.post("/api/auth/firebase-session", async (req, res) => {
  const idToken = String(req.body.idToken || "");
  if (!idToken) {
    res.status(400).json({ success: false, message: "Sign-in could not be verified." });
    return;
  }
  try {
    const decoded = await verifyFirebaseIdToken(idToken);
    const email = String(decoded.email || "").trim().toLowerCase();
    const users = store.getUsers();
    let user = users.find((item) => item.firebaseUid === decoded.uid || (email && item.email === email));
    if (!user) {
      user = {
        id: decoded.uid,
        firebaseUid: decoded.uid,
        email,
        phone: decoded.phone_number || "",
        name: decoded.name || email.split("@")[0] || "Salty Pumpkin Customer",
        photoURL: decoded.picture || "",
        provider: decoded.firebase?.sign_in_provider || "password",
        role: "customer",
        passwordHash: "",
        addresses: [],
        wishlist: [],
        createdAt: new Date().toISOString(),
      };
      users.push(user);
    } else {
      user.firebaseUid = decoded.uid;
      user.email = email || user.email || "";
      user.phone = decoded.phone_number || user.phone || "";
      user.name = decoded.name || user.name || email.split("@")[0] || "Salty Pumpkin Customer";
      user.photoURL = decoded.picture || user.photoURL || "";
      const signInProvider = decoded.firebase?.sign_in_provider || "";
      user.provider = signInProvider === "custom" && user.provider === "phone" ? "phone" : signInProvider || user.provider || "password";
      user.role = user.role === "admin" ? "admin" : "customer";
      user.lastLoginAt = new Date().toISOString();
    }
    store.saveUsers();
    const safeUser = publicUser(user);
    res.json({ success: true, user: safeUser, token: createToken(safeUser) });
  } catch (err) {
    console.warn(`[auth] Firebase session verification failed: ${err.message}`);
    res.status(401).json({ success: false, message: "Sign-in could not be verified. Please try again." });
  }
});

function normalizePhone(countryCode, phone) {
  const code = String(countryCode || "+91").replace(/[^\d+]/g, "");
  const local = String(phone || "").replace(/\D/g, "");
  const normalizedCode = code.startsWith("+") ? code : `+${code}`;
  if (!/^\+\d{1,4}$/.test(normalizedCode) || !/^\d{7,12}$/.test(local)) return null;
  return { countryCode: normalizedCode, local, e164: `${normalizedCode}${local}`, providerPhone: `${normalizedCode.replace("+", "")}${local}` };
}

function normalizeEmail(email) {
  const value = String(email || "").trim().toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value) ? value : "";
}

function randomOtp() {
  return String(crypto.randomInt(100000, 1000000));
}

function otpHash(target, otp) {
  return crypto.createHash("sha256").update(`${target}:${otp}:${JWT_SECRET}`).digest("hex");
}

function smtpRead(socket) {
  return new Promise((resolve, reject) => {
    let buffer = "";
    const cleanup = () => {
      socket.off("data", onData);
      socket.off("error", onError);
    };
    const onError = (err) => {
      cleanup();
      reject(err);
    };
    const onData = (chunk) => {
      buffer += chunk.toString("utf8");
      const lines = buffer.split(/\r?\n/).filter(Boolean);
      const last = lines[lines.length - 1] || "";
      if (/^\d{3}\s/.test(last)) {
        cleanup();
        resolve(buffer);
      }
    };
    socket.on("data", onData);
    socket.on("error", onError);
  });
}

async function smtpCommand(socket, command, expected = /^[23]/) {
  if (command) socket.write(`${command}\r\n`);
  const response = await smtpRead(socket);
  if (!expected.test(response)) {
    throw new Error(response.split(/\r?\n/).find(Boolean) || "SMTP command failed");
  }
  return response;
}

function createSmtpSocket(emailConfig) {
  const port = Number(emailConfig.smtpPort || 587);
  const options = { host: emailConfig.smtpHost, port, servername: emailConfig.smtpHost };
  return new Promise((resolve, reject) => {
    const socket = port === 465 ? tls.connect(options) : net.connect(options);
    socket.setTimeout(15000, () => {
      socket.destroy(new Error("SMTP connection timed out"));
    });
    socket.once("error", reject);
    socket.once(port === 465 ? "secureConnect" : "connect", () => {
      socket.off("error", reject);
      resolve(socket);
    });
  });
}

async function sendEmailOtp(email, otp) {
  const emailConfig = config.getConfig("email");
  if (!config.groupConfigured("email")) {
    throw new Error("Email SMTP settings are not configured.");
  }
  let socket = await createSmtpSocket(emailConfig);
  try {
    await smtpCommand(socket, null);
    await smtpCommand(socket, `EHLO ${process.env.SMTP_HELO_DOMAIN || "saltypumpkin.local"}`);
    if (Number(emailConfig.smtpPort || 587) !== 465) {
      await smtpCommand(socket, "STARTTLS", /^220/);
      socket = tls.connect({ socket, servername: emailConfig.smtpHost });
      await new Promise((resolve, reject) => {
        socket.once("secureConnect", resolve);
        socket.once("error", reject);
      });
      await smtpCommand(socket, `EHLO ${process.env.SMTP_HELO_DOMAIN || "saltypumpkin.local"}`);
    }
    await smtpCommand(socket, "AUTH LOGIN", /^334/);
    await smtpCommand(socket, Buffer.from(emailConfig.smtpUser).toString("base64"), /^334/);
    await smtpCommand(socket, Buffer.from(emailConfig.smtpPass).toString("base64"));
    await smtpCommand(socket, `MAIL FROM:<${emailConfig.smtpFrom}>`);
    await smtpCommand(socket, `RCPT TO:<${email}>`);
    await smtpCommand(socket, "DATA", /^354/);
    const message = [
      `From: ${emailConfig.smtpFrom}`,
      `To: ${email}`,
      "Subject: Your Salty Pumpkin OTP",
      "MIME-Version: 1.0",
      "Content-Type: text/plain; charset=UTF-8",
      "",
      `Your Salty Pumpkin sign-in OTP is ${otp}.`,
      "This code expires in 5 minutes. If you did not request it, ignore this email.",
      ".",
    ].join("\r\n");
    await smtpCommand(socket, message);
    socket.write("QUIT\r\n");
  } finally {
    socket.end();
  }
}

app.post("/api/auth/send-otp", otpSendLimiter, async (req, res) => {
  const email = normalizeEmail(req.body.email);
  if (email) {
    const otps = store.getOtps();
    const existingIndex = otps.findIndex((item) => item.type === "email" && item.email === email);
    const existing = existingIndex >= 0 ? otps[existingIndex] : null;
    const now = Date.now();
    if (existing?.cooldownUntil > now) {
      res.status(429).json({
        success: false,
        message: "Please wait before requesting another OTP.",
        retryAfter: Math.ceil((existing.cooldownUntil - now) / 1000),
      });
      return;
    }
    const otp = randomOtp();
    const record = {
      type: "email",
      email,
      codeHash: otpHash(email, otp),
      expiresAt: now + 5 * 60 * 1000,
      cooldownUntil: now + 30 * 1000,
      resendCount: existing?.resendWindowUntil > now ? Number(existing.resendCount || 0) + 1 : 1,
      resendWindowUntil: existing?.resendWindowUntil > now ? existing.resendWindowUntil : now + 60 * 60 * 1000,
      verifyAttempts: 0,
      createdAt: new Date().toISOString(),
    };
    try {
      await sendEmailOtp(email, otp);
      if (existingIndex === -1) otps.push(record);
      else otps[existingIndex] = record;
      store.saveOtps();
      res.json({ success: true, message: "Email OTP sent successfully.", retryAfter: 30, expiresIn: 300, channel: "email" });
    } catch (err) {
      console.warn(`[otp] Email OTP send failed: ${err.message}`);
      res.status(503).json({ success: false, message: "Email OTP is temporarily unavailable. Configure SMTP settings in admin." });
    }
    return;
  }

  // Phone OTP – MSG91
  const phoneData = normalizePhone(req.body.countryCode, req.body.phone);
  if (!phoneData) {
    res.status(400).json({ success: false, message: "Enter a valid email address or mobile number." });
    return;
  }

  const config = msg91Config();
  if (!config.authKey) {
    res.status(503).json({ success: false, message: "SMS OTP is temporarily unavailable." });
    return;
  }

  const otps = store.getOtps();
  const existingIndex = otps.findIndex((item) => item.phone === phoneData.e164);
  const existing = existingIndex >= 0 ? otps[existingIndex] : null;
  const now = Date.now();

  if (existing?.cooldownUntil > now) {
    res.status(429).json({
      success: false,
      message: "Please wait before requesting another OTP.",
      retryAfter: Math.ceil((existing.cooldownUntil - now) / 1000),
    });
    return;
  }

  if (existing?.resendCount >= 4 && existing?.resendWindowUntil > now) {
    res.status(429).json({ success: false, message: "Maximum resend attempts reached. Please try again later." });
    return;
  }

  try {
    const mobile = formatPhoneNumber(phoneData, config.phoneFormat);
    const result = await sendMsg91Otp({
      authKey: config.authKey,
      mobile: mobile,
      templateId: config.templateId,
      senderId: config.senderId,
    });

    const record = {
      phone: phoneData.e164,
      providerPhone: mobile,
      sessionId: result.requestId,
      providerTemplateId: config.templateId,
      expiresAt: now + 5 * 60 * 1000,
      cooldownUntil: now + 30 * 1000,
      resendCount: existing?.resendWindowUntil > now ? Number(existing.resendCount || 0) + 1 : 1,
      resendWindowUntil: existing?.resendWindowUntil > now ? existing.resendWindowUntil : now + 60 * 60 * 1000,
      verifyAttempts: 0,
      createdAt: new Date().toISOString(),
    };

    if (existingIndex === -1) otps.push(record);
    else otps[existingIndex] = record;
    store.saveOtps();

    res.json({
      success: true,
      message: "SMS OTP sent successfully.",
      retryAfter: 30,
      expiresIn: 300,
      channel: "sms",
    });
  } catch (err) {
    console.warn(`[otp] MSG91 send failed for ${phoneData.e164}: ${err.message}`);
    res.status(502).json({ success: false, message: `Could not send SMS OTP. ${err.message}` });
  }
});

app.post("/api/auth/verify-otp", otpVerifyLimiter, async (req, res) => {
  const email = normalizeEmail(req.body.email);
  if (email) {
    const otp = String(req.body.otp || "");
    if (!/^\d{6}$/.test(otp)) {
      res.status(400).json({ success: false, message: "Enter the valid 6-digit OTP." });
      return;
    }
    const otps = store.getOtps();
    const record = otps.find((item) => item.type === "email" && item.email === email);
    if (!record || record.expiresAt < Date.now()) {
      if (record) {
        otps.splice(otps.indexOf(record), 1);
        store.saveOtps();
      }
      res.status(401).json({ success: false, message: "OTP expired. Please request a new one." });
      return;
    }
    record.verifyAttempts = Number(record.verifyAttempts || 0) + 1;
    if (record.verifyAttempts > 5) {
      otps.splice(otps.indexOf(record), 1);
      store.saveOtps();
      res.status(429).json({ success: false, message: "Maximum verification attempts reached. Request a new OTP." });
      return;
    }
    if (record.codeHash !== otpHash(email, otp)) {
      store.saveOtps();
      res.status(401).json({ success: false, message: "The OTP is incorrect or expired." });
      return;
    }
    const users = store.getUsers();
    let user = users.find((item) => item.email === email);
    if (!user) {
      user = {
        id: crypto.randomUUID(),
        firebaseUid: "",
        email,
        phone: "",
        name: email.split("@")[0] || "Salty Pumpkin Customer",
        provider: "email_otp",
        role: resolveRole({ email }) === "admin" ? "admin" : "customer",
        passwordHash: "",
        addresses: [],
        wishlist: [],
        createdAt: new Date().toISOString(),
      };
      users.push(user);
    } else {
      user.provider = user.provider || "email_otp";
      user.role = resolveRole({ email, phone: user.phone }) === "admin" ? "admin" : user.role || "customer";
      user.lastLoginAt = new Date().toISOString();
    }
    store.saveUsers();
    otps.splice(otps.indexOf(record), 1);
    store.saveOtps();
    res.json({ success: true, message: "Email verified successfully.", user: publicUser(user), token: createToken(publicUser(user)) });
    return;
  }

  // Phone OTP verification – MSG91
  const phoneData = normalizePhone(req.body.countryCode, req.body.phone);
  const otp = String(req.body.otp || "");
  if (!phoneData || !/^\d{6}$/.test(otp)) {
    res.status(400).json({ success: false, message: "Enter the valid 6-digit OTP." });
    return;
  }

  const otps = store.getOtps();
  const record = otps.find((item) => item.phone === phoneData.e164);
  if (!record || record.expiresAt < Date.now()) {
    if (record) {
      otps.splice(otps.indexOf(record), 1);
      store.saveOtps();
    }
    res.status(401).json({ success: false, message: "OTP expired. Please request a new one." });
    return;
  }

  record.verifyAttempts = Number(record.verifyAttempts || 0) + 1;
  if (record.verifyAttempts > 5) {
    otps.splice(otps.indexOf(record), 1);
    store.saveOtps();
    res.status(429).json({ success: false, message: "Maximum verification attempts reached. Request a new OTP." });
    return;
  }
  store.saveOtps();

  const config = msg91Config();
  if (!config.authKey) {
    res.status(503).json({ success: false, message: "SMS OTP is temporarily unavailable." });
    return;
  }

  try {
    const mobile = formatPhoneNumber(phoneData, config.phoneFormat);
    await verifyMsg91Otp({
      authKey: config.authKey,
      mobile: mobile,
      otp: otp,
    });

    const users = store.getUsers();
    let user = findUserByPhone(phoneData.e164);
    let firebaseUid = user?.firebaseUid || `phone_${crypto.createHash("sha256").update(phoneData.e164).digest("hex").slice(0, 28)}`;

    if (!user) {
      user = {
        id: firebaseUid,
        firebaseUid,
        email: "",
        phone: phoneData.e164,
        name: "Salty Pumpkin Customer",
        provider: "sms_otp",
        role: "customer",
        passwordHash: "",
        addresses: [],
        wishlist: [],
        createdAt: new Date().toISOString(),
      };
      users.push(user);
    } else {
      user.firebaseUid = user.firebaseUid || firebaseUid;
      user.phone = user.phone || phoneData.e164;
      user.provider = "sms_otp";
      user.role = user.role === "admin" ? "admin" : "customer";
      user.lastLoginAt = new Date().toISOString();
    }

    store.saveUsers();
    otps.splice(otps.indexOf(record), 1);
    store.saveOtps();

    res.json({
      success: true,
      message: "Phone verified successfully.",
      user: publicUser(user),
      token: createToken(publicUser(user)),
    });
  } catch (err) {
    console.warn(`[otp] MSG91 verify failed for ${phoneData.e164}: ${err.message}`);
    res.status(401).json({ success: false, message: err.message || "The OTP is incorrect or expired." });
  }
});

app.post("/api/auth/register", (req, res) => {
  const { email, password, name, phone } = req.body;
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email || "") || String(password || "").length < 6) {
    res.status(400).json({ success: false, message: "Enter a valid email and a 6+ character password" });
    return;
  }
  const lower = email.toLowerCase();
  const normalizedPhone = normalizeIdentityPhone(phone);
  let user = findUserByEmail(lower) || findUserByPhone(normalizedPhone);
  if (user?.passwordHash && user.email === lower) {
    res.status(409).json({ success: false, message: "Email already registered" });
    return;
  }
  if (user) {
    user.email = user.email || lower;
    user.phone = user.phone || normalizedPhone;
    user.name = name || user.name || lower.split("@")[0];
    user.passwordHash = user.passwordHash || hashPassword(password);
    user.provider = user.provider || "email";
    user.updatedAt = new Date().toISOString();
  } else {
    user = {
      id: crypto.randomUUID(),
      email: lower,
      phone: normalizedPhone,
      name: name || lower.split("@")[0],
      role: "customer",
      passwordHash: hashPassword(password),
      addresses: [],
      createdAt: new Date().toISOString(),
    };
    store.getUsers().push(user);
  }
  store.saveUsers();
  res.status(201).json({ success: true, user: publicUser(user), token: createToken(publicUser(user)) });
});

app.post("/api/auth/email-login", (req, res) => {
  const { email, password, name } = req.body;
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email || "") || String(password || "").length < 4) {
    res.status(400).json({ success: false, message: "Enter a valid email and password" });
    return;
  }
  const lower = email.toLowerCase();
  let user = findUserByEmail(lower);
  if (!user && resolveRole({ email: lower }) === "admin") {
    user = upsertBootstrapAdmin(lower, name, password);
  }
  if (!user || !verifyPassword(password, user.passwordHash)) {
    res.status(401).json({ success: false, message: "Invalid email or password" });
    return;
  }
  user.role = resolveRole({ email: lower, phone: user.phone }) === "admin" ? "admin" : user.role || "user";
  store.saveUsers();
  res.json({ success: true, user: publicUser(user), token: createToken(publicUser(user)) });
});

app.post("/api/auth/forgot-password", (req, res) => {
  const user = findUserByEmail(req.body.email);
  if (user) {
    const resets = store.getPasswordResets();
    const token = crypto.randomBytes(24).toString("hex");
    resets.unshift({
      token,
      userId: user.id,
      expiresAt: Date.now() + 30 * 60 * 1000,
      createdAt: new Date().toISOString(),
    });
    store.savePasswordResets();
    console.log(`[auth] Password reset token for ${user.email}: ${token}`);
  }
  res.json({ success: true, message: "If that email exists, reset instructions have been generated." });
});

app.post("/api/auth/reset-password", (req, res) => {
  const { token, password } = req.body;
  if (!token || String(password || "").length < 6) {
    res.status(400).json({ success: false, message: "Invalid reset token or password" });
    return;
  }
  const resets = store.getPasswordResets();
  const record = resets.find((item) => item.token === token);
  if (!record || record.expiresAt < Date.now()) {
    res.status(400).json({ success: false, message: "Reset token expired" });
    return;
  }
  const user = store.getUsers().find((item) => item.id === record.userId);
  if (!user) {
    res.status(404).json({ success: false, message: "User not found" });
    return;
  }
  user.passwordHash = hashPassword(password);
  resets.splice(resets.indexOf(record), 1);
  store.saveUsers();
  store.savePasswordResets();
  res.json({ success: true, message: "Password reset successfully" });
});

app.post("/api/auth/google-login", (req, res) => {
  const email = (req.body.email || "google.customer@saltypumpkin.com").toLowerCase();
  const users = store.getUsers();
  let user = users.find((item) => item.email === email);
  if (!user) {
    user = {
      id: crypto.randomUUID(),
      email,
      phone: "",
      name: req.body.name || "Google Customer",
      role: "customer",
      provider: "google",
      passwordHash: "",
      addresses: [],
      createdAt: new Date().toISOString(),
    };
    users.push(user);
    store.saveUsers();
  }
  res.json({ success: true, user: publicUser(user), token: createToken(publicUser(user)) });
});

app.get("/api/auth/me", requireAuth, (req, res) => {
  res.json({ success: true, user: req.user });
});

app.post("/api/auth/logout", (req, res) => {
  res.json({ success: true, message: "Logged out successfully" });
});

app.put("/api/auth/profile", requireAuth, (req, res) => {
  const users = store.getUsers();
  const user = users.find((item) => item.id === req.user.id);
  if (!user) {
    res.status(404).json({ success: false, message: "User not found" });
    return;
  }
  user.name = String(req.body.name || user.name || "").trim();
  user.phone = String(req.body.phone || user.phone || "").trim();
  user.updatedAt = new Date().toISOString();
  store.saveUsers();
  res.json({ success: true, user: publicUser(user) });
});

app.post("/api/auth/sync-customer-data", requireAuth, (req, res) => {
  const user = store.getUsers().find((item) => item.id === req.user.id);
  if (!user) {
    res.status(404).json({ success: false, message: "User not found" });
    return;
  }
  const requestedWishlist = Array.isArray(req.body.wishlist) ? req.body.wishlist.map(String) : [];
  const validProductIds = new Set(store.getProducts().map((product) => product._id));
  user.wishlist = [...new Set([...(user.wishlist || []), ...requestedWishlist])].filter((id) => validProductIds.has(id));

  const requestedAddresses = Array.isArray(req.body.addresses) ? req.body.addresses : [];
  const addressMap = new Map();
  [...(user.addresses || []), ...requestedAddresses].forEach((address) => {
    if (!address || typeof address !== "object") return;
    const key = address.id || [address.line1, address.city, address.pincode, address.phone].map((value) => String(value || "").trim().toLowerCase()).join("|");
    if (!key.replace(/\|/g, "")) return;
    addressMap.set(key, { ...address, id: address.id || crypto.randomUUID() });
  });
  user.addresses = normalizeSavedAddresses([...addressMap.values()]);

  if (!user.name && req.body.profile?.name) user.name = String(req.body.profile.name).trim();
  if (!user.phone && req.body.profile?.phone) user.phone = String(req.body.profile.phone).trim();
  user.updatedAt = new Date().toISOString();
  store.saveUsers();
  res.json({ success: true, user: publicUser(user), ids: user.wishlist });
});

app.post("/api/auth/addresses", requireAuth, (req, res) => {
  const user = store.getUsers().find((item) => item.id === req.user.id);
  if (!user) {
    res.status(404).json({ success: false, message: "User not found" });
    return;
  }
  const normalized = normalizeShippingAddress(req.body);
  const addressError = validateShippingAddress(normalized);
  if (addressError) {
    res.status(400).json({ success: false, message: addressError });
    return;
  }
  const address = {
    id: crypto.randomUUID(),
    ...normalized,
    label: String(req.body.label || "").trim(),
    isDefault: Boolean(req.body.isDefault),
  };
  user.addresses = Array.isArray(user.addresses) ? user.addresses : [];
  user.addresses.push(address);
  if (address.isDefault) {
    user.addresses.forEach((item) => {
      if (item.id !== address.id) item.isDefault = false;
    });
  }
  user.addresses = normalizeSavedAddresses(user.addresses);
  store.saveUsers();
  res.status(201).json({
    success: true,
    address: user.addresses.find((item) => item.id === address.id),
    user: publicUser(user),
  });
});

app.put("/api/auth/addresses/:addressId", requireAuth, (req, res) => {
  const user = store.getUsers().find((item) => item.id === req.user.id);
  if (!user) {
    res.status(404).json({ success: false, message: "User not found" });
    return;
  }
  user.addresses = Array.isArray(user.addresses) ? user.addresses : [];
  const index = user.addresses.findIndex((address) => address.id === req.params.addressId);
  if (index === -1) {
    res.status(404).json({ success: false, message: "Address not found" });
    return;
  }
  const normalized = normalizeShippingAddress({ ...user.addresses[index], ...req.body });
  const addressError = validateShippingAddress(normalized);
  if (addressError) {
    res.status(400).json({ success: false, message: addressError });
    return;
  }
  user.addresses[index] = {
    ...user.addresses[index],
    ...normalized,
    label: String(req.body.label ?? user.addresses[index].label ?? "").trim(),
    isDefault: req.body.isDefault !== undefined ? Boolean(req.body.isDefault) : Boolean(user.addresses[index].isDefault),
    id: req.params.addressId,
  };
  if (user.addresses[index].isDefault) {
    user.addresses.forEach((item, itemIndex) => {
      if (itemIndex !== index) item.isDefault = false;
    });
  }
  user.addresses = normalizeSavedAddresses(user.addresses);
  store.saveUsers();
  res.json({
    success: true,
    address: user.addresses.find((item) => item.id === req.params.addressId),
    user: publicUser(user),
  });
});

app.delete("/api/auth/addresses/:addressId", requireAuth, (req, res) => {
  const user = store.getUsers().find((item) => item.id === req.user.id);
  if (!user) {
    res.status(404).json({ success: false, message: "User not found" });
    return;
  }
  user.addresses = (user.addresses || []).filter((address) => address.id !== req.params.addressId);
  user.addresses = normalizeSavedAddresses(user.addresses);
  store.saveUsers();
  res.json({ success: true, id: req.params.addressId, user: publicUser(user) });
});

app.put("/api/auth/addresses/:addressId/default", requireAuth, (req, res) => {
  const user = store.getUsers().find((item) => item.id === req.user.id);
  if (!user) {
    res.status(404).json({ success: false, message: "User not found" });
    return;
  }
  const address = (user.addresses || []).find((item) => item.id === req.params.addressId);
  if (!address) {
    res.status(404).json({ success: false, message: "Address not found" });
    return;
  }
  user.addresses = normalizeSavedAddresses(
    user.addresses.map((item) => ({ ...item, isDefault: item.id === req.params.addressId }))
  );
  store.saveUsers();
  res.json({
    success: true,
    address: user.addresses.find((item) => item.id === req.params.addressId),
    user: publicUser(user),
  });
});

app.get("/api/auth/wishlist", requireAuth, (req, res) => {
  const user = store.getUsers().find((item) => item.id === req.user.id);
  const ids = Array.isArray(user?.wishlist) ? user.wishlist : [];
  const products = ids.map((id) => store.getProducts().find((product) => product._id === id)).filter(Boolean);
  res.json({ success: true, ids, products });
});

app.put("/api/auth/wishlist/:productId", requireAuth, (req, res) => {
  const user = store.getUsers().find((item) => item.id === req.user.id);
  const product = store.getProducts().find((item) => item._id === req.params.productId);
  if (!user || !product) {
    res.status(404).json({ success: false, message: "User or product not found" });
    return;
  }
  user.wishlist = Array.isArray(user.wishlist) ? user.wishlist : [];
  if (!user.wishlist.includes(product._id)) user.wishlist.push(product._id);
  store.saveUsers();
  res.json({ success: true, ids: user.wishlist, user: publicUser(user) });
});

app.delete("/api/auth/wishlist/:productId", requireAuth, (req, res) => {
  const user = store.getUsers().find((item) => item.id === req.user.id);
  if (!user) {
    res.status(404).json({ success: false, message: "User not found" });
    return;
  }
  user.wishlist = (user.wishlist || []).filter((id) => id !== req.params.productId);
  store.saveUsers();
  res.json({ success: true, ids: user.wishlist, user: publicUser(user) });
});

// ---------------------------------------------------------------------------
// Products (public)
// ---------------------------------------------------------------------------
app.get("/api/products", (req, res) => {
  const { category, search } = req.query;
  let products = store.getProducts().filter((product) => product.isPublished !== false);
  if (category && category !== "All") {
    products = products.filter((product) => matchesProductCategory(product, category));
  }
  if (search) {
    const query = String(search).toLowerCase();
    products = products.filter((p) => p.name && p.name.toLowerCase().includes(query));
  }
  products = products.slice().sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")));
  res.json({ success: true, products, items: products, total: products.length });
});

app.get("/api/products/category/:category", (req, res) => {
  const products = store
    .getProducts()
    .filter(
      (p) =>
        p.isPublished !== false &&
        matchesProductCategory(p, req.params.category)
    );
  res.json({ success: true, products, items: products, total: products.length });
});

app.get("/api/products/:slug", (req, res) => {
  const product = store.getProducts().find((item) => item.slug === req.params.slug);
  if (!product) {
    res.status(404).json({ success: false, message: "Product not found" });
    return;
  }
  const reviews = store
    .getReviews()
    .filter((review) => review.productId === product._id && review.status !== "rejected")
    .slice()
    .sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")));
  const ratingAverage = reviews.length
    ? reviews.reduce((sum, review) => sum + Number(review.rating || 0), 0) / reviews.length
    : 0;
  res.json({ success: true, product: { ...product, reviews, ratingAverage, reviewCount: reviews.length } });
});

app.post("/api/products/:slug/reviews", requireAuth, customerMediaUpload.array("media", 4), (req, res) => {
  const product = store.getProducts().find((item) => item.slug === req.params.slug || item._id === req.params.slug);
  if (!product) {
    res.status(404).json({ success: false, message: "Product not found" });
    return;
  }
  const rating = Math.max(1, Math.min(5, Number(req.body.rating || 0)));
  const title = String(req.body.title || "").trim().slice(0, 120);
  const body = String(req.body.body || req.body.review || "").trim().slice(0, 1200);
  if (!rating || body.length < 10) {
    res.status(400).json({ success: false, message: "Add a rating and a review of at least 10 characters." });
    return;
  }
  const review = {
    id: crypto.randomUUID(),
    productId: product._id,
    productSlug: product.slug,
    user: req.user.id,
    customerName: req.user.name || req.user.email || req.user.phone || "Customer",
    rating,
    title,
    body,
    media: (req.files || []).map((file) => ({
      url: `/uploads/${file.filename}`,
      type: file.mimetype.startsWith("video/") ? "video" : "image",
      name: file.originalname || file.filename,
    })),
    status: "published",
    createdAt: new Date().toISOString(),
  };
  store.getReviews().unshift(review);
  store.saveReviews();
  res.status(201).json({ success: true, review });
});

function publicTrackingOrder(order) {
  const stages = [
    ["placed", "Order Placed"],
    ["accepted", "Order Accepted"],
    ["packed", "Order Packed"],
    ["shipped", "Order Shipped"],
    ["out_for_delivery", "Out for Delivery"],
    ["delivered", "Delivered"],
  ];
  const rawStatus = String(order.shipmentStatus || order.delivery?.status || order.status || "placed").toLowerCase();
  const currentIndex = Math.max(
    0,
    stages.findIndex(([key]) => rawStatus.includes(key) || rawStatus.replace(/\s+/g, "_") === key)
  );
  const timeline = stages.map(([key, label], index) => ({
    key,
    label,
    status: index < currentIndex ? "complete" : index === currentIndex ? "current" : "pending",
  }));
  return {
    _id: order._id,
    orderNumber: order.orderNumber || order._id,
    status: order.status,
    shipmentStatus: order.shipmentStatus || order.delivery?.status || "pending",
    trackingNumber: order.trackingNumber || order.waybill || order.delivery?.trackingNumber || "",
    waybill: order.waybill || order.trackingNumber || "",
    courierPartner: order.courierPartner || order.delivery?.provider || "Delhivery",
    estimatedDeliveryDate: order.estimatedDeliveryDate || "",
    shipmentLastSyncTime: order.shipmentLastSyncTime || "",
    shipmentTimeline: order.shipmentTimeline || [],
    timeline,
  };
}

app.get("/api/orders/track", async (req, res) => {
  const lookup = String(req.query.lookup || req.query.order || req.query.awb || "").trim().toLowerCase();
  const contact = String(req.query.contact || "").trim().toLowerCase();
  if (!lookup || !contact) {
    res.status(400).json({ success: false, message: "Enter an order number/AWB and registered email or phone." });
    return;
  }
  const normalizedContact = contact.replace(/\D/g, "");
  const order = store.getOrders().find((item) => {
    const values = [item._id, item.orderNumber, item.trackingNumber, item.waybill].map((value) => String(value || "").trim().toLowerCase());
    if (!values.includes(lookup)) return false;
    const address = item.shippingAddress || {};
    const user = store.getUsers().find((candidate) => candidate.id === item.user) || {};
    const contacts = [address.email, address.phone, user.email, user.phone].map((value) => String(value || "").trim().toLowerCase());
    return contacts.some((value) => value === contact || value.replace(/\D/g, "").endsWith(normalizedContact));
  });
  if (!order) {
    res.status(404).json({ success: false, message: "No matching order found." });
    return;
  }
  if ((order.waybill || order.trackingNumber) && delhivery.configured()) {
    try {
      await refreshDelhiveryShipment(order);
    } catch (err) {
      order.shipmentError = err.message;
      order.shipmentLastSyncTime = new Date().toISOString();
      store.saveOrders();
    }
  }
  res.json({ success: true, order: publicTrackingOrder(order) });
});

// ---------------------------------------------------------------------------
// Orders (authenticated)
// ---------------------------------------------------------------------------
app.post("/api/orders/quote", requireAuth, async (req, res) => {
  const { order, error } = computeOrderFromCatalog(req);
  if (error) {
    res.status(400).json({ success: false, message: error });
    return;
  }
  try {
    await prepareOrderDelivery(order);
    res.json({
      success: true,
      serviceability: order.serviceability || null,
      serviceabilityStatus: order.serviceabilityStatus,
      subtotal: order.subtotal,
      shippingFee: order.shippingFee,
      codExtraFee: order.codExtraFee,
      gst: order.gst,
      total: order.total,
    });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message, code: err.code });
  }
});

app.post("/api/orders", requireAuth, async (req, res) => {
  if (req.body.paymentMethod === "online") {
    res.status(400).json({
      success: false,
      message: "Online orders must be created through secure payment verification.",
    });
    return;
  }
  const { order, error } = computeOrderFromCatalog(req);
  if (error) {
    res.status(400).json({ success: false, message: error });
    return;
  }
  try {
    await prepareOrderDelivery(order);
  } catch (err) {
    res.status(400).json({ success: false, message: err.message, code: err.code });
    return;
  }
  order.shipmentStatus = "pending";
  order.courierPartner = "Delhivery";
  store.getOrders().unshift(order);
  store.saveOrders();
  decrementStock(order);
  const fulfillment = await createDelhiveryShipment(order);
  res.status(201).json({ success: true, order, fulfillment });
});

app.get("/api/orders/my", requireAuth, (req, res) => {
  const orders = store.getOrders().filter((order) => order.user === req.user.id);
  res.json({ success: true, orders, items: orders, total: orders.length });
});

app.get("/api/orders/:orderId", requireAuth, (req, res) => {
  const order = store
    .getOrders()
    .find((item) => item._id === req.params.orderId && item.user === req.user.id);
  if (!order) {
    res.status(404).json({ success: false, message: "Order not found" });
    return;
  }
  res.json({ success: true, order });
});

app.post("/api/orders/:orderId/requests", requireAuth, customerMediaUpload.array("media", 4), (req, res) => {
  const order = store
    .getOrders()
    .find((item) => item._id === req.params.orderId && item.user === req.user.id);
  if (!order) {
    res.status(404).json({ success: false, message: "Order not found" });
    return;
  }
  const type = String(req.body.type || "").trim().toLowerCase();
  if (!["return", "exchange", "cancel"].includes(type)) {
    res.status(400).json({ success: false, message: "Choose return, exchange, or cancel." });
    return;
  }
  const reason = String(req.body.reason || "").trim().slice(0, 1200);
  if (!reason) {
    res.status(400).json({ success: false, message: "Add a reason for this request." });
    return;
  }
  const request = {
    id: crypto.randomUUID(),
    orderId: order._id,
    orderNumber: order.orderNumber || order._id,
    user: req.user.id,
    type,
    reason,
    status: "submitted",
    media: (req.files || []).map((file) => ({
      url: `/uploads/${file.filename}`,
      type: file.mimetype.startsWith("video/") ? "video" : "image",
      name: file.originalname || file.filename,
    })),
    createdAt: new Date().toISOString(),
  };
  store.getOrderRequests().unshift(request);
  store.saveOrderRequests();
  order.customerRequests = [request, ...(order.customerRequests || [])].slice(0, 20);
  if (type === "cancel" && !["shipped", "out_for_delivery", "delivered"].includes(String(order.shipmentStatus || "").toLowerCase())) {
    order.status = "cancel_requested";
  }
  order.updatedAt = new Date().toISOString();
  store.saveOrders();
  res.status(201).json({ success: true, request, order });
});

app.post("/api/orders/:orderId/tracking/refresh", requireAuth, async (req, res) => {
  const order = store
    .getOrders()
    .find((item) => item._id === req.params.orderId && item.user === req.user.id);
  if (!order) {
    res.status(404).json({ success: false, message: "Order not found" });
    return;
  }
  try {
    await refreshDelhiveryShipment(order);
    res.json({ success: true, order });
  } catch (err) {
    order.shipmentError = err.message;
    order.shipmentLastSyncTime = new Date().toISOString();
    store.saveOrders();
    res.status(502).json({ success: false, message: "Tracking could not be refreshed right now.", order });
  }
});

app.get("/api/orders/:orderId/invoice", requireAuth, (req, res) => {
  const order = store
    .getOrders()
    .find((item) => item._id === req.params.orderId && item.user === req.user.id);
  if (!order) {
    res.status(404).json({ success: false, message: "Order not found" });
    return;
  }
  writeInvoicePdf(res, order, req.user);
});

// ---------------------------------------------------------------------------
// Payments (authenticated)
// ---------------------------------------------------------------------------
function findCustomerPaymentTransaction(body, userId) {
  const razorpayOrderId = body.razorpayOrderId || body.razorpay_order_id || "";
  const checkoutId = body.checkoutId || "";
  return store.getTransactions().find(
    (item) =>
      item.customer === userId &&
      ((razorpayOrderId && item.razorpayOrderId === razorpayOrderId) ||
        (checkoutId && item.checkoutId === checkoutId))
  );
}

app.post("/api/payments/create-order", requireAuth, async (req, res) => {
  const { keyId } = getRazorpayCredentials();
  if (!paymentsConfigured()) {
    res.status(503).json({
      success: false,
      message: "Online payment is unavailable because Razorpay keys are missing.",
    });
    return;
  }
  const { order: checkoutOrder, error } = computeOrderFromCatalog(req, {
    ...req.body,
    paymentMethod: "online",
  });
  if (error) {
    res.status(400).json({ success: false, message: error });
    return;
  }
  deferOnlineDeliveryCheck(checkoutOrder);
  const amount = Math.round(Number(checkoutOrder.total || 0) * 100);
  if (!Number.isSafeInteger(amount) || amount <= 0) {
    res.status(400).json({ success: false, message: "Order amount must be greater than zero." });
    return;
  }
  let order;
  try {
    const body = await createRazorpayOrder({
      amount,
      currency: req.body.currency || "INR",
      receipt: String(checkoutOrder.orderNumber || checkoutOrder._id).slice(0, 40),
      payment_capture: 1,
      notes: { checkoutId: checkoutOrder._id, customerId: req.user.id },
    });
    order = { ...body, success: true, key: keyId };
  } catch (err) {
    const reason = providerErrorMessage(err, "Razorpay rejected the payment order.");
    console.error(`[payments] Razorpay order creation failed: ${reason}`);
    res.status(502).json({
      success: false,
      message: `Razorpay could not create the payment order. ${reason}`,
      code: err.error?.code || err.statusCode || "razorpay_order_failed",
    });
    return;
  }
  store.getTransactions().unshift({
    id: order.id,
    checkoutId: checkoutOrder._id,
    orderId: "",
    orderNumber: checkoutOrder.orderNumber,
    customer: req.user.id,
    amount,
    transactionAmount: checkoutOrder.total,
    currency: order.currency || "INR",
    method: "online",
    paymentMethod: "online",
    status: "pending",
    paymentStatus: "pending",
    provider: "razorpay",
    razorpayOrderId: order.id,
    checkout: {
      items: req.body.items,
      shippingAddress: checkoutOrder.shippingAddress,
      paymentMethod: "online",
      pricing: { shippingFee: checkoutOrder.shippingFee },
    },
    createdAt: new Date().toISOString(),
  });
  store.saveTransactions();
  res.json({ ...order, checkoutId: checkoutOrder._id, orderNumber: checkoutOrder.orderNumber });
});

app.post("/api/payments/verify", requireAuth, async (req, res) => {
  if (!paymentsConfigured()) {
    res.status(503).json({
      success: false,
      verified: false,
      message: "Payment verification is unavailable because Razorpay keys are missing.",
    });
    return;
  }
  if (
    !req.body.razorpay_order_id ||
    !req.body.razorpay_payment_id ||
    !req.body.razorpay_signature
  ) {
    res.status(400).json({ success: false, verified: false, message: "Incomplete Razorpay payment response." });
    return;
  }
  const transaction = store.getTransactions().find(
    (item) =>
      item.razorpayOrderId === req.body.razorpay_order_id &&
      item.customer === req.user.id
  );
  if (!transaction) {
    res.status(404).json({ success: false, verified: false, message: "Payment session not found." });
    return;
  }
  if (transaction.paymentStatus === "success" && transaction.orderId) {
    const existingOrder = store.getOrders().find((item) => item._id === transaction.orderId);
    if (existingOrder) {
      res.json({ success: true, verified: true, duplicate: true, order: existingOrder });
      return;
    }
  }
  const verified = verifyRazorpaySignature(
    req.body.razorpay_order_id,
    req.body.razorpay_payment_id,
    req.body.razorpay_signature
  );

  if (!verified) {
    transaction.paymentId = req.body.razorpay_payment_id;
    transaction.status = "failed";
    transaction.paymentStatus = "failed";
    transaction.reason = "Payment signature verification failed";
    transaction.updatedAt = new Date().toISOString();
    store.saveTransactions();
    res.status(400).json({ success: false, verified: false, message: "Payment verification failed" });
    return;
  }

  const duplicatePayment = store.getOrders().find(
    (item) => item.paymentId === req.body.razorpay_payment_id
  );
  if (duplicatePayment) {
    if (duplicatePayment.user === req.user.id) {
      transaction.orderId = duplicatePayment._id;
      transaction.status = "success";
      transaction.paymentStatus = "success";
      store.saveTransactions();
      res.json({ success: true, verified: true, duplicate: true, order: duplicatePayment });
      return;
    }
    res.status(409).json({ success: false, verified: false, message: "This payment was already used." });
    return;
  }

  const { order: placedOrder, error } = computeOrderFromCatalog(req, transaction.checkout || {});
  if (error) {
    transaction.status = "failed";
    transaction.paymentStatus = "failed";
    transaction.reason = error;
    transaction.updatedAt = new Date().toISOString();
    store.saveTransactions();
    res.status(409).json({ success: false, verified: false, message: error });
    return;
  }
  await prepareOrderDelivery(placedOrder, transaction.checkout?.pricing);
  const verifiedAmount = Math.round(Number(placedOrder.total || 0) * 100);
  if (verifiedAmount !== Number(transaction.amount)) {
    transaction.status = "failed";
    transaction.paymentStatus = "failed";
    transaction.reason = "Order amount changed before verification.";
    transaction.updatedAt = new Date().toISOString();
    store.saveTransactions();
    res.status(409).json({
      success: false,
      verified: false,
      message: "The cart total changed. Please restart checkout.",
    });
    return;
  }

  const paymentTimestamp = new Date().toISOString();
  placedOrder._id = transaction.checkoutId || placedOrder._id;
  placedOrder.orderNumber = transaction.orderNumber || placedOrder.orderNumber;
  placedOrder.paymentMethod = "online";
  placedOrder.paymentStatus = "paid";
  placedOrder.status = "confirmed";
  placedOrder.razorpayOrderId = req.body.razorpay_order_id;
  placedOrder.paymentId = req.body.razorpay_payment_id;
  placedOrder.razorpaySignature = req.body.razorpay_signature;
  placedOrder.transactionAmount = placedOrder.total;
  placedOrder.paymentTimestamp = paymentTimestamp;
  placedOrder.updatedAt = paymentTimestamp;
  placedOrder.shipmentStatus = "pending";
  placedOrder.courierPartner = "Delhivery";

  store.getOrders().unshift(placedOrder);
  store.saveOrders();
  decrementStock(placedOrder);
  const fulfillment = await createDelhiveryShipment(placedOrder);
  transaction.orderId = placedOrder._id;
  transaction.paymentId = req.body.razorpay_payment_id;
  transaction.razorpaySignature = req.body.razorpay_signature;
  transaction.status = "success";
  transaction.paymentStatus = "success";
  transaction.transactionAmount = placedOrder.total;
  transaction.paymentTimestamp = paymentTimestamp;
  transaction.updatedAt = paymentTimestamp;
  store.saveTransactions();
  res.json({ success: true, verified: true, order: placedOrder, fulfillment });
});

app.post("/api/payments/failed", requireAuth, (req, res) => {
  const order = store
    .getOrders()
    .find((item) => item._id === req.body.orderId && item.user === req.user.id);
  const transaction = findCustomerPaymentTransaction(req.body, req.user.id);
  if (!order && !transaction) {
    res.status(404).json({ success: false, message: "Payment session not found" });
    return;
  }
  if (order && ["success", "paid"].includes(order.paymentStatus)) {
    res.status(409).json({ success: false, message: "A successful payment cannot be marked as failed." });
    return;
  }
  if (order) {
    order.paymentStatus = "failed";
    order.status = "payment_failed";
    order.paymentFailureReason = req.body.reason || "Payment failed";
    order.paymentId = req.body.paymentId || order.paymentId || "";
    order.updatedAt = new Date().toISOString();
    restoreStock(order);
    store.saveOrders();
  }
  if (transaction) {
    transaction.paymentId = req.body.paymentId || transaction.paymentId || "";
    transaction.status = "failed";
    transaction.paymentStatus = "failed";
    transaction.reason = req.body.reason || "Payment failed";
    transaction.updatedAt = new Date().toISOString();
  }
  store.saveTransactions();
  res.json({ success: true, order: order || null });
});

app.post("/api/payments/cancelled", requireAuth, (req, res) => {
  const order = store
    .getOrders()
    .find((item) => item._id === req.body.orderId && item.user === req.user.id);
  const transaction = findCustomerPaymentTransaction(req.body, req.user.id);
  if (!order && !transaction) {
    res.status(404).json({ success: false, message: "Payment session not found" });
    return;
  }
  if (order && ["success", "paid"].includes(order.paymentStatus)) {
    res.status(409).json({ success: false, message: "A successful payment cannot be cancelled." });
    return;
  }
  const reason = req.body.reason || "Payment cancelled by customer";
  if (order) {
    order.paymentStatus = "cancelled";
    order.status = "payment_cancelled";
    order.paymentFailureReason = reason;
    order.updatedAt = new Date().toISOString();
    restoreStock(order);
    store.saveOrders();
  }
  if (transaction) {
    transaction.status = "cancelled";
    transaction.paymentStatus = "cancelled";
    transaction.reason = reason;
    transaction.updatedAt = new Date().toISOString();
  }
  store.saveTransactions();
  res.json({ success: true, order: order || null });
});

app.post("/api/payments/webhook", express.raw({ type: "application/json" }), (req, res) => {
  const { webhookSecret } = getRazorpayCredentials();
  const signature = req.headers["x-razorpay-signature"];
  const bodyText = Buffer.isBuffer(req.body)
    ? req.body.toString("utf8")
    : JSON.stringify(req.body || {});

  if (!webhookSecret) {
    res.status(503).json({ success: false, message: "Razorpay webhook secret is not configured." });
    return;
  }
  if (!signature) {
    res.status(400).json({ success: false, message: "Missing webhook signature" });
    return;
  }
  const expected = crypto.createHmac("sha256", webhookSecret).update(bodyText).digest("hex");
  if (!safeEqualHex(expected, signature)) {
    res.status(400).json({ success: false, message: "Invalid webhook signature" });
    return;
  }

  let payload = {};
  try {
    payload = JSON.parse(bodyText);
  } catch {
    payload = {};
  }

  const payment = payload?.payload?.payment?.entity;
  const webhookPaymentStatus =
    payment?.status === "captured"
      ? "paid"
      : payment?.status === "failed"
        ? "failed"
        : "pending";
  const order = payment?.order_id
    ? store.getOrders().find((item) => item.razorpayOrderId === payment.order_id)
    : null;
  if (order && !["success", "paid"].includes(order.paymentStatus)) {
    order.paymentStatus = webhookPaymentStatus;
    order.status =
      webhookPaymentStatus === "paid"
        ? "confirmed"
        : webhookPaymentStatus === "failed"
          ? "payment_failed"
          : order.status;
    order.paymentId = payment.id || order.paymentId || "";
    order.paymentFailureReason = payment.error_description || order.paymentFailureReason || "";
    order.updatedAt = new Date().toISOString();
    store.saveOrders();
  }
  const pendingTransaction = payment?.order_id
    ? store.getTransactions().find((item) => item.razorpayOrderId === payment.order_id)
    : null;
  if (pendingTransaction && pendingTransaction.paymentStatus !== "success") {
    pendingTransaction.paymentId = payment?.id || pendingTransaction.paymentId || "";
    pendingTransaction.providerStatus = payment?.status || "received";
    pendingTransaction.webhookVerifiedAt = new Date().toISOString();
    pendingTransaction.updatedAt = new Date().toISOString();
    if (webhookPaymentStatus === "failed") {
      pendingTransaction.status = "failed";
      pendingTransaction.paymentStatus = "failed";
      pendingTransaction.reason = payment?.error_description || "Razorpay reported a failed payment.";
    }
  }

  store.getTransactions().unshift({
    id: payment?.id || `webhook_${Date.now()}`,
    orderId: order?._id || "",
    razorpayOrderId: payment?.order_id || "",
    paymentId: payment?.id || "",
    event: payload.event || "razorpay.webhook",
    provider: "razorpay",
    status: payment?.status || "received",
    paymentStatus: webhookPaymentStatus,
    createdAt: new Date().toISOString(),
  });
  store.saveTransactions();
  res.json({ success: true });
});

app.post("/api/payments/refund", requireAuth, async (req, res) => {
  try {
    const refund = await createRefundRecord(req.body, req.user);
    res.json({ success: true, refund });
  } catch (err) {
    res.status(502).json({ success: false, message: err.message || "Refund failed" });
  }
});

async function createRefundRecord(body, user) {
  const amount = Math.round(Number(body.amount || 0) * 100);
  if (!paymentsConfigured()) {
    throw new Error("Refund is unavailable because Razorpay keys are missing.");
  }
  if (!body.paymentId) {
    throw new Error("Razorpay payment ID is required for a refund.");
  }
  const providerRefund = await razorpayClient().payments.refund(body.paymentId, amount ? { amount } : {});
  const status = providerRefund.status || "processed";
  const order = store.getOrders().find((item) => item._id === body.orderId);
  if (order) {
    order.paymentStatus = "refunded";
    order.refundStatus = status;
    order.updatedAt = new Date().toISOString();
    store.saveOrders();
  }
  const refund = {
    id: providerRefund?.id || `rfnd_${Date.now()}`,
    orderId: body.orderId || "",
    paymentId: body.paymentId || "",
    amount,
    refundStatus: status,
    status: "refunded",
    providerStatus: status,
    notes: body.notes || "",
    requestedBy: user?.id || "admin",
    createdAt: new Date().toISOString(),
  };
  store.getTransactions().unshift(refund);
  store.saveTransactions();
  return refund;
}

// ---------------------------------------------------------------------------
// Delivery / tracking webhooks
// ---------------------------------------------------------------------------
app.post("/api/delivery/webhook", (req, res) => {
  const expectedKey = process.env.DELHIVERY_WEBHOOK_SECRET || config.get("delivery.deliveryApiKey");
  if (expectedKey) {
    const provided = req.headers["x-delivery-key"] || req.query.key;
    if (provided !== expectedKey) {
      res.status(401).json({ success: false, message: "Unauthorized" });
      return;
    }
  }
  const order = store.getOrders().find((item) => item._id === req.body.orderId);
  if (order) {
    syncShipmentFields(order, {
      courierPartner: req.body.provider || "Delhivery",
      trackingNumber: req.body.trackingNumber || req.body.waybill,
      waybill: req.body.waybill || req.body.trackingNumber,
      shipmentId: req.body.shipmentId,
      shipmentStatus: delhivery.normalizeStatus(req.body.status || "in_transit"),
      rawStatus: req.body.status,
      estimatedDeliveryDate: req.body.estimatedDeliveryDate,
      timeline: req.body.timeline,
    });
    store.saveOrders();
  }
  res.json({ success: true, order });
});

app.post("/api/tracking/meta-conversions", async (req, res) => {
  const tracking = config.getConfig("tracking");
  const analytics = config.getConfig("analytics");
  const pixelId = tracking.metaPixelId || analytics.metaPixelId;
  const accessToken = tracking.metaConversionsToken || analytics.metaConversionsToken;
  const eventName = req.body.event_name || req.body.event || "CustomEvent";
  const eventId = req.body.event_id || `srv_${Date.now()}_${crypto.randomBytes(4).toString("hex")}`;
  if (!tracking.metaConversionsApi || !pixelId || !accessToken) {
    res.json({ success: true, queued: false, event: eventName, event_id: eventId, reason: "Meta CAPI disabled or not configured" });
    return;
  }
  const userData = req.body.user_data || {};
  const payload = {
    data: [
      {
        event_name: eventName,
        event_time: Math.floor(Date.now() / 1000),
        event_id: eventId,
        action_source: "website",
        event_source_url: req.body.event_source_url || req.headers.referer || "",
        user_data: {
          client_ip_address: clientIp(req),
          client_user_agent: req.headers["user-agent"] || "",
          em: sha256(userData.email || req.user?.email),
          ph: sha256(userData.phone || req.user?.phone),
        },
        custom_data: req.body.custom_data || {},
      },
    ],
  };
  try {
    const response = await fetch(`https://graph.facebook.com/v20.0/${pixelId}/events?access_token=${encodeURIComponent(accessToken)}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const body = await response.json().catch(() => ({}));
    store.getTransactions().unshift({
      id: eventId,
      provider: "meta_capi",
      event: eventName,
      status: response.ok ? "sent" : "failed",
      response: body,
      createdAt: new Date().toISOString(),
    });
    store.saveTransactions();
    res.status(response.ok ? 200 : 502).json({ success: response.ok, event: eventName, event_id: eventId, response: body });
  } catch (err) {
    res.status(502).json({ success: false, event: eventName, event_id: eventId, message: err.message });
  }
});

// ---------------------------------------------------------------------------
// Admin
// ---------------------------------------------------------------------------
app.use("/api/admin", requireAuth, requireAdmin);

app.get("/api/admin/contact-messages", (req, res) => {
  const messages = store.getContactMessages().slice(0, 200);
  res.json({ success: true, messages, items: messages, total: messages.length });
});

app.get("/api/admin/transactions", (req, res) => {
  const transactions = store.getTransactions();
  res.json({ success: true, items: transactions, transactions, total: transactions.length });
});

app.get("/api/admin/payments/dashboard", (req, res) => {
  const orders = store.getOrders();
  const transactions = store.getTransactions();
  const counts = {
    pending: orders.filter((order) => order.paymentStatus === "pending").length,
    success: orders.filter((order) => order.paymentStatus === "success").length,
    failed: orders.filter((order) => order.paymentStatus === "failed").length,
    cancelled: orders.filter((order) => order.paymentStatus === "cancelled").length,
    refunded: orders.filter((order) => order.paymentStatus === "refunded").length,
  };
  const revenue = orders
    .filter((order) => order.paymentStatus === "success")
    .reduce((sum, order) => sum + Number(order.total || order.amount || 0), 0);
  res.json({
    success: true,
    counts,
    revenue,
    transactions: transactions.slice(0, 10),
    paymentsConfigured: paymentsConfigured(),
  });
});

app.get("/api/admin/customers", (req, res) => {
  const customers = store.getUsers().map(customerSummary);
  res.json({ success: true, customers, items: customers, total: customers.length });
});

app.get("/api/admin/customers/:id", (req, res) => {
  const user = store.getUsers().find((item) => item.id === req.params.id);
  if (!user) {
    res.status(404).json({ success: false, message: "Customer not found" });
    return;
  }
  const orders = store.getOrders().filter((order) => order.user === user.id);
  res.json({ success: true, customer: customerSummary(user), orders });
});

app.put("/api/admin/customers/:id/status", (req, res) => {
  const user = store.getUsers().find((item) => item.id === req.params.id);
  if (!user) {
    res.status(404).json({ success: false, message: "Customer not found" });
    return;
  }
  user.status = req.body.status === "banned" ? "banned" : "active";
  user.updatedAt = new Date().toISOString();
  store.saveUsers();
  res.json({ success: true, customer: customerSummary(user) });
});

app.get("/api/admin/dashboard", (req, res) => {
  const orders = store.getOrders();
  const revenue = orders.reduce((sum, o) => sum + Number(o.total || o.amount || 0), 0);
  res.json({
    success: true,
    stats: {
      revenue,
      activeOrders: orders.length,
      products: store.getProducts().length,
      customers: new Set(orders.map((o) => o.user)).size,
    },
    orders: orders.slice(0, 5),
  });
});

function settingsResponse() {
  const settings = config.publicSettings();
  const configured = {};
  Object.keys(settings).forEach((group) => {
    configured[group] = config.groupConfigured(group);
  });
  return { settings, configured, audit: store.getSettingsAudit().slice(0, 25) };
}

function readinessPayload() {
  const publicConfig = config.publicSettings();
  const checklist = {
    payments: config.groupConfigured("payments"),
    storeInfo: config.groupConfigured("store"),
    delivery: config.groupConfigured("delivery"),
    email: config.groupConfigured("email"),
    otp: config.groupConfigured("otp"),
    storage: config.groupConfigured("storage"),
  };
  return {
    success: true,
    checklist,
    tests: store.getSettings()?.tests || {},
    configured: settingsResponse().configured,
    readyToTakeOrders: Boolean(
      checklist.payments &&
        checklist.storeInfo &&
        checklist.delivery &&
        (publicConfig.payments.codEnabled || paymentsConfigured())
    ),
  };
}

app.get("/api/admin/settings", (req, res) => {
  res.json({ success: true, ...settingsResponse() });
});

app.put("/api/admin/settings", (req, res) => {
  try {
    config.saveSettingsPatch(req.body?.settings || req.body || {}, req.user);
    res.json({ success: true, ...settingsResponse() });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});

app.post("/api/admin/settings/test/:integration", async (req, res) => {
  const integration = req.params.integration;
  const result = await testIntegration(integration);
  const current = store.getSettings();
  store.replaceSettings({
    ...current,
    tests: {
      ...(current.tests || {}),
      [integration]: {
        status: result.status,
        message: result.message,
        testedAt: new Date().toISOString(),
      },
    },
  });
  config.invalidate();
  res.status(result.success ? 200 : 400).json(result);
});

app.get("/api/admin/readiness", (req, res) => {
  res.json(readinessPayload());
});

async function testIntegration(integration) {
  try {
    if (integration === "payments") return await testPayments();
    if (integration === "delivery") return await testDelivery();
    if (integration === "email") return testConfigured("email", "SMTP settings are configured.");
    if (integration === "storage") return testConfigured("storage", "Image storage settings are configured.");
    if (integration === "otp") return testConfigured("otp", "OTP settings are configured.");
    return { success: false, status: "failed", message: "Unknown integration" };
  } catch (err) {
    return { success: false, status: "failed", message: err.message || "Connection test failed" };
  }
}

function testConfigured(group, message) {
  if (!config.groupConfigured(group)) {
    return { success: false, status: "failed", message: "Not configured" };
  }
  return { success: true, status: "connected", message };
}

async function testPayments() {
  const { keyId, keySecret } = getRazorpayCredentials();
  if (!keyId || !keySecret) {
    return { success: false, status: "failed", message: "Razorpay key id and secret are required" };
  }
  const auth = Buffer.from(`${keyId}:${keySecret}`).toString("base64");
  const response = await fetch("https://api.razorpay.com/v1/orders", {
    method: "POST",
    headers: {
      Authorization: `Basic ${auth}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      amount: 100,
      currency: "INR",
      receipt: `settings_test_${Date.now()}`,
      notes: { source: "salty-pumpkin-admin-settings-test" },
    }),
  });
  if (!response.ok) {
    const body = await response.text();
    return { success: false, status: "failed", message: `Razorpay test failed: ${body.slice(0, 180)}` };
  }
  return { success: true, status: "connected", message: "Razorpay test order created successfully" };
}

async function testDelivery() {
  const delivery = config.getConfig("delivery");
  if (delivery.deliveryProvider === "manual") {
    return { success: true, status: "connected", message: "Manual fulfilment selected" };
  }
  if (!delivery.deliveryApiBaseUrl || !delivery.deliveryApiKey) {
    return { success: false, status: "failed", message: "Delivery API URL and key are required" };
  }
  const response = await fetch(delivery.deliveryApiBaseUrl, {
    headers: { "x-delivery-key": delivery.deliveryApiKey },
  });
  return response.ok
    ? { success: true, status: "connected", message: "Delivery provider responded successfully" }
    : { success: false, status: "failed", message: `Delivery provider returned ${response.status}` };
}

app.get("/api/admin/products", (req, res) => {
  const products = store
    .getProducts()
    .slice()
    .sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")));
  res.json({ success: true, items: products, products, total: products.length });
});

app.get("/api/admin/products/export", (req, res) => {
  const headers = [
    "name",
    "productNumber",
    "sku",
    "parentCategory",
    "childCategory",
    "category",
    "price",
    "mrp",
    "stock",
    "colors",
    "ageGroups",
    "sizeChartId",
    "images",
    "tags",
    "description",
    "isPublished",
  ];
  const escapeCsv = (value) => {
    const text = Array.isArray(value) ? value.join(", ") : String(value ?? "");
    return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  };
  const rows = store.getProducts().map((product) => headers.map((key) => escapeCsv(product[key])).join(","));
  const csv = [headers.join(","), ...rows].join("\n");
  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", "attachment; filename=salty-pumpkin-products.csv");
  res.send(csv);
});

app.get("/api/admin/products/by-sku/:sku", (req, res) => {
  const wanted = decodeURIComponent(req.params.sku || "").trim().toLowerCase();
  const product = store.getProducts().find((item) =>
    [item.productNumber, item.sku]
      .some((value) => String(value || "").trim().toLowerCase() === wanted)
  );
  if (!product) {
    res.status(404).json({ success: false, message: "No product found with that exact SKU/product number." });
    return;
  }
  res.json({ success: true, product });
});

app.get("/api/admin/categories", (req, res) => {
  res.json({ success: true, categories: CATEGORY_TREE, ageGroups: AGE_GROUPS });
});

app.get("/api/admin/media", (req, res) => {
  const items = uploadedMedia().sort((a, b) => b.filename.localeCompare(a.filename));
  res.json({ success: true, items, media: items, total: items.length });
});

app.get("/api/admin/import-logs", (req, res) => {
  const logs = store.getImportLogs().slice(0, 50);
  res.json({ success: true, logs, items: logs, total: logs.length });
});

app.post("/api/admin/products", (req, res) => {
  const products = store.getProducts();
  const product = normalizeProduct(req.body || {}, products);
  if (!product) {
    res.status(400).json({ success: false, message: "Product name is required" });
    return;
  }
  const duplicate = duplicateProductIdentifier(products, product);
  if (duplicate) {
    res.status(409).json({
      success: false,
      message: `Product number or SKU already exists on "${duplicate.name}".`,
    });
    return;
  }
  products.unshift(product);
  store.saveProducts();
  res.status(201).json({ success: true, product, total: products.length });
});

function importProducts(incoming, source = "bulk") {
  if (incoming.length === 0) {
    return { ok: false, status: 400, payload: { success: false, message: "Provide a products array" } };
  }
  if (incoming.length > 1000) {
    return { ok: false, status: 413, payload: { success: false, message: "Bulk import limit is 1000 products per request" } };
  }
  const products = store.getProducts();
  const created = [];
  const skipped = [];
  const missingImages = [];
  const existingSkus = new Set(products.map((product) => String(product.sku || "").toLowerCase()).filter(Boolean));
  const existingProductNumbers = new Set(
    products.map((product) => String(product.productNumber || product.sku || "").toLowerCase()).filter(Boolean)
  );
  incoming.forEach((item, index) => {
    const product = normalizeProduct(item, products.concat(created));
    if (!product) {
      skipped.push({ index, reason: "Missing name" });
      return;
    }
    const skuKey = String(product.sku || "").toLowerCase();
    const productNumberKey = String(product.productNumber || "").toLowerCase();
    if ((skuKey && existingSkus.has(skuKey)) || (productNumberKey && existingProductNumbers.has(productNumberKey))) {
      skipped.push({
        index,
        sku: product.sku,
        productNumber: product.productNumber,
        name: product.name,
        reason: "Duplicate product number or SKU",
      });
      return;
    }
    existingSkus.add(skuKey);
    existingProductNumbers.add(productNumberKey);
    if (product.missingImageCodes?.length) {
      missingImages.push({ index, sku: product.sku, name: product.name, missingImageCodes: product.missingImageCodes });
    }
    created.push(product);
  });
  products.unshift(...created);
  store.saveProducts();
  const log = {
    id: `import_${Date.now()}_${crypto.randomBytes(3).toString("hex")}`,
    source,
    createdCount: created.length,
    skippedCount: skipped.length,
    missingImageCount: missingImages.reduce((sum, item) => sum + item.missingImageCodes.length, 0),
    skipped,
    missingImages,
    createdAt: new Date().toISOString(),
  };
  store.getImportLogs().unshift(log);
  store.saveImportLogs();
  return {
    ok: true,
    status: 201,
    payload: {
    success: true,
    created,
    skipped,
      missingImages,
      importLog: log,
    createdCount: created.length,
    skippedCount: skipped.length,
    total: products.length,
    },
  };
}

app.post("/api/admin/products/bulk", (req, res) => {
  const incoming = Array.isArray(req.body?.products) ? req.body.products : [];
  const result = importProducts(incoming, "bulk-json-csv");
  res.status(result.status).json(result.payload);
});

app.post("/api/admin/products/import", importUpload.single("file"), (req, res) => {
  if (!req.file) {
    res.status(400).json({ success: false, message: "Upload an Excel or CSV file" });
    return;
  }
  try {
    const workbook = XLSX.read(req.file.buffer, { type: "buffer" });
    const sheet = workbook.Sheets[workbook.SheetNames[0]];
    const products = XLSX.utils.sheet_to_json(sheet, { defval: "" });
    const result = importProducts(products, req.file.originalname || "excel");
    res.status(result.status).json(result.payload);
  } catch (err) {
    res.status(400).json({ success: false, message: `Could not read import file: ${err.message}` });
  }
});

app.put("/api/admin/products/:id", (req, res) => {
  const products = store.getProducts();
  const index = products.findIndex(
    (product) => product._id === req.params.id || product.id === req.params.id
  );
  if (index === -1) {
    res.status(404).json({ success: false, message: "Product not found" });
    return;
  }
  const { _id, id, createdAt, ...patch } = req.body || {};
  const merged = { ...products[index], ...patch };
  const normalized = normalizeProduct(merged, products, products[index]._id);
  if (!normalized) {
    res.status(400).json({ success: false, message: "Product name is required" });
    return;
  }
  const duplicate = duplicateProductIdentifier(products, normalized, products[index]._id);
  if (duplicate) {
    res.status(409).json({
      success: false,
      message: `Product number or SKU already exists on "${duplicate.name}".`,
    });
    return;
  }
  products[index] = normalized;
  products[index].createdAt = createdAt || products[index].createdAt;
  store.saveProducts();
  res.json({ success: true, product: products[index] });
});

app.delete("/api/admin/products/:id", (req, res) => {
  const products = store.getProducts();
  const index = products.findIndex(
    (product) => product._id === req.params.id || product.id === req.params.id
  );
  if (index !== -1) {
    products.splice(index, 1);
    store.saveProducts();
  }
  res.json({ success: true, id: req.params.id });
});

app.post("/api/admin/products/upload", upload.array("images", 12), (req, res) => {
  const images = (req.files || []).map((file) => `/uploads/${file.filename}`);
  res.json({ success: true, images, files: images.map((url) => ({ url })) });
});

app.post("/api/admin/content/upload", upload.single("image"), (req, res) => {
  if (!req.file) {
    res.status(400).json({ success: false, message: "Upload a valid image file." });
    return;
  }
  res.json({ success: true, url: `/uploads/${req.file.filename}` });
});

app.get("/api/admin/orders", (req, res) => {
  const orders = store.getOrders();
  res.json({ success: true, items: orders, orders, total: orders.length });
});

app.get("/api/admin/order-requests", (req, res) => {
  const requests = store.getOrderRequests();
  res.json({ success: true, requests, items: requests, total: requests.length });
});

app.put("/api/admin/order-requests/:id", (req, res) => {
  const request = store.getOrderRequests().find((item) => item.id === req.params.id);
  if (!request) {
    res.status(404).json({ success: false, message: "Request not found" });
    return;
  }
  request.status = String(req.body.status || request.status || "submitted").trim();
  request.adminNote = String(req.body.adminNote || request.adminNote || "").trim();
  request.updatedAt = new Date().toISOString();
  const order = store.getOrders().find((item) => item._id === request.orderId);
  if (order) {
    order.customerRequests = (order.customerRequests || []).map((item) => (item.id === request.id ? request : item));
    order.updatedAt = new Date().toISOString();
    store.saveOrders();
  }
  store.saveOrderRequests();
  res.json({ success: true, request });
});

app.get("/api/admin/orders/:id", (req, res) => {
  const order = store.getOrders().find((item) => item._id === req.params.id);
  if (!order) {
    res.status(404).json({ success: false, message: "Order not found" });
    return;
  }
  res.json({ success: true, order });
});

app.get("/api/admin/orders/:id/invoice", (req, res) => {
  const order = store.getOrders().find((item) => item._id === req.params.id);
  if (!order) {
    res.status(404).json({ success: false, message: "Order not found" });
    return;
  }
  const user = store.getUsers().find((item) => item.id === order.user) || {};
  writeInvoicePdf(res, order, publicUser(user));
});

app.put("/api/admin/orders/:id/status", (req, res) => {
  const order = store.getOrders().find((item) => item._id === req.params.id);
  if (!order) {
    res.status(404).json({ success: false, message: "Order not found" });
    return;
  }
  const previousStatus = order.status;
  order.status = req.body.status || order.status;
  if (order.status === "cancelled" && previousStatus !== "cancelled") {
    restoreStock(order);
  }
  order.updatedAt = new Date().toISOString();
  store.saveOrders();
  res.json({ success: true, order });
});

app.put("/api/admin/orders/:id/tracking", (req, res) => {
  const order = store.getOrders().find((item) => item._id === req.params.id);
  if (!order) {
    res.status(404).json({ success: false, message: "Order not found" });
    return;
  }
  order.delivery = {
    ...(order.delivery || {}),
    trackingNumber: req.body.trackingNumber || order.delivery?.trackingNumber || "",
    provider: req.body.provider || order.delivery?.provider || "",
    status: req.body.status || order.delivery?.status || order.status,
    updatedAt: new Date().toISOString(),
  };
  order.trackingNumber = order.delivery.trackingNumber;
  order.waybill = req.body.waybill || order.waybill || order.trackingNumber;
  order.shipmentId = req.body.shipmentId || order.shipmentId || "";
  order.courierPartner = req.body.provider || order.courierPartner || "Delhivery";
  order.shipmentStatus = delhivery.normalizeStatus(req.body.status || order.shipmentStatus || order.status);
  order.shipmentLastSyncTime = new Date().toISOString();
  order.timeline = [...(order.timeline || []), { status: order.delivery.status, note: "Tracking updated", createdAt: new Date().toISOString() }];
  store.saveOrders();
  res.json({ success: true, order });
});

app.post("/api/admin/orders/:id/shipment/create", async (req, res) => {
  const order = store.getOrders().find((item) => item._id === req.params.id);
  if (!order) {
    res.status(404).json({ success: false, message: "Order not found" });
    return;
  }
  if (order.waybill || order.trackingNumber) {
    res.status(409).json({ success: false, message: "A shipment already exists for this order.", order });
    return;
  }
  const result = await createDelhiveryShipment(order);
  res.status(result.success ? 200 : 502).json({ ...result, order });
});

app.post("/api/admin/orders/:id/shipment/refresh", async (req, res) => {
  const order = store.getOrders().find((item) => item._id === req.params.id);
  if (!order) {
    res.status(404).json({ success: false, message: "Order not found" });
    return;
  }
  try {
    const shipment = await refreshDelhiveryShipment(order);
    res.json({ success: true, order, shipment });
  } catch (err) {
    order.shipmentError = err.message;
    order.shipmentLastSyncTime = new Date().toISOString();
    store.saveOrders();
    res.status(502).json({ success: false, message: err.message, order });
  }
});

app.get("/api/admin/refunds", (req, res) => {
  const refunds = store.getTransactions().filter((item) => item.id?.startsWith("rfnd_") || item.refundStatus);
  res.json({ success: true, refunds, items: refunds, total: refunds.length });
});

app.post("/api/admin/refunds", async (req, res) => {
  try {
    const refund = await createRefundRecord(req.body, req.user);
    res.status(201).json({ success: true, refund });
  } catch (err) {
    res.status(502).json({ success: false, message: err.message || "Refund failed" });
  }
});

app.put("/api/admin/refunds/:id", (req, res) => {
  const refund = store.getTransactions().find((item) => item.id === req.params.id);
  if (!refund) {
    res.status(404).json({ success: false, message: "Refund not found" });
    return;
  }
  refund.refundStatus = req.body.status || refund.refundStatus || refund.status;
  refund.status = refund.refundStatus;
  refund.notes = req.body.notes ?? refund.notes;
  refund.updatedAt = new Date().toISOString();
  store.saveTransactions();
  res.json({ success: true, refund });
});

// ---------------------------------------------------------------------------
// Static SPA + fallbacks
// ---------------------------------------------------------------------------
const clientDistPath = path.join(__dirname, "public");

app.use(
  express.static(clientDistPath, {
    setHeaders(res, filePath) {
      if (filePath.endsWith("index.html")) {
        res.setHeader("Cache-Control", "no-cache");
      } else if (filePath.includes(`${path.sep}assets${path.sep}`)) {
        res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
      }
    },
  })
);

app.use("/api", (req, res) => {
  res.status(404).json({ success: false, message: "API route not found" });
});

app.use((req, res) => {
  res.sendFile(path.join(clientDistPath, "index.html"));
});

// Error handler (must be last, 4 args).
app.use((err, req, res, next) => {
  console.error(err);
  res.status(500).json({ success: false, message: "Internal server error" });
});

const PORT = process.env.PORT || 5000;
app.listen(PORT, () => {
  console.log(`Server running on port ${PORT} (${NODE_ENV}, persistent=${store.isPersistent()})`);
});

const shipmentSyncTimer = setInterval(async () => {
  if (!delhivery.configured()) return;
  const active = store.getOrders().filter(
    (order) =>
      (order.waybill || order.trackingNumber) &&
      !["delivered", "cancelled", "rto"].includes(order.shipmentStatus)
  );
  for (const order of active.slice(0, 50)) {
    try {
      await refreshDelhiveryShipment(order);
    } catch (err) {
      order.shipmentError = err.message;
      order.shipmentLastSyncTime = new Date().toISOString();
      store.saveOrders();
      console.error(`[delhivery] Scheduled tracking sync failed for ${order.orderNumber}: ${err.message}`);
    }
  }
}, Math.max(5, Number(process.env.DELHIVERY_SYNC_INTERVAL_MINUTES || 30)) * 60 * 1000);
shipmentSyncTimer.unref();

module.exports = app;