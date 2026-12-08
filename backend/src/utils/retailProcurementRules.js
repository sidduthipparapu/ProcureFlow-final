import { createHash } from 'node:crypto';
import { HttpError } from './HttpError.js';
import { toPaise } from './budgetMath.js';
import {
  validId,
  validateQuantity,
  validateTaxPercent,
  canViewPurchasePrice,
  hasStoreAccess,
} from './retailMasterRules.js';

export const MAX_PO_LINES = 100;
export const MAX_LINE_QTY = 100000;
export const MAX_UNIT_COST_PAISE = 1000000000; // INR 1,00,00,000 per unit
export const MAX_TOTAL_PAISE = 999999999999; // INR 9,99,99,99,999.99
export const DEFAULT_STORE_MANAGER_LIMIT_PAISE = 5000000; // INR 50,000

export const toMilliUnits = qty => Math.round(Number(qty) * 1000);
export const fromMilliUnits = milli => Math.round(milli) / 1000;

export function indiaToday(now = new Date()) {
  return new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
}

export function isIsoDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = Date.parse(`${value}T00:00:00.000Z`);
  return Number.isFinite(parsed) && new Date(parsed).toISOString().slice(0, 10) === value;
}

export function lineRemainingMilli(line) {
  const ordered = toMilliUnits(line.orderedQty || 0);
  const processed =
    toMilliUnits(line.acceptedQty || 0) +
    toMilliUnits(line.damagedQty || 0) +
    toMilliUnits(line.rejectedQty || 0);
  return Math.max(0, ordered - processed);
}

export function computeLineAmounts(orderedQty, unitCostPaise, taxRateBps = 0) {
  const milliQty = toMilliUnits(orderedQty);
  if (!Number.isSafeInteger(milliQty) || milliQty <= 0 || milliQty > MAX_LINE_QTY * 1000) {
    throw new HttpError(400, `Line quantity must be greater than 0 and at most ${MAX_LINE_QTY}`);
  }
  if (!Number.isSafeInteger(unitCostPaise) || unitCostPaise < 0 || unitCostPaise > MAX_UNIT_COST_PAISE) {
    throw new HttpError(400, 'Unit cost exceeds allowed limit');
  }
  if (!Number.isInteger(taxRateBps) || taxRateBps < 0 || taxRateBps > 10000) {
    throw new HttpError(400, 'Tax rate must be between 0% and 100%');
  }

  // Exact BigInt half-up rounding to integer paise:
  // lineSubtotal = round(milliQty * unitCostPaise / 1000)
  // lineTax = round(lineSubtotal * taxRateBps / 10000)
  const subtotalBig = (BigInt(milliQty) * BigInt(unitCostPaise) + 500n) / 1000n;
  const taxBig = (subtotalBig * BigInt(taxRateBps) + 5000n) / 10000n;
  const totalBig = subtotalBig + taxBig;

  if (totalBig > BigInt(MAX_TOTAL_PAISE)) {
    throw new HttpError(400, 'Line total exceeds maximum supported monetary amount');
  }

  const lineSubtotalPaise = Number(subtotalBig);
  const lineTaxPaise = Number(taxBig);
  const lineTotalPaise = Number(totalBig);
  return { lineSubtotalPaise, lineTaxPaise, lineTotalPaise };
}

export function computePoTotals(items) {
  let subtotalPaise = 0;
  let taxTotalPaise = 0;
  for (const item of items) {
    subtotalPaise += item.lineSubtotalPaise;
    taxTotalPaise += item.lineTaxPaise;
  }
  const grandTotalPaise = subtotalPaise + taxTotalPaise;
  if (!Number.isSafeInteger(grandTotalPaise) || grandTotalPaise > MAX_TOTAL_PAISE) {
    throw new HttpError(400, 'Purchase order total exceeds maximum supported amount');
  }
  return { subtotalPaise, taxTotalPaise, grandTotalPaise };
}

export function storeManagerLimitPaise(orgDoc) {
  const limit = orgDoc?.retailApprovalRules?.storeManagerLimitPaise;
  return Number.isSafeInteger(limit) && limit >= 0 ? limit : DEFAULT_STORE_MANAGER_LIMIT_PAISE;
}

