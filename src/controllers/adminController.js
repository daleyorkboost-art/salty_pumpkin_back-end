"use strict";

const crypto = require("crypto");
const store = require("../../lib/store");
const config = require("../config");
const { publicUser } = require("../middleware/auth");
const { customerSummary } = require("../utils/orderHelpers"); // we need to create this helper
const { paymentsConfigured } = require("../config/razorpay");
const delhivery = require("../../lib/delhivery");
const logger = require("../utils/logger");
const multer = require("multer");
const path = require("path");
const fs = require("fs");
const PDFDocument = require("pdfkit");

// Helpers
function settingsResponse() {
  const settings = config.publicSettings();
  const configured = {};
  Object.keys(settings).forEach(group => {
    configured[group] = config.groupConfigured(group);
  });
  return { settings, configured, audit: store.getSettingsAudit().slice(0, 25) };
}

function readinessPayload() {
  const publicConfig = config.publicSettings();
  const checklist = {
    payments: config.groupConfigured("payments"),
    storeInfo: config.groupConfigured("store"),
    delivery: config.groupConfigured("delivery"),
    email: config.groupConfigured("email"),
    otp: config.groupConfigured("otp"),
    storage: config.groupConfigured("storage"),
  };
  return {
    success: true,
    checklist,
    tests: store.getSettings()?.tests || {},
    configured: settingsResponse().configured,
    readyToTakeOrders: Boolean(
      checklist.payments && checklist.storeInfo && checklist.delivery &&
      (publicConfig.payments.codEnabled || paymentsConfigured())
    ),
  };
}

async function testIntegration(integration) {
  try {
    if (integration === "payments") {
      if (!paymentsConfigured()) return { success: false, status: "failed", message: "Razorpay not configured" };
      const client = require("../config/razorpay").getClient();
      if (!client) return { success: false, status: "failed", message: "Razorpay client unavailable" };
      const response = await client.orders.create({ amount: 100, currency: "INR", receipt: `test_${Date.now()}` });
      return response ? { success: true, status: "connected", message: "Razorpay test order created" } : { success: false, status: "failed", message: "No response" };
    }
    if (integration === "delivery") {
      if (!delhivery.configured()) return { success: false, status: "failed", message: "Delhivery not configured" };
      const delivery = config.getConfig("delivery");
      if (delivery.deliveryProvider === "manual") return { success: true, status: "connected", message: "Manual fulfilment selected" };
      const base = delivery.deliveryApiBaseUrl || "https://track.delhivery.com";
      const response = await fetch(base, { headers: { "x-delivery-key": delivery.deliveryApiKey } });
      return response.ok ? { success: true, status: "connected", message: "Delivery provider responded" } : { success: false, status: "failed", message: `Status ${response.status}` };
    }
    if (integration === "email") {
      const email = config.getConfig("email");
      return email.smtpHost && email.smtpUser && email.smtpPass ? { success: true, status: "connected", message: "SMTP configured" } : { success: false, status: "failed", message: "SMTP not configured" };
    }
    if (integration === "storage") {
      const storage = config.getConfig("storage");
      return storage.imageProvider === "local" ? { success: true, status: "connected", message: "Local storage" } : (storage.cloudinaryCloudName ? { success: true, status: "connected", message: "Cloudinary configured" } : { success: false, status: "failed", message: "Storage not configured" });
    }
    if (integration === "otp") {
      const otp = config.getConfig("otp");
      return otp.otpApiKey ? { success: true, status: "connected", message: "OTP configured" } : { success: false, status: "failed", message: "OTP not configured" };
    }
    return { success: false, status: "failed", message: "Unknown integration" };
  } catch (err) {
    return { success: false, status: "failed", message: err.message };
  }
}

// Controllers
function dashboard(req, res) {
  const orders = store.getOrders();
  const revenue = orders.reduce((sum, o) => sum + Number(o.total || o.amount || 0), 0);
  return res.json({
    success: true,
    stats: {
      revenue,
      activeOrders: orders.length,
      products: store.getProducts().length,
      customers: new Set(orders.map(o => o.user)).size,
    },
    orders: orders.slice(0, 5),
  });
}

