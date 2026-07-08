"use strict";

const Razorpay = require("razorpay");
const config = require("./index");

let client = null;

function getClient() {
  if (client) return client;
  const { razorpayKeyId, razorpayKeySecret } = config.getConfig("payments");
  if (!razorpayKeyId || !razorpayKeySecret) {
    return null;
  }
  client = new Razorpay({ key_id: razorpayKeyId, key_secret: razorpayKeySecret });
  return client;
}

function isConfigured() {
  return !!getClient();
}

module.exports = {
  getClient,
  isConfigured,
};