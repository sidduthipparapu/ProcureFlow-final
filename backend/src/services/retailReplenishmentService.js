import Store from '../models/Store.js';
import Product from '../models/Product.js';
import Vendor from '../models/Vendor.js';
import Organization from '../models/Organization.js';
import InventoryLot from '../models/InventoryLot.js';
import RetailPurchaseOrder from '../models/RetailPurchaseOrder.js';
import StockTransfer from '../models/StockTransfer.js';
import { HttpError } from '../utils/HttpError.js';
import { validId } from '../utils/retailMasterRules.js';
import {
  fromMilliUnits,
  toMilliUnits,
  lineRemainingMilli,
  normalizePoInput,
  computePoTotals,
  approvalRequiredRoleForTotal,
  indiaToday,
} from '../utils/retailProcurementRules.js';
import { nextSequenceNumber } from './retailProcurementService.js';
import { resolveOrgStoreId } from './retailMasterService.js';
import {
  classifyLotExpiry,
  roundSuggestedOrderQty,
  roundCostPaiseFromMilli,
  redactCostFieldsForRole,
  storeScopedQuery,
} from '../utils/retailInventoryRules.js';

export async function listReplenishmentSuggestions(org, user, query = {}) {
  if (user.role === 'employee') {
    throw new HttpError(403, 'Store Staff cannot access replenishment planning');
  }

  const storeScope = storeScopedQuery(org, user, query.storeId);
  const multiplier = [1.5, 2, 3].includes(Number(query.targetMultiplier)) ? Number(query.targetMultiplier) : 2;
  const includeCovered = query.includePipelineCovered === 'true';
  const search = String(query.search || '').trim().toLowerCase();
  const todayIso = indiaToday();

  const [stores, products, lots, openPos, inTransitTransfers] = await Promise.all([
    Store.find({ organizationId: org, active: true, ...(storeScope.storeId ? { _id: storeScope.storeId } : {}) }).lean(),
    Product.find({ organizationId: org, active: true, reorderThreshold: { $gt: 0 } }).lean(),
    InventoryLot.find({
      organizationId: org,
      ...(storeScope.storeId ? { storeId: storeScope.storeId } : {}),
      status: 'active',
      quantityOnHandMilli: { $gt: 0 },
    }).lean(),
    RetailPurchaseOrder.find({
      organizationId: org,
      ...(storeScope.storeId ? { storeId: storeScope.storeId } : {}),
      status: { $in: ['draft', 'pending_approval', 'ordered', 'partially_received'] },
    }).sort({ createdAt: -1 }).lean(),
    StockTransfer.find({
      organizationId: org,
      ...(storeScope.storeId ? { destinationStoreId: storeScope.storeId } : {}),
      status: 'in_transit',
    }).lean(),
  ]);

  const sellableMap = new Map();
  for (const lot of lots) {
    if (classifyLotExpiry(lot, todayIso) === 'expired') continue;
    const key = `${lot.storeId}:${lot.productId}`;
    const q = Number.isSafeInteger(lot.quantityOnHandMilli) ? lot.quantityOnHandMilli : toMilliUnits(lot.quantityOnHand || 0);
    sellableMap.set(key, (sellableMap.get(key) || 0) + q);
  }

  const confirmedPoMap = new Map();
  const draftPoMap = new Map();
  const draftPoDetailsMap = new Map();
  const lastVendorMap = new Map();

  for (const po of openPos) {
    for (const line of po.items || []) {
      const rem = lineRemainingMilli(line);
      const key = `${po.storeId}:${line.productId}`;
      if (!lastVendorMap.has(String(line.productId))) {
        lastVendorMap.set(String(line.productId), { vendorId: po.vendorId, vendorName: po.vendorName });
      }
      if (['ordered', 'partially_received'].includes(po.status)) {
        confirmedPoMap.set(key, (confirmedPoMap.get(key) || 0) + rem);
      } else if (['draft', 'pending_approval'].includes(po.status)) {
        draftPoMap.set(key, (draftPoMap.get(key) || 0) + rem);
        if (!draftPoDetailsMap.has(key)) draftPoDetailsMap.set(key, []);
        draftPoDetailsMap.get(key).push({
          poId: po._id,
          poNumber: po.poNumber,
          status: po.status,
          sourceType: po.sourceType || 'manual',
          vendorId: po.vendorId,
          vendorName: po.vendorName,
          orderedQty: line.orderedQty,
        });
      }
    }
  }

  const transferInMap = new Map();
  for (const trf of inTransitTransfers) {
    for (const it of trf.items || []) {
      const rem = (it.dispatchedQtyMilli || 0) -
        ((it.cumulativeReceivedQtyMilli || 0) + (it.cumulativeDamagedQtyMilli || 0) + (it.cumulativeShortageQtyMilli || 0));
      if (rem <= 0) continue;
      const key = `${trf.destinationStoreId}:${it.productId}`;
      transferInMap.set(key, (transferInMap.get(key) || 0) + rem);
    }
  }

  const suggestions = [];
  for (const s of stores) {
    for (const p of products) {
      const key = `${s._id}:${p._id}`;
      const threshMilli = toMilliUnits(p.reorderThreshold || 0);
      if (threshMilli <= 0) continue;

      const sellableMilli = sellableMap.get(key) || 0;
      const confirmedPoMilli = confirmedPoMap.get(key) || 0;
      const incomingTransferMilli = transferInMap.get(key) || 0;
      const draftPoMilli = draftPoMap.get(key) || 0;

      const confirmedPositionMilli = sellableMilli + confirmedPoMilli + incomingTransferMilli;
      const projectedWithDraftsMilli = confirmedPositionMilli + draftPoMilli;

      let replenishmentStatus = null;
      if (confirmedPositionMilli <= threshMilli && projectedWithDraftsMilli <= threshMilli) {
        replenishmentStatus = 'needs_draft';
      } else if (confirmedPositionMilli <= threshMilli && projectedWithDraftsMilli > threshMilli) {
        replenishmentStatus = 'covered_by_draft';
      } else if (sellableMilli <= threshMilli && confirmedPositionMilli > threshMilli) {
        replenishmentStatus = 'covered_by_confirmed';
      }

      if (!replenishmentStatus) continue;
      if (!includeCovered && replenishmentStatus === 'covered_by_confirmed') continue;
      if (search && !`${p.name} ${p.sku} ${p.category} ${s.name} ${s.code}`.toLowerCase().includes(search)) continue;

      const targetMilli = Math.round(threshMilli * multiplier);
      const deficitMilli = Math.max(0, targetMilli - projectedWithDraftsMilli);
      const suggestedOrderQty = replenishmentStatus === 'needs_draft' ? roundSuggestedOrderQty(deficitMilli, p.unit) : 0;
      const suggestedMilli = toMilliUnits(suggestedOrderQty);
      const unitCostPaise = Number(p.purchasePricePaise || 0);

      suggestions.push({
        storeId: s._id,
        storeName: s.name,
        storeCode: s.code,
        productId: p._id,
        sku: p.sku,
        productName: p.name,
        category: p.category,
        unit: p.unit,
        trackBatchExpiry: Boolean(p.trackBatchExpiry),
        reorderThreshold: Number(p.reorderThreshold || 0),
        sellableQty: fromMilliUnits(sellableMilli),
        confirmedIncomingPoQty: fromMilliUnits(confirmedPoMilli),
        incomingTransferQty: fromMilliUnits(incomingTransferMilli),
        draftOrPendingPoQty: fromMilliUnits(draftPoMilli),
        netStockPositionQty: fromMilliUnits(confirmedPositionMilli),
        suggestedOrderQty,
        replenishmentStatus,
        existingDraftPos: draftPoDetailsMap.get(key) || [],
        suggestedVendor: lastVendorMap.get(String(p._id)) || null,
        unitCostPaise,
        estimatedOrderCostPaise: roundCostPaiseFromMilli(suggestedMilli, unitCostPaise),
      });
    }
  }

  suggestions.sort((a, b) => a.storeCode.localeCompare(b.storeCode) || a.productName.localeCompare(b.productName));

  const existingDraftsSummary = openPos
    .filter(po => ['draft', 'pending_approval'].includes(po.status))
    .map(po => ({
      _id: po._id,
      poNumber: po.poNumber,
      storeId: po.storeId,
      storeCode: po.storeCode,
      vendorId: po.vendorId,
      vendorName: po.vendorName,
      status: po.status,
      sourceType: po.sourceType || 'manual',
      itemCount: (po.items || []).length,
      grandTotalPaise: po.grandTotalPaise,
      items: (po.items || []).map(it => ({
        productId: it.productId,
        sku: it.sku,
        productName: it.productName,
        unit: it.unit,
        orderedQty: it.orderedQty,
        unitCostPaise: it.unitCostPaise,
      })),
    }));

  return redactCostFieldsForRole({
    items: suggestions,
    existingDraftPos: existingDraftsSummary,
    multiplier,
  }, user.role);
}

