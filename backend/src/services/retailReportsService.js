import Store from '../models/Store.js';
import Product from '../models/Product.js';
import InventoryLot from '../models/InventoryLot.js';
import RetailSale from '../models/RetailSale.js';
import GoodsReceipt from '../models/GoodsReceipt.js';
import { HttpError } from '../utils/HttpError.js';
import { validId } from '../utils/retailMasterRules.js';
import { indiaToday } from '../utils/retailProcurementRules.js';
import {
  resolveReportRange,
  buildSalesReportSummary,
  buildPurchaseReportSummary,
  buildStockAndLowStockReport,
} from '../utils/retailReportRules.js';

export async function retailReportsOverview(org, user, query = {}) {
  if (!user || user.role !== 'admin') {
    throw new HttpError(403, 'Shop reports are restricted to Shop Owners / Admins');
  }

  const range = resolveReportRange({
    period: query.period,
    date: query.date,
    startDate: query.startDate,
    endDate: query.endDate,
  });

  const requestedStoreId = query.storeId ? String(query.storeId).trim() : null;
  if (requestedStoreId && !validId(requestedStoreId)) {
    throw new HttpError(400, 'Invalid store ID');
  }

  const parsedLimit = Number(query.topLimit || 25);
  const topLimit = Number.isInteger(parsedLimit) && parsedLimit >= 1 && parsedLimit <= 100 ? parsedLimit : 25;

  const orgStores = await Store.find({ organizationId: org }).sort({ name: 1 });
  const selectedStore = requestedStoreId
    ? orgStores.find(s => String(s._id) === requestedStoreId) || null
    : null;
  if (requestedStoreId && !selectedStore) {
    throw new HttpError(404, 'Store not found');
  }

  const scopedStores = selectedStore ? [selectedStore] : orgStores;
  const activeStoreIds = scopedStores.filter(s => s.active !== false).map(s => s._id);
  const storeMatch = selectedStore ? { storeId: selectedStore._id } : {};

  const [products, lots, sales, receipts] = await Promise.all([
    Product.find({ organizationId: org }),
    activeStoreIds.length > 0
      ? InventoryLot.find({
          organizationId: org,
          storeId: { $in: activeStoreIds },
          quantityOnHandMilli: { $gt: 0 },
        })
      : Promise.resolve([]),
    RetailSale.find({
      organizationId: org,
      ...storeMatch,
      saleDate: { $gte: range.startDate, $lte: range.endDate },
      status: 'completed',
    }),
    GoodsReceipt.find({
      organizationId: org,
      ...storeMatch,
      receivedDate: { $gte: range.startDate, $lte: range.endDate },
      status: 'completed',
    }),
  ]);

  const {
    summary: salesSummary,
    salesByDay,
    bestSellingProducts,
    totalProductsSoldCount,
  } = buildSalesReportSummary(sales, range.startDate, range.endDate, { topLimit });

  const purchaseSummary = buildPurchaseReportSummary(receipts);
  const { stockSummary, lowStockItems } = buildStockAndLowStockReport({
    stores: scopedStores,
    products,
    lots,
    todayIso: indiaToday(),
  });

  return {
    range,
    storeFilter: selectedStore ? { _id: selectedStore._id, name: selectedStore.name, code: selectedStore.code } : null,
    stores: orgStores.map(s => ({ _id: s._id, name: s.name, code: s.code, active: s.active !== false })),
    salesSummary,
    salesByDay,
    bestSellingProducts,
    totalProductsSoldCount,
    purchaseSummary,
    stockSummary,
    lowStockItems,
  };
}
