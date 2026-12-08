import { createHash } from 'node:crypto';
import { HttpError } from './HttpError.js';
import { toPaise } from './budgetMath.js';
import { validId, DECIMAL_UNITS, canViewPurchasePrice, validateQuantity, hasStoreAccess } from './retailMasterRules.js';
import { toMilliUnits, fromMilliUnits, indiaToday, isIsoDate, MAX_UNIT_COST_PAISE } from './retailProcurementRules.js';
import { ADJUSTMENT_MODES, ADJUSTMENT_REASONS } from '../models/StockAdjustment.js';
import { WASTAGE_REASONS } from '../models/WastageRecord.js';
import { QUARANTINE_REASONS } from '../models/QuarantineOperation.js';

export const ADJUSTMENT_QTY_APPROVAL_MILLI = 20000; // 20 units
export const ADJUSTMENT_COST_APPROVAL_PAISE = 500000; // INR 5,000.00
export const WASTAGE_COST_APPROVAL_PAISE = 500000; // INR 5,000.00
export const MAX_INVENTORY_LINES = 100;
export const DEFAULT_EXPIRY_WINDOW_DAYS = 14;
export const GUARD_LEASE_MS = 30000;
export const GUARD_HEARTBEAT_MS = 10000;

export const REDACTED_COST_KEYS = new Set([
  'unitCostPaise',
  'lineCostPaise',
  'lineCostImpactPaise',
  'totalCostPaise',
  'valuationPaise',
  'sellableValuationPaise',
  'quarantinedValuationPaise',
  'expiredValuationPaise',
  'estimatedCostImpactPaise',
  'estimatedOrderCostPaise',
  'wastageCostPaise',
  'purchasePricePaise',
  'lastUnitCostPaise',
  'lineSubtotalPaise',
  'lineTaxPaise',
  'lineTotalPaise',
  'subtotalPaise',
  'taxTotalPaise',
  'grandTotalPaise',
]);

export function sha256Payload(payload) {
  return createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}

export function normalizeIdempotencyKey(rawKey, prefix = 'op') {
  const key = typeof rawKey === 'string' ? rawKey.trim() : '';
  if (!key || key.length < 8 || key.length > 120) {
    throw new HttpError(400, `A valid ${prefix} idempotencyKey (8-120 chars) is required`);
  }
  return key;
}

export function roundCostPaiseFromMilli(qtyMilli, unitCostPaise) {
  if (!Number.isSafeInteger(qtyMilli) || qtyMilli < 0) return 0;
  if (!Number.isSafeInteger(unitCostPaise) || unitCostPaise < 0) return 0;
  return Number((BigInt(qtyMilli) * BigInt(unitCostPaise) + 500n) / 1000n);
}

export function toIsoDay(dateVal) {
  if (!dateVal) return null;
  if (typeof dateVal === 'string') return dateVal.slice(0, 10);
  if (dateVal instanceof Date && Number.isFinite(dateVal.getTime())) {
    return dateVal.toISOString().slice(0, 10);
  }
  return null;
}

export function addDaysIso(isoDate, days) {
  const base = Date.parse(`${isoDate}T00:00:00.000Z`);
  if (!Number.isFinite(base)) return isoDate;
  return new Date(base + days * 86400000).toISOString().slice(0, 10);
}

export function classifyLotExpiry(lot, todayIso = indiaToday(), windowDays = DEFAULT_EXPIRY_WINDOW_DAYS) {
  const expiryIso = toIsoDay(lot?.expiryDate);
  if (!expiryIso) return 'safe';
  if (expiryIso < todayIso) return 'expired';
  const horizon = addDaysIso(todayIso, windowDays);
  if (expiryIso <= horizon) return 'expiring_soon';
  return 'safe';
}

export function isLotExpired(lot, todayIso = indiaToday()) {
  const expiryIso = toIsoDay(lot?.expiryDate);
  return Boolean(expiryIso && expiryIso < todayIso);
}

export function storeScopedQuery(org, user, requestedStoreId = null) {
  const filter = { organizationId: org };
  if (requestedStoreId) {
    if (!validId(String(requestedStoreId))) throw new HttpError(400, 'Invalid store ID');
    if (!hasStoreAccess(user, requestedStoreId)) {
      throw new HttpError(403, 'You are not authorized for this store');
    }
    filter.storeId = requestedStoreId;
  } else if (!['admin', 'procurement'].includes(user?.role)) {
    filter.storeId = { $in: Array.isArray(user?.storeIds) ? user.storeIds : [] };
  }
  return filter;
}

