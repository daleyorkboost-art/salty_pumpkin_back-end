"use strict";

const crypto = require("crypto");
const store = require("../../lib/store");
const config = require("../config");
const delhivery = require("../../lib/delhivery");
const { publicUser } = require("../middleware/auth");
const {
  computeOrderFromCatalog,
  deferOnlineDeliveryCheck,
  prepareOrderDelivery,
  decrementStock,
  restoreStock,
  orderWeightGrams,
} = require("../utils/orderHelpers");
const { normalizeShippingAddress, validateShippingAddress } = require("../utils/addressHelpers");
const logger = require("../utils/logger");
const PDFDocument = require("pdfkit");

// ---------- Helper Functions (internal) ----------

/**
 * Appends a timeline entry to the order's shipment timeline.
 * Prevents duplicates based on status+createdAt+location.
 */
function appendShipmentTimeline(order, item) {
  const timeline = Array.isArray(order.shipmentTimeline) ? order.shipmentTimeline : [];
  const fingerprint = `${item.status}|${item.createdAt}|${item.location || ""}`;
  if (!timeline.some(entry => `${entry.status}|${entry.createdAt}|${entry.location || ""}` === fingerprint)) {
    timeline.push(item);
  }
  order.shipmentTimeline = timeline.sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
}

/**
 * Synchronises order fields with a shipment object from Delhivery.
 */
function syncShipmentFields(order, shipment) {
  const now = new Date().toISOString();
  order.trackingNumber = shipment.trackingNumber || shipment.waybill || order.trackingNumber || "";
  order.shipmentId = shipment.shipmentId || order.shipmentId || "";
  order.waybill = shipment.waybill || order.waybill || order.trackingNumber || "";
  order.courierPartner = shipment.courierPartner || "Delhivery";
  order.shipmentStatus = shipment.shipmentStatus || order.shipmentStatus || "pending";
  order.estimatedDeliveryDate = shipment.estimatedDeliveryDate || order.estimatedDeliveryDate || "";
  order.shipmentLastSyncTime = now;
  order.shipmentError = "";
  order.delivery = {
    ...(order.delivery || {}),
    provider: order.courierPartner,
    trackingNumber: order.trackingNumber,
    waybill: order.waybill,
    shipmentId: order.shipmentId,
    status: order.shipmentStatus,
    estimatedDeliveryDate: order.estimatedDeliveryDate,
    updatedAt: now,
  };
  if (["picked_up", "in_transit", "out_for_delivery", "delivered", "cancelled", "rto"].includes(order.shipmentStatus)) {
    order.status = order.shipmentStatus;
  }
  for (const item of shipment.timeline || []) {
    appendShipmentTimeline(order, item);
  }
  if (!(shipment.timeline || []).length) {
    appendShipmentTimeline(order, {
      status: order.shipmentStatus,
      label: shipment.rawStatus || "Shipment created",
      location: "",
      createdAt: now,
    });
  }
  order.updatedAt = now;
}

/**
 * Creates a Delhivery shipment for an order.
 */
async function createDelhiveryShipment(order) {
  if (!delhivery.configured()) {
    order.shipmentStatus = "pending";
    order.shipmentError = "Delhivery is not configured.";
    store.saveOrders();
    return { success: false, pending: true, message: order.shipmentError };
  }
  try {
    const shipment = await delhivery.createShipment(order);
    syncShipmentFields(order, shipment);
    store.saveOrders();
    return { success: true, shipment };
  } catch (err) {
    order.shipmentStatus = "pending";
    order.courierPartner = "Delhivery";
    order.shipmentError = err.message;
    order.shipmentLastSyncTime = new Date().toISOString();
    store.saveOrders();
    logger.error(`[delhivery] Shipment creation failed for ${order.orderNumber}: ${err.message}`);
    return { success: false, pending: true, message: err.message };
  }
}

/**
 * Refreshes tracking information for an order from Delhivery.
 */
async function refreshDelhiveryShipment(order) {
  const waybill = order.waybill || order.trackingNumber || order.delivery?.trackingNumber;
  if (!waybill) throw new Error("This order does not have a Delhivery waybill yet.");
  const shipment = await delhivery.trackShipment(waybill);
  syncShipmentFields(order, shipment);
  store.saveOrders();
  return shipment;
}

