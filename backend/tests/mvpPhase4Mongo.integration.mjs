import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';

import Organization from '../src/models/Organization.js';
import User from '../src/models/User.js';
import Store from '../src/models/Store.js';
import Product from '../src/models/Product.js';
import Customer from '../src/models/Customer.js';
import LoyaltyTransaction from '../src/models/LoyaltyTransaction.js';
import InventoryLot from '../src/models/InventoryLot.js';
import StockMovement from '../src/models/StockMovement.js';
import StockMutationGuard from '../src/models/StockMutationGuard.js';
import RetailAuditEvent from '../src/models/RetailAuditEvent.js';
import RetailSequence from '../src/models/RetailSequence.js';
import RetailSale from '../src/models/RetailSale.js';

import {
  updateLoyaltySettings,
  getLoyaltySettings,
  createCustomer,
  getCustomerDetail,
  listCustomers,
  adjustCustomerPoints,
  pruneFinalizedLoyaltyOps,
} from '../src/services/retailCustomerService.js';
import { createSale, reconcileSaleById } from '../src/services/retailSalesService.js';

const MONGO_URI = process.env.MONGO_INTEGRATION_URI || 'mongodb://127.0.0.1:27018/procureflow_mvp_phase4_test';

async function clearDb() {
  await Promise.all([
    Organization.deleteMany({}),
    User.deleteMany({}),
    Store.deleteMany({}),
    Product.deleteMany({}),
    Customer.deleteMany({}),
    LoyaltyTransaction.collection.deleteMany({}),
    InventoryLot.deleteMany({}),
    StockMovement.collection.deleteMany({}),
    StockMutationGuard.deleteMany({}),
    RetailAuditEvent.collection.deleteMany({}),
    RetailSequence.deleteMany({}),
    RetailSale.collection.deleteMany({}),
  ]);
}

test.before(async () => {
  await mongoose.connect(MONGO_URI, { serverSelectionTimeoutMS: 5000 });
  await mongoose.connection.dropDatabase();
  await Promise.all([
    Organization, User, Store, Product, Customer, LoyaltyTransaction,
    InventoryLot, StockMovement, StockMutationGuard, RetailAuditEvent, RetailSequence, RetailSale,
  ].map(m => m.createIndexes()));
});

test.after(async () => {
  if (mongoose.connection.readyState === 1) {
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  }
});

