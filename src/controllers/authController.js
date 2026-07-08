"use strict";

const crypto = require("crypto");
const store = require("../../lib/store");
const { 
  createToken, 
  randomOtp, 
  otpHash, 
  verifyPassword, 
  hashPassword,
  sha256 
} = require("../utils/crypto");
const { sendEmailOtp } = require("../services/emailService");
const { sendOtp, verifyOtp } = require("../services/msg91Service");
const { verifyIdToken } = require("../services/firebaseService");
const { publicUser, getUserFromToken } = require("../middleware/auth");
const { normalizeShippingAddress, validateShippingAddress, normalizeSavedAddresses } = require("../utils/addressHelpers");
const logger = require("../utils/logger");

// Helper functions (moved from original)
function normalizeEmail(email) {
  const value = String(email || "").trim().toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value) ? value : "";
}

function normalizePhone(countryCode, phone) {
  const code = String(countryCode || "+91").replace(/[^\d+]/g, "");
  const local = String(phone || "").replace(/\D/g, "");
  const normalizedCode = code.startsWith("+") ? code : `+${code}`;
  if (!/^\+\d{1,4}$/.test(normalizedCode) || !/^\d{7,12}$/.test(local)) return null;
  return { countryCode: normalizedCode, local, e164: `${normalizedCode}${local}`, providerPhone: `${normalizedCode.replace("+", "")}${local}` };
}

function findUserByEmail(email) {
  const lower = String(email || "").toLowerCase();
  return store.getUsers().find(user => user.email === lower);
}

function findUserByPhone(phone) {
  const normalized = normalizePhone("+91", phone)?.e164 || "";
  if (!normalized) return null;
  const tail = normalized.replace(/\D/g, "").slice(-10);
  return store.getUsers().find(user => {
    const candidate = normalizePhone("+91", user.phone || "")?.e164 || "";
    return candidate && (candidate === normalized || candidate.replace(/\D/g, "").endsWith(tail));
  });
}

function upsertBootstrapAdmin(email, name, password) {
  const users = store.getUsers();
  const lower = String(email || "").toLowerCase();
  let user = users.find(item => item.email === lower);
  if (!user) {
    user = {
      id: crypto.randomUUID(),
      email: lower,
      phone: "",
      name: name || lower.split("@")[0],
      role: "admin",
      passwordHash: hashPassword(password),
      addresses: [],
      createdAt: new Date().toISOString(),
    };
    users.push(user);
    store.saveUsers();
  } else {
    if (user.role !== "admin") {
      user.role = "admin";
      store.saveUsers();
    }
  }
  return user;
}

function resolveRole({ email, phone }) {
  const adminEmails = (process.env.ADMIN_EMAILS || "").split(",").map(s => s.trim().toLowerCase()).filter(Boolean);
  const adminPhones = (process.env.ADMIN_PHONES || "").split(",").map(s => s.trim()).filter(Boolean);
  const e = (email || "").toLowerCase();
  const p = phone || "";
  return adminEmails.includes(e) || adminPhones.includes(p) ? "admin" : "user";
}

// -------------------- Controllers --------------------

