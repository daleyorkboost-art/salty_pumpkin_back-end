"use strict";

const emailService = require("./emailService");
const msg91Service = require("./msg91Service");
const razorpayService = require("./razorpayService");
const firebaseService = require("./firebaseService");
const delhiveryService = require("./delhiveryService");

module.exports = {
  emailService,
  msg91Service,
  razorpayService,
  firebaseService,
  delhiveryService,
};