export function approvalRequiredRoleForTotal(grandTotalPaise, orgDoc) {
  return grandTotalPaise > storeManagerLimitPaise(orgDoc) ? 'admin' : 'manager';
}

export function normalizePoInput(body, store, vendor, productMap, now = new Date()) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new HttpError(400, 'Invalid purchase order payload');
  }
  if (!store || store.active === false) throw new HttpError(409, 'Select an active destination store');
  if (!vendor || vendor.active === false) throw new HttpError(409, 'Select an active supplier');

  if (!Array.isArray(body.items) || body.items.length < 1 || body.items.length > MAX_PO_LINES) {
    throw new HttpError(400, `Add between 1 and ${MAX_PO_LINES} line items`);
  }

  let expectedDeliveryDate = null;
  if (body.expectedDeliveryDate !== undefined && body.expectedDeliveryDate !== null && body.expectedDeliveryDate !== '') {
    if (!isIsoDate(body.expectedDeliveryDate)) throw new HttpError(400, 'Enter a valid expected delivery date (YYYY-MM-DD)');
    if (body.expectedDeliveryDate < indiaToday(now)) throw new HttpError(400, 'Expected delivery date cannot be in the past');
    expectedDeliveryDate = new Date(`${body.expectedDeliveryDate}T00:00:00.000Z`);
  }

  const notes = typeof body.notes === 'string' ? body.notes.trim().slice(0, 500) : '';
  const seenProducts = new Set();
  const normalizedItems = [];

  for (const raw of body.items) {
    if (!raw || typeof raw !== 'object') throw new HttpError(400, 'Invalid PO line item');
    const productId = String(raw.productId || '');
    if (!validId(productId)) throw new HttpError(400, 'Select a valid product for each line');
    if (seenProducts.has(productId)) throw new HttpError(400, 'Combine duplicate products into a single PO line');
    seenProducts.add(productId);

    const product = productMap.get(productId);
    if (!product) throw new HttpError(404, 'Selected product was not found in this organization');
    if (product.active === false) throw new HttpError(409, `Product ${product.name} (${product.sku}) is inactive`);

    const orderedQty = validateQuantity(raw.orderedQty, product.unit, {
      allowZero: false,
      label: 'ordered quantity',
      max: MAX_LINE_QTY,
    });

    const unitCostPaise = raw.unitCost !== undefined && raw.unitCost !== '' && raw.unitCost !== null
      ? toPaise(raw.unitCost)
      : product.purchasePricePaise;
    const taxRateBps = raw.taxPercent !== undefined && raw.taxPercent !== '' && raw.taxPercent !== null
      ? validateTaxPercent(raw.taxPercent)
      : (product.taxRateBps ?? 0);

    const amounts = computeLineAmounts(orderedQty, unitCostPaise, taxRateBps);
    normalizedItems.push({
      productId: product._id,
      productName: product.name,
      sku: product.sku,
      unit: product.unit,
      trackBatchExpiry: Boolean(product.trackBatchExpiry),
      orderedQty,
      unitCostPaise,
      taxRateBps,
      ...amounts,
      acceptedQty: 0,
      damagedQty: 0,
      rejectedQty: 0,
    });
  }

  return {
    storeId: store._id,
    storeName: store.name,
    storeCode: store.code,
    vendorId: vendor._id,
    vendorName: vendor.name,
    expectedDeliveryDate,
    notes,
    items: normalizedItems,
    ...computePoTotals(normalizedItems),
  };
}

