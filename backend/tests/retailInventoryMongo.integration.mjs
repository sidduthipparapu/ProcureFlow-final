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
import StockAdjustment from '../src/models/StockAdjustment.js';
import StockTransfer from '../src/models/StockTransfer.js';
import TransferReceipt from '../src/models/TransferReceipt.js';
import WastageRecord from '../src/models/WastageRecord.js';
import QuarantineOperation from '../src/models/QuarantineOperation.js';

import { runStage4InventoryMigration } from '../src/scripts/migrateStage4Inventory.js';
import {
  acquireMutationGuards,
  releaseGuards,
  atomicDeductLot,
  upsertAndPromoteFencedLot,
  pruneFinalizedLotMarkers,
} from '../src/services/stockMutationGuardService.js';
import {
  getInventorySummary,
  listStockMovements,
  listRetailAuditEvents,
} from '../src/services/retailInventoryQueryService.js';
import {
  quarantineLot,
  releaseQuarantinedLot,
  reconcileQuarantineById,
  createStockAdjustment,
  approveStockAdjustment,
  reconcileCycleCountConflict,
  reconcileAdjustment,
  createWastageRecord,
  reconcileWastage,
} from '../src/services/retailInventoryOpsService.js';
import {
  createTransfer,
  dispatchTransfer,
  createTransferReceipt,
  reconcileTransferReceipt,
} from '../src/services/retailTransferService.js';
import {
  listReplenishmentSuggestions,
  createDraftPoFromReplenishment,
  updateReplenishmentDraftPo,
} from '../src/services/retailReplenishmentService.js';
import { createGrn } from '../src/services/retailProcurementService.js';

const MONGO_URI = process.env.MONGO_INTEGRATION_URI || 'mongodb://127.0.0.1:27018/procureflow_stage4_mongo_test';

let org;
let admin;
let buyer;
let mgr1;
let mgr2;
let staff1;
let storeA;
let storeB;
let vendor1;
let prodKg;
let prodPcs;

async function resetAllCollections() {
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
    StockAdjustment.deleteMany({}),
    StockTransfer.deleteMany({}),
    TransferReceipt.deleteMany({}),
    WastageRecord.deleteMany({}),
    QuarantineOperation.deleteMany({}),
  ]);

  org = await Organization.create({ name: 'Stage4 Retail Mart', businessType: 'retail' });
  storeA = await Store.create({ organizationId: org._id, name: 'Main Branch', nameKey: 'main branch', code: 'STR-A', codeKey: 'STR-A', active: true });
  storeB = await Store.create({ organizationId: org._id, name: 'West Branch', nameKey: 'west branch', code: 'STR-B', codeKey: 'STR-B', active: true });

  admin = await User.create({ organizationId: org._id, name: 'Admin One', email: 'admin@s4.test', passwordHash: 'h', role: 'admin', storeIds: [] });
  buyer = await User.create({ organizationId: org._id, name: 'Buyer One', email: 'buyer@s4.test', passwordHash: 'h', role: 'procurement', storeIds: [] });
  mgr1 = await User.create({ organizationId: org._id, name: 'Mgr A', email: 'mgra@s4.test', passwordHash: 'h', role: 'manager', storeIds: [storeA._id] });
  mgr2 = await User.create({ organizationId: org._id, name: 'Mgr B', email: 'mgrb@s4.test', passwordHash: 'h', role: 'manager', storeIds: [storeB._id] });
  staff1 = await User.create({ organizationId: org._id, name: 'Staff A', email: 'staffa@s4.test', passwordHash: 'h', role: 'employee', storeIds: [storeA._id] });

  vendor1 = await Vendor.create({ organizationId: org._id, name: 'FreshFarms Co', nameKey: 'freshfarms co', email: 'ff@vendor.test', active: true });
  prodKg = await Product.create({
    organizationId: org._id,
    name: 'Basmati Rice',
    nameKey: 'basmati rice',
    sku: 'RICE-1KG',
    skuKey: 'RICE-1KG',
    category: 'Grains',
    categoryKey: 'grains',
    unit: 'kg',
    purchasePricePaise: 12000,
    sellingPricePaise: 15000,
    reorderThreshold: 10,
    trackBatchExpiry: true,
    active: true,
  });
  prodPcs = await Product.create({
    organizationId: org._id,
    name: 'Olive Oil Bottle',
    nameKey: 'olive oil bottle',
    sku: 'OIL-BTL',
    skuKey: 'OIL-BTL',
    category: 'Oils',
    categoryKey: 'oils',
    unit: 'pcs',
    purchasePricePaise: 45000,
    sellingPricePaise: 55000,
    reorderThreshold: 5,
    trackBatchExpiry: false,
    active: true,
  });
}

test.before(async () => {
  await mongoose.connect(MONGO_URI, { serverSelectionTimeoutMS: 5000 });
  await mongoose.connection.dropDatabase();
  await Promise.all([
    Organization, User, Store, Vendor, Product, RetailSequence,
    RetailPurchaseOrder, GoodsReceipt, InventoryLot, StockMovement,
    StockMutationGuard, RetailAuditEvent, StockAdjustment, StockTransfer,
    TransferReceipt, WastageRecord, QuarantineOperation,
  ].map(m => m.createIndexes()));
});

