import { api } from './api.js';
import { csvText, rupees } from './financeView.js';

export function todayIstIso(now = new Date()) {
  return new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
}

export function retailReportsPath(params = {}) {
  const qs = new URLSearchParams();
  if (params.period) qs.set('period', params.period);
  if (params.date) qs.set('date', params.date);
  if (params.storeId) qs.set('storeId', params.storeId);
  const s = qs.toString();
  return `/retail/reports/overview${s ? `?${s}` : ''}`;
}

export function formatItemsSoldSummary(salesSummary) {
  const byUnit = salesSummary?.itemsSoldByUnit || [];
  if (byUnit.length > 0) {
    return byUnit.map(entry => `${entry.qty} ${entry.unit}`).join(' · ');
  }
  return '0 items';
}

export function fetchRetailReports(params = {}) {
  return api(retailReportsPath(params));
}

export function buildDailySalesCsv(report) {
  const rows = (report?.salesByDay || []).map(day => [
    day.date,
    day.billsCount ?? 0,
    rupees(day.grossSalesPaise || 0),
    rupees(day.loyaltyDiscountPaise || 0),
    rupees(day.netSalesPaise || 0),
    rupees(day.includedTaxPaise || 0),
    rupees(day.averageBillPaise || 0),
  ]);
  return csvText(
    ['Date (IST)', 'Completed Bills', 'Gross Sales (INR)', 'Loyalty Discount (INR)', 'Net Sales (INR)', 'Included Tax (INR)', 'Average Bill (INR)'],
    rows,
  );
}

export function buildBestSellersCsv(report) {
  const rows = (report?.bestSellingProducts || []).map((item, idx) => [
    idx + 1,
    item.sku || '',
    item.productName || '',
    item.unit || '',
    item.qty ?? 0,
    item.billsCount ?? 0,
    rupees(item.salesAmountPaise || 0),
  ]);
  return csvText(
    ['Rank', 'SKU', 'Product Name', 'Unit', 'Qty Sold', 'Bills Count', 'Sales Revenue (INR)'],
    rows,
  );
}

export function buildLowStockCsv(report) {
  const rows = (report?.lowStockItems || []).map(item => [
    item.storeCode || '',
    item.storeName || '',
    item.sku || '',
    item.productName || '',
    item.category || '',
    item.unit || '',
    item.availableQty ?? 0,
    item.reorderThreshold ?? 0,
    item.shortfallQty ?? 0,
    item.isOutOfStock ? 'Out of stock' : 'Low stock',
  ]);
  return csvText(
    ['Store Code', 'Store Name', 'SKU', 'Product Name', 'Category', 'Unit', 'Available Qty', 'Reorder Threshold', 'Shortfall Qty', 'Status'],
    rows,
  );
}

export function triggerCsvDownload(filename, content) {
  const url = URL.createObjectURL(new Blob([content], { type: 'text/csv;charset=utf-8' }));
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
