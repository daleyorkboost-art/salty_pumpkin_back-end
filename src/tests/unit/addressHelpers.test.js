const {
  normalizeShippingAddress,
  validateShippingAddress,
  normalizeSavedAddresses,
  normalizeImages,
} = require('../../utils/addressHelpers');

describe('Address Helpers', () => {
  describe('normalizeShippingAddress', () => {
    test('should extract and trim fields', () => {
      const input = {
        name: '  John Doe  ',
        phone: '9876543210',
        line1: '123 Main St  ',
        city: 'Mumbai ',
        state: 'Maharashtra',
        pincode: '400001',
        country: 'India',
      };
      const result = normalizeShippingAddress(input);
      expect(result).toEqual({
        name: 'John Doe',
        phone: '9876543210',
        line1: '123 Main St',
        city: 'Mumbai',
        district: '',
        state: 'Maharashtra',
        pincode: '400001',
        country: 'India',
      });
    });

    test('should handle phone with extra digits and country code', () => {
      const input = { phone: '+919876543210', name: 'A', line1: 'x', city: 'y', state: 'z', pincode: '123456' };
      const result = normalizeShippingAddress(input);
      expect(result.phone).toBe('9876543210');
    });

    test('should fallback to "India" for country', () => {
      const input = { name: 'A', line1: 'x', city: 'y', state: 'z', pincode: '123456' };
      const result = normalizeShippingAddress(input);
      expect(result.country).toBe('India');
    });
  });

  describe('validateShippingAddress', () => {
    const valid = { name: 'John', phone: '9876543210', line1: 'Street', city: 'Mumbai', state: 'MH', pincode: '400001' };

    test('should return empty string for valid address', () => {
      expect(validateShippingAddress(valid)).toBe('');
    });

    test('should return error if name missing', () => {
      expect(validateShippingAddress({ ...valid, name: '' })).toMatch(/name/i);
    });

    test('should return error if phone not 10 digits', () => {
      expect(validateShippingAddress({ ...valid, phone: '12345' })).toMatch(/mobile/i);
    });

    test('should return error if pincode not 6 digits', () => {
      expect(validateShippingAddress({ ...valid, pincode: '1234' })).toMatch(/PIN/i);
    });
  });

  describe('normalizeSavedAddresses', () => {
    test('should assign default to first if none set', () => {
      const addresses = [
        { id: '1', name: 'A', phone: '1111111111', line1: 'a', city: 'c', state: 's', pincode: '111111' },
        { id: '2', name: 'B', phone: '2222222222', line1: 'b', city: 'd', state: 't', pincode: '222222' },
      ];
      const result = normalizeSavedAddresses(addresses);
      expect(result[0].isDefault).toBe(true);
      expect(result[1].isDefault).toBe(false);
    });

    test('should keep existing default if present', () => {
      const addresses = [
        { id: '1', name: 'A', phone: '1111111111', line1: 'a', city: 'c', state: 's', pincode: '111111', isDefault: false },
        { id: '2', name: 'B', phone: '2222222222', line1: 'b', city: 'd', state: 't', pincode: '222222', isDefault: true },
      ];
      const result = normalizeSavedAddresses(addresses);
      // Default is moved to front after sorting
      expect(result[0].isDefault).toBe(true);
      expect(result[1].isDefault).toBe(false);
    });

    test('should generate ids for missing ones', () => {
      const addresses = [{ name: 'A', phone: '1111111111', line1: 'a', city: 'c', state: 's', pincode: '111111' }];
      const result = normalizeSavedAddresses(addresses);
      expect(result[0].id).toBeDefined();
    });
  });

  describe('normalizeImages', () => {
    test('should convert comma-separated string to array', () => {
      const result = normalizeImages('img1.jpg, img2.png, img3.gif');
      expect(result).toEqual(['img1.jpg', 'img2.png', 'img3.gif']);
    });

    test('should return array as-is', () => {
      const input = ['a.jpg', 'b.jpg'];
      expect(normalizeImages(input)).toEqual(input);
    });

    test('should handle null/undefined', () => {
      expect(normalizeImages(null)).toEqual([]);
      expect(normalizeImages(undefined)).toEqual([]);
    });
  });
});