test.after(async () => {
  if (mongoose.connection.readyState === 1) {
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  }
});

test('1. Stage 4 migration safely upgrades legacy Stage 3 index & milli-unit fields preserving records', async () => {
  await resetAllCollections();
  // Simulate a Stage 3 legacy DB collection state (non-partial unique index + unrelated index + lots missing milli fields)
  await InventoryLot.collection.dropIndexes();
  await InventoryLot.collection.createIndex(
    { organizationId: 1, sourceGrnId: 1, sourceLineKey: 1 },
    { unique: true, name: 'organizationId_1_sourceGrnId_1_sourceLineKey_1' },
  );
  await InventoryLot.collection.createIndex({ organizationId: 1, batchNumber: 1 }, { name: 'custom_unrelated_idx' });

  const grnId = new mongoose.Types.ObjectId();
  await InventoryLot.collection.insertOne({
    organizationId: org._id,
    storeId: storeA._id,
    productId: prodKg._id,
    sourceGrnId: grnId,
    sourceLineKey: '0:0',
    unit: 'kg',
    unitCostPaise: 12000,
    initialQty: 12.345,
    quantityOnHand: 12.345,
    receivedAt: new Date(),
    status: 'active',
  });
  await StockMovement.collection.insertOne({
    organizationId: org._id,
    storeId: storeA._id,
    productId: prodKg._id,
    type: 'grn_receipt',
    quantityDelta: 12.345,
    unit: 'kg',
    unitCostPaise: 12000,
    reason: 'Legacy Stage 3 GRN',
    referenceType: 'grn',
    referenceId: grnId,
    sourceLineKey: '0:0',
    actorId: mgr1._id,
    actorName: mgr1.name,
    actorRole: 'manager',
    at: new Date(),
  });

  // Dry run mutates nothing
  const dry = await runStage4InventoryMigration({ dryRun: true });
  assert.equal(dry.legacyIndexPresent, true);
  assert.equal(dry.legacyIndexReplaced, false);
  assert.equal(dry.lotsNeedingBackfill, 1);
  assert.equal(dry.movementsNeedingBackfill, 1);

  const afterDryLot = await InventoryLot.collection.findOne({ sourceGrnId: grnId });
  assert.equal(afterDryLot.quantityOnHandMilli, undefined);

  // Actual migration + idempotent rerun
  const run1 = await runStage4InventoryMigration({ dryRun: false });
  assert.equal(run1.legacyIndexReplaced, true);
  assert.equal(run1.lotsBackfilled, 1);
  assert.equal(run1.movementsBackfilled, 1);

  const run2 = await runStage4InventoryMigration({ dryRun: false });
  assert.equal(run2.legacyIndexPresent, false);
  assert.equal(run2.lotsBackfilled, 0);
  assert.equal(run2.movementsBackfilled, 0);

  const migratedLot = await InventoryLot.collection.findOne({ sourceGrnId: grnId });
  assert.equal(migratedLot.quantityOnHandMilli, 12345);
  assert.equal(migratedLot.sourceType, 'grn');

  const idxs = await InventoryLot.collection.indexes();
  assert.ok(idxs.some(i => i.name === 'custom_unrelated_idx'));
  await InventoryLot.collection.dropIndex('custom_unrelated_idx');

  // Verify multiple null sourceGrnId lots from adjustments now succeed without E11000
  const { adjustment: a1 } = await createStockAdjustment(org._id, admin, {
    idempotencyKey: 'mig-adj-key-1',
    storeId: storeA._id.toString(),
    mode: 'manual_delta',
    reasonCode: 'found_stock',
    lines: [{ productId: prodPcs._id.toString(), deltaQty: 5 }],
  });
  const { adjustment: a2 } = await createStockAdjustment(org._id, admin, {
    idempotencyKey: 'mig-adj-key-2',
    storeId: storeA._id.toString(),
    mode: 'manual_delta',
    reasonCode: 'found_stock',
    lines: [{ productId: prodPcs._id.toString(), deltaQty: 3 }],
  });
  assert.equal(a1.status, 'completed');
  assert.equal(a2.status, 'completed');
});

test('2. Real MongoDB concurrent deductions against same lot prevent negative stock', async () => {
  await resetAllCollections();
  const lot = await InventoryLot.create({
    organizationId: org._id,
    storeId: storeA._id,
    productId: prodKg._id,
    sourceType: 'adjustment',
    sourceRefId: new mongoose.Types.ObjectId(),
    sourceLineKey: 'init:0',
    unit: 'kg',
    unitCostPaise: 10000,
    initialQty: 10,
    quantityOnHand: 10,
    initialQtyMilli: 10000,
    quantityOnHandMilli: 10000,
    receivedAt: new Date(),
    status: 'active',
  });

  const attempts = await Promise.allSettled(
    [0, 1, 2, 3, 4].map(i => atomicDeductLot({
      organizationId: org._id,
      storeId: storeA._id,
      lotId: lot._id,
      deductMilli: 4000,
      opKey: `concurrent:${i}`,
      refType: 'adjustment',
      refId: new mongoose.Types.ObjectId(),
      allowedStatuses: ['active'],
      lockedEpoch: 0,
    })),
  );

  const ok = attempts.filter(r => r.status === 'fulfilled').length;
  const fail = attempts.filter(r => r.status === 'rejected').length;
  assert.equal(ok, 2);
  assert.equal(fail, 3);

  const refreshed = await InventoryLot.findById(lot._id).lean();
  assert.equal(refreshed.quantityOnHandMilli, 2000);
  assert.equal(refreshed.appliedDeductions.length, 2);
});

