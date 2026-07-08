"use strict";

const { cert, getApps, initializeApp } = require("firebase-admin/app");
const { getAuth: adminGetAuth } = require("firebase-admin/auth");
const config = require("./index");

let adminApp = null;

function getAdminApp() {
  if (adminApp) return adminApp;
  const serviceAccount = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
  const projectId = process.env.GOOGLE_CLOUD_PROJECT || process.env.FIREBASE_PROJECT_ID || "salty-pumpkin";
  let credential;
  try {
    if (serviceAccount) {
      credential = cert(JSON.parse(serviceAccount));
    }
  } catch {
    console.warn("[firebase] Invalid FIREBASE_SERVICE_ACCOUNT_JSON, falling back to default credentials");
  }
  if (getApps().length) {
    adminApp = getApps()[0];
  } else {
    adminApp = initializeApp({ credential, projectId });
  }
  return adminApp;
}

function getAuth() {
  return adminGetAuth(getAdminApp());
}

module.exports = {
  getAdminApp,
  getAuth,
};