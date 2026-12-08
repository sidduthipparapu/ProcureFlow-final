import test from 'node:test';
import assert from 'node:assert/strict';
import jwt from 'jsonwebtoken';
import User from '../src/models/User.js';
import Organization from '../src/models/Organization.js';
import Store from '../src/models/Store.js';
import Vendor from '../src/models/Vendor.js';
import Product from '../src/models/Product.js';
import RetailSequence from '../src/models/RetailSequence.js';
import GoodsReceipt from '../src/models/GoodsReceipt.js';
import InventoryLot from '../src/models/InventoryLot.js';
import StockMovement from '../src/models/StockMovement.js';
import RetailAuditEvent from '../src/models/RetailAuditEvent.js';
import AuditEvent from '../src/models/AuditEvent.js';

process.env.MONGODB_URI ||= 'mongodb://127.0.0.1:27018/procureflow_test_mock';
process.env.JWT_SECRET ||= 'test-only-secret-not-for-production-use';
const { env } = await import('../src/config/env.js');
const { default: app } = await import('../src/app.js');

const orgId = '000000000000000000000901';
const ownerId = '000000000000000000000911';
const cashierId = '000000000000000000000912';
const managerId = '000000000000000000000913';
const buyerId = '000000000000000000000914';
const store1Id = '000000000000000000000921';
const store2Id = '000000000000000000000922';
const vendorActiveId = '000000000000000000000931';
const vendorInactiveId = '000000000000000000000932';
const prodKgId = '000000000000000000000941';
const prodExpiryId = '000000000000000000000942';
const prodInactiveId = '000000000000000000000943';

function query(rows) {
  return {
    select() { return this; },
    sort() { return this; },
    limit() { return this; },
    lean: async () => rows,
    then(resolve, reject) { return Promise.resolve(rows).then(resolve, reject); },
  };
}

function makeCookie(userId) {
  const token = jwt.sign({ sub: userId, sv: 0 }, env.JWT_SECRET, { expiresIn: '1h', algorithm: 'HS256' });
  return `procureflow_session=${token}`;
}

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

