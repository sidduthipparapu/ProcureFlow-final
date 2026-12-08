import test from 'node:test';
import assert from 'node:assert/strict';
import jwt from 'jsonwebtoken';
import User from '../src/models/User.js';
import Organization from '../src/models/Organization.js';
import Store from '../src/models/Store.js';
import Vendor from '../src/models/Vendor.js';
import Product from '../src/models/Product.js';
import RetailSequence from '../src/models/RetailSequence.js';
import RetailPurchaseOrder from '../src/models/RetailPurchaseOrder.js';
import GoodsReceipt from '../src/models/GoodsReceipt.js';
import InventoryLot from '../src/models/InventoryLot.js';
import StockMovement from '../src/models/StockMovement.js';
import AuditEvent from '../src/models/AuditEvent.js';
import NotificationRead from '../src/models/NotificationRead.js';
import Budget from '../src/models/Budget.js';
import * as service from '../src/services/retailProcurementService.js';

process.env.MONGODB_URI ||= 'mongodb://127.0.0.1:27017/procureflow_test';
process.env.JWT_SECRET ||= 'test-only-secret-not-for-production-use';
const { env } = await import('../src/config/env.js');
const { default: app } = await import('../src/app.js');

const orgRetail = '000000000000000000000102';
const admin1Id = '000000000000000000000201';
const admin2Id = '000000000000000000000202';
const buyerId = '000000000000000000000203';
const managerId = '000000000000000000000204';
const staffId = '000000000000000000000205';
const store1Id = '000000000000000000000301';
const store2Id = '000000000000000000000302';
const vendor1Id = '000000000000000000000401';
const prod1Id = '000000000000000000000501';
const prod2Id = '000000000000000000000502';

function query(rows) {
  return {
    select() { return this; },
    sort() { return this; },
    limit() { return this; },
    lean: async () => rows,
    then(resolve, reject) { return Promise.resolve(rows).then(resolve, reject); },
  };
}

test('nextSequenceNumber handles concurrent upsert collision without duplicates', async t => {
  let seq = 0;
  let injectedCollision = false;
  t.mock.method(RetailSequence, 'findOneAndUpdate', async () => {
    if (!injectedCollision) {
      injectedCollision = true;
      const err = new Error('dup');
      err.code = 11000;
      throw err;
    }
    seq += 1;
    return { seq };
  });

  const [n1, n2] = await Promise.all([
    service.nextSequenceNumber(orgRetail, 'po', 'RPO', new Date('2026-12-08T06:00:00Z')),
    service.nextSequenceNumber(orgRetail, 'po', 'RPO', new Date('2026-12-08T06:00:00Z')),
  ]);
  assert.notEqual(n1, n2);
  assert.match(n1, /^RPO-2026-\d{4}$/);
  assert.match(n2, /^RPO-2026-\d{4}$/);
});