/**
 * Recursively strips all supplier purchase-cost and valuation keys for unauthorized roles.
 */
export function redactCostFieldsForRole(value, roleOrUser) {
  const role = typeof roleOrUser === 'string' ? roleOrUser : roleOrUser?.role;
  if (canViewPurchasePrice({ role })) return value;
  if (value === null || value === undefined || typeof value !== 'object') return value;
  if (value instanceof Date) return value;
  if (typeof value.toHexString === 'function') return String(value);
  if (Array.isArray(value)) return value.map(item => redactCostFieldsForRole(item, role));

  const plain = typeof value.toObject === 'function' ? value.toObject({ virtuals: false }) : value;
  const out = {};
  for (const [k, v] of Object.entries(plain)) {
    if (REDACTED_COST_KEYS.has(k)) continue;
    out[k] = redactCostFieldsForRole(v, role);
  }
  return out;
}

export function requireMilliQuantity(rawQty, unit, { allowZero = false, label = 'Quantity' } = {}) {
  const num = Number(rawQty);
  if (!Number.isFinite(num) || (allowZero ? num < 0 : num <= 0)) {
    throw new HttpError(400, `${label} must be ${allowZero ? 'zero or positive' : 'greater than zero'}`);
  }
  if (num > 0) validateQuantity(num, unit, { allowZero, label });
  const milli = toMilliUnits(num);
  if (!Number.isSafeInteger(milli)) throw new HttpError(400, `${label} precision error`);
  return { qty: fromMilliUnits(milli), qtyMilli: milli };
}

export function canonicalGuardPairs(pairs = []) {
  const map = new Map();
  for (const pair of pairs) {
    if (!pair?.storeId || !pair?.productId) continue;
    const storeId = String(pair.storeId);
    const productId = String(pair.productId);
    const key = `${storeId}:${productId}`;
    if (!map.has(key)) map.set(key, { key, storeId, productId });
  }
  return [...map.values()].sort((a, b) => a.key.localeCompare(b.key));
}

export function sortLotsForDeduction(lots = [], trackBatchExpiry = false) {
  return [...lots].sort((a, b) => {
    if (trackBatchExpiry) {
      const expA = toIsoDay(a.expiryDate) || '9999-12-31';
      const expB = toIsoDay(b.expiryDate) || '9999-12-31';
      if (expA !== expB) return expA.localeCompare(expB);
    }
    const recA = new Date(a.receivedAt || 0).getTime();
    const recB = new Date(b.receivedAt || 0).getTime();
    if (recA !== recB) return recA - recB;
    return String(a._id).localeCompare(String(b._id));
  });
}

export function allocateLotsForDeduction(lots, requiredMilli, trackBatchExpiry = false) {
  let remaining = requiredMilli;
  const sorted = sortLotsForDeduction(lots, trackBatchExpiry);
  const picked = [];
  for (const lot of sorted) {
    if (remaining <= 0) break;
    const avail = Number.isSafeInteger(lot.quantityOnHandMilli) ? lot.quantityOnHandMilli : toMilliUnits(lot.quantityOnHand || 0);
    if (avail <= 0) continue;
    const take = Math.min(avail, remaining);
    picked.push({
      lot,
      lotId: lot._id,
      batchNumber: lot.batchNumber || '',
      expiryDate: toIsoDay(lot.expiryDate),
      unitCostPaise: Number(lot.unitCostPaise || 0),
      qtyMilli: take,
    });
    remaining -= take;
  }
  if (remaining > 0) {
    const totalAvail = sorted.reduce(
      (s, l) => s + (Number.isSafeInteger(l.quantityOnHandMilli) ? l.quantityOnHandMilli : toMilliUnits(l.quantityOnHand || 0)),
      0,
    );
    throw new HttpError(
      409,
      `Insufficient sellable stock (needed ${fromMilliUnits(requiredMilli)}, available ${fromMilliUnits(totalAvail)})`,
      { neededQty: fromMilliUnits(requiredMilli), availableQty: fromMilliUnits(totalAvail) },
      'INSUFFICIENT_STOCK',
    );
  }
  return picked;
}