export async function createDraftPoFromReplenishment(org, user, body) {
  if (!['admin', 'procurement'].includes(user.role)) {
    throw new HttpError(403, 'Only Admin or Procurement / Buyer can create replenishment draft purchase orders');
  }
  const storeId = await resolveOrgStoreId(org, user, body?.storeId);
  const vendorId = String(body?.vendorId || '');
  if (!validId(storeId) || !validId(vendorId)) {
    throw new HttpError(400, 'Select an active store and supplier');
  }

  const productIds = (body?.items || []).map(i => i?.productId).filter(validId);
  const [store, vendor, products, orgDoc, existingOpenPos] = await Promise.all([
    Store.findOne({ _id: storeId, organizationId: org }),
    Vendor.findOne({ _id: vendorId, organizationId: org }),
    Product.find({ organizationId: org, _id: { $in: productIds } }),
    Organization.findById(org),
    RetailPurchaseOrder.find({
      organizationId: org,
      storeId,
      status: { $in: ['draft', 'pending_approval'] },
      'items.productId': { $in: productIds },
    }).lean(),
  ]);

  const productMap = new Map(products.map(p => [String(p._id), p]));
  const parsed = normalizePoInput(body, store, vendor, productMap);

  // Deduplication check: prevent creating duplicate draft PO for products already covered by draft/pending POs
  const duplicates = [];
  const requestedSet = new Set(parsed.items.map(i => String(i.productId)));
  for (const po of existingOpenPos) {
    const overlapping = (po.items || []).filter(i => requestedSet.has(String(i.productId)));
    if (overlapping.length > 0) {
      duplicates.push({
        poId: po._id,
        poNumber: po.poNumber,
        status: po.status,
        sourceType: po.sourceType || 'manual',
        vendorName: po.vendorName,
        skus: overlapping.map(i => i.sku),
      });
    }
  }
  if (duplicates.length > 0) {
    throw new HttpError(
      409,
      `Existing draft/pending PO (${duplicates.map(d => d.poNumber).join(', ')}) already covers selected product(s). Review or edit that draft instead.`,
      { existingDraftPos: duplicates },
      'DUPLICATE_REPLENISHMENT_DRAFT',
    );
  }

  const totals = computePoTotals(parsed.items);
  const poNumber = await nextSequenceNumber(org, 'po', 'RPO');

  const po = await RetailPurchaseOrder.create({
    organizationId: org,
    poNumber,
    storeId: store._id,
    storeName: store.name,
    storeCode: store.code,
    vendorId: vendor._id,
    vendorName: vendor.name,
    status: 'draft',
    sourceType: 'replenishment',
    approvalRequiredRole: approvalRequiredRoleForTotal(totals.grandTotalPaise, orgDoc),
    expectedDeliveryDate: parsed.expectedDeliveryDate,
    notes: parsed.notes || 'Created from Stage 4 Replenishment alerts',
    items: parsed.items,
    ...totals,
    createdBy: user._id,
    createdByName: user.name,
    history: [{
      action: 'replenishment draft created',
      actorId: user._id,
      actorName: user.name,
      actorRole: user.role,
      note: `${parsed.items.length} line(s)`,
    }],
  });

  return po;
}

