import test from 'node:test';
import assert from 'node:assert/strict';
import Product, { RETAIL_UNITS } from '../src/models/Product.js';
import { profileFields } from '../src/utils/profileRules.js';
import {
  storeFields,
  productFields,
  validateQuantity,
  validateTaxPercent,
  productView,
  allowedStoreFilter,
  hasStoreAccess,
  normalizeStoreIds,
  validateRoleStoreAssignment,
} from '../src/utils/retailMasterRules.js';

const org = '000000000000000000000101';
const s1 = '000000000000000000000201';
const s2 = '000000000000000000000202';
const sInactive = '000000000000000000000203';

test('supports all 13 supermarket units and validates decimal vs discrete reorder thresholds', () => {
  assert.deepEqual(RETAIL_UNITS, ['pcs', 'kg', 'g', 'l', 'ml', 'pack', 'box', 'dozen', 'bottle', 'bag', 'carton', 'tray', 'bunch']);
  for (const unit of ['kg', 'g', 'l', 'ml']) {
    assert.equal(validateQuantity('2.375', unit), 2.375);
    assert.throws(() => validateQuantity('1.2345', unit), /3 decimal/);
  }
  for (const unit of ['pcs', 'pack', 'box', 'dozen', 'bottle', 'bag', 'carton', 'tray', 'bunch']) {
    assert.equal(validateQuantity('15', unit), 15);
    assert.throws(() => validateQuantity('2.5', unit), /whole number/);
  }
  assert.throws(() => validateQuantity('-1', 'kg'));
});

test('validates store and product fields including paise, tax basis points, and blank barcodes', () => {
  const store = storeFields({ name: ' Fresh Mart ', code: 'blr-01', city: 'Bengaluru', email: 'BLR@test.com' });
  assert.equal(store.code, 'BLR-01');
  assert.equal(store.codeKey, 'BLR-01');
  assert.equal(store.email, 'blr@test.com');
  assert.throws(() => storeFields({ name: 'Test', code: 'A' }), /2–24/);
  assert.throws(() => storeFields({ name: 'Test', code: 'BLR 01' }), /Store code/);

  assert.equal(validateTaxPercent('5.5'), 550);
  assert.throws(() => validateTaxPercent('101'));

  const p1 = productFields({
    name: 'Basmati Rice',
    sku: 'grn-rice-5kg',
    barcode: '   ',
    category: 'Grains',
    brand: 'Daawat',
    unit: 'kg',
    purchasePrice: '320.50',
    sellingPrice: '399.00',
    taxPercent: '5',
    reorderThreshold: '12.500',
    trackBatchExpiry: false,
  });
  assert.equal(p1.set.sku, 'GRN-RICE-5KG');
  assert.equal(p1.set.purchasePricePaise, 32050);
  assert.equal(p1.set.sellingPricePaise, 39900);
  assert.equal(p1.set.taxRateBps, 500);
  assert.equal(p1.set.reorderThreshold, 12.5);
  assert.equal('barcode' in p1.set, false); // Omitted so multiple blank barcodes never collide.

  const p2 = productFields({ barcode: '' }, true, { unit: 'pcs', reorderThreshold: 5 });
  assert.equal(p2.unsetBarcode, true);
});

test('Product schema defines partial unique index for optional barcodes and no inventory fields', () => {
  const indexes = Product.schema.indexes();
  const barcodeIdx = indexes.find(([fields]) => fields.barcode === 1);
  assert.ok(barcodeIdx);
  assert.equal(barcodeIdx[1].unique, true);
  assert.deepEqual(barcodeIdx[1].partialFilterExpression, { barcode: { $type: 'string', $gt: '' } });
  assert.equal(Product.schema.path('quantityOnHand'), undefined);
});

test('productView enforces backend field-level purchase cost visibility', () => {
  const doc = {
    _id: 'p1',
    organizationId: org,
    name: 'Milk 1L',
    sku: 'MLK-1',
    category: 'Dairy',
    unit: 'l',
    purchasePricePaise: 5400,
    sellingPricePaise: 6400,
    taxRateBps: 500,
    reorderThreshold: 20,
    trackBatchExpiry: true,
    active: true,
  };
  assert.equal(productView(doc, { role: 'admin' }).purchasePricePaise, 5400);
  assert.equal(productView(doc, { role: 'procurement' }).purchasePricePaise, 5400);
  assert.equal('purchasePricePaise' in productView(doc, { role: 'manager' }), false);
  assert.equal('purchasePricePaise' in productView(doc, { role: 'employee' }), false);
  assert.equal(productView(doc, { role: 'employee' }).sellingPricePaise, 6400);
});

test('enforces store assignment cardinality, inactive store blocks, and profile self-update protection', () => {
  const storeMap = new Map([
    [s1, { _id: s1, name: 'Store 1', code: 'S1', active: true }],
    [s2, { _id: s2, name: 'Store 2', code: 'S2', active: true }],
    [sInactive, { _id: sInactive, name: 'Old Store', code: 'S3', active: false }],
  ]);

  assert.deepEqual(validateRoleStoreAssignment('employee', [s1], storeMap), [s1]);
  assert.throws(() => validateRoleStoreAssignment('employee', [s1, s2], storeMap), /exactly one/);
  assert.throws(() => validateRoleStoreAssignment('employee', [], storeMap), /exactly one/);
  assert.deepEqual(validateRoleStoreAssignment('manager', normalizeStoreIds([s1, s2, s1]), storeMap), [s1, s2]);
  assert.throws(() => validateRoleStoreAssignment('manager', [], storeMap), /at least one/);
  assert.deepEqual(validateRoleStoreAssignment('procurement', [s1], storeMap), []);
  assert.throws(() => validateRoleStoreAssignment('manager', [sInactive], storeMap), /inactive/);

  assert.deepEqual(allowedStoreFilter(org, { role: 'procurement', storeIds: [] }), { organizationId: org });
  assert.deepEqual(allowedStoreFilter(org, { role: 'manager', storeIds: [s1] }), { organizationId: org, _id: { $in: [s1] } });
  assert.equal(hasStoreAccess({ role: 'manager', storeIds: [s1] }, s2), false);
  assert.equal(hasStoreAccess({ role: 'manager', storeIds: [s1] }, s1), true);
  assert.throws(() => profileFields({ storeIds: [s1] }), /Only name and profile photo/);
});
