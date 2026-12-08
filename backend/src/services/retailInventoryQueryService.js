import Store from '../models/Store.js';
import Product from '../models/Product.js';
import InventoryLot from '../models/InventoryLot.js';
import StockMovement from '../models/StockMovement.js';
import StockTransfer from '../models/StockTransfer.js';
import RetailAuditEvent from '../models/RetailAuditEvent.js';
import { HttpError } from '../utils/HttpError.js';
import { validId, hasStoreAccess } from '../utils/retailMasterRules.js';
import { fromMilliUnits, toMilliUnits, indiaToday } from '../utils/retailProcurementRules.js';
import {
  DEFAULT_EXPIRY_WINDOW_DAYS,
  classifyLotExpiry,
  toIsoDay,
  roundCostPaiseFromMilli,
  buildUnitSafeSummary,
  redactCostFieldsForRole,
  storeScopedQuery,
} from '../utils/retailInventoryRules.js';

function clampPagination(query = {}) {
  const page = Math.max(1, Number.parseInt(query.page, 10) || 1);
  const limit = Math.min(100, Math.max(1, Number.parseInt(query.limit, 10) || 25));
  return { page, limit, skip: (page - 1) * limit };
}

function parseExpiryWindow(val) {
  const n = Number.parseInt(val, 10);
  return [7, 14, 30].includes(n) ? n : DEFAULT_EXPIRY_WINDOW_DAYS;
}

function resolveStoreFilter(org, user, requestedStoreId) {
  return storeScopedQuery(org, user, requestedStoreId);
}

export async function getInventorySummary(org, user, query = {}) {
  const windowDays = parseExpiryWindow(query.expiryWindowDays);
  const storeScope = resolveStoreFilter(org, user, query.storeId);
  const todayIso = indiaToday();

  const [stores, products, lots] = await Promise.all([
    Store.find({ organizationId: org, ...(storeScope.storeId ? { _id: storeScope.storeId } : {}) }).lean(),
    Product.find({ organizationId: org, active: true }).select('sku unit reorderThreshold').lean(),
    InventoryLot.find({
      ...storeScope,
      status: { $in: ['active', 'quarantined'] },
      quantityOnHandMilli: { $gt: 0 },
    }).lean(),
  ]);

  const summary = buildUnitSafeSummary(lots, todayIso, windowDays);

  // Compute low-stock count per (storeId, productId) across active stores & active threshold products
  const sellableByStoreProd = new Map();
  for (const lot of lots) {
    if (lot.status !== 'active') continue;
    if (classifyLotExpiry(lot, todayIso, windowDays) === 'expired') continue;
    const key = `${lot.storeId}:${lot.productId}`;
    const q = Number.isSafeInteger(lot.quantityOnHandMilli) ? lot.quantityOnHandMilli : toMilliUnits(lot.quantityOnHand || 0);
    sellableByStoreProd.set(key, (sellableByStoreProd.get(key) || 0) + q);
  }

  let lowStockCount = 0;
  const storeLowMap = new Map();
  for (const s of stores) {
    if (s.active === false) continue;
    for (const p of products) {
      const threshMilli = toMilliUnits(p.reorderThreshold || 0);
      if (threshMilli <= 0) continue;
      const avail = sellableByStoreProd.get(`${s._id}:${p._id}`) || 0;
      if (avail <= threshMilli) {
        lowStockCount += 1;
        storeLowMap.set(String(s._id), (storeLowMap.get(String(s._id)) || 0) + 1);
      }
    }
  }

  const byStore = stores.map(s => {
    const agg = summary.storeMap.get(String(s._id));
    return {
      storeId: s._id,
      name: s.name,
      code: s.code,
      active: s.active !== false,
      activeSkus: agg ? agg.skuSet.size : 0,
      lowStockCount: storeLowMap.get(String(s._id)) || 0,
      expiringSoonLotCount: agg ? agg.expiringSoonLotCount : 0,
      expiredLotCount: agg ? agg.expiredLotCount : 0,
      quarantinedLotCount: agg ? agg.quarantinedLotCount : 0,
      totalsByUnit: agg ? summary.formatUnitList(agg.byUnit) : [],
      valuationPaise: agg ? agg.valuationPaise : 0,
    };
  });

  const payload = {
    asOfDate: todayIso,
    expiryWindowDays: windowDays,
    totalActiveSkus: summary.totalActiveSkus,
    lowStockCount,
    expiringSoonLotCount: summary.expiringSoonLotCount,
    expiredLotCount: summary.expiredLotCount,
    quarantinedLotCount: summary.quarantinedLotCount,
    totalsByUnit: summary.totalsByUnit,
    valuationPaise: summary.valuationPaise,
    quarantinedValuationPaise: summary.quarantinedValuationPaise,
    expiredValuationPaise: summary.expiredValuationPaise,
    byStore,
  };

  return redactCostFieldsForRole(payload, user.role);
}

