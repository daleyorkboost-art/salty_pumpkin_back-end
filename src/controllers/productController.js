"use strict";

const store = require("../../lib/store");
const { publicUser } = require("../middleware/auth");
const { normalizeProduct, duplicateProductIdentifier, matchesProductCategory, isNewArrivalProduct } = require("../utils/productHelpers");
const { normalizeImages } = require("../utils/addressHelpers");
const logger = require("../utils/logger");
const crypto = require("crypto");
const path = require("path");
const fs = require("fs");

// ---------- Public product endpoints ----------
function getProducts(req, res) {
  const { category, search } = req.query;
  let products = store.getProducts().filter(p => p.isPublished !== false);
  if (category && category !== "All") {
    products = products.filter(p => matchesProductCategory(p, category));
  }
  if (search) {
    const query = String(search).toLowerCase();
    products = products.filter(p => p.name && p.name.toLowerCase().includes(query));
  }
  products = products.slice().sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")));
  return res.json({ success: true, products, items: products, total: products.length });
}

function getProductsByCategory(req, res) {
  const products = store.getProducts().filter(p => p.isPublished !== false && matchesProductCategory(p, req.params.category));
  return res.json({ success: true, products, items: products, total: products.length });
}

function getProductBySlug(req, res) {
  const product = store.getProducts().find(p => p.slug === req.params.slug);
  if (!product) {
    return res.status(404).json({ success: false, message: "Product not found" });
  }
  const reviews = store.getReviews()
    .filter(r => r.productId === product._id && r.status !== "rejected")
    .slice()
    .sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")));
  const ratingAverage = reviews.length ? reviews.reduce((sum, r) => sum + Number(r.rating || 0), 0) / reviews.length : 0;
  return res.json({ success: true, product: { ...product, reviews, ratingAverage, reviewCount: reviews.length } });
}

function addReview(req, res) {
  const product = store.getProducts().find(p => p.slug === req.params.slug || p._id === req.params.slug);
  if (!product) {
    return res.status(404).json({ success: false, message: "Product not found" });
  }
  const rating = Math.max(1, Math.min(5, Number(req.body.rating || 0)));
  const title = String(req.body.title || "").trim().slice(0, 120);
  const body = String(req.body.body || req.body.review || "").trim().slice(0, 1200);
  if (!rating || body.length < 10) {
    return res.status(400).json({ success: false, message: "Add a rating and a review of at least 10 characters." });
  }
  const review = {
    id: crypto.randomUUID(),
    productId: product._id,
    productSlug: product.slug,
    user: req.user.id,
    customerName: req.user.name || req.user.email || req.user.phone || "Customer",
    rating,
    title,
    body,
    media: (req.files || []).map(file => ({
      url: `/uploads/${file.filename}`,
      type: file.mimetype.startsWith("video/") ? "video" : "image",
      name: file.originalname || file.filename,
    })),
    status: "published",
    createdAt: new Date().toISOString(),
  };
  store.getReviews().unshift(review);
  store.saveReviews();
  return res.status(201).json({ success: true, review });
}

// ---------- Admin product endpoints ----------
function adminGetProducts(req, res) {
  const products = store.getProducts().slice().sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")));
  return res.json({ success: true, items: products, products, total: products.length });
}

function exportProducts(req, res) {
  const headers = ["name", "productNumber", "sku", "parentCategory", "childCategory", "category", "price", "mrp", "stock", "colors", "ageGroups", "sizeChartId", "images", "tags", "description", "isPublished"];
  const escapeCsv = (value) => {
    const text = Array.isArray(value) ? value.join(", ") : String(value ?? "");
    return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  };
  const rows = store.getProducts().map(p => headers.map(key => escapeCsv(p[key])).join(","));
  const csv = [headers.join(","), ...rows].join("\n");
  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", "attachment; filename=salty-pumpkin-products.csv");
  return res.send(csv);
}

function getProductBySku(req, res) {
  const wanted = decodeURIComponent(req.params.sku || "").trim().toLowerCase();
  const product = store.getProducts().find(p => 
    [p.productNumber, p.sku].some(v => String(v || "").trim().toLowerCase() === wanted)
  );
  if (!product) {
    return res.status(404).json({ success: false, message: "No product found with that exact SKU/product number." });
  }
  return res.json({ success: true, product });
}

function createProduct(req, res) {
  const products = store.getProducts();
  const product = normalizeProduct(req.body || {}, products);
  if (!product) {
    return res.status(400).json({ success: false, message: "Product name is required" });
  }
  const duplicate = duplicateProductIdentifier(products, product);
  if (duplicate) {
    return res.status(409).json({ success: false, message: `Product number or SKU already exists on "${duplicate.name}".` });
  }
  products.unshift(product);
  store.saveProducts();
  return res.status(201).json({ success: true, product, total: products.length });
}

function bulkCreateProducts(req, res) {
  const incoming = Array.isArray(req.body?.products) ? req.body.products : [];
  const result = importProducts(incoming, "bulk-json-csv");
  return res.status(result.status).json(result.payload);
}

