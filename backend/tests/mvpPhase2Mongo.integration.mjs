import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';

import Organization from '../src/models/Organization.js';
import User from '../src/models/User.js';
import Store from '../src/models/Store.js';
import Vendor from '../src/models/Vendor.js';
import Product from '../src/models/Product.js';
import RetailSequence from '../src/models/RetailSequence.js';
import RetailPurchaseOrder from '../src/models/RetailPurchaseOrder.js';
import GoodsReceipt from '../src/models/GoodsReceipt.js';
import InventoryLot from '../src/models/InventoryLot.js';
import StockMovement from '../src/models/StockMovement.js';
import StockMutationGuard from '../src/models/StockMutationGuard.js';
import RetailAuditEvent from '../src/models/RetailAuditEvent.js';

import {
  createRetailPo,
  submitRetailPo,
  decideRetailPo,
  createGrn,
  createQuickReceipt,
  listQuickReceipts,
  reconcileQuickReceiptById,
  listGrns,
} from '../src/services/retailProcurementService.js';
import { getInventorySummary } from '../src/services/retailInventoryQueryService.js';
import { indiaToday } from '../src/utils/retailProcurementRules.js';

const MONGO_URI = process.env.MONGO_INTEGRATION_URI || 'mongodb://127.0.0.1:27018/procureflow_mvp_phase2_test';

async function clearDb() {
  await Promise.all([
    Organization.deleteMany({}),
    User.deleteMany({}),
    Store.deleteMany({}),
    Vendor.deleteMany({}),
    Product.deleteMany({}),
    RetailSequence.deleteMany({}),
    RetailPurchaseOrder.deleteMany({}),
    GoodsReceipt.deleteMany({}),
    InventoryLot.deleteMany({}),
    StockMovement.collection.deleteMany({}),
    StockMutationGuard.deleteMany({}),
    RetailAuditEvent.collection.deleteMany({}),
  ]);
}

test.before(async () => {
  await mongoose.connect(MONGO_URI, { serverSelectionTimeoutMS: 5000 });
  await mongoose.connection.dropDatabase();
  await Promise.all([
    Organization, User, Store, Vendor, Product, RetailSequence,
    RetailPurchaseOrder, GoodsReceipt, InventoryLot, StockMovement,
    StockMutationGuard, RetailAuditEvent,
  ].map(m => m.createIndexes()));
});

test.after(async () => {
  if (mongoose.connection.readyState === 1) {
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  }
});

