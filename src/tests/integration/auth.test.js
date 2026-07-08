"use strict";

const request = require("supertest");
const app = require("../../index");
const store = require("../../../lib/store");

describe("Auth API Integration", () => {
  beforeAll(() => {
    // Clear test data
    store.replaceSettings({});
    store.saveUsers();
  });

  describe("POST /api/auth/register", () => {
    it("should register a new user", async () => {
      const email = `test-${Date.now()}@example.com`;
      const response = await request(app)
        .post("/api/auth/register")
        .send({
          email,
          password: "password123",
          name: "Test User",
        });

      expect(response.status).toBe(201);
      expect(response.body.success).toBe(true);
      expect(response.body.user).toHaveProperty("email", email);
      expect(response.body).toHaveProperty("token");
    });

    it("should reject registration with invalid email", async () => {
      const response = await request(app)
        .post("/api/auth/register")
        .send({
          email: "invalid-email",
          password: "password123",
        });

      expect(response.status).toBe(400);
      expect(response.body.success).toBe(false);
      expect(response.body.message).toMatch(/valid email/i);
    });
  });

  describe("POST /api/auth/email-login", () => {
    it("should login with valid credentials", async () => {
      // Register a user first
      const email = `test-${Date.now()}@example.com`;
      await request(app)
        .post("/api/auth/register")
        .send({
          email,
          password: "password123",
          name: "Test User",
        });

      const response = await request(app)
        .post("/api/auth/email-login")
        .send({
          email,
          password: "password123",
        });

      expect(response.status).toBe(200);
      expect(response.body.success).toBe(true);
      expect(response.body.user).toHaveProperty("email", email);
      expect(response.body).toHaveProperty("token");
    });

    it("should reject with wrong password", async () => {
      const email = `test-${Date.now()}@example.com`;
      await request(app)
        .post("/api/auth/register")
        .send({
          email,
          password: "password123",
          name: "Test User",
        });

      const response = await request(app)
        .post("/api/auth/email-login")
        .send({
          email,
          password: "wrongpassword",
        });

      expect(response.status).toBe(401);
      expect(response.body.success).toBe(false);
      expect(response.body.message).toMatch(/invalid/i);
    });
  });

  // Add OTP tests (mocking SMS/Email services) or skip if external dependencies
});