test('1. Missing loyalty settings default to enabled:false, customer attaches cleanly, and Owner activates tax-preserving loyalty', async () => {
  await clearDb();
  const org = await Organization.create({ name: 'Loyalty Grocery', businessType: 'retail' });
  await Organization.collection.updateOne({ _id: org._id }, { $unset: { retailLoyaltyRules: '' } });

  const store = await Store.create({ organizationId: org._id, name: 'Main Store', nameKey: 'main store', code: 'MAIN', codeKey: 'MAIN', active: true });
  const owner = await User.create({ organizationId: org._id, name: 'Owner', email: 'o1@p4.test', passwordHash: 'h', role: 'admin', storeIds: [] });
  const cashier = await User.create({ organizationId: org._id, name: 'Cashier', email: 'c1@p4.test', passwordHash: 'h', role: 'employee', storeIds: [store._id] });
  const prod = await Product.create({
    organizationId: org._id, name: 'Ghee 1L', nameKey: 'ghee 1l', sku: 'GHEE-1L', skuKey: 'GHEE-1L',
    category: 'Dairy', categoryKey: 'dairy', unit: 'pack', purchasePricePaise: 30000, sellingPricePaise: 42000, taxRateBps: 500, active: true,
  });
  await InventoryLot.create({
    organizationId: org._id, storeId: store._id, productId: prod._id, sourceType: 'grn', sourceLineKey: 'l1',
    unit: 'pack', unitCostPaise: 30000, initialQty: 10, quantityOnHand: 10, initialQtyMilli: 10000, quantityOnHandMilli: 10000,
    receivedAt: new Date(), status: 'active',
  });

  const initialRules = await getLoyaltySettings(org._id, cashier);
  assert.equal(initialRules.enabled, false);

  const cust = await createCustomer(org._id, cashier, { name: 'Sita', mobile: '+91 98765-43210' });
  assert.equal(cust.mobile, '9876543210');

  // Walk-in/attached bill works cleanly while loyalty is disabled (0 earned/redeemed)
  const { sale: disabledSale } = await createSale(org._id, cashier, {
    idempotencyKey: 'p4-disabled-attach',
    customerId: String(cust._id),
    cashTendered: '420.00',
    items: [{ productId: String(prod._id), qty: 1 }],
  });
  assert.equal(disabledSale.pointsEarned, 0);
  assert.equal(disabledSale.loyaltyDiscountPaise, 0);
  assert.equal(await LoyaltyTransaction.countDocuments({ organizationId: org._id }), 0);

  // Cashier cannot activate loyalty; Owner activates loyalty
  await assert.rejects(() => updateLoyaltySettings(org._id, cashier, { enabled: true }), err => err.status === 403);
  const activated = await updateLoyaltySettings(org._id, owner, { enabled: true });
  assert.equal(activated.enabled, true);

  // Idempotent manual point credit + enabled redemption
  await adjustCustomerPoints(org._id, owner, String(cust._id), {
    idempotencyKey: 'p4-init-pts',
    direction: 'add',
    points: 100,
    reason: 'Welcome bonus',
  });

  // Bill: 1 pack Rs.420 (taxable 40000, included tax 2000), redeem 20 pts (-Rs.20) => net payable Rs.400 => earn 4 pts!
  const { sale: enabledSale } = await createSale(org._id, cashier, {
    idempotencyKey: 'p4-enabled-redeem',
    customerId: String(cust._id),
    redeemPoints: 20,
    cashTendered: '400.00',
    items: [{ productId: String(prod._id), qty: 1 }],
  });
  assert.equal(enabledSale.billTotalPaise, 42000);
  assert.equal(enabledSale.billTaxPaise, 2000);
  assert.equal(enabledSale.loyaltyDiscountPaise, 2000);
  assert.equal(enabledSale.amountPayablePaise, 40000);
  assert.equal(enabledSale.pointsEarned, 4);

  const freshCust = await Customer.findById(cust._id).lean();
  assert.equal(freshCust.pointsBalance, 84); // 100 - 20 + 4 = 84
  assert.equal(freshCust.appliedLoyaltyOps.every(op => op.status === 'finalized'), true);
});