test('1. Single-store quick receiving updates lots/movements/valuation with cost fallback & leaves Product cost unchanged', async () => {
  await clearDb();
  const org = await Organization.create({ name: 'Market 01', businessType: 'retail' });
  const mainStore = await Store.create({
    organizationId: org._id,
    name: 'Main Store',
    nameKey: 'main store',
    code: 'MAIN',
    codeKey: 'MAIN',
    active: true,
  });
  const owner = await User.create({ organizationId: org._id, name: 'Shop Owner', email: 'owner1@p2.test', passwordHash: 'h', role: 'admin', storeIds: [] });
  const vendor = await Vendor.create({ organizationId: org._id, name: 'Grain House', nameKey: 'grain house', category: 'Groceries', active: true });
  const rice = await Product.create({
    organizationId: org._id,
    name: 'Basmati Rice',
    nameKey: 'basmati rice',
    sku: 'RICE-1',
    skuKey: 'RICE-1',
    category: 'Grains',
    categoryKey: 'grains',
    unit: 'kg',
    purchasePricePaise: 8000,
    sellingPricePaise: 9800,
    trackBatchExpiry: false,
    active: true,
  });
  const milk = await Product.create({
    organizationId: org._id,
    name: 'Full Cream Milk',
    nameKey: 'full cream milk',
    sku: 'MLK-500',
    skuKey: 'MLK-500',
    category: 'Dairy',
    categoryKey: 'dairy',
    unit: 'pack',
    purchasePricePaise: 5000,
    sellingPricePaise: 5800,
    trackBatchExpiry: true,
    active: true,
  });

  const today = indiaToday();
  const { receipt, replayed } = await createQuickReceipt(org._id, owner, {
    idempotencyKey: 'p2-single-1',
    vendorId: String(vendor._id),
    receivedDate: today,
    deliveryReference: 'SUP-409',
    items: [
      { productId: String(rice._id), qty: '1.375' },
      { productId: String(milk._id), qty: 4, unitCost: '52.25', batchNumber: 'MLK-01', expiryDate: '2099-01-15' },
    ],
  });

  assert.equal(replayed, false);
  assert.equal(receipt.receiptType, 'quick_receive');
  assert.equal(String(receipt.storeId), String(mainStore._id));
  assert.equal(receipt.storeCode, 'MAIN');
  assert.equal(receipt.status, 'completed');
  // 1.375 * 8000 = 11000 paise; 4 * 5225 = 20900 paise -> 31900 paise
  assert.equal(receipt.totalCostPaise, 31900);

  const lots = await InventoryLot.find({ organizationId: org._id, sourceGrnId: receipt._id }).sort('sourceLineKey').lean();
  assert.equal(lots.length, 2);
  assert.equal(lots[0].status, 'active');
  assert.equal(lots[0].initialQtyMilli, 1375);
  assert.equal(lots[0].unitCostPaise, 8000);
  assert.equal(lots[1].status, 'active');
  assert.equal(lots[1].initialQtyMilli, 4000);
  assert.equal(lots[1].unitCostPaise, 5225);
  assert.equal(lots[1].batchNumber, 'MLK-01');

  const moves = await StockMovement.find({ organizationId: org._id, referenceId: receipt._id }).sort('sourceLineKey').lean();
  assert.equal(moves.length, 2);
  assert.equal(moves[0].type, 'grn_receipt');
  assert.equal(moves[0].quantityDeltaMilli, 1375);
  assert.equal(moves[1].quantityDeltaMilli, 4000);

  // Master Product prices untouched
  const freshRice = await Product.findById(rice._id).lean();
  const freshMilk = await Product.findById(milk._id).lean();
  assert.equal(freshRice.purchasePricePaise, 8000);
  assert.equal(freshMilk.purchasePricePaise, 5000);

  // Inventory summary reflects received stock immediately
  const summary = await getInventorySummary(org._id, owner, { storeId: String(mainStore._id) });
  assert.equal(summary.totalActiveSkus, 2);
  assert.equal(summary.valuationPaise, 31900);
});

