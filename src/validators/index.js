"use strict";

const authSchemas = require("./authSchemas");
const productSchemas = require("./productSchemas");
const orderSchemas = require("./orderSchemas");
const paymentSchemas = require("./paymentSchemas");
const adminSchemas = require("./adminSchemas");

module.exports = {
  ...authSchemas,
  ...productSchemas,
  ...orderSchemas,
  ...paymentSchemas,
  ...adminSchemas,
};