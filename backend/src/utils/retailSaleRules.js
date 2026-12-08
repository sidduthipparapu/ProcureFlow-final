import { HttpError } from './HttpError.js';
import { toPaise } from './budgetMath.js';
import { validId, canViewPurchasePrice } from './retailMasterRules.js';
import { indiaToday, MAX_LINE_QTY, MAX_TOTAL_PAISE } from './retailProcurementRules.js';
import {
  MAX_INVENTORY_LINES,
  sha256Payload,
  requireMilliQuantity,
  redactCostFieldsForRole,
} from './retailInventoryRules.js';
import {
  DEFAULT_LOYALTY_RULES,
  computeMaxRedeemPoints,
  computeLoyaltyPointsEarned,
} from './retailCustomerRules.js';

/**
 * Computes exact integer-paise customer line amounts where sellingPricePaise is
 * tax-inclusive shelf/MRP price. Tax is extracted (never added on top) with
 * deterministic half-up BigInt rounding.
 */
export function computeTaxInclusiveLineAmounts(qtyMilli, sellingPricePaise, taxRateBps = 0) {
  if (!Number.isSafeInteger(qtyMilli) || qtyMilli <= 0 || qtyMilli > MAX_LINE_QTY * 1000) {
    throw new HttpError(400, `Line quantity must be greater than 0 and at most ${MAX_LINE_QTY}`);
  }
  if (!Number.isSafeInteger(sellingPricePaise) || sellingPricePaise < 0) {
    throw new HttpError(400, 'Product selling price must be non-negative');
  }
  if (!Number.isInteger(taxRateBps) || taxRateBps < 0 || taxRateBps > 10000) {
    throw new HttpError(400, 'Product tax rate must be between 0% and 100%');
  }

  const lineAmountBig = (BigInt(qtyMilli) * BigInt(sellingPricePaise) + 500n) / 1000n;
  if (lineAmountBig > BigInt(MAX_TOTAL_PAISE)) {
    throw new HttpError(400, 'Line total exceeds maximum supported monetary amount');
  }

  const denomBig = 10000n + BigInt(taxRateBps);
  const taxBig = taxRateBps > 0
    ? (lineAmountBig * BigInt(taxRateBps) + denomBig / 2n) / denomBig
    : 0n;

  const lineAmountPaise = Number(lineAmountBig);
  const lineTaxIncludedPaise = Number(taxBig);
  const lineTaxablePaise = lineAmountPaise - lineTaxIncludedPaise;

  return { lineTaxablePaise, lineTaxIncludedPaise, lineAmountPaise };
}

export function parseCashTenderedPaise(body) {
  const method = body?.paymentMethod ?? 'cash';
  if (method !== 'cash') {
    throw new HttpError(400, 'Only cash payment is supported at POS checkout');
  }
  if (body?.cashTenderedPaise !== undefined && body?.cashTenderedPaise !== null && body?.cashTenderedPaise !== '') {
    if (!Number.isSafeInteger(body.cashTenderedPaise) || body.cashTenderedPaise < 0 || body.cashTenderedPaise > MAX_TOTAL_PAISE) {
      throw new HttpError(400, 'Enter a valid non-negative cash received amount');
    }
    return body.cashTenderedPaise;
  }
  if (body?.cashTendered !== undefined && body?.cashTendered !== null && String(body.cashTendered).trim() !== '') {
    const paise = toPaise(String(body.cashTendered).trim());
    if (paise > MAX_TOTAL_PAISE) {
      throw new HttpError(400, 'Cash received exceeds maximum supported amount');
    }
    return paise;
  }
  throw new HttpError(400, 'Enter cash amount received from customer');
}

export function normalizeSaleIdempotencyKey(rawKey) {
  const key = typeof rawKey === 'string' ? rawKey.trim() : '';
  if (!key || key.length > 120 || !/^[A-Za-z0-9._:-]+$/.test(key)) {
    throw new HttpError(400, 'Valid sale idempotencyKey is required');
  }
  return key;
}