test('2. Crash after lot promotion before movement/completion recovers cleanly without duplicate lots or stock', async () => {
  await clearDb();
  const org = await Organization.create({ name: 'Crash Mart', businessType: 'retail' });
  const store = await Store.create({ organizationId: org._id, name: 'Main Store', nameKey: 'main store', code: 'MAIN', codeKey: 'MAIN', active: true });
  const owner = await User.create({ organizationId: org._id, name: 'Owner', email: 'owner2@p2.test', passwordHash: 'h', role: 'admin', storeIds: [] });
  const vendor = await Vendor.create({ organizationId: org._id, name: 'Spice Hub', nameKey: 'spice hub', category: 'Spices', active: true });
  const pepper = await Product.create({
    organizationId: org._id,
    name: 'Black Pepper',
    nameKey: 'black pepper',
    sku: 'PEP-100',
    skuKey: 'PEP-100',
    category: 'Spices',
    categoryKey: 'spices',
    unit: 'kg',
    purchasePricePaise: 40000,
    sellingPricePaise: 49000,
    active: true,
  });

  const payload = {
    idempotencyKey: 'p2-crash-key-1',
    vendorId: String(vendor._id),
    receivedDate: indiaToday(),
    items: [{ productId: String(pepper._id), qty: '2.500', unitCost: '410.00' }],
  };

  // Inject crash right after lot promotion before StockMovement and receipt completion
  await assert.rejects(
    () => createQuickReceipt(org._id, owner, payload, {
      _faultHook: async stage => {
        if (stage === 'after_lots_upserted') throw new Error('Simulated worker crash after lot promotion');
      },
    }),
    /Simulated worker crash after lot promotion/,
  );

  // Verify mid-crash DB state: lot promoted active, guard released, no movements yet, receipt processing
  const inProgress = await GoodsReceipt.findOne({ organizationId: org._id, idempotencyKey: 'p2-crash-key-1' }).lean();
  assert.equal(inProgress.status, 'processing');
  assert.equal(await InventoryLot.countDocuments({ organizationId: org._id }), 1);
  assert.equal(await StockMovement.countDocuments({ organizationId: org._id }), 0);

  // Different payload using the interrupted key must still return 409
  await assert.rejects(
    () => createQuickReceipt(org._id, owner, {
      ...payload,
      items: [{ productId: String(pepper._id), qty: '9.000', unitCost: '410.00' }],
    }),
    err => err.status === 409,
  );

  // Retry with identical payload completes recovery without duplicate lots or stock
  const recovered = await createQuickReceipt(org._id, owner, payload);
  assert.equal(recovered.receipt.status, 'completed');
  assert.equal(await InventoryLot.countDocuments({ organizationId: org._id }), 1);
  assert.equal(await StockMovement.countDocuments({ organizationId: org._id }), 1);
  assert.equal(await RetailAuditEvent.countDocuments({ organizationId: org._id }), 1);

  // Replay after completion returns replayed: true with no changes
  const replay = await createQuickReceipt(org._id, owner, payload);
  assert.equal(replay.replayed, true);
  assert.equal(replay.receipt.grnNumber, recovered.receipt.grnNumber);
  assert.equal(await InventoryLot.countDocuments({ organizationId: org._id }), 1);
  assert.equal(await StockMovement.countDocuments({ organizationId: org._id }), 1);

  const sum = await getInventorySummary(org._id, owner, { storeId: String(store._id) });
  assert.equal(sum.valuationPaise, 102500);
});

