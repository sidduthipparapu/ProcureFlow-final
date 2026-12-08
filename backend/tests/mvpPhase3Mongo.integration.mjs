import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';

import Organization from '../src/models/Organization.js';
import User from '../src/models/User.js';
import Store from '../src/models/Store.js';
import Product from '../src/models/Product.js';
import InventoryLot from '../src/models/InventoryLot.js';
import StockMovement from '../src/models/StockMovement.js';
import StockMutationGuard from '../src/models/StockMutationGuard.js';
import RetailAuditEvent from '../src/models/RetailAuditEvent.js';
import RetailSequence from '../src/models/RetailSequence.js';
import RetailSale from '../src/models/RetailSale.js';

import { createSale, listSales, getSaleDetail, reconcileSaleById } from '../src/services/retailSalesService.js';
import { retailDashboard } from '../src/services/retailMasterService.js';

const MONGO_URI = process.env.MONGO_INTEGRATION_URI || 'mongodb://127.0.0.1:27018/procureflow_mvp_phase3_test';

async function clearDb() {
  await Promise.all([
    Organization.deleteMany({}),
    User.deleteMany({}),
    Store.deleteMany({}),
    Product.deleteMany({}),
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
    Organization, User, Store, Product, InventoryLot, StockMovement,
    StockMutationGuard, RetailAuditEvent, RetailSequence, RetailSale,
  ].map(m => m.createIndexes()));
});

test.after(async () => {
  if (mongoose.connection.readyState === 1) {
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  }
});