test('2. Crash recovery at every checkout and adjustment stage never double-credits, double-debits, or duplicates ledger rows', async () => {
  await clearDb();
  const org = await Organization.create({ name: 'Crash Loyalty Mart', businessType: 'retail', retailLoyaltyRules: { enabled: true } });
  const store = await Store.create({ organizationId: org._id, name: 'Main Store', nameKey: 'main store', code: 'MAIN', codeKey: 'MAIN', active: true });
  const owner = await User.create({ organizationId: org._id, name: 'Owner', email: 'o2@p4.test', passwordHash: 'h', role: 'admin', storeIds: [] });
  const prod = await Product.create({
    organizationId: org._id, name: 'Atta 5kg', nameKey: 'atta 5kg', sku: 'ATTA-5', skuKey: 'ATTA-5',
    category: 'Grains', categoryKey: 'grains', unit: 'bag', purchasePricePaise: 20000, sellingPricePaise: 30000, active: true,
  });
  const lot = await InventoryLot.create({
    organizationId: org._id, storeId: store._id, productId: prod._id, sourceType: 'grn', sourceLineKey: 'a1',
    unit: 'bag', unitCostPaise: 20000, initialQty: 10, quantityOnHand: 10, initialQtyMilli: 10000, quantityOnHandMilli: 10000,
    receivedAt: new Date(), status: 'active',
  });
  const cust = await createCustomer(org._id, owner, { name: 'Kiran', mobile: '9988776655' });

  // Test crash during manual adjustment (after balance $inc, then after ledger insert)
  const adjBody = { idempotencyKey: 'adj-crash-1', direction: 'add', points: 50, reason: 'Promo' };
  await assert.rejects(
    () => adjustCustomerPoints(org._id, owner, String(cust._id), adjBody, {
      _faultHook: async s => { if (s === 'after_adj_balance_update') throw new Error('Crash after adj $inc'); },
    }),
    /Crash after adj \$inc/,
  );
  assert.equal((await Customer.findById(cust._id)).pointsBalance, 50);
  assert.equal(await LoyaltyTransaction.countDocuments({ organizationId: org._id }), 0);

  await assert.rejects(
    () => adjustCustomerPoints(org._id, owner, String(cust._id), adjBody, {
      _faultHook: async s => { if (s === 'after_adj_ledger') throw new Error('Crash after adj ledger'); },
    }),
    /Crash after adj ledger/,
  );
  assert.equal((await Customer.findById(cust._id)).pointsBalance, 50); // Never double credited!
  assert.equal(await LoyaltyTransaction.countDocuments({ organizationId: org._id }), 1);

  const adjDone = await adjustCustomerPoints(org._id, owner, String(cust._id), adjBody);
  assert.equal(adjDone.replayed, true);
  assert.equal((await Customer.findById(cust._id)).pointsBalance, 50);

  // Test crash at ALL 7 checkout recovery stages!
  const salePayload = {
    idempotencyKey: 'p4-all-crashes-1',
    customerId: String(cust._id),
    redeemPoints: 20,
    cashTendered: '280.00',
    items: [{ productId: String(prod._id), qty: 1 }],
  };

  for (const stage of [
    'after_sale_created',
    'after_sale_points_redeem',
    'after_sale_redeem_ledger',
    'after_sale_lot_deduct',
    'after_sale_movement',
    'after_sale_points_earn',
    'after_sale_earn_ledger',
    'after_sale_audit',
  ]) {
    await assert.rejects(
      () => createSale(org._id, owner, salePayload, {
        _faultHook: async s => { if (s === stage) throw new Error(`Fault at ${stage}`); },
      }),
      new RegExp(`Fault at ${stage}`),
    );
    // Markers must NOT be finalized before sale completion
    const midSale = await RetailSale.findOne({ organizationId: org._id, idempotencyKey: salePayload.idempotencyKey }).lean();
    assert.equal(midSale.status, 'processing');
  }

  // Final recovery completes cleanly with exact 50 - 20 + 2 = 32 points, 9 bags remaining, 1 movement, 2 loyalty txns
  const completed = await createSale(org._id, owner, salePayload);
  assert.equal(completed.sale.status, 'completed');
  assert.equal(completed.sale.pointsRedeemed, 20);
  assert.equal(completed.sale.pointsEarned, 2); // 28000 / 10000 = 2 pts
  assert.equal((await Customer.findById(cust._id)).pointsBalance, 32);
  assert.equal((await InventoryLot.findById(lot._id)).quantityOnHandMilli, 9000);
  assert.equal(await StockMovement.countDocuments({ organizationId: org._id }), 1);
  assert.equal(await LoyaltyTransaction.countDocuments({ organizationId: org._id, saleId: completed.sale._id }), 2);

  // Replay after completion returns exact bill without modifying anything
  const replay = await createSale(org._id, owner, salePayload);
  assert.equal(replay.replayed, true);
  assert.equal((await Customer.findById(cust._id)).pointsBalance, 32);
  assert.equal((await InventoryLot.findById(lot._id)).quantityOnHandMilli, 9000);
});

