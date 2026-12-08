import test from 'node:test';
import assert from 'node:assert/strict';
import jwt from 'jsonwebtoken';
import User from '../src/models/User.js';
import Organization from '../src/models/Organization.js';
import Store from '../src/models/Store.js';
import Product from '../src/models/Product.js';
import InventoryLot from '../src/models/InventoryLot.js';

process.env.MONGODB_URI ||= 'mongodb://127.0.0.1:27018/procureflow_test_mock';
process.env.JWT_SECRET ||= 'test-only-secret-not-for-production-use';
const { env } = await import('../src/config/env.js');
const { default: app } = await import('../src/app.js');

const orgRetail = '000000000000000000000801';
const ownerId = '000000000000000000000811';
const cashierId = '000000000000000000000812';
const storeId = '000000000000000000000821';
const prodId = '000000000000000000000831';
const lotId = '000000000000000000000841';

async function withServer(run) {
  const srv = app.listen(0, '127.0.0.1');
  await new Promise(resolve => srv.once('listening', resolve));
  const { port } = srv.address();
  try {
    await run(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise(resolve => srv.close(resolve));
  }
}

function makeCookie(userId) {
  const token = jwt.sign({ sub: userId, sv: 0 }, env.JWT_SECRET, { expiresIn: '1h', algorithm: 'HS256' });
  return `procureflow_session=${token}`;
}

test('Phase 1 security: retail registration forces Owner role, blocks Cashier self-reg, and keeps Cashier strictly read-only with cost redaction', async t => {
  let createdUserRole = null;
  const users = new Map([
    [ownerId, { _id: ownerId, organizationId: orgRetail, role: 'admin', name: 'Shop Owner', active: true, sessionVersion: 0, storeIds: [] }],
    [cashierId, { _id: cashierId, organizationId: orgRetail, role: 'employee', name: 'Counter Cashier', active: true, sessionVersion: 0, storeIds: [storeId] }],
  ]);

  t.mock.method(User, 'exists', async () => null);
  t.mock.method(User, 'findById', async id => users.get(String(id)) || null);
  t.mock.method(User, 'create', async doc => {
    createdUserRole = doc.role;
    return { _id: ownerId, ...doc, sessionVersion: 0 };
  });
  t.mock.method(User, 'find', () => ({ select: async () => [] }));
  t.mock.method(Organization, 'create', async doc => ({ _id: orgRetail, ...doc }));
  t.mock.method(Organization, 'findById', async () => ({ _id: orgRetail, name: 'G-Mart Mini', businessType: 'retail' }));
  t.mock.method(Store, 'countDocuments', async () => 0);
  t.mock.method(Store, 'findOneAndUpdate', async () => ({ _id: storeId, organizationId: orgRetail, name: 'Main Store', code: 'MAIN', active: true }));
  t.mock.method(Store, 'find', async () => [{ _id: storeId, organizationId: orgRetail, name: 'Main Store', code: 'MAIN', active: true }]);
  t.mock.method(Product, 'find', () => {
    const arr = [{
      _id: prodId,
      organizationId: orgRetail,
      name: 'Tea 250g',
      sku: 'TEA-250',
      category: 'Beverages',
      unit: 'pack',
      purchasePricePaise: 9000,
      sellingPricePaise: 11000,
      reorderThreshold: 10,
      active: true,
    }];
    arr.sort = () => arr;
    return arr;
  });
  t.mock.method(InventoryLot, 'find', () => {
    const lots = [
      // Sellable: 4 packs (low stock <= 10)
      { _id: lotId, storeId, productId: prodId, unit: 'pack', status: 'active', quantityOnHandMilli: 4000, unitCostPaise: 9000, expiryDate: '2027-12-31' },
      // Excluded: expired, quarantined, pending_grn, pending_commit
      { _id: '000000000000000000000842', storeId, productId: prodId, unit: 'pack', status: 'active', quantityOnHandMilli: 20000, unitCostPaise: 9000, expiryDate: '2020-01-01' },
      { _id: '000000000000000000000843', storeId, productId: prodId, unit: 'pack', status: 'quarantined', quantityOnHandMilli: 20000, unitCostPaise: 9000, expiryDate: null },
      { _id: '000000000000000000000844', storeId, productId: prodId, unit: 'pack', status: 'pending_grn', quantityOnHandMilli: 20000, unitCostPaise: 9000, expiryDate: null },
      { _id: '000000000000000000000845', storeId, productId: prodId, unit: 'pack', status: 'pending_commit', quantityOnHandMilli: 20000, unitCostPaise: 9000, expiryDate: null },
    ];
    lots.lean = async () => lots;
    lots.sort = () => lots;
    return lots;
  });

  await withServer(async base => {
    // 1. Attempting self-registration with client-supplied role 'employee' still forces Owner ('admin')
    const regRes = await fetch(`${base}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: env.APP_ORIGIN },
      body: JSON.stringify({
        name: 'Sneaky Cashier',
        organizationName: 'G-Mart Mini',
        email: 'owner@gmart.test',
        password: 'Password123',
        businessType: 'retail',
        role: 'employee',
      }),
    });
    assert.equal(regRes.status, 201);
    const regBody = await regRes.json();
    assert.equal(createdUserRole, 'admin');
    assert.equal(regBody.user.role, 'admin');

    // 2. Cashier cannot access team creation endpoint (403)
    const teamAttempt = await fetch(`${base}/api/retail/team`, {
      method: 'POST',
      headers: { Cookie: makeCookie(cashierId), 'Content-Type': 'application/json', Origin: env.APP_ORIGIN },
      body: JSON.stringify({ name: 'X', email: 'x@x.test', password: 'Password123', role: 'employee' }),
    });
    assert.equal(teamAttempt.status, 403);

    // 3. Cashier receives 403 for product POST, PATCH, and DELETE
    for (const [method, url] of [
      ['POST', `${base}/api/retail/products`],
      ['PATCH', `${base}/api/retail/products/${prodId}`],
      ['DELETE', `${base}/api/retail/products/${prodId}`],
    ]) {
      const r = await fetch(url, {
        method,
        headers: { Cookie: makeCookie(cashierId), 'Content-Type': 'application/json', Origin: env.APP_ORIGIN },
        body: '{}',
      });
      assert.equal(r.status, 403, `Expected 403 for Cashier ${method} ${url}`);
    }

    // 4. Cashier receives 403 on adjustments, quarantine, wastage, and replenishment writes/reads
    for (const [method, url] of [
      ['POST', `${base}/api/retail/adjustments`],
      ['POST', `${base}/api/retail/inventory/lots/${lotId}/quarantine`],
      ['POST', `${base}/api/retail/inventory/lots/${lotId}/release`],
      ['POST', `${base}/api/retail/wastage`],
      ['GET', `${base}/api/retail/replenishment`],
      ['POST', `${base}/api/retail/replenishment/create-draft-po`],
    ]) {
      const r = await fetch(url, {
        method,
        headers: {
          Cookie: makeCookie(cashierId),
          ...(method !== 'GET' ? { 'Content-Type': 'application/json', Origin: env.APP_ORIGIN } : {}),
        },
        ...(method !== 'GET' ? { body: '{}' } : {}),
      });
      assert.equal(r.status, 403, `Expected 403 for Cashier ${method} ${url}`);
    }

    // 5. Cashier read-only products and dashboard omit purchase cost and show accurate sellable-only counts
    const prodRes = await fetch(`${base}/api/retail/products`, { headers: { Cookie: makeCookie(cashierId) } });
    assert.equal(prodRes.status, 200);
    const prodList = await prodRes.json();
    assert.equal('purchasePricePaise' in prodList[0], false);
    assert.equal(prodList[0].sellingPricePaise, 11000);

    const dashRes = await fetch(`${base}/api/retail/dashboard`, { headers: { Cookie: makeCookie(cashierId) } });
    assert.equal(dashRes.status, 200);
    const dash = await dashRes.json();
    assert.equal(dash.sellableSkusCount, 1);
    assert.deepEqual(dash.totalsByUnit, [{ unit: 'pack', sellableQty: 4, expiredQty: 20, quarantinedQty: 20 }]);
    assert.equal(dash.lowStockCount, 1);
    assert.equal('valuationPaise' in dash, false);
    assert.equal(dash.todaySalesPaise, 0);
    assert.equal(dash.todayBillsCount, 0);
  });
});