test('3. Database-enforced concurrent duplicate idempotency requests create exactly 1 doc and 1 stock change', async () => {
  await resetAllCollections();

  // Seed initial lot via adjustment
  await createStockAdjustment(org._id, admin, {
    idempotencyKey: 'seed-lot-concurrent-01',
    storeId: storeA._id.toString(),
    mode: 'manual_delta',
    reasonCode: 'opening_balance',
    lines: [{ productId: prodKg._id.toString(), deltaQty: 50, batchNumber: 'BATCH-1', expiryDate: '2027-12-31' }],
  });
  const seedLot = await InventoryLot.findOne({ organizationId: org._id, storeId: storeA._id, productId: prodKg._id });

  // Concurrent identical adjustments
  const adjPay = {
    idempotencyKey: 'concurrent-adj-dup-01',
    storeId: storeA._id.toString(),
    mode: 'manual_delta',
    reasonCode: 'shrinkage',
    lines: [{ productId: prodKg._id.toString(), deltaQty: -5 }],
  };
  await Promise.allSettled([
    createStockAdjustment(org._id, admin, adjPay),
    createStockAdjustment(org._id, admin, adjPay),
    createStockAdjustment(org._id, admin, adjPay),
  ]);
  assert.equal(await StockAdjustment.countDocuments({ organizationId: org._id, idempotencyKey: 'concurrent-adj-dup-01' }), 1);

  // Concurrent identical quarantine splits
  const qPay = { idempotencyKey: 'concurrent-qrn-dup-01', quantity: 2, reason: 'quality_hold' };
  await Promise.allSettled([
    quarantineLot(org._id, mgr1, seedLot._id.toString(), qPay),
    quarantineLot(org._id, mgr1, seedLot._id.toString(), qPay),
  ]);
  assert.equal(await QuarantineOperation.countDocuments({ organizationId: org._id, idempotencyKey: 'concurrent-qrn-dup-01' }), 1);

  // Concurrent identical wastage
  const wPay = {
    idempotencyKey: 'concurrent-wst-dup-01',
    storeId: storeA._id.toString(),
    reason: 'damaged',
    lines: [{ lotId: seedLot._id.toString(), quantity: 3 }],
  };
  await Promise.allSettled([
    createWastageRecord(org._id, admin, wPay),
    createWastageRecord(org._id, admin, wPay),
  ]);
  assert.equal(await WastageRecord.countDocuments({ organizationId: org._id, idempotencyKey: 'concurrent-wst-dup-01' }), 1);

  // Transfer create -> concurrent identical dispatch -> concurrent identical receipt
  const { transfer } = await createTransfer(org._id, admin, {
    idempotencyKey: 'concurrent-trf-create-01',
    sourceStoreId: storeA._id.toString(),
    destinationStoreId: storeB._id.toString(),
    items: [{ productId: prodKg._id.toString(), requestedQty: 10 }],
  });
  await Promise.allSettled([
    dispatchTransfer(org._id, admin, transfer._id.toString(), { idempotencyKey: 'concurrent-disp-01' }),
    dispatchTransfer(org._id, admin, transfer._id.toString(), { idempotencyKey: 'concurrent-disp-01' }),
  ]);
  assert.equal(await StockMovement.countDocuments({ organizationId: org._id, referenceType: 'transfer', referenceId: transfer._id }), 1);

  const recPay = {
    idempotencyKey: 'concurrent-trc-dup-01',
    receivedDate: '2026-12-08',
    items: [{ lineKey: '0', receivedQty: 10, damagedQty: 0, shortageQty: 0 }],
  };
  await Promise.allSettled([
    createTransferReceipt(org._id, mgr2, transfer._id.toString(), recPay),
    createTransferReceipt(org._id, mgr2, transfer._id.toString(), recPay),
  ]);
  assert.equal(await TransferReceipt.countDocuments({ organizationId: org._id, idempotencyKey: 'concurrent-trc-dup-01' }), 1);

  // Mismatched payload reuse returns 409
  await assert.rejects(
    () => createTransferReceipt(org._id, mgr2, transfer._id.toString(), {
      idempotencyKey: 'concurrent-trc-dup-01',
      receivedDate: '2026-12-08',
      items: [{ lineKey: '0', receivedQty: 9, damagedQty: 0, shortageQty: 1 }],
    }),
    err => err.status === 409,
  );

  // Verify exact storeA balance: 50 - 5 - 2 (split out) - 3 - 10 = 30 kg active sellable at Store A
  const sumA = await getInventorySummary(org._id, admin, { storeId: storeA._id.toString() });
  assert.deepEqual(sumA.totalsByUnit, [{ unit: 'kg', sellableQty: 30, expiredQty: 0, quarantinedQty: 2 }]);
});