export function assertCanDecidePo(po, user, action, note) {
  if (po.status !== 'pending_approval') throw new HttpError(409, 'Purchase order is not awaiting approval');
  if (!['approve', 'reject'].includes(action)) throw new HttpError(400, 'Invalid decision action');
  if (action === 'reject' && !String(note || '').trim()) throw new HttpError(400, 'Enter a rejection reason');

  if (String(po.createdBy) === String(user._id) || (po.submittedBy && String(po.submittedBy) === String(user._id))) {
    throw new HttpError(403, 'Maker-checker policy prevents approving or rejecting a purchase order you created or submitted');
  }

  if (user.role === 'admin') return;
  if (user.role === 'manager' && po.approvalRequiredRole === 'manager' && hasStoreAccess(user, po.storeId)) return;

  throw new HttpError(
    403,
    po.approvalRequiredRole === 'admin'
      ? 'This purchase order exceeds the store manager threshold and requires Retail Administrator approval'
      : 'You are not authorized to approve purchase orders for this store',
  );
}

function parseTrackedBatches({ rawBatches, productName, unit, acceptedQty, acceptedMilli, receivedDate, today }) {
  if (!Array.isArray(rawBatches) || !rawBatches.length) {
    throw new HttpError(400, `${productName} requires batch number and expiry date for accepted goods`);
  }
  const batches = [];
  let batchSumMilli = 0;
  for (const rawBatch of rawBatches) {
    if (!rawBatch || typeof rawBatch !== 'object') throw new HttpError(400, 'Invalid batch entry');
    const batchNumber = typeof rawBatch.batchNumber === 'string' ? rawBatch.batchNumber.trim() : '';
    if (!batchNumber || batchNumber.length > 64) {
      throw new HttpError(400, `${productName}: enter a valid batch number (1–64 characters)`);
    }
    const batchQty = validateQuantity(rawBatch.acceptedQty, unit, { allowZero: false, label: 'batch quantity', max: MAX_LINE_QTY });
    const expiryDate = rawBatch.expiryDate;
    if (!isIsoDate(expiryDate)) throw new HttpError(400, `${productName} (${batchNumber}): valid expiry date is required`);
    if (expiryDate < receivedDate) {
      throw new HttpError(400, `${productName} (${batchNumber}): expired goods cannot be accepted into sellable inventory`);
    }
    const mfgDate = typeof rawBatch.mfgDate === 'string' ? rawBatch.mfgDate.trim() : '';
    if (mfgDate) {
      if (!isIsoDate(mfgDate)) throw new HttpError(400, `${productName} (${batchNumber}): invalid manufacturing date`);
      if (mfgDate > today) throw new HttpError(400, `${productName} (${batchNumber}): manufacturing date cannot be in the future`);
      if (expiryDate < mfgDate) {
        throw new HttpError(400, `${productName} (${batchNumber}): expiry date must be on or after manufacturing date`);
      }
    }
    batchSumMilli += toMilliUnits(batchQty);
    batches.push({
      batchNumber,
      mfgDate,
      expiryDate,
      acceptedQty: batchQty,
      lotId: null,
      lotUpserted: false,
      movementRecorded: false,
    });
  }
  if (batchSumMilli !== acceptedMilli) {
    throw new HttpError(
      400,
      `${productName}: batch accepted quantities (${fromMilliUnits(batchSumMilli)}) must equal line accepted quantity (${acceptedQty})`,
    );
  }
  return batches;
}

export function computeGrnPayloadHash(normalized) {
  const canonical = JSON.stringify({
    purchaseOrderId: String(normalized.purchaseOrderId),
    receivedDate: normalized.receivedDate,
    deliveryReference: normalized.deliveryReference,
    notes: normalized.notes,
    items: [...normalized.items]
      .sort((a, b) => String(a.poLineId).localeCompare(String(b.poLineId)))
      .map(line => ({
        poLineId: String(line.poLineId),
        acceptedQty: line.acceptedQty,
        damagedQty: line.damagedQty,
        rejectedQty: line.rejectedQty,
        discrepancyNote: line.discrepancyNote,
        batches: line.batches.map(b => ({
          batchNumber: b.batchNumber,
          mfgDate: b.mfgDate,
          expiryDate: b.expiryDate,
          acceptedQty: b.acceptedQty,
        })),
      })),
  });
  return createHash('sha256').update(canonical).digest('hex');
}