test('3. Insufficient points failure marks sale failed with zero stock/points changed; concurrent redemption & adjustments stay non-negative', async () => {
  await clearDb();
  const org = await Organization.create({ name: 'Race Loyalty Mart', businessType: 'retail', retailLoyaltyRules: { enabled: true } });
  const store = await Store.create({ organizationId: org._id, name: 'Main Store', nameKey: 'main store', code: 'MAIN', codeKey: 'MAIN', active: true });
  const owner = await User.create({ organizationId: org._id, name: 'Owner', email: 'o3@p4.test', passwordHash: 'h', role: 'admin', storeIds: [] });
  const cashier = await User.create({ organizationId: org._id, name: 'Cashier', email: 'c3@p4.test', passwordHash: 'h', role: 'employee', storeIds: [store._id] });
  const prod = await Product.create({
    organizationId: org._id, name: 'Juice 1L', nameKey: 'juice 1l', sku: 'JUC-1', skuKey: 'JUC-1',
    category: 'Beverages', categoryKey: 'beverages', unit: 'pack', purchasePricePaise: 6000, sellingPricePaise: 10000, active: true,
  });
  const lot = await InventoryLot.create({
    organizationId: org._id, storeId: store._id, productId: prod._id, sourceType: 'grn', sourceLineKey: 'j1',
    unit: 'pack', unitCostPaise: 6000, initialQty: 10, quantityOnHand: 10, initialQtyMilli: 10000, quantityOnHandMilli: 10000,
    receivedAt: new Date(), status: 'active',
  });
  const cust = await createCustomer(org._id, owner, { name: 'Anita', mobile: '9111222333' });
  await adjustCustomerPoints(org._id, owner, String(cust._id), {
    idempotencyKey: 'init-anita',
    direction: 'add',
    points: 20,
    reason: 'Seed',
  });

  // Simulate another counter draining Anita's points right after sale persisted 'processing' (before redeem step!)
  await assert.rejects(
    () => createSale(org._id, cashier, {
      idempotencyKey: 'race-fail-key',
      customerId: String(cust._id),
      redeemPoints: 20,
      cashTendered: '80.00',
      items: [{ productId: String(prod._id), qty: 1 }],
    }, {
      _faultHook: async stage => {
        if (stage === 'after_sale_created') {
          await Customer.updateOne({ _id: cust._id }, { $set: { pointsBalance: 0 } });
        }
      },
    }),
    err => err.status === 409 && err.code === 'INSUFFICIENT_POINTS',
  );

  // Sale is marked failed, ZERO stock deducted, ZERO ledger entries created
  const failedSale = await RetailSale.findOne({ organizationId: org._id, idempotencyKey: 'race-fail-key' }).lean();
  assert.equal(failedSale.status, 'failed');
  assert.equal((await InventoryLot.findById(lot._id)).quantityOnHandMilli, 10000);
  assert.equal(await StockMovement.countDocuments({ organizationId: org._id }), 0);

  // Retrying the failed key rejects cleanly (requires a fresh key for corrected checkout!)
  await assert.rejects(
    () => createSale(org._id, cashier, {
      idempotencyKey: 'race-fail-key',
      customerId: String(cust._id),
      redeemPoints: 20,
      cashTendered: '80.00',
      items: [{ productId: String(prod._id), qty: 1 }],
    }),
    err => err.status === 409 && err.code === 'CHECKOUT_FAILED',
  );

  // Re-seed exact 20 points: prove full-balance redemption (0 remaining) still recovers after after_sale_points_redeem crash!
  await Customer.updateOne({ _id: cust._id }, { $set: { pointsBalance: 20 } });
  const exactRedeemPayload = {
    idempotencyKey: 'exact-full-balance-crash',
    customerId: String(cust._id),
    redeemPoints: 20,
    cashTendered: '80.00',
    items: [{ productId: String(prod._id), qty: 1 }],
  };
  await assert.rejects(
    () => createSale(org._id, cashier, exactRedeemPayload, {
      _faultHook: async s => { if (s === 'after_sale_points_redeem') throw new Error('Crash with 0 balance left'); },
    }),
    /Crash with 0 balance left/,
  );
  assert.equal((await Customer.findById(cust._id)).pointsBalance, 0);
  const fullRecovered = await createSale(org._id, cashier, exactRedeemPayload);
  assert.equal(fullRecovered.sale.status, 'completed');
  assert.equal((await Customer.findById(cust._id)).pointsBalance, 0); // 20 - 20 + 0 (Rs.80 < Rs.100) = 0

  // Re-seed 20 points and test simultaneous concurrent redemptions of the same 20 pts
  await Customer.updateOne({ _id: cust._id }, { $set: { pointsBalance: 20 } });
  const [r1, r2] = await Promise.allSettled([
    createSale(org._id, cashier, { idempotencyKey: 'conc-redeem-1', customerId: String(cust._id), redeemPoints: 20, cashTendered: '80.00', items: [{ productId: String(prod._id), qty: 1 }] }),
    createSale(org._id, owner, { idempotencyKey: 'conc-redeem-2', storeId: String(store._id), customerId: String(cust._id), redeemPoints: 20, cashTendered: '80.00', items: [{ productId: String(prod._id), qty: 1 }] }),
  ]);
  const wins = [r1, r2].filter(r => r.status === 'fulfilled');
  const losses = [r1, r2].filter(r => r.status === 'rejected');
  assert.equal(wins.length, 1);
  assert.equal(losses.length, 1);
  assert.equal(losses[0].reason.status, 409);

  // Concurrent manual deductions never drive balance negative
  await Customer.updateOne({ _id: cust._id }, { $set: { pointsBalance: 15 } });
  const [a1, a2] = await Promise.allSettled([
    adjustCustomerPoints(org._id, owner, String(cust._id), { idempotencyKey: 'cadj-1', direction: 'deduct', points: 10, reason: 'D1' }),
    adjustCustomerPoints(org._id, owner, String(cust._id), { idempotencyKey: 'cadj-2', direction: 'deduct', points: 10, reason: 'D2' }),
  ]);
  assert.equal([a1, a2].filter(r => r.status === 'fulfilled').length, 1);
  assert.equal([a1, a2].filter(r => r.status === 'rejected').length, 1);
  assert.equal((await Customer.findById(cust._id)).pointsBalance, 5);
});