test('1. FEFO/FIFO checkout, tax-inclusive extraction, cost redaction & IST dashboard totals against real MongoDB', async () => {
  await clearDb();
  const org = await Organization.create({ name: 'POS Grocery Mart', businessType: 'retail' });
  const store = await Store.create({ organizationId: org._id, name: 'Main Store', nameKey: 'main store', code: 'MAIN', codeKey: 'MAIN', active: true });
  const cashier = await User.create({ organizationId: org._id, name: 'Counter Cashier', email: 'c1@pos.test', passwordHash: 'h', role: 'employee', storeIds: [store._id] });

  const milk = await Product.create({
    organizationId: org._id, name: 'Farm Milk 1L', nameKey: 'farm milk 1l', sku: 'MLK-1L', skuKey: 'MLK-1L',
    category: 'Dairy', categoryKey: 'dairy', unit: 'pack', purchasePricePaise: 5000, sellingPricePaise: 6300, taxRateBps: 500, trackBatchExpiry: true, active: true,
  });
  const sugar = await Product.create({
    organizationId: org._id, name: 'Crystal Sugar', nameKey: 'crystal sugar', sku: 'SGR-1KG', skuKey: 'SGR-1KG',
    category: 'Staples', categoryKey: 'staples', unit: 'kg', purchasePricePaise: 4000, sellingPricePaise: 4800, taxRateBps: 0, trackBatchExpiry: false, active: true,
  });

  // Expired lot must never be allocated; FEFO chooses Feb before Mar
  await InventoryLot.create([
    {
      organizationId: org._id, storeId: store._id, productId: milk._id, sourceType: 'grn', sourceLineKey: 'exp',
      batchNumber: 'OLD', expiryDate: new Date('2020-01-01'), unit: 'pack', unitCostPaise: 5000,
      initialQty: 10, quantityOnHand: 10, initialQtyMilli: 10000, quantityOnHandMilli: 10000,
      receivedAt: new Date('2020-01-01'), status: 'active',
    },
    {
      organizationId: org._id, storeId: store._id, productId: milk._id, sourceType: 'grn', sourceLineKey: 'feb',
      batchNumber: 'FEB', expiryDate: new Date('2099-02-01'), unit: 'pack', unitCostPaise: 4800,
      initialQty: 2, quantityOnHand: 2, initialQtyMilli: 2000, quantityOnHandMilli: 2000,
      receivedAt: new Date('2026-12-02'), status: 'active',
    },
    {
      organizationId: org._id, storeId: store._id, productId: milk._id, sourceType: 'grn', sourceLineKey: 'mar',
      batchNumber: 'MAR', expiryDate: new Date('2099-03-01'), unit: 'pack', unitCostPaise: 5000,
      initialQty: 5, quantityOnHand: 5, initialQtyMilli: 5000, quantityOnHandMilli: 5000,
      receivedAt: new Date('2026-12-01'), status: 'active',
    },
    {
      organizationId: org._id, storeId: store._id, productId: sugar._id, sourceType: 'grn', sourceLineKey: 's1',
      unit: 'kg', unitCostPaise: 4000, initialQty: 3, quantityOnHand: 3, initialQtyMilli: 3000, quantityOnHandMilli: 3000,
      receivedAt: new Date('2026-12-01'), status: 'active',
    },
  ]);

  const { sale, replayed } = await createSale(org._id, cashier, {
    idempotencyKey: 'mongo-pos-1',
    cashTendered: '350.00',
    items: [
      { productId: String(milk._id), qty: 4 },
      { productId: String(sugar._id), qty: '1.250' },
    ],
  });
  assert.equal(replayed, false);
  assert.match(sale.billNumber, /^BILL-\d{4}-0001$/);
  // Milk: 4 * 6300 = 25200 (5% incl tax = 1200, taxable = 24000); Sugar: 1.25 * 4800 = 6000 (0% tax) => total 31200
  assert.equal(sale.billTotalPaise, 31200);
  assert.equal(sale.billTaxPaise, 1200);
  assert.equal(sale.billSubtotalPaise, 30000);
  assert.equal(sale.cashTenderedPaise, 35000);
  assert.equal(sale.changeDuePaise, 3800);
  assert.equal(JSON.stringify(sale).includes('unitCostPaise'), false);
  assert.equal(JSON.stringify(sale).includes('lotAllocations'), false);

  const febLot = await InventoryLot.findOne({ organizationId: org._id, batchNumber: 'FEB' }).lean();
  const marLot = await InventoryLot.findOne({ organizationId: org._id, batchNumber: 'MAR' }).lean();
  const expLot = await InventoryLot.findOne({ organizationId: org._id, batchNumber: 'OLD' }).lean();
  const sugarLot = await InventoryLot.findOne({ organizationId: org._id, productId: sugar._id }).lean();
  assert.equal(febLot.status, 'depleted');
  assert.equal(febLot.quantityOnHandMilli, 0);
  assert.equal(marLot.quantityOnHandMilli, 3000);
  assert.equal(expLot.quantityOnHandMilli, 10000);
  assert.equal(sugarLot.quantityOnHandMilli, 1750);

  const moves = await StockMovement.find({ organizationId: org._id, referenceId: sale._id }).lean();
  assert.equal(moves.length, 3);
  assert.ok(moves.every(m => m.type === 'sale' && m.stockBucket === 'sellable' && m.quantityDeltaMilli < 0));

  const dash = await retailDashboard(org._id, cashier);
  assert.equal(dash.todaySalesPaise, 31200);
  assert.equal(dash.todayBillsCount, 1);
});

