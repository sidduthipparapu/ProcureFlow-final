import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';

import Organization from '../src/models/Organization.js';
import User from '../src/models/User.js';
import Store from '../src/models/Store.js';
import Product from '../src/models/Product.js';
import Vendor from '../src/models/Vendor.js';
import GoodsReceipt from '../src/models/GoodsReceipt.js';
import InventoryLot from '../src/models/InventoryLot.js';
import StockMovement from '../src/models/StockMovement.js';
import StockMutationGuard from '../src/models/StockMutationGuard.js';
import RetailAuditEvent from '../src/models/RetailAuditEvent.js';
import RetailSequence from '../src/models/RetailSequence.js';
import RetailSale from '../src/models/RetailSale.js';
import Customer from '../src/models/Customer.js';
import LoyaltyTransaction from '../src/models/LoyaltyTransaction.js';

import { retailDashboard } from '../src/services/retailMasterService.js';
import { createQuickReceipt } from '../src/services/retailProcurementService.js';
import { createSale } from '../src/services/retailSalesService.js';
import { retailReportsOverview } from '../src/services/retailReportsService.js';
import { indiaToday } from '../src/utils/retailProcurementRules.js';
import { addDaysIso } from '../src/utils/retailInventoryRules.js';

const MONGO_URI = process.env.MONGO_INTEGRATION_URI || 'mongodb://127.0.0.1:27018/procureflow_mvp_phase5_test';

async function clearDb() {
  await Promise.all([
    Organization.deleteMany({}),
    User.deleteMany({}),
    Store.deleteMany({}),
    Product.deleteMany({}),
    Vendor.deleteMany({}),
    GoodsReceipt.collection.deleteMany({}),
    InventoryLot.deleteMany({}),
    StockMovement.collection.deleteMany({}),
    StockMutationGuard.deleteMany({}),
    RetailAuditEvent.collection.deleteMany({}),
    RetailSequence.deleteMany({}),
    RetailSale.collection.deleteMany({}),
    Customer.deleteMany({}),
    LoyaltyTransaction.collection.deleteMany({}),
  ]);
}

test.before(async () => {
  await mongoose.connect(MONGO_URI, { serverSelectionTimeoutMS: 5000 });
  if (mongoose.connection.name === 'procureflow') {
    throw new Error('Refusing to run Phase 5 integration tests against primary procureflow database');
  }
  await mongoose.connection.dropDatabase();
  await Promise.all([
    Organization,
    User,
    Store,
    Product,
    Vendor,
    GoodsReceipt,
    InventoryLot,
    StockMovement,
    StockMutationGuard,
    RetailAuditEvent,
    RetailSequence,
    RetailSale,
    Customer,
    LoyaltyTransaction,
  ].map(m => m.createIndexes()));
});