export function validateGrnInput(po, body, now = new Date(), { resuming = false } = {}) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new HttpError(400, 'Invalid goods receipt payload');
  }
  if (!resuming && !['ordered', 'partially_received'].includes(po.status)) {
    throw new HttpError(409, 'Only ordered or partially received purchase orders can receive goods');
  }

  const idempotencyKey = typeof body.idempotencyKey === 'string' ? body.idempotencyKey.trim() : '';
  if (!idempotencyKey || idempotencyKey.length > 120 || !/^[A-Za-z0-9._:-]+$/.test(idempotencyKey)) {
    throw new HttpError(400, 'Valid idempotencyKey is required');
  }

  const today = indiaToday(now);
  const receivedDate = body.receivedDate;
  if (!isIsoDate(receivedDate)) throw new HttpError(400, 'Enter a valid received date (YYYY-MM-DD)');
  if (receivedDate > today) throw new HttpError(400, 'Received date cannot be in the future');

  const deliveryReference = typeof body.deliveryReference === 'string' ? body.deliveryReference.trim().slice(0, 80) : '';
  const notes = typeof body.notes === 'string' ? body.notes.trim().slice(0, 500) : '';

  if (!Array.isArray(body.items) || !body.items.length) {
    throw new HttpError(400, 'Provide at least one received line item');
  }

  const poLineMap = new Map((po.items || []).map(l => [String(l._id), l]));
  const seenLines = new Set();
  const normalizedItems = [];
  let totalReceivedMilli = 0;

  for (const raw of body.items) {
    if (!raw || typeof raw !== 'object') throw new HttpError(400, 'Invalid GRN line item');
    const poLineId = String(raw.poLineId || '');
    if (!validId(poLineId)) throw new HttpError(400, 'Invalid PO line reference');
    if (seenLines.has(poLineId)) throw new HttpError(400, 'Duplicate PO line in goods receipt');
    seenLines.add(poLineId);

    const poLine = poLineMap.get(poLineId);
    if (!poLine) throw new HttpError(404, 'PO line item not found on this purchase order');

    const acceptedQty = validateQuantity(raw.acceptedQty ?? 0, poLine.unit, { allowZero: true, label: 'accepted quantity', max: MAX_LINE_QTY });
    const damagedQty = validateQuantity(raw.damagedQty ?? 0, poLine.unit, { allowZero: true, label: 'damaged quantity', max: MAX_LINE_QTY });
    const rejectedQty = validateQuantity(raw.rejectedQty ?? 0, poLine.unit, { allowZero: true, label: 'rejected quantity', max: MAX_LINE_QTY });

    const acceptedMilli = toMilliUnits(acceptedQty);
    const damagedMilli = toMilliUnits(damagedQty);
    const rejectedMilli = toMilliUnits(rejectedQty);
    const receivedMilli = acceptedMilli + damagedMilli + rejectedMilli;
    if (receivedMilli <= 0) continue;

    const remainingMilli = lineRemainingMilli(poLine);
    if (!resuming && receivedMilli > remainingMilli) {
      throw new HttpError(
        409,
        `${poLine.productName} (${poLine.sku}): received ${fromMilliUnits(receivedMilli)} ${poLine.unit} exceeds remaining ${fromMilliUnits(remainingMilli)} ${poLine.unit}`,
      );
    }

    const discrepancyNote = typeof raw.discrepancyNote === 'string' ? raw.discrepancyNote.trim().slice(0, 300) : '';
    const batches = [];

    if (acceptedMilli > 0) {
      if (poLine.trackBatchExpiry) {
        batches.push(...parseTrackedBatches({
          rawBatches: raw.batches,
          productName: poLine.productName,
          unit: poLine.unit,
          acceptedQty,
          acceptedMilli,
          receivedDate,
          today,
        }));
      } else {
        batches.push({
          batchNumber: '',
          mfgDate: '',
          expiryDate: '',
          acceptedQty,
          lotId: null,
          lotUpserted: false,
          movementRecorded: false,
        });
      }
    }

    totalReceivedMilli += receivedMilli;
    const previouslyProcessedMilli =
      toMilliUnits(poLine.acceptedQty || 0) +
      toMilliUnits(poLine.damagedQty || 0) +
      toMilliUnits(poLine.rejectedQty || 0);

    normalizedItems.push({
      poLineId: poLine._id,
      productId: poLine.productId,
      productName: poLine.productName,
      sku: poLine.sku,
      unit: poLine.unit,
      trackBatchExpiry: Boolean(poLine.trackBatchExpiry),
      unitCostPaise: poLine.unitCostPaise,
      taxRateBps: poLine.taxRateBps ?? 0,
      orderedQtySnapshot: poLine.orderedQty,
      previouslyProcessedQty: fromMilliUnits(previouslyProcessedMilli),
      receivedQty: fromMilliUnits(receivedMilli),
      acceptedQty,
      damagedQty,
      rejectedQty,
      discrepancyNote,
      batches,
    });
  }

  if (totalReceivedMilli <= 0 || !normalizedItems.length) {
    throw new HttpError(400, 'Enter at least one accepted, damaged, or rejected quantity greater than 0');
  }

  const normalized = {
    purchaseOrderId: po._id,
    receivedDate,
    deliveryReference,
    notes,
    items: normalizedItems,
  };
  return {
    idempotencyKey,
    payloadHash: computeGrnPayloadHash(normalized),
    ...normalized,
  };
}