test('4. Crash after InventoryLot deduction before parent update & permanent marker pruning', async () => {
  await resetAllCollections();
  await createStockAdjustment(org._id, admin, {
    idempotencyKey: 'seed-crash-01',
    storeId: storeA._id.toString(),
    mode: 'manual_delta',
    reasonCode: 'opening_balance',
    lines: [{ productId: prodPcs._id.toString(), deltaQty: 20 }],
  });
  const lot = await InventoryLot.findOne({ organizationId: org._id, storeId: storeA._id, productId: prodPcs._id });

  await assert.rejects(
    () => createStockAdjustment(org._id, admin, {
      idempotencyKey: 'crash-after-lot-01',
      storeId: storeA._id.toString(),
      mode: 'manual_delta',
      reasonCode: 'shrinkage',
      lines: [{ productId: prodPcs._id.toString(), deltaQty: -7 }],
    }, {
      _faultHook: async stage => {
        if (stage === 'after_adjustment_lot_deduct') throw new Error('Simulated crash after InventoryLot deduction');
      },
    }),
    /Simulated crash/,
  );

  // Verify lot already deducted to 13 with pending marker while StockAdjustment is still processing
  const midLot = await InventoryLot.findById(lot._id).lean();
  assert.equal(midLot.quantityOnHandMilli, 13000);
  assert.equal(midLot.appliedDeductions[0].status, 'pending');

  // Reconcile / retry same idempotencyKey MUST NOT deduct again
  const { adjustment } = await createStockAdjustment(org._id, admin, {
    idempotencyKey: 'crash-after-lot-01',
    storeId: storeA._id.toString(),
    mode: 'manual_delta',
    reasonCode: 'shrinkage',
    lines: [{ productId: prodPcs._id.toString(), deltaQty: -7 }],
  });
  assert.equal(adjustment.status, 'completed');

  const doneLot = await InventoryLot.findById(lot._id).lean();
  assert.equal(doneLot.quantityOnHandMilli, 13000);
  assert.equal(doneLot.appliedDeductions[0].status, 'finalized');

  // Backdate finalized marker > 30 days and prune; permanent durable doc still blocks old retry!
  await InventoryLot.updateOne(
    { _id: lot._id },
    { $set: { 'appliedDeductions.0.at': new Date(Date.now() - 35 * 86400000) } },
  );
  const pruned = await pruneFinalizedLotMarkers(org._id, lot._id, { olderThanDays: 30 });
  assert.equal(pruned, 1);

  const replayOld = await createStockAdjustment(org._id, admin, {
    idempotencyKey: 'crash-after-lot-01',
    storeId: storeA._id.toString(),
    mode: 'manual_delta',
    reasonCode: 'shrinkage',
    lines: [{ productId: prodPcs._id.toString(), deltaQty: -7 }],
  });
  assert.equal(replayOld.replayed, true);
  assert.equal((await InventoryLot.findById(lot._id).lean()).quantityOnHandMilli, 13000);
});