export function validateSaleInput(
  body,
  store,
  productMap,
  now = new Date(),
  { customer = null, loyaltyRules = DEFAULT_LOYALTY_RULES, skipCustomerBalanceCheck = false } = {},
) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new HttpError(400, 'Invalid POS checkout payload');
  }
  if (!store) throw new HttpError(404, 'Store not found');
  if (store.active === false) {
    throw new HttpError(409, 'Store is inactive and cannot record sales');
  }

  const idempotencyKey = normalizeSaleIdempotencyKey(body.idempotencyKey);
  const saleDate = indiaToday(now);

  const rawCustomerId = body.customerId !== undefined && body.customerId !== null && String(body.customerId).trim() !== ''
    ? String(body.customerId).trim()
    : null;
  if (rawCustomerId) {
    if (!validId(rawCustomerId)) throw new HttpError(400, 'Select a valid customer');
    if (!customer) throw new HttpError(404, 'Customer not found');
    if (customer.active === false) {
      throw new HttpError(409, `Customer ${customer.name} is inactive`);
    }
  }

  const rawRedeem = body.redeemPoints ?? 0;
  const redeemPoints = typeof rawRedeem === 'number' || typeof rawRedeem === 'string'
    ? Number(String(rawRedeem).trim() || '0')
    : NaN;
  if (!Number.isSafeInteger(redeemPoints) || redeemPoints < 0) {
    throw new HttpError(400, 'Redeemed loyalty points must be zero or a positive whole number');
  }

  if (!Array.isArray(body.items) || body.items.length < 1 || body.items.length > MAX_INVENTORY_LINES) {
    throw new HttpError(400, `Add between 1 and ${MAX_INVENTORY_LINES} products to the cart`);
  }

  const seenProducts = new Set();
  const normalizedItems = [];
  let billTotalPaise = 0;
  let billTaxPaise = 0;

  for (const raw of body.items) {
    if (!raw || typeof raw !== 'object') throw new HttpError(400, 'Invalid cart line item');
    const productId = String(raw.productId || '');
    if (!validId(productId)) throw new HttpError(400, 'Select a valid product for each cart line');
    if (seenProducts.has(productId)) {
      throw new HttpError(400, 'Combine duplicate products into a single cart line');
    }
    seenProducts.add(productId);

    const product = productMap.get(productId);
    if (!product) throw new HttpError(404, 'Selected product was not found in this organization');
    if (product.active === false) {
      throw new HttpError(409, `Product ${product.name} (${product.sku}) is inactive`);
    }

    const { qty, qtyMilli } = requireMilliQuantity(raw.qty ?? raw.quantity, product.unit, {
      allowZero: false,
      label: 'quantity',
    });

    const sellingPricePaise = Number(product.sellingPricePaise);
    const taxRateBps = Number(product.taxRateBps ?? 0);
    const amounts = computeTaxInclusiveLineAmounts(qtyMilli, sellingPricePaise, taxRateBps);

    billTotalPaise += amounts.lineAmountPaise;
    billTaxPaise += amounts.lineTaxIncludedPaise;
    if (!Number.isSafeInteger(billTotalPaise) || billTotalPaise > MAX_TOTAL_PAISE) {
      throw new HttpError(400, 'Bill total exceeds maximum supported monetary amount');
    }

    normalizedItems.push({
      productId: product._id,
      productName: product.name,
      sku: product.sku,
      barcode: product.barcode || '',
      unit: product.unit,
      trackBatchExpiry: Boolean(product.trackBatchExpiry),
      qty,
      qtyMilli,
      sellingPricePaise,
      taxRateBps,
      ...amounts,
    });
  }

  const billSubtotalPaise = billTotalPaise - billTaxPaise;

  let loyaltyDiscountPaise = 0;
  if (redeemPoints > 0) {
    if (!rawCustomerId || !customer) {
      throw new HttpError(400, 'Select a customer before redeeming loyalty points');
    }
    if (!loyaltyRules.enabled) {
      throw new HttpError(409, 'Loyalty program is not enabled for this shop');
    }
    if (redeemPoints < loyaltyRules.minRedeemPoints) {
      throw new HttpError(400, `Minimum redemption is ${loyaltyRules.minRedeemPoints} points`);
    }
    const maxRedeem = computeMaxRedeemPoints(billTotalPaise, loyaltyRules);
    if (redeemPoints > maxRedeem) {
      throw new HttpError(
        400,
        `At most ${maxRedeem} points (${loyaltyRules.maxRedeemPercentBps / 100}% of bill total) can be redeemed on this bill`,
      );
    }
    if (!skipCustomerBalanceCheck && redeemPoints > Number(customer.pointsBalance || 0)) {
      throw new HttpError(
        409,
        `Customer ${customer.name} has only ${Number(customer.pointsBalance || 0)} points available`,
        { availablePoints: Number(customer.pointsBalance || 0) },
        'INSUFFICIENT_POINTS',
      );
    }
    loyaltyDiscountPaise = redeemPoints * loyaltyRules.pointValuePaise;
  }

  const amountPayablePaise = billTotalPaise - loyaltyDiscountPaise;
  const pointsEarned = rawCustomerId && customer && loyaltyRules.enabled
    ? computeLoyaltyPointsEarned(amountPayablePaise, loyaltyRules)
    : 0;

  const cashTenderedPaise = parseCashTenderedPaise(body);
  if (cashTenderedPaise < amountPayablePaise) {
    throw new HttpError(400, 'Cash received is less than the payable amount');
  }
  const changeDuePaise = cashTenderedPaise - amountPayablePaise;

  const payloadHash = sha256Payload({
    storeId: String(store._id),
    customerId: rawCustomerId,
    pointsRedeemed: redeemPoints,
    paymentMethod: 'cash',
    cashTenderedPaise,
    items: [...normalizedItems]
      .sort((a, b) => String(a.productId).localeCompare(String(b.productId)))
      .map(line => ({
        productId: String(line.productId),
        qtyMilli: line.qtyMilli,
      })),
  });

  return {
    idempotencyKey,
    payloadHash,
    saleDate,
    paymentMethod: 'cash',
    billSubtotalPaise,
    billTaxPaise,
    billTotalPaise,
    customerId: customer ? customer._id : null,
    customerName: customer ? customer.name : '',
    customerMobile: customer ? customer.mobile : '',
    pointsRedeemed: redeemPoints,
    loyaltyDiscountPaise,
    amountPayablePaise,
    pointsEarned,
    cashTenderedPaise,
    changeDuePaise,
    items: normalizedItems,
  };
}

