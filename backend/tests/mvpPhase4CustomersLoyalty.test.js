import test from 'node:test';
import assert from 'node:assert/strict';
import jwt from 'jsonwebtoken';
import User from '../src/models/User.js';
import Organization from '../src/models/Organization.js';
import Store from '../src/models/Store.js';
import Product from '../src/models/Product.js';
import Customer from '../src/models/Customer.js';
import LoyaltyTransaction from '../src/models/LoyaltyTransaction.js';
import InventoryLot from '../src/models/InventoryLot.js';
import StockMovement from '../src/models/StockMovement.js';
import RetailAuditEvent from '../src/models/RetailAuditEvent.js';
import RetailSequence from '../src/models/RetailSequence.js';
import RetailSale from '../src/models/RetailSale.js';
import AuditEvent from '../src/models/AuditEvent.js';
import {
  resolveLoyaltyRules,
  computeMaxRedeemPoints,
  computeLoyaltyPointsEarned,
} from '../src/utils/retailCustomerRules.js';

process.env.MONGODB_URI ||= 'mongodb://127.0.0.1:27018/procureflow_test_mock';
process.env.JWT_SECRET ||= 'test-only-secret-not-for-production-use';
const { env } = await import('../src/config/env.js');
const { default: app } = await import('../src/app.js');

const orgId = '000000000000000000000b01';
const ownerId = '000000000000000000000b11';
const cashierAId = '000000000000000000000b12';
const store1Id = '000000000000000000000b21';
const store2Id = '000000000000000000000b22';
const prodId = '000000000000000000000b31';
const lotId = '000000000000000000000b41';
const custId = '000000000000000000000b51';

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

test('Loyalty defaults missing settings to enabled: false and computes approved earn/redeem rules cleanly', () => {
  const missingRules = resolveLoyaltyRules({ _id: orgId, name: 'Legacy Shop' });
  assert.equal(missingRules.enabled, false);
  assert.equal(missingRules.paisePerPointEarned, 10000);
  assert.equal(missingRules.pointValuePaise, 100);
  assert.equal(missingRules.minRedeemPoints, 10);
  assert.equal(missingRules.maxRedeemPercentBps, 5000);

  // Disabled loyalty never earns or allows redemption
  assert.equal(computeLoyaltyPointsEarned(45000, missingRules), 0);
  assert.equal(computeMaxRedeemPoints(45000, missingRules), 0);

  const enabledRules = { ...missingRules, enabled: true };
  // Rs. 380 net paid -> 3 points (1 pt per Rs. 100)
  assert.equal(computeLoyaltyPointsEarned(38000, enabledRules), 3);
  // Rs. 400 bill -> max 50% = Rs. 200 -> 200 points
  assert.equal(computeMaxRedeemPoints(40000, enabledRules), 200);
});