async function sendOtpController(req, res, next) {
  const email = normalizeEmail(req.body.email);
  if (email) {
    // Email OTP
    const otps = store.getOtps();
    const existingIndex = otps.findIndex(item => item.type === "email" && item.email === email);
    const existing = existingIndex >= 0 ? otps[existingIndex] : null;
    const now = Date.now();

    if (existing?.cooldownUntil > now) {
      return res.status(429).json({
        success: false,
        message: "Please wait before requesting another OTP.",
        retryAfter: Math.ceil((existing.cooldownUntil - now) / 1000),
      });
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
      return res.json({ success: true, message: "Email OTP sent successfully.", retryAfter: 30, expiresIn: 300, channel: "email" });
    } catch (err) {
      logger.warn(`[otp] Email OTP send failed: ${err.message}`);
      return res.status(503).json({ success: false, message: "Email OTP is temporarily unavailable. Configure SMTP settings." });
    }
  }

  // Phone OTP
  const phoneData = normalizePhone(req.body.countryCode, req.body.phone);
  if (!phoneData) {
    return res.status(400).json({ success: false, message: "Enter a valid email address or mobile number." });
  }

  const otps = store.getOtps();
  const existingIndex = otps.findIndex(item => item.phone === phoneData.e164);
  const existing = existingIndex >= 0 ? otps[existingIndex] : null;
  const now = Date.now();

  if (existing?.cooldownUntil > now) {
    return res.status(429).json({
      success: false,
      message: "Please wait before requesting another OTP.",
      retryAfter: Math.ceil((existing.cooldownUntil - now) / 1000),
    });
  }

  if (existing?.resendCount >= 4 && existing?.resendWindowUntil > now) {
    return res.status(429).json({ success: false, message: "Maximum resend attempts reached. Please try again later." });
  }

  try {
    const mobile = phoneData.providerPhone; // MSG91 expects e164 without '+'
    const result = await sendOtp(mobile);
    const record = {
      phone: phoneData.e164,
      providerPhone: mobile,
      sessionId: result.requestId,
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

    return res.json({ success: true, message: "SMS OTP sent successfully.", retryAfter: 30, expiresIn: 300, channel: "sms" });
  } catch (err) {
    logger.warn(`[otp] MSG91 send failed: ${err.message}`);
    return res.status(502).json({ success: false, message: `Could not send SMS OTP. ${err.message}` });
  }
}

async function verifyOtpController(req, res, next) {
  const email = normalizeEmail(req.body.email);
  if (email) {
    const otp = String(req.body.otp || "");
    if (!/^\d{6}$/.test(otp)) {
      return res.status(400).json({ success: false, message: "Enter the valid 6-digit OTP." });
    }

    const otps = store.getOtps();
    const record = otps.find(item => item.type === "email" && item.email === email);
    if (!record || record.expiresAt < Date.now()) {
      if (record) {
        otps.splice(otps.indexOf(record), 1);
        store.saveOtps();
      }
      return res.status(401).json({ success: false, message: "OTP expired. Please request a new one." });
    }

    record.verifyAttempts = Number(record.verifyAttempts || 0) + 1;
    if (record.verifyAttempts > 5) {
      otps.splice(otps.indexOf(record), 1);
      store.saveOtps();
      return res.status(429).json({ success: false, message: "Maximum verification attempts reached. Request a new OTP." });
    }

    if (record.codeHash !== otpHash(email, otp)) {
      store.saveOtps();
      return res.status(401).json({ success: false, message: "The OTP is incorrect or expired." });
    }

    // Create or update user
    const users = store.getUsers();
    let user = users.find(item => item.email === email);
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

    // Remove used OTP
    otps.splice(otps.indexOf(record), 1);
    store.saveOtps();

    return res.json({ success: true, message: "Email verified successfully.", user: publicUser(user), token: createToken(publicUser(user)) });
  }

  // Phone OTP verification via MSG91
  const phoneData = normalizePhone(req.body.countryCode, req.body.phone);
  const otp = String(req.body.otp || "");
  if (!phoneData || !/^\d{6}$/.test(otp)) {
    return res.status(400).json({ success: false, message: "Enter the valid 6-digit OTP." });
  }

  const otps = store.getOtps();
  const record = otps.find(item => item.phone === phoneData.e164);
  if (!record || record.expiresAt < Date.now()) {
    if (record) {
      otps.splice(otps.indexOf(record), 1);
      store.saveOtps();
    }
    return res.status(401).json({ success: false, message: "OTP expired. Please request a new one." });
  }

  record.verifyAttempts = Number(record.verifyAttempts || 0) + 1;
  if (record.verifyAttempts > 5) {
    otps.splice(otps.indexOf(record), 1);
    store.saveOtps();
    return res.status(429).json({ success: false, message: "Maximum verification attempts reached. Request a new OTP." });
  }
  store.saveOtps();

  try {
    await verifyOtp(phoneData.providerPhone, otp);
    const users = store.getUsers();
    let user = findUserByPhone(phoneData.e164);
    const firebaseUid = user?.firebaseUid || `phone_${crypto.createHash("sha256").update(phoneData.e164).digest("hex").slice(0, 28)}`;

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

    return res.json({ success: true, message: "Phone verified successfully.", user: publicUser(user), token: createToken(publicUser(user)) });
  } catch (err) {
    logger.warn(`[otp] MSG91 verify failed: ${err.message}`);
    return res.status(401).json({ success: false, message: err.message || "The OTP is incorrect or expired." });
  }
}

function emailLoginController(req, res, next) {
  const { email, password, name } = req.body;
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email || "") || String(password || "").length < 4) {
    return res.status(400).json({ success: false, message: "Enter a valid email and password" });
  }
  const lower = email.toLowerCase();
  let user = findUserByEmail(lower);
  if (!user && resolveRole({ email: lower }) === "admin") {
    user = upsertBootstrapAdmin(lower, name, password);
  }
  if (!user || !verifyPassword(password, user.passwordHash)) {
    return res.status(401).json({ success: false, message: "Invalid email or password" });
  }
  user.role = resolveRole({ email: lower, phone: user.phone }) === "admin" ? "admin" : user.role || "user";
  store.saveUsers();
  return res.json({ success: true, user: publicUser(user), token: createToken(publicUser(user)) });
}

