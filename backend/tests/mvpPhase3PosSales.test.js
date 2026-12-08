import test from 'node:test';
import assert from 'node:assert/strict';
import jwt from 'jsonwebtoken';
import User from '../src/models/User.js';
import Organization from '../src/models/Organization.js';
import Store from '../src/models/Store.js';
import Product from '../src/models/Product.js';
import InventoryLot from '../src/models/InventoryLot.js';
import StockMovement from '../src/models/StockMovement.js';
import RetailAuditEvent from '../src/models/RetailAuditEvent.js';
import RetailSequence from '../src/models/RetailSequence.js';
import RetailSale from '../src/models/RetailSale.js';
import AuditEvent from '../src/models/AuditEvent.js';
import { computeTaxInclusiveLineAmounts } from '../src/utils/retailSaleRules.js';

process.env.MONGODB_URI ||= 'mongodb://127.0.0.1:27018/procureflow_test_mock';
process.env.JWT_SECRET ||= 'test-only-secret-not-for-production-use';
const { env } = await import('../src/config/env.js');
const { default: app } = await import('../src/app.js');

const orgId = '000000000000000000000a01';
const ownerId = '000000000000000000000a11';
const cashier1Id = '000000000000000000000a12';
const managerId = '000000000000000000000a13';
const store1Id = '000000000000000000000a21';
const store2Id = '000000000000000000000a22';
const prodSugarId = '000000000000000000000a31';
const prodCurdId = '000000000000000000000a32';
const prodInactiveId = '000000000000000000000a33';
const lotSugarId = '000000000000000000000a41';
const lotCurdId = '000000000000000000000a42';
const lotExpiredId = '000000000000000000000a43';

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

test('computeTaxInclusiveLineAmounts extracts included GST without adding tax twice', () => {
  // 1 unit @ Rs.105.00 inclusive of 5% tax => total 10500, included tax 500, taxable 10000
  assert.deepEqual(computeTaxInclusiveLineAmounts(1000, 10500, 500), {
    lineTaxablePaise: 10000,
    lineTaxIncludedPaise: 500,
    lineAmountPaise: 10500,
  });

  // 1.375 kg @ Rs.120.00 inclusive of 5% tax => 16500 total, 786 tax, 15714 taxable
  assert.deepEqual(computeTaxInclusiveLineAmounts(1375, 12000, 500), {
    lineTaxablePaise: 15714,
    lineTaxIncludedPaise: 786,
    lineAmountPaise: 16500,
  });

  // 0% tax
  assert.deepEqual(computeTaxInclusiveLineAmounts(2000, 4000, 0), {
    lineTaxablePaise: 8000,
    lineTaxIncludedPaise: 0,
    lineAmountPaise: 8000,
  });
});