function getSettings(req, res) {
  return res.json({ success: true, ...settingsResponse() });
}

function updateSettings(req, res) {
  try {
    config.saveSettingsPatch(req.body?.settings || req.body || {}, req.user);
    return res.json({ success: true, ...settingsResponse() });
  } catch (err) {
    return res.status(400).json({ success: false, message: err.message });
  }
}

async function testIntegrationController(req, res) {
  const integration = req.params.integration;
  const result = await testIntegration(integration);
  const current = store.getSettings();
  store.replaceSettings({
    ...current,
    tests: {
      ...(current.tests || {}),
      [integration]: {
        status: result.status,
        message: result.message,
        testedAt: new Date().toISOString(),
      },
    },
  });
  config.invalidate();
  return res.status(result.success ? 200 : 400).json(result);
}

function readiness(req, res) {
  return res.json(readinessPayload());
}

function getCustomers(req, res) {
  const customers = store.getUsers().map(customerSummary);
  return res.json({ success: true, customers, items: customers, total: customers.length });
}

function getCustomer(req, res) {
  const user = store.getUsers().find(u => u.id === req.params.id);
  if (!user) {
    return res.status(404).json({ success: false, message: "Customer not found" });
  }
  const orders = store.getOrders().filter(o => o.user === user.id);
  return res.json({ success: true, customer: customerSummary(user), orders });
}

function updateCustomerStatus(req, res) {
  const user = store.getUsers().find(u => u.id === req.params.id);
  if (!user) {
    return res.status(404).json({ success: false, message: "Customer not found" });
  }
  user.status = req.body.status === "banned" ? "banned" : "active";
  user.updatedAt = new Date().toISOString();
  store.saveUsers();
  return res.json({ success: true, customer: customerSummary(user) });
}

function getOrders(req, res) {
  const orders = store.getOrders();
  return res.json({ success: true, items: orders, orders, total: orders.length });
}

function getOrder(req, res) {
  const order = store.getOrders().find(o => o._id === req.params.id);
  if (!order) {
    return res.status(404).json({ success: false, message: "Order not found" });
  }
  return res.json({ success: true, order });
}

function getOrderInvoice(req, res) {
  const order = store.getOrders().find(o => o._id === req.params.id);
  if (!order) {
    return res.status(404).json({ success: false, message: "Order not found" });
  }
  const user = store.getUsers().find(u => u.id === order.user) || {};
  const { writeInvoicePdf } = require("./orderController");
  writeInvoicePdf(res, order, publicUser(user));
}

function updateOrderStatus(req, res) {
  const order = store.getOrders().find(o => o._id === req.params.id);
  if (!order) {
    return res.status(404).json({ success: false, message: "Order not found" });
  }
  const previousStatus = order.status;
  order.status = req.body.status || order.status;
  if (order.status === "cancelled" && previousStatus !== "cancelled") {
    const { restoreStock } = require("../utils/orderHelpers");
    restoreStock(order);
  }
  order.updatedAt = new Date().toISOString();
  store.saveOrders();
  return res.json({ success: true, order });
}

function updateOrderTracking(req, res) {
  const order = store.getOrders().find(o => o._id === req.params.id);
  if (!order) {
    return res.status(404).json({ success: false, message: "Order not found" });
  }
  order.delivery = {
    ...(order.delivery || {}),
    trackingNumber: req.body.trackingNumber || order.delivery?.trackingNumber || "",
    provider: req.body.provider || order.delivery?.provider || "",
    status: req.body.status || order.delivery?.status || order.status,
    updatedAt: new Date().toISOString(),
  };
  order.trackingNumber = order.delivery.trackingNumber;
  order.waybill = req.body.waybill || order.waybill || order.trackingNumber;
  order.shipmentId = req.body.shipmentId || order.shipmentId || "";
  order.courierPartner = req.body.provider || order.courierPartner || "Delhivery";
  order.shipmentStatus = delhivery.normalizeStatus(req.body.status || order.shipmentStatus || order.status);
  order.shipmentLastSyncTime = new Date().toISOString();
  order.timeline = [...(order.timeline || []), { status: order.delivery.status, note: "Tracking updated", createdAt: new Date().toISOString() }];
  store.saveOrders();
  return res.json({ success: true, order });
}