test('4. Derived customer spending respects Cashier store isolation & retry accuracy; marker pruning & immutability hold', async () => {
  await clearDb();
  const org = await Organization.create({ name: 'Multi Store Loyalty', businessType: 'retail', retailLoyaltyRules: { enabled: true } });
  const storeA = await Store.create({ organizationId: org._id, name: 'Store A', nameKey: 'store a', code: 'STR-A', codeKey: 'STR-A', active: true });
  const storeB = await Store.create({ organizationId: org._id, name: 'Store B', nameKey: 'store b', code: 'STR-B', codeKey: 'STR-B', active: true });
  const owner = await User.create({ organizationId: org._id, name: 'Owner', email: 'o4@p4.test', passwordHash: 'h', role: 'admin', storeIds: [] });
  const cashierA = await User.create({ organizationId: org._id, name: 'Cashier A', email: 'ca4@p4.test', passwordHash: 'h', role: 'employee', storeIds: [storeA._id] });

  const prod = await Product.create({
    organizationId: org._id, name: 'Soap Bar', nameKey: 'soap bar', sku: 'SOAP-1', skuKey: 'SOAP-1',
    category: 'Care', categoryKey: 'care', unit: 'pcs', purchasePricePaise: 1500, sellingPricePaise: 10000, active: true,
  });
  await InventoryLot.create([
    { organizationId: org._id, storeId: storeA._id, productId: prod._id, sourceType: 'grn', sourceLineKey: 'sa', unit: 'pcs', unitCostPaise: 1500, initialQty: 10, quantityOnHand: 10, initialQtyMilli: 10000, quantityOnHandMilli: 10000, receivedAt: new Date(), status: 'active' },
    { organizationId: org._id, storeId: storeB._id, productId: prod._id, sourceType: 'grn', sourceLineKey: 'sb', unit: 'pcs', unitCostPaise: 1500, initialQty: 10, quantityOnHand: 10, initialQtyMilli: 10000, quantityOnHandMilli: 10000, receivedAt: new Date(), status: 'active' },
  ]);

  const cust = await createCustomer(org._id, cashierA, { name: 'Vikram', mobile: '9444555666' });

  // Customer buys 1 item at Store A (Rs.100) and 2 items at Store B (Rs.200)
  await createSale(org._id, cashierA, { idempotencyKey: 'ms-a1', customerId: String(cust._id), cashTendered: '100.00', items: [{ productId: String(prod._id), qty: 1 }] });
  await createSale(org._id, owner, { idempotencyKey: 'ms-b1', storeId: String(storeB._id), customerId: String(cust._id), cashTendered: '200.00', items: [{ productId: String(prod._id), qty: 2 }] });
  // Failed & processing sales must NEVER inflate derived customer spending!
  await RetailSale.collection.insertOne({
    _id: new mongoose.Types.ObjectId(),
    organizationId: org._id,
    storeId: storeA._id,
    storeName: 'Store A',
    storeCode: 'STR-A',
    billNumber: 'BILL-2026-9099',
    idempotencyKey: 'ms-failed-ghost',
    payloadHash: 'gh',
    saleDate: '2026-12-08',
    paymentMethod: 'cash',
    billSubtotalPaise: 99000,
    billTaxPaise: 0,
    billTotalPaise: 99000,
    amountPayablePaise: 99000,
    customerId: cust._id,
    cashTenderedPaise: 99000,
    changeDuePaise: 0,
    status: 'failed',
    cashierId: cashierA._id,
    cashierName: 'Cashier A',
    cashierRole: 'employee',
    items: [],
  });

  // Cashier A sees ONLY Store A's completed bill (1 bill, Rs.100)
  const cashierList = await listCustomers(org._id, cashierA, { search: 'Vikram' });
  assert.equal(cashierList[0].billsCount, 1);
  assert.equal(cashierList[0].totalSpentPaise, 10000);

  const cashierDetail = await getCustomerDetail(org._id, cashierA, String(cust._id));
  assert.equal(cashierDetail.customer.billsCount, 1);
  assert.equal(cashierDetail.sales.length, 1);
  assert.equal(cashierDetail.transactions.every(t => String(t.storeId) === String(storeA._id)), true);

  // Owner sees organization-wide summary (2 completed bills, Rs.300)
  const ownerDetail = await getCustomerDetail(org._id, owner, String(cust._id));
  assert.equal(ownerDetail.customer.billsCount, 2);
  assert.equal(ownerDetail.customer.totalSpentPaise, 30000);

  // Marker pruning never deletes pending markers, and safely prunes verified old finalized markers
  await Customer.updateOne(
    { _id: cust._id },
    {
      $push: {
        appliedLoyaltyOps: {
          key: 'pending:never-prune',
          saleId: new mongoose.Types.ObjectId(),
          type: 'earn',
          pointsDelta: 5,
          status: 'pending',
          at: new Date('2020-01-01'),
        },
      },
    },
  );
  const pruned = await pruneFinalizedLoyaltyOps(org._id, cust._id, { keepLatest: 0, olderThanDays: 0 });
  assert.equal(pruned >= 2, true);
  const afterPrune = await Customer.findById(cust._id).lean();
  assert.equal(afterPrune.appliedLoyaltyOps.length, 1);
  assert.equal(afterPrune.appliedLoyaltyOps[0].key, 'pending:never-prune');

  // LoyaltyTransaction ledger is strictly immutable
  const txnDoc = await LoyaltyTransaction.findOne({ organizationId: org._id });
  txnDoc.pointsDelta = 9999;
  await assert.rejects(() => txnDoc.save(), /immutable/i);
  await assert.rejects(() => LoyaltyTransaction.deleteOne({ _id: txnDoc._id }), /immutable/i);
  await assert.rejects(() => LoyaltyTransaction.updateOne({ _id: txnDoc._id }, { $set: { pointsDelta: 1 } }), /immutable/i);
});