test('Phase 2 Quick Stock Receiving enforces Owner-only RBAC, store rules, cost fallback, expiry checks, idempotency & legacy GRNs', async t => {
  const usersDb = new Map([
    [ownerId, { _id: ownerId, organizationId: orgId, name: 'Owner', role: 'admin', active: true, sessionVersion: 0, storeIds: [] }],
    [cashierId, { _id: cashierId, organizationId: orgId, name: 'Cashier', role: 'employee', active: true, sessionVersion: 0, storeIds: [store1Id] }],
    [managerId, { _id: managerId, organizationId: orgId, name: 'Manager', role: 'manager', active: true, sessionVersion: 0, storeIds: [store1Id] }],
    [buyerId, { _id: buyerId, organizationId: orgId, name: 'Buyer', role: 'procurement', active: true, sessionVersion: 0, storeIds: [] }],
  ]);

  let storesDb = [
    { _id: store1Id, organizationId: orgId, name: 'Main Store', code: 'MAIN', active: true },
  ];
  const vendorsDb = [
    { _id: vendorActiveId, organizationId: orgId, name: 'Fresh Farm Wholesale', active: true },
    { _id: vendorInactiveId, organizationId: orgId, name: 'Closed Wholesaler', active: false },
  ];
  const productsDb = [
    { _id: prodKgId, organizationId: orgId, name: 'Toor Dal', sku: 'DAL-1KG', unit: 'kg', purchasePricePaise: 12000, sellingPricePaise: 14500, trackBatchExpiry: false, active: true },
    { _id: prodExpiryId, organizationId: orgId, name: 'Fresh Curd 500ml', sku: 'CRD-500', unit: 'pack', purchasePricePaise: 3200, sellingPricePaise: 4000, trackBatchExpiry: true, active: true },
    { _id: prodInactiveId, organizationId: orgId, name: 'Old Biscuit', sku: 'OLD-1', unit: 'pcs', purchasePricePaise: 1000, sellingPricePaise: 1200, trackBatchExpiry: false, active: false },
  ];
  const grnsDb = [
    // Simulated legacy Stage 3 PO-linked receipt lacking receiptType field
    {
      _id: '000000000000000000000990',
      organizationId: orgId,
      grnNumber: 'GRN-2026-0001',
      idempotencyKey: 'legacy-po-grn-1',
      payloadHash: 'abc',
      purchaseOrderId: '000000000000000000000991',
      poNumber: 'RPO-2026-0001',
      storeId: store1Id,
      storeName: 'Main Store',
      storeCode: 'MAIN',
      vendorId: vendorActiveId,
      vendorName: 'Fresh Farm Wholesale',
      receivedDate: '2026-12-01',
      status: 'completed',
      processingStage: 'completed',
      poUpdated: true,
      receivedBy: ownerId,
      receivedByName: 'Owner',
      items: [{
        poLineId: '000000000000000000000992',
        productId: prodKgId,
        productName: 'Toor Dal',
        sku: 'DAL-1KG',
        unit: 'kg',
        unitCostPaise: 12000,
        acceptedQty: 5,
      }],
    },
  ];
  const lotsDb = [];
  const movementsDb = [];
  let seq = 0;
  let idSeq = 1;
  const oid = p => `000000000000000000${p}${String(idSeq++).padStart(4, '0')}`;

  function wrapGrn(raw) {
    return {
      ...raw,
      async save() {
        const idx = grnsDb.findIndex(g => g._id === this._id);
        if (idx >= 0) grnsDb[idx] = { ...this };
      },
      toObject() { return { ...this }; },
    };
  }

  t.mock.method(User, 'findById', async id => usersDb.get(String(id)) || null);
  t.mock.method(Organization, 'findById', async () => ({ _id: orgId, name: 'G-Mart Retail', businessType: 'retail' }));
  t.mock.method(AuditEvent, 'create', async () => ({}));
  t.mock.method(RetailAuditEvent, 'create', async doc => ({ _id: oid('60'), ...doc }));
  t.mock.method(Store, 'find', filter => query(storesDb.filter(s => String(s.organizationId) === String(filter.organizationId))));
  t.mock.method(Store, 'findOne', async filter => storesDb.find(s => String(s._id) === String(filter._id)) || null);
  t.mock.method(Vendor, 'findOne', async filter => vendorsDb.find(v => String(v._id) === String(filter._id)) || null);
  t.mock.method(Product, 'find', filter => query(productsDb.filter(p => (filter._id?.$in || []).map(String).includes(p._id))));
  t.mock.method(RetailSequence, 'findOneAndUpdate', async () => ({ seq: ++seq }));

  t.mock.method(GoodsReceipt, 'findOne', async filter => {
    const found = grnsDb.find(g => (filter._id ? g._id === String(filter._id) : g.idempotencyKey === filter.idempotencyKey));
    return found ? wrapGrn(found) : null;
  });
  t.mock.method(GoodsReceipt, 'find', filter => {
    let rows = [...grnsDb];
    if (filter.receiptType === 'quick_receive') {
      rows = rows.filter(g => g.receiptType === 'quick_receive');
    } else if (filter.receiptType?.$in) {
      rows = rows.filter(g => (g.receiptType || 'po_grn') === 'po_grn');
    }
    if (filter.storeId) rows = rows.filter(g => String(g.storeId) === String(filter.storeId));
    return query(rows.map(wrapGrn));
  });
  t.mock.method(GoodsReceipt, 'create', async doc => {
    if (grnsDb.some(g => g.idempotencyKey === doc.idempotencyKey)) {
      const err = new Error('dup');
      err.code = 11000;
      throw err;
    }
    const created = { _id: oid('70'), createdAt: new Date(), ...doc };
    grnsDb.push(created);
    return wrapGrn(created);
  });

  t.mock.method(InventoryLot, 'findOne', async filter => {
    return lotsDb.find(l => l.sourceGrnId === String(filter.sourceGrnId) && l.sourceLineKey === filter.sourceLineKey) || null;
  });
  t.mock.method(InventoryLot, 'findOneAndUpdate', async (filter, update) => {
    let lot = lotsDb.find(l => (filter._id ? l._id === filter._id : l.sourceGrnId === String(filter.sourceGrnId) && l.sourceLineKey === filter.sourceLineKey));
    if (!lot && update.$setOnInsert) {
      lot = { _id: oid('80'), ...update.$setOnInsert, sourceGrnId: String(update.$setOnInsert.sourceGrnId) };
      lotsDb.push(lot);
    } else if (lot && update.$set) {
      Object.assign(lot, update.$set);
    }
    return lot;
  });
  t.mock.method(StockMovement, 'create', async doc => {
    if (movementsDb.some(m => m.referenceId === String(doc.referenceId) && m.sourceLineKey === doc.sourceLineKey)) {
      const err = new Error('dup');
      err.code = 11000;
      throw err;
    }
    const created = { _id: oid('90'), ...doc, referenceId: String(doc.referenceId) };
    movementsDb.push(created);
    return created;
  });

  await withServer(async base => {
    // 1. Cashier, Manager, and Buyer receive 403 on Quick Stock Receiving routes (strictly Owner-only)
    for (const uid of [cashierId, managerId, buyerId]) {
      for (const [method, url] of [
        ['GET', `${base}/api/retail/quick-receipts`],
        ['POST', `${base}/api/retail/quick-receipts`],
        ['POST', `${base}/api/retail/quick-receipts/000000000000000000000990/reconcile`],
      ]) {
        const res = await fetch(url, {
          method,
          headers: { Cookie: makeCookie(uid), 'Content-Type': 'application/json', Origin: env.APP_ORIGIN },
          body: method === 'POST' ? '{}' : undefined,
        });
        assert.equal(res.status, 403, `Expected 403 for user ${uid} on ${method} ${url}`);
      }
    }

    // 2. Cashier also gets 403 on supplier directory
    assert.equal((await fetch(`${base}/api/retail/vendors`, {
      headers: { Cookie: makeCookie(cashierId), Origin: env.APP_ORIGIN },
    })).status, 403);

    // 3. Inactive supplier & inactive product & expired/missing batch are rejected
    assert.equal((await fetch(`${base}/api/retail/quick-receipts`, {
      method: 'POST',
      headers: { Cookie: makeCookie(ownerId), 'Content-Type': 'application/json', Origin: env.APP_ORIGIN },
      body: JSON.stringify({
        idempotencyKey: 'qr-bad-vendor',
        vendorId: vendorInactiveId,
        receivedDate: '2026-12-08',
        items: [{ productId: prodKgId, qty: '2.5' }],
      }),
    })).status, 409);

    assert.equal((await fetch(`${base}/api/retail/quick-receipts`, {
      method: 'POST',
      headers: { Cookie: makeCookie(ownerId), 'Content-Type': 'application/json', Origin: env.APP_ORIGIN },
      body: JSON.stringify({
        idempotencyKey: 'qr-bad-prod',
        vendorId: vendorActiveId,
        receivedDate: '2026-12-08',
        items: [{ productId: prodInactiveId, qty: '2' }],
      }),
    })).status, 409);

    assert.equal((await fetch(`${base}/api/retail/quick-receipts`, {
      method: 'POST',
      headers: { Cookie: makeCookie(ownerId), 'Content-Type': 'application/json', Origin: env.APP_ORIGIN },
      body: JSON.stringify({
        idempotencyKey: 'qr-expired',
        vendorId: vendorActiveId,
        receivedDate: '2026-12-08',
        items: [{ productId: prodExpiryId, qty: '2', batchNumber: 'CRD-1', expiryDate: '2026-12-01' }],
      }),
    })).status, 400);

    // Discrete unit decimal rejected
    assert.equal((await fetch(`${base}/api/retail/quick-receipts`, {
      method: 'POST',
      headers: { Cookie: makeCookie(ownerId), 'Content-Type': 'application/json', Origin: env.APP_ORIGIN },
      body: JSON.stringify({
        idempotencyKey: 'qr-bad-unit',
        vendorId: vendorActiveId,
        receivedDate: '2026-12-08',
        items: [{ productId: prodExpiryId, qty: '1.5', batchNumber: 'CRD-1', expiryDate: '2027-01-15' }],
      }),
    })).status, 400);

    // 4. Single-store valid multi-product receipt: fractional kg w/ cost fallback + expiry pack w/ custom cost
    const validPayload = {
      idempotencyKey: 'qr-ok-1',
      vendorId: vendorActiveId,
      receivedDate: '2026-12-08',
      deliveryReference: 'BILL-101',
      items: [
        { productId: prodKgId, qty: '2.375' },
        { productId: prodExpiryId, qty: '3', unitCost: '34.50', batchNumber: 'BATCH-A', expiryDate: '2027-02-01' },
      ],
    };
    const okRes = await fetch(`${base}/api/retail/quick-receipts`, {
      method: 'POST',
      headers: { Cookie: makeCookie(ownerId), 'Content-Type': 'application/json', Origin: env.APP_ORIGIN },
      body: JSON.stringify(validPayload),
    });
    assert.equal(okRes.status, 201);
    const okBody = await okRes.json();
    assert.equal(okBody.receiptType, 'quick_receive');
    assert.match(okBody.grnNumber, /^RCV-\d{4}-\d{4}$/);
    assert.equal(okBody.storeCode, 'MAIN');
    // 2.375 * 12000 = 28500 paise; 3 * 3450 = 10350 paise -> total 38850 paise
    assert.equal(okBody.totalCostPaise, 38850);
    // Product catalog price was NOT silently altered
    assert.equal(productsDb[1].purchasePricePaise, 3200);
    assert.equal(lotsDb.length, 2);
    assert.equal(movementsDb.length, 2);

    // 5. Same idempotencyKey + same payload replays 200 without new lots/movements
    const replayRes = await fetch(`${base}/api/retail/quick-receipts`, {
      method: 'POST',
      headers: { Cookie: makeCookie(ownerId), 'Content-Type': 'application/json', Origin: env.APP_ORIGIN },
      body: JSON.stringify(validPayload),
    });
    assert.equal(replayRes.status, 200);
    assert.equal(lotsDb.length, 2);
    assert.equal(movementsDb.length, 2);

    // 6. Same idempotencyKey + different payload returns 409
    const conflictRes = await fetch(`${base}/api/retail/quick-receipts`, {
      method: 'POST',
      headers: { Cookie: makeCookie(ownerId), 'Content-Type': 'application/json', Origin: env.APP_ORIGIN },
      body: JSON.stringify({
        ...validPayload,
        items: [{ productId: prodKgId, qty: '3.000' }],
      }),
    });
    assert.equal(conflictRes.status, 409);

    // 7. Multi-store requires explicit storeId and preserves actual stored store codes
    storesDb = [
      { _id: store1Id, organizationId: orgId, name: 'Main Supermarket (STR-01)', code: 'STR-02', active: true },
      { _id: store2Id, organizationId: orgId, name: 'Express Branch', code: 'STR-01', active: true },
    ];
    const missingStoreRes = await fetch(`${base}/api/retail/quick-receipts`, {
      method: 'POST',
      headers: { Cookie: makeCookie(ownerId), 'Content-Type': 'application/json', Origin: env.APP_ORIGIN },
      body: JSON.stringify({
        idempotencyKey: 'qr-multi-missing',
        vendorId: vendorActiveId,
        receivedDate: '2026-12-08',
        items: [{ productId: prodKgId, qty: '1' }],
      }),
    });
    assert.equal(missingStoreRes.status, 400);

    const explicitStoreRes = await fetch(`${base}/api/retail/quick-receipts`, {
      method: 'POST',
      headers: { Cookie: makeCookie(ownerId), 'Content-Type': 'application/json', Origin: env.APP_ORIGIN },
      body: JSON.stringify({
        idempotencyKey: 'qr-multi-ok',
        storeId: store1Id,
        vendorId: vendorActiveId,
        receivedDate: '2026-12-08',
        items: [{ productId: prodKgId, qty: '1.5' }],
      }),
    });
    assert.equal(explicitStoreRes.status, 201);
    const multiBody = await explicitStoreRes.json();
    assert.equal(multiBody.storeCode, 'STR-02');
    assert.equal(multiBody.storeName, 'Main Supermarket (STR-01)');

    // 8. Default GET /api/retail/grns (without query or even with receiptType=quick_receive) returns ONLY PO-based GRNs (including legacy receipts missing receiptType)
    const quickList = await (await fetch(`${base}/api/retail/quick-receipts`, {
      headers: { Cookie: makeCookie(ownerId), Origin: env.APP_ORIGIN },
    })).json();
    assert.equal(quickList.length, 2);
    assert.ok(quickList.every(r => r.receiptType === 'quick_receive'));

    const defaultGrnList = await (await fetch(`${base}/api/retail/grns`, {
      headers: { Cookie: makeCookie(ownerId), Origin: env.APP_ORIGIN },
    })).json();
    assert.equal(defaultGrnList.length, 1);
    assert.equal(defaultGrnList[0].receiptType, 'po_grn');
    assert.equal(defaultGrnList[0].grnNumber, 'GRN-2026-0001');

    const filteredAttemptGrnList = await (await fetch(`${base}/api/retail/grns?receiptType=quick_receive`, {
      headers: { Cookie: makeCookie(ownerId), Origin: env.APP_ORIGIN },
    })).json();
    assert.equal(filteredAttemptGrnList.length, 1);
    assert.equal(filteredAttemptGrnList[0].receiptType, 'po_grn');
    assert.equal(filteredAttemptGrnList[0].grnNumber, 'GRN-2026-0001');

    // Legacy PO-GRN reconcile endpoint rejects quick receipt cleanly
    assert.equal((await fetch(`${base}/api/retail/grns/${okBody._id}/reconcile`, {
      method: 'POST',
      headers: { Cookie: makeCookie(ownerId), 'Content-Type': 'application/json', Origin: env.APP_ORIGIN },
      body: '{}',
    })).status, 409);
  });
});

