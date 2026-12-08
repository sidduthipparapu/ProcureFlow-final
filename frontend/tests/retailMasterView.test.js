import test from 'node:test';
import assert from 'node:assert/strict';
import {
  RETAIL_UNITS,
  DECIMAL_UNITS,
  canViewCost,
  formatTax,
  filterStores,
  distinctCategories,
  filterProducts,
  formatAssignedStores,
} from '../src/services/retailMasterView.js';

test('supports all 13 supermarket units and cost-visibility helper', () => {
  assert.equal(RETAIL_UNITS.length, 13);
  assert.equal(DECIMAL_UNITS.has('kg'), true);
  assert.equal(DECIMAL_UNITS.has('pcs'), false);
  assert.equal(canViewCost('admin'), true);
  assert.equal(canViewCost('procurement'), true);
  assert.equal(canViewCost('manager'), false);
  assert.equal(canViewCost('employee'), false);
});

test('formats tax percentage and assigned stores cleanly', () => {
  assert.equal(formatTax(500), '5%');
  assert.equal(formatTax(250), '2.5%');
  assert.equal(formatTax(0), '0%');
  assert.equal(formatAssignedStores([]), 'None assigned');
  assert.equal(formatAssignedStores([{ name: 'Main', code: 'S1' }, { name: 'West', code: 'S2' }]), 'Main (S1), West (S2)');
});

test('filters stores and products accurately', () => {
  const stores = [
    { name: 'Indiranagar Mart', code: 'BLR-01', city: 'Bengaluru', active: true },
    { name: 'Whitefield Hub', code: 'BLR-02', city: 'Bengaluru', active: false },
  ];
  assert.equal(filterStores(stores, 'indiranagar', 'active').length, 1);
  assert.equal(filterStores(stores, '', 'inactive').length, 1);

  const products = [
    { name: 'Milk', sku: 'M1', barcode: '8901', brand: 'Nandini', category: 'Dairy', trackBatchExpiry: true, active: true },
    { name: 'Rice', sku: 'R1', barcode: '', brand: 'Daawat', category: 'Staples', trackBatchExpiry: false, active: false },
  ];
  assert.deepEqual(distinctCategories(products), ['Dairy', 'Staples']);
  assert.equal(filterProducts(products, { category: 'Dairy', batchMode: 'tracked', status: 'active' }).length, 1);
  assert.equal(filterProducts(products, { search: '8901' }).length, 1);
  assert.equal(filterProducts(products, { status: 'inactive' }).length, 1);
});
