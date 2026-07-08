"use strict";

const express = require("express");
const { requireAuth, requireAdmin } = require("../middleware/auth");
const adminController = require("../controllers/adminController");
const productController = require("../controllers/productController");

const router = express.Router();

// All routes here require admin
router.use(requireAuth, requireAdmin);

// Dashboard & Settings
router.get("/dashboard", adminController.dashboard);
router.get("/readiness", adminController.readiness);
router.get("/settings", adminController.getSettings);
router.put("/settings", adminController.updateSettings);
router.post("/settings/test/:integration", adminController.testIntegrationController); // <-- FIXED: added "Controller"

// Customers
router.get("/customers", adminController.getCustomers);
router.get("/customers/:id", adminController.getCustomer);
router.put("/customers/:id/status", adminController.updateCustomerStatus);

// Products (admin)
router.get("/products", productController.adminGetProducts);
router.get("/products/export", productController.exportProducts);
router.get("/products/by-sku/:sku", productController.getProductBySku);
router.post("/products", productController.createProduct);
router.post("/products/bulk", productController.bulkCreateProducts);
router.post("/products/import", productController.importProductsFromFile);
router.put("/products/:id", productController.updateProduct);
router.delete("/products/:id", productController.deleteProduct);
router.post("/products/upload", productController.uploadImages);

// Orders
router.get("/orders", adminController.getOrders);
router.get("/orders/:id", adminController.getOrder);
router.get("/orders/:id/invoice", adminController.getOrderInvoice);
router.put("/orders/:id/status", adminController.updateOrderStatus);
router.put("/orders/:id/tracking", adminController.updateOrderTracking);
router.post("/orders/:id/shipment/create", adminController.createShipment);
router.post("/orders/:id/shipment/refresh", adminController.refreshShipment);

// Order requests
router.get("/order-requests", adminController.getOrderRequests);
router.put("/order-requests/:id", adminController.updateOrderRequest);

// Payments & refunds
router.get("/payments/dashboard", adminController.paymentDashboard);
router.get("/refunds", adminController.getRefunds);
router.post("/refunds", adminController.createRefund);
router.put("/refunds/:id", adminController.updateRefund);

// Contact messages
router.get("/contact-messages", adminController.getContactMessages);

// Media
router.get("/media", adminController.getMedia);
router.post("/content/upload", adminController.uploadContentImage);

// Transactions
router.get("/transactions", adminController.getTransactions);

// Categories
router.get("/categories", adminController.getCategories);

// Import logs
router.get("/import-logs", adminController.getImportLogs);

module.exports = router;