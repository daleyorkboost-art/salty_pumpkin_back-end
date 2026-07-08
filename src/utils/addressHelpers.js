"use strict";

const crypto = require("crypto");

/**
 * Normalises a shipping address object:
 * - Trims whitespace
 * - Extracts phone digits (last 10)
 * - Ensures required fields exist
 */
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

/**
 * Validates a shipping address.
 * Returns an error message string if invalid, or an empty string if valid.
 */
function validateShippingAddress(address) {
  if (!address.name || !address.line1 || !address.city || !address.state) {
    return "Complete the name, address, city, and state before checkout.";
  }
  if (!/^\d{10}$/.test(address.phone)) return "Enter a valid 10-digit mobile number.";
  if (!/^\d{6}$/.test(address.pincode)) return "Enter a valid 6-digit PIN code.";
  return "";
}

/**
 * Normalises an array of saved addresses:
 * - Ensures each has a unique ID
 * - Sets at most one default address
 * - Sorts with default first
 */
function normalizeSavedAddresses(addresses = []) {
  const normalized = addresses
    .filter(address => address && typeof address === "object")
    .map(address => ({
      ...address,
      id: address.id || crypto.randomUUID(),
      ...normalizeShippingAddress(address),
      label: String(address.label || "").trim(),
      isDefault: Boolean(address.isDefault),
    }))
    .slice(0, 20); // Limit to 20 addresses

  // Ensure exactly one default (set the first as default if none)
  if (normalized.length && !normalized.some(a => a.isDefault)) {
    normalized[0].isDefault = true;
  }

  // Remove duplicate defaults
  let foundDefault = false;
  normalized.forEach(address => {
    if (address.isDefault && !foundDefault) {
      foundDefault = true;
      return;
    }
    address.isDefault = false;
  });

  return normalized.sort((a, b) => Number(b.isDefault) - Number(a.isDefault));
}

/**
 * Normalises image arrays (splits comma‑separated strings into arrays).
 */
function normalizeImages(images) {
  if (Array.isArray(images)) return images.map(String).map(s => s.trim()).filter(Boolean);
  if (typeof images === "string") {
    return images
      .split(/[,\n|]+/)
      .map(s => s.trim())
      .filter(Boolean);
  }
  return [];
}

module.exports = {
  normalizeShippingAddress,
  validateShippingAddress,
  normalizeSavedAddresses,
  normalizeImages,
};