export function validateAdjustmentInput(body, userRole, productMap, todayIso = indiaToday()) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new HttpError(400, 'Invalid adjustment payload');
  }
  const idempotencyKey = normalizeIdempotencyKey(body.idempotencyKey, 'adjustment');
  const storeId = String(body.storeId || '');
  if (!validId(storeId)) throw new HttpError(400, 'Select a valid store');

  const mode = String(body.mode || '');
  if (!ADJUSTMENT_MODES.includes(mode)) throw new HttpError(400, 'Select adjustment mode (cycle_count or manual_delta)');

  const reasonCode = String(body.reasonCode || '');
  if (!ADJUSTMENT_REASONS.includes(reasonCode)) {
    throw new HttpError(400, 'Select a valid adjustment reason code');
  }
  const notes = typeof body.notes === 'string' ? body.notes.trim().slice(0, 500) : '';

  if (!Array.isArray(body.lines) || body.lines.length < 1 || body.lines.length > MAX_INVENTORY_LINES) {
    throw new HttpError(400, `Add between 1 and ${MAX_INVENTORY_LINES} adjustment lines`);
  }

  const lines = [];
  const seenKeys = new Set();
  for (let idx = 0; idx < body.lines.length; idx++) {
    const raw = body.lines[idx] || {};
    const productId = String(raw.productId || '');
    if (!validId(productId)) throw new HttpError(400, `Line ${idx + 1}: select a valid product`);
    const product = productMap.get(productId);
    if (!product || product.active === false) {
      throw new HttpError(409, `Line ${idx + 1}: product is inactive or unavailable`);
    }

    const targetLotId = raw.targetLotId ? String(raw.targetLotId) : null;
    if (targetLotId && !validId(targetLotId)) throw new HttpError(400, `Line ${idx + 1}: invalid targetLotId`);

    const dedupeKey = `${productId}:${targetLotId || 'all'}:${String(raw.batchNumber || '').trim()}`;
    if (seenKeys.has(dedupeKey) && !targetLotId) {
      throw new HttpError(400, `Duplicate product ${product.sku} in adjustment lines`);
    }
    seenKeys.add(dedupeKey);

    let physicalQty = null;
    let physicalQtyMilli = null;
    let deltaQty = null;
    let deltaQtyMilli = null;

    if (mode === 'cycle_count') {
      const parsed = requireMilliQuantity(raw.physicalQty, product.unit, { allowZero: true, label: `Line ${idx + 1} physicalQty` });
      physicalQty = parsed.qty;
      physicalQtyMilli = parsed.qtyMilli;
    } else {
      const num = Number(raw.deltaQty);
      if (!Number.isFinite(num) || num === 0) {
        throw new HttpError(400, `Line ${idx + 1}: deltaQty must be non-zero`);
      }
      const absParsed = requireMilliQuantity(Math.abs(num), product.unit, { allowZero: false, label: `Line ${idx + 1} deltaQty` });
      deltaQtyMilli = num < 0 ? -absParsed.qtyMilli : absParsed.qtyMilli;
      deltaQty = fromMilliUnits(deltaQtyMilli);
    }

    const batchNumber = typeof raw.batchNumber === 'string' ? raw.batchNumber.trim().slice(0, 64) : '';
    let expiryDate = null;
    if (raw.expiryDate !== undefined && raw.expiryDate !== null && raw.expiryDate !== '') {
      if (!isIsoDate(raw.expiryDate)) throw new HttpError(400, `Line ${idx + 1}: valid YYYY-MM-DD expiryDate required`);
      expiryDate = raw.expiryDate;
    }

    const mayCreateNewLot = mode === 'cycle_count' || deltaQtyMilli > 0;
    if (mayCreateNewLot && deltaQtyMilli > 0 && product.trackBatchExpiry && !targetLotId) {
      if (!batchNumber) throw new HttpError(400, `Line ${idx + 1}: batchNumber required for tracked product gain`);
      if (!expiryDate || expiryDate < todayIso) {
        throw new HttpError(400, `Line ${idx + 1}: active adjustment gain requires a non-expired expiryDate`);
      }
    }
    if (expiryDate && expiryDate < todayIso && deltaQtyMilli > 0) {
      throw new HttpError(400, `Line ${idx + 1}: cannot adjust expired stock into active shelf balance`);
    }

    let unitCostPaise = Number(product.purchasePricePaise || 0);
    if (canViewPurchasePrice({ role: userRole }) && raw.unitCost !== undefined && raw.unitCost !== '') {
      unitCostPaise = toPaise(raw.unitCost);
      if (unitCostPaise === null || unitCostPaise < 0 || unitCostPaise > MAX_UNIT_COST_PAISE) {
        throw new HttpError(400, `Line ${idx + 1}: invalid unit cost`);
      }
    }

    lines.push({
      lineKey: String(idx),
      productId,
      productName: product.name,
      sku: product.sku,
      unit: product.unit,
      trackBatchExpiry: Boolean(product.trackBatchExpiry),
      targetLotId,
      batchNumber,
      expiryDate,
      physicalQty,
      physicalQtyMilli,
      deltaQty,
      deltaQtyMilli,
      unitCostPaise,
    });
  }

  const payloadHash = sha256Payload({
    storeId,
    mode,
    reasonCode,
    notes,
    lines: lines.map(l => ({
      productId: l.productId,
      targetLotId: l.targetLotId,
      physicalQtyMilli: l.physicalQtyMilli,
      deltaQtyMilli: l.deltaQtyMilli,
      batchNumber: l.batchNumber,
      expiryDate: l.expiryDate,
    })),
  });

  return { idempotencyKey, payloadHash, storeId, mode, reasonCode, notes, lines };
}

