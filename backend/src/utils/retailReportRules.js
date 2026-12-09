import { HttpError } from './HttpError.js';
import { indiaToday, isIsoDate, toMilliUnits, fromMilliUnits } from './retailProcurementRules.js';
import { addDaysIso, classifyLotExpiry, buildUnitSafeSummary } from './retailInventoryRules.js';

export const REPORT_PERIODS = ['daily', 'monthly', 'yearly'];

export function endOfIsoMonth(isoDate) {
  const [y, m] = isoDate.split('-').map(Number);
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
}

/**
 * Resolves IST calendar date bounds for the three shop reporting periods:
 * - daily:   [selectedDate, selectedDate]
 * - monthly: full IST calendar month containing selectedDate [YYYY-MM-01, monthEnd]
 * - yearly:  full IST calendar year containing selectedDate [YYYY-01-01, YYYY-12-31]
 */
export function resolveReportRange({ period = 'daily', date, now = new Date() } = {}) {
  const normalizedPeriod = String(period || 'daily').trim().toLowerCase();
  if (!REPORT_PERIODS.includes(normalizedPeriod)) {
    throw new HttpError(400, 'Invalid report period; expected daily, monthly, or yearly');
  }

  const anchorDate = date !== undefined && date !== null && String(date).trim() !== ''
    ? String(date).trim()
    : indiaToday(now);
  if (!isIsoDate(anchorDate)) {
    throw new HttpError(400, 'Enter a valid YYYY-MM-DD date');
  }

  if (normalizedPeriod === 'daily') {
    return { period: 'daily', anchorDate, startDate: anchorDate, endDate: anchorDate, daysCount: 1 };
  }

  if (normalizedPeriod === 'monthly') {
    const rangeStart = `${anchorDate.slice(0, 7)}-01`;
    const rangeEnd = endOfIsoMonth(anchorDate);
    const daysCount = Math.round((Date.parse(`${rangeEnd}T00:00:00.000Z`) - Date.parse(`${rangeStart}T00:00:00.000Z`)) / 86400000) + 1;
    return { period: 'monthly', anchorDate, startDate: rangeStart, endDate: rangeEnd, daysCount };
  }

  const year = anchorDate.slice(0, 4);
  const rangeStart = `${year}-01-01`;
  const rangeEnd = `${year}-12-31`;
  const daysCount = Math.round((Date.parse(`${rangeEnd}T00:00:00.000Z`) - Date.parse(`${rangeStart}T00:00:00.000Z`)) / 86400000) + 1;
  return { period: 'yearly', anchorDate, startDate: rangeStart, endDate: rangeEnd, daysCount };
}

/**
 * Computes completed retail sales metrics (including items sold), daily breakdown,
 * and best-selling products ranked strictly by sales revenue (salesAmountPaise desc).
 */