test('2. Crash recovery across sale creation, lot deduction, movement creation, and audit creation never double-deducts or duplicates', async () => {
  await clearDb();
  const org = await Organization.create({ name: 'Recovery POS', businessType: 'retail' });
  const store = await Store.create({ organizationId: org._id, name: 'Main Store', nameKey: 'main store', code: 'MAIN', codeKey: 'MAIN', active: true });
  const owner = await User.create({ organizationId: org._id, name: 'Owner', email: 'o2@pos.test', passwordHash: 'h', role: 'admin', storeIds: [] });
  const tea = await Product.create({
    organizationId: org._id, name: 'Tea Pack', nameKey: 'tea pack', sku: 'TEA-1', skuKey: 'TEA-1',
    category: 'Beverages', categoryKey: 'beverages', unit: 'pack', purchasePricePaise: 8000, sellingPricePaise: 10000, active: true,
  });
  const lot1 = await InventoryLot.create({
    organizationId: org._id, storeId: store._id, productId: tea._id, sourceType: 'grn', sourceLineKey: 't1',
    unit: 'pack', unitCostPaise: 8000, initialQty: 2, quantityOnHand: 2, initialQtyMilli: 2000, quantityOnHandMilli: 2000,
    receivedAt: new Date('2026-12-01'), status: 'active',
  });
  const lot2 = await InventoryLot.create({
    organizationId: org._id, storeId: store._id, productId: tea._id, sourceType: 'grn', sourceLineKey: 't2',
    unit: 'pack', unitCostPaise: 8200, initialQty: 5, quantityOnHand: 5, initialQtyMilli: 5000, quantityOnHandMilli: 5000,
    receivedAt: new Date('2026-12-02'), status: 'active',
  });

  const payload = {
    idempotencyKey: 'pos-multi-crash-1',
    cashTendered: '500.00',
    items: [{ productId: String(tea._id), qty: 4 }],
  };

  // Crash 1: right after sale creation (before any lot deduction)
  await assert.rejects(
    () => createSale(org._id, owner, payload, {
      _faultHook: async stage => { if (stage === 'after_sale_created') throw new Error('Crash after sale create'); },
    }),
    /Crash after sale create/,
  );
  assert.equal((await RetailSale.findOne({ organizationId: org._id, idempotencyKey: payload.idempotencyKey })).status, 'processing');
  assert.equal((await InventoryLot.findById(lot1._id)).quantityOnHandMilli, 2000);

  // Crash 2: after first lot deduction
  await assert.rejects(
    () => createSale(org._id, owner, payload, {
      _faultHook: async stage => { if (stage === 'after_sale_lot_deduct') throw new Error('Crash after lot 1 deduct'); },
    }),
    /Crash after lot 1 deduct/,
  );
  assert.equal((await InventoryLot.findById(lot1._id)).quantityOnHandMilli, 0);
  assert.equal((await InventoryLot.findById(lot2._id)).quantityOnHandMilli, 5000);

  // Crash 3: after first StockMovement creation
  await assert.rejects(
    () => createSale(org._id, owner, payload, {
      _faultHook: async stage => { if (stage === 'after_sale_movement') throw new Error('Crash after movement 1'); },
    }),
    /Crash after movement 1/,
  );
  assert.equal((await InventoryLot.findById(lot1._id)).quantityOnHandMilli, 0);
  assert.equal((await InventoryLot.findById(lot2._id)).quantityOnHandMilli, 3000); // Deducted only once!
  assert.equal(await StockMovement.countDocuments({ organizationId: org._id }), 1);

  // Crash 4: after RetailAuditEvent creation (before completed mark)
  await assert.rejects(
    () => createSale(org._id, owner, payload, {
      _faultHook: async stage => { if (stage === 'after_sale_audit') throw new Error('Crash after audit'); },
    }),
    /Crash after audit/,
  );
  assert.equal(await StockMovement.countDocuments({ organizationId: org._id }), 2);
  assert.equal(await RetailAuditEvent.countDocuments({ organizationId: org._id }), 1);

  // Different payload using the interrupted key must reject 409
  await assert.rejects(
    () => createSale(org._id, owner, { ...payload, cashTendered: '600.00' }),
    err => err.status === 409,
  );

  // Final recovery via retry completes cleanly with zero extra deductions or duplicate rows
  const recovered = await createSale(org._id, owner, payload);
  assert.equal(recovered.sale.status, 'completed');
  assert.equal((await InventoryLot.findById(lot1._id)).quantityOnHandMilli, 0);
  assert.equal((await InventoryLot.findById(lot2._id)).quantityOnHandMilli, 3000);
  assert.equal(await StockMovement.countDocuments({ organizationId: org._id }), 2);
  assert.equal(await RetailAuditEvent.countDocuments({ organizationId: org._id }), 1);

  // Subsequent replay returns replayed: true
  const replay = await createSale(org._id, owner, payload);
  assert.equal(replay.replayed, true);
  assert.equal(replay.sale.billNumber, recovered.sale.billNumber);

  // Reconcile endpoint idempotency on already-completed sale
  const noopReconcile = await reconcileSaleById(org._id, owner, String(recovered.sale._id));
  assert.equal(noopReconcile.status, 'completed');
});

