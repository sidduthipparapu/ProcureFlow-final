import test from 'node:test';
import assert from 'node:assert/strict';
import {
  modulesForRole,
  canAccessModule,
  retailModuleStages,
} from '../src/config/modules.js';
import {
  formatUnitTotals,
  canSeeInventoryCost,
  canCreateReplenishmentPo,
  statusLabel,
  statusPillClass,
} from '../src/services/retailInventoryService.js';

test('Phase 5 activates Reports alongside POS, sales, customers, products & inventory', () => {
  assert.equal(retailModuleStages.inventory, undefined);
  assert.equal(retailModuleStages.pos, undefined);
  assert.equal(retailModuleStages.sales, undefined);
  assert.equal(retailModuleStages.customers, undefined);
  assert.equal(retailModuleStages['retail-reports'], undefined);
});

test('Cashier permissions, module access, and cost visibility helpers enforce Phase 4 POS + Customers + Cashier boundaries', () => {
  assert.equal(canAccessModule('employee', 'pos', 'retail'), true);
  assert.equal(canAccessModule('employee', 'sales', 'retail'), true);
  assert.equal(canAccessModule('employee', 'customers', 'retail'), true);
  assert.equal(canAccessModule('employee', 'inventory', 'retail'), true);
  assert.equal(canAccessModule('employee', 'products', 'retail'), true);
  assert.equal(canAccessModule('employee', 'quick-receive', 'retail'), false);
  assert.equal(canAccessModule('admin', 'quick-receive', 'retail'), true);
  assert.equal(canAccessModule('employee', 'replenishment', 'retail'), false);
  assert.equal(canAccessModule('admin', 'replenishment', 'retail'), true);
  assert.equal(canAccessModule('employee', 'movements', 'retail'), false);

  assert.equal(canAccessModule('employee', 'retail-reports', 'retail'), false);
  assert.equal(canAccessModule('admin', 'retail-reports', 'retail'), true);

  const ownerModules = modulesForRole('admin', 'retail').map(m => m[0]);
  assert.deepEqual(ownerModules, ['pos', 'sales', 'customers', 'products', 'inventory', 'quick-receive', 'replenishment', 'vendors', 'retail-reports', 'retail-employees', 'notifications']);

  assert.equal(canSeeInventoryCost('admin'), true);
  assert.equal(canSeeInventoryCost('employee'), false);
  assert.equal(canCreateReplenishmentPo('admin'), true);
  assert.equal(canCreateReplenishmentPo('employee'), false);
});

test('Unit-grouped KPI formatter keeps incompatible units separated', () => {
  const formatted = formatUnitTotals([
    { unit: 'kg', sellableQty: 42.5, expiredQty: 1, quarantinedQty: 2 },
    { unit: 'pcs', sellableQty: 120, expiredQty: 0, quarantinedQty: 0 },
  ]);
  assert.equal(formatted, '42.5 kg · 120 pcs');
  assert.equal(formatUnitTotals([]), '0 units');
  assert.equal(statusLabel('received_with_variance'), 'Received w/ variance');
  assert.equal(statusPillClass('stale_conflict'), 'request-rejected');
});
