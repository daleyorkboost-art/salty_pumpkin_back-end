"use strict";

const Joi = require("joi");
const logger = require("../utils/logger");

/**
 * Middleware that validates a request property (body, query, params) against a Joi schema.
 * - For `body`, the validated object is assigned back to `req.body`.
 * - For `query` and `params`, the validated object is stored in `req.validated[property]`
 *   to avoid overriding read‑only getters.
 */
function validate(schema, property = "body") {
  return (req, res, next) => {
    const { error, value } = schema.validate(req[property], { abortEarly: false });
    if (error) {
      const messages = error.details.map(d => d.message).join(", ");
      logger.warn(`Validation error on ${property}: ${messages}`);
      return res.status(400).json({ success: false, message: messages });
    }

    // Store validated value safely
    if (property === "body") {
      req.body = value;                     // body is writable
    } else {
      req.validated = req.validated || {};
      req.validated[property] = value;      // store for query/params
    }
    next();
  };
}

module.exports = { validate };