export function requiresAdjustmentApproval(lines = [], userRole) {
  if (userRole === 'admin') return { required: false, estimatedCostImpactPaise: totalCostImpact(lines) };
  let totalCostImpactPaise = 0;
  let exceedsQty = false;
  for (const l of lines) {
    const absMilli = Math.abs(l.deltaQtyMilli || 0);
    const impact = roundCostPaiseFromMilli(absMilli, l.unitCostPaise || 0);
    totalCostImpactPaise += impact;
    if (absMilli > ADJUSTMENT_QTY_APPROVAL_MILLI) exceedsQty = true;
  }
  return {
    required: exceedsQty || totalCostImpactPaise > ADJUSTMENT_COST_APPROVAL_PAISE,
    estimatedCostImpactPaise: totalCostImpactPaise,
  };
}

function totalCostImpact(lines = []) {
  return lines.reduce((sum, l) => sum + roundCostPaiseFromMilli(Math.abs(l.deltaQtyMilli || 0), l.unitCostPaise || 0), 0);
}

export function validateTransferCreateInput(body, productMap) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new HttpError(400, 'Invalid transfer payload');
  }
  const createIdempotencyKey = body.idempotencyKey ? normalizeIdempotencyKey(body.idempotencyKey, 'transfer') : null;
  const sourceStoreId = String(body.sourceStoreId || '');
  const destinationStoreId = String(body.destinationStoreId || '');
  if (!validId(sourceStoreId) || !validId(destinationStoreId)) {
    throw new HttpError(400, 'Select valid source and destination stores');
  }
  if (sourceStoreId === destinationStoreId) {
    throw new HttpError(400, 'Source and destination stores must be different');
  }
  const notes = typeof body.notes === 'string' ? body.notes.trim().slice(0, 500) : '';
  if (!Array.isArray(body.items) || body.items.length < 1 || body.items.length > MAX_INVENTORY_LINES) {
    throw new HttpError(400, `Add between 1 and ${MAX_INVENTORY_LINES} transfer items`);
  }
  const seen = new Set();
  const items = [];
  for (let i = 0; i < body.items.length; i++) {
    const raw = body.items[i] || {};
    const productId = String(raw.productId || '');
    if (!validId(productId)) throw new HttpError(400, `Item ${i + 1}: invalid product`);
    if (seen.has(productId)) throw new HttpError(400, `Duplicate product in transfer lines`);
    seen.add(productId);
    const product = productMap.get(productId);
    if (!product || product.active === false) {
      throw new HttpError(409, `Item ${i + 1}: product is inactive or unavailable`);
    }
    const { qty, qtyMilli } = requireMilliQuantity(raw.requestedQty, product.unit, { allowZero: false, label: `Item ${i + 1} requestedQty` });
    items.push({
      lineKey: String(i),
      productId,
      productName: product.name,
      sku: product.sku,
      unit: product.unit,
      trackBatchExpiry: Boolean(product.trackBatchExpiry),
      requestedQty: qty,
      requestedQtyMilli: qtyMilli,
    });
  }
  const createPayloadHash = sha256Payload({
    sourceStoreId,
    destinationStoreId,
    notes,
    items: items.map(it => ({ productId: it.productId, requestedQtyMilli: it.requestedQtyMilli })),
  });
  return { createIdempotencyKey, createPayloadHash, sourceStoreId, destinationStoreId, notes, items };
}

/**
 * Validates and deterministically allocates TransferReceipt quantities across remaining dispatched source lots.
 */
