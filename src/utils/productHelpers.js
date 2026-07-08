"use strict";

const crypto = require("crypto");
const path = require("path");
const fs = require("fs");
const { CATEGORY_TREE, AGE_GROUPS } = require("./constants");
const { normalizeImages } = require("./addressHelpers");

// ----- Helper functions for image handling -----

function uploadedMedia() {
  const uploadsDir = path.join(__dirname, "../../public/uploads");
  try {
    fs.mkdirSync(uploadsDir, { recursive: true });
    return fs
      .readdirSync(uploadsDir)
      .filter(file => /\.(png|jpe?g|webp|gif)$/i.test(file))
      .map(file => {
        const base = path.basename(file, path.extname(file));
        const code = base.split(/[-_\s.]+/).find(part => /\d/.test(part)) || base;
        return { filename: file, code, url: `/uploads/${file}` };
      });
  } catch {
    return [];
  }
}

function resolveImageCode(code, media = uploadedMedia()) {
  const wanted = String(code || "").trim();
  if (!wanted) return "";
  const normalized = wanted.toLowerCase().replace(/\.[a-z0-9]+$/i, "");
  const match = media.find(item => {
    const filename = item.filename.toLowerCase();
    const base = path.basename(item.filename, path.extname(item.filename)).toLowerCase();
    return (
      item.code.toLowerCase() === normalized ||
      base === normalized ||
      base.startsWith(`${normalized}-`) ||
      base.startsWith(`${normalized}_`) ||
      filename.includes(normalized)
    );
  });
  return match?.url || "";
}

function imagePriorityScore(image, modelReference = "") {
  const text = `${image} ${modelReference}`.toLowerCase();
  if (modelReference && image.toLowerCase().includes(String(modelReference).toLowerCase())) return -30;
  if (/(model|child|kid|wear|worn|front|look)/i.test(text)) return -20;
  if (/(flat|back|detail|close|fabric|tag)/i.test(text)) return 10;
  return 0;
}

function uniqueValues(values) {
  return [...new Set(values.map(String).map(s => s.trim()).filter(Boolean))];
}

function pickField(input, names) {
  for (const name of names) {
    if (input[name] !== undefined && input[name] !== null && input[name] !== "") return input[name];
    const match = Object.keys(input).find(key => key.toLowerCase().replace(/[^a-z0-9]/g, "") === name.toLowerCase().replace(/[^a-z0-9]/g, ""));
    if (match && input[match] !== undefined && input[match] !== null && input[match] !== "") return input[match];
  }
  return "";
}

function parseList(value) {
  if (Array.isArray(value)) return value.map(String).map(s => s.trim()).filter(Boolean);
  if (value === null || value === undefined) return [];
  return String(value)
    .split(/[,\n|]+/)
    .map(s => s.trim())
    .filter(Boolean);
}

function resolveProductImages(input) {
  const media = uploadedMedia();
  const imageCodes = parseList(pickField(input, ["imageCodes", "imageCode", "imagesCode", "image code", "image codes"]));
  const modelImageCode = String(pickField(input, ["modelImageCode", "featuredImageCode", "primaryImageCode", "model image code", "featured image code"]) || "").trim();
  const directImages = normalizeImages(input.images || input.imageUrls || input.imageURL || input.image);
  const missingImageCodes = [];
  const mapped = imageCodes.map(code => {
    const url = resolveImageCode(code, media);
    if (!url) missingImageCodes.push(code);
    return url;
  }).filter(Boolean);
  const modelUrl = modelImageCode ? resolveImageCode(modelImageCode, media) : "";
  if (modelImageCode && !modelUrl) missingImageCodes.push(modelImageCode);
  const images = uniqueValues([modelUrl, ...mapped, ...directImages])
    .sort((a, b) => imagePriorityScore(a, modelImageCode) - imagePriorityScore(b, modelImageCode));
  return { images, imageCodes, modelImageCode, missingImageCodes: uniqueValues(missingImageCodes) };
}

