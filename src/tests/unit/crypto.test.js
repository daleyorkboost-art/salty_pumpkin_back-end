const config = require('../../config');

// Mock config before anything else
jest.mock('../../config', () => ({
  get: jest.fn((key) => {
    if (key === 'JWT_SECRET') return 'test-secret';
    if (key === 'JWT_EXPIRES_IN') return '7d';
    return undefined;
  }),
}));

const {
  hashPassword,
  verifyPassword,
  createToken,
  otpHash,
  randomOtp,
  sha256,
} = require('../../utils/crypto');

describe('Crypto Utilities', () => {
  test('hashPassword should return a string starting with "scrypt:"', () => {
    const password = 'mySecurePassword123';
    const hashed = hashPassword(password);
    expect(hashed).toMatch(/^scrypt:/);
  });

  test('verifyPassword should return true for correct password', () => {
    const password = 'test123';
    const hashed = hashPassword(password);
    expect(verifyPassword(password, hashed)).toBe(true);
  });

  test('verifyPassword should return false for incorrect password', () => {
    const password = 'correct';
    const hashed = hashPassword(password);
    expect(verifyPassword('wrong', hashed)).toBe(false);
  });

  test('verifyPassword should return false for malformed hash', () => {
    expect(verifyPassword('pass', 'not-scrypt')).toBe(false);
  });

  test('createToken should return a JWT string', () => {
    const user = { id: '123', email: 'test@example.com' };
    const token = createToken(user);
    expect(typeof token).toBe('string');
    expect(token.split('.')).toHaveLength(3);
  });

  test('otpHash should return a consistent hash for same inputs', () => {
    const target = 'test@example.com';
    const otp = '123456';
    const hash1 = otpHash(target, otp);
    const hash2 = otpHash(target, otp);
    expect(hash1).toBe(hash2);
    expect(hash1).toHaveLength(64);
  });

  test('randomOtp should return a 6-digit string', () => {
    const otp = randomOtp();
    expect(otp).toMatch(/^\d{6}$/);
  });

  test('sha256 should return undefined for falsy input', () => {
    expect(sha256(null)).toBeUndefined();
    expect(sha256(undefined)).toBeUndefined();
  });

  test('sha256 should return a 64-char hex string for email', () => {
    const result = sha256('test@example.com');
    expect(result).toMatch(/^[a-f0-9]{64}$/);
  });
});