export function buildTransferReceiptAllocations(transfer, body, todayIso = indiaToday()) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new HttpError(400, 'Invalid transfer receipt payload');
  }
  const idempotencyKey = normalizeIdempotencyKey(body.idempotencyKey, 'transfer-receipt');
  const receivedDate = body.receivedDate && isIsoDate(body.receivedDate) ? body.receivedDate : todayIso;
  if (receivedDate > todayIso) throw new HttpError(400, 'Receipt date cannot be in the future');
  const notes = typeof body.notes === 'string' ? body.notes.trim().slice(0, 500) : '';

  if (!Array.isArray(body.items) || body.items.length < 1) {
    throw new HttpError(400, 'Submit at least one transfer receipt item');
  }

  const itemMap = new Map(transfer.items.map(it => [String(it.lineKey), it]));
  const parsedItems = [];
  let hasAnyQuantity = false;
  const seenLines = new Set();

  for (const raw of body.items) {
    const lineKey = String(raw?.lineKey ?? '');
    if (!itemMap.has(lineKey)) throw new HttpError(400, `Unknown transfer lineKey ${lineKey}`);
    if (seenLines.has(lineKey)) throw new HttpError(400, `Duplicate lineKey ${lineKey} in receipt`);
    seenLines.add(lineKey);

    const tItem = itemMap.get(lineKey);
    const good = requireMilliQuantity(raw.receivedQty ?? 0, tItem.unit, { allowZero: true, label: `${tItem.sku} receivedQty` });
    const damaged = requireMilliQuantity(raw.damagedQty ?? 0, tItem.unit, { allowZero: true, label: `${tItem.sku} damagedQty` });
    const shortage = requireMilliQuantity(raw.shortageQty ?? 0, tItem.unit, { allowZero: true, label: `${tItem.sku} shortageQty` });

    const totalNewMilli = good.qtyMilli + damaged.qtyMilli + shortage.qtyMilli;
    if (totalNewMilli === 0) continue;
    hasAnyQuantity = true;

    const alreadyAccountedMilli =
      (tItem.cumulativeReceivedQtyMilli || 0) +
      (tItem.cumulativeDamagedQtyMilli || 0) +
      (tItem.cumulativeShortageQtyMilli || 0);
    const remainingLineMilli = (tItem.dispatchedQtyMilli || 0) - alreadyAccountedMilli;
    if (totalNewMilli > remainingLineMilli) {
      throw new HttpError(
        409,
        `${tItem.sku}: receipt total (${fromMilliUnits(totalNewMilli)}) exceeds remaining in-transit quantity (${fromMilliUnits(remainingLineMilli)})`,
        null,
        'TRANSFER_OVER_RECEIPT',
      );
    }

    // Allocate good, damaged, and shortage deterministically across sourceLots that still have remaining qty
    const lotStates = tItem.dispatchedLots.map(dl => {
      const accounted = (dl.receivedGoodMilli || 0) + (dl.receivedDamagedMilli || 0) + (dl.shortageMilli || 0);
      return { dl, remainingMilli: Math.max(0, dl.qtyMilli - accounted) };
    });

    const allocByLot = new Map();
    const ensureAlloc = state => {
      if (!allocByLot.has(state.dl.lotAllocKey)) {
        allocByLot.set(state.dl.lotAllocKey, {
          allocKey: `${lineKey}:${state.dl.lotAllocKey}`,
          lotAllocKey: state.dl.lotAllocKey,
          sourceLotId: state.dl.sourceLotId,
          batchNumber: state.dl.batchNumber || '',
          expiryDate: state.dl.expiryDate || null,
          unitCostPaise: Number(state.dl.unitCostPaise || 0),
          goodQtyMilli: 0,
          damagedQtyMilli: 0,
          shortageMilli: 0,
        });
      }
      return allocByLot.get(state.dl.lotAllocKey);
    };

    if (Array.isArray(raw.lotAllocations) && raw.lotAllocations.length > 0) {
      const lotStateByKey = new Map(lotStates.map(s => [String(s.dl.lotAllocKey), s]));
      for (const custom of raw.lotAllocations) {
        const key = String(custom?.lotAllocKey || '');
        const st = lotStateByKey.get(key);
        if (!st) throw new HttpError(400, `${tItem.sku}: unknown dispatched source lot allocation ${key}`);
        const cg = requireMilliQuantity(custom.goodQty ?? 0, tItem.unit, { allowZero: true, label: 'lot goodQty' }).qtyMilli;
        const cd = requireMilliQuantity(custom.damagedQty ?? 0, tItem.unit, { allowZero: true, label: 'lot damagedQty' }).qtyMilli;
        const cs = requireMilliQuantity(custom.shortageQty ?? 0, tItem.unit, { allowZero: true, label: 'lot shortageQty' }).qtyMilli;
        if (cg + cd + cs > st.remainingMilli) {
          throw new HttpError(409, `${tItem.sku}: allocation for batch ${st.dl.batchNumber || key} exceeds remaining lot balance`, null, 'LOT_ALLOCATION_EXCEEDED');
        }
        st.remainingMilli -= (cg + cd + cs);
        const rec = ensureAlloc(st);
        rec.goodQtyMilli += cg;
        rec.damagedQtyMilli += cd;
        rec.shortageMilli += cs;
      }
      let sumG = 0; let sumD = 0; let sumS = 0;
      for (const a of allocByLot.values()) {
        sumG += a.goodQtyMilli;
        sumD += a.damagedQtyMilli;
        sumS += a.shortageMilli;
      }
      if (sumG !== good.qtyMilli || sumD !== damaged.qtyMilli || sumS !== shortage.qtyMilli) {
        throw new HttpError(400, `${tItem.sku}: lotAllocations totals must match line receivedQty, damagedQty, and shortageQty`);
      }
    } else {
      const distributeBucket = (bucketField, targetMilli) => {
        let left = targetMilli;
        for (const st of lotStates) {
          if (left <= 0) break;
          if (st.remainingMilli <= 0) continue;
          const take = Math.min(st.remainingMilli, left);
          st.remainingMilli -= take;
          left -= take;
          ensureAlloc(st)[bucketField] += take;
        }
        if (left > 0) {
          throw new HttpError(409, `${tItem.sku}: insufficient source-lot breakdown remaining`, null, 'LOT_ALLOCATION_EXCEEDED');
        }
      };
      distributeBucket('goodQtyMilli', good.qtyMilli);
      distributeBucket('damagedQtyMilli', damaged.qtyMilli);
      distributeBucket('shortageMilli', shortage.qtyMilli);
    }

    const allocations = [...allocByLot.values()]
      .filter(a => a.goodQtyMilli + a.damagedQtyMilli + a.shortageMilli > 0)
      .map(a => ({
        ...a,
        activeSourceLineKey: a.goodQtyMilli > 0 ? `${a.allocKey}:good` : null,
        quarantinedSourceLineKey: a.damagedQtyMilli > 0 ? `${a.allocKey}:dmg` : null,
      }));

    parsedItems.push({
      lineKey,
      productId: tItem.productId,
      productName: tItem.productName,
      sku: tItem.sku,
      unit: tItem.unit,
      receivedQty: good.qty,
      receivedQtyMilli: good.qtyMilli,
      damagedQty: damaged.qty,
      damagedQtyMilli: damaged.qtyMilli,
      shortageQty: shortage.qty,
      shortageQtyMilli: shortage.qtyMilli,
      notes: typeof raw.notes === 'string' ? raw.notes.trim().slice(0, 300) : '',
      lotAllocations: allocations,
    });
  }

  if (!hasAnyQuantity) {
    throw new HttpError(400, 'Enter at least one non-zero received, damaged, or shortage quantity');
  }

  const payloadHash = sha256Payload({
    transferId: String(transfer._id),
    receivedDate,
    notes,
    items: parsedItems.map(it => ({
      lineKey: it.lineKey,
      receivedQtyMilli: it.receivedQtyMilli,
      damagedQtyMilli: it.damagedQtyMilli,
      shortageQtyMilli: it.shortageQtyMilli,
      lotAllocations: it.lotAllocations.map(a => ({
        lotAllocKey: a.lotAllocKey,
        goodQtyMilli: a.goodQtyMilli,
        damagedQtyMilli: a.damagedQtyMilli,
        shortageMilli: a.shortageMilli,
      })),
    })),
  });

  return { idempotencyKey, payloadHash, receivedDate, notes, items: parsedItems };
}