test('3. Multi-store requires explicit storeId, preserves actual stored codes, and guards expired/inactive inputs', async () => {
  await clearDb();
  const org = await Organization.create({ name: 'Express Branch (STR-02).', businessType: 'retail' });
  const storeA = await Store.create({ organizationId: org._id, name: 'Main Supermarket (STR-01)', nameKey: 'main supermarket (str-01)', code: 'STR-02', codeKey: 'STR-02', active: true });
  const storeB = await Store.create({ organizationId: org._id, name: 'Express Branch', nameKey: 'express branch', code: 'STR-01', codeKey: 'STR-01', active: true });
  const owner = await User.create({ organizationId: org._id, name: 'Owner', email: 'owner3@p2.test', passwordHash: 'h', role: 'admin', storeIds: [] });
  const vendor = await Vendor.create({ organizationId: org._id, name: 'Metro Supply', nameKey: 'metro supply', category: 'General', active: true });
  const inactiveVendor = await Vendor.create({ organizationId: org._id, name: 'Inactive Supply', nameKey: 'inactive supply', category: 'General', active: false });
  const tea = await Product.create({
    organizationId: org._id,
    name: 'Assam Tea',
    nameKey: 'assam tea',
    sku: 'TEA-500',
    skuKey: 'TEA-500',
    category: 'Beverages',
    categoryKey: 'beverages',
    unit: 'pack',
    purchasePricePaise: 9000,
    sellingPricePaise: 11500,
    trackBatchExpiry: true,
    active: true,
  });

  // Multi-store missing storeId -> 400
  await assert.rejects(
    () => createQuickReceipt(org._id, owner, {
      idempotencyKey: 'multi-missing',
      vendorId: String(vendor._id),
      receivedDate: indiaToday(),
      items: [{ productId: String(tea._id), qty: 2, batchNumber: 'B1', expiryDate: '2099-05-01' }],
    }),
    err => err.status === 400 && err.code === 'STORE_SELECTION_REQUIRED',
  );

  // Expired batch rejected
  await assert.rejects(
    () => createQuickReceipt(org._id, owner, {
      idempotencyKey: 'multi-expired',
      storeId: String(storeA._id),
      vendorId: String(vendor._id),
      receivedDate: indiaToday(),
      items: [{ productId: String(tea._id), qty: 2, batchNumber: 'B-OLD', expiryDate: '2020-01-01' }],
    }),
    err => err.status === 400,
  );

  // Inactive vendor rejected
  await assert.rejects(
    () => createQuickReceipt(org._id, owner, {
      idempotencyKey: 'multi-inactive-vendor',
      storeId: String(storeA._id),
      vendorId: String(inactiveVendor._id),
      receivedDate: indiaToday(),
      items: [{ productId: String(tea._id), qty: 2, batchNumber: 'B1', expiryDate: '2099-05-01' }],
    }),
    err => err.status === 409,
  );

  const storeAUpdatedBefore = storeA.updatedAt.toISOString();
  const { receipt } = await createQuickReceipt(org._id, owner, {
    idempotencyKey: 'multi-explicit-ok',
    storeId: String(storeA._id),
    vendorId: String(vendor._id),
    receivedDate: indiaToday(),
    items: [{ productId: String(tea._id), qty: 5, batchNumber: 'T-09', expiryDate: '2099-05-01' }],
  });

  assert.equal(receipt.storeName, 'Main Supermarket (STR-01)');
  assert.equal(receipt.storeCode, 'STR-02');

  // Verify existing stores remain unmutated
  const freshStoreA = await Store.findById(storeA._id).lean();
  const freshStoreB = await Store.findById(storeB._id).lean();
  assert.equal(freshStoreA.updatedAt.toISOString(), storeAUpdatedBefore);
  assert.equal(freshStoreA.code, 'STR-02');
  assert.equal(freshStoreB.code, 'STR-01');
});