export async function listInventoryStock(org, user, query = {}) {
  const windowDays = parseExpiryWindow(query.expiryWindowDays);
  const storeScope = resolveStoreFilter(org, user, query.storeId);
  const { page, limit, skip } = clampPagination(query);
  const todayIso = indiaToday();

  const search = String(query.search || '').trim().toLowerCase();
  const category = String(query.category || 'all');
  const brand = String(query.brand || 'all');
  const statusFilter = String(query.status || 'all');

  const [stores, products, lots, inTransitTransfers] = await Promise.all([
    Store.find({ organizationId: org, ...(storeScope.storeId ? { _id: storeScope.storeId } : {}) }).lean(),
    Product.find({ organizationId: org }).lean(),
    InventoryLot.find({
      ...storeScope,
      status: { $in: ['active', 'quarantined'] },
      quantityOnHandMilli: { $gt: 0 },
    }).lean(),
    StockTransfer.find({
      organizationId: org,
      status: 'in_transit',
      ...(storeScope.storeId
        ? { $or: [{ sourceStoreId: storeScope.storeId }, { destinationStoreId: storeScope.storeId }] }
        : {}),
    }).lean(),
  ]);

  const storeMap = new Map(stores.map(s => [String(s._id), s]));
  const inTransitIn = new Map();
  const inTransitOut = new Map();
  for (const trf of inTransitTransfers) {
    for (const item of trf.items || []) {
      const rem = (item.dispatchedQtyMilli || 0) -
        ((item.cumulativeReceivedQtyMilli || 0) + (item.cumulativeDamagedQtyMilli || 0) + (item.cumulativeShortageQtyMilli || 0));
      if (rem <= 0) continue;
      const inKey = `${trf.destinationStoreId}:${item.productId}`;
      const outKey = `${trf.sourceStoreId}:${item.productId}`;
      inTransitIn.set(inKey, (inTransitIn.get(inKey) || 0) + rem);
      inTransitOut.set(outKey, (inTransitOut.get(outKey) || 0) + rem);
    }
  }

  const lotBuckets = new Map();
  for (const lot of lots) {
    const key = `${lot.storeId}:${lot.productId}`;
    if (!lotBuckets.has(key)) {
      lotBuckets.set(key, {
        sellableMilli: 0,
        quarantinedMilli: 0,
        expiredMilli: 0,
        expiringSoonMilli: 0,
        valuationPaise: 0,
        nearestExpiryDate: null,
        activeLotCount: 0,
      });
    }
    const b = lotBuckets.get(key);
    const q = Number.isSafeInteger(lot.quantityOnHandMilli) ? lot.quantityOnHandMilli : toMilliUnits(lot.quantityOnHand || 0);
    if (lot.status === 'quarantined') {
      b.quarantinedMilli += q;
      continue;
    }
    const cls = classifyLotExpiry(lot, todayIso, windowDays);
    if (cls === 'expired') {
      b.expiredMilli += q;
      continue;
    }
    b.sellableMilli += q;
    b.activeLotCount += 1;
    b.valuationPaise += roundCostPaiseFromMilli(q, Number(lot.unitCostPaise || 0));
    if (cls === 'expiring_soon') b.expiringSoonMilli += q;
    const expIso = toIsoDay(lot.expiryDate);
    if (expIso && (!b.nearestExpiryDate || expIso < b.nearestExpiryDate)) {
      b.nearestExpiryDate = expIso;
    }
  }

  const rows = [];
  for (const s of stores) {
    for (const p of products) {
      const key = `${s._id}:${p._id}`;
      const b = lotBuckets.get(key) || {
        sellableMilli: 0,
        quarantinedMilli: 0,
        expiredMilli: 0,
        expiringSoonMilli: 0,
        valuationPaise: 0,
        nearestExpiryDate: null,
        activeLotCount: 0,
      };
      const trIn = inTransitIn.get(key) || 0;
      const trOut = inTransitOut.get(key) || 0;

      // Only include pairs with activity or active product in store matching filters
      const hasAnyActivity = b.sellableMilli > 0 || b.quarantinedMilli > 0 || b.expiredMilli > 0 || trIn > 0 || trOut > 0;
      if (!hasAnyActivity && p.active === false) continue;

      if (category !== 'all' && p.category !== category) continue;
      if (brand !== 'all' && (p.brand || '') !== brand) continue;
      if (search && !`${p.name} ${p.sku} ${p.brand || ''} ${p.category} ${s.name} ${s.code}`.toLowerCase().includes(search)) continue;

      const threshMilli = toMilliUnits(p.reorderThreshold || 0);
      const isLowStock = threshMilli > 0 && b.sellableMilli <= threshMilli && s.active !== false && p.active !== false;

      if (statusFilter === 'in_stock' && b.sellableMilli <= 0) continue;
      if (statusFilter === 'low_stock' && !isLowStock) continue;
      if (statusFilter === 'out_of_stock' && b.sellableMilli > 0) continue;
      if (statusFilter === 'expiring' && b.expiringSoonMilli <= 0) continue;
      if (statusFilter === 'expired' && b.expiredMilli <= 0) continue;
      if (statusFilter === 'quarantined' && b.quarantinedMilli <= 0) continue;

      if (!storeMap.has(String(s._id))) continue;
      rows.push({
        storeId: s._id,
        storeName: s.name,
        storeCode: s.code,
        productId: p._id,
        sku: p.sku,
        productName: p.name,
        category: p.category,
        brand: p.brand || '',
        unit: p.unit,
        trackBatchExpiry: Boolean(p.trackBatchExpiry),
        reorderThreshold: Number(p.reorderThreshold || 0),
        availableQty: fromMilliUnits(b.sellableMilli),
        quarantinedQty: fromMilliUnits(b.quarantinedMilli),
        expiredQty: fromMilliUnits(b.expiredMilli),
        expiringSoonQty: fromMilliUnits(b.expiringSoonMilli),
        inTransitInQty: fromMilliUnits(trIn),
        inTransitOutQty: fromMilliUnits(trOut),
        activeLotCount: b.activeLotCount,
        nearestExpiryDate: b.nearestExpiryDate,
        isLowStock,
        valuationPaise: b.valuationPaise,
      });
    }
  }

  rows.sort((a, b) => a.storeCode.localeCompare(b.storeCode) || a.productName.localeCompare(b.productName));
  const total = rows.length;
  const items = rows.slice(skip, skip + limit);
  return redactCostFieldsForRole({ items, total, page, limit }, user.role);
}