test.after(async () => {
  await clearDb();
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

test('Phase 5 Reports & Dashboard end-to-end: Daily/Monthly/Yearly IST boundaries, revenue ranking, completed-only GRNs, and role scoping', async () => {
  await clearDb();

  const today = indiaToday();
  const thisYear = Number(today.slice(0, 4));
  const currentMonthStart = `${today.slice(0, 7)}-01`;
  const lastYearDate = `${thisYear - 1}-12-31`;

  const org = await Organization.create({ name: 'Laxmi Kirana Mart', businessType: 'retail' });
  const store1 = await Store.create({
    organizationId: org._id, name: 'Main Store', nameKey: 'main store', code: 'MAIN', codeKey: 'MAIN', active: true,
  });
  const store2 = await Store.create({
    organizationId: org._id, name: 'Station Branch', nameKey: 'station branch', code: 'STN2', codeKey: 'STN2', active: true,
  });

  const owner = await User.create({
    organizationId: org._id,
    name: 'Ramesh Owner',
    email: 'owner@laxmi.test',
    passwordHash: 'hash',
    role: 'admin',
    active: true,
    storeIds: [],
  });
  const cashier = await User.create({
    organizationId: org._id,
    name: 'Sita Cashier',
    email: 'cashier@laxmi.test',
    passwordHash: 'hash',
    role: 'employee',
    active: true,
    storeIds: [store1._id],
  });

  const vendor = await Vendor.create({
    organizationId: org._id,
    name: 'Metro Traders',
    nameKey: 'metro traders',
    email: 'supply@metro.test',
    category: 'Wholesale',
    active: true,
  });

  const [ghee, biscuit, salt] = await Promise.all([
    Product.create({
      organizationId: org._id,
      sku: 'GHEE-1L',
      skuKey: 'GHEE-1L',
      name: 'Desi Ghee 1L',
      nameKey: 'desi ghee 1l',
      category: 'Dairy',
      categoryKey: 'dairy',
      unit: 'pcs',
      purchasePricePaise: 52000,
      sellingPricePaise: 65000, // ₹650 per jar -> high revenue!
      taxRateBps: 1200,
      reorderThreshold: 2,
      active: true,
    }),
    Product.create({
      organizationId: org._id,
      sku: 'BISC-10',
      skuKey: 'BISC-10',
      name: 'Glucose Biscuit',
      nameKey: 'glucose biscuit',
      category: 'Snacks',
      categoryKey: 'snacks',
      unit: 'pcs',
      purchasePricePaise: 800,
      sellingPricePaise: 1000, // ₹10 per pack -> high unit qty, lower revenue!
      taxRateBps: 500,
      reorderThreshold: 10,
      active: true,
    }),
    Product.create({
      organizationId: org._id,
      sku: 'SALT-1K',
      skuKey: 'SALT-1K',
      name: 'Iodized Salt 1kg',
      nameKey: 'iodized salt 1kg',
      category: 'Staples',
      categoryKey: 'staples',
      unit: 'kg',
      purchasePricePaise: 1800,
      sellingPricePaise: 2400,
      taxRateBps: 0,
      reorderThreshold: 10, // Will remain low stock after receiving 4 kg in MAIN (and 0 in STN2)
      active: true,
    }),
  ]);

  // 1. Real completed Quick Receives (totalCostPaise = 52000*10 + 800*30 + 1800*4 = 520000 + 24000 + 7200 = 551200)
  await createQuickReceipt(org._id, owner, {
    idempotencyKey: 'qr-phase5-main-0001',
    storeId: store1._id,
    vendorId: vendor._id,
    receivedDate: today,
    items: [
      { productId: ghee._id, qty: 10, unitCost: '520.00' },
      { productId: biscuit._id, qty: 30, unitCost: '8.00' },
      { productId: salt._id, qty: 4, unitCost: '18.00' },
    ],
  });

  // Also receive in store 2 so multi-store reporting can verify store filtering
  await createQuickReceipt(org._id, owner, {
    idempotencyKey: 'qr-phase5-stn2-0002',
    storeId: store2._id,
    vendorId: vendor._id,
    receivedDate: currentMonthStart,
    items: [
      { productId: ghee._id, qty: 5, unitCost: '520.00' }, // 260000 paise
    ],
  });

  // Insert a 'processing' and 'failed' GoodsReceipt directly: MUST NOT be counted!
  await GoodsReceipt.create([
    {
      organizationId: org._id,
      receiptType: 'quick_receive',
      grnNumber: 'GRN-PROC-9991',
      idempotencyKey: 'qr-proc-ignored-0001',
      payloadHash: 'abc',
      storeId: store1._id,
      storeName: store1.name,
      storeCode: store1.code,
      vendorId: vendor._id,
      vendorName: vendor.name,
      receivedDate: today,
      totalCostPaise: 999900,
      status: 'processing',
      processingStage: 'created',
      receivedBy: owner._id,
      receivedByName: owner.name,
      items: [{ productId: ghee._id, productName: ghee.name, sku: ghee.sku, unit: ghee.unit, unitCostPaise: 52000, receivedQty: 19, acceptedQty: 19 }],
    },
    {
      organizationId: org._id,
      receiptType: 'quick_receive',
      grnNumber: 'GRN-FAIL-9992',
      idempotencyKey: 'qr-fail-ignored-0002',
      payloadHash: 'def',
      storeId: store1._id,
      storeName: store1.name,
      storeCode: store1.code,
      vendorId: vendor._id,
      vendorName: vendor.name,
      receivedDate: today,
      totalCostPaise: 888800,
      status: 'failed',
      processingStage: 'created',
      receivedBy: owner._id,
      receivedByName: owner.name,
      items: [{ productId: ghee._id, productName: ghee.name, sku: ghee.sku, unit: ghee.unit, unitCostPaise: 52000, receivedQty: 17, acceptedQty: 17 }],
    },
  ]);

  // 2. Execute real POS sales:
  // Sale A (today, Store 1): 2 jars Desi Ghee = 130,000 paise
  const saleA = await createSale(org._id, cashier, {
    idempotencyKey: 'sale-phase5-today-001',
    storeId: store1._id,
    paymentMethod: 'cash',
    cashTenderedPaise: 150000,
    items: [{ productId: ghee._id, qty: 2 }],
  });

  // Sale B (today, Store 1): 20 packs Biscuit = 20,000 paise (higher qty than Ghee, lower revenue!)
  const saleB = await createSale(org._id, cashier, {
    idempotencyKey: 'sale-phase5-today-002',
    storeId: store1._id,
    paymentMethod: 'cash',
    cashTenderedPaise: 20000,
    items: [{ productId: biscuit._id, qty: 20 }],
  });

  // Sale C (Store 2, Owner checkout, backdate saleDate in collection before/via raw insert for testing historical IST boundaries cleanly)
  const saleC = await createSale(org._id, owner, {
    idempotencyKey: 'sale-phase5-store2-003',
    storeId: store2._id,
    paymentMethod: 'cash',
    cashTenderedPaise: 65000,
    items: [{ productId: ghee._id, qty: 1 }],
  });

  // Insert same-month start bill (1st of month) and prior-year Dec 31 bill for strict boundary checks
  await RetailSale.collection.insertOne({
    organizationId: org._id,
    storeId: store1._id,
    storeName: store1.name,
    storeCode: store1.code,
    billNumber: 'BILL-HIST-MONTH-001',
    idempotencyKey: 'sale-hist-month-001',
    payloadHash: 'histm1',
    saleDate: currentMonthStart,
    paymentMethod: 'cash',
    billSubtotalPaise: 10000,
    billTaxPaise: 0,
    billTotalPaise: 10000,
    loyaltyDiscountPaise: 0,
    amountPayablePaise: 10000,
    cashTenderedPaise: 10000,
    changeDuePaise: 0,
    status: 'completed',
    processingStage: 'completed',
    cashierId: cashier._id,
    cashierName: cashier.name,
    cashierRole: cashier.role,
    items: [
      {
        productId: biscuit._id,
        productName: biscuit.name,
        sku: biscuit.sku,
        unit: biscuit.unit,
        qty: 10,
        qtyMilli: 10000,
        sellingPricePaise: 1000,
        taxRateBps: 0,
        lineTaxablePaise: 10000,
        lineTaxIncludedPaise: 0,
        lineAmountPaise: 10000,
      },
    ],
    completedAt: new Date(Date.now() - 2 * 86400000),
    createdAt: new Date(Date.now() - 2 * 86400000),
  });

  // Prior-year Dec 31 bill MUST be excluded from current Daily, Monthly, and Yearly reports
  await RetailSale.collection.insertOne({
    organizationId: org._id,
    storeId: store1._id,
    storeName: store1.name,
    storeCode: store1.code,
    billNumber: 'BILL-HIST-PREV-YR-002',
    idempotencyKey: 'sale-hist-prev-yr-002',
    payloadHash: 'histprevyr',
    saleDate: lastYearDate,
    paymentMethod: 'cash',
    billSubtotalPaise: 500000,
    billTaxPaise: 0,
    billTotalPaise: 500000,
    loyaltyDiscountPaise: 0,
    amountPayablePaise: 500000,
    cashTenderedPaise: 500000,
    changeDuePaise: 0,
    status: 'completed',
    processingStage: 'completed',
    cashierId: cashier._id,
    cashierName: cashier.name,
    cashierRole: cashier.role,
    items: [
      {
        productId: biscuit._id,
        productName: biscuit.name,
        sku: biscuit.sku,
        unit: biscuit.unit,
        qty: 500,
        qtyMilli: 500000,
        sellingPricePaise: 1000,
        taxRateBps: 0,
        lineTaxablePaise: 500000,
        lineTaxIncludedPaise: 0,
        lineAmountPaise: 500000,
      },
    ],
    completedAt: new Date(Date.now() - 400 * 86400000),
    createdAt: new Date(Date.now() - 400 * 86400000),
  });

  assert.equal(saleA.replayed, false);
  assert.equal(saleB.replayed, false);
  assert.equal(saleC.replayed, false);

  // 3. Cashier blocked from reports
  await assert.rejects(
    retailReportsOverview(org._id, cashier, { period: 'daily', date: today }),
    e => e.status === 403,
  );

  // 4. Daily report: today's completed bills only (Sale A + Sale B + Sale C = 3 bills, 215,000 paise, 23 items)
  const dailyReport = await retailReportsOverview(org._id, owner, { period: 'daily', date: today });
  assert.equal(dailyReport.range.period, 'daily');
  assert.equal(dailyReport.range.startDate, today);
  assert.equal(dailyReport.range.endDate, today);
  assert.equal(dailyReport.salesSummary.billsCount, today === currentMonthStart ? 4 : 3);

  // 5. Monthly report across all stores (prior year excluded)
  const monthlyAll = await retailReportsOverview(org._id, owner, { period: 'monthly', date: today });
  assert.equal(monthlyAll.range.period, 'monthly');
  assert.equal(monthlyAll.range.startDate, currentMonthStart);
  assert.equal(monthlyAll.salesSummary.billsCount, 4);
  assert.equal(monthlyAll.salesSummary.netSalesPaise, 225000);
  assert.equal(monthlyAll.salesSummary.averageBillPaise, 56250);
  assert.equal(monthlyAll.salesSummary.totalItemsQty, 33);

  // 6. Yearly report across all stores (includes current year, excludes prior year Dec 31)
  const yearlyAll = await retailReportsOverview(org._id, owner, { period: 'yearly', date: today });
  assert.equal(yearlyAll.range.period, 'yearly');
  assert.equal(yearlyAll.range.startDate, `${thisYear}-01-01`);
  assert.equal(yearlyAll.range.endDate, `${thisYear}-12-31`);
  assert.equal(yearlyAll.salesSummary.billsCount, 4);
  assert.equal(yearlyAll.salesSummary.netSalesPaise, 225000);

  // Best-selling ranked strictly by REVENUE: Ghee = 195,000 (3 units), Biscuit = 30,000 (30 units)
  assert.equal(yearlyAll.bestSellingProducts[0].sku, 'GHEE-1L');
  assert.equal(yearlyAll.bestSellingProducts[0].salesAmountPaise, 195000);
  assert.equal(yearlyAll.bestSellingProducts[0].qty, 3);
  assert.equal(yearlyAll.bestSellingProducts[1].sku, 'BISC-10');
  assert.equal(yearlyAll.bestSellingProducts[1].salesAmountPaise, 30000);
  assert.equal(yearlyAll.bestSellingProducts[1].qty, 30);

  // Completed-only purchases
  assert.deepEqual(yearlyAll.purchaseSummary, {
    receiptsCount: 2,
    poGrnsCount: 0,
    quickReceiptsCount: 2,
    totalPurchaseCostPaise: 811200,
  });

  // Low-stock report sees Salt 1kg low in MAIN (4 <= 10) and out of stock in STN2 (0 <= 10)
  assert.ok(yearlyAll.lowStockItems.some(i => i.sku === 'SALT-1K' && i.storeCode === 'MAIN' && i.availableQty === 4));
  assert.ok(yearlyAll.lowStockItems.some(i => i.sku === 'SALT-1K' && i.storeCode === 'STN2' && i.isOutOfStock === true));

  // Store-scoped report for MAIN only
  const mainOnly = await retailReportsOverview(org._id, owner, {
    period: 'monthly',
    date: today,
    storeId: store1._id.toString(),
  });
  assert.equal(mainOnly.salesSummary.billsCount, 3);
  assert.equal(mainOnly.salesSummary.netSalesPaise, 160000);
  assert.equal(mainOnly.purchaseSummary.receiptsCount, 1);
  assert.equal(mainOnly.purchaseSummary.totalPurchaseCostPaise, 551200);

  // 5. Verify Dashboard Owner vs Cashier real MongoDB data
  const ownerDash = await retailDashboard(org._id, owner);
  assert.equal(ownerDash.todayBillsCount, 3);
  assert.equal(ownerDash.todaySalesPaise, 215000);
  assert.equal(ownerDash.recentSales.length, 5);
  assert.equal(ownerDash.recentReceipts.length, 2); // Only completed GRNs, never processing/failed
  assert.ok(ownerDash.recentReceipts.every(r => r.status === 'completed' && r.totalCostPaise > 0));

  const cashierDash = await retailDashboard(org._id, cashier);
  assert.equal(cashierDash.todayBillsCount, 2); // Store 1 today only (excludes Store 2 saleC!)
  assert.equal(cashierDash.todaySalesPaise, 150000);
  assert.ok(cashierDash.recentSales.every(s => String(s.storeId) === String(store1._id)));
  assert.ok(cashierDash.recentSales.every(s => s.items.every(i => i.lotAllocations === undefined)));
  assert.deepEqual(cashierDash.recentReceipts, []);
});