/**
 * Generates an invoice PDF and streams it to the response.
 */
function writeInvoicePdf(res, order, user) {
  const doc = new PDFDocument({ margin: 48, size: "A4" });
  const invoiceId = `INV-${order.orderNumber || order._id}`;
  const shipping = config.getConfig("shipping");
  const gstPercent = Number(order.gstPercent ?? shipping.gstPercent ?? 0);
  const taxableValue = Number(order.subtotal || 0);
  const gstAmount = Number(order.gst || (gstPercent ? taxableValue * gstPercent / 100 : 0));
  res.setHeader("Content-Type", "application/pdf");
  res.setHeader("Content-Disposition", `attachment; filename=${invoiceId}.pdf`);
  doc.pipe(res);
  doc.fontSize(22).fillColor("#df3f63").text("Salty Pumpkin", { continued: false });
  doc.moveDown(0.3).fontSize(10).fillColor("#555").text("SAURYAINSTA FASHIONS PRIVATE LIMITED");
  doc.text("Premium kidswear India");
  if (shipping.gstin) doc.text(`GSTIN: ${shipping.gstin}`);
  doc.moveDown();
  doc.fontSize(16).fillColor("#111").text("Tax Invoice");
  doc.fontSize(10).fillColor("#555").text(`Invoice: ${invoiceId}`);
  doc.text(`Date: ${new Date(order.createdAt || Date.now()).toLocaleDateString("en-IN")}`);
  doc.text(`Order: ${order.orderNumber || order._id}`);
  doc.moveDown();
  doc.fontSize(12).fillColor("#111").text("Customer Details");
  doc.fontSize(10).fillColor("#555").text(user?.name || order.shippingAddress?.name || order.user || "Customer");
  doc.text(user?.email || "");
  doc.text(order.shippingAddress?.phone || user?.phone || "");
  doc.moveDown();
  doc.fontSize(12).fillColor("#111").text("Shipping Address");
  doc.fontSize(10).fillColor("#555").text([
    order.shippingAddress?.line1,
    order.shippingAddress?.city,
    order.shippingAddress?.state,
    order.shippingAddress?.pincode,
  ].filter(Boolean).join(", ") || "Not provided");
  doc.moveDown();
  doc.fontSize(12).fillColor("#111").text("Items");
  doc.moveDown(0.4);
  (order.items || []).forEach(item => {
    doc.fontSize(10).fillColor("#222").text(`${item.name} x ${item.qty}`, { continued: true });
    doc.text(`Rs. ${Number(item.price * item.qty || 0).toLocaleString("en-IN")}`, { align: "right" });
  });
  doc.moveDown();
  [
    ["Subtotal", order.subtotal],
    [`GST (${gstPercent || 0}%)`, gstAmount],
    ["Shipping", order.shippingFee],
    ["COD Fee", order.codExtraFee],
    ["Discount", order.discount || 0],
    ["Grand Total", order.total || order.amount],
  ].forEach(([label, value]) => {
    doc.fontSize(label === "Grand Total" ? 12 : 10).fillColor(label === "Grand Total" ? "#111" : "#555");
    doc.text(label, { continued: true });
    doc.text(`Rs. ${Number(value || 0).toLocaleString("en-IN")}`, { align: "right" });
  });
  doc.moveDown();
  doc.fontSize(10).fillColor("#555").text(`Payment Method: ${order.paymentMethod || "cod"}`);
  doc.text(`Payment Status: ${order.paymentStatus || "pending"}`);
  doc.text(`Taxable Value: Rs. ${Number(taxableValue || 0).toLocaleString("en-IN")}`);
  if (order.paymentId) doc.text(`Razorpay Payment ID: ${order.paymentId}`);
  doc.moveDown().text("Thank you for shopping with Salty Pumpkin.");
  doc.end();
}

// ---------- Controllers ----------

/**
 * GET /api/orders/quote – Estimates order pricing and delivery.
 */