export async function listInventoryLots(org, user, query = {}) {
  const windowDays = parseExpiryWindow(query.expiryWindowDays);
  const storeScope = resolveStoreFilter(org, user, query.storeId);
  const { page, limit, skip } = clampPagination(query);
  const todayIso = indiaToday();

  const filter = { ...storeScope };
  if (query.productId) {
    if (!validId(query.productId)) throw new HttpError(400, 'Invalid productId');
    filter.productId = query.productId;
  }

  const allowedStatuses = ['active', 'quarantined', 'depleted'];
  if (query.status && allowedStatuses.includes(query.status)) {
    filter.status = query.status;
  } else {
    filter.status = { $in: allowedStatuses };
  }

  const [lots, stores, products] = await Promise.all([
    InventoryLot.find(filter).sort({ expiryDate: 1, receivedAt: 1, _id: 1 }).lean(),
    Store.find({ organizationId: org }).select('name code').lean(),
    Product.find({ organizationId: org }).select('name sku brand category trackBatchExpiry unit').lean(),
  ]);

  const storeMap = new Map(stores.map(s => [String(s._id), s]));
  const prodMap = new Map(products.map(p => [String(p._id), p]));
  const search = String(query.search || '').trim().toLowerCase();
  const bucket = String(query.expiryBucket || 'all');

  const mapped = [];
  for (const lot of lots) {
    const store = storeMap.get(String(lot.storeId));
    const prod = prodMap.get(String(lot.productId));
    const expiryStatus = classifyLotExpiry(lot, todayIso, windowDays);
    if (bucket !== 'all' && expiryStatus !== bucket) continue;
    if (search) {
      const hay = `${lot.batchNumber || ''} ${prod?.name || ''} ${prod?.sku || ''} ${store?.name || ''} ${store?.code || ''}`.toLowerCase();
      if (!hay.includes(search)) continue;
    }
    const qtyMilli = Number.isSafeInteger(lot.quantityOnHandMilli) ? lot.quantityOnHandMilli : toMilliUnits(lot.quantityOnHand || 0);
    mapped.push({
      _id: lot._id,
      storeId: lot.storeId,
      storeName: store?.name || '',
      storeCode: store?.code || '',
      productId: lot.productId,
      productName: prod?.name || '',
      sku: prod?.sku || '',
      trackBatchExpiry: Boolean(prod?.trackBatchExpiry),
      sourceType: lot.sourceType || 'grn',
      sourceRefId: lot.sourceRefId || lot.sourceGrnId,
      parentLotId: lot.parentLotId || null,
      batchNumber: lot.batchNumber || '',
      mfgDate: toIsoDay(lot.mfgDate),
      expiryDate: toIsoDay(lot.expiryDate),
      expiryStatus,
      unit: lot.unit,
      initialQty: fromMilliUnits(Number.isSafeInteger(lot.initialQtyMilli) ? lot.initialQtyMilli : toMilliUnits(lot.initialQty || 0)),
      quantityOnHand: fromMilliUnits(qtyMilli),
      status: lot.status,
      quarantineReason: lot.quarantineReason || '',
      quarantineNotes: lot.quarantineNotes || '',
      quarantinedAt: lot.quarantinedAt || null,
      receivedAt: lot.receivedAt,
      unitCostPaise: Number(lot.unitCostPaise || 0),
      valuationPaise: roundCostPaiseFromMilli(qtyMilli, Number(lot.unitCostPaise || 0)),
    });
  }

  const total = mapped.length;
  return redactCostFieldsForRole({ items: mapped.slice(skip, skip + limit), total, page, limit }, user.role);
}

