"use strict";

const config = require("../config");

/**
 * CORS configuration.
 * In production, allow only origins listed in CORS_ORIGIN (comma-separated).
 * In development, if no origin is set, allow all (for testing).
 * Always allows same-origin requests.
 */
const corsOptions = {
  origin: (origin, callback) => {
    // If no origin (same-origin), allow
    if (!origin) return callback(null, true);

    const allowed = config.get("CORS_ORIGIN");
    if (!allowed) {
      // In production, reject all cross-origin if not configured
      if (config.get("NODE_ENV") === "production") {
        return callback(new Error("CORS not configured"));
      }
      // Development: allow all
      return callback(null, true);
    }

    const origins = allowed.split(",").map(o => o.trim());
    if (origins.includes(origin)) {
      callback(null, true);
    } else {
      callback(new Error("Not allowed by CORS"));
    }
  },
  credentials: true,
  optionsSuccessStatus: 200,
};

module.exports = { corsOptions };