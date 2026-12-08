import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isValidWorkspacePayload,
  shouldRefreshWorkspaceOnFocus,
} from '../src/hooks/useWorkspaceData.js';

test('isValidWorkspacePayload accepts valid /retail/reports/overview objects and rejects malformed data', () => {
  const validReport = {
    range: { period: 'weekly', startDate: '2026-12-02', endDate: '2026-12-08', daysCount: 7 },
    salesSummary: { billsCount: 3, netSalesPaise: 45000 },
    salesByDay: [],
    bestSellingProducts: [],
    purchaseSummary: { receiptsCount: 1, totalPurchaseCostPaise: 20000 },
    stockSummary: { totalActiveSkus: 10, lowStockCount: 1 },
    lowStockItems: [],
  };

  assert.equal(isValidWorkspacePayload('/retail/reports/overview?period=weekly', validReport), true);
  assert.equal(isValidWorkspacePayload('/retail/reports/overview', []), false);
  assert.equal(isValidWorkspacePayload('/retail/reports/overview', { range: { startDate: '2026-12-02' } }), false);
  assert.equal(isValidWorkspacePayload('/retail/reports/overview', null), false);
});

test('isValidWorkspacePayload preserves /analytics, /retail/dashboard, and array-only validation for other endpoints', () => {
  assert.equal(
    isValidWorkspacePayload('/analytics?mode=year', {
      budget: {},
      rows: [],
      departments: [],
      trend: [],
      vendors: [],
      metrics: {},
    }),
    true,
  );
  assert.equal(isValidWorkspacePayload('/analytics', { rows: [] }), false);

  assert.equal(isValidWorkspacePayload('/retail/dashboard', { totalStores: 1 }), true);
  assert.equal(isValidWorkspacePayload('/retail/dashboard', []), false);

  assert.equal(isValidWorkspacePayload('/budgets', []), true);
  assert.equal(isValidWorkspacePayload('/budgets', { totalStores: 1 }), false);
  assert.equal(isValidWorkspacePayload('/retail/products', []), true);
  assert.equal(isValidWorkspacePayload('/retail/products', { ok: true }), false);
});

test('shouldRefreshWorkspaceOnFocus includes /retail/reports/overview and preserves existing endpoints', () => {
  assert.equal(shouldRefreshWorkspaceOnFocus('/retail/reports/overview?period=weekly'), true);
  assert.equal(shouldRefreshWorkspaceOnFocus('/retail/dashboard'), true);
  assert.equal(shouldRefreshWorkspaceOnFocus('/analytics?mode=month'), true);
  assert.equal(shouldRefreshWorkspaceOnFocus('/unknown-route'), false);
});