export function applyGrnToPoItems(poItems, grnItems) {
  const grnMap = new Map(grnItems.map(i => [String(i.poLineId), i]));
  const nextItems = [];
  let allDone = true;

  for (const rawLine of poItems) {
    const line = typeof rawLine.toObject === 'function' ? rawLine.toObject() : { ...rawLine };
    const grnLine = grnMap.get(String(line._id));
    if (grnLine) {
      const nextAccepted = toMilliUnits(line.acceptedQty || 0) + toMilliUnits(grnLine.acceptedQty || 0);
      const nextDamaged = toMilliUnits(line.damagedQty || 0) + toMilliUnits(grnLine.damagedQty || 0);
      const nextRejected = toMilliUnits(line.rejectedQty || 0) + toMilliUnits(grnLine.rejectedQty || 0);
      const orderedMilli = toMilliUnits(line.orderedQty);
      if (nextAccepted + nextDamaged + nextRejected > orderedMilli) {
        throw new HttpError(409, `${line.productName} (${line.sku}): receiving exceeds ordered quantity`);
      }
      line.acceptedQty = fromMilliUnits(nextAccepted);
      line.damagedQty = fromMilliUnits(nextDamaged);
      line.rejectedQty = fromMilliUnits(nextRejected);
    }
    if (lineRemainingMilli(line) > 0) allDone = false;
    nextItems.push(line);
  }

  return {
    items: nextItems,
    status: allDone ? 'received' : 'partially_received',
  };
}

export function poView(po, user) {
  const obj = typeof po.toObject === 'function' ? po.toObject() : po;
  const items = (obj.items || []).map(l => ({
    ...l,
    remainingQty: fromMilliUnits(lineRemainingMilli(l)),
  }));
  const canApprove =
    obj.status === 'pending_approval' &&
    String(obj.createdBy) !== String(user._id) &&
    (!obj.submittedBy || String(obj.submittedBy) !== String(user._id)) &&
    (user.role === 'admin' || (user.role === 'manager' && obj.approvalRequiredRole === 'manager' && hasStoreAccess(user, obj.storeId)));

  return { ...obj, items, canApprove };
}

export function receivablePoView(po, user) {
  const obj = typeof po.toObject === 'function' ? po.toObject() : po;
  const showCost = canViewPurchasePrice(user);
  return {
    _id: obj._id,
    poNumber: obj.poNumber,
    storeId: obj.storeId,
    storeName: obj.storeName,
    storeCode: obj.storeCode,
    vendorId: obj.vendorId,
    vendorName: obj.vendorName,
    status: obj.status,
    expectedDeliveryDate: obj.expectedDeliveryDate,
    items: (obj.items || []).map(l => ({
      _id: l._id,
      productId: l.productId,
      productName: l.productName,
      sku: l.sku,
      unit: l.unit,
      trackBatchExpiry: Boolean(l.trackBatchExpiry),
      orderedQty: l.orderedQty,
      acceptedQty: l.acceptedQty || 0,
      damagedQty: l.damagedQty || 0,
      rejectedQty: l.rejectedQty || 0,
      remainingQty: fromMilliUnits(lineRemainingMilli(l)),
      ...(showCost ? { unitCostPaise: l.unitCostPaise, taxRateBps: l.taxRateBps ?? 0 } : {}),
    })),
  };
}