export function saleView(sale, user) {
  const obj = typeof sale.toObject === 'function' ? sale.toObject() : sale;
  const showCost = canViewPurchasePrice(user);
  const view = {
    _id: obj._id,
    storeId: obj.storeId,
    storeName: obj.storeName,
    storeCode: obj.storeCode,
    billNumber: obj.billNumber,
    idempotencyKey: obj.idempotencyKey,
    saleDate: obj.saleDate,
    paymentMethod: obj.paymentMethod || 'cash',
    billSubtotalPaise: obj.billSubtotalPaise,
    billTaxPaise: obj.billTaxPaise,
    billTotalPaise: obj.billTotalPaise,
    customerId: obj.customerId || null,
    customerName: obj.customerName || '',
    customerMobile: obj.customerMobile || '',
    pointsRedeemed: Number(obj.pointsRedeemed || 0),
    loyaltyDiscountPaise: Number(obj.loyaltyDiscountPaise || 0),
    amountPayablePaise: obj.amountPayablePaise ?? obj.billTotalPaise,
    pointsEarned: Number(obj.pointsEarned || 0),
    cashTenderedPaise: obj.cashTenderedPaise,
    changeDuePaise: obj.changeDuePaise,
    status: obj.status,
    processingStage: obj.processingStage,
    processingError: obj.processingError || '',
    cashierId: obj.cashierId,
    cashierName: obj.cashierName,
    cashierRole: obj.cashierRole,
    completedAt: obj.completedAt,
    createdAt: obj.createdAt,
    items: (obj.items || []).map(line => ({
      productId: line.productId,
      productName: line.productName,
      sku: line.sku,
      barcode: line.barcode || '',
      unit: line.unit,
      trackBatchExpiry: Boolean(line.trackBatchExpiry),
      qty: line.qty,
      qtyMilli: line.qtyMilli,
      sellingPricePaise: line.sellingPricePaise,
      taxRateBps: line.taxRateBps ?? 0,
      lineTaxablePaise: line.lineTaxablePaise,
      lineTaxIncludedPaise: line.lineTaxIncludedPaise,
      lineAmountPaise: line.lineAmountPaise,
      ...(showCost ? { lotAllocations: line.lotAllocations || [] } : {}),
    })),
  };
  return redactCostFieldsForRole(view, user?.role);
}