test('5. Complete stale-worker fencing for NEW lots, chained fencing recovery & post-promotion retry', async () => {
  await resetAllCollections();

  // 5a & 5b: W1 creates 2-line adjustment; W1 pauses before inserting lots; W2 steals expired lease (saving D1 in pendingFenceTargets)
  // and crashes halfway after placeholder 1 of 2; W3 recovers W2's expired lease using persisted pendingFenceTargets!
  const adjDoc = await StockAdjustment.create({
    organizationId: org._id,
    adjustmentNumber: 'ADJ-TEST-0001',
    storeId: storeA._id,
    storeName: storeA.name,
    storeCode: storeA.code,
    mode: 'manual_delta',
    status: 'processing',
    reasonCode: 'found_stock',
    processingStage: 'created',
    idempotencyKey: 'fence-test-adj-01',
    payloadHash: 'hash-1',
    createdBy: admin._id,
    createdByName: admin.name,
    createdByRole: 'admin',
    lines: [
      { lineKey: '0', productId: prodKg._id, productName: prodKg.name, sku: prodKg.sku, unit: 'kg', trackBatchExpiry: true, batchNumber: 'F1', expiryDate: '2027-12-31', expectedNewLotSourceKey: '0:gain', deltaQty: 5, deltaQtyMilli: 5000, unitCostPaise: 12000, lineCostImpactPaise: 60000 },
      { lineKey: '1', productId: prodPcs._id, productName: prodPcs.name, sku: prodPcs.sku, unit: 'pcs', trackBatchExpiry: false, expectedNewLotSourceKey: '1:gain', deltaQty: 8, deltaQtyMilli: 8000, unitCostPaise: 45000, lineCostImpactPaise: 360000 },
    ],
  });

  // W1 acquires both guards at epoch 1 and then stalls past lease expiry
  const w1Guards = await acquireMutationGuards(
    org._id,
    [{ storeId: storeA._id, productId: prodKg._id }, { storeId: storeA._id, productId: prodPcs._id }],
    { holderType: 'adjustment', holderId: adjDoc._id, mode: 'mutate' },
  );
  const w1EpochKg = w1Guards.epochs[`${storeA._id}:${prodKg._id}`];
  const w1EpochPcs = w1Guards.epochs[`${storeA._id}:${prodPcs._id}`];
  // Simulate W1 lease expiry on both guards
  await StockMutationGuard.updateMany(
    { organizationId: org._id },
    { $set: { 'activeLock.expiresAt': new Date(Date.now() - 5000) } },
  );

  // W2 steals expired locks and crashes mid-placeholder for prodPcs guard
  await assert.rejects(
    () => acquireMutationGuards(
      org._id,
      [{ storeId: storeA._id, productId: prodPcs._id }],
      {
        holderType: 'adjustment',
        holderId: new mongoose.Types.ObjectId(),
        mode: 'mutate',
        _faultHook: async stage => {
          if (stage === 'after_fence_placeholder') throw new Error('W2 crashed mid-placeholder');
        },
      },
    ),
    /W2 crashed mid-placeholder/,
  );

  // Verify pendingFenceTargets STILL preserves original adjustment adjDoc!
  const pcsGuardAfterCrash = await StockMutationGuard.findOne({ organizationId: org._id, storeId: storeA._id, productId: prodPcs._id }).lean();
  assert.equal(pcsGuardAfterCrash.pendingFenceTargets.length, 1);
  assert.equal(String(pcsGuardAfterCrash.pendingFenceTargets[0].holderId), String(adjDoc._id));

  // Force W2's crashed lock expired and have W3 recover fencing cleanly!
  await StockMutationGuard.updateMany({ organizationId: org._id }, { $set: { 'activeLock.expiresAt': new Date(Date.now() - 5000) } });
  const w3Guards = await acquireMutationGuards(
    org._id,
    [{ storeId: storeA._id, productId: prodKg._id }, { storeId: storeA._id, productId: prodPcs._id }],
    { holderType: 'adjustment', holderId: new mongoose.Types.ObjectId(), mode: 'mutate' },
  );
  await releaseGuards(org._id, w3Guards.guards, w3Guards.lockToken);

  // Now paused W1 wakes up and tries to insert/promote stock using its stale epochs (w1EpochKg, w1EpochPcs) -> MUST FAIL CLOSED!
  await assert.rejects(
    () => upsertAndPromoteFencedLot({
      organizationId: org._id,
      storeId: storeA._id,
      productId: prodPcs._id,
      sourceType: 'adjustment',
      sourceRefId: adjDoc._id,
      sourceLineKey: '1:gain',
      unit: 'pcs',
      unitCostPaise: 45000,
      qtyMilli: 8000,
      lockedEpoch: w1EpochPcs,
    }),
    err => err.code === 'GUARD_FENCE_LOST',
  );
  // Also assert zero sellable/quarantined stock exposed for W1's failed attempts!
  const exposedLots = await InventoryLot.find({ organizationId: org._id, status: { $in: ['active', 'quarantined'] } }).lean();
  assert.equal(exposedLots.length, 0);

  // 5c: Clean reconciliation promotes placeholders AND test post-promotion crash recovery without E11000
  await assert.rejects(
    () => reconcileAdjustment(org._id, adjDoc, {
      actor: admin,
      _faultHook: async stage => {
        if (stage === 'after_lot_promote') throw new Error('Crash right after lot promotion before movement');
      },
    }),
    /Crash right after lot promotion/,
  );

  // Retry reconciliation cleanly completes remaining lot + movements without duplicate key error!
  const reloadedAdj = await StockAdjustment.findById(adjDoc._id);
  const completed = await reconcileAdjustment(org._id, reloadedAdj, { actor: admin });
  assert.equal(completed.status, 'completed');

  const finalActive = await InventoryLot.find({ organizationId: org._id, status: 'active' }).lean();
  assert.equal(finalActive.length, 2);
  assert.equal(await StockMovement.countDocuments({ organizationId: org._id, referenceType: 'adjustment', referenceId: adjDoc._id }), 2);
});

