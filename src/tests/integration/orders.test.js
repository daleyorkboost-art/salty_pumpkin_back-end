"use strict";

const request = require("supertest");
const app = require("../../index");
const store = require("../../../lib/store");

// Helper to get a valid auth token (register or login)
async function getAuthToken() {
  // Try login first
  let loginRes = await request(app)
    .post("/api/auth/email-login")
    .send({ email: "test@example.com", password: "password123" });
  if (loginRes.status === 200 && loginRes.body.token) {
    return {
      token: loginRes.body.token,
      userId: loginRes.body.user.id,
    };
  }

  // Register a new user with unique email
  const email = `test-${Date.now()}@example.com`;
  const registerRes = await request(app)
    .post("/api/auth/register")
    .send({
      email,
      password: "password123",
      name: "Test User",
    });

  if (registerRes.status !== 201 || !registerRes.body.user) {
    throw new Error(`Registration failed: ${JSON.stringify(registerRes.body)}`);
  }

  return {
    token: registerRes.body.token,
    userId: registerRes.body.user.id,
  };
}

describe("Order API Integration", () => {
  let authToken, userId;

  beforeAll(async () => {
    // Ensure product SP-001 exists and has stock
    const products = store.getProducts();
    let product = products.find(p => p._id === "SP-001");
    if (!product) {
      // Insert if not found
      products.push({
        _id: "SP-001",
        name: "Test Product",
        slug: "test-product",
        price: 1000,
        mrp: 1500,
        stock: 10,
        images: [],
        category: "Test",
        variants: [],
        tags: [],
        isPublished: true,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      });
    } else {
      // Ensure stock > 0
      product.stock = 10;
      // Also ensure variants have stock if any
      if (product.variants && product.variants.length) {
        product.variants.forEach(v => v.stock = 10);
      }
    }
    store.saveProducts();

    const result = await getAuthToken();
    authToken = result.token;
    userId = result.userId;
  });

  describe("POST /api/orders/quote", () => {
    it("should return pricing for a valid order", async () => {
      const response = await request(app)
        .post("/api/orders/quote")
        .set("Authorization", `Bearer ${authToken}`)
        .send({
          items: [{ _id: "SP-001", qty: 1 }],
          shippingAddress: {
            name: "Test User",
            phone: "9876543210",
            line1: "123 Test Street",
            city: "Mumbai",
            state: "Maharashtra",
            pincode: "400001",
          },
          paymentMethod: "cod",
        });

      if (response.status !== 200) {
        console.error("Quote error response:", response.body);
      }
      expect(response.status).toBe(200);
      expect(response.body.success).toBe(true);
      expect(response.body).toHaveProperty("subtotal");
      expect(response.body).toHaveProperty("total");
    });
  });

  describe("POST /api/orders", () => {
    it("should create a COD order", async () => {
      const response = await request(app)
        .post("/api/orders")
        .set("Authorization", `Bearer ${authToken}`)
        .send({
          items: [{ _id: "SP-001", qty: 1 }],
          shippingAddress: {
            name: "Test User",
            phone: "9876543210",
            line1: "123 Test Street",
            city: "Mumbai",
            state: "Maharashtra",
            pincode: "400001",
          },
          paymentMethod: "cod",
        });

      if (response.status !== 201) {
        console.error("Order creation error response:", response.body);
      }
      expect(response.status).toBe(201);
      expect(response.body.success).toBe(true);
      expect(response.body.order).toHaveProperty("orderNumber");
      expect(response.body.order.paymentMethod).toBe("cod");
    });
  });

  describe("GET /api/orders/track", () => {
    it("should find order by lookup and contact", async () => {
      // First create an order
      const createRes = await request(app)
        .post("/api/orders")
        .set("Authorization", `Bearer ${authToken}`)
        .send({
          items: [{ _id: "SP-001", qty: 1 }],
          shippingAddress: {
            name: "Test User",
            phone: "9876543210",
            line1: "123 Test Street",
            city: "Mumbai",
            state: "Maharashtra",
            pincode: "400001",
          },
          paymentMethod: "cod",
        });

      if (createRes.status !== 201) {
        console.error("Order creation for track error:", createRes.body);
      }
      expect(createRes.status).toBe(201);
      const orderNumber = createRes.body.order.orderNumber;

      // Now track the order
      const trackRes = await request(app)
        .get("/api/orders/track")
        .query({
          lookup: orderNumber,
          contact: "test@example.com", // the registered email
        });

      expect(trackRes.status).toBe(200);
      expect(trackRes.body.success).toBe(true);
      expect(trackRes.body.order).toHaveProperty("orderNumber", orderNumber);
    });
  });
});