export function computeQuickReceiptPayloadHash(normalized) {
  const canonical = JSON.stringify({
    receiptType: 'quick_receive',
    storeId: String(normalized.storeId),
    vendorId: String(normalized.vendorId),
    receivedDate: normalized.receivedDate,
    deliveryReference: normalized.deliveryReference,
    notes: normalized.notes,
    items: [...normalized.hashItems]
      .sort((a, b) => String(a.productId).localeCompare(String(b.productId)))
      .map(line => ({
        productId: String(line.productId),
        qtyMilli: line.qtyMilli,
        hasCustomUnitCost: line.hasCustomUnitCost,
        explicitUnitCostPaise: line.explicitUnitCostPaise,
        batches: line.batches.map(b => ({
          batchNumber: b.batchNumber,
          mfgDate: b.mfgDate,
          expiryDate: b.expiryDate,
          acceptedQty: b.acceptedQty,
        })),
      })),
  });
  return createHash('sha256').update(canonical).digest('hex');
}

export function validateQuickReceiptInput(body, store, vendor, productMap, now = new Date(), { resuming = false } = {}) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new HttpError(400, 'Invalid quick receiving payload');
  }
  if (!store || (!resuming && store.active === false)) {
    throw new HttpError(409, 'Select an active store before receiving stock');
  }
  if (!vendor) throw new HttpError(404, 'Supplier not found');
  if (!resuming && vendor.active === false) {
    throw new HttpError(409, `Supplier ${vendor.name} is inactive and cannot receive stock`);
  }

  const idempotencyKey = typeof body.idempotencyKey === 'string' ? body.idempotencyKey.trim() : '';
  if (!idempotencyKey || idempotencyKey.length > 120 || !/^[A-Za-z0-9._:-]+$/.test(idempotencyKey)) {
    throw new HttpError(400, 'Valid idempotencyKey is required');
  }

  const today = indiaToday(now);
  const receivedDate = body.receivedDate === undefined || body.receivedDate === null || body.receivedDate === ''
    ? today
    : body.receivedDate;
  if (!isIsoDate(receivedDate)) throw new HttpError(400, 'Enter a valid received date (YYYY-MM-DD)');
  if (receivedDate > today) throw new HttpError(400, 'Received date cannot be in the future');

  const deliveryReference = typeof body.deliveryReference === 'string' ? body.deliveryReference.trim().slice(0, 80) : '';
  const notes = typeof body.notes === 'string' ? body.notes.trim().slice(0, 500) : '';

  if (!Array.isArray(body.items) || body.items.length < 1 || body.items.length > MAX_PO_LINES) {
    throw new HttpError(400, `Add between 1 and ${MAX_PO_LINES} products to receive`);
  }

  const seenProducts = new Set();
  const normalizedItems = [];
  const hashItems = [];
  let totalCostPaise = 0;

  for (const raw of body.items) {
    if (!raw || typeof raw !== 'object') throw new HttpError(400, 'Invalid received line item');
    const productId = String(raw.productId || '');
    if (!validId(productId)) throw new HttpError(400, 'Select a valid product for each line');
    if (seenProducts.has(productId)) {
      throw new HttpError(400, 'Combine duplicate products into one receiving line');
    }
    seenProducts.add(productId);

    const product = productMap.get(productId);
    if (!product) throw new HttpError(404, 'Selected product was not found in this organization');
    if (!resuming && product.active === false) {
      throw new HttpError(409, `Product ${product.name} (${product.sku}) is inactive`);
    }

    const rawQty = raw.qty ?? raw.acceptedQty ?? raw.quantity;
    const qty = validateQuantity(rawQty, product.unit, {
      allowZero: false,
      label: 'received quantity',
      max: MAX_LINE_QTY,
    });
    const qtyMilli = toMilliUnits(qty);

    const hasCustomUnitCost = raw.unitCost !== undefined && raw.unitCost !== null && String(raw.unitCost).trim() !== '';
    const unitCostPaise = hasCustomUnitCost
      ? toPaise(String(raw.unitCost).trim())
      : (product.purchasePricePaise ?? 0);
    if (!Number.isSafeInteger(unitCostPaise) || unitCostPaise < 0 || unitCostPaise > MAX_UNIT_COST_PAISE) {
      throw new HttpError(400, `${product.name}: unit cost must be non-negative and within allowed limit`);
    }

    const { lineSubtotalPaise } = computeLineAmounts(qty, unitCostPaise, 0);
    totalCostPaise += lineSubtotalPaise;
    if (!Number.isSafeInteger(totalCostPaise) || totalCostPaise > MAX_TOTAL_PAISE) {
      throw new HttpError(400, 'Receipt total exceeds maximum supported monetary amount');
    }

    let batches;
    if (product.trackBatchExpiry) {
      const rawBatches = Array.isArray(raw.batches) && raw.batches.length
        ? raw.batches
        : [{
          batchNumber: raw.batchNumber,
          mfgDate: raw.mfgDate || '',
          expiryDate: raw.expiryDate,
          acceptedQty: qty,
        }];
      batches = parseTrackedBatches({
        rawBatches,
        productName: product.name,
        unit: product.unit,
        acceptedQty: qty,
        acceptedMilli: qtyMilli,
        receivedDate,
        today,
      });
    } else if (Array.isArray(raw.batches) && raw.batches.length) {
      let batchSumMilli = 0;
      batches = [];
      for (const rawBatch of raw.batches) {
        if (!rawBatch || typeof rawBatch !== 'object') throw new HttpError(400, 'Invalid batch entry');
        const batchNumber = typeof rawBatch.batchNumber === 'string' ? rawBatch.batchNumber.trim().slice(0, 64) : '';
        const batchQty = validateQuantity(rawBatch.acceptedQty ?? qty, product.unit, {
          allowZero: false,
          label: 'batch quantity',
          max: MAX_LINE_QTY,
        });
        const expiryDate = typeof rawBatch.expiryDate === 'string' ? rawBatch.expiryDate.trim() : '';
        if (expiryDate) {
          if (!isIsoDate(expiryDate)) throw new HttpError(400, `${product.name}: invalid expiry date`);
          if (expiryDate < receivedDate) {
            throw new HttpError(400, `${product.name}: expired goods cannot be accepted into sellable inventory`);
          }
        }
        const mfgDate = typeof rawBatch.mfgDate === 'string' ? rawBatch.mfgDate.trim() : '';
        if (mfgDate) {
          if (!isIsoDate(mfgDate)) throw new HttpError(400, `${product.name}: invalid manufacturing date`);
          if (mfgDate > today) throw new HttpError(400, `${product.name}: manufacturing date cannot be in the future`);
          if (expiryDate && expiryDate < mfgDate) {
            throw new HttpError(400, `${product.name}: expiry date must be on or after manufacturing date`);
          }
        }
        batchSumMilli += toMilliUnits(batchQty);
        batches.push({
          batchNumber,
          mfgDate,
          expiryDate,
          acceptedQty: batchQty,
          lotId: null,
          lotUpserted: false,
          movementRecorded: false,
        });
      }
      if (batchSumMilli !== qtyMilli) {
        throw new HttpError(400, `${product.name}: batch quantities must equal received quantity`);
      }
    } else {
      const batchNumber = typeof raw.batchNumber === 'string' ? raw.batchNumber.trim().slice(0, 64) : '';
      const expiryDate = typeof raw.expiryDate === 'string' ? raw.expiryDate.trim() : '';
      if (expiryDate) {
        if (!isIsoDate(expiryDate)) throw new HttpError(400, `${product.name}: invalid expiry date`);
        if (expiryDate < receivedDate) {
          throw new HttpError(400, `${product.name}: expired goods cannot be accepted into sellable inventory`);
        }
      }
      const mfgDate = typeof raw.mfgDate === 'string' ? raw.mfgDate.trim() : '';
      if (mfgDate) {
        if (!isIsoDate(mfgDate)) throw new HttpError(400, `${product.name}: invalid manufacturing date`);
        if (mfgDate > today) throw new HttpError(400, `${product.name}: manufacturing date cannot be in the future`);
        if (expiryDate && expiryDate < mfgDate) {
          throw new HttpError(400, `${product.name}: expiry date must be on or after manufacturing date`);
        }
      }
      batches = [{
        batchNumber,
        mfgDate,
        expiryDate,
        acceptedQty: qty,
        lotId: null,
        lotUpserted: false,
        movementRecorded: false,
      }];
    }

    normalizedItems.push({
      poLineId: null,
      productId: product._id,
      productName: product.name,
      sku: product.sku,
      unit: product.unit,
      trackBatchExpiry: Boolean(product.trackBatchExpiry),
      unitCostPaise,
      taxRateBps: 0,
      orderedQtySnapshot: 0,
      previouslyProcessedQty: 0,
      receivedQty: qty,
      acceptedQty: qty,
      damagedQty: 0,
      rejectedQty: 0,
      discrepancyNote: '',
      batches,
    });

    hashItems.push({
      productId: product._id,
      qtyMilli,
      hasCustomUnitCost,
      explicitUnitCostPaise: hasCustomUnitCost ? unitCostPaise : null,
      batches,
    });
  }

  const normalized = {
    storeId: store._id,
    vendorId: vendor._id,
    receivedDate,
    deliveryReference,
    notes,
    items: normalizedItems,
    totalCostPaise,
    hashItems,
  };

  return {
    idempotencyKey,
    payloadHash: computeQuickReceiptPayloadHash(normalized),
    storeId: store._id,
    vendorId: vendor._id,
    receivedDate,
    deliveryReference,
    notes,
    items: normalizedItems,
    totalCostPaise,
  };
}