export function validateWastageInput(body, lotsById, productMap, userRole) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new HttpError(400, 'Invalid wastage payload');
  }
  const idempotencyKey = normalizeIdempotencyKey(body.idempotencyKey, 'wastage');
  const storeId = String(body.storeId || '');
  if (!validId(storeId)) throw new HttpError(400, 'Select a valid store');
  const reason = String(body.reason || '');
  if (!WASTAGE_REASONS.includes(reason)) throw new HttpError(400, 'Select a valid wastage reason');
  const notes = typeof body.notes === 'string' ? body.notes.trim().slice(0, 500) : '';
  if (!Array.isArray(body.lines) || body.lines.length < 1 || body.lines.length > MAX_INVENTORY_LINES) {
    throw new HttpError(400, `Add between 1 and ${MAX_INVENTORY_LINES} wastage lines`);
  }

  const seenLots = new Set();
  const lines = [];
  let totalCostPaise = 0;

  for (let i = 0; i < body.lines.length; i++) {
    const raw = body.lines[i] || {};
    const lotId = String(raw.lotId || '');
    if (!validId(lotId)) throw new HttpError(400, `Line ${i + 1}: select a valid inventory lot`);
    if (seenLots.has(lotId)) throw new HttpError(400, `Duplicate lot in wastage lines`);
    seenLots.add(lotId);

    const lot = lotsById.get(lotId);
    if (!lot || String(lot.storeId) !== storeId) {
      throw new HttpError(404, `Line ${i + 1}: inventory lot not found in this store`);
    }
    if (!['active', 'quarantined'].includes(lot.status)) {
      throw new HttpError(409, `Line ${i + 1}: only active or quarantined lots can be written off`);
    }
    const product = productMap.get(String(lot.productId));
    if (!product) throw new HttpError(404, `Line ${i + 1}: product not found`);

    const { qty, qtyMilli } = requireMilliQuantity(raw.quantity, lot.unit, { allowZero: false, label: `Line ${i + 1} wastage quantity` });
    const availMilli = Number.isSafeInteger(lot.quantityOnHandMilli) ? lot.quantityOnHandMilli : toMilliUnits(lot.quantityOnHand || 0);
    if (qtyMilli > availMilli) {
      throw new HttpError(409, `${product.sku}: wastage exceeds lot on-hand balance (${fromMilliUnits(availMilli)})`, null, 'INSUFFICIENT_STOCK');
    }

    const lineCostPaise = roundCostPaiseFromMilli(qtyMilli, Number(lot.unitCostPaise || 0));
    totalCostPaise += lineCostPaise;

    lines.push({
      lineKey: String(i),
      lotId: lot._id,
      productId: lot.productId,
      productName: product.name,
      sku: product.sku,
      unit: lot.unit,
      sourceBucket: lot.status === 'quarantined' ? 'quarantined' : 'sellable',
      batchNumber: lot.batchNumber || '',
      expiryDate: toIsoDay(lot.expiryDate),
      qtyMilli,
      quantity: qty,
      unitCostPaise: Number(lot.unitCostPaise || 0),
      lineCostPaise,
    });
  }

  const approvalRequired =
    userRole === 'employee' ||
    (userRole !== 'admin' && totalCostPaise > WASTAGE_COST_APPROVAL_PAISE);

  const payloadHash = sha256Payload({
    storeId,
    reason,
    notes,
    lines: lines.map(l => ({ lotId: String(l.lotId), qtyMilli: l.qtyMilli })),
  });

  return { idempotencyKey, payloadHash, storeId, reason, notes, lines, totalCostPaise, approvalRequired };
}