test('4. Cashier denied, legacy receipts treated cleanly, and PO-GRN regression passes intact', async () => {
  await clearDb();
  const org = await Organization.create({ name: 'Compat Mart', businessType: 'retail' });
  const store = await Store.create({ organizationId: org._id, name: 'Main Store', nameKey: 'main store', code: 'MAIN', codeKey: 'MAIN', active: true });
  const owner = await User.create({ organizationId: org._id, name: 'Owner', email: 'owner4@p2.test', passwordHash: 'h', role: 'admin', storeIds: [] });
  const ownerApprover = await User.create({ organizationId: org._id, name: 'Co-Owner', email: 'owner4b@p2.test', passwordHash: 'h', role: 'admin', storeIds: [] });
  const cashier = await User.create({ organizationId: org._id, name: 'Cashier', email: 'cashier4@p2.test', passwordHash: 'h', role: 'employee', storeIds: [store._id] });
  const vendor = await Vendor.create({ organizationId: org._id, name: 'Apex Distributors', nameKey: 'apex distributors', category: 'FMCG', active: true });
  const soap = await Product.create({
    organizationId: org._id,
    name: 'Bath Soap',
    nameKey: 'bath soap',
    sku: 'SOAP-1',
    skuKey: 'SOAP-1',
    category: 'Personal Care',
    categoryKey: 'personal care',
    unit: 'pcs',
    purchasePricePaise: 2500,
    sellingPricePaise: 3200,
    active: true,
  });

  // Cashier 403 on create, list, reconcile
  await assert.rejects(
    () => createQuickReceipt(org._id, cashier, {
      idempotencyKey: 'c-deny',
      vendorId: String(vendor._id),
      receivedDate: indiaToday(),
      items: [{ productId: String(soap._id), qty: 1 }],
    }),
    err => err.status === 403,
  );
  await assert.rejects(() => listQuickReceipts(org._id, cashier), err => err.status === 403);
  await assert.rejects(() => reconcileQuickReceiptById(org._id, cashier, new mongoose.Types.ObjectId()), err => err.status === 403);

  // Legacy PO-GRN inserted straight to raw collection without receiptType
  await GoodsReceipt.collection.insertOne({
    _id: new mongoose.Types.ObjectId(),
    organizationId: org._id,
    grnNumber: 'GRN-2025-0099',
    idempotencyKey: 'raw-legacy-grn',
    payloadHash: 'legacy-hash',
    purchaseOrderId: new mongoose.Types.ObjectId(),
    poNumber: 'RPO-2026-0001',
    storeId: store._id,
    storeName: 'Main Store',
    storeCode: 'MAIN',
    vendorId: vendor._id,
    vendorName: vendor.name,
    receivedDate: indiaToday(),
    status: 'completed',
    processingStage: 'completed',
    poUpdated: true,
    receivedBy: owner._id,
    receivedByName: owner.name,
    items: [{
      poLineId: new mongoose.Types.ObjectId(),
      productId: soap._id,
      productName: soap.name,
      sku: soap.sku,
      unit: soap.unit,
      unitCostPaise: 2500,
      orderedQtySnapshot: 10,
      previouslyProcessedQty: 0,
      receivedQty: 10,
      acceptedQty: 10,
      batches: [{ acceptedQty: 10, lotUpserted: true, movementRecorded: true }],
    }],
    createdAt: new Date(),
    updatedAt: new Date(),
  });

  // New PO -> GRN workflow still passes completely intact
  const draftPo = await createRetailPo(org._id, owner, {
    storeId: String(store._id),
    vendorId: String(vendor._id),
    items: [{ productId: String(soap._id), orderedQty: 6, unitCost: '24.00' }],
  });
  const submittedPo = await submitRetailPo(org._id, owner, String(draftPo._id));
  const orderedPo = submittedPo.status === 'pending_approval'
    ? await decideRetailPo(org._id, ownerApprover, String(submittedPo._id), { action: 'approve' })
    : submittedPo;
  const { grn } = await createGrn(org._id, owner, {
    purchaseOrderId: String(orderedPo._id),
    idempotencyKey: 'po-grn-regression-1',
    receivedDate: indiaToday(),
    items: [{ poLineId: String(orderedPo.items[0]._id), acceptedQty: 6 }],
  });
  assert.equal(grn.receiptType, 'po_grn');
  assert.equal(grn.status, 'completed');

  // Create a Phase 2 quick receipt alongside them
  const { receipt: quick } = await createQuickReceipt(org._id, owner, {
    idempotencyKey: 'quick-alongside-po',
    vendorId: String(vendor._id),
    receivedDate: indiaToday(),
    items: [{ productId: String(soap._id), qty: 3 }],
  });
  assert.equal(quick.receiptType, 'quick_receive');

  // Verify isolation: default listGrns (without receiptType) excludes quick receipts and includes legacy PO-GRNs
  const quickList = await listQuickReceipts(org._id, owner);
  assert.equal(quickList.length, 1);
  assert.equal(quickList[0].grnNumber, quick.grnNumber);

  const poGrns = await listGrns(org._id, owner);
  assert.equal(poGrns.length, 2);
  assert.ok(poGrns.every(g => g.receiptType === 'po_grn'));
  assert.ok(poGrns.some(g => g.grnNumber === 'GRN-2025-0099' && g.receiptType === 'po_grn'));
  assert.ok(poGrns.some(g => g.grnNumber === grn.grnNumber && g.receiptType === 'po_grn'));
  assert.equal(poGrns.some(g => g.grnNumber === quick.grnNumber), false);
});