export function buildSalesReportSummary(sales = [], startDate, endDate, { topLimit = 25 } = {}) {
  let billsCount = 0;
  let grossSalesPaise = 0;
  let loyaltyDiscountPaise = 0;
  let netSalesPaise = 0;
  let includedTaxPaise = 0;
  let totalItemsQtyMilli = 0;
  let itemsSoldLinesCount = 0;

  const dayMap = new Map();
  if (isIsoDate(startDate) && isIsoDate(endDate) && startDate <= endDate) {
    const spanDays = Math.round((Date.parse(`${endDate}T00:00:00.000Z`) - Date.parse(`${startDate}T00:00:00.000Z`)) / 86400000) + 1;
    if (spanDays <= 31) {
      let cursor = startDate;
      while (cursor <= endDate) {
        dayMap.set(cursor, {
          date: cursor,
          billsCount: 0,
          grossSalesPaise: 0,
          loyaltyDiscountPaise: 0,
          netSalesPaise: 0,
          includedTaxPaise: 0,
          averageBillPaise: 0,
        });
        cursor = addDaysIso(cursor, 1);
      }
    }
  }

  const productMap = new Map();
  const unitQtyMap = new Map();

  for (const sale of sales) {
    if (sale?.status !== 'completed') continue;

    const gross = Number(sale.billTotalPaise || 0);
    const discount = Number(sale.loyaltyDiscountPaise || 0);
    const net = Number(sale.amountPayablePaise ?? sale.billTotalPaise ?? 0);
    const tax = Number(sale.billTaxPaise || 0);

    billsCount += 1;
    grossSalesPaise += gross;
    loyaltyDiscountPaise += discount;
    netSalesPaise += net;
    includedTaxPaise += tax;

    const dayKey = sale.saleDate;
    if (dayKey) {
      const existingDay = dayMap.get(dayKey) || {
        date: dayKey,
        billsCount: 0,
        grossSalesPaise: 0,
        loyaltyDiscountPaise: 0,
        netSalesPaise: 0,
        includedTaxPaise: 0,
        averageBillPaise: 0,
      };
      existingDay.billsCount += 1;
      existingDay.grossSalesPaise += gross;
      existingDay.loyaltyDiscountPaise += discount;
      existingDay.netSalesPaise += net;
      existingDay.includedTaxPaise += tax;
      dayMap.set(dayKey, existingDay);
    }

    const saleKey = String(sale._id || sale.billNumber || billsCount);
    for (const item of sale.items || []) {
      const prodKey = String(item.productId || item.sku || item.productName || '');
      if (!prodKey) continue;
      const qtyMilli = Number.isSafeInteger(item.qtyMilli) ? item.qtyMilli : toMilliUnits(item.qty || 0);
      const amount = Number(item.lineAmountPaise || 0);
      const unit = item.unit || 'pcs';

      itemsSoldLinesCount += 1;
      totalItemsQtyMilli += qtyMilli;
      unitQtyMap.set(unit, (unitQtyMap.get(unit) || 0) + qtyMilli);

      let agg = productMap.get(prodKey);
      if (!agg) {
        agg = {
          productId: item.productId || null,
          productName: item.productName || 'Unknown item',
          sku: item.sku || '',
          unit,
          qtyMilli: 0,
          salesAmountPaise: 0,
          billKeys: new Set(),
        };
        productMap.set(prodKey, agg);
      }
      agg.qtyMilli += qtyMilli;
      agg.salesAmountPaise += amount;
      agg.billKeys.add(saleKey);
    }
  }

  const averageBillPaise = billsCount > 0 ? Math.round(netSalesPaise / billsCount) : 0;

  const salesByDay = [...dayMap.values()]
    .sort((a, b) => a.date.localeCompare(b.date))
    .map(d => ({
      ...d,
      averageBillPaise: d.billsCount > 0 ? Math.round(d.netSalesPaise / d.billsCount) : 0,
    }));

  const rankedProducts = [...productMap.values()]
    .map(p => ({
      productId: p.productId,
      productName: p.productName,
      sku: p.sku,
      unit: p.unit,
      qtyMilli: p.qtyMilli,
      qty: fromMilliUnits(p.qtyMilli),
      salesAmountPaise: p.salesAmountPaise,
      billsCount: p.billKeys.size,
    }))
    .sort((a, b) => (
      b.salesAmountPaise - a.salesAmountPaise
      || b.qtyMilli - a.qtyMilli
      || a.productName.localeCompare(b.productName)
    ));

  const itemsSoldByUnit = [...unitQtyMap.entries()]
    .map(([unit, qtyMilli]) => ({ unit, qtyMilli, qty: fromMilliUnits(qtyMilli) }))
    .sort((a, b) => b.qtyMilli - a.qtyMilli || a.unit.localeCompare(b.unit));

  return {
    summary: {
      billsCount,
      grossSalesPaise,
      loyaltyDiscountPaise,
      netSalesPaise,
      includedTaxPaise,
      averageBillPaise,
      totalItemsQtyMilli,
      totalItemsQty: fromMilliUnits(totalItemsQtyMilli),
      itemsSoldLinesCount,
      itemsSoldByUnit,
    },
    salesByDay,
    bestSellingProducts: Number.isInteger(topLimit) && topLimit > 0 ? rankedProducts.slice(0, topLimit) : rankedProducts,
    totalProductsSoldCount: rankedProducts.length,
  };
}