async function createShipment(req, res) {
  const order = store.getOrders().find(o => o._id === req.params.id);
  if (!order) {
    return res.status(404).json({ success: false, message: "Order not found" });
  }
  if (order.waybill || order.trackingNumber) {
    return res.status(409).json({ success: false, message: "A shipment already exists for this order.", order });
  }
  const { createDelhiveryShipment } = require("./orderController");
  const result = await createDelhiveryShipment(order);
  return res.status(result.success ? 200 : 502).json({ ...result, order });
}

async function refreshShipment(req, res) {
  const order = store.getOrders().find(o => o._id === req.params.id);
  if (!order) {
    return res.status(404).json({ success: false, message: "Order not found" });
  }
  try {
    const { refreshDelhiveryShipment } = require("./orderController");
    const shipment = await refreshDelhiveryShipment(order);
    return res.json({ success: true, order, shipment });
  } catch (err) {
    order.shipmentError = err.message;
    order.shipmentLastSyncTime = new Date().toISOString();
    store.saveOrders();
    return res.status(502).json({ success: false, message: err.message, order });
  }
}

function getOrderRequests(req, res) {
  const requests = store.getOrderRequests();
  return res.json({ success: true, requests, items: requests, total: requests.length });
}

function updateOrderRequest(req, res) {
  const request = store.getOrderRequests().find(r => r.id === req.params.id);
  if (!request) {
    return res.status(404).json({ success: false, message: "Request not found" });
  }
  request.status = String(req.body.status || request.status || "submitted").trim();
  request.adminNote = String(req.body.adminNote || request.adminNote || "").trim();
  request.updatedAt = new Date().toISOString();
  const order = store.getOrders().find(o => o._id === request.orderId);
  if (order) {
    order.customerRequests = (order.customerRequests || []).map(r => r.id === request.id ? request : r);
    order.updatedAt = new Date().toISOString();
    store.saveOrders();
  }
  store.saveOrderRequests();
  return res.json({ success: true, request });
}

function paymentDashboard(req, res) {
  const orders = store.getOrders();
  const transactions = store.getTransactions();
  const counts = {
    pending: orders.filter(o => o.paymentStatus === "pending").length,
    success: orders.filter(o => o.paymentStatus === "success").length,
    failed: orders.filter(o => o.paymentStatus === "failed").length,
    cancelled: orders.filter(o => o.paymentStatus === "cancelled").length,
    refunded: orders.filter(o => o.paymentStatus === "refunded").length,
  };
  const revenue = orders.filter(o => o.paymentStatus === "success").reduce((sum, o) => sum + Number(o.total || o.amount || 0), 0);
  return res.json({
    success: true,
    counts,
    revenue,
    transactions: transactions.slice(0, 10),
    paymentsConfigured: paymentsConfigured(),
  });
}

function getRefunds(req, res) {
  const refunds = store.getTransactions().filter(t => t.id?.startsWith("rfnd_") || t.refundStatus);
  return res.json({ success: true, refunds, items: refunds, total: refunds.length });
}

async function createRefund(req, res) {
  try {
    const { paymentId, amount, orderId, notes } = req.body;
    if (!paymentsConfigured()) {
      return res.status(503).json({ success: false, message: "Refund unavailable" });
    }
    if (!paymentId) {
      return res.status(400).json({ success: false, message: "Payment ID required" });
    }
    const razorpayService = require("../services/razorpayService");
    const refundAmount = amount ? Math.round(Number(amount) * 100) : undefined;
    const providerRefund = await razorpayService.refundPayment(paymentId, refundAmount);
    const status = providerRefund.status || "processed";
    const order = orderId ? store.getOrders().find(o => o._id === orderId) : null;
    if (order) {
      order.paymentStatus = "refunded";
      order.refundStatus = status;
      order.updatedAt = new Date().toISOString();
      store.saveOrders();
    }
    const refund = {
      id: providerRefund?.id || `rfnd_${Date.now()}`,
      orderId: orderId || "",
      paymentId,
      amount: refundAmount,
      refundStatus: status,
      status: "refunded",
      providerStatus: status,
      notes: notes || "",
      requestedBy: req.user.id,
      createdAt: new Date().toISOString(),
    };
    store.getTransactions().unshift(refund);
    store.saveTransactions();
    return res.status(201).json({ success: true, refund });
  } catch (err) {
    return res.status(502).json({ success: false, message: err.message });
  }
}

