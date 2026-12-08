import test from 'node:test';
import assert from 'node:assert/strict';
import {
  retailReportsPath,
  buildDailySalesCsv,
  buildBestSellersCsv,
  buildLowStockCsv,
} from '../src/services/retailReportsService.js';

test('retailReportsPath builds expected query parameters cleanly', () => {
  assert.equal(
    retailReportsPath({ period: 'weekly', date: '2026-04-10', storeId: 's1' }),
    '/retail/reports/overview?period=weekly&date=2026-04-10&storeId=s1',
  );
  assert.equal(
    retailReportsPath({ period: 'custom', startDate: '2026-04-01', endDate: '2026-04-07' }),
    '/retail/reports/overview?period=custom&startDate=2026-04-01&endDate=2026-04-07',
  );
});

test('CSV builders guard against Excel formula injection and format paise accurately', () => {
  const report = {
    salesByDay: [
      {
        date: '2026-04-10',
        billsCount: 4,
        grossSalesPaise: 125050,
        loyaltyDiscountPaise: 5000,
        netSalesPaise: 120050,
        includedTaxPaise: 5717,
        averageBillPaise: 30013,
      },
    ],
    bestSellingProducts: [
      {
        sku: '=HYPERLINK("bad")',
        productName: '+Basmati Rice, 5kg',
        unit: 'pack',
        qty: 3,
        billsCount: 3,
        salesAmountPaise: 135000,
      },
      {
        sku: 'SUGAR-1',
        productName: '@Sugar 1kg',
        unit: 'kg',
        qty: 10,
        billsCount: 5,
        salesAmountPaise: 45000,
      },
    ],
    lowStockItems: [
      {
        storeCode: '-MAIN',
        storeName: 'Main Store',
        sku: 'MILK-500',
        productName: '=2+3 Milk',
        category: 'Dairy',
        unit: 'pcs',
        availableQty: 2,
        reorderThreshold: 10,
        shortfallQty: 8,
        isOutOfStock: false,
      },
    ],
  };

  const dailyCsv = buildDailySalesCsv(report);
  assert.ok(dailyCsv.startsWith('\uFEFF'));
  assert.ok(dailyCsv.includes('"2026-04-10","4","1250.5","50","1200.5","57.17","300.13"'));

  const sellersCsv = buildBestSellersCsv(report);
  assert.ok(sellersCsv.includes(`"\'=HYPERLINK(""bad"")"`));
  assert.ok(sellersCsv.includes(`"\'+Basmati Rice, 5kg"`));
  assert.ok(sellersCsv.includes(`"\'@Sugar 1kg"`));
  assert.ok(sellersCsv.includes('"1350"'));

  const lowCsv = buildLowStockCsv(report);
  assert.ok(lowCsv.includes(`"\'-MAIN"`));
  assert.ok(lowCsv.includes(`"\'=2+3 Milk"`));
  assert.ok(lowCsv.includes('"Low stock"'));
});
