"use strict";

// This file is deprecated. Please use src/config/index.js directly.
// It is kept for backward compatibility with any legacy imports.

const config = require("../src/config");

module.exports = {
  // Re-export all public functions from the new config
  get: config.get,
  getConfig: config.getConfig,
  invalidate: config.invalidate,
  groupConfigured: config.groupConfigured,
  encryptSecret: config.encryptSecret,
  decryptSecret: config.decryptSecret,
  defaults: config.defaults,
  // Also export the same shape as before
  ...config,
};