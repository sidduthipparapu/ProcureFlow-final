import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';

import Organization from '../src/models/Organization.js';
import User from '../src/models/User.js';
import Store from '../src/models/Store.js';
import Product from '../src/models/Product.js';
import InventoryLot from '../src/models/InventoryLot.js';
import StockMutationGuard from '../src/models/StockMutationGuard.js';
import StockMovement from '../src/models/StockMovement.js';
import StockAdjustment from '../src/models/StockAdjustment.js';
import RetailSequence from '../src/models/RetailSequence.js';
import RetailAuditEvent from '../src/models/RetailAuditEvent.js';

import * as authService from '../src/services/authService.js';
import {
  ensureDefaultRetailStore,
  resolveOrgStoreId,
  createRetailMember,
  retailDashboard,
} from '../src/services/retailMasterService.js';
import { createStockAdjustment } from '../src/services/retailInventoryOpsService.js';
import { runMvpPhase1Migration } from '../src/scripts/migrateMvpPhase1.js';

const MONGO_URI = process.env.MONGO_INTEGRATION_URI || 'mongodb://127.0.0.1:27018/procureflow_mvp_phase1_test';

async function clearDb() {
  await Promise.all([
    Organization.deleteMany({}),
    User.deleteMany({}),
    Store.deleteMany({}),
    Product.deleteMany({}),
    InventoryLot.deleteMany({}),
    StockMutationGuard.deleteMany({}),
    StockMovement.collection.deleteMany({}),
    RetailAuditEvent.collection.deleteMany({}),
    StockAdjustment.deleteMany({}),
    RetailSequence.deleteMany({}),
  ]);
}

test.before(async () => {
  await mongoose.connect(MONGO_URI, { serverSelectionTimeoutMS: 5000 });
  await mongoose.connection.dropDatabase();
  await Promise.all([
    Organization, User, Store, Product, InventoryLot,
    StockMutationGuard, StockMovement, RetailAuditEvent, StockAdjustment, RetailSequence,
  ].map(m => m.createIndexes()));
});

test.after(async () => {
  if (mongoose.connection.readyState === 1) {
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  }
});

test('1. Retail registration creates Owner + Main Store (MAIN) and recovers idempotently without duplicate org/user on fault', async () => {
  await clearDb();

  // Simulate hard crash after Org + Owner created, before Main Store created (no compensation ran)
  await assert.rejects(
    () => authService.register({
      name: 'G-Mart Owner',
      organizationName: 'G-Mart Local',
      email: 'owner@gmart.test',
      password: 'Password123',
      businessType: 'retail',
    }, {
      _skipCompensation: true,
      _faultBeforeDefaultStore: async () => { throw new Error('Simulated crash before Main Store upsert'); },
    }),
    /Simulated crash before Main Store/,
  );

  assert.equal(await Organization.countDocuments({}), 1);
  assert.equal(await User.countDocuments({}), 1);
  assert.equal(await Store.countDocuments({}), 0);

  // Wrong password retry must NOT gain recovery access
  await assert.rejects(
    () => authService.register({
      name: 'G-Mart Owner',
      organizationName: 'G-Mart Local',
      email: 'owner@gmart.test',
      password: 'WrongPassword123',
      businessType: 'retail',
    }),
    err => err.status === 409,
  );

  // Matching retry recovers cleanly without duplicate org or duplicate user, and creates Main Store!
  const recovered = await authService.register({
    name: 'G-Mart Owner',
    organizationName: 'G-Mart Local',
    email: 'owner@gmart.test',
    password: 'Password123',
    businessType: 'retail',
  });
  assert.equal(recovered.user.role, 'admin');
  assert.equal(await Organization.countDocuments({}), 1);
  assert.equal(await User.countDocuments({}), 1);
  assert.equal(await Store.countDocuments({}), 1);

  const mainStore = await Store.findOne({ organizationId: recovered.organization.id }).lean();
  assert.equal(mainStore.name, 'Main Store');
  assert.equal(mainStore.code, 'MAIN');
  assert.equal(mainStore.active, true);

  // Subsequent normal duplicate registration rejects cleanly with 409
  await assert.rejects(
    () => authService.register({
      name: 'G-Mart Owner',
      organizationName: 'G-Mart Local',
      email: 'owner@gmart.test',
      password: 'Password123',
      businessType: 'retail',
    }),
    err => err.status === 409,
  );
});