export async function listExpiringLots(org, user, query = {}) {
  const windowDays = parseExpiryWindow(query.windowDays || query.expiryWindowDays);
  const storeScope = resolveStoreFilter(org, user, query.storeId);
  const includeExpired = query.includeExpired !== 'false';
  const todayIso = indiaToday();

  const { items, page, limit } = await listInventoryLots(org, user, {
    ...query,
    ...storeScope,
    status: undefined,
    limit: 500,
    page: 1,
  });

  const filtered = items.filter(lot => {
    if (lot.quantityOnHand <= 0) return false;
    if (lot.status === 'quarantined') return true;
    if (lot.status !== 'active') return false;
    const cls = classifyLotExpiry({ expiryDate: lot.expiryDate }, todayIso, windowDays);
    if (cls === 'expired') return includeExpired;
    return cls === 'expiring_soon';
  });

  const start = ((Number.parseInt(query.page, 10) || 1) - 1) * (Number.parseInt(query.limit, 10) || 25);
  const size = Math.min(100, Math.max(1, Number.parseInt(query.limit, 10) || 25));
  return redactCostFieldsForRole({
    items: filtered.slice(start, start + size),
    total: filtered.length,
    page: Number.parseInt(query.page, 10) || 1,
    limit: size,
    windowDays,
  }, user.role);
}

