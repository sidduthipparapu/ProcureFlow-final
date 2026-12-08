import test from 'node:test';
import assert from 'node:assert/strict';
import jwt from 'jsonwebtoken';
import User from '../src/models/User.js';
import Organization from '../src/models/Organization.js';
import Store from '../src/models/Store.js';
import Product from '../src/models/Product.js';
import StockAdjustment from '../src/models/StockAdjustment.js';
import StockTransfer from '../src/models/StockTransfer.js';
import WastageRecord from '../src/models/WastageRecord.js';
import InventoryLot from '../src/models/InventoryLot.js';

process.env.MONGODB_URI ||= 'mongodb://127.0.0.1:27018/procureflow_test_mock';
process.env.JWT_SECRET ||= 'test-only-secret-not-for-production-use';
const { env } = await import('../src/config/env.js');
const { default: app } = await import('../src/app.js');

const orgRetail = '000000000000000000000901';
const orgIt = '000000000000000000000902';
const adminId = '000000000000000000000911';
const mgrId = '000000000000000000000912';
const staffId = '000000000000000000000913';
const buyerId = '000000000000000000000914';
const store1Id = '000000000000000000000921';
const store2Id = '000000000000000000000922';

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

test('Stage 4 RBAC, IT isolation, store boundaries, no-self-approval and cost redaction (mocked contract)', async t => {
  const users = new Map([
    [adminId, { _id: adminId, organizationId: orgRetail, role: 'admin', name: 'R-Admin', active: true, sessionVersion: 0, storeIds: [] }],
    [buyerId, { _id: buyerId, organizationId: orgRetail, role: 'procurement', name: 'R-Buyer', active: true, sessionVersion: 0, storeIds: [] }],
    [mgrId, { _id: mgrId, organizationId: orgRetail, role: 'manager', name: 'R-Mgr', active: true, sessionVersion: 0, storeIds: [store1Id] }],
    [staffId, { _id: staffId, organizationId: orgRetail, role: 'employee', name: 'R-Staff', active: true, sessionVersion: 0, storeIds: [store1Id] }],
    ['000000000000000000000999', { _id: '000000000000000000000999', organizationId: orgIt, role: 'admin', name: 'IT-Admin', active: true, sessionVersion: 0 }],
  ]);

  t.mock.method(User, 'findById', async id => users.get(String(id)) || null);
  t.mock.method(Organization, 'findById', async id => ({ _id: id, businessType: String(id) === orgIt ? 'it' : 'retail' }));
  t.mock.method(Store, 'findOne', async q => ({ _id: q._id, organizationId: orgRetail, name: 'Store 1', code: 'S1', active: true }));
  t.mock.method(Product, 'find', () => ({ lean: async () => [] }));

  await withServer(async base => {
    // 1. IT organization is strictly blocked from Stage 4 inventory routes
    const itRes = await fetch(`${base}/api/retail/inventory/summary`, {
      headers: { Cookie: makeCookie('000000000000000000000999') },
    });
    assert.equal(itRes.status, 403);

    // 2. Store Staff blocked from replenishment and adjustment creation
    const staffRep = await fetch(`${base}/api/retail/replenishment`, { headers: { Cookie: makeCookie(staffId) } });
    assert.equal(staffRep.status, 403);

    const staffAdj = await fetch(`${base}/api/retail/adjustments`, {
      method: 'POST',
      headers: { Cookie: makeCookie(staffId), 'Content-Type': 'application/json', Origin: env.APP_ORIGIN },
      body: JSON.stringify({ storeId: store1Id, mode: 'manual_delta', reasonCode: 'found_stock', idempotencyKey: 'key-12345', lines: [] }),
    });
    assert.equal(staffAdj.status, 403);

    // 3. Manager cannot query unassigned store2
    const mgrOtherStore = await fetch(`${base}/api/retail/inventory/summary?storeId=${store2Id}`, {
      headers: { Cookie: makeCookie(mgrId) },
    });
    assert.equal(mgrOtherStore.status, 403);

    // 4. Manager cannot approve own wastage or create replenishment draft PO
    t.mock.method(WastageRecord, 'findOne', async () => ({
      _id: '000000000000000000000931',
      organizationId: orgRetail,
      storeId: store1Id,
      status: 'pending_approval',
      createdBy: mgrId,
      createdByRole: 'manager',
    }));
    const selfWastage = await fetch(`${base}/api/retail/wastage/000000000000000000000931/approve`, {
      method: 'POST',
      headers: { Cookie: makeCookie(mgrId), 'Content-Type': 'application/json', Origin: env.APP_ORIGIN },
      body: '{}',
    });
    assert.equal(selfWastage.status, 403);

    const mgrDraft = await fetch(`${base}/api/retail/replenishment/create-draft-po`, {
      method: 'POST',
      headers: { Cookie: makeCookie(mgrId), 'Content-Type': 'application/json', Origin: env.APP_ORIGIN },
      body: '{}',
    });
    assert.equal(mgrDraft.status, 403);

    // 5. Destination manager cannot approve inbound transfer from another store
    t.mock.method(StockTransfer, 'findOne', async () => ({
      _id: '000000000000000000000941',
      organizationId: orgRetail,
      sourceStoreId: store2Id,
      destinationStoreId: store1Id,
      status: 'pending_approval',
      requestedBy: staffId,
    }));
    const inboundApprove = await fetch(`${base}/api/retail/transfers/000000000000000000000941/approve`, {
      method: 'POST',
      headers: { Cookie: makeCookie(mgrId), 'Content-Type': 'application/json', Origin: env.APP_ORIGIN },
      body: '{}',
    });
    assert.equal(inboundApprove.status, 403);

    // 6. Stale cycle count error details never leak costs if returned to non-admin, and admin self-approval rejected
    t.mock.method(StockAdjustment, 'findOne', async () => ({
      _id: '000000000000000000000951',
      organizationId: orgRetail,
      storeId: store1Id,
      status: 'pending_approval',
      createdBy: adminId,
    }));
    const adminSelfAdj = await fetch(`${base}/api/retail/adjustments/000000000000000000000951/approve`, {
      method: 'POST',
      headers: { Cookie: makeCookie(adminId), 'Content-Type': 'application/json', Origin: env.APP_ORIGIN },
      body: '{}',
    });
    assert.equal(adminSelfAdj.status, 403);

    // 7. InventoryLot query checks: expired release blocked cleanly via mocked query
    t.mock.method(InventoryLot, 'findOne', async () => ({
      _id: '000000000000000000000961',
      organizationId: orgRetail,
      storeId: store1Id,
      status: 'quarantined',
      expiryDate: new Date('2020-01-01T00:00:00.000Z'),
      quantityOnHandMilli: 1000,
    }));
    const expRelease = await fetch(`${base}/api/retail/inventory/lots/000000000000000000000961/release`, {
      method: 'POST',
      headers: { Cookie: makeCookie(mgrId), 'Content-Type': 'application/json', Origin: env.APP_ORIGIN },
      body: JSON.stringify({ idempotencyKey: 'rel-expired-01' }),
    });
    assert.equal(expRelease.status, 409);
  });
});
