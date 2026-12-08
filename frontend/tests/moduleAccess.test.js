import test from 'node:test';
import assert from 'node:assert/strict';
import { modules, retailModules, modulesForRole, canAccessModule, resolveBusinessType, roleLabels } from '../src/config/modules.js';

test('IT modules remain completely unchanged across all IT roles', () => {
  assert.deepEqual(modulesForRole('admin'), modules);
  assert.deepEqual(modulesForRole('employee').map(m => m[0]), ['requests', 'notifications']);
  assert.equal(canAccessModule('manager', 'approvals'), true);
  assert.equal(canAccessModule('manager', 'vendors'), false);
  assert.equal(canAccessModule('procurement', 'vendors'), true);
  assert.equal(canAccessModule('procurement', 'settings'), false);
  assert.equal(canAccessModule('manager', 'employees'), false);
  for (const role of ['unknown', 'constructor', undefined]) assert.deepEqual(modulesForRole(role), []);
  assert.equal(canAccessModule('admin', 'not-a-module'), false);
});

test('Phase 5 retail MVP enforces Owner & Cashier POS/Customer access, Owner-only Quick Receiving & Reports', () => {
  assert.equal(resolveBusinessType(undefined), 'it');
  assert.equal(resolveBusinessType('retail'), 'retail');

  // Owner / Admin sees implemented MVP modules through Phase 5
  assert.deepEqual(modulesForRole('admin', 'retail'), retailModules);
  assert.deepEqual(
    modulesForRole('admin', 'retail').map(m => m[0]),
    ['pos', 'sales', 'customers', 'products', 'inventory', 'quick-receive', 'replenishment', 'vendors', 'retail-reports', 'retail-employees', 'notifications'],
  );

  // Cashier / Staff accesses POS Billing, Sales History, Customers + read-only catalogue/stock + notifications
  assert.deepEqual(
    modulesForRole('employee', 'retail').map(m => m[0]),
    ['pos', 'sales', 'customers', 'products', 'inventory', 'notifications'],
  );
  assert.equal(canAccessModule('employee', 'quick-receive', 'retail'), false);
  assert.equal(canAccessModule('employee', 'replenishment', 'retail'), false);
  assert.equal(canAccessModule('employee', 'vendors', 'retail'), false);
  assert.equal(canAccessModule('employee', 'retail-reports', 'retail'), false);
  assert.equal(canAccessModule('employee', 'retail-employees', 'retail'), false);

  // Preserved legacy Manager/Procurement keys do not gain Owner-only Quick Receiving, POS, or Reports
  assert.equal(canAccessModule('manager', 'quick-receive', 'retail'), false);
  assert.equal(canAccessModule('procurement', 'quick-receive', 'retail'), false);
  assert.equal(canAccessModule('manager', 'retail-reports', 'retail'), false);
  assert.equal(canAccessModule('procurement', 'retail-reports', 'retail'), false);

  // Enterprise and gated non-MVP modules remain blocked against direct retail URL navigation
  for (const hiddenId of ['stores', 'retail-orders', 'receiving', 'movements', 'retail-analytics', 'activity', 'budgets']) {
    assert.equal(canAccessModule('admin', hiddenId, 'retail'), false);
    assert.equal(canAccessModule('employee', hiddenId, 'retail'), false);
  }

  assert.equal(canAccessModule('admin', 'stores', 'it'), false);
  assert.equal(roleLabels('retail').admin, 'Owner / Admin');
  assert.equal(roleLabels('retail').employee, 'Cashier / Staff');
});