test('GoodsReceipt schema still enforces PO fields when receiptType defaults to po_grn', () => {
  const poMissingDoc = new GoodsReceipt({
    organizationId: orgId,
    grnNumber: 'GRN-2026-0099',
    idempotencyKey: 'k1',
    payloadHash: 'h1',
    storeId: store1Id,
    storeName: 'Main Store',
    storeCode: 'MAIN',
    vendorId: vendorActiveId,
    vendorName: 'Fresh Farm',
    receivedDate: '2026-12-08',
    receivedBy: ownerId,
    receivedByName: 'Owner',
    items: [{
      productId: prodKgId,
      productName: 'Toor Dal',
      sku: 'DAL-1KG',
      unit: 'kg',
      unitCostPaise: 12000,
      receivedQty: 1,
      acceptedQty: 1,
    }],
  });
  const err = poMissingDoc.validateSync();
  assert.ok(err?.errors?.purchaseOrderId);
  assert.ok(err?.errors?.poNumber);
  assert.ok(err?.errors?.['items.0.poLineId']);

  const quickDoc = new GoodsReceipt({
    organizationId: orgId,
    receiptType: 'quick_receive',
    grnNumber: 'RCV-2026-0001',
    idempotencyKey: 'k2',
    payloadHash: 'h2',
    storeId: store1Id,
    storeName: 'Main Store',
    storeCode: 'MAIN',
    vendorId: vendorActiveId,
    vendorName: 'Fresh Farm',
    receivedDate: '2026-12-08',
    receivedBy: ownerId,
    receivedByName: 'Owner',
    items: [{
      productId: prodKgId,
      productName: 'Toor Dal',
      sku: 'DAL-1KG',
      unit: 'kg',
      unitCostPaise: 12000,
      receivedQty: 1,
      acceptedQty: 1,
    }],
  });
  assert.equal(quickDoc.validateSync(), undefined);
});