export function validateQuarantineInput(body, lot) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new HttpError(400, 'Invalid quarantine payload');
  }
  const idempotencyKey = normalizeIdempotencyKey(body.idempotencyKey, 'quarantine');
  const reason = String(body.reason || 'quality_hold');
  if (!QUARANTINE_REASONS.includes(reason)) {
    throw new HttpError(400, 'Select a valid quarantine reason');
  }
  const notes = typeof body.notes === 'string' ? body.notes.trim().slice(0, 300) : '';
  const availMilli = Number.isSafeInteger(lot.quantityOnHandMilli) ? lot.quantityOnHandMilli : toMilliUnits(lot.quantityOnHand || 0);
  if (availMilli <= 0 || lot.status !== 'active') {
    throw new HttpError(409, 'Only active lots with positive stock can be quarantined');
  }

  let quantityMilli = availMilli;
  if (body.quantity !== undefined && body.quantity !== null && body.quantity !== '') {
    quantityMilli = requireMilliQuantity(body.quantity, lot.unit, { allowZero: false, label: 'Quarantine quantity' }).qtyMilli;
    if (quantityMilli > availMilli) {
      throw new HttpError(409, `Quarantine quantity exceeds available lot balance (${fromMilliUnits(availMilli)})`, null, 'INSUFFICIENT_STOCK');
    }
  }
  const action = quantityMilli === availMilli ? 'quarantine_full' : 'quarantine_split';
  const payloadHash = sha256Payload({ action, lotId: String(lot._id), quantityMilli, reason, notes });
  return { idempotencyKey, payloadHash, action, quantityMilli, reason, notes };
}

