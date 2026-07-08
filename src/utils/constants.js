"use strict";

/**
 * Age groups used for product variants and filters.
 * These are consistent across the store.
 */
const AGE_GROUPS = [
  "18-24M",
  "2-3Y",
  "3-4Y",
  "4-5Y",
  "5-6Y",
  "6-7Y",
  "7-8Y",
  "8-9Y",
  "9-10Y",
  "10-11Y",
  "11-12Y",
  "12-13Y",
  "13-14Y",
  "14-15Y",
  "15-16Y",
];

/**
 * Category tree mapping parent categories to child sub‑categories.
 * Used for product categorisation and filtering.
 */
const CATEGORY_TREE = {
  Boys: ["T-Shirts", "Shirts", "Shorts", "Jeans", "Ethnic Wear", "Jackets", "Co-Ords"],
  Girls: ["Dresses", "Tops", "Skirts", "Shorts", "Ethnic Wear", "Jumpsuits", "Co-Ords"],
};

module.exports = {
  AGE_GROUPS,
  CATEGORY_TREE,
};