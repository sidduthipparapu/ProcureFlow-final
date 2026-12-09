import test from 'node:test';
import assert from 'node:assert/strict';
import jwt from 'jsonwebtoken';

process.env.MONGODB_URI ||= 'mongodb://127.0.0.1:27018/procureflow_test_mock';
process.env.JWT_SECRET ||= 'test-only-secret-not-for-production-use';

const { env } = await import('../src/config/env.js');
const { default: app } = await import('../src/app.js');
const { default: User } = await import('../src/models/User.js');
const { default: Organization } = await import('../src/models/Organization.js');
const { default: Store } = await import('../src/models/Store.js');
const { default: Product } = await import('../src/models/Product.js');
const { default: InventoryLot } = await import('../src/models/InventoryLot.js');
const { default: RetailSale } = await import('../src/models/RetailSale.js');
const { default: GoodsReceipt } = await import('../src/models/GoodsReceipt.js');

const {
  resolveReportRange,
  buildSalesReportSummary,
  buildPurchaseReportSummary,
  computeGoodsReceiptTotalPaise,
  buildStockAndLowStockReport,
} = await import('../src/utils/retailReportRules.js');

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

function makeCookie(userId) {
  const token = jwt.sign({ sub: userId, sv: 0 }, env.JWT_SECRET, { expiresIn: '1h', algorithm: 'HS256' });
  return `procureflow_session=${token}`;
}

test('resolveReportRange validates Daily, Monthly and Yearly IST calendar boundaries including leap years and timezone rollover', () => {
  const daily = resolveReportRange({ period: 'daily', date: '2026-12-09' });
  assert.deepEqual(daily, {
    period: 'daily',
    anchorDate: '2026-12-09',
    startDate: '2026-12-09',
    endDate: '2026-12-09',
    daysCount: 1,
  });

  // IST rollover check: 2026-12-09T20:00:00Z is already 2026-12-10 01:30 IST
  const istRollover = resolveReportRange({
    period: 'daily',
    now: new Date('2026-12-09T20:00:00.000Z'),
  });
  assert.equal(istRollover.anchorDate, '2026-12-10');
  assert.equal(istRollover.startDate, '2026-12-10');

  const decMonthly = resolveReportRange({ period: 'monthly', date: '2026-12-09' });
  assert.deepEqual(decMonthly, {
    period: 'monthly',
    anchorDate: '2026-12-09',
    startDate: '2026-12-01',
    endDate: '2026-12-31',
    daysCount: 31,
  });

  const leapMonthly = resolveReportRange({ period: 'monthly', date: '2024-02-15' });
  assert.equal(leapMonthly.startDate, '2024-02-01');
  assert.equal(leapMonthly.endDate, '2024-02-29');
  assert.equal(leapMonthly.daysCount, 29);

  const yearly2026 = resolveReportRange({ period: 'yearly', date: '2026-12-09' });
  assert.deepEqual(yearly2026, {
    period: 'yearly',
    anchorDate: '2026-12-09',
    startDate: '2026-01-01',
    endDate: '2026-12-31',
    daysCount: 365,
  });

  const leapYearly = resolveReportRange({ period: 'yearly', date: '2024-06-01' });
  assert.equal(leapYearly.startDate, '2024-01-01');
  assert.equal(leapYearly.endDate, '2024-12-31');
  assert.equal(leapYearly.daysCount, 366);

  assert.throws(() => resolveReportRange({ period: 'weekly' }), /Invalid report period/);
  assert.throws(() => resolveReportRange({ period: 'custom' }), /Invalid report period/);
  assert.throws(() => resolveReportRange({ period: 'daily', date: '2026-02-30' }), /valid YYYY-MM-DD/);
});

