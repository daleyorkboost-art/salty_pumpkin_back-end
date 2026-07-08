"use strict";

const Joi = require("joi");

// Product variant schema
const variantSchema = Joi.object({
  ageGroup: Joi.string().optional(),
  size: Joi.string().optional(),
  color: Joi.string().optional(),
  colour: Joi.string().optional(),
  stock: Joi.number().integer().min(0).default(0),
  sku: Joi.string().optional(),
  priceOverride: Joi.number().min(0).optional(),
});

// Product creation/update schema
const productSchema = Joi.object({
  name: Joi.string().min(1).required(),
  slug: Joi.string().optional(),
  price: Joi.number().min(0).required(),
  mrp: Joi.number().min(0).optional(),
  stock: Joi.number().integer().min(0).optional(),
  description: Joi.string().optional(),
  images: Joi.alternatives().try(
    Joi.array().items(Joi.string()),
    Joi.string()
  ).optional(),
  imageCodes: Joi.alternatives().try(
    Joi.array().items(Joi.string()),
    Joi.string()
  ).optional(),
  modelImageCode: Joi.string().optional(),
  colorImages: Joi.object().pattern(
    Joi.string(),
    Joi.alternatives().try(Joi.array().items(Joi.string()), Joi.string())
  ).optional(),
  variants: Joi.array().items(variantSchema).optional(),
  colors: Joi.alternatives().try(Joi.array().items(Joi.string()), Joi.string()).optional(),
  colours: Joi.alternatives().try(Joi.array().items(Joi.string()), Joi.string()).optional(),
  ageGroups: Joi.alternatives().try(Joi.array().items(Joi.string()), Joi.string()).optional(),
  tags: Joi.alternatives().try(Joi.array().items(Joi.string()), Joi.string()).optional(),
  category: Joi.string().optional(),
  parentCategory: Joi.string().valid("Boys", "Girls").optional(),
  childCategory: Joi.string().optional(),
  isPublished: Joi.boolean().default(true),
  productNumber: Joi.string().optional(),
  sku: Joi.string().optional(),
  sizeChartId: Joi.string().optional(),
  newArrival: Joi.boolean().optional(),
  weightGrams: Joi.number().integer().min(0).optional(),
}).unknown(true); // Allow extra fields for flexibility

// Query parameters for listing products
const productQuery = Joi.object({
  category: Joi.string().optional(),
  search: Joi.string().optional(),
  page: Joi.number().integer().min(1).optional(),
  limit: Joi.number().integer().min(1).max(100).optional(),
});

// Slug parameter
const slugParam = Joi.object({
  slug: Joi.string().required(),
});

// Review creation schema
const reviewSchema = Joi.object({
  rating: Joi.number().integer().min(1).max(5).required(),
  title: Joi.string().max(120).optional(),
  body: Joi.string().min(10).max(1200).required(),
});

// Bulk import schema (array of products)
const bulkImportSchema = Joi.object({
  products: Joi.array().items(productSchema).min(1).max(1000).required(),
});

// SKU lookup param
const skuParam = Joi.object({
  sku: Joi.string().required(),
});

module.exports = {
  productSchema,
  productQuery,
  slugParam,
  reviewSchema,
  bulkImportSchema,
  skuParam,
  variantSchema,
};