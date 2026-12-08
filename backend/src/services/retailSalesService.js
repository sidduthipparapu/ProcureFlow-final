import mongoose from 'mongoose';
import Organization from '../models/Organization.js';
import Store from '../models/Store.js';
import Product from '../models/Product.js';
import Customer from '../models/Customer.js';
import LoyaltyTransaction from '../models/LoyaltyTransaction.js';
import InventoryLot from '../models/InventoryLot.js';
import RetailSale from '../models/RetailSale.js';
import { HttpError } from '../utils/HttpError.js';
import { validId, hasStoreAccess } from '../utils/retailMasterRules.js';
import { indiaToday, fromMilliUnits } from '../utils/retailProcurementRules.js';
import {
  canonicalGuardPairs,
  allocateLotsForDeduction,
  isLotExpired,
  storeScopedQuery,
} from '../utils/retailInventoryRules.js';
import { resolveLoyaltyRules } from '../utils/retailCustomerRules.js';
import { validateSaleInput, normalizeSaleIdempotencyKey, saleView } from '../utils/retailSaleRules.js';
import { resolveOrgStoreId } from './retailMasterService.js';
import { nextSequenceNumber } from './retailProcurementService.js';
import {
  appendIdempotentLoyaltyTxn,
  markLoyaltyOpFinalized,
  pruneFinalizedLoyaltyOps,
} from './retailCustomerService.js';
import {
  acquireMutationGuards,
  renewGuards,
  releaseGuards,
  atomicDeductLot,
  markLotDeductionFinalized,
  appendIdempotentMovement,
  appendIdempotentAudit,
} from './stockMutationGuardService.js';

function assertPosRole(user) {
  if (!user || !['admin', 'employee'].includes(user.role)) {
    throw new HttpError(403, 'POS billing and sales history are restricted to Shop Owners and Cashiers');
  }
}