test('6. Stable cycle-count snapshots & stale-conflict detection under multi-SKU concurrency', async () => {
  await resetAllCollections();
  await createStockAdjustment(org._id, admin, {
    idempotencyKey: 'cc-seed-1',
    storeId: storeA._id.toString(),
    mode: 'manual_delta',
    reasonCode: 'opening_balance',
    lines: [
      { productId: prodKg._id.toString(), deltaQty: 10, batchNumber: 'CC1', expiryDate: '2027-12-31' },
      { productId: prodPcs._id.toString(), deltaQty: 15 },
    ],
  });

  // 6a: Cycle count submitted while an active guard holds the SKU sees clean post-release state (or fails RESOURCE_BUSY on long lock, never partial)
  const blocker = await acquireMutationGuards(
    org._id,
    [{ storeId: storeA._id, productId: prodKg._id }],
    { holderType: 'adjustment', holderId: new mongoose.Types.ObjectId(), mode: 'mutate' },
  );
  await assert.rejects(
    () => createStockAdjustment(org._id, mgr1, {
      idempotencyKey: 'cc-while-locked-1',
      storeId: storeA._id.toString(),
      mode: 'cycle_count',
      reasonCode: 'cycle_count_variance',
      lines: [{ productId: prodKg._id.toString(), physicalQty: 9 }],
    }),
    err => err.code === 'RESOURCE_BUSY',
  );
  await releaseGuards(org._id, blocker.guards, blocker.lockToken);

  // 6b & 6c: Multi-SKU partial guard test — lock second SKU (prodPcs) while multi-SKU cycle count targets prodKg + prodPcs:
  // canonical sorted locking prevents reading SKU A post-op and SKU B mid-op!
  const multiBlocker = await acquireMutationGuards(
    org._id,
    [{ storeId: storeA._id, productId: prodPcs._id }],
    { holderType: 'transfer_dispatch', holderId: new mongoose.Types.ObjectId(), mode: 'mutate' },
  );
  await assert.rejects(
    () => createStockAdjustment(org._id, mgr1, {
      idempotencyKey: 'cc-multi-partial-lock',
      storeId: storeA._id.toString(),
      mode: 'cycle_count',
      reasonCode: 'cycle_count_variance',
      lines: [
        { productId: prodKg._id.toString(), physicalQty: 9 },
        { productId: prodPcs._id.toString(), physicalQty: 14 },
      ],
    }),
    err => err.code === 'RESOURCE_BUSY',
  );
  await releaseGuards(org._id, multiBlocker.guards, multiBlocker.lockToken);

  // Submit multi-product cycle count after mutation completes (snapshot acquires both sorted locks cleanly)
  const { adjustment: cc } = await createStockAdjustment(org._id, mgr1, {
    idempotencyKey: 'cc-multi-01',
    storeId: storeA._id.toString(),
    mode: 'cycle_count',
    reasonCode: 'cycle_count_variance',
    lines: [
      { productId: prodKg._id.toString(), physicalQty: 9 },
      { productId: prodPcs._id.toString(), physicalQty: 14 },
    ],
  });
  assert.equal(cc.status, 'completed');
  // Simulated high impact to ensure pending_approval? Total delta: 1kg*120 + 1pcs*450 = 570 INR < 5000, wait: let's force >20 delta in real test or approve check!
  // Let's test pending approval via large variance (>20 qty)
  await resetAllCollections();
  await createStockAdjustment(org._id, admin, {
    idempotencyKey: 'cc-seed-big',
    storeId: storeA._id.toString(),
    mode: 'manual_delta',
    reasonCode: 'opening_balance',
    lines: [{ productId: prodKg._id.toString(), deltaQty: 40, batchNumber: 'CCB', expiryDate: '2027-12-31' }],
  });

  const { adjustment: largeCc } = await createStockAdjustment(org._id, mgr1, {
    idempotencyKey: 'cc-large-pending-1',
    storeId: storeA._id.toString(),
    mode: 'cycle_count',
    reasonCode: 'cycle_count_variance',
    lines: [{ productId: prodKg._id.toString(), physicalQty: 15 }],
  });
  assert.equal(largeCc.status, 'pending_approval');

  // Now an intervening Stage 3 GRN completion mutates Store A prodKg BEFORE admin approves cycle count!
  const po = await RetailPurchaseOrder.create({
    organizationId: org._id,
    poNumber: 'RPO-CC-1',
    storeId: storeA._id,
    storeName: storeA.name,
    storeCode: storeA.code,
    vendorId: vendor1._id,
    vendorName: vendor1.name,
    status: 'ordered',
    subtotalPaise: 60000,
    taxTotalPaise: 0,
    grandTotalPaise: 60000,
    createdBy: buyer._id,
    createdByName: buyer.name,
    items: [{
      productId: prodKg._id,
      productName: prodKg.name,
      sku: prodKg.sku,
      unit: 'kg',
      trackBatchExpiry: true,
      orderedQty: 5,
      unitCostPaise: 12000,
      taxRateBps: 0,
      lineSubtotalPaise: 60000,
      lineTaxPaise: 0,
      lineTotalPaise: 60000,
    }],
  });
  await createGrn(org._id, mgr1, {
    idempotencyKey: 'grn-intervene-01',
    purchaseOrderId: po._id.toString(),
    receivedDate: '2026-12-08',
    items: [{
      poLineId: po.items[0]._id.toString(),
      acceptedQty: 5,
      damagedQty: 0,
      rejectedQty: 0,
      batches: [{ batchNumber: 'GRN-B1', expiryDate: '2027-12-31', acceptedQty: 5 }],
    }],
  });

  // Admin approval MUST detect stale_conflict via atomic StockMutationGuard epoch check and reject blind overwrite!
  await assert.rejects(
    () => approveStockAdjustment(org._id, admin, largeCc._id.toString(), { idempotencyKey: 'app-stale-1' }),
    err => err.code === 'CYCLE_COUNT_STALE',
  );
  const conflicted = await StockAdjustment.findById(largeCc._id).lean();
  assert.equal(conflicted.status, 'stale_conflict');
  // Stock remains untouched (45 kg)!
  assert.deepEqual((await getInventorySummary(org._id, admin, { storeId: storeA._id.toString() })).totalsByUnit, [
    { unit: 'kg', sellableQty: 45, expiredQty: 0, quarantinedQty: 0 },
  ]);

  // Explicit admin conflict reconciliation applies cleanly
  const resolved = await reconcileCycleCountConflict(org._id, admin, largeCc._id.toString(), {
    resolutionMode: 'apply_new_physical_count',
    reason: 'Verified physical bin after GRN',
    lines: [{ lineKey: '0', newPhysicalQty: 20 }],
  });
  assert.equal(resolved.status, 'completed');
  assert.deepEqual((await getInventorySummary(org._id, admin, { storeId: storeA._id.toString() })).totalsByUnit, [
    { unit: 'kg', sellableQty: 20, expiredQty: 0, quarantinedQty: 0 },
  ]);
});