test('3. Concurrent checkouts prevent overselling, isolate Cashier store access, and enforce RetailSale immutability', async () => {
  await clearDb();
  const org = await Organization.create({ name: 'Multi Store Shop', businessType: 'retail' });
  const storeA = await Store.create({ organizationId: org._id, name: 'Store A', nameKey: 'store a', code: 'STR-A', codeKey: 'STR-A', active: true });
  const storeB = await Store.create({ organizationId: org._id, name: 'Store B', nameKey: 'store b', code: 'STR-B', codeKey: 'STR-B', active: true });
  const cashierA = await User.create({ organizationId: org._id, name: 'Cashier A', email: 'ca@pos.test', passwordHash: 'h', role: 'employee', storeIds: [storeA._id] });
  const owner = await User.create({ organizationId: org._id, name: 'Owner', email: 'o3@pos.test', passwordHash: 'h', role: 'admin', storeIds: [] });

  const oil = await Product.create({
    organizationId: org._id, name: 'Cooking Oil 1L', nameKey: 'cooking oil 1l', sku: 'OIL-1L', skuKey: 'OIL-1L',
    category: 'Oils', categoryKey: 'oils', unit: 'bottle', purchasePricePaise: 12000, sellingPricePaise: 14500, active: true,
  });

  await InventoryLot.create({
    organizationId: org._id, storeId: storeA._id, productId: oil._id, sourceType: 'grn', sourceLineKey: 'o1',
    unit: 'bottle', unitCostPaise: 12000, initialQty: 2, quantityOnHand: 2, initialQtyMilli: 2000, quantityOnHandMilli: 2000,
    receivedAt: new Date('2026-12-01'), status: 'active',
  });

  // Two simultaneous checkouts each asking for 2 bottles when only 2 exist => 1 wins, 1 rejects cleanly!
  const [r1, r2] = await Promise.allSettled([
    createSale(org._id, cashierA, { idempotencyKey: 'race-1', cashTendered: '300.00', items: [{ productId: String(oil._id), qty: 2 }] }),
    createSale(org._id, owner, { idempotencyKey: 'race-2', storeId: String(storeA._id), cashTendered: '300.00', items: [{ productId: String(oil._id), qty: 2 }] }),
  ]);

  const wins = [r1, r2].filter(r => r.status === 'fulfilled');
  const losses = [r1, r2].filter(r => r.status === 'rejected');
  assert.equal(wins.length, 1);
  assert.equal(losses.length, 1);
  assert.equal(losses[0].reason.status, 409);

  const oilLot = await InventoryLot.findOne({ organizationId: org._id, storeId: storeA._id }).lean();
  assert.equal(oilLot.quantityOnHandMilli, 0);

  // Cashier A cannot view store B sales or another store's bill detail
  await assert.rejects(() => listSales(org._id, cashierA, { storeId: String(storeB._id) }), err => err.status === 403);

  // Completed RetailSale is strictly immutable
  const completedId = wins[0].value.sale._id;
  const completedDoc = await RetailSale.findById(completedId);
  completedDoc.billTotalPaise = 1;
  await assert.rejects(() => completedDoc.save(), /immutable/i);
  await assert.rejects(() => RetailSale.deleteOne({ _id: completedId }), /immutable/i);
  await assert.rejects(() => RetailSale.updateOne({ _id: completedId }, { $set: { billTotalPaise: 1 } }), /immutable/i);

  // Still readable via getSaleDetail by assigned Cashier A
  const detail = await getSaleDetail(org._id, cashierA, String(completedId));
  assert.equal(detail.billTotalPaise, 29000);
});