test('5. Crash after RetailSale completed before loyalty marker finalization recovers cleanly on createSale & reconcileSaleById', async () => {
  await clearDb();
  const org = await Organization.create({ name: 'Finalize Recovery Mart', businessType: 'retail', retailLoyaltyRules: { enabled: true } });
  const store = await Store.create({ organizationId: org._id, name: 'Main Store', nameKey: 'main store', code: 'MAIN', codeKey: 'MAIN', active: true });
  const owner = await User.create({ organizationId: org._id, name: 'Owner', email: 'o5@p4.test', passwordHash: 'h', role: 'admin', storeIds: [] });
  const prod = await Product.create({
    organizationId: org._id, name: 'Basmati 5kg', nameKey: 'basmati 5kg', sku: 'BSM-5', skuKey: 'BSM-5',
    category: 'Grains', categoryKey: 'grains', unit: 'bag', purchasePricePaise: 30000, sellingPricePaise: 45000, active: true,
  });
  const lot = await InventoryLot.create({
    organizationId: org._id, storeId: store._id, productId: prod._id, sourceType: 'grn', sourceLineKey: 'f1',
    unit: 'bag', unitCostPaise: 30000, initialQty: 10, quantityOnHand: 10, initialQtyMilli: 10000, quantityOnHandMilli: 10000,
    receivedAt: new Date(), status: 'active',
  });
  const cust = await createCustomer(org._id, owner, { name: 'Meera', mobile: '9555666777' });
  await adjustCustomerPoints(org._id, owner, String(cust._id), {
    idempotencyKey: 'meera-seed',
    direction: 'add',
    points: 50,
    reason: 'Seed',
  });

  // Case A: Crash immediately after RetailSale status becomes 'completed', BEFORE marker finalization -> retry via createSale
  const payloadA = {
    idempotencyKey: 'after-complete-create-retry',
    customerId: String(cust._id),
    redeemPoints: 20,
    cashTendered: '430.00',
    items: [{ productId: String(prod._id), qty: 1 }],
  };
  await assert.rejects(
    () => createSale(org._id, owner, payloadA, {
      _faultHook: async s => { if (s === 'after_sale_completed') throw new Error('Crash right after sale completed before marker finalization'); },
    }),
    /Crash right after sale completed before marker finalization/,
  );

  // Verify sale IS completed, stock deducted once, 2 ledger entries exist, but both markers on Customer are STILL 'pending'
  const saleA = await RetailSale.findOne({ organizationId: org._id, idempotencyKey: payloadA.idempotencyKey }).lean();
  assert.equal(saleA.status, 'completed');
  assert.equal((await Customer.findById(cust._id)).pointsBalance, 34); // 50 - 20 + 4 = 34
  assert.equal((await InventoryLot.findById(lot._id)).quantityOnHandMilli, 9000);
  const custBeforeRetry = await Customer.findById(cust._id).lean();
  const pendingForA = custBeforeRetry.appliedLoyaltyOps.filter(op => String(op.saleId) === String(saleA._id));
  assert.equal(pendingForA.length, 2);
  assert.equal(pendingForA.every(op => op.status === 'pending'), true);

  // Retrying createSale with same idempotencyKey must replay without modifying points/stock/movements/ledger AND finalize markers!
  const replayA = await createSale(org._id, owner, payloadA);
  assert.equal(replayA.replayed, true);
  assert.equal((await Customer.findById(cust._id)).pointsBalance, 34);
  assert.equal((await InventoryLot.findById(lot._id)).quantityOnHandMilli, 9000);
  assert.equal(await StockMovement.countDocuments({ organizationId: org._id, referenceId: saleA._id }), 1);
  assert.equal(await LoyaltyTransaction.countDocuments({ organizationId: org._id, saleId: saleA._id }), 2);

  const custAfterRetry = await Customer.findById(cust._id).lean();
  const finalizedForA = custAfterRetry.appliedLoyaltyOps.filter(op => String(op.saleId) === String(saleA._id));
  assert.equal(finalizedForA.every(op => op.status === 'finalized'), true);

  // And those finalized markers can now be safely pruned!
  const prunedA = await pruneFinalizedLoyaltyOps(org._id, cust._id, { keepLatest: 0, olderThanDays: 0 });
  assert.equal(prunedA >= 2, true);

  // Case B: Crash after completion recovered via reconcileSaleById()
  const payloadB = {
    idempotencyKey: 'after-complete-reconcile-retry',
    customerId: String(cust._id),
    redeemPoints: 10,
    cashTendered: '440.00',
    items: [{ productId: String(prod._id), qty: 1 }],
  };
  await assert.rejects(
    () => createSale(org._id, owner, payloadB, {
      _faultHook: async s => { if (s === 'after_sale_completed') throw new Error('Crash before reconcile finalization'); },
    }),
    /Crash before reconcile finalization/,
  );

  const saleB = await RetailSale.findOne({ organizationId: org._id, idempotencyKey: payloadB.idempotencyKey }).lean();
  assert.equal(saleB.status, 'completed');
  // Balance: 34 - 10 + 4 = 28
  assert.equal((await Customer.findById(cust._id)).pointsBalance, 28);
  assert.equal((await InventoryLot.findById(lot._id)).quantityOnHandMilli, 8000);

  const custBeforeRec = await Customer.findById(cust._id).lean();
  assert.equal(
    custBeforeRec.appliedLoyaltyOps.filter(op => String(op.saleId) === String(saleB._id)).every(op => op.status === 'pending'),
    true,
  );

  const reconciledB = await reconcileSaleById(org._id, owner, String(saleB._id));
  assert.equal(reconciledB.status, 'completed');
  assert.equal((await Customer.findById(cust._id)).pointsBalance, 28);
  assert.equal((await InventoryLot.findById(lot._id)).quantityOnHandMilli, 8000);
  assert.equal(await StockMovement.countDocuments({ organizationId: org._id, referenceId: saleB._id }), 1);
  assert.equal(await LoyaltyTransaction.countDocuments({ organizationId: org._id, saleId: saleB._id }), 2);

  const custAfterRec = await Customer.findById(cust._id).lean();
  assert.equal(
    custAfterRec.appliedLoyaltyOps.filter(op => String(op.saleId) === String(saleB._id)).every(op => op.status === 'finalized'),
    true,
  );
  const prunedB = await pruneFinalizedLoyaltyOps(org._id, cust._id, { keepLatest: 0, olderThanDays: 0 });
  assert.equal(prunedB >= 2, true);
});