export function computeGoodsReceiptTotalPaise(receipt) {
  if (!receipt || receipt.status !== 'completed') return 0;
  if (Number.isSafeInteger(receipt.totalCostPaise) && receipt.totalCostPaise > 0) {
    return receipt.totalCostPaise;
  }
  return (receipt.items || []).reduce((sum, line) => {
    const qtyMilli = toMilliUnits(line.acceptedQty || 0);
    const unitCostPaise = Number(line.unitCostPaise || 0);
    if (qtyMilli <= 0 || unitCostPaise <= 0) return sum;
    return sum + Number((BigInt(qtyMilli) * BigInt(unitCostPaise) + 500n) / 1000n);
  }, 0);
}

/**
 * Aggregates ONLY verified GoodsReceipt records with status === 'completed'.
 */
export function buildPurchaseReportSummary(receipts = []) {
  let receiptsCount = 0;
  let poGrnsCount = 0;
  let quickReceiptsCount = 0;
  let totalPurchaseCostPaise = 0;

  for (const receipt of receipts) {
    if (receipt?.status !== 'completed') continue;
    receiptsCount += 1;
    if ((receipt.receiptType || 'po_grn') === 'quick_receive') {
      quickReceiptsCount += 1;
    } else {
      poGrnsCount += 1;
    }
    totalPurchaseCostPaise += computeGoodsReceiptTotalPaise(receipt);
  }

  return {
    receiptsCount,
    poGrnsCount,
    quickReceiptsCount,
    totalPurchaseCostPaise,
  };
}

/**
 * Summarizes live sellable stock, stock valuation (Owner-only), and full
 * low-stock product list across active stores.
 */
export function buildStockAndLowStockReport({ stores = [], products = [], lots = [], todayIso = indiaToday() } = {}) {
  const activeStores = stores.filter(s => s.active !== false);
  const lotSummary = buildUnitSafeSummary(lots, todayIso);

  const sellableByStoreProd = new Map();
  for (const lot of lots) {
    if (lot.status !== 'active') continue;
    if (classifyLotExpiry(lot, todayIso) === 'expired') continue;
    const qtyMilli = Number.isSafeInteger(lot.quantityOnHandMilli) ? lot.quantityOnHandMilli : toMilliUnits(lot.quantityOnHand || 0);
    if (qtyMilli <= 0) continue;
    const key = `${lot.storeId}:${lot.productId}`;
    sellableByStoreProd.set(key, (sellableByStoreProd.get(key) || 0) + qtyMilli);
  }

  const lowStockItems = [];
  let outOfStockCount = 0;

  for (const store of activeStores) {
    for (const product of products) {
      if (product.active === false) continue;
      const threshMilli = toMilliUnits(product.reorderThreshold || 0);
      if (threshMilli <= 0) continue;
      const availMilli = sellableByStoreProd.get(`${store._id}:${product._id}`) || 0;
      if (availMilli <= threshMilli) {
        if (availMilli === 0) outOfStockCount += 1;
        lowStockItems.push({
          storeId: store._id,
          storeName: store.name,
          storeCode: store.code,
          productId: product._id,
          sku: product.sku,
          productName: product.name,
          category: product.category || 'General',
          unit: product.unit,
          availableQty: fromMilliUnits(availMilli),
          availableQtyMilli: availMilli,
          reorderThreshold: Number(product.reorderThreshold || 0),
          reorderThresholdMilli: threshMilli,
          shortfallQty: fromMilliUnits(Math.max(0, threshMilli - availMilli)),
          isOutOfStock: availMilli === 0,
        });
      }
    }
  }

  lowStockItems.sort((a, b) => (
    Number(b.isOutOfStock) - Number(a.isOutOfStock)
    || b.shortfallQty - a.shortfallQty
    || a.availableQtyMilli - b.availableQtyMilli
    || String(a.storeCode).localeCompare(String(b.storeCode))
    || String(a.productName).localeCompare(String(b.productName))
  ));

  return {
    stockSummary: {
      totalActiveSkus: lotSummary.totalActiveSkus,
      totalsByUnit: lotSummary.totalsByUnit,
      sellableValuationPaise: lotSummary.sellableValuationPaise,
      quarantinedLotsCount: lotSummary.quarantinedLotsCount,
      expiredLotsCount: lotSummary.expiredLotsCount,
      lowStockCount: lowStockItems.length,
      outOfStockCount,
    },
    lowStockItems,
  };
}