function registerController(req, res, next) {
  const { email, password, name, phone } = req.body;
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email || "") || String(password || "").length < 6) {
    return res.status(400).json({ success: false, message: "Enter a valid email and a 6+ character password" });
  }
  const lower = email.toLowerCase();
  const normalizedPhone = normalizePhone("+91", phone)?.e164 || "";
  let user = findUserByEmail(lower) || findUserByPhone(normalizedPhone);
  if (user?.passwordHash && user.email === lower) {
    return res.status(409).json({ success: false, message: "Email already registered" });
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
  return res.status(201).json({ success: true, user: publicUser(user), token: createToken(publicUser(user)) });
}

async function firebaseSessionController(req, res, next) {
  const idToken = String(req.body.idToken || "");
  if (!idToken) {
    return res.status(400).json({ success: false, message: "Sign-in could not be verified." });
  }
  try {
    const decoded = await verifyIdToken(idToken);
    const email = String(decoded.email || "").trim().toLowerCase();
    const users = store.getUsers();
    let user = users.find(item => item.firebaseUid === decoded.uid || (email && item.email === email));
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
    return res.json({ success: true, user: safeUser, token: createToken(safeUser) });
  } catch (err) {
    logger.warn(`[auth] Firebase session verification failed: ${err.message}`);
    return res.status(401).json({ success: false, message: "Sign-in could not be verified. Please try again." });
  }
}

function getMe(req, res) {
  return res.json({ success: true, user: req.user });
}

function logout(req, res) {
  return res.json({ success: true, message: "Logged out successfully" });
}

function forgotPassword(req, res) {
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
    // In production, send email with reset link
    logger.info(`[auth] Password reset token for ${user.email}: ${token}`);
  }
  return res.json({ success: true, message: "If that email exists, reset instructions have been generated." });
}

function resetPassword(req, res) {
  const { token, password } = req.body;
  if (!token || String(password || "").length < 6) {
    return res.status(400).json({ success: false, message: "Invalid reset token or password" });
  }
  const resets = store.getPasswordResets();
  const record = resets.find(item => item.token === token);
  if (!record || record.expiresAt < Date.now()) {
    return res.status(400).json({ success: false, message: "Reset token expired" });
  }
  const user = store.getUsers().find(item => item.id === record.userId);
  if (!user) {
    return res.status(404).json({ success: false, message: "User not found" });
  }
  user.passwordHash = hashPassword(password);
  resets.splice(resets.indexOf(record), 1);
  store.saveUsers();
  store.savePasswordResets();
  return res.json({ success: true, message: "Password reset successfully" });
}

function updateProfile(req, res) {
  const users = store.getUsers();
  const user = users.find(item => item.id === req.user.id);
  if (!user) {
    return res.status(404).json({ success: false, message: "User not found" });
  }
  user.name = String(req.body.name || user.name || "").trim();
  user.phone = String(req.body.phone || user.phone || "").trim();
  user.updatedAt = new Date().toISOString();
  store.saveUsers();
  return res.json({ success: true, user: publicUser(user) });
}

function syncCustomerData(req, res) {
  const user = store.getUsers().find(item => item.id === req.user.id);
  if (!user) {
    return res.status(404).json({ success: false, message: "User not found" });
  }
  const requestedWishlist = Array.isArray(req.body.wishlist) ? req.body.wishlist.map(String) : [];
  const validProductIds = new Set(store.getProducts().map(p => p._id));
  user.wishlist = [...new Set([...(user.wishlist || []), ...requestedWishlist])].filter(id => validProductIds.has(id));

  const requestedAddresses = Array.isArray(req.body.addresses) ? req.body.addresses : [];
  const addressMap = new Map();
  [...(user.addresses || []), ...requestedAddresses].forEach(address => {
    if (!address || typeof address !== "object") return;
    const key = address.id || [address.line1, address.city, address.pincode, address.phone].map(v => String(v || "").trim().toLowerCase()).join("|");
    if (!key.replace(/\|/g, "")) return;
    addressMap.set(key, { ...address, id: address.id || crypto.randomUUID() });
  });
  user.addresses = normalizeSavedAddresses([...addressMap.values()]);

  if (!user.name && req.body.profile?.name) user.name = String(req.body.profile.name).trim();
  if (!user.phone && req.body.profile?.phone) user.phone = String(req.body.profile.phone).trim();
  user.updatedAt = new Date().toISOString();
  store.saveUsers();
  return res.json({ success: true, user: publicUser(user), ids: user.wishlist });
}