async function getQuote(req, res) {
  const { order, error } = computeOrderFromCatalog(req);
  if (error) {
    return res.status(400).json({ success: false, message: error });
  }
  try {
    await prepareOrderDelivery(order);
    return res.json({
      success: true,
      serviceability: order.serviceability || null,
      serviceabilityStatus: order.serviceabilityStatus,
      subtotal: order.subtotal,
      shippingFee: order.shippingFee,
      codExtraFee: order.codExtraFee,
      gst: order.gst,
      total: order.total,
    });
  } catch (err) {
    return res.status(400).json({ success: false, message: err.message, code: err.code });
  }
}

/**
 * POST /api/orders – Places a COD order.
 */
async function createOrder(req, res) {
  if (req.body.paymentMethod === "online") {
    return res.status(400).json({
      success: false,
      message: "Online orders must be created through secure payment verification.",
    });
  }
  const { order, error } = computeOrderFromCatalog(req);
  if (error) {
    return res.status(400).json({ success: false, message: error });
  }
  try {
    await prepareOrderDelivery(order);
  } catch (err) {
    return res.status(400).json({ success: false, message: err.message, code: err.code });
  }
  order.shipmentStatus = "pending";
  order.courierPartner = "Delhivery";
  store.getOrders().unshift(order);
  store.saveOrders();
  decrementStock(order);
  const fulfillment = await createDelhiveryShipment(order);
  return res.status(201).json({ success: true, order, fulfillment });
}

/**
 * GET /api/orders/my – Lists orders of the authenticated user.
 */
function getMyOrders(req, res) {
  const orders = store.getOrders().filter(o => o.user === req.user.id);
  return res.json({ success: true, orders, items: orders, total: orders.length });
}

/**
 * GET /api/orders/:orderId – Fetches a specific order (user-owned).
 */
function getOrder(req, res) {
  const order = store.getOrders().find(o => o._id === req.params.orderId && o.user === req.user.id);
  if (!order) {
    return res.status(404).json({ success: false, message: "Order not found" });
  }
  return res.json({ success: true, order });
}

/**
 * GET /api/orders/track – Public order tracking.
 * Uses validated query parameters (stored in req.validated.query).
 */
async function trackOrder(req, res) {
  // Read from validated query if available (set by validation middleware)
  const query = req.validated?.query || req.query;
  const lookup = String(query.lookup || "").trim().toLowerCase();
  const contact = String(query.contact || "").trim().toLowerCase();

  if (!lookup || !contact) {
    return res.status(400).json({ success: false, message: "Enter an order number/AWB and registered email or phone." });
  }

  const normalizedContact = contact.replace(/\D/g, "");
  const order = store.getOrders().find(item => {
    const values = [item._id, item.orderNumber, item.trackingNumber, item.waybill].map(v => String(v || "").trim().toLowerCase());
    if (!values.includes(lookup)) return false;
    const address = item.shippingAddress || {};
    const user = store.getUsers().find(u => u.id === item.user) || {};
    const contacts = [address.email, address.phone, user.email, user.phone].map(v => String(v || "").trim().toLowerCase());
    return contacts.some(v => v === contact || v.replace(/\D/g, "").endsWith(normalizedContact));
  });

  if (!order) {
    return res.status(404).json({ success: false, message: "No matching order found." });
  }

  // Refresh tracking from Delhivery if we have a waybill
  if ((order.waybill || order.trackingNumber) && delhivery.configured()) {
    try {
      await refreshDelhiveryShipment(order);
    } catch (err) {
      order.shipmentError = err.message;
      order.shipmentLastSyncTime = new Date().toISOString();
      store.saveOrders();
      logger.warn(`[track] Failed to refresh tracking for ${order.orderNumber}: ${err.message}`);
    }
  }

  // Build public tracking timeline
  const stages = [
    ["placed", "Order Placed"],
    ["accepted", "Order Accepted"],
    ["packed", "Order Packed"],
    ["shipped", "Order Shipped"],
    ["out_for_delivery", "Out for Delivery"],
    ["delivered", "Delivered"],
  ];
  const rawStatus = String(order.shipmentStatus || order.delivery?.status || order.status || "placed").toLowerCase();
  const currentIndex = Math.max(0, stages.findIndex(([key]) => rawStatus.includes(key) || rawStatus.replace(/\s+/g, "_") === key));
  const timeline = stages.map(([key, label], index) => ({
    key,
    label,
    status: index < currentIndex ? "complete" : index === currentIndex ? "current" : "pending",
  }));

  const publicOrder = {
    _id: order._id,
    orderNumber: order.orderNumber || order._id,
    status: order.status,
    shipmentStatus: order.shipmentStatus || order.delivery?.status || "pending",
    trackingNumber: order.trackingNumber || order.waybill || order.delivery?.trackingNumber || "",
    waybill: order.waybill || order.trackingNumber || "",
    courierPartner: order.courierPartner || order.delivery?.provider || "Delhivery",
    estimatedDeliveryDate: order.estimatedDeliveryDate || "",
    shipmentLastSyncTime: order.shipmentLastSyncTime || "",
    shipmentTimeline: order.shipmentTimeline || [],
    timeline,
  };

  return res.json({ success: true, order: publicOrder });
}

