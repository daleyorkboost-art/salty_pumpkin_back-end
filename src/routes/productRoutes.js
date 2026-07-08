"use strict";

const express = require("express");
const { requireAuth } = require("../middleware/auth");
const productController = require("../controllers/productController");

const router = express.Router();

router.get("/", productController.getProducts);
router.get("/category/:category", productController.getProductsByCategory);
router.get("/:slug", productController.getProductBySlug);
router.post("/:slug/reviews", requireAuth, productController.addReview);

module.exports = router;