test('2. Concurrent default-store initialization against real MongoDB creates exactly 1 Main Store (MAIN)', async () => {
  await clearDb();
  const org = await Organization.create({ name: 'Concurrent Mart', businessType: 'retail' });

  const results = await Promise.all([
    ensureDefaultRetailStore(org._id),
    ensureDefaultRetailStore(org._id),
    ensureDefaultRetailStore(org._id),
    ensureDefaultRetailStore(org._id),
    ensureDefaultRetailStore(org._id),
  ]);

  assert.equal(await Store.countDocuments({ organizationId: org._id }), 1);
  const storeIds = new Set(results.map(r => String(r.store._id)));
  assert.equal(storeIds.size, 1);
});

test('3, 4 & 5. Migration & store safety: preserves STR-01 single-store, preserves multi-store, blocks inactive-only reactivation & reruns idempotently', async () => {
  await clearDb();

  // Org A: Zero stores (needs MAIN)
  const orgZero = await Organization.create({ name: 'Zero Store Shop', businessType: 'retail' });
  const unlinkedCashier = await User.create({
    organizationId: orgZero._id,
    name: 'Cashier Zero',
    email: 'c0@s.test',
    passwordHash: 'hash',
    role: 'employee',
    storeIds: [],
  });

  // Org B: Existing STR-01 single-store with live InventoryLot & StockMutationGuard
  const orgStr01 = await Organization.create({ name: 'Existing STR-01 Shop', businessType: 'retail' });
  const str01 = await Store.create({
    organizationId: orgStr01._id,
    name: 'Corner Shop',
    nameKey: 'corner shop',
    code: 'STR-01',
    codeKey: 'STR-01',
    active: true,
  });
  const ownerB = await User.create({ organizationId: orgStr01._id, name: 'Owner B', email: 'ob@s.test', passwordHash: 'h', role: 'admin' });
  const prod = await Product.create({
    organizationId: orgStr01._id,
    name: 'Sugar 1kg',
    nameKey: 'sugar 1kg',
    sku: 'SUG-1',
    skuKey: 'SUG-1',
    category: 'Staples',
    categoryKey: 'staples',
    unit: 'kg',
    purchasePricePaise: 4000,
    sellingPricePaise: 4800,
    reorderThreshold: 5,
    active: true,
  });
  await InventoryLot.create({
    organizationId: orgStr01._id,
    storeId: str01._id,
    productId: prod._id,
    sourceType: 'adjustment',
    sourceRefId: new mongoose.Types.ObjectId(),
    sourceLineKey: '0:gain',
    unit: 'kg',
    unitCostPaise: 4000,
    initialQty: 10,
    quantityOnHand: 10,
    initialQtyMilli: 10000,
    quantityOnHandMilli: 10000,
    receivedAt: new Date(),
    status: 'active',
  });
  await StockMutationGuard.create({ organizationId: orgStr01._id, storeId: str01._id, productId: prod._id, mutationEpoch: 2 });

  // Org C: Existing multi-store org
  const orgMulti = await Organization.create({ name: 'Multi Branch Co', businessType: 'retail' });
  const st1 = await Store.create({ organizationId: orgMulti._id, name: 'B1', nameKey: 'b1', code: 'BR-1', codeKey: 'BR-1', active: true });
  const st2 = await Store.create({ organizationId: orgMulti._id, name: 'B2', nameKey: 'b2', code: 'BR-2', codeKey: 'BR-2', active: true });

  // Org D: Inactive stores only (0 active)
  const orgInactive = await Organization.create({ name: 'Closed Shop', businessType: 'retail' });
  await Store.create({ organizationId: orgInactive._id, name: 'Old Branch', nameKey: 'old branch', code: 'OLD-1', codeKey: 'OLD-1', active: false });

  // Dry run changes nothing
  const dry = await runMvpPhase1Migration({ dryRun: true });
  assert.equal(dry.orgsNeedingDefaultStore, 1);
  assert.equal(dry.defaultStoresCreated, 0);
  assert.equal(dry.orgsPreservedExistingSingleStore, 1);
  assert.equal(dry.orgsPreservedMultiStore, 1);
  assert.equal(dry.orgsWithInactiveOnlyStores, 1);
  assert.equal(await Store.countDocuments({ organizationId: orgZero._id }), 0);

  // Run migration on dedicated test DB + rerun idempotently
  const run1 = await runMvpPhase1Migration({ dryRun: false });
  assert.equal(run1.defaultStoresCreated, 1);
  assert.equal(run1.staffLinkedToSingleStore, 1);

  const run2 = await runMvpPhase1Migration({ dryRun: false });
  assert.equal(run2.defaultStoresCreated, 0);
  assert.equal(run2.staffLinkedToSingleStore, 0);

  // Verify Org A got MAIN & linked Cashier
  const orgAStores = await Store.find({ organizationId: orgZero._id }).lean();
  assert.equal(orgAStores.length, 1);
  assert.equal(orgAStores[0].code, 'MAIN');
  const linkedCashier = await User.findById(unlinkedCashier._id).lean();
  assert.equal(String(linkedCashier.storeIds[0]), String(orgAStores[0]._id));

  // Verify Org B kept ONLY STR-01, lot & guard intact, and auto-resolves without storeId!
  const orgBStores = await Store.find({ organizationId: orgStr01._id }).lean();
  assert.equal(orgBStores.length, 1);
  assert.equal(orgBStores[0].code, 'STR-01');
  const resolvedB = await resolveOrgStoreId(orgStr01._id, ownerB, null);
  assert.equal(resolvedB, String(str01._id));

  // Create adjustment omitting storeId -> resolves STR-01 cleanly and increments STR-01 guard epoch!
  const { adjustment } = await createStockAdjustment(orgStr01._id, ownerB, {
    idempotencyKey: 'single-store-auto-adj-1',
    mode: 'manual_delta',
    reasonCode: 'found_stock',
    lines: [{ productId: prod._id.toString(), deltaQty: 2 }],
  });
  assert.equal(String(adjustment.storeId), String(str01._id));
  const guardB = await StockMutationGuard.findOne({ organizationId: orgStr01._id, storeId: str01._id, productId: prod._id }).lean();
  assert.equal(guardB.mutationEpoch, 3);

  // Auto-create Cashier in Org B without storeIds -> links STR-01 cleanly!
  const newCashier = await createRetailMember(orgStr01._id, {
    name: 'New Cashier B',
    email: 'cb@s.test',
    password: 'Password123',
    role: 'employee',
  });
  assert.equal(String(newCashier.storeIds[0]._id), String(str01._id));

  // Verify Org C (multi-store) got no MAIN store and refuses silent selection!
  assert.equal(await Store.countDocuments({ organizationId: orgMulti._id }), 2);
  await assert.rejects(
    () => resolveOrgStoreId(orgMulti._id, { role: 'admin' }, null),
    err => err.code === 'STORE_SELECTION_REQUIRED' && err.status === 400,
  );
  // Explicit storeId still works!
  assert.equal(await resolveOrgStoreId(orgMulti._id, { role: 'admin' }, st1._id.toString()), String(st1._id));
  assert.equal(await resolveOrgStoreId(orgMulti._id, { role: 'admin' }, st2._id.toString()), String(st2._id));

  // Verify Org D (inactive only) got NO new MAIN, NO silent reactivation, and clear 409 error!
  const orgDStores = await Store.find({ organizationId: orgInactive._id }).lean();
  assert.equal(orgDStores.length, 1);
  assert.equal(orgDStores[0].code, 'OLD-1');
  assert.equal(orgDStores[0].active, false);
  await assert.rejects(
    () => resolveOrgStoreId(orgInactive._id, { role: 'admin' }, null),
    err => err.code === 'NO_ACTIVE_STORE' && err.status === 409,
  );
  const dashD = await retailDashboard(orgInactive._id, { role: 'admin' });
  assert.equal(dashD.hasInactiveOnlyStores, true);
  assert.equal(dashD.activeStores, 0);
});