test('buildSalesReportSummary ranks best sellers strictly by sales revenue and excludes non-completed sales', () => {
  const result = buildSalesReportSummary([
    {
      _id: 's1',
      billNumber: 'BILL-001',
      saleDate: '2026-04-09',
      status: 'completed',
      billTotalPaise: 50000,
      loyaltyDiscountPaise: 0,
      amountPayablePaise: 50000,
      billTaxPaise: 2381,
      items: [
        // 1 pack @ ₹500 = ₹500 revenue (fewer units, highest revenue!)
        { productId: 'p-oil', productName: 'Mustard Oil 5L', sku: 'OIL-5L', unit: 'pack', qtyMilli: 1000, lineAmountPaise: 50000 },
      ],
    },
    {
      _id: 's2',
      billNumber: 'BILL-002',
      saleDate: '2026-04-10',
      status: 'completed',
      billTotalPaise: 30000,
      loyaltyDiscountPaise: 2000,
      amountPayablePaise: 28000,
      billTaxPaise: 0,
      items: [
        // 30 pcs @ ₹10 = ₹300 revenue (more units, lower revenue!)
        { productId: 'p-soap', productName: 'Bath Soap', sku: 'SOAP-1', unit: 'pcs', qtyMilli: 30000, lineAmountPaise: 30000 },
      ],
    },
    {
      _id: 's3',
      billNumber: 'BILL-003',
      saleDate: '2026-04-10',
      status: 'processing',
      billTotalPaise: 99900,
      amountPayablePaise: 99900,
      items: [
        { productId: 'p-soap', productName: 'Bath Soap', sku: 'SOAP-1', unit: 'pcs', qtyMilli: 99000, lineAmountPaise: 99900 },
      ],
    },
    {
      _id: 's4',
      billNumber: 'BILL-004',
      saleDate: '2026-04-10',
      status: 'failed',
      billTotalPaise: 99900,
      amountPayablePaise: 99900,
      items: [],
    },
  ], '2026-04-08', '2026-04-10');

  assert.equal(result.summary.billsCount, 2);
  assert.equal(result.summary.grossSalesPaise, 80000);
  assert.equal(result.summary.loyaltyDiscountPaise, 2000);
  assert.equal(result.summary.netSalesPaise, 78000);
  assert.equal(result.summary.averageBillPaise, 39000);
  assert.equal(result.summary.totalItemsQty, 31);
  assert.equal(result.summary.itemsSoldLinesCount, 2);
  assert.deepEqual(result.summary.itemsSoldByUnit, [
    { unit: 'pcs', qtyMilli: 30000, qty: 30 },
    { unit: 'pack', qtyMilli: 1000, qty: 1 },
  ]);
  assert.equal(result.salesByDay.length, 3);
  assert.equal(result.salesByDay[0].netSalesPaise, 0);
  assert.equal(result.salesByDay[1].netSalesPaise, 50000);
  assert.equal(result.salesByDay[2].netSalesPaise, 28000);

  // Highest sales revenue product MUST rank #1 even with fewer qty units
  assert.equal(result.bestSellingProducts[0].sku, 'OIL-5L');
  assert.equal(result.bestSellingProducts[0].salesAmountPaise, 50000);
  assert.equal(result.bestSellingProducts[1].sku, 'SOAP-1');
  assert.equal(result.bestSellingProducts[1].salesAmountPaise, 30000);
});

test('buildPurchaseReportSummary aggregates only completed GoodsReceipts and supports legacy line cost fallback', () => {
  const receipts = [
    { status: 'completed', receiptType: 'quick_receive', totalCostPaise: 120000, items: [] },
    {
      status: 'completed',
      receiptType: 'po_grn',
      totalCostPaise: 0,
      items: [{ acceptedQty: 2.5, unitCostPaise: 4000 }], // 2.5 * 4000 = 10000 paise
    },
    { status: 'processing', receiptType: 'quick_receive', totalCostPaise: 999999, items: [] },
    { status: 'failed', receiptType: 'po_grn', totalCostPaise: 888888, items: [] },
  ];

  assert.equal(computeGoodsReceiptTotalPaise(receipts[2]), 0);
  const summary = buildPurchaseReportSummary(receipts);
  assert.deepEqual(summary, {
    receiptsCount: 2,
    poGrnsCount: 1,
    quickReceiptsCount: 1,
    totalPurchaseCostPaise: 130000,
  });
});