test('7 & 8. Partial transfer receipts, shortage allocation, damaged quarantine + audit recovery & quarantine split', async () => {
  await resetAllCollections();
  await createStockAdjustment(org._id, admin, {
    idempotencyKey: 'trf-seed-1',
    storeId: storeA._id.toString(),
    mode: 'manual_delta',
    reasonCode: 'opening_balance',
    lines: [{ productId: prodKg._id.toString(), deltaQty: 100, batchNumber: 'LOT-T1', expiryDate: '2027-12-31' }],
  });

  const { transfer } = await createTransfer(org._id, admin, {
    idempotencyKey: 'trf-cr-2step',
    sourceStoreId: storeA._id.toString(),
    destinationStoreId: storeB._id.toString(),
    items: [{ productId: prodKg._id.toString(), requestedQty: 100 }],
  });
  await dispatchTransfer(org._id, mgr1, transfer._id.toString(), { idempotencyKey: 'trf-disp-2step' });

  // Partial receipt 1: 60 kg good -> transfer remains in_transit
  const r1 = await createTransferReceipt(org._id, mgr2, transfer._id.toString(), {
    idempotencyKey: 'trc-partial-1',
    receivedDate: '2026-12-08',
    items: [{ lineKey: '0', receivedQty: 60, damagedQty: 0, shortageQty: 0 }],
  });
  assert.equal(r1.transfer.status, 'in_transit');
  assert.equal(r1.transfer.items[0].cumulativeReceivedQty, 60);

  // Replay receipt 1 -> replayed without extra lot
  const r1Dup = await createTransferReceipt(org._id, mgr2, transfer._id.toString(), {
    idempotencyKey: 'trc-partial-1',
    receivedDate: '2026-12-08',
    items: [{ lineKey: '0', receivedQty: 60, damagedQty: 0, shortageQty: 0 }],
  });
  assert.equal(r1Dup.replayed, true);

  // Receipt 2 with crash BEFORE damaged audit -> recover! 30 kg good + 5 kg damaged + 5 kg shortage
  await assert.rejects(
    () => createTransferReceipt(org._id, mgr2, transfer._id.toString(), {
      idempotencyKey: 'trc-partial-2',
      receivedDate: '2026-12-08',
      items: [{ lineKey: '0', receivedQty: 30, damagedQty: 5, shortageQty: 5 }],
    }, {
      _faultHook: async stage => {
        if (stage === 'after_transfer_damaged_audit') throw new Error('Crash after damaged audit');
      },
    }),
    /Crash after damaged audit/,
  );

  const rec2Pending = await TransferReceipt.findOne({ organizationId: org._id, idempotencyKey: 'trc-partial-2' });
  const r2Done = await reconcileTransferReceipt(org._id, rec2Pending);
  assert.equal(r2Done.status, 'completed');
  assert.equal(r2Done.items[0].lotAllocations[0].shortageMilli, 5000);

  const trfClosed = await StockTransfer.findById(transfer._id).lean();
  assert.equal(trfClosed.status, 'received_with_variance');
  assert.equal(trfClosed.items[0].cumulativeReceivedQty, 90);
  assert.equal(trfClosed.items[0].cumulativeDamagedQty, 5);
  assert.equal(trfClosed.items[0].cumulativeShortageQty, 5);

  // Verify Store B has 90 kg active, 5 kg quarantined, and NO wastage yet!
  const sumB = await getInventorySummary(org._id, admin, { storeId: storeB._id.toString() });
  assert.deepEqual(sumB.totalsByUnit, [{ unit: 'kg', sellableQty: 90, expiredQty: 0, quarantinedQty: 5 }]);

  // Now discard 5 kg damaged quarantined lot via Wastage + audit crash recovery
  const qLot = await InventoryLot.findOne({ organizationId: org._id, storeId: storeB._id, status: 'quarantined' });
  await assert.rejects(
    () => createWastageRecord(org._id, admin, {
      idempotencyKey: 'wst-dmg-recover-1',
      storeId: storeB._id.toString(),
      reason: 'damaged',
      lines: [{ lotId: qLot._id.toString(), quantity: 5 }],
    }, {
      _faultHook: async stage => {
        if (stage === 'after_wastage_movement') throw new Error('Crash after wastage movement before audit');
      },
    }),
    /Crash after wastage movement/,
  );
  const wstPending = await WastageRecord.findOne({ organizationId: org._id, idempotencyKey: 'wst-dmg-recover-1' });
  const wstDone = await reconcileWastage(org._id, wstPending, { actor: admin });
  assert.equal(wstDone.status, 'completed');

  const sumBFinal = await getInventorySummary(org._id, admin, { storeId: storeB._id.toString() });
  assert.deepEqual(sumBFinal.totalsByUnit, [{ unit: 'kg', sellableQty: 90, expiredQty: 0, quarantinedQty: 0 }]);

  // Partial quarantine split crash recovery & release + audit verification
  const bActiveLot = await InventoryLot.findOne({ organizationId: org._id, storeId: storeB._id, status: 'active' });
  await assert.rejects(
    () => quarantineLot(org._id, mgr2, bActiveLot._id.toString(), {
      idempotencyKey: 'qrn-split-crash-1',
      quantity: 10,
      reason: 'quality_hold',
    }, {
      _faultHook: async stage => {
        if (stage === 'after_quarantine_movements') throw new Error('Crash after quarantine movements before audit');
      },
    }),
    /Crash after quarantine movements/,
  );
  const qPending = await QuarantineOperation.findOne({ organizationId: org._id, idempotencyKey: 'qrn-split-crash-1' });
  const qDone = await reconcileQuarantineById(org._id, mgr2, qPending._id.toString());
  assert.equal(qDone.status, 'completed');

  // Verify net physical quantity across quarantine split movements equals 0
  const movs = await listStockMovements(org._id, admin, { storeId: storeB._id.toString(), type: 'quarantine_hold' });
  const netBucketDelta = movs.items.reduce((s, m) => s + m.quantityDelta, 0);
  assert.equal(netBucketDelta, 0);

  // Release split child lot back to active
  await releaseQuarantinedLot(org._id, mgr2, qDone.childLotId.toString(), { idempotencyKey: 'rel-split-1' });
  const audits = await listRetailAuditEvents(org._id, admin, { storeId: storeB._id.toString() });
  assert.ok(audits.items.some(a => a.action === 'retail.transfer.received_damaged'));
  assert.ok(audits.items.some(a => a.action === 'retail.wastage.posted'));
  assert.ok(audits.items.some(a => a.action === 'retail.lot.quarantine_split'));
  assert.ok(audits.items.some(a => a.action === 'retail.lot.quarantine_released'));
});