function updateRefund(req, res) {
  const refund = store.getTransactions().find(t => t.id === req.params.id);
  if (!refund) {
    return res.status(404).json({ success: false, message: "Refund not found" });
  }
  refund.refundStatus = req.body.status || refund.refundStatus || refund.status;
  refund.status = refund.refundStatus;
  refund.notes = req.body.notes ?? refund.notes;
  refund.updatedAt = new Date().toISOString();
  store.saveTransactions();
  return res.json({ success: true, refund });
}

function getContactMessages(req, res) {
  const messages = store.getContactMessages().slice(0, 200);
  return res.json({ success: true, messages, items: messages, total: messages.length });
}

function getMedia(req, res) {
  const uploadsDir = path.join(__dirname, "../../public/uploads");
  let media = [];
  try {
    fs.mkdirSync(uploadsDir, { recursive: true });
    media = fs.readdirSync(uploadsDir)
      .filter(file => /\.(png|jpe?g|webp|gif)$/i.test(file))
      .map(file => {
        const base = path.basename(file, path.extname(file));
        const code = base.split(/[-_\s.]+/).find(part => /\d/.test(part)) || base;
        return { filename: file, code, url: `/uploads/${file}` };
      });
  } catch { /* ignore */ }
  return res.json({ success: true, items: media, media, total: media.length });
}

const contentUpload = multer({
  storage: multer.diskStorage({
    destination(req, file, cb) {
      const uploadsDir = path.join(__dirname, "../../public/uploads");
      fs.mkdirSync(uploadsDir, { recursive: true });
      cb(null, uploadsDir);
    },
    filename(req, file, cb) {
      const ext = path.extname(file.originalname || "").toLowerCase() || ".jpg";
      const base = path.basename(file.originalname || "content", ext).replace(/[^a-z0-9_-]+/gi, "-").replace(/^-|-$/g, "").slice(0, 80) || "content";
      cb(null, `${base}-${Date.now()}-${crypto.randomBytes(4).toString("hex")}${ext}`);
    },
  }),
  limits: { fileSize: 8 * 1024 * 1024 },
  fileFilter(req, file, cb) {
    cb(null, /^image\/(png|jpe?g|webp|gif)$/i.test(file.mimetype));
  },
}).single("image");

function uploadContentImage(req, res) {
  contentUpload(req, res, function(err) {
    if (err) return res.status(400).json({ success: false, message: err.message });
    if (!req.file) return res.status(400).json({ success: false, message: "Upload a valid image file." });
    return res.json({ success: true, url: `/uploads/${req.file.filename}` });
  });
}

function getTransactions(req, res) {
  const transactions = store.getTransactions();
  return res.json({ success: true, items: transactions, transactions, total: transactions.length });
}

function getCategories(req, res) {
  const { CATEGORY_TREE, AGE_GROUPS } = require("../utils/constants");
  return res.json({ success: true, categories: CATEGORY_TREE, ageGroups: AGE_GROUPS });
}

function getImportLogs(req, res) {
  const logs = store.getImportLogs().slice(0, 50);
  return res.json({ success: true, logs, items: logs, total: logs.length });
}

module.exports = {
  dashboard,
  getSettings,
  updateSettings,
  testIntegrationController,
  readiness,
  getCustomers,
  getCustomer,
  updateCustomerStatus,
  getOrders,
  getOrder,
  getOrderInvoice,
  updateOrderStatus,
  updateOrderTracking,
  createShipment,
  refreshShipment,
  getOrderRequests,
  updateOrderRequest,
  paymentDashboard,
  getRefunds,
  createRefund,
  updateRefund,
  getContactMessages,
  getMedia,
  uploadContentImage,
  getTransactions,
  getCategories,
  getImportLogs,
};