export async function updateReplenishmentDraftPo(org, user, poId, body) {
  if (!['admin', 'procurement'].includes(user.role)) {
    throw new HttpError(403, 'Only Admin or Procurement / Buyer can edit replenishment draft POs');
  }
  if (!validId(poId)) throw new HttpError(400, 'Invalid PO ID');
  const po = await RetailPurchaseOrder.findOne({ _id: poId, organizationId: org });
  if (!po) throw new HttpError(404, 'Purchase order not found');
  if (po.status !== 'draft') throw new HttpError(409, 'Only draft purchase orders can be updated from Replenishment');

  const vendorId = validId(body?.vendorId) ? body.vendorId : po.vendorId;
  const productIds = (body?.items || []).map(i => i?.productId).filter(validId);
  const [store, vendor, products, orgDoc, otherDrafts] = await Promise.all([
    Store.findOne({ _id: po.storeId, organizationId: org }),
    Vendor.findOne({ _id: vendorId, organizationId: org }),
    Product.find({ organizationId: org, _id: { $in: productIds } }),
    Organization.findById(org),
    RetailPurchaseOrder.find({
      organizationId: org,
      storeId: po.storeId,
      _id: { $ne: po._id },
      status: { $in: ['draft', 'pending_approval'] },
      'items.productId': { $in: productIds },
    }).lean(),
  ]);

  const productMap = new Map(products.map(p => [String(p._id), p]));
  const parsed = normalizePoInput(body, store, vendor, productMap);

  const requestedSet = new Set(parsed.items.map(i => String(i.productId)));
  const conflicts = otherDrafts.filter(o => (o.items || []).some(i => requestedSet.has(String(i.productId))));
  if (conflicts.length > 0) {
    throw new HttpError(
      409,
      `Another draft/pending PO (${conflicts.map(c => c.poNumber).join(', ')}) already covers one or more added items`,
      { existingDraftPos: conflicts.map(c => ({ poId: c._id, poNumber: c.poNumber, status: c.status })) },
      'DUPLICATE_REPLENISHMENT_DRAFT',
    );
  }

  const totals = computePoTotals(parsed.items);
  po.vendorId = vendor._id;
  po.vendorName = vendor.name;
  po.expectedDeliveryDate = parsed.expectedDeliveryDate;
  if (body.notes !== undefined) po.notes = parsed.notes;
  po.items = parsed.items;
  po.subtotalPaise = totals.subtotalPaise;
  po.taxTotalPaise = totals.taxTotalPaise;
  po.grandTotalPaise = totals.grandTotalPaise;
  po.approvalRequiredRole = approvalRequiredRoleForTotal(totals.grandTotalPaise, orgDoc);
  po.sourceType = 'replenishment';
  po.history.push({
    action: 'replenishment draft updated',
    actorId: user._id,
    actorName: user.name,
    actorRole: user.role,
    note: `${parsed.items.length} line(s)`,
  });
  await po.save();
  return po;
}
