"use strict";

const logger = require("../utils/logger");

/**
 * Global Express error handler.
 * Catches any error passed to next() and responds with a JSON error.
 * Always logs the error with stack trace.
 */
function errorHandler(err, req, res, next) {
  logger.error(`Unhandled error: ${err.stack || err.message}`);
  const status = err.statusCode || 500;
  const message = err.message || "Internal server error";
  // Avoid leaking stack traces in production
  if (process.env.NODE_ENV === "production") {
    res.status(status).json({ success: false, message });
  } else {
    res.status(status).json({ success: false, message, stack: err.stack });
  }
}

module.exports = { errorHandler };