function addAddress(req, res) {
  const user = store.getUsers().find(item => item.id === req.user.id);
  if (!user) {
    return res.status(404).json({ success: false, message: "User not found" });
  }
  const normalized = normalizeShippingAddress(req.body);
  const addressError = validateShippingAddress(normalized);
  if (addressError) {
    return res.status(400).json({ success: false, message: addressError });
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
    user.addresses.forEach(a => { if (a.id !== address.id) a.isDefault = false; });
  }
  user.addresses = normalizeSavedAddresses(user.addresses);
  store.saveUsers();
  return res.status(201).json({
    success: true,
    address: user.addresses.find(a => a.id === address.id),
    user: publicUser(user),
  });
}

function updateAddress(req, res) {
  const user = store.getUsers().find(item => item.id === req.user.id);
  if (!user) {
    return res.status(404).json({ success: false, message: "User not found" });
  }
  user.addresses = Array.isArray(user.addresses) ? user.addresses : [];
  const index = user.addresses.findIndex(a => a.id === req.params.addressId);
  if (index === -1) {
    return res.status(404).json({ success: false, message: "Address not found" });
  }
  const normalized = normalizeShippingAddress({ ...user.addresses[index], ...req.body });
  const addressError = validateShippingAddress(normalized);
  if (addressError) {
    return res.status(400).json({ success: false, message: addressError });
  }
  user.addresses[index] = {
    ...user.addresses[index],
    ...normalized,
    label: String(req.body.label ?? user.addresses[index].label ?? "").trim(),
    isDefault: req.body.isDefault !== undefined ? Boolean(req.body.isDefault) : Boolean(user.addresses[index].isDefault),
    id: req.params.addressId,
  };
  if (user.addresses[index].isDefault) {
    user.addresses.forEach((a, i) => { if (i !== index) a.isDefault = false; });
  }
  user.addresses = normalizeSavedAddresses(user.addresses);
  store.saveUsers();
  return res.json({
    success: true,
    address: user.addresses.find(a => a.id === req.params.addressId),
    user: publicUser(user),
  });
}

function deleteAddress(req, res) {
  const user = store.getUsers().find(item => item.id === req.user.id);
  if (!user) {
    return res.status(404).json({ success: false, message: "User not found" });
  }
  user.addresses = (user.addresses || []).filter(a => a.id !== req.params.addressId);
  user.addresses = normalizeSavedAddresses(user.addresses);
  store.saveUsers();
  return res.json({ success: true, id: req.params.addressId, user: publicUser(user) });
}

function setDefaultAddress(req, res) {
  const user = store.getUsers().find(item => item.id === req.user.id);
  if (!user) {
    return res.status(404).json({ success: false, message: "User not found" });
  }
  const address = (user.addresses || []).find(a => a.id === req.params.addressId);
  if (!address) {
    return res.status(404).json({ success: false, message: "Address not found" });
  }
  user.addresses = normalizeSavedAddresses(
    user.addresses.map(a => ({ ...a, isDefault: a.id === req.params.addressId }))
  );
  store.saveUsers();
  return res.json({
    success: true,
    address: user.addresses.find(a => a.id === req.params.addressId),
    user: publicUser(user),
  });
}

function getWishlist(req, res) {
  const user = store.getUsers().find(item => item.id === req.user.id);
  const ids = Array.isArray(user?.wishlist) ? user.wishlist : [];
  const products = ids.map(id => store.getProducts().find(p => p._id === id)).filter(Boolean);
  return res.json({ success: true, ids, products });
}

function addToWishlist(req, res) {
  const user = store.getUsers().find(item => item.id === req.user.id);
  const product = store.getProducts().find(p => p._id === req.params.productId);
  if (!user || !product) {
    return res.status(404).json({ success: false, message: "User or product not found" });
  }
  user.wishlist = Array.isArray(user.wishlist) ? user.wishlist : [];
  if (!user.wishlist.includes(product._id)) user.wishlist.push(product._id);
  store.saveUsers();
  return res.json({ success: true, ids: user.wishlist, user: publicUser(user) });
}

function removeFromWishlist(req, res) {
  const user = store.getUsers().find(item => item.id === req.user.id);
  if (!user) {
    return res.status(404).json({ success: false, message: "User not found" });
  }
  user.wishlist = (user.wishlist || []).filter(id => id !== req.params.productId);
  store.saveUsers();
  return res.json({ success: true, ids: user.wishlist, user: publicUser(user) });
}

module.exports = {
  sendOtpController,
  verifyOtpController,
  emailLoginController,
  registerController,
  firebaseSessionController,
  getMe,
  logout,
  forgotPassword,
  resetPassword,
  updateProfile,
  syncCustomerData,
  addAddress,
  updateAddress,
  deleteAddress,
  setDefaultAddress,
  getWishlist,
  addToWishlist,
  removeFromWishlist,
};