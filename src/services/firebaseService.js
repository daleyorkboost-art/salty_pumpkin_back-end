"use strict";

const jwt = require("jsonwebtoken");
const { getAuth } = require("../config/firebase");
const logger = require("../utils/logger");

// Cache for Firebase public certificates
let certCache = { expiresAt: 0, certs: {} };

/**
 * Retrieves the public certificate for a given key ID from Google's endpoint.
 * Caches certificates with respect to Cache-Control max-age.
 *
 * @param {string} kid - Key ID from the JWT header.
 * @returns {string} PEM certificate.
 * @throws {Error} If the certificate cannot be fetched.
 */
async function getPublicCert(kid) {
  const now = Date.now();
  if (certCache.expiresAt > now && certCache.certs[kid]) {
    return certCache.certs[kid];
  }

  const response = await fetch(
    "https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com",
    { signal: AbortSignal.timeout(10000) }
  );
  if (!response.ok) {
    throw new Error(`Could not load Firebase public certificates: ${response.status}`);
  }

  const cacheControl = response.headers.get("cache-control") || "";
  const maxAge = Number(cacheControl.match(/max-age=(\d+)/)?.[1] || 3600);
  const certs = await response.json();

  certCache = {
    certs,
    expiresAt: now + maxAge * 1000,
  };

  const cert = certCache.certs[kid];
  if (!cert) {
    throw new Error("Firebase token signing certificate not found for the given KID");
  }
  return cert;
}

/**
 * Verifies a Firebase ID token.
 * First attempts verification using the Firebase Admin SDK.
 * If that fails, falls back to manual JWT verification using public certificates.
 *
 * @param {string} idToken - The Firebase ID token.
 * @returns {Object} Decoded token payload.
 * @throws {Error} If the token is invalid.
 */
async function verifyIdToken(idToken) {
  try {
    // Try Admin SDK first (requires service account)
    const decoded = await getAuth().verifyIdToken(idToken);
    return decoded;
  } catch (adminError) {
    logger.debug(`Firebase Admin SDK verification failed, falling back to public cert: ${adminError.message}`);

    // Fallback: manual verification with public certificates
    const decodedHeader = jwt.decode(idToken, { complete: true });
    const kid = decodedHeader?.header?.kid;
    if (!kid) {
      throw new Error("ID token does not contain a 'kid' header");
    }

    const projectId = process.env.GOOGLE_CLOUD_PROJECT || process.env.FIREBASE_PROJECT_ID || "salty-pumpkin";
    const cert = await getPublicCert(kid);

    const decoded = jwt.verify(idToken, cert, {
      algorithms: ["RS256"],
      audience: projectId,
      issuer: `https://securetoken.google.com/${projectId}`,
    });
    return decoded;
  }
}

module.exports = {
  verifyIdToken,
};