test('buildStockAndLowStockReport excludes expired lots and orders out-of-stock items first', () => {
  const { stockSummary, lowStockItems } = buildStockAndLowStockReport({
    stores: [{ _id: 'st1', name: 'Main Store', code: 'MAIN', active: true }],
    products: [
      { _id: 'p1', name: 'Fresh Milk', sku: 'MILK-1', unit: 'pcs', reorderThreshold: 10, active: true },
      { _id: 'p2', name: 'Basmati Rice', sku: 'RICE-1', unit: 'kg', reorderThreshold: 5, active: true },
    ],
    lots: [
      // Expired lot should NOT count as sellable stock -> p1 has 0 sellable -> Out of stock
      { storeId: 'st1', productId: 'p1', unit: 'pcs', status: 'active', quantityOnHandMilli: 25000, unitCostPaise: 2500, expiryDate: '2026-04-01' },
      // Active unexpired lot below threshold
      { storeId: 'st1', productId: 'p2', unit: 'kg', status: 'active', quantityOnHandMilli: 3000, unitCostPaise: 8000, expiryDate: '2026-12-31' },
    ],
    todayIso: '2026-04-10',
  });

  assert.equal(stockSummary.lowStockCount, 2);
  assert.equal(stockSummary.outOfStockCount, 1);
  assert.equal(lowStockItems[0].sku, 'MILK-1');
  assert.equal(lowStockItems[0].isOutOfStock, true);
  assert.equal(lowStockItems[1].sku, 'RICE-1');
  assert.equal(lowStockItems[1].availableQty, 3);
  assert.equal(lowStockItems[1].shortfallQty, 2);
});

