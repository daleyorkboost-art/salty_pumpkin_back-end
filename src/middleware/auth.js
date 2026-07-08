"use strict";

const jwt = require("jsonwebtoken");
const config = require("../config");
const store = require("../../lib/store");
const logger = require("../utils/logger");

/**
 * Extracts and verifies the JWT from the Authorization header.
 * Returns the decoded user object (without passwordHash) or null.
 */
function getUserFromToken(req) {
  const header = req.headers.authorization || "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : "";
  if (!token) return null;
  try {
    const payload = jwt.verify(token, config.get("JWT_SECRET"));
    delete payload.iat;
    delete payload.exp;
    // Optionally refresh user data from store
    const storedUser = store.getUsers().find(user => user.id === payload.id);
    if (storedUser) return publicUser(storedUser);
    return payload;
  } catch (err) {
    logger.debug(`JWT verification failed: ${err.message}`);
    return null;
  }
}

/**
 * Middleware to require a valid authenticated user.
 * Sets req.user with the public user object.
 */
function requireAuth(req, res, next) {
  const user = getUserFromToken(req);
  if (!user) {
    return res.status(401).json({ success: false, message: "Unauthorized" });
  }
  req.user = user;
  next();
}

/**
 * Middleware to require admin role.
 * Must be used after requireAuth.
 */
function requireAdmin(req, res, next) {
  if (!req.user || req.user.role !== "admin") {
    return res.status(403).json({ success: false, message: "Forbidden" });
  }
  next();
}

/**
 * Returns a safe copy of the user object (removes passwordHash).
 */
function publicUser(user) {
  if (!user) return null;
  const { passwordHash, ...safe } = user;
  return safe;
}

module.exports = {
  getUserFromToken,
  requireAuth,
  requireAdmin,
  publicUser,
};