async function executeSaleReconciliation(org, saleDoc, user, guardCtx, { _faultHook } = {}) {
  if (saleDoc.status === 'completed') return saleDoc;
  if (saleDoc.status === 'failed') {
    throw new HttpError(
      409,
      saleDoc.processingError || 'Previous checkout failed; create a new checkout with a fresh idempotencyKey',
      null,
      'CHECKOUT_FAILED',
    );
  }

  if (saleDoc.processingStage !== 'created') {
    saleDoc.retryCount = (saleDoc.retryCount || 0) + 1;
  }

  // Step 1: Redeem loyalty points BEFORE deducting any inventory lots (only when pointsRedeemed > 0).
  if (saleDoc.customerId && saleDoc.pointsRedeemed > 0) {
    saleDoc.processingStage = 'redeeming_points';
    saleDoc.processingError = '';
    await saleDoc.save();

    const redeemKey = `redeem:${saleDoc._id}`;
    if (!saleDoc.pointsRedeemedDone) {
      const alreadyOp = await Customer.findOne({
        _id: saleDoc.customerId,
        organizationId: org,
        'appliedLoyaltyOps.key': redeemKey,
      });

      if (!alreadyOp) {
        const deductedCustomer = await Customer.findOneAndUpdate(
          {
            _id: saleDoc.customerId,
            organizationId: org,
            active: true,
            pointsBalance: { $gte: saleDoc.pointsRedeemed },
            'appliedLoyaltyOps.key': { $ne: redeemKey },
          },
          {
            $inc: {
              pointsBalance: -saleDoc.pointsRedeemed,
              lifetimeRedeemedPoints: saleDoc.pointsRedeemed,
            },
            $push: {
              appliedLoyaltyOps: {
                key: redeemKey,
                saleId: saleDoc._id,
                type: 'redeem',
                pointsDelta: -saleDoc.pointsRedeemed,
                payloadHash: saleDoc.payloadHash,
                status: 'pending',
                at: new Date(),
              },
            },
          },
          { new: true },
        );

        if (!deductedCustomer) {
          const recheckOp = await Customer.findOne({
            _id: saleDoc.customerId,
            organizationId: org,
            'appliedLoyaltyOps.key': redeemKey,
          });
          if (!recheckOp) {
            const anyLotTouched = (saleDoc.items || []).some(line =>
              (line.lotAllocations || []).some(a => a.lotApplied),
            );
            if (!anyLotTouched && !saleDoc.pointsRedeemedDone) {
              saleDoc.status = 'failed';
              saleDoc.processingError = 'Insufficient loyalty points available for redemption';
              await saleDoc.save();
            }
            throw new HttpError(
              409,
              'Insufficient loyalty points available; adjust redeemed points and retry with a new checkout',
              null,
              'INSUFFICIENT_POINTS',
            );
          }
        }
      }

      saleDoc.pointsRedeemedDone = true;
      await saleDoc.save();
      if (_faultHook) {
        await _faultHook('after_sale_points_redeem', { sale: saleDoc });
      }
    }

    if (!saleDoc.redeemLedgerDone) {
      const cust = await Customer.findOne({ _id: saleDoc.customerId, organizationId: org });
      await appendIdempotentLoyaltyTxn({
        organizationId: org,
        storeId: saleDoc.storeId,
        customerId: saleDoc.customerId,
        saleId: saleDoc._id,
        billNumber: saleDoc.billNumber,
        idempotencyKey: `loyalty:${saleDoc._id}:redeem`,
        payloadHash: saleDoc.payloadHash,
        type: 'redeem',
        pointsDelta: -saleDoc.pointsRedeemed,
        balanceAfter: Number(cust?.pointsBalance ?? 0),
        reason: `POS bill redemption ${saleDoc.billNumber}`,
        actorId: saleDoc.cashierId,
        actorName: saleDoc.cashierName,
        actorRole: saleDoc.cashierRole,
        at: new Date(),
      });
      saleDoc.redeemLedgerDone = true;
      await saleDoc.save();
      if (_faultHook) {
        await _faultHook('after_sale_redeem_ledger', { sale: saleDoc });
      }
    }
  }

  saleDoc.processingStage = 'deducting_lots';
  saleDoc.processingError = '';
  await saleDoc.save();

  for (const line of saleDoc.items) {
    const lockedEpoch = guardCtx.epochs[`${saleDoc.storeId}:${line.productId}`] ?? 0;
    for (const alloc of line.lotAllocations || []) {
      if (alloc.lotApplied) continue;
      await renewGuards(org, guardCtx.guards, guardCtx.lockToken);
      await atomicDeductLot({
        organizationId: org,
        storeId: saleDoc.storeId,
        lotId: alloc.lotId,
        deductMilli: alloc.qtyMilli,
        opKey: alloc.opKey,
        refType: 'sale',
        refId: saleDoc._id,
        allowedStatuses: ['active'],
        lockedEpoch,
      });
      alloc.lotApplied = true;
      await saleDoc.save();
      if (_faultHook) {
        await _faultHook('after_sale_lot_deduct', { sale: saleDoc, line, alloc });
      }
    }
  }

  saleDoc.processingStage = 'writing_movements';
  await saleDoc.save();

  const now = new Date();
  for (const line of saleDoc.items) {
    for (const alloc of line.lotAllocations || []) {
      if (alloc.movementDone) continue;
      await appendIdempotentMovement({
        organizationId: org,
        storeId: saleDoc.storeId,
        productId: line.productId,
        lotId: alloc.lotId,
        type: 'sale',
        stockBucket: 'sellable',
        quantityDelta: -fromMilliUnits(alloc.qtyMilli),
        quantityDeltaMilli: -alloc.qtyMilli,
        unit: line.unit,
        unitCostPaise: Number(alloc.unitCostPaise || 0),
        reason: `POS sale ${saleDoc.billNumber} (cash)`,
        referenceType: 'sale',
        referenceId: saleDoc._id,
        sourceLineKey: alloc.allocKey,
        actorId: saleDoc.cashierId,
        actorName: saleDoc.cashierName,
        actorRole: saleDoc.cashierRole,
        at: now,
      });
      alloc.movementDone = true;
      await saleDoc.save();
      if (_faultHook) {
        await _faultHook('after_sale_movement', { sale: saleDoc, line, alloc });
      }
    }
  }

  if (saleDoc.customerId && saleDoc.pointsEarned > 0) {
    saleDoc.processingStage = 'awarding_loyalty';
    await saleDoc.save();

    const earnKey = `earn:${saleDoc._id}`;
    if (!saleDoc.pointsEarnedDone) {
      const alreadyEarned = await Customer.findOne({
        _id: saleDoc.customerId,
        organizationId: org,
        'appliedLoyaltyOps.key': earnKey,
      });

      if (!alreadyEarned) {
        await Customer.findOneAndUpdate(
          {
            _id: saleDoc.customerId,
            organizationId: org,
            'appliedLoyaltyOps.key': { $ne: earnKey },
          },
          {
            $inc: {
              pointsBalance: saleDoc.pointsEarned,
              lifetimeEarnedPoints: saleDoc.pointsEarned,
            },
            $push: {
              appliedLoyaltyOps: {
                key: earnKey,
                saleId: saleDoc._id,
                type: 'earn',
                pointsDelta: saleDoc.pointsEarned,
                payloadHash: saleDoc.payloadHash,
                status: 'pending',
                at: new Date(),
              },
            },
          },
          { new: true },
        );
      }
      saleDoc.pointsEarnedDone = true;
      await saleDoc.save();
      if (_faultHook) {
        await _faultHook('after_sale_points_earn', { sale: saleDoc });
      }
    }

    if (!saleDoc.earnLedgerDone) {
      const cust = await Customer.findOne({ _id: saleDoc.customerId, organizationId: org });
      await appendIdempotentLoyaltyTxn({
        organizationId: org,
        storeId: saleDoc.storeId,
        customerId: saleDoc.customerId,
        saleId: saleDoc._id,
        billNumber: saleDoc.billNumber,
        idempotencyKey: `loyalty:${saleDoc._id}:earn`,
        payloadHash: saleDoc.payloadHash,
        type: 'earn',
        pointsDelta: saleDoc.pointsEarned,
        balanceAfter: Number(cust?.pointsBalance ?? 0),
        reason: `POS bill ${saleDoc.billNumber} points earned`,
        actorId: saleDoc.cashierId,
        actorName: saleDoc.cashierName,
        actorRole: saleDoc.cashierRole,
        at: new Date(),
      });
      saleDoc.earnLedgerDone = true;
      await saleDoc.save();
      if (_faultHook) {
        await _faultHook('after_sale_earn_ledger', { sale: saleDoc });
      }
    }
  }

  if (!saleDoc.auditDone) {
    saleDoc.processingStage = 'writing_audit';
    await saleDoc.save();
    await appendIdempotentAudit({
      organizationId: org,
      storeId: saleDoc.storeId,
      productId: saleDoc.items.length === 1 ? saleDoc.items[0].productId : null,
      action: 'retail.sale.posted',
      stockBucket: 'sellable',
      referenceType: 'sale',
      referenceId: saleDoc._id,
      idempotencyKey: `audit:${saleDoc._id}:posted`,
      actorId: saleDoc.cashierId,
      actorName: saleDoc.cashierName,
      actorRole: saleDoc.cashierRole,
      summary: `POS sale ${saleDoc.billNumber} (${saleDoc.storeCode}) · ${saleDoc.items.length} item(s)`,
      metadata: {
        billNumber: saleDoc.billNumber,
        storeCode: saleDoc.storeCode,
        billTotalPaise: saleDoc.billTotalPaise,
      },
    });
    saleDoc.auditDone = true;
    await saleDoc.save();
    if (_faultHook) {
      await _faultHook('after_sale_audit', { sale: saleDoc });
    }
  }

  for (const line of saleDoc.items) {
    for (const alloc of line.lotAllocations || []) {
      await markLotDeductionFinalized(org, alloc.lotId, alloc.opKey);
    }
  }

  await renewGuards(org, guardCtx.guards, guardCtx.lockToken);
  saleDoc.status = 'completed';
  saleDoc.processingStage = 'completed';
  saleDoc.processingError = '';
  saleDoc.completedAt = new Date();
  await saleDoc.save();

  if (_faultHook) {
    await _faultHook('after_sale_completed', { sale: saleDoc });
  }

  await finalizeCompletedSaleLoyaltyMarkers(org, saleDoc, { _faultHook });

  return saleDoc;
}