test('Phase 4 Customers & Loyalty API enforces RBAC, disabled default, idempotent adjustments, tax preservation & Cashier isolation', async t => {
  const usersDb = new Map([
    [ownerId, { _id: ownerId, organizationId: orgId, name: 'Owner', role: 'admin', active: true, sessionVersion: 0, storeIds: [] }],
    [cashierAId, { _id: cashierAId, organizationId: orgId, name: 'Cashier A', role: 'employee', active: true, sessionVersion: 0, storeIds: [store1Id] }],
  ]);

  let orgDoc = { _id: orgId, name: 'Local Grocery', businessType: 'retail' }; // Intentionally omits retailLoyaltyRules!
  const storesDb = [
    { _id: store1Id, organizationId: orgId, name: 'Main Store', code: 'MAIN', active: true },
    { _id: store2Id, organizationId: orgId, name: 'Branch Two', code: 'BR-2', active: true },
  ];
  const productsDb = [
    { _id: prodId, organizationId: orgId, name: 'Olive Oil 1L', sku: 'OIL-1', unit: 'bottle', purchasePricePaise: 15000, sellingPricePaise: 21000, taxRateBps: 500, trackBatchExpiry: false, active: true },
  ];
  const lotsDb = [
    { _id: lotId, organizationId: orgId, storeId: store1Id, productId: prodId, unit: 'bottle', unitCostPaise: 15000, status: 'active', isFencePlaceholder: false, quantityOnHand: 20, quantityOnHandMilli: 20000, fenceEpoch: 0, receivedAt: new Date('2026-12-01'), appliedDeductions: [] },
  ];
  const customersDb = [
    { _id: custId, organizationId: orgId, name: 'Ramesh', nameKey: 'ramesh', mobile: '9876543210', mobileKey: '9876543210', active: true, pointsBalance: 0, lifetimeEarnedPoints: 0, lifetimeRedeemedPoints: 0, appliedLoyaltyOps: [], createdBy: ownerId, createdByName: 'Owner', createdAt: new Date(), updatedAt: new Date() },
  ];
  const loyaltyTxnsDb = [];
  const salesDb = [
    // Historical Store 2 sale for same customer (Cashier A must NOT see this in spend/history!)
    {
      _id: '000000000000000000000b99',
      organizationId: orgId,
      storeId: store2Id,
      storeName: 'Branch Two',
      storeCode: 'BR-2',
      billNumber: 'BILL-2026-0001',
      idempotencyKey: 'old-b2',
      payloadHash: 'h',
      saleDate: '2026-12-01',
      paymentMethod: 'cash',
      billSubtotalPaise: 10000,
      billTaxPaise: 0,
      billTotalPaise: 10000,
      customerId: custId,
      customerName: 'Ramesh',
      customerMobile: '9876543210',
      amountPayablePaise: 10000,
      cashTenderedPaise: 10000,
      changeDuePaise: 0,
      status: 'completed',
      cashierId: ownerId,
      cashierName: 'Owner',
      cashierRole: 'admin',
      items: [{ productId: prodId, productName: 'Olive Oil 1L', sku: 'OIL-1', unit: 'bottle', qty: 1, qtyMilli: 1000, sellingPricePaise: 10000, taxRateBps: 0, lineTaxablePaise: 10000, lineTaxIncludedPaise: 0, lineAmountPaise: 10000, lotAllocations: [{ unitCostPaise: 15000 }] }],
      createdAt: new Date('2026-12-01'),
    },
  ];
  const movementsDb = [];
  let seq = 10;
  let idSeq = 1;
  const oid = p => `000000000000000000${p}${String(idSeq++).padStart(4, '0')}`;

  function wrapDoc(raw, db) {
    return {
      ...raw,
      async save() {
        const idx = db.findIndex(x => x._id === String(this._id));
        if (idx >= 0) db[idx] = { ...this };
      },
      toObject() { return { ...this }; },
    };
  }

  t.mock.method(User, 'findById', async id => usersDb.get(String(id)) || null);
  t.mock.method(Organization, 'findById', async () => orgDoc);
  t.mock.method(Organization, 'findByIdAndUpdate', async (id, update) => {
    orgDoc = { ...orgDoc, ...update.$set };
    return orgDoc;
  });
  t.mock.method(AuditEvent, 'create', async () => ({}));
  t.mock.method(RetailAuditEvent, 'create', async doc => ({ _id: oid('c0'), ...doc }));
  t.mock.method(Store, 'find', filter => query(storesDb.filter(s => !filter._id?.$in || filter._id.$in.map(String).includes(s._id))));
  t.mock.method(Store, 'findOne', async filter => storesDb.find(s => s._id === String(filter._id)) || null);
  t.mock.method(Product, 'find', filter => query(productsDb.filter(p => !filter._id?.$in || filter._id.$in.map(String).includes(p._id))));
  t.mock.method(RetailSequence, 'findOneAndUpdate', async () => ({ seq: ++seq }));

  t.mock.method(Customer, 'findOne', async filter => {
    const found = customersDb.find(c => {
      if (filter._id && c._id !== String(filter._id)) return false;
      if (filter['appliedLoyaltyOps.key'] && !c.appliedLoyaltyOps.some(o => o.key === filter['appliedLoyaltyOps.key'])) return false;
      return true;
    });
    return found ? wrapDoc(found, customersDb) : null;
  });
  t.mock.method(Customer, 'find', () => query(customersDb.map(c => wrapDoc(c, customersDb))));
  t.mock.method(Customer, 'findOneAndUpdate', async (filter, update) => {
    const idx = customersDb.findIndex(c => c._id === String(filter._id));
    if (idx < 0) return null;
    const c = customersDb[idx];
    if (filter.pointsBalance?.$gte !== undefined && c.pointsBalance < filter.pointsBalance.$gte) return null;
    if (filter['appliedLoyaltyOps.key']?.$ne && c.appliedLoyaltyOps.some(o => o.key === filter['appliedLoyaltyOps.key'].$ne)) return null;
    if (update.$inc) {
      c.pointsBalance += update.$inc.pointsBalance || 0;
      c.lifetimeEarnedPoints += update.$inc.lifetimeEarnedPoints || 0;
      c.lifetimeRedeemedPoints += update.$inc.lifetimeRedeemedPoints || 0;
    }
    if (update.$push?.appliedLoyaltyOps) c.appliedLoyaltyOps.push(update.$push.appliedLoyaltyOps);
    if (update.$set) Object.assign(c, update.$set);
    return wrapDoc(c, customersDb);
  });
  t.mock.method(Customer, 'updateOne', async (filter, update) => {
    const c = customersDb.find(x => x._id === String(filter._id));
    if (c && update.$set?.['appliedLoyaltyOps.$.status']) {
      const op = c.appliedLoyaltyOps.find(o => o.key === filter['appliedLoyaltyOps.key']);
      if (op) op.status = update.$set['appliedLoyaltyOps.$.status'];
    }
    return { modifiedCount: 1 };
  });

  t.mock.method(LoyaltyTransaction, 'findOne', async filter => {
    const found = loyaltyTxnsDb.find(x => (filter.idempotencyKey ? x.idempotencyKey === filter.idempotencyKey : (x.saleId === String(filter.saleId) && x.type === filter.type)));
    return found ? { ...found } : null;
  });
  t.mock.method(LoyaltyTransaction, 'find', filter => query(loyaltyTxnsDb.filter(x => {
    if (String(x.customerId) !== String(filter.customerId)) return false;
    if (Array.isArray(filter.$or)) {
      const ok = filter.$or.some(cond => (cond.storeId === null && x.storeId === null) || (cond.storeId?.$in && x.storeId && cond.storeId.$in.map(String).includes(String(x.storeId))));
      if (!ok) return false;
    }
    return true;
  })));
  t.mock.method(LoyaltyTransaction, 'create', async doc => {
    const created = { _id: oid('e0'), ...doc, saleId: doc.saleId ? String(doc.saleId) : null };
    loyaltyTxnsDb.push(created);
    return created;
  });
  t.mock.method(LoyaltyTransaction, 'exists', async filter => {
    const found = loyaltyTxnsDb.find(x => (filter.saleId ? (x.saleId === String(filter.saleId) && x.type === filter.type) : x.idempotencyKey === filter.idempotencyKey));
    return found ? { _id: found._id } : null;
  });

  t.mock.method(InventoryLot, 'find', filter => query(lotsDb.filter(l => String(l.storeId) === String(filter.storeId))));
  t.mock.method(InventoryLot, 'findOne', async () => null);
  t.mock.method(InventoryLot, 'findOneAndUpdate', async (filter, update) => {
    const lot = lotsDb.find(l => l._id === String(filter._id));
    const deduct = Math.abs(update.$inc?.quantityOnHandMilli || 0);
    if (!lot || lot.quantityOnHandMilli < deduct) return null;
    lot.quantityOnHandMilli -= deduct;
    lot.quantityOnHand = lot.quantityOnHandMilli / 1000;
    return lot;
  });
  t.mock.method(InventoryLot, 'updateOne', async () => ({ modifiedCount: 1 }));
  t.mock.method(StockMovement, 'create', async doc => {
    const created = { _id: oid('f0'), ...doc };
    movementsDb.push(created);
    return created;
  });

  t.mock.method(RetailSale, 'findOne', async filter => {
    const found = salesDb.find(s => (filter._id ? s._id === String(filter._id) : s.idempotencyKey === filter.idempotencyKey));
    return found ? wrapDoc(found, salesDb) : null;
  });
  t.mock.method(RetailSale, 'find', filter => query(salesDb.filter(s => {
    if (filter.storeId?.$in && !filter.storeId.$in.map(String).includes(String(s.storeId))) return false;
    if (filter.customerId) {
      if (filter.customerId.$in) {
        if (!filter.customerId.$in.map(String).includes(String(s.customerId))) return false;
      } else if (String(s.customerId) !== String(filter.customerId)) {
        return false;
      }
    }
    if (filter.status && s.status !== filter.status) return false;
    return true;
  }).map(s => wrapDoc(s, salesDb))));
  t.mock.method(RetailSale, 'create', async doc => {
    const created = { createdAt: new Date(), ...doc, _id: String(doc._id), customerId: doc.customerId ? String(doc.customerId) : null };
    salesDb.push(created);
    return wrapDoc(created, salesDb);
  });
  t.mock.method(RetailSale, 'exists', async filter => {
    const found = salesDb.find(s => s._id === String(filter._id) && s.status === filter.status);
    return found ? { _id: found._id } : null;
  });

  await withServer(async base => {
    // 1. Default loyalty settings missing => enabled: false; Cashiers get 403 on settings/adjust/edit
    const settings = await (await fetch(`${base}/api/retail/loyalty/settings`, {
      headers: { Cookie: makeCookie(cashierAId), Origin: env.APP_ORIGIN },
    })).json();
    assert.equal(settings.enabled, false);

    assert.equal((await fetch(`${base}/api/retail/loyalty/settings`, {
      method: 'PUT',
      headers: { Cookie: makeCookie(cashierAId), 'Content-Type': 'application/json', Origin: env.APP_ORIGIN },
      body: JSON.stringify({ enabled: true }),
    })).status, 403);

    assert.equal((await fetch(`${base}/api/retail/customers/${custId}/points`, {
      method: 'POST',
      headers: { Cookie: makeCookie(cashierAId), 'Content-Type': 'application/json', Origin: env.APP_ORIGIN },
      body: JSON.stringify({ idempotencyKey: 'c-deny', direction: 'add', points: 10, reason: 'test' }),
    })).status, 403);

    // 2. When loyalty disabled: customer can still attach to bill (no points earned/redeemed), redeem > 0 blocked 409
    assert.equal((await fetch(`${base}/api/retail/sales`, {
      method: 'POST',
      headers: { Cookie: makeCookie(cashierAId), 'Content-Type': 'application/json', Origin: env.APP_ORIGIN },
      body: JSON.stringify({
        idempotencyKey: 's-disabled-redeem',
        storeId: store1Id,
        customerId: custId,
        redeemPoints: 10,
        cashTendered: '210.00',
        items: [{ productId: prodId, qty: 1 }],
      }),
    })).status, 409);

    const noLoyaltySale = await (await fetch(`${base}/api/retail/sales`, {
      method: 'POST',
      headers: { Cookie: makeCookie(cashierAId), 'Content-Type': 'application/json', Origin: env.APP_ORIGIN },
      body: JSON.stringify({
        idempotencyKey: 's-disabled-attach',
        storeId: store1Id,
        customerId: custId,
        cashTendered: '210.00',
        items: [{ productId: prodId, qty: 1 }],
      }),
    })).json();
    assert.equal(noLoyaltySale.customerId, custId);
    assert.equal(noLoyaltySale.pointsEarned, 0);
    assert.equal(loyaltyTxnsDb.length, 0);

    // 3. Cashier customer profile sees ONLY Store 1 spend (21000) and hides Store 2 bill + hides purchase costs; Owner sees both (31000)
    const cashierDetail = await (await fetch(`${base}/api/retail/customers/${custId}`, {
      headers: { Cookie: makeCookie(cashierAId), Origin: env.APP_ORIGIN },
    })).json();
    assert.equal(cashierDetail.customer.billsCount, 1);
    assert.equal(cashierDetail.customer.totalSpentPaise, 21000);
    assert.equal(JSON.stringify(cashierDetail).includes('unitCostPaise'), false);

    const ownerDetail = await (await fetch(`${base}/api/retail/customers/${custId}`, {
      headers: { Cookie: makeCookie(ownerId), Origin: env.APP_ORIGIN },
    })).json();
    assert.equal(ownerDetail.customer.billsCount, 2);
    assert.equal(ownerDetail.customer.totalSpentPaise, 31000);

    // 4. Owner adjusts points idempotently (replay -> 200, conflict -> 409) and activates loyalty
    const adjPayload = { idempotencyKey: 'adj-owner-1', direction: 'add', points: 50, reason: 'Opening goodwill' };
    const adjRes = await fetch(`${base}/api/retail/customers/${custId}/points`, {
      method: 'POST',
      headers: { Cookie: makeCookie(ownerId), 'Content-Type': 'application/json', Origin: env.APP_ORIGIN },
      body: JSON.stringify(adjPayload),
    });
    assert.equal(adjRes.status, 201);
    assert.equal((await adjRes.json()).customer.pointsBalance, 50);

    const adjReplay = await fetch(`${base}/api/retail/customers/${custId}/points`, {
      method: 'POST',
      headers: { Cookie: makeCookie(ownerId), 'Content-Type': 'application/json', Origin: env.APP_ORIGIN },
      body: JSON.stringify(adjPayload),
    });
    assert.equal(adjReplay.status, 200);
    assert.equal(customersDb[0].pointsBalance, 50);

    assert.equal((await fetch(`${base}/api/retail/customers/${custId}/points`, {
      method: 'POST',
      headers: { Cookie: makeCookie(ownerId), 'Content-Type': 'application/json', Origin: env.APP_ORIGIN },
      body: JSON.stringify({ ...adjPayload, points: 99 }),
    })).status, 409);

    assert.equal((await fetch(`${base}/api/retail/loyalty/settings`, {
      method: 'PUT',
      headers: { Cookie: makeCookie(ownerId), 'Content-Type': 'application/json', Origin: env.APP_ORIGIN },
      body: JSON.stringify({ enabled: true }),
    })).status, 200);

    // 5. Enabled POS bill: 2 bottles @ Rs.210 = Rs.420 (20000 taxable, 2000 tax), redeem 20 pts (-Rs.20) => net Rs.400 => earn 4 pts!
    const loyaltyBillRes = await fetch(`${base}/api/retail/sales`, {
      method: 'POST',
      headers: { Cookie: makeCookie(cashierAId), 'Content-Type': 'application/json', Origin: env.APP_ORIGIN },
      body: JSON.stringify({
        idempotencyKey: 's-loyalty-1',
        storeId: store1Id,
        customerId: custId,
        redeemPoints: 20,
        cashTendered: '400.00',
        items: [{ productId: prodId, qty: 2 }],
      }),
    });
    assert.equal(loyaltyBillRes.status, 201);
    const lBill = await loyaltyBillRes.json();
    assert.equal(lBill.billTotalPaise, 42000);
    assert.equal(lBill.billTaxPaise, 2000); // Phase 3 tax extraction strictly unchanged!
    assert.equal(lBill.loyaltyDiscountPaise, 2000);
    assert.equal(lBill.amountPayablePaise, 40000);
    assert.equal(lBill.pointsEarned, 4); // 40000 / 10000 = 4 pts
    assert.equal(customersDb[0].pointsBalance, 34); // 50 - 20 + 4 = 34
  });
});