export function grnView(grn, user) {
  const obj = typeof grn.toObject === 'function' ? grn.toObject() : grn;
  const showCost = canViewPurchasePrice(user);
  const receiptType = obj.receiptType || 'po_grn';
  const computedTotalCostPaise = typeof obj.totalCostPaise === 'number' && obj.totalCostPaise > 0
    ? obj.totalCostPaise
    : (obj.items || []).reduce((sum, l) => {
      const qtyMilli = toMilliUnits(l.acceptedQty || 0);
      const costPaise = Number(l.unitCostPaise || 0);
      return sum + Number((BigInt(qtyMilli) * BigInt(costPaise) + 500n) / 1000n);
    }, 0);

  return {
    _id: obj._id,
    receiptType,
    grnNumber: obj.grnNumber,
    idempotencyKey: obj.idempotencyKey,
    purchaseOrderId: obj.purchaseOrderId || null,
    poNumber: obj.poNumber || '',
    storeId: obj.storeId,
    storeName: obj.storeName,
    storeCode: obj.storeCode,
    vendorId: obj.vendorId,
    vendorName: obj.vendorName,
    receivedDate: obj.receivedDate,
    deliveryReference: obj.deliveryReference || '',
    notes: obj.notes || '',
    ...(showCost ? { totalCostPaise: computedTotalCostPaise } : {}),
    status: obj.status,
    processingStage: obj.processingStage,
    poUpdated: Boolean(obj.poUpdated),
    lastError: obj.lastError || '',
    retryCount: obj.retryCount || 0,
    receivedBy: obj.receivedBy,
    receivedByName: obj.receivedByName,
    completedAt: obj.completedAt,
    createdAt: obj.createdAt,
    items: (obj.items || []).map(l => {
      const { unitCostPaise, taxRateBps, ...safeLine } = l;
      return showCost ? { ...safeLine, unitCostPaise, taxRateBps } : safeLine;
    }),
  };
}