function importProducts(incoming, source = "bulk") {
  if (incoming.length === 0) {
    return { ok: false, status: 400, payload: { success: false, message: "Provide a products array" } };
  }
  if (incoming.length > 1000) {
    return { ok: false, status: 413, payload: { success: false, message: "Bulk import limit is 1000 products per request" } };
  }
  const products = store.getProducts();
  const created = [];
  const skipped = [];
  const missingImages = [];
  const existingSkus = new Set(products.map(p => String(p.sku || "").toLowerCase()).filter(Boolean));
  const existingProductNumbers = new Set(products.map(p => String(p.productNumber || p.sku || "").toLowerCase()).filter(Boolean));
  incoming.forEach((item, index) => {
    const product = normalizeProduct(item, products.concat(created));
    if (!product) {
      skipped.push({ index, reason: "Missing name" });
      return;
    }
    const skuKey = String(product.sku || "").toLowerCase();
    const productNumberKey = String(product.productNumber || "").toLowerCase();
    if ((skuKey && existingSkus.has(skuKey)) || (productNumberKey && existingProductNumbers.has(productNumberKey))) {
      skipped.push({ index, sku: product.sku, productNumber: product.productNumber, name: product.name, reason: "Duplicate product number or SKU" });
      return;
    }
    existingSkus.add(skuKey);
    existingProductNumbers.add(productNumberKey);
    if (product.missingImageCodes?.length) {
      missingImages.push({ index, sku: product.sku, name: product.name, missingImageCodes: product.missingImageCodes });
    }
    created.push(product);
  });
  products.unshift(...created);
  store.saveProducts();
  const log = {
    id: `import_${Date.now()}_${crypto.randomBytes(3).toString("hex")}`,
    source,
    createdCount: created.length,
    skippedCount: skipped.length,
    missingImageCount: missingImages.reduce((sum, item) => sum + item.missingImageCodes.length, 0),
    skipped,
    missingImages,
    createdAt: new Date().toISOString(),
  };
  store.getImportLogs().unshift(log);
  store.saveImportLogs();
  return {
    ok: true,
    status: 201,
    payload: {
      success: true,
      created,
      skipped,
      missingImages,
      importLog: log,
      createdCount: created.length,
      skippedCount: skipped.length,
      total: products.length,
    },
  };
}

// Import via Excel file
const importUpload = require("multer")({
  storage: require("multer").memoryStorage(),
  limits: { fileSize: 20 * 1024 * 1024, files: 1 },
  fileFilter(req, file, cb) {
    cb(null, /\.(xlsx|xls|csv)$/i.test(file.originalname || ""));
  },
}).single("file");

function importProductsFromFile(req, res) {
  importUpload(req, res, function(err) {
    if (err) return res.status(400).json({ success: false, message: err.message });
    if (!req.file) return res.status(400).json({ success: false, message: "Upload an Excel or CSV file" });
    try {
      const XLSX = require("xlsx");
      const workbook = XLSX.read(req.file.buffer, { type: "buffer" });
      const sheet = workbook.Sheets[workbook.SheetNames[0]];
      const products = XLSX.utils.sheet_to_json(sheet, { defval: "" });
      const result = importProducts(products, req.file.originalname || "excel");
      return res.status(result.status).json(result.payload);
    } catch (err) {
      return res.status(400).json({ success: false, message: `Could not read import file: ${err.message}` });
    }
  });
}

function updateProduct(req, res) {
  const products = store.getProducts();
  const index = products.findIndex(p => p._id === req.params.id || p.id === req.params.id);
  if (index === -1) {
    return res.status(404).json({ success: false, message: "Product not found" });
  }
  const { _id, id, createdAt, ...patch } = req.body || {};
  const merged = { ...products[index], ...patch };
  const normalized = normalizeProduct(merged, products, products[index]._id);
  if (!normalized) {
    return res.status(400).json({ success: false, message: "Product name is required" });
  }
  const duplicate = duplicateProductIdentifier(products, normalized, products[index]._id);
  if (duplicate) {
    return res.status(409).json({ success: false, message: `Product number or SKU already exists on "${duplicate.name}".` });
  }
  products[index] = normalized;
  products[index].createdAt = createdAt || products[index].createdAt;
  store.saveProducts();
  return res.json({ success: true, product: products[index] });
}

function deleteProduct(req, res) {
  const products = store.getProducts();
  const index = products.findIndex(p => p._id === req.params.id || p.id === req.params.id);
  if (index !== -1) {
    products.splice(index, 1);
    store.saveProducts();
  }
  return res.json({ success: true, id: req.params.id });
}

const upload = require("multer")({
  storage: require("multer").diskStorage({
    destination(req, file, cb) {
      const uploadsDir = path.join(__dirname, "../../public/uploads");
      fs.mkdirSync(uploadsDir, { recursive: true });
      cb(null, uploadsDir);
    },
    filename(req, file, cb) {
      const ext = path.extname(file.originalname || "").toLowerCase() || ".jpg";
      const base = path.basename(file.originalname || "product", ext).replace(/[^a-z0-9_-]+/gi, "-").replace(/^-|-$/g, "").slice(0, 80) || "product";
      cb(null, `${base}-${Date.now()}-${crypto.randomBytes(4).toString("hex")}${ext}`);
    },
  }),
  limits: { fileSize: 8 * 1024 * 1024, files: 80 },
  fileFilter(req, file, cb) {
    cb(null, /^image\/(png|jpe?g|webp|gif)$/i.test(file.mimetype));
  },
}).array("images", 12);

function uploadImages(req, res) {
  upload(req, res, function(err) {
    if (err) return res.status(400).json({ success: false, message: err.message });
    const images = (req.files || []).map(file => `/uploads/${file.filename}`);
    return res.json({ success: true, images, files: images.map(url => ({ url })) });
  });
}

module.exports = {
  getProducts,
  getProductsByCategory,
  getProductBySlug,
  addReview,
  adminGetProducts,
  exportProducts,
  getProductBySku,
  createProduct,
  bulkCreateProducts,
  importProductsFromFile,
  updateProduct,
  deleteProduct,
  uploadImages,
};