/**
 * POST /api/orders/:orderId/requests – Creates a return/exchange/cancel request.
 */
async function createRequest(req, res) {
  const order = store.getOrders().find(o => o._id === req.params.orderId && o.user === req.user.id);
  if (!order) {
    return res.status(404).json({ success: false, message: "Order not found" });
  }
  const type = String(req.body.type || "").trim().toLowerCase();
  if (!["return", "exchange", "cancel"].includes(type)) {
    return res.status(400).json({ success: false, message: "Choose return, exchange, or cancel." });
  }
  const reason = String(req.body.reason || "").trim().slice(0, 1200);
  if (!reason) {
    return res.status(400).json({ success: false, message: "Add a reason for this request." });
  }
  const request = {
    id: crypto.randomUUID(),
    orderId: order._id,
    orderNumber: order.orderNumber || order._id,
    user: req.user.id,
    type,
    reason,
    status: "submitted",
    media: (req.files || []).map(file => ({
      url: `/uploads/${file.filename}`,
      type: file.mimetype.startsWith("video/") ? "video" : "image",
      name: file.originalname || file.filename,
    })),
    createdAt: new Date().toISOString(),
  };
  store.getOrderRequests().unshift(request);
  store.saveOrderRequests();
  order.customerRequests = [request, ...(order.customerRequests || [])].slice(0, 20);
  if (type === "cancel" && !["shipped", "out_for_delivery", "delivered"].includes(String(order.shipmentStatus || "").toLowerCase())) {
    order.status = "cancel_requested";
  }
  order.updatedAt = new Date().toISOString();
  store.saveOrders();
  return res.status(201).json({ success: true, request, order });
}

/**
 * POST /api/orders/:orderId/tracking/refresh – Manually refresh tracking.
 */
async function refreshTracking(req, res) {
  const order = store.getOrders().find(o => o._id === req.params.orderId && o.user === req.user.id);
  if (!order) {
    return res.status(404).json({ success: false, message: "Order not found" });
  }
  try {
    await refreshDelhiveryShipment(order);
    return res.json({ success: true, order });
  } catch (err) {
    order.shipmentError = err.message;
    order.shipmentLastSyncTime = new Date().toISOString();
    store.saveOrders();
    return res.status(502).json({ success: false, message: "Tracking could not be refreshed right now.", order });
  }
}

/**
 * GET /api/orders/:orderId/invoice – Download invoice PDF.
 */
function getInvoice(req, res) {
  const order = store.getOrders().find(o => o._id === req.params.orderId && o.user === req.user.id);
  if (!order) {
    return res.status(404).json({ success: false, message: "Order not found" });
  }
  const user = store.getUsers().find(u => u.id === order.user) || {};
  writeInvoicePdf(res, order, publicUser(user));
}

// ---------- Exported helpers (for use in other controllers) ----------
module.exports = {
  // Controllers
  getQuote,
  createOrder,
  getMyOrders,
  getOrder,
  trackOrder,
  createRequest,
  refreshTracking,
  getInvoice,
  // Helpers (used by admin & delivery controllers)
  syncShipmentFields,
  refreshDelhiveryShipment,
  createDelhiveryShipment,
  writeInvoicePdf,
};