test('Phase 3 POS API enforces tax-inclusive totals, oversell check, Cashier store isolation, cost redaction & dashboard', async t => {
  const usersDb = new Map([
    [ownerId, { _id: ownerId, organizationId: orgId, name: 'Shop Owner', role: 'admin', active: true, sessionVersion: 0, storeIds: [] }],
    [cashier1Id, { _id: cashier1Id, organizationId: orgId, name: 'Cashier One', role: 'employee', active: true, sessionVersion: 0, storeIds: [store1Id] }],
    [managerId, { _id: managerId, organizationId: orgId, name: 'Legacy Mgr', role: 'manager', active: true, sessionVersion: 0, storeIds: [store1Id] }],
  ]);

  const storesDb = [
    { _id: store1Id, organizationId: orgId, name: 'Main Store', code: 'MAIN', active: true },
    { _id: store2Id, organizationId: orgId, name: 'Branch Two', code: 'STR-02', active: true },
  ];
  const productsDb = [
    { _id: prodSugarId, organizationId: orgId, name: 'Refined Sugar', sku: 'SGR-1', unit: 'kg', purchasePricePaise: 4200, sellingPricePaise: 5250, taxRateBps: 500, trackBatchExpiry: false, active: true },
    { _id: prodCurdId, organizationId: orgId, name: 'Fresh Curd', sku: 'CRD-1', unit: 'pack', purchasePricePaise: 3000, sellingPricePaise: 4000, taxRateBps: 0, trackBatchExpiry: true, active: true },
    { _id: prodInactiveId, organizationId: orgId, name: 'Old Candy', sku: 'OLD-C', unit: 'pcs', purchasePricePaise: 500, sellingPricePaise: 1000, taxRateBps: 0, trackBatchExpiry: false, active: false },
  ];
  const lotsDb = [
    { _id: lotSugarId, organizationId: orgId, storeId: store1Id, productId: prodSugarId, unit: 'kg', unitCostPaise: 4200, status: 'active', isFencePlaceholder: false, quantityOnHand: 5, quantityOnHandMilli: 5000, fenceEpoch: 0, receivedAt: new Date('2026-12-01'), appliedDeductions: [] },
    { _id: lotCurdId, organizationId: orgId, storeId: store1Id, productId: prodCurdId, unit: 'pack', unitCostPaise: 3000, status: 'active', isFencePlaceholder: false, quantityOnHand: 4, quantityOnHandMilli: 4000, fenceEpoch: 0, expiryDate: new Date('2099-01-01'), receivedAt: new Date('2026-12-02'), appliedDeductions: [] },
    // Expired lot must NOT be counted or sold
    { _id: lotExpiredId, organizationId: orgId, storeId: store1Id, productId: prodCurdId, unit: 'pack', unitCostPaise: 3000, status: 'active', isFencePlaceholder: false, quantityOnHand: 10, quantityOnHandMilli: 10000, fenceEpoch: 0, expiryDate: new Date('2020-01-01'), receivedAt: new Date('2020-01-01'), appliedDeductions: [] },
  ];
  const salesDb = [];
  const movementsDb = [];
  let seq = 0;
  let idSeq = 1;
  const oid = p => `000000000000000000${p}${String(idSeq++).padStart(4, '0')}`;

  function wrapSale(raw) {
    return {
      ...raw,
      async save() {
        const idx = salesDb.findIndex(s => s._id === String(this._id));
        if (idx >= 0) salesDb[idx] = { ...this };
      },
      toObject() { return { ...this }; },
    };
  }

  t.mock.method(User, 'findById', async id => usersDb.get(String(id)) || null);
  t.mock.method(User, 'find', () => ({ select: async () => [] }));
  t.mock.method(Organization, 'findById', async () => ({ _id: orgId, name: 'G-Mart Shop', businessType: 'retail' }));
  t.mock.method(AuditEvent, 'create', async () => ({}));
  t.mock.method(RetailAuditEvent, 'create', async doc => ({ _id: oid('c0'), ...doc }));
  t.mock.method(Store, 'find', filter => query(
    storesDb.filter(s => !filter._id?.$in || filter._id.$in.map(String).includes(s._id)),
  ));
  t.mock.method(Store, 'findOne', async filter => storesDb.find(s => s._id === String(filter._id)) || null);
  t.mock.method(Product, 'find', filter => query(
    productsDb.filter(p => !filter._id?.$in || filter._id.$in.map(String).includes(p._id)),
  ));
  t.mock.method(RetailSequence, 'findOneAndUpdate', async () => ({ seq: ++seq }));

  t.mock.method(InventoryLot, 'find', filter => query(lotsDb.filter(l => {
    if (filter.storeId && !filter.storeId.$in && String(l.storeId) !== String(filter.storeId)) return false;
    if (filter.storeId?.$in && !filter.storeId.$in.map(String).includes(String(l.storeId))) return false;
    if (filter.productId?.$in && !filter.productId.$in.map(String).includes(String(l.productId))) return false;
    if (filter.status && l.status !== filter.status) return false;
    return l.quantityOnHandMilli > 0;
  })));
  t.mock.method(InventoryLot, 'findOne', async filter => {
    return lotsDb.find(l => l._id === String(filter._id) && l.appliedDeductions.some(d => d.key === filter['appliedDeductions.key'])) || null;
  });
  t.mock.method(InventoryLot, 'findOneAndUpdate', async (filter, update) => {
    const lot = lotsDb.find(l => l._id === String(filter._id));
    if (!lot) return null;
    if (filter['appliedDeductions.key']?.$ne && lot.appliedDeductions.some(d => d.key === filter['appliedDeductions.key'].$ne)) {
      return null;
    }
    const deduct = Math.abs(update.$inc?.quantityOnHandMilli || 0);
    if (lot.quantityOnHandMilli < deduct) return null;
    lot.quantityOnHandMilli -= deduct;
    lot.quantityOnHand = Math.round(lot.quantityOnHandMilli) / 1000;
    if (update.$push?.appliedDeductions) lot.appliedDeductions.push(update.$push.appliedDeductions);
    return lot;
  });
  t.mock.method(InventoryLot, 'updateOne', async () => ({ modifiedCount: 1 }));

  t.mock.method(StockMovement, 'create', async doc => {
    if (movementsDb.some(m => m.referenceId === String(doc.referenceId) && m.sourceLineKey === doc.sourceLineKey)) {
      const err = new Error('dup');
      err.code = 11000;
      throw err;
    }
    const created = { _id: oid('d0'), ...doc, referenceId: String(doc.referenceId) };
    movementsDb.push(created);
    return created;
  });

  t.mock.method(RetailSale, 'findOne', async filter => {
    const found = salesDb.find(s => (filter._id ? s._id === String(filter._id) : s.idempotencyKey === filter.idempotencyKey));
    return found ? wrapSale(found) : null;
  });
  t.mock.method(RetailSale, 'find', filter => query(salesDb.filter(s => {
    if (filter.storeId && !filter.storeId.$in && String(s.storeId) !== String(filter.storeId)) return false;
    if (filter.storeId?.$in && !filter.storeId.$in.map(String).includes(String(s.storeId))) return false;
    if (filter.status && s.status !== filter.status) return false;
    if (filter.saleDate && s.saleDate !== filter.saleDate) return false;
    if (Array.isArray(filter.$or)) {
      const matchesAny = filter.$or.some(cond => {
        if (cond.billNumber instanceof RegExp) return cond.billNumber.test(s.billNumber || '');
        if (cond.cashierName instanceof RegExp) return cond.cashierName.test(s.cashierName || '');
        if (cond.storeName instanceof RegExp) return cond.storeName.test(s.storeName || '');
        if (cond.storeCode instanceof RegExp) return cond.storeCode.test(s.storeCode || '');
        if (cond['items.productName'] instanceof RegExp) {
          return (s.items || []).some(i => cond['items.productName'].test(i.productName || ''));
        }
        if (cond['items.sku'] instanceof RegExp) {
          return (s.items || []).some(i => cond['items.sku'].test(i.sku || ''));
        }
        return false;
      });
      if (!matchesAny) return false;
    }
    return true;
  }).map(wrapSale)));
  t.mock.method(RetailSale, 'create', async doc => {
    const created = { createdAt: new Date(), ...doc, _id: String(doc._id) };
    salesDb.push(created);
    return wrapSale(created);
  });

  await withServer(async base => {
    // 1. Legacy manager role blocked (403)
    assert.equal((await fetch(`${base}/api/retail/sales`, {
      headers: { Cookie: makeCookie(managerId), Origin: env.APP_ORIGIN },
    })).status, 403);

    // 2. Cashier trying to bill unassigned store2 receives 403
    assert.equal((await fetch(`${base}/api/retail/sales`, {
      method: 'POST',
      headers: { Cookie: makeCookie(cashier1Id), 'Content-Type': 'application/json', Origin: env.APP_ORIGIN },
      body: JSON.stringify({
        idempotencyKey: 'sale-unauth-store',
        storeId: store2Id,
        cashTendered: '100.00',
        items: [{ productId: prodSugarId, qty: '1' }],
      }),
    })).status, 403);

    // 3. Overselling (asking 6 packs Curd when only 4 unexpired + 10 expired exist) returns 409 and creates no bill
    const oversellRes = await fetch(`${base}/api/retail/sales`, {
      method: 'POST',
      headers: { Cookie: makeCookie(cashier1Id), 'Content-Type': 'application/json', Origin: env.APP_ORIGIN },
      body: JSON.stringify({
        idempotencyKey: 'sale-oversell-1',
        storeId: store1Id,
        cashTendered: '500.00',
        items: [{ productId: prodCurdId, qty: 6 }],
      }),
    });
    assert.equal(oversellRes.status, 409);
    assert.equal(salesDb.length, 0);

    // 4. Short cash or non-cash rejected 400
    assert.equal((await fetch(`${base}/api/retail/sales`, {
      method: 'POST',
      headers: { Cookie: makeCookie(cashier1Id), 'Content-Type': 'application/json', Origin: env.APP_ORIGIN },
      body: JSON.stringify({
        idempotencyKey: 'sale-short-cash',
        storeId: store1Id,
        cashTendered: '10.00',
        items: [{ productId: prodSugarId, qty: '2' }],
      }),
    })).status, 400);

    // 5. Cashier completes valid cash checkout (client tampering sellingPricePaise is ignored!)
    // 2 kg Sugar @ 5250 paise (5% incl tax => 10500 total, 500 tax, 10000 taxable) + 1 pack Curd @ 4000 paise (0% tax) = 14500 total
    const validBody = {
      idempotencyKey: 'sale-cashier-ok-1',
      storeId: store1Id,
      paymentMethod: 'cash',
      cashTendered: '200.00',
      items: [
        { productId: prodSugarId, qty: '2.000', sellingPricePaise: 1 },
        { productId: prodCurdId, qty: 1 },
      ],
    };
    const billRes = await fetch(`${base}/api/retail/sales`, {
      method: 'POST',
      headers: { Cookie: makeCookie(cashier1Id), 'Content-Type': 'application/json', Origin: env.APP_ORIGIN },
      body: JSON.stringify(validBody),
    });
    assert.equal(billRes.status, 201);
    const bill = await billRes.json();
    assert.match(bill.billNumber, /^BILL-\d{4}-\d{4}$/);
    assert.equal(bill.billTotalPaise, 14500);
    assert.equal(bill.billTaxPaise, 500);
    assert.equal(bill.billSubtotalPaise, 14000);
    assert.equal(bill.cashTenderedPaise, 20000);
    assert.equal(bill.changeDuePaise, 5500);
    assert.equal(lotsDb[0].quantityOnHandMilli, 3000);
    assert.equal(lotsDb[1].quantityOnHandMilli, 3000);
    // Strict purchase cost & COGS redaction from Cashier
    const serialized = JSON.stringify(bill);
    assert.equal(serialized.includes('unitCostPaise'), false);
    assert.equal(serialized.includes('purchasePricePaise'), false);
    assert.equal(serialized.includes('lotAllocations'), false);

    // 6. Replay same key + same payload => 200 without deducting again; mismatch => 409
    const replayRes = await fetch(`${base}/api/retail/sales`, {
      method: 'POST',
      headers: { Cookie: makeCookie(cashier1Id), 'Content-Type': 'application/json', Origin: env.APP_ORIGIN },
      body: JSON.stringify(validBody),
    });
    assert.equal(replayRes.status, 200);
    assert.equal(lotsDb[0].quantityOnHandMilli, 3000);
    assert.equal((await fetch(`${base}/api/retail/sales`, {
      method: 'POST',
      headers: { Cookie: makeCookie(cashier1Id), 'Content-Type': 'application/json', Origin: env.APP_ORIGIN },
      body: JSON.stringify({ ...validBody, cashTendered: '250.00' }),
    })).status, 409);

    // 7. Sales history & Dashboard show live IST completed sales & bill count
    const dash = await (await fetch(`${base}/api/retail/dashboard`, {
      headers: { Cookie: makeCookie(cashier1Id), Origin: env.APP_ORIGIN },
    })).json();
    assert.equal(dash.todaySalesPaise, 14500);
    assert.equal(dash.todayBillsCount, 1);

    const history = await (await fetch(`${base}/api/retail/sales`, {
      headers: { Cookie: makeCookie(cashier1Id), Origin: env.APP_ORIGIN },
    })).json();
    assert.equal(history.summary.billsCount, 1);
    assert.equal(history.summary.totalSalesPaise, 14500);
    assert.equal(JSON.stringify(history).includes('unitCostPaise'), false);

    // Search with special regex characters executes safely without syntax crash
    const regexSearch = await (await fetch(`${base}/api/retail/sales?search=${encodeURIComponent('Sugar [1kg].*+')}`, {
      headers: { Cookie: makeCookie(cashier1Id), Origin: env.APP_ORIGIN },
    })).json();
    assert.equal(regexSearch.items.length, 0);

    const skuSearch = await (await fetch(`${base}/api/retail/sales?search=${encodeURIComponent('sgr-1')}`, {
      headers: { Cookie: makeCookie(cashier1Id), Origin: env.APP_ORIGIN },
    })).json();
    assert.equal(skuSearch.items.length, 1);
    assert.equal(skuSearch.summary.billsCount, 1);
  });
});