test('4. listSales searches in MongoDB before limit (>100 bills), escapes regex, computes full summary & isolates stores', async () => {
  await clearDb();
  const org = await Organization.create({ name: 'High Volume Mart', businessType: 'retail' });
  const otherOrg = await Organization.create({ name: 'Other Mart', businessType: 'retail' });
  const storeA = await Store.create({ organizationId: org._id, name: 'Main Store', nameKey: 'main store', code: 'MAIN', codeKey: 'MAIN', active: true });
  const storeB = await Store.create({ organizationId: org._id, name: 'South Branch', nameKey: 'south branch', code: 'STH', codeKey: 'STH', active: true });
  const owner = await User.create({ organizationId: org._id, name: 'Owner', email: 'o4@pos.test', passwordHash: 'h', role: 'admin', storeIds: [] });
  const cashierA = await User.create({ organizationId: org._id, name: 'Cashier Main', email: 'c4a@pos.test', passwordHash: 'h', role: 'employee', storeIds: [storeA._id] });

  const prodAId = new mongoose.Types.ObjectId();
  const prodBId = new mongoose.Types.ObjectId();
  const docs = [];
  const baseTime = Date.parse('2026-12-08T01:00:00.000Z');

  // Insert 105 completed Store A bills: oldest bill #1 is a unique promo SKU/regex-like name "Ghee (Pure) [500ml]"
  for (let i = 1; i <= 105; i += 1) {
    const isOldest = i === 1;
    const isStoreB = i > 105;
    docs.push({
      _id: new mongoose.Types.ObjectId(),
      organizationId: org._id,
      storeId: isStoreB ? storeB._id : storeA._id,
      storeName: isStoreB ? storeB.name : storeA.name,
      storeCode: isStoreB ? storeB.code : storeA.code,
      billNumber: `BILL-2026-${String(i).padStart(4, '0')}`,
      idempotencyKey: `hist-${i}`,
      payloadHash: `hash-${i}`,
      saleDate: '2026-12-08',
      paymentMethod: 'cash',
      billSubtotalPaise: 10000,
      billTaxPaise: 0,
      billTotalPaise: isOldest ? 25000 : 10000,
      cashTenderedPaise: isOldest ? 25000 : 10000,
      changeDuePaise: 0,
      status: 'completed',
      processingStage: 'completed',
      auditDone: true,
      cashierId: cashierA._id,
      cashierName: isOldest ? 'Special Cashier' : 'Cashier Main',
      cashierRole: 'employee',
      items: [{
        productId: isOldest ? prodAId : prodBId,
        productName: isOldest ? 'Ghee (Pure) [500ml]' : 'Regular Rice 1kg',
        sku: isOldest ? 'GHEE-500' : 'RICE-1KG',
        unit: 'pcs',
        qty: 1,
        qtyMilli: 1000,
        sellingPricePaise: isOldest ? 25000 : 10000,
        taxRateBps: 0,
        lineTaxablePaise: isOldest ? 25000 : 10000,
        lineTaxIncludedPaise: 0,
        lineAmountPaise: isOldest ? 25000 : 10000,
      }],
      createdAt: new Date(baseTime + i * 1000),
      updatedAt: new Date(baseTime + i * 1000),
    });
  }

  // Add Store B bill + other organization bill that must be isolated from Cashier A / org queries
  docs.push(
    {
      _id: new mongoose.Types.ObjectId(),
      organizationId: org._id,
      storeId: storeB._id,
      storeName: storeB.name,
      storeCode: storeB.code,
      billNumber: 'BILL-2026-9001',
      idempotencyKey: 'hist-storeB',
      payloadHash: 'hash-storeB',
      saleDate: '2026-12-08',
      paymentMethod: 'cash',
      billSubtotalPaise: 50000,
      billTaxPaise: 0,
      billTotalPaise: 50000,
      cashTenderedPaise: 50000,
      changeDuePaise: 0,
      status: 'completed',
      processingStage: 'completed',
      auditDone: true,
      cashierId: owner._id,
      cashierName: 'Branch B Staff',
      cashierRole: 'admin',
      items: [{
        productId: prodAId,
        productName: 'Ghee (Pure) [500ml]',
        sku: 'GHEE-500',
        unit: 'pcs',
        qty: 2,
        qtyMilli: 2000,
        sellingPricePaise: 25000,
        taxRateBps: 0,
        lineTaxablePaise: 50000,
        lineTaxIncludedPaise: 0,
        lineAmountPaise: 50000,
      }],
      createdAt: new Date(baseTime + 200000),
      updatedAt: new Date(baseTime + 200000),
    },
    {
      _id: new mongoose.Types.ObjectId(),
      organizationId: otherOrg._id,
      storeId: new mongoose.Types.ObjectId(),
      storeName: 'Foreign Store',
      storeCode: 'FRN',
      billNumber: 'BILL-2026-9999',
      idempotencyKey: 'hist-other-org',
      payloadHash: 'hash-other-org',
      saleDate: '2026-12-08',
      paymentMethod: 'cash',
      billSubtotalPaise: 99000,
      billTaxPaise: 0,
      billTotalPaise: 99000,
      cashTenderedPaise: 99000,
      changeDuePaise: 0,
      status: 'completed',
      processingStage: 'completed',
      auditDone: true,
      cashierId: owner._id,
      cashierName: 'Foreign Cashier',
      cashierRole: 'admin',
      items: [{
        productId: prodAId,
        productName: 'Ghee (Pure) [500ml]',
        sku: 'GHEE-500',
        unit: 'pcs',
        qty: 1,
        qtyMilli: 1000,
        sellingPricePaise: 99000,
        taxRateBps: 0,
        lineTaxablePaise: 99000,
        lineTaxIncludedPaise: 0,
        lineAmountPaise: 99000,
      }],
      createdAt: new Date(baseTime + 300000),
      updatedAt: new Date(baseTime + 300000),
    },
  );
  await RetailSale.collection.insertMany(docs);

  // 1. Unfiltered Cashier query with limit=50 returns 50 displayed items, yet summary counts ALL 105 Store A bills!
  const cashierPage = await listSales(org._id, cashierA, { limit: 50 });
  assert.equal(cashierPage.items.length, 50);
  assert.equal(cashierPage.summary.billsCount, 105);
  // 104 * 10000 + 25000 = 1065000 paise (excludes Store B & otherOrg!)
  assert.equal(cashierPage.summary.totalSalesPaise, 1065000);

  // 2. Oldest bill #1 (beyond latest 100 records) IS found when searching by SKU or escaped regex text
  const byOldSku = await listSales(org._id, cashierA, { search: 'GHEE-500', limit: 20 });
  assert.equal(byOldSku.items.length, 1);
  assert.equal(byOldSku.items[0].billNumber, 'BILL-2026-0001');
  assert.equal(byOldSku.summary.billsCount, 1);
  assert.equal(byOldSku.summary.totalSalesPaise, 25000);

  const byEscapedRegex = await listSales(org._id, cashierA, { search: '(Pure) [500ml]', limit: 20 });
  assert.equal(byEscapedRegex.items.length, 1);
  assert.equal(byEscapedRegex.items[0].billNumber, 'BILL-2026-0001');

  // Wildcard regex characters like ".*" must be treated literally (0 matches), not match everything
  const literalRegex = await listSales(org._id, cashierA, { search: '.*' });
  assert.equal(literalRegex.items.length, 0);
  assert.equal(literalRegex.summary.billsCount, 0);
  assert.equal(literalRegex.summary.totalSalesPaise, 0);

  // 3. Owner sees both Store A and Store B across org (106 bills total) without otherOrg
  const ownerSearch = await listSales(org._id, owner, { search: 'Ghee (Pure) [500ml]' });
  assert.equal(ownerSearch.items.length, 2);
  assert.equal(ownerSearch.summary.billsCount, 2);
  assert.equal(ownerSearch.summary.totalSalesPaise, 75000);

  const ownerAll = await listSales(org._id, owner, { limit: 100 });
  assert.equal(ownerAll.items.length, 100);
  assert.equal(ownerAll.summary.billsCount, 106);
  assert.equal(ownerAll.summary.totalSalesPaise, 1115000);
});
