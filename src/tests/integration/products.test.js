const request = require('supertest');
const express = require('express');
const productRoutes = require('../../routes/productRoutes');
const store = require('../../../lib/store');

jest.mock('../../../lib/store', () => ({
  getProducts: jest.fn().mockReturnValue([]),
  getReviews: jest.fn().mockReturnValue([]),
  saveReviews: jest.fn(),
}));

const app = express();
app.use(express.json());
app.use('/api/products', productRoutes);

describe('Product API Integration', () => {
  const mockProducts = [
    { _id: 'p1', name: 'Product 1', slug: 'product-1', price: 100, isPublished: true, createdAt: new Date().toISOString() },
    { _id: 'p2', name: 'Product 2', slug: 'product-2', price: 200, isPublished: false },
  ];

  beforeEach(() => {
    store.getProducts.mockReturnValue(mockProducts);
    store.getReviews.mockReturnValue([]);
  });

  test('GET /api/products should return published products', async () => {
    const res = await request(app).get('/api/products');
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.products).toHaveLength(1); // only published
    expect(res.body.products[0]._id).toBe('p1');
  });

  test('GET /api/products should filter by category', async () => {
    const products = [{ _id: 'p3', name: 'Girls Dress', slug: 'girls-dress', category: 'Dresses', isPublished: true }];
    store.getProducts.mockReturnValue(products);
    const res = await request(app).get('/api/products?category=Dresses');
    expect(res.body.products).toHaveLength(1);
    expect(res.body.products[0]._id).toBe('p3');
  });

  test('GET /api/products/:slug should return product with reviews', async () => {
    const product = { _id: 'p1', name: 'Test', slug: 'test', isPublished: true };
    store.getProducts.mockReturnValue([product]);
    store.getReviews.mockReturnValue([
      { productId: 'p1', rating: 5, status: 'published', createdAt: '2026-01-01' },
    ]);
    const res = await request(app).get('/api/products/test');
    expect(res.status).toBe(200);
    expect(res.body.product._id).toBe('p1');
    expect(res.body.product.reviews).toHaveLength(1);
    expect(res.body.product.ratingAverage).toBe(5);
  });

  test('GET /api/products/:slug should return 404 if not found', async () => {
    store.getProducts.mockReturnValue([]);
    const res = await request(app).get('/api/products/unknown');
    expect(res.status).toBe(404);
    expect(res.body.success).toBe(false);
  });

  // Tests for reviews require authentication; we'll skip for now.
});