test('6. Dashboard live metrics exclude expired, quarantined, pending_grn, pending_commit and redact costs for Cashiers', async () => {
  await clearDb();
  const org = await Organization.create({ name: 'Honest Metrics Shop', businessType: 'retail' });
  const { store } = await ensureDefaultRetailStore(org._id);
  const prod = await Product.create({
    organizationId: org._id,
    name: 'Whole Milk',
    nameKey: 'whole milk',
    sku: 'MILK-1',
    skuKey: 'MILK-1',
    category: 'Dairy',
    categoryKey: 'dairy',
    unit: 'l',
    purchasePricePaise: 5000,
    sellingPricePaise: 6200,
    reorderThreshold: 8,
    trackBatchExpiry: true,
    active: true,
  });

  // Insert 5 L valid active, plus 50 L each in expired, quarantined, pending_grn, pending_commit
  await InventoryLot.create([
    { organizationId: org._id, storeId: store._id, productId: prod._id, sourceType: 'adjustment', sourceRefId: new mongoose.Types.ObjectId(), sourceLineKey: 'ok', unit: 'l', unitCostPaise: 5000, initialQty: 5, quantityOnHand: 5, initialQtyMilli: 5000, quantityOnHandMilli: 5000, expiryDate: new Date('2027-12-31'), receivedAt: new Date(), status: 'active' },
    { organizationId: org._id, storeId: store._id, productId: prod._id, sourceType: 'adjustment', sourceRefId: new mongoose.Types.ObjectId(), sourceLineKey: 'exp', unit: 'l', unitCostPaise: 5000, initialQty: 50, quantityOnHand: 50, initialQtyMilli: 50000, quantityOnHandMilli: 50000, expiryDate: new Date('2020-01-01'), receivedAt: new Date(), status: 'active' },
    { organizationId: org._id, storeId: store._id, productId: prod._id, sourceType: 'adjustment', sourceRefId: new mongoose.Types.ObjectId(), sourceLineKey: 'qrn', unit: 'l', unitCostPaise: 5000, initialQty: 50, quantityOnHand: 50, initialQtyMilli: 50000, quantityOnHandMilli: 50000, expiryDate: null, receivedAt: new Date(), status: 'quarantined' },
    { organizationId: org._id, storeId: store._id, productId: prod._id, sourceType: 'grn', sourceGrnId: new mongoose.Types.ObjectId(), sourceLineKey: 'pg', unit: 'l', unitCostPaise: 5000, initialQty: 50, quantityOnHand: 50, initialQtyMilli: 50000, quantityOnHandMilli: 50000, expiryDate: null, receivedAt: new Date(), status: 'pending_grn' },
    { organizationId: org._id, storeId: store._id, productId: prod._id, sourceType: 'adjustment', sourceRefId: new mongoose.Types.ObjectId(), sourceLineKey: 'pc', unit: 'l', unitCostPaise: 5000, initialQty: 50, quantityOnHand: 50, initialQtyMilli: 50000, quantityOnHandMilli: 50000, expiryDate: null, receivedAt: new Date(), status: 'pending_commit' },
  ]);

  const cashierDash = await retailDashboard(org._id, { role: 'employee', storeIds: [store._id] });
  assert.equal(cashierDash.sellableSkusCount, 1);
  assert.deepEqual(cashierDash.totalsByUnit, [{ unit: 'l', sellableQty: 5, expiredQty: 50, quarantinedQty: 0 }]);
  // Since sellable = 5 <= reorderThreshold (8), it must count as low stock!
  assert.equal(cashierDash.lowStockCount, 1);
  assert.equal('valuationPaise' in cashierDash, false);
});
