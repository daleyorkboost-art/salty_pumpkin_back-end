"use strict";

const express = require("express");
const { createServer } = require("http");
const helmet = require("helmet");
const compression = require("compression");
const cors = require("cors");
const config = require("./config");
const logger = require("./utils/logger");
const { corsOptions } = require("./middleware/cors");
const { errorHandler } = require("./middleware/errorHandler");
const rateLimiter = require("./middleware/rateLimiter");
const { requireAuth, requireAdmin } = require("./middleware/auth");

// Routes
const authRoutes = require("./routes/authRoutes");
const productRoutes = require("./routes/productRoutes");
const orderRoutes = require("./routes/orderRoutes");
const paymentRoutes = require("./routes/paymentRoutes");
const deliveryRoutes = require("./routes/deliveryRoutes");
const adminRoutes = require("./routes/adminRoutes");

// Services (background tasks)
const { startShipmentSync } = require("./services/delhiveryService");
const delhivery = require("../lib/delhivery");

const app = express();

// Trust proxy (for Hostinger)
app.set("trust proxy", 1);

// Security middleware
app.use(
  helmet({
    contentSecurityPolicy: false,
    crossOriginOpenerPolicy: { policy: "same-origin-allow-popups" },
    crossOriginEmbedderPolicy: false,
    crossOriginResourcePolicy: false,
  })
);
app.use(compression());

// CORS
app.use(cors(corsOptions));

// Raw body for webhooks (must be before JSON parser)
app.use("/api/payments/webhook", express.raw({ type: "application/json" }));
app.use("/api/delivery/webhook", express.raw({ type: "application/json" }));

// JSON parser for all other routes
app.use(express.json({ limit: "25mb" }));

// Global rate limiter (applied to all /api routes)
app.use("/api", rateLimiter.global);

// Mount routes
app.use("/api/auth", authRoutes);
app.use("/api/products", productRoutes);
app.use("/api/orders", orderRoutes);
app.use("/api/payments", paymentRoutes);
app.use("/api/delivery", deliveryRoutes);
app.use("/api/admin", adminRoutes);

// Health check
app.get("/api/health", (req, res) => {
  res.json({
    success: true,
    status: "ok",
    uptime: process.uptime(),
    env: config.get("NODE_ENV"),
    persistent: require("../lib/store").isPersistent(),
    paymentsConfigured: config.groupConfigured("payments"),
    delhiveryConfigured: delhivery.configured(),
  });
});

// 404 fallback
app.use("/api", (req, res) => {
  res.status(404).json({ success: false, message: "API route not found" });
});

// Global error handler
app.use(errorHandler);

const PORT = config.get("PORT") || 5000;
const server = createServer(app);

// Only start the server if we are NOT in test mode
if (process.env.NODE_ENV !== "test") {
  server.listen(PORT, () => {
    logger.info(`Server running on port ${PORT} (${config.get("NODE_ENV")})`);
    if (delhivery.configured()) {
      startShipmentSync();
    }
  });
}

module.exports = app;