function normalizeColorImages(input, defaultImages) {
  let raw = input.colorImages || input.colorWiseImages || input.galleryByColor || {};
  if (typeof raw === "string" && raw.trim().startsWith("{")) {
    try { raw = JSON.parse(raw); } catch { raw = {}; }
  }
  const media = uploadedMedia();
  const result = {};
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    Object.entries(raw).forEach(([color, value]) => {
      const codesOrUrls = parseList(value);
      const missing = [];
      const resolved = codesOrUrls.map(item => {
        if (/^(https?:)?\/\//i.test(item) || item.startsWith("/uploads/")) return item;
        const url = resolveImageCode(item, media);
        if (!url) missing.push(item);
        return url;
      }).filter(Boolean);
      result[color] = uniqueValues(resolved.length ? resolved : defaultImages).sort((a, b) => imagePriorityScore(a) - imagePriorityScore(b));
    });
  }
  Object.keys(input).forEach(key => {
    const match = key.match(/^(.+?)\s*(?:images|image codes|gallery)$/i);
    if (!match) return;
    const color = match[1].trim();
    if (!color || /^(product|image|model|featured|primary)$/i.test(color)) return;
    const resolved = parseList(input[key]).map(item => resolveImageCode(item, media) || item).filter(Boolean);
    if (resolved.length) result[color] = uniqueValues(resolved).sort((a, b) => imagePriorityScore(a) - imagePriorityScore(b));
  });
  return result;
}

function normalizeVariants(input, sku, price) {
  const incoming = Array.isArray(input.variants) ? input.variants : [];
  const colors = uniqueValues([
    ...parseList(input.colors || input.colours || input.color || input.colour),
    ...incoming.map(v => v.color || v.colour).filter(Boolean),
  ]);
  const ageGroups = uniqueValues([
    ...parseList(input.ageGroups || input.sizes || input.size || input.ageGroup),
    ...incoming.map(v => v.ageGroup || v.size).filter(Boolean),
  ]).filter(item => AGE_GROUPS.includes(item));
  const finalColors = colors.length ? colors : uniqueValues(incoming.map(v => v.color || v.colour).filter(Boolean));
  const finalAgeGroups = ageGroups.length ? ageGroups : uniqueValues(incoming.map(v => v.ageGroup || v.size).filter(Boolean)).filter(Boolean);
  const sourceStock = Number(input.stock || 0);

  const generated = [];
  if (finalColors.length && finalAgeGroups.length) {
    finalColors.forEach(color => {
      finalAgeGroups.forEach(ageGroup => {
        const existing = incoming.find(v =>
          String(v.color || v.colour || "").toLowerCase() === color.toLowerCase() &&
          String(v.ageGroup || v.size || "").toLowerCase() === ageGroup.toLowerCase()
        );
        generated.push({
          ageGroup,
          size: ageGroup,
          color,
          colour: color,
          stock: Number(existing?.stock ?? sourceStock),
          sku: String(existing?.sku || `${sku}_${ageGroup}`).trim(),
          priceOverride: existing?.priceOverride !== undefined && existing?.priceOverride !== "" ? Number(existing.priceOverride) : undefined,
        });
      });
    });
  } else {
    incoming.forEach((variant, index) => {
      const ageGroup = variant.ageGroup || variant.size || "";
      const color = variant.color || variant.colour || "";
      generated.push({
        ...variant,
        ageGroup,
        size: ageGroup,
        color,
        colour: color,
        stock: Number(variant.stock || 0),
        sku: String(variant.sku || `${sku}_${ageGroup || index + 1}`).trim(),
        priceOverride: variant.priceOverride !== undefined && variant.priceOverride !== "" ? Number(variant.priceOverride) : undefined,
      });
    });
  }
  const seen = new Set();
  const variants = generated.filter(variant => {
    const key = `${variant.color}|${variant.ageGroup}|${variant.sku}`.toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return variant.ageGroup || variant.color || variant.sku;
  });
  return {
    variants,
    colors: uniqueValues([...finalColors, ...variants.map(v => v.color).filter(Boolean)]),
    ageGroups: uniqueValues([...finalAgeGroups, ...variants.map(v => v.ageGroup).filter(Boolean)]),
    stock: variants.length ? variants.reduce((sum, v) => sum + Number(v.stock || 0), 0) : Number(input.stock || 0),
  };
}

function normalizeCategory(input) {
  const rawParent = String(pickField(input, ["parentCategory", "parent category", "gender", "department"]) || "").trim();
  const rawChild = String(pickField(input, ["childCategory", "child category", "subcategory", "sub category", "category"]) || "").trim();
  const legacyCategory = String(input.category || "").trim();
  let parentCategory = Object.keys(CATEGORY_TREE).find(item => item.toLowerCase() === rawParent.toLowerCase()) || "";
  let childCategory = rawChild;

  if (!parentCategory) {
    parentCategory = Object.keys(CATEGORY_TREE).find(parent =>
      [rawChild, legacyCategory, ...(input.tags || [])].join(" ").toLowerCase().includes(parent.toLowerCase())
    ) || "";
  }
  if (!parentCategory) parentCategory = /boy/i.test(legacyCategory) ? "Boys" : /girl/i.test(legacyCategory) ? "Girls" : "Girls";

  const allowed = CATEGORY_TREE[parentCategory] || [];
  const matchedChild = allowed.find(item => item.toLowerCase() === childCategory.toLowerCase());
  if (matchedChild) childCategory = matchedChild;
  if (!childCategory || !allowed.includes(childCategory)) {
    childCategory = allowed.find(item => item.toLowerCase() === legacyCategory.toLowerCase()) || allowed[0] || "Kidswear";
  }
  return { parentCategory, childCategory, category: childCategory };
}