test('9 & 10. Fractional precision across repeated operations & replenishment deduplication', async () => {
  await resetAllCollections();
  // Seed 4.000 kg (32 x 0.125 kg)
  await createStockAdjustment(org._id, admin, {
    idempotencyKey: 'frac-seed-1',
    storeId: storeA._id.toString(),
    mode: 'manual_delta',
    reasonCode: 'opening_balance',
    lines: [{ productId: prodKg._id.toString(), deltaQty: 4, batchNumber: 'FRAC', expiryDate: '2027-12-31' }],
  });
  for (let i = 0; i < 32; i++) {
    await createStockAdjustment(org._id, admin, {
      idempotencyKey: `frac-sub-${i}`,
      storeId: storeA._id.toString(),
      mode: 'manual_delta',
      reasonCode: 'sampling_or_internal_use',
      lines: [{ productId: prodKg._id.toString(), deltaQty: -0.125 }],
    });
  }
  const depletedLot = await InventoryLot.findOne({ organizationId: org._id, storeId: storeA._id, productId: prodKg._id }).lean();
  assert.equal(depletedLot.quantityOnHandMilli, 0);
  assert.equal(depletedLot.quantityOnHand, 0);
  assert.equal(depletedLot.status, 'depleted');

  // Replenishment checks & draft deduplication
  const rep1 = await listReplenishmentSuggestions(org._id, buyer, { storeId: storeA._id.toString() });
  const riceSug = rep1.items.find(i => i.sku === 'RICE-1KG');
  assert.equal(riceSug.replenishmentStatus, 'needs_draft');
  assert.equal(riceSug.suggestedOrderQty, 20); // 2x threshold (10 * 2) - 0

  const po1 = await createDraftPoFromReplenishment(org._id, buyer, {
    storeId: storeA._id.toString(),
    vendorId: vendor1._id.toString(),
    items: [{ productId: prodKg._id.toString(), orderedQty: 20, unitCost: '120', taxPercent: '0' }],
  });
  assert.equal(po1.status, 'draft');
  assert.equal(po1.sourceType, 'replenishment');

  // Second draft PO for same store+product blocked with 409 DUPLICATE_REPLENISHMENT_DRAFT
  await assert.rejects(
    () => createDraftPoFromReplenishment(org._id, buyer, {
      storeId: storeA._id.toString(),
      vendorId: vendor1._id.toString(),
      items: [{ productId: prodKg._id.toString(), orderedQty: 15, unitCost: '120', taxPercent: '0' }],
    }),
    err => err.code === 'DUPLICATE_REPLENISHMENT_DRAFT',
  );

  // Edit existing draft instead
  const edited = await updateReplenishmentDraftPo(org._id, buyer, po1._id.toString(), {
    vendorId: vendor1._id.toString(),
    items: [{ productId: prodKg._id.toString(), orderedQty: 25, unitCost: '120', taxPercent: '0' }],
  });
  assert.equal(edited.items[0].orderedQty, 25);

  const rep2 = await listReplenishmentSuggestions(org._id, buyer, { storeId: storeA._id.toString() });
  assert.equal(rep2.items.find(i => i.sku === 'RICE-1KG').replenishmentStatus, 'covered_by_draft');
});