export async function finalizeCompletedSaleLoyaltyMarkers(org, saleDoc, { _faultHook } = {}) {
  if (!saleDoc || saleDoc.status !== 'completed' || !saleDoc.customerId) return false;
  const hasRedeem = Number(saleDoc.pointsRedeemed || 0) > 0;
  const hasEarn = Number(saleDoc.pointsEarned || 0) > 0;
  if (!hasRedeem && !hasEarn) return false;

  if (hasRedeem) {
    await markLoyaltyOpFinalized(org, saleDoc.customerId, `redeem:${saleDoc._id}`, saleDoc._id, 'redeem');
  }
  if (hasEarn) {
    await markLoyaltyOpFinalized(org, saleDoc.customerId, `earn:${saleDoc._id}`, saleDoc._id, 'earn');
  }
  await pruneFinalizedLoyaltyOps(org, saleDoc.customerId);
  if (_faultHook) {
    await _faultHook('after_loyalty_finalized', { sale: saleDoc });
  }
  return true;
}

export async function createSale(org, user, body, { _faultHook } = {}) {
  assertPosRole(user);

  const rawKey = normalizeSaleIdempotencyKey(body?.idempotencyKey);
  const resolvedStoreId = await resolveOrgStoreId(org, user, body?.storeId ?? null);

  const rawItems = Array.isArray(body?.items) ? body.items : [];
  const productIds = [...new Set(rawItems.map(i => String(i?.productId || '')).filter(validId))];
  const rawCustomerId = body?.customerId !== undefined && body?.customerId !== null && String(body.customerId).trim() !== ''
    ? String(body.customerId).trim()
    : null;

  const [store, products, fastExisting, orgDoc, customerDoc] = await Promise.all([
    Store.findOne({ _id: resolvedStoreId, organizationId: org }),
    Product.find({ organizationId: org, _id: { $in: productIds } }),
    RetailSale.findOne({ organizationId: org, idempotencyKey: rawKey }),
    Organization.findById(org),
    rawCustomerId && validId(rawCustomerId)
      ? Customer.findOne({ _id: rawCustomerId, organizationId: org })
      : Promise.resolve(null),
  ]);

  const productMap = new Map(products.map(p => [String(p._id), p]));
  const loyaltyRules = resolveLoyaltyRules(orgDoc);
  const parsed = validateSaleInput(body, store, productMap, new Date(), {
    customer: customerDoc,
    loyaltyRules,
    skipCustomerBalanceCheck: Boolean(fastExisting),
  });

  if (fastExisting) {
    if (fastExisting.payloadHash !== parsed.payloadHash) {
      throw new HttpError(409, 'Idempotency key already used with a different checkout payload');
    }
    if (fastExisting.status === 'completed') {
      await finalizeCompletedSaleLoyaltyMarkers(org, fastExisting, { _faultHook });
      return { sale: saleView(fastExisting, user), replayed: true };
    }
    if (fastExisting.status === 'failed') {
      throw new HttpError(
        409,
        fastExisting.processingError || 'Previous checkout failed; start a corrected checkout with a new idempotency key',
        null,
        'CHECKOUT_FAILED',
      );
    }
  }

  const saleId = fastExisting?._id || new mongoose.Types.ObjectId();
  const pairs = canonicalGuardPairs(
    parsed.items.map(line => ({ storeId: store._id, productId: line.productId })),
  );
  const guardCtx = await acquireMutationGuards(org, pairs, {
    holderType: 'sale',
    holderId: saleId,
    mode: 'mutate',
  });
  let lostGuard = false;
  let activeSale = fastExisting;

  try {
    const lockedExisting = await RetailSale.findOne({ organizationId: org, idempotencyKey: parsed.idempotencyKey });
    if (lockedExisting) {
      if (lockedExisting.payloadHash !== parsed.payloadHash) {
        throw new HttpError(409, 'Idempotency key already used with a different checkout payload');
      }
      if (lockedExisting.status === 'completed') {
        await finalizeCompletedSaleLoyaltyMarkers(org, lockedExisting, { _faultHook });
        return { sale: saleView(lockedExisting, user), replayed: true };
      }
      if (lockedExisting.status === 'failed') {
        throw new HttpError(
          409,
          lockedExisting.processingError || 'Previous checkout failed; start a corrected checkout with a new idempotency key',
          null,
          'CHECKOUT_FAILED',
        );
      }
      activeSale = lockedExisting;
      const completed = await executeSaleReconciliation(org, lockedExisting, user, guardCtx, { _faultHook });
      return { sale: saleView(completed, user), replayed: false };
    }

    // Re-read sellable non-expired lots strictly AFTER acquiring StockMutationGuard locks to prevent overselling.
    const todayIso = parsed.saleDate || indiaToday();
    const rawLots = await InventoryLot.find({
      organizationId: org,
      storeId: store._id,
      productId: { $in: parsed.items.map(i => i.productId) },
      status: 'active',
      isFencePlaceholder: { $ne: true },
      quantityOnHandMilli: { $gt: 0 },
    });
    const sellableLots = rawLots.filter(l => !isLotExpired(l, todayIso));

    const allocatedItems = parsed.items.map((line, idx) => {
      const productLots = sellableLots.filter(l => String(l.productId) === String(line.productId));
      let allocs;
      try {
        allocs = allocateLotsForDeduction(productLots, line.qtyMilli, line.trackBatchExpiry);
      } catch (err) {
        if (err?.code === 'INSUFFICIENT_STOCK') {
          const availQty = err.details?.availableQty ?? 0;
          throw new HttpError(
            409,
            `${line.productName} (${line.sku}): requested ${line.qty} ${line.unit}, only ${availQty} ${line.unit} available`,
            { productId: line.productId, availableQty: availQty },
            'INSUFFICIENT_STOCK',
          );
        }
        throw err;
      }

      return {
        ...line,
        lotAllocations: allocs.map((a, j) => ({
          allocKey: `${idx}:${j}`,
          lotId: a.lotId,
          batchNumber: a.batchNumber || '',
          expiryDate: a.expiryDate || '',
          qtyMilli: a.qtyMilli,
          qty: fromMilliUnits(a.qtyMilli),
          unitCostPaise: Number(a.unitCostPaise || 0),
          opKey: `sale:${saleId}:line:${idx}:lot:${a.lotId}:alloc:${j}`,
          lotApplied: false,
          movementDone: false,
        })),
      };
    });

    const billNumber = await nextSequenceNumber(org, 'sale', 'BILL');
    let saleDoc;
    try {
      saleDoc = await RetailSale.create({
        _id: saleId,
        organizationId: org,
        storeId: store._id,
        storeName: store.name,
        storeCode: store.code,
        billNumber,
        idempotencyKey: parsed.idempotencyKey,
        payloadHash: parsed.payloadHash,
        saleDate: parsed.saleDate,
        paymentMethod: 'cash',
        billSubtotalPaise: parsed.billSubtotalPaise,
        billTaxPaise: parsed.billTaxPaise,
        billTotalPaise: parsed.billTotalPaise,
        customerId: parsed.customerId,
        customerName: parsed.customerName,
        customerMobile: parsed.customerMobile,
        pointsRedeemed: parsed.pointsRedeemed,
        loyaltyDiscountPaise: parsed.loyaltyDiscountPaise,
        amountPayablePaise: parsed.amountPayablePaise,
        pointsEarned: parsed.pointsEarned,
        cashTenderedPaise: parsed.cashTenderedPaise,
        changeDuePaise: parsed.changeDuePaise,
        status: 'processing',
        processingStage: 'created',
        pointsRedeemedDone: false,
        redeemLedgerDone: false,
        pointsEarnedDone: false,
        earnLedgerDone: false,
        auditDone: false,
        cashierId: user._id,
        cashierName: user.name,
        cashierRole: user.role,
        items: allocatedItems,
      });
    } catch (err) {
      if (err?.code === 11000) {
        const raced = await RetailSale.findOne({ organizationId: org, idempotencyKey: parsed.idempotencyKey });
        if (raced) {
          if (raced.payloadHash !== parsed.payloadHash) {
            throw new HttpError(409, 'Idempotency key already used with a different checkout payload');
          }
          if (raced.status === 'completed') {
            await finalizeCompletedSaleLoyaltyMarkers(org, raced, { _faultHook });
            return { sale: saleView(raced, user), replayed: true };
          }
          activeSale = raced;
          const finished = await executeSaleReconciliation(org, raced, user, guardCtx, { _faultHook });
          return { sale: saleView(finished, user), replayed: false };
        }
      }
      throw err;
    }

    activeSale = saleDoc;
    if (_faultHook) {
      await _faultHook('after_sale_created', { sale: saleDoc });
    }

    const completed = await executeSaleReconciliation(org, saleDoc, user, guardCtx, { _faultHook });
    return { sale: saleView(completed, user), replayed: false };
  } catch (err) {
    if (err?.code === 'GUARD_OWNERSHIP_LOST' || err?.code === 'GUARD_FENCE_LOST') lostGuard = true;
    if (activeSale && !['completed', 'failed'].includes(activeSale.status)) {
      activeSale.processingError = String(err?.message || 'POS billing interrupted').slice(0, 300);
      await activeSale.save().catch(() => {});
    }
    throw err;
  } finally {
    if (!lostGuard) {
      await releaseGuards(org, guardCtx.guards, guardCtx.lockToken);
    }
  }
}