test('Cashier name matching a Customer never auto-links Walk-in bills; customer-linked sales update Customer spend & bill count', async t => {
  const orgId = '000000000000000000000701';
  const sidduCashierId = '000000000000000000000711';
  const ownerId = '000000000000000000000712';
  const storeId = '000000000000000000000721';
  const sidduCustId = '000000000000000000000731';
  const prodId = '000000000000000000000741';

  const users = new Map([
    [sidduCashierId, { _id: sidduCashierId, organizationId: orgId, role: 'employee', name: 'Siddu', active: true, sessionVersion: 0, storeIds: [storeId] }],
    [ownerId, { _id: ownerId, organizationId: orgId, role: 'admin', name: 'Owner', active: true, sessionVersion: 0, storeIds: [] }],
  ]);

  const customersDb = [
    {
      _id: sidduCustId,
      organizationId: orgId,
      name: 'Siddu',
      nameKey: 'siddu',
      mobile: '9888777666',
      mobileKey: '9888777666',
      active: true,
      pointsBalance: 0,
      lifetimeEarnedPoints: 0,
      lifetimeRedeemedPoints: 0,
      appliedLoyaltyOps: [],
    },
  ];
  const salesDb = [];

  t.mock.method(User, 'findById', async id => users.get(String(id)) || null);
  t.mock.method(Organization, 'findById', async id => ({ _id: id, businessType: 'retail', retailLoyaltyRules: { enabled: false } }));
  t.mock.method(Store, 'find', () => {
    const arr = [{ _id: storeId, organizationId: orgId, name: 'Main Store', code: 'MAIN', active: true }];
    arr.sort = async () => arr;
    return arr;
  });
  t.mock.method(Store, 'findOne', async q => (String(q._id) === storeId ? { _id: storeId, organizationId: orgId, name: 'Main Store', code: 'MAIN', active: true } : null));
  t.mock.method(Product, 'find', async () => [{
    _id: prodId,
    organizationId: orgId,
    name: 'Milk 1L',
    sku: 'MILK-1L',
    unit: 'pcs',
    sellingPricePaise: 6000,
    taxRateBps: 0,
    trackBatchExpiry: false,
    active: true,
  }]);
  const lotsDb = [{
    _id: '000000000000000000000751',
    organizationId: orgId,
    storeId,
    productId: prodId,
    unit: 'pcs',
    unitCostPaise: 4500,
    quantityOnHandMilli: 20000,
    status: 'active',
    receivedAt: new Date(),
  }];
  t.mock.method(InventoryLot, 'find', async () => lotsDb);
  t.mock.method(InventoryLot, 'findOne', async () => null);
  t.mock.method(InventoryLot, 'findOneAndUpdate', async (filter, update) => {
    const lot = lotsDb.find(l => l._id === String(filter._id));
    const deduct = Math.abs(update.$inc?.quantityOnHandMilli || 0);
    if (!lot || lot.quantityOnHandMilli < deduct) return null;
    lot.quantityOnHandMilli -= deduct;
    return lot;
  });
  t.mock.method(InventoryLot, 'updateOne', async () => ({ modifiedCount: 1 }));
  t.mock.method(StockMovement, 'create', async doc => doc);
  t.mock.method(AuditEvent, 'create', async () => ({}));
  t.mock.method(RetailAuditEvent, 'create', async doc => doc);
  t.mock.method(RetailSequence, 'findOneAndUpdate', async () => ({ seq: salesDb.length + 1 }));
  t.mock.method(Customer, 'find', () => ({
    sort: () => ({ limit: async () => customersDb }),
  }));
  t.mock.method(Customer, 'findOne', async q => customersDb.find(c => String(c._id) === String(q._id)) || null);
  t.mock.method(RetailSale, 'findOne', async q => salesDb.find(s => (q._id ? String(s._id) === String(q._id) : s.idempotencyKey === q.idempotencyKey)) || null);
  t.mock.method(RetailSale, 'exists', async q => {
    const found = salesDb.find(s => String(s._id) === String(q._id) && s.status === q.status);
    return found ? { _id: found._id } : null;
  });
  t.mock.method(RetailSale, 'create', async doc => {
    const row = { ...doc, save: async () => row, toObject: () => row };
    salesDb.push(row);
    return row;
  });
  t.mock.method(RetailSale, 'find', q => {
    const filtered = salesDb.filter(s => {
      if (q.status && s.status !== q.status) return false;
      if (q.customerId?.$in && !q.customerId.$in.map(String).includes(String(s.customerId))) return false;
      if (q.customerId && !q.customerId.$in && String(s.customerId) !== String(q.customerId)) return false;
      if (q.storeId?.$in && !q.storeId.$in.map(String).includes(String(s.storeId))) return false;
      return true;
    });
    filtered.sort = () => ({ limit: async () => filtered });
    return filtered;
  });
  t.mock.method(LoyaltyTransaction, 'find', () => ({ sort: () => ({ limit: async () => [] }) }));

  await withServer(async base => {
    // 1. Walk-in sale created by Cashier Siddu (no customerId sent) MUST stay Walk-in
    const walkInRes = await fetch(`${base}/api/retail/sales`, {
      method: 'POST',
      headers: { Cookie: makeCookie(sidduCashierId), 'Content-Type': 'application/json', Origin: env.APP_ORIGIN },
      body: JSON.stringify({
        idempotencyKey: 'siddu-walkin-001',
        storeId,
        cashTendered: '60.00',
        items: [{ productId: prodId, qty: 1 }],
      }),
    });
    assert.equal(walkInRes.status, 201);
    const walkInJson = await walkInRes.json();
    assert.equal(walkInJson.cashierName, 'Siddu');
    assert.equal(walkInJson.customerId, null);
    assert.equal(walkInJson.customerName, '');

    // Customer Siddu still has 0 completed bills and Rs.0 spent
    const listBefore = await (await fetch(`${base}/api/retail/customers`, { headers: { Cookie: makeCookie(sidduCashierId) } })).json();
    assert.equal(listBefore[0].billsCount, 0);
    assert.equal(listBefore[0].totalSpentPaise, 0);

    // 2. Customer-linked sale created by Cashier Siddu WITH Siddu's customerId MUST link & aggregate
    const linkedRes = await fetch(`${base}/api/retail/sales`, {
      method: 'POST',
      headers: { Cookie: makeCookie(sidduCashierId), 'Content-Type': 'application/json', Origin: env.APP_ORIGIN },
      body: JSON.stringify({
        idempotencyKey: 'siddu-linked-002',
        storeId,
        customerId: sidduCustId,
        cashTendered: '120.00',
        items: [{ productId: prodId, qty: 2 }],
      }),
    });
    assert.equal(linkedRes.status, 201);
    const linkedJson = await linkedRes.json();
    assert.equal(linkedJson.cashierName, 'Siddu');
    assert.equal(String(linkedJson.customerId), sidduCustId);
    assert.equal(linkedJson.customerName, 'Siddu');

    const listAfterCashier = await (await fetch(`${base}/api/retail/customers`, { headers: { Cookie: makeCookie(sidduCashierId) } })).json();
    assert.equal(listAfterCashier[0].billsCount, 1);
    assert.equal(listAfterCashier[0].totalSpentPaise, 12000);

    const detailOwner = await (await fetch(`${base}/api/retail/customers/${sidduCustId}`, { headers: { Cookie: makeCookie(ownerId) } })).json();
    assert.equal(detailOwner.customer.billsCount, 1);
    assert.equal(detailOwner.customer.totalSpentPaise, 12000);
    assert.equal(detailOwner.sales.length, 1);
  });
});
