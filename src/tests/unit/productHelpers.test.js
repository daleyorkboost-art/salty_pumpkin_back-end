const {
  slugify,
  uniqueSlug,
  parseList,
  pickField,
  isNewArrivalProduct,
  matchesProductCategory,
} = require('../../utils/productHelpers');

describe('Product Helpers', () => {
  describe('slugify', () => {
    test('should convert string to lowercase and replace spaces with hyphens', () => {
      expect(slugify('Product Name')).toBe('product-name');
    });

    test('should remove special characters', () => {
      expect(slugify('Product!@# Name')).toBe('product-name');
    });

    test('should trim leading/trailing hyphens', () => {
      expect(slugify(' - Product - ')).toBe('product');
    });
  });

  describe('uniqueSlug', () => {
    const products = [
      { _id: '1', slug: 'product' },
      { _id: '2', slug: 'product-2' },
    ];

    test('should return base slug if not taken', () => {
      expect(uniqueSlug('New Product', products, '3')).toBe('new-product');
    });

    test('should append number if taken', () => {
      expect(uniqueSlug('Product', products, '3')).toBe('product-3');
    });

    test('should ignore current product when checking taken', () => {
      const current = '1';
      // Taken slugs are from id 2: 'product-2', so 'product' is free
      expect(uniqueSlug('Product', products, current)).toBe('product');
    });
  });

  describe('parseList', () => {
    test('should split by comma and trim', () => {
      expect(parseList(' a, b , c ')).toEqual(['a', 'b', 'c']);
    });

    test('should handle newline separators', () => {
      expect(parseList('a\nb\nc')).toEqual(['a', 'b', 'c']);
    });

    test('should return array if input is already array', () => {
      expect(parseList(['x', 'y'])).toEqual(['x', 'y']);
    });

    test('should return empty array for falsy', () => {
      expect(parseList(null)).toEqual([]);
      expect(parseList(undefined)).toEqual([]);
    });
  });

  describe('pickField', () => {
    const obj = { name: 'John', email: 'john@doe.com', 'phone number': '123' };

    test('should pick first matching field', () => {
      expect(pickField(obj, ['phone', 'phone number'])).toBe('123');
    });

    test('should normalize keys (remove non-alphanumeric)', () => {
      expect(pickField(obj, ['phonenumber'])).toBe('123');
    });

    test('should return empty string if no match', () => {
      expect(pickField(obj, ['address'])).toBe('');
    });
  });

  describe('isNewArrivalProduct', () => {
    const now = Date.now();
    const olderThan120Days = new Date(now - 130 * 24 * 60 * 60 * 1000).toISOString();

    test('should return true if product has newArrival flag', () => {
      expect(isNewArrivalProduct({ newArrival: true })).toBe(true);
    });

    test('should return true if product has isNew flag', () => {
      expect(isNewArrivalProduct({ isNew: true })).toBe(true);
    });

    test('should return true if tag contains "new arrival"', () => {
      expect(isNewArrivalProduct({ tags: ['New Arrival', 'sale'] })).toBe(true);
    });

    test('should return true if product was created within 120 days', () => {
      const recent = new Date(now - 10 * 24 * 60 * 60 * 1000).toISOString();
      expect(isNewArrivalProduct({ createdAt: recent })).toBe(true);
    });

    test('should return false if product is older than 120 days', () => {
      expect(isNewArrivalProduct({ createdAt: olderThan120Days })).toBe(false);
    });
  });

  describe('matchesProductCategory', () => {
    const product = {
      category: 'Dresses',
      parentCategory: 'Girls',
      childCategory: 'Summer Dresses',
      tags: ['sale'],
    };

    test('should return true for "all" or empty', () => {
      expect(matchesProductCategory(product, 'all')).toBe(true);
      expect(matchesProductCategory(product, '')).toBe(true);
    });

    test('should return true for "new arrivals" if product is new', () => {
      const newProduct = { newArrival: true };
      expect(matchesProductCategory(newProduct, 'new arrivals')).toBe(true);
    });

    test('should match by parentCategory', () => {
      expect(matchesProductCategory(product, 'Girls')).toBe(true);
    });

    test('should match by childCategory', () => {
      expect(matchesProductCategory(product, 'Summer Dresses')).toBe(true);
    });

    test('should match by category', () => {
      expect(matchesProductCategory(product, 'Dresses')).toBe(true);
    });

    test('should return false for non-matching', () => {
      expect(matchesProductCategory(product, 'Boys')).toBe(false);
    });
  });
});