export async function listStockMovements(org, user, query = {}) {
  const storeScope = resolveStoreFilter(org, user, query.storeId);
  const { page, limit, skip } = clampPagination(query);

  const filter = { ...storeScope };
  if (query.productId) {
    if (!validId(query.productId)) throw new HttpError(400, 'Invalid productId');
    filter.productId = query.productId;
  }
  if (query.lotId) {
    if (!validId(query.lotId)) throw new HttpError(400, 'Invalid lotId');
    filter.lotId = query.lotId;
  }
  if (query.type && query.type !== 'all') filter.type = query.type;
  if (query.stockBucket && ['sellable', 'quarantined'].includes(query.stockBucket)) {
    filter.stockBucket = query.stockBucket;
  }
  if (query.referenceType && query.referenceType !== 'all') filter.referenceType = query.referenceType;
  if (query.fromDate || query.toDate) {
    filter.at = {};
    if (query.fromDate) filter.at.$gte = new Date(`${query.fromDate}T00:00:00.000Z`);
    if (query.toDate) filter.at.$lte = new Date(`${query.toDate}T23:59:59.999Z`);
  }

  const [rows, total, stores, products] = await Promise.all([
    StockMovement.find(filter).sort({ at: -1, _id: -1 }).skip(skip).limit(limit).lean(),
    StockMovement.countDocuments(filter),
    Store.find({ organizationId: org }).select('name code').lean(),
    Product.find({ organizationId: org }).select('name sku').lean(),
  ]);

  const storeMap = new Map(stores.map(s => [String(s._id), s]));
  const prodMap = new Map(products.map(p => [String(p._id), p]));
  const search = String(query.search || '').trim().toLowerCase();

  let items = rows.map(r => {
    const store = storeMap.get(String(r.storeId));
    const prod = prodMap.get(String(r.productId));
    const deltaMilli = Number.isSafeInteger(r.quantityDeltaMilli) ? r.quantityDeltaMilli : toMilliUnits(r.quantityDelta || 0);
    return {
      _id: r._id,
      storeId: r.storeId,
      storeName: store?.name || '',
      storeCode: store?.code || '',
      productId: r.productId,
      productName: prod?.name || '',
      sku: prod?.sku || '',
      lotId: r.lotId,
      type: r.type,
      stockBucket: r.stockBucket || 'sellable',
      quantityDelta: fromMilliUnits(deltaMilli),
      unit: r.unit,
      unitCostPaise: Number(r.unitCostPaise || 0),
      reason: r.reason,
      referenceType: r.referenceType,
      referenceId: r.referenceId,
      sourceLineKey: r.sourceLineKey,
      actorName: r.actorName,
      actorRole: r.actorRole,
      at: r.at,
    };
  });

  if (search) {
    items = items.filter(m =>
      `${m.reason} ${m.productName} ${m.sku} ${m.storeCode} ${m.actorName}`.toLowerCase().includes(search),
    );
  }

  return redactCostFieldsForRole({ items, total, page, limit }, user.role);
}

export async function listRetailAuditEvents(org, user, query = {}) {
  const { page, limit, skip } = clampPagination(query);
  const filter = { organizationId: org };
  if (query.storeId) {
    if (!hasStoreAccess(user, query.storeId)) throw new HttpError(403, 'Not authorized for this store');
    filter.storeId = query.storeId;
  } else if (!['admin', 'procurement'].includes(user.role)) {
    filter.storeId = { $in: Array.isArray(user.storeIds) ? user.storeIds : [] };
  }
  if (query.referenceType) filter.referenceType = query.referenceType;
  if (query.referenceId && validId(query.referenceId)) filter.referenceId = query.referenceId;

  const [items, total] = await Promise.all([
    RetailAuditEvent.find(filter).sort({ at: -1, _id: -1 }).skip(skip).limit(limit).lean(),
    RetailAuditEvent.countDocuments(filter),
  ]);
  return redactCostFieldsForRole({ items, total, page, limit }, user.role);
}