test('Phase 5 HTTP API enforces Owner-only reports and Cashier dashboard cost/receipt redaction', async t => {
  const orgRetail = '000000000000000000000501';
  const orgIt = '000000000000000000000502';
  const ownerId = '000000000000000000000511';
  const cashierId = '000000000000000000000512';
  const itAdminId = '000000000000000000000513';
  const store1Id = '000000000000000000000521';

  const users = new Map([
    [ownerId, { _id: ownerId, organizationId: orgRetail, role: 'admin', name: 'Shop Owner', active: true, sessionVersion: 0, storeIds: [] }],
    [cashierId, { _id: cashierId, organizationId: orgRetail, role: 'employee', name: 'Cashier 1', active: true, sessionVersion: 0, storeIds: [store1Id] }],
    [itAdminId, { _id: itAdminId, organizationId: orgIt, role: 'admin', name: 'IT Admin', active: true, sessionVersion: 0 }],
  ]);

  t.mock.method(User, 'findById', async id => users.get(String(id)) || null);
  t.mock.method(User, 'find', () => ({ select: async () => [{ _id: cashierId, storeIds: [store1Id], active: true }] }));
  t.mock.method(Organization, 'findById', async id => ({ _id: id, businessType: String(id) === orgIt ? 'it' : 'retail' }));
  t.mock.method(Store, 'find', () => {
    const stores = [{ _id: store1Id, organizationId: orgRetail, name: 'Main Store', code: 'MAIN', active: true }];
    stores.sort = async () => stores;
    return stores;
  });
  t.mock.method(Product, 'find', async () => []);
  t.mock.method(InventoryLot, 'find', async () => []);
  t.mock.method(RetailSale, 'find', q => {
    const sampleSale = {
      _id: 'sale1',
      storeId: store1Id,
      storeName: 'Main Store',
      storeCode: 'MAIN',
      billNumber: 'BILL-2026-0001',
      idempotencyKey: 'key-sale-0001',
      saleDate: '2026-04-10',
      paymentMethod: 'cash',
      billSubtotalPaise: 10000,
      billTaxPaise: 0,
      billTotalPaise: 10000,
      amountPayablePaise: 10000,
      cashTenderedPaise: 10000,
      changeDuePaise: 0,
      status: 'completed',
      cashierId,
      cashierName: 'Cashier 1',
      cashierRole: 'employee',
      items: [
        {
          productId: 'prod1',
          productName: 'Rice',
          sku: 'RICE',
          unit: 'kg',
          qty: 1,
          qtyMilli: 1000,
          sellingPricePaise: 10000,
          lineAmountPaise: 10000,
          lotAllocations: [{ lotId: 'lot1', qtyMilli: 1000, unitCostPaise: 7000 }],
        },
      ],
    };
    if (q.saleDate && typeof q.saleDate === 'string') {
      return { select: async () => [] };
    }
    if (q.saleDate && typeof q.saleDate === 'object') {
      return [sampleSale];
    }
    return { sort: () => ({ limit: async () => [sampleSale] }) };
  });
  t.mock.method(GoodsReceipt, 'find', q => {
    const sampleGrn = {
      _id: 'grn1',
      receiptType: 'quick_receive',
      grnNumber: 'GRN-2026-0001',
      storeId: store1Id,
      storeName: 'Main Store',
      storeCode: 'MAIN',
      vendorName: 'Wholesale Co',
      receivedDate: '2026-04-10',
      totalCostPaise: 70000,
      status: 'completed',
      items: [{ productName: 'Rice', sku: 'RICE', unit: 'kg', acceptedQty: 10, unitCostPaise: 7000 }],
    };
    if (q.receivedDate) return [sampleGrn];
    return { sort: () => ({ limit: async () => [sampleGrn] }) };
  });

  await withServer(async base => {
    const cashierReportRes = await fetch(`${base}/api/retail/reports/overview?period=yearly`, {
      headers: { Cookie: makeCookie(cashierId) },
    });
    assert.equal(cashierReportRes.status, 403);

    const itReportRes = await fetch(`${base}/api/retail/reports/overview?period=yearly`, {
      headers: { Cookie: makeCookie(itAdminId) },
    });
    assert.equal(itReportRes.status, 403);

    const ownerReportRes = await fetch(`${base}/api/retail/reports/overview?period=yearly&date=2026-04-10`, {
      headers: { Cookie: makeCookie(ownerId) },
    });
    assert.equal(ownerReportRes.status, 200);
    const reportBody = await ownerReportRes.json();
    assert.equal(reportBody.range.period, 'yearly');
    assert.equal(reportBody.range.startDate, '2026-01-01');
    assert.equal(reportBody.range.endDate, '2026-12-31');
    assert.equal(reportBody.range.daysCount, 365);
    assert.equal(reportBody.salesSummary.totalItemsQty, 1);

    const ownerDash = await fetch(`${base}/api/retail/dashboard`, { headers: { Cookie: makeCookie(ownerId) } });
    assert.equal(ownerDash.status, 200);
    const ownerDashJson = await ownerDash.json();
    assert.equal(ownerDashJson.recentSales.length, 1);
    assert.equal(ownerDashJson.recentReceipts.length, 1);
    assert.equal(ownerDashJson.recentReceipts[0].totalCostPaise, 70000);

    const cashierDash = await fetch(`${base}/api/retail/dashboard`, { headers: { Cookie: makeCookie(cashierId) } });
    assert.equal(cashierDash.status, 200);
    const cashierDashJson = await cashierDash.json();
    assert.equal(cashierDashJson.recentSales.length, 1);
    assert.equal(cashierDashJson.recentSales[0].items[0].lotAllocations, undefined);
    assert.deepEqual(cashierDashJson.recentReceipts, []);
  });
});