function slugify(value) {
  return String(value || "product")
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}

function uniqueSlug(name, products, currentId) {
  const base = slugify(name);
  const taken = new Set(
    products
      .filter(p => p._id !== currentId && p.id !== currentId)
      .map(p => p.slug)
  );
  if (!taken.has(base)) return base;
  let suffix = 2;
  while (taken.has(`${base}-${suffix}`)) suffix += 1;
  return `${base}-${suffix}`;
}

/**
 * Normalises a product object from raw input.
 * Handles categories, variants, images, slugs, and duplicate detection.
 */
function normalizeProduct(input, products, currentId) {
  const name = String(input.name || "").trim();
  if (!name) return null;
  const now = new Date().toISOString();
  const id = currentId || `PRD-${Date.now()}-${crypto.randomBytes(3).toString("hex")}`;
  const price = Number(input.price || 0);
  const sku = String(input.sku || pickField(input, ["productCode", "styleCode", "code"]) || id).trim();
  const productNumber = String(
    input.productNumber ||
    pickField(input, ["product number", "productNumber", "productNo", "product code"]) ||
    sku
  ).trim();
  const tags = Array.isArray(input.tags) ? input.tags : parseList(input.tags);
  const category = normalizeCategory({ ...input, tags });
  const imageInfo = resolveProductImages(input);
  const variantInfo = normalizeVariants(input, sku, price);
  const colorImages = normalizeColorImages(input, imageInfo.images);
  return {
    ...input,
    _id: id,
    name,
    slug: uniqueSlug(input.slug || name, products, id),
    sku,
    productNumber,
    ...category,
    price,
    mrp: Number(input.mrp || price),
    stock: variantInfo.stock,
    images: imageInfo.images,
    imageCodes: imageInfo.imageCodes,
    modelImageCode: imageInfo.modelImageCode,
    missingImageCodes: imageInfo.missingImageCodes,
    colorImages,
    colors: variantInfo.colors,
    ageGroups: variantInfo.ageGroups,
    variants: variantInfo.variants,
    tags,
    isPublished: input.isPublished !== undefined ? String(input.isPublished).toLowerCase() !== "false" : true,
    updatedAt: now,
    createdAt: input.createdAt || now,
    importWarnings: imageInfo.missingImageCodes.length ? [`Missing image codes: ${imageInfo.missingImageCodes.join(", ")}`] : [],
  };
}

/**
 * Checks if a product already exists with the same productNumber or SKU.
 */
function duplicateProductIdentifier(products, product, currentId = "") {
  const productNumber = String(product.productNumber || "").trim().toLowerCase();
  const sku = String(product.sku || "").trim().toLowerCase();
  return products.find(item => {
    if (item._id === currentId || item.id === currentId) return false;
    const existingNumber = String(item.productNumber || item.sku || "").trim().toLowerCase();
    const existingSku = String(item.sku || "").trim().toLowerCase();
    return (productNumber && existingNumber === productNumber) || (sku && existingSku === sku);
  });
}

/**
 * Determines if a product is a new arrival based on tags or creation date.
 */
function isNewArrivalProduct(product) {
  if (product.newArrival === true || product.isNew === true) return true;
  if ((product.tags || []).some(tag => /new\s*arrival/i.test(String(tag)))) return true;
  const createdAt = Date.parse(product.createdAt || "");
  return Number.isFinite(createdAt) && Date.now() - createdAt <= 120 * 24 * 60 * 60 * 1000;
}

/**
 * Checks if a product matches a given category string (including "new arrivals").
 */
function matchesProductCategory(product, category) {
  const wanted = String(category || "").trim().toLowerCase();
  if (!wanted || wanted === "all") return true;
  if (wanted === "new arrivals" || wanted === "new-arrivals") return isNewArrivalProduct(product);
  return [product.category, product.parentCategory, product.childCategory]
    .some(value => String(value || "").trim().toLowerCase() === wanted);
}

module.exports = {
  normalizeProduct,
  duplicateProductIdentifier,
  isNewArrivalProduct,
  matchesProductCategory,
  slugify,
  uniqueSlug,
  parseList,
  pickField,
  normalizeColorImages,
  resolveProductImages,
  uploadedMedia,
};