/**
 * Computes unit-safe inventory summary totals (never adds incompatible units across rows).
 */
export function buildUnitSafeSummary(lots = [], todayIso = indiaToday(), windowDays = DEFAULT_EXPIRY_WINDOW_DAYS) {
  const unitMap = new Map();
  const activeSkus = new Set();
  const storeMap = new Map();
  let expiringSoonLotCount = 0;
  let expiredLotCount = 0;
  let quarantinedLotCount = 0;
  let sellableValuationPaise = 0;
  let quarantinedValuationPaise = 0;
  let expiredValuationPaise = 0;

  const ensureUnit = unit => {
    if (!unitMap.has(unit)) {
      unitMap.set(unit, {
        unit,
        sellableMilli: 0,
        expiredMilli: 0,
        quarantinedMilli: 0,
      });
    }
    return unitMap.get(unit);
  };

  for (const lot of lots) {
    if (!['active', 'quarantined'].includes(lot.status)) continue;
    const qtyMilli = Number.isSafeInteger(lot.quantityOnHandMilli) ? lot.quantityOnHandMilli : toMilliUnits(lot.quantityOnHand || 0);
    if (qtyMilli <= 0) continue;

    const unitBucket = ensureUnit(lot.unit);
    const valPaise = roundCostPaiseFromMilli(qtyMilli, Number(lot.unitCostPaise || 0));
    const storeId = String(lot.storeId);
    if (!storeMap.has(storeId)) {
      storeMap.set(storeId, {
        storeId,
        skuSet: new Set(),
        valuationPaise: 0,
        expiringSoonLotCount: 0,
        expiredLotCount: 0,
        quarantinedLotCount: 0,
        byUnit: new Map(),
      });
    }
    const storeAgg = storeMap.get(storeId);
    if (!storeAgg.byUnit.has(lot.unit)) {
      storeAgg.byUnit.set(lot.unit, { unit: lot.unit, sellableMilli: 0, expiredMilli: 0, quarantinedMilli: 0 });
    }
    const storeUnit = storeAgg.byUnit.get(lot.unit);

    if (lot.status === 'quarantined') {
      quarantinedLotCount += 1;
      storeAgg.quarantinedLotCount += 1;
      unitBucket.quarantinedMilli += qtyMilli;
      storeUnit.quarantinedMilli += qtyMilli;
      quarantinedValuationPaise += valPaise;
      continue;
    }

    const expiryClass = classifyLotExpiry(lot, todayIso, windowDays);
    if (expiryClass === 'expired') {
      expiredLotCount += 1;
      storeAgg.expiredLotCount += 1;
      unitBucket.expiredMilli += qtyMilli;
      storeUnit.expiredMilli += qtyMilli;
      expiredValuationPaise += valPaise;
      continue;
    }

    if (expiryClass === 'expiring_soon') {
      expiringSoonLotCount += 1;
      storeAgg.expiringSoonLotCount += 1;
    }

    activeSkus.add(String(lot.productId));
    storeAgg.skuSet.add(String(lot.productId));
    unitBucket.sellableMilli += qtyMilli;
    storeUnit.sellableMilli += qtyMilli;
    sellableValuationPaise += valPaise;
    storeAgg.valuationPaise += valPaise;
  }

  const formatUnitList = map => [...map.values()]
    .sort((a, b) => a.unit.localeCompare(b.unit))
    .map(u => ({
      unit: u.unit,
      sellableQty: fromMilliUnits(u.sellableMilli),
      expiredQty: fromMilliUnits(u.expiredMilli),
      quarantinedQty: fromMilliUnits(u.quarantinedMilli),
    }));

  return {
    totalActiveSkus: activeSkus.size,
    expiringSoonLotCount,
    expiredLotCount,
    quarantinedLotCount,
    totalsByUnit: formatUnitList(unitMap),
    valuationPaise: sellableValuationPaise,
    quarantinedValuationPaise,
    expiredValuationPaise,
    storeMap,
    formatUnitList,
  };
}

export function roundSuggestedOrderQty(rawDeficitMilli, unit) {
  if (rawDeficitMilli <= 0) return 0;
  if (DECIMAL_UNITS.has(unit)) {
    return fromMilliUnits(rawDeficitMilli);
  }
  return Math.ceil(rawDeficitMilli / 1000);
}