export async function reconcileSaleById(org, user, id, { _faultHook } = {}) {
  assertPosRole(user);
  if (!validId(id)) throw new HttpError(400, 'Invalid bill ID');
  const sale = await RetailSale.findOne({ _id: id, organizationId: org });
  if (!sale) throw new HttpError(404, 'Bill not found');
  if (!hasStoreAccess(user, sale.storeId)) {
    throw new HttpError(403, 'You are not authorized for this store');
  }
  if (sale.status === 'completed') {
    await finalizeCompletedSaleLoyaltyMarkers(org, sale, { _faultHook });
    return saleView(sale, user);
  }

  const pairs = canonicalGuardPairs(
    (sale.items || []).map(line => ({ storeId: sale.storeId, productId: line.productId })),
  );
  const guardCtx = await acquireMutationGuards(org, pairs, {
    holderType: 'sale',
    holderId: sale._id,
    mode: 'mutate',
  });
  let lostGuard = false;
  try {
    const completed = await executeSaleReconciliation(org, sale, user, guardCtx, { _faultHook });
    return saleView(completed, user);
  } catch (err) {
    if (err?.code === 'GUARD_OWNERSHIP_LOST' || err?.code === 'GUARD_FENCE_LOST') lostGuard = true;
    if (!['completed', 'failed'].includes(sale.status)) {
      sale.processingError = String(err?.message || 'POS reconciliation failed').slice(0, 300);
      await sale.save().catch(() => {});
    }
    throw err;
  } finally {
    if (!lostGuard) {
      await releaseGuards(org, guardCtx.guards, guardCtx.lockToken);
    }
  }
}

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function toObjectId(val) {
  if (val instanceof mongoose.Types.ObjectId) return val;
  return new mongoose.Types.ObjectId(String(val));
}