test('retail procurement API enforces deadlock guard, deactivated master rules, GRN recovery, concurrency, and RBAC', async t => {
  const usersDb = [
    { _id: admin1Id, organizationId: orgRetail, name: 'Admin One', role: 'admin', active: true, sessionVersion: 0, storeIds: [] },
    { _id: buyerId, organizationId: orgRetail, name: 'Buyer', role: 'procurement', active: true, sessionVersion: 0, storeIds: [] },
    { _id: managerId, organizationId: orgRetail, name: 'Store Mgr', role: 'manager', active: true, sessionVersion: 0, storeIds: [store1Id] },
    { _id: staffId, organizationId: orgRetail, name: 'Store Staff', role: 'employee', active: true, sessionVersion: 0, storeIds: [store1Id] },
  ];
  const storesDb = [
    { _id: store1Id, organizationId: orgRetail, name: 'Main Store', code: 'STR-01', active: true },
    { _id: store2Id, organizationId: orgRetail, name: 'Branch Two', code: 'STR-02', active: true },
  ];
  const vendorsDb = [
    { _id: vendor1Id, organizationId: orgRetail, name: 'Fresh Farm Supply', active: true },
  ];
  const productsDb = [
    { _id: prod1Id, organizationId: orgRetail, name: 'Organic Milk 1L', sku: 'MLK-1', unit: 'l', purchasePricePaise: 5400, taxRateBps: 500, trackBatchExpiry: true, active: true },
    { _id: prod2Id, organizationId: orgRetail, name: 'Basmati Rice', sku: 'RCE-1', unit: 'kg', purchasePricePaise: 60000, taxRateBps: 500, trackBatchExpiry: false, active: true },
  ];

  const posDb = [];
  const grnsDb = [];
  const lotsDb = [];
  const movementsDb = [];
  let seqCounters = { po: 0, grn: 0 };
  let idCounter = 1;
  const oid = prefix => `000000000000000000${prefix}${String(idCounter++).padStart(4, '0')}`;

  function wrapPo(raw) {
    return {
      ...raw,
      async save() {
        const idx = posDb.findIndex(p => p._id === this._id);
        if (idx >= 0) posDb[idx] = { ...this, __v: (this.__v || 0) + 1 };
      },
      toObject() { return { ...this }; },
    };
  }

  let failPoUpdatedGrnSave = false;
  function wrapGrn(raw) {
    return {
      ...raw,
      async save() {
        if (failPoUpdatedGrnSave && this.processingStage === 'po_updated') {
          failPoUpdatedGrnSave = false;
          throw new Error('Simulated crash before persisting grn.poUpdated');
        }
        const idx = grnsDb.findIndex(g => g._id === this._id);
        if (idx >= 0) grnsDb[idx] = { ...this };
      },
      toObject() { return { ...this }; },
    };
  }

  t.mock.method(User, 'findById', async id => usersDb.find(u => u._id === id) || null);
  t.mock.method(User, 'exists', async filter => {
    const excluded = (filter._id?.$nin || []).map(String);
    return usersDb.some(u => {
      if (!u.active || excluded.includes(u._id)) return false;
      if (filter.role && u.role !== filter.role) return false;
      if (filter.$or) {
        return filter.$or.some(cond => (cond.role === 'admin' && u.role === 'admin') || (cond.role === 'manager' && u.role === 'manager' && u.storeIds.includes(String(cond.storeIds))));
      }
      return true;
    }) ? { _id: 'ok' } : null;
  });
  t.mock.method(Organization, 'findById', async () => ({ _id: orgRetail, name: 'Fresh Mart', businessType: 'retail', retailApprovalRules: { storeManagerLimitPaise: 5000000 } }));
  t.mock.method(Budget, 'find', () => { throw new Error('IT Budget must never be queried'); });
  t.mock.method(AuditEvent, 'create', async () => ({}));
  t.mock.method(NotificationRead, 'find', () => query([]));

  t.mock.method(Store, 'findOne', async filter => storesDb.find(s => s._id === String(filter._id) && String(s.organizationId) === String(filter.organizationId)) || null);
  t.mock.method(Vendor, 'findOne', async filter => vendorsDb.find(v => v._id === String(filter._id) && String(v.organizationId) === String(filter.organizationId)) || null);
  t.mock.method(Product, 'find', filter => query(productsDb.filter(p => (filter._id?.$in || []).map(String).includes(p._id))));

  t.mock.method(RetailSequence, 'findOneAndUpdate', async filter => {
    seqCounters[filter.key] += 1;
    return { seq: seqCounters[filter.key] };
  });

  t.mock.method(RetailPurchaseOrder, 'create', async doc => {
    const created = {
      _id: oid('70'),
      __v: 0,
      createdAt: new Date(),
      updatedAt: new Date(),
      appliedGrnIds: [],
      ...doc,
      items: doc.items.map(i => ({ _id: oid('71'), ...i })),
    };
    posDb.push(created);
    return wrapPo(created);
  });
  t.mock.method(RetailPurchaseOrder, 'find', filter => {
    const allowedStores = filter.storeId?.$in?.map(String);
    const statuses = filter.status?.$in;
    return query(posDb.filter(p => (!allowedStores || allowedStores.includes(String(p.storeId))) && (!statuses || statuses.includes(p.status))).map(wrapPo));
  });
  t.mock.method(RetailPurchaseOrder, 'findOne', async filter => {
    const found = posDb.find(p => p._id === String(filter._id));
    return found ? wrapPo(found) : null;
  });
  t.mock.method(RetailPurchaseOrder, 'exists', async filter => {
    const found = posDb.find(p => p._id === String(filter._id) && (!filter.appliedGrnIds || p.appliedGrnIds.includes(String(filter.appliedGrnIds))));
    return found ? { _id: found._id } : null;
  });
  let simulateConcurrentPoConflict = false;
  t.mock.method(RetailPurchaseOrder, 'findOneAndUpdate', async (filter, update) => {
    if (simulateConcurrentPoConflict) {
      simulateConcurrentPoConflict = false;
      return null;
    }
    const found = posDb.find(p =>
      p._id === String(filter._id) &&
      p.__v === filter.__v &&
      !p.appliedGrnIds.includes(String(filter.appliedGrnIds.$ne)) &&
      filter.status.$in.includes(p.status),
    );
    if (!found) return null;
    found.items = update.$set.items;
    found.status = update.$set.status;
    found.appliedGrnIds.push(String(update.$push.appliedGrnIds));
    found.history.push(update.$push.history);
    found.__v += update.$inc.__v;
    return wrapPo(found);
  });

  t.mock.method(GoodsReceipt, 'findOne', async filter => {
    const found = grnsDb.find(g => (filter._id ? g._id === String(filter._id) : g.idempotencyKey === filter.idempotencyKey));
    return found ? wrapGrn(found) : null;
  });
  t.mock.method(GoodsReceipt, 'find', filter => {
    const allowedStores = filter.storeId?.$in?.map(String);
    return query(grnsDb.filter(g => !allowedStores || allowedStores.includes(String(g.storeId))).map(wrapGrn));
  });
  t.mock.method(GoodsReceipt, 'create', async doc => {
    if (grnsDb.some(g => g.idempotencyKey === doc.idempotencyKey)) {
      const err = new Error('dup key');
      err.code = 11000;
      throw err;
    }
    const created = { _id: oid('80'), createdAt: new Date(), ...doc };
    grnsDb.push(created);
    return wrapGrn(created);
  });

  let failOnBatchCall = 0;
  let batchCallCount = 0;
  t.mock.method(InventoryLot, 'findOneAndUpdate', async (filter, update) => {
    batchCallCount += 1;
    if (failOnBatchCall && batchCallCount === failOnBatchCall) {
      failOnBatchCall = 0;
      throw new Error('Simulated crash during InventoryLot upsert');
    }
    let lot = lotsDb.find(l => l.sourceGrnId === String(filter.sourceGrnId) && l.sourceLineKey === filter.sourceLineKey);
    if (!lot) {
      lot = { _id: oid('90'), ...update.$setOnInsert, sourceGrnId: String(filter.sourceGrnId) };
      lotsDb.push(lot);
    }
    return lot;
  });
  t.mock.method(InventoryLot, 'updateMany', async (filter, update) => {
    for (const lot of lotsDb) {
      if (lot.sourceGrnId === String(filter.sourceGrnId) && lot.status === filter.status) {
        lot.status = update.$set.status;
      }
    }
  });

  let failMovementOnce = false;
  t.mock.method(StockMovement, 'create', async doc => {
    if (failMovementOnce) {
      failMovementOnce = false;
      throw new Error('Simulated crash during StockMovement insert');
    }
    if (movementsDb.some(m => String(m.referenceId) === String(doc.referenceId) && m.sourceLineKey === doc.sourceLineKey)) {
      const err = new Error('dup movement');
      err.code = 11000;
      throw err;
    }
    const created = { _id: oid('95'), ...doc };
    movementsDb.push(created);
    return created;
  });

  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve, reject) => { server.once('listening', resolve); server.once('error', reject); });
  t.after(() => new Promise(resolve => server.close(resolve)));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const reqHeaders = uid => ({
    Cookie: `procureflow_session=${jwt.sign({ sv: 0 }, env.JWT_SECRET, { subject: uid, algorithm: 'HS256' })}`,
    'Content-Type': 'application/json',
  });

  // 1. Admin-created high-value PO (> INR 50,000) blocked when no other active Admin exists.
  const deadlockRes = await fetch(`${baseUrl}/api/retail/purchase-orders`, {
    method: 'POST',
    headers: reqHeaders(admin1Id),
    body: JSON.stringify({
      storeId: store1Id,
      vendorId: vendor1Id,
      submit: true,
      items: [{ productId: prod2Id, orderedQty: 100 }], // 100 * 600 + 5% = 63,000 > 50,000
    }),
  });
  assert.equal(deadlockRes.status, 409);

  // Add second active Admin; high-value PO submission now succeeds and notifies admin2.
  usersDb.push({ _id: admin2Id, organizationId: orgRetail, name: 'Admin Two', role: 'admin', active: true, sessionVersion: 0, storeIds: [] });
  const highPoRes = await fetch(`${baseUrl}/api/retail/purchase-orders`, {
    method: 'POST',
    headers: reqHeaders(admin1Id),
    body: JSON.stringify({
      storeId: store1Id,
      vendorId: vendor1Id,
      submit: true,
      items: [{ productId: prod2Id, orderedQty: 100 }],
    }),
  });
  assert.equal(highPoRes.status, 201);
  const highPo = await highPoRes.json();

  // Notifications for admin2 show approval without querying IT Budget.
  const notifRes = await fetch(`${baseUrl}/api/notifications`, { headers: reqHeaders(admin2Id) });
  assert.equal(notifRes.status, 200);
  const notifs = await notifRes.json();
  assert.ok(notifs.some(n => n.id === `retail-po-approval:${highPo._id}`));

  // Self-approval blocked (403); admin2 approves (200).
  assert.equal((await fetch(`${baseUrl}/api/retail/purchase-orders/${highPo._id}/decision`, {
    method: 'POST', headers: reqHeaders(admin1Id), body: JSON.stringify({ action: 'approve' }),
  })).status, 403);
  assert.equal((await fetch(`${baseUrl}/api/retail/purchase-orders/${highPo._id}/decision`, {
    method: 'POST', headers: reqHeaders(admin2Id), body: JSON.stringify({ action: 'approve' }),
  })).status, 200);

  // 2. Buyer creates multi-line <= 50k draft PO for store1 (tracked milk 10L + rice 5.5kg), edits, submits; manager approves.
  const draftPo = await (await fetch(`${baseUrl}/api/retail/purchase-orders`, {
    method: 'POST',
    headers: reqHeaders(buyerId),
    body: JSON.stringify({
      storeId: store1Id,
      vendorId: vendor1Id,
      submit: false,
      items: [
        { productId: prod1Id, orderedQty: 10 },
        { productId: prod2Id, orderedQty: '5.500', unitCost: '100', taxPercent: '5' },
      ],
    }),
  })).json();
  assert.equal(draftPo.status, 'draft');
  assert.equal(draftPo.items.length, 2);

  const submittedPoRes = await fetch(`${baseUrl}/api/retail/purchase-orders/${draftPo._id}/submit`, {
    method: 'POST', headers: reqHeaders(buyerId), body: '{}',
  });
  assert.equal(submittedPoRes.status, 200);
  const lowPo = await submittedPoRes.json();
  assert.equal(lowPo.approvalRequiredRole, 'manager');
  assert.equal((await fetch(`${baseUrl}/api/retail/purchase-orders/${lowPo._id}/decision`, {
    method: 'POST', headers: reqHeaders(managerId), body: JSON.stringify({ action: 'approve' }),
  })).status, 200);

  // Store2 PO for store-access isolation tests.
  const store2Po = await (await fetch(`${baseUrl}/api/retail/purchase-orders`, {
    method: 'POST',
    headers: reqHeaders(buyerId),
    body: JSON.stringify({
      storeId: store2Id,
      vendorId: vendor1Id,
      submit: true,
      items: [{ productId: prod2Id, orderedQty: 2, unitCost: '100' }],
    }),
  })).json();
  assert.equal((await fetch(`${baseUrl}/api/retail/purchase-orders/${store2Po._id}/decision`, {
    method: 'POST', headers: reqHeaders(managerId), body: JSON.stringify({ action: 'approve' }),
  })).status, 403);
  assert.equal((await fetch(`${baseUrl}/api/retail/purchase-orders/${store2Po._id}/decision`, {
    method: 'POST', headers: reqHeaders(admin1Id), body: JSON.stringify({ action: 'approve' }),
  })).status, 200);

  // 3. Deactivate vendor & product & mutate catalogue price after approval:
  // new PO rejected, existing approved PO preserves historical cost & remains receivable!
  vendorsDb[0].active = false;
  productsDb[0].active = false;
  productsDb[0].purchasePricePaise = 9900;
  assert.equal((await fetch(`${baseUrl}/api/retail/purchase-orders`, {
    method: 'POST',
    headers: reqHeaders(buyerId),
    body: JSON.stringify({ storeId: store1Id, vendorId: vendor1Id, items: [{ productId: prod1Id, orderedQty: 5 }] }),
  })).status, 409);
  const poAfterPriceEdit = await (await fetch(`${baseUrl}/api/retail/purchase-orders/${lowPo._id}`, { headers: reqHeaders(managerId) })).json();
  assert.equal(poAfterPriceEdit.items[0].unitCostPaise, 5400); // Historical snapshot preserved!

  // 4. Simulate concurrent PO conflict BEFORE PO update -> cleanly fails 409 with zero lots/movements.
  simulateConcurrentPoConflict = true;
  const racePayload = {
    purchaseOrderId: lowPo._id,
    idempotencyKey: 'grn-race-1',
    receivedDate: '2026-12-08',
    items: [{
      poLineId: lowPo.items[0]._id,
      acceptedQty: 4,
      batches: [{ batchNumber: 'B1', expiryDate: '2026-12-20', acceptedQty: 4 }],
    }],
  };
  assert.equal((await fetch(`${baseUrl}/api/retail/grns`, {
    method: 'POST', headers: reqHeaders(staffId), body: JSON.stringify(racePayload),
  })).status, 409);
  assert.equal(lotsDb.length, 0);

  // 4b. Simulate crash AFTER PO.findOneAndUpdate adds appliedGrnIds, BEFORE grnDoc.poUpdated=true saves.
  failPoUpdatedGrnSave = true;
  const postPoCrashPayload = {
    purchaseOrderId: lowPo._id,
    idempotencyKey: 'grn-post-po-crash-1',
    receivedDate: '2026-12-08',
    items: [{
      poLineId: lowPo.items[0]._id,
      acceptedQty: 2,
      batches: [{ batchNumber: 'B0', expiryDate: '2026-12-20', acceptedQty: 2 }],
    }],
  };
  assert.equal((await fetch(`${baseUrl}/api/retail/grns`, {
    method: 'POST', headers: reqHeaders(staffId), body: JSON.stringify(postPoCrashPayload),
  })).status, 500);
  // Retrying same key finds grn._id in PO.appliedGrnIds -> skips PO update & finishes cleanly!
  const postPoRecover = await fetch(`${baseUrl}/api/retail/grns`, {
    method: 'POST', headers: reqHeaders(staffId), body: JSON.stringify(postPoCrashPayload),
  });
  assert.equal(postPoRecover.status, 201);
  assert.equal(posDb.find(p => p._id === lowPo._id).items[0].acceptedQty, 2);
  assert.equal(lotsDb.length, 1);
  assert.equal(movementsDb.length, 1);

  // 5. Simulate failure midway through InventoryLot creation (batch 1 created as pending_grn, crash on batch 2).
  failOnBatchCall = 2; // Call #1 was B0 above; call #2 is B1, so set to 3 to crash on B2!
  failOnBatchCall = 3;
  const crashPayload = {
    purchaseOrderId: lowPo._id,
    idempotencyKey: 'grn-recover-1',
    receivedDate: '2026-12-08',
    items: [{
      poLineId: lowPo.items[0]._id,
      acceptedQty: 5,
      damagedQty: 1,
      rejectedQty: 0,
      batches: [
        { batchNumber: 'B1', expiryDate: '2026-12-20', acceptedQty: 3 },
        { batchNumber: 'B2', expiryDate: '2026-12-25', acceptedQty: 2 },
      ],
    }],
  };
  const midCrashRes = await fetch(`${baseUrl}/api/retail/grns`, {
    method: 'POST', headers: reqHeaders(staffId), body: JSON.stringify(crashPayload),
  });
  assert.equal(midCrashRes.status, 500);
  assert.equal(lotsDb.length, 2); // B0 + B1 (pending_grn)
  assert.equal(lotsDb[1].status, 'pending_grn'); // Must NOT be active sellable stock!
  assert.equal(grnsDb.at(-1).status, 'processing'); // Must NOT be failed/discarded!
  assert.equal(grnsDb.at(-1).poUpdated, true);

  // Same key with DIFFERENT payload -> 409 conflict!
  assert.equal((await fetch(`${baseUrl}/api/retail/grns`, {
    method: 'POST',
    headers: reqHeaders(staffId),
    body: JSON.stringify({ ...crashPayload, notes: 'tampered' }),
  })).status, 409);

  // Simulate StockMovement crash during first reconcile, then final reconcile succeeds cleanly!
  failMovementOnce = true;
  assert.equal((await fetch(`${baseUrl}/api/retail/grns/${grnsDb.at(-1)._id}/reconcile`, {
    method: 'POST', headers: reqHeaders(admin1Id), body: '{}',
  })).status, 500);
  assert.equal(lotsDb.length, 3); // B0 + B1 + B2
  assert.equal(lotsDb[2].status, 'pending_grn');

  // Retry via same idempotencyKey completes without duplicating PO qty, lots, or movements!
  const recoveredRes = await fetch(`${baseUrl}/api/retail/grns`, {
    method: 'POST', headers: reqHeaders(staffId), body: JSON.stringify(crashPayload),
  });
  assert.equal(recoveredRes.status, 201);
  const recoveredGrn = await recoveredRes.json();
  assert.equal(recoveredGrn.status, 'completed');
  assert.equal('unitCostPaise' in recoveredGrn.items[0], false); // Staff cost redacted!
  assert.equal(lotsDb.length, 3);
  assert.ok(lotsDb.every(l => l.status === 'active'));
  assert.equal(movementsDb.length, 3);
  assert.equal(posDb.find(p => p._id === lowPo._id).items[0].acceptedQty, 7); // 2 (B0) + 5 (B1+B2), not doubled!
  assert.equal(posDb.find(p => p._id === lowPo._id).status, 'partially_received');

  // Replay completed idempotencyKey -> 200 with zero duplicates.
  const replayRes = await fetch(`${baseUrl}/api/retail/grns`, {
    method: 'POST', headers: reqHeaders(staffId), body: JSON.stringify(crashPayload),
  });
  assert.equal(replayRes.status, 200);
  assert.equal(lotsDb.length, 3);
  assert.equal(movementsDb.length, 3);

  // Verify damaged/rejected quantities did NOT add inventory lots or stock movements (only B0:2, B1:3, B2:2 = 7).
  assert.equal(lotsDb.reduce((s, l) => s + l.quantityOnHand, 0), 7);
  assert.equal(posDb.find(p => p._id === lowPo._id).items[0].damagedQty, 1);

  // Over-receiving > remaining (remaining milk = 2) -> 409
  assert.equal((await fetch(`${baseUrl}/api/retail/grns`, {
    method: 'POST',
    headers: reqHeaders(staffId),
    body: JSON.stringify({
      purchaseOrderId: lowPo._id,
      idempotencyKey: 'grn-over-1',
      receivedDate: '2026-12-08',
      items: [{ poLineId: lowPo.items[0]._id, acceptedQty: 3, batches: [{ batchNumber: 'B-OVER', expiryDate: '2026-12-25', acceptedQty: 3 }] }],
    }),
  })).status, 409);

  // Complete full remaining quantities across both lines -> PO transitions to received!
  const finalGrnRes = await fetch(`${baseUrl}/api/retail/grns`, {
    method: 'POST',
    headers: reqHeaders(staffId),
    body: JSON.stringify({
      purchaseOrderId: lowPo._id,
      idempotencyKey: 'grn-final-1',
      receivedDate: '2026-12-08',
      items: [
        { poLineId: lowPo.items[0]._id, acceptedQty: 1, rejectedQty: 1, batches: [{ batchNumber: 'B3', expiryDate: '2026-12-25', acceptedQty: 1 }] },
        { poLineId: lowPo.items[1]._id, acceptedQty: '5.500' },
      ],
    }),
  });
  assert.equal(finalGrnRes.status, 201);
  assert.equal(posDb.find(p => p._id === lowPo._id).status, 'received');

  // 6. Deactivated destination store blocks GRN even on approved PO.
  storesDb[0].active = false;
  assert.equal((await fetch(`${baseUrl}/api/retail/grns`, {
    method: 'POST',
    headers: reqHeaders(staffId),
    body: JSON.stringify({
      purchaseOrderId: lowPo._id,
      idempotencyKey: 'grn-inactive-store',
      receivedDate: '2026-12-08',
      items: [{ poLineId: lowPo.items[0]._id, acceptedQty: 1, batches: [{ batchNumber: 'B4', expiryDate: '2026-12-22', acceptedQty: 1 }] }],
    }),
  })).status, 409);

  // 7. Store Staff cannot access PO endpoint and cannot receive or view unassigned store2 POs.
  assert.equal((await fetch(`${baseUrl}/api/retail/purchase-orders`, { headers: reqHeaders(staffId) })).status, 403);
  assert.equal((await fetch(`${baseUrl}/api/retail/grns`, {
    method: 'POST',
    headers: reqHeaders(staffId),
    body: JSON.stringify({
      purchaseOrderId: store2Po._id,
      idempotencyKey: 'grn-unassigned-store',
      receivedDate: '2026-12-08',
      items: [{ poLineId: store2Po.items[0]._id, acceptedQty: 1 }],
    }),
  })).status, 403);
});