function buildAggregateMatch(filter) {
  const match = { ...filter, organizationId: toObjectId(filter.organizationId) };
  if (filter.storeId) {
    if (filter.storeId.$in) {
      match.storeId = { $in: filter.storeId.$in.map(toObjectId) };
    } else {
      match.storeId = toObjectId(filter.storeId);
    }
  }
  return match;
}

export async function listSales(org, user, query = {}) {
  assertPosRole(user);
  const filter = storeScopedQuery(org, user, query.storeId);
  if (query.date && /^\d{4}-\d{2}-\d{2}$/.test(String(query.date))) {
    filter.saleDate = String(query.date);
  }
  if (['processing', 'completed', 'failed'].includes(query.status)) {
    filter.status = query.status;
  }

  const rawSearch = String(query.search || '').trim();
  if (rawSearch) {
    const regex = new RegExp(escapeRegex(rawSearch), 'i');
    filter.$or = [
      { billNumber: regex },
      { cashierName: regex },
      { storeName: regex },
      { storeCode: regex },
      { customerName: regex },
      { customerMobile: regex },
      { 'items.productName': regex },
      { 'items.sku': regex },
    ];
  }

  const limit = Math.min(100, Math.max(1, Number.parseInt(query.limit, 10) || 50));
  const rawRows = await RetailSale.find(filter).sort({ createdAt: -1 }).limit(limit);
  const items = rawRows.map(s => saleView(s, user));

  let summary = { billsCount: 0, totalSalesPaise: 0 };
  if (!filter.status || filter.status === 'completed') {
    const useMongoAgg =
      mongoose.connection.readyState === 1 &&
      RetailSale.find === RetailSale.base.Model.find;
    if (useMongoAgg) {
      const match = buildAggregateMatch({ ...filter, status: 'completed' });
      const [agg] = await RetailSale.aggregate([
        { $match: match },
        {
          $group: {
            _id: null,
            billsCount: { $sum: 1 },
            totalSalesPaise: { $sum: '$billTotalPaise' },
            netPaidPaise: { $sum: { $ifNull: ['$amountPayablePaise', '$billTotalPaise'] } },
          },
        },
      ]);
      if (agg) {
        summary = {
          billsCount: Number(agg.billsCount || 0),
          totalSalesPaise: Number(agg.totalSalesPaise || 0),
          netPaidPaise: Number(agg.netPaidPaise || 0),
        };
      }
    } else {
      const allCompleted = await RetailSale.find({ ...filter, status: 'completed' }).select('billTotalPaise amountPayablePaise');
      summary = {
        billsCount: allCompleted.length,
        totalSalesPaise: allCompleted.reduce((sum, s) => sum + Number(s.billTotalPaise || 0), 0),
        netPaidPaise: allCompleted.reduce((sum, s) => sum + Number(s.amountPayablePaise ?? s.billTotalPaise ?? 0), 0),
      };
    }
  }

  return { items, summary };
}

export async function getSaleDetail(org, user, id) {
  assertPosRole(user);
  if (!validId(id)) throw new HttpError(400, 'Invalid bill ID');
  const sale = await RetailSale.findOne({ _id: id, organizationId: org });
  if (!sale) throw new HttpError(404, 'Bill not found');
  if (!hasStoreAccess(user, sale.storeId)) {
    throw new HttpError(403, 'You are not authorized for this store');
  }
  return saleView(sale, user);
}
