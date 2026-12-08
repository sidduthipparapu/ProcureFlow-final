import mongoose from 'mongoose';
import Organization from '../models/Organization.js';
import Customer from '../models/Customer.js';
import LoyaltyTransaction from '../models/LoyaltyTransaction.js';
import RetailSale from '../models/RetailSale.js';
import { HttpError } from '../utils/HttpError.js';
import { validId } from '../utils/retailMasterRules.js';
import { storeScopedQuery } from '../utils/retailInventoryRules.js';
import { saleView } from '../utils/retailSaleRules.js';
import {
  resolveLoyaltyRules,
  validateCustomerFields,
  validateLoyaltyRulesInput,
  validateManualAdjustmentInput,
  customerView,
  loyaltyTxnView,
} from '../utils/retailCustomerRules.js';
import { appendIdempotentAudit } from './stockMutationGuardService.js';

function assertCustomerAccess(user) {
  if (!user || !['admin', 'employee'].includes(user.role)) {
    throw new HttpError(403, 'Customers and loyalty are restricted to Shop Owners and Cashiers');
  }
}

function assertOwnerOnly(user, message = 'Only the Shop Owner can perform this action') {
  if (!user || user.role !== 'admin') {
    throw new HttpError(403, message);
  }
}

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function toObjectId(val) {
  if (val instanceof mongoose.Types.ObjectId) return val;
  return new mongoose.Types.ObjectId(String(val));
}

function zeroStats() {
  return {
    billsCount: 0,
    totalSpentPaise: 0,
    netPaidPaise: 0,
    totalLoyaltyDiscountPaise: 0,
    lastPurchaseDate: null,
  };
}

export async function appendIdempotentLoyaltyTxn(payload) {
  try {
    return await LoyaltyTransaction.create(payload);
  } catch (err) {
    if (err?.code === 11000) {
      if (payload.saleId) {
        const bySale = await LoyaltyTransaction.findOne({
          organizationId: payload.organizationId,
          saleId: payload.saleId,
          type: payload.type,
        });
        if (bySale) return bySale;
      }
      return LoyaltyTransaction.findOne({
        organizationId: payload.organizationId,
        idempotencyKey: payload.idempotencyKey,
      });
    }
    throw err;
  }
}

/**
 * Prunes finalized appliedLoyaltyOps ONLY after verifying both the completed sale (when sale-linked)
 * and the immutable LoyaltyTransaction exist permanently in MongoDB. Pending or unverified markers are untouched.
 */
export async function pruneFinalizedLoyaltyOps(organizationId, customerId, { keepLatest = 25, olderThanDays = 30 } = {}) {
  const customer = await Customer.findOne({ _id: customerId, organizationId });
  if (!customer || !Array.isArray(customer.appliedLoyaltyOps) || customer.appliedLoyaltyOps.length <= keepLatest) {
    return 0;
  }

  const cutoff = new Date(Date.now() - olderThanDays * 86400000);
  const finalized = customer.appliedLoyaltyOps
    .filter(op => op.status === 'finalized')
    .sort((a, b) => new Date(b.at || 0).getTime() - new Date(a.at || 0).getTime());

  const removableKeys = [];
  for (let i = keepLatest; i < finalized.length; i += 1) {
    const op = finalized[i];
    if (new Date(op.at || 0) >= cutoff && finalized.length <= keepLatest * 2) continue;

    let permanentOk = false;
    if (op.saleId) {
      const [saleOk, txnOk] = await Promise.all([
        RetailSale.exists({ _id: op.saleId, organizationId, status: 'completed' }),
        LoyaltyTransaction.exists({ organizationId, saleId: op.saleId, type: op.type }),
      ]);
      permanentOk = Boolean(saleOk && txnOk);
    } else if (op.key?.startsWith('adj:')) {
      const idemKey = op.key.slice(4);
      permanentOk = Boolean(await LoyaltyTransaction.exists({ organizationId, idempotencyKey: idemKey }));
    }
    if (permanentOk) removableKeys.push(op.key);
  }

  if (!removableKeys.length) return 0;
  await Customer.updateOne(
    { _id: customerId, organizationId },
    { $pull: { appliedLoyaltyOps: { key: { $in: removableKeys }, status: 'finalized' } } },
  );
  return removableKeys.length;
}

export async function markLoyaltyOpFinalized(organizationId, customerId, key, saleId, type) {
  if (!customerId || !key) return false;
  if (saleId) {
    const [saleOk, txnOk] = await Promise.all([
      RetailSale.exists({ _id: saleId, organizationId, status: 'completed' }),
      LoyaltyTransaction.exists({ organizationId, saleId, type }),
    ]);
    if (!saleOk || !txnOk) return false;
  } else if (key.startsWith('adj:')) {
    const txnOk = await LoyaltyTransaction.exists({ organizationId, idempotencyKey: key.slice(4) });
    if (!txnOk) return false;
  }
  await Customer.updateOne(
    { _id: customerId, organizationId, 'appliedLoyaltyOps.key': key },
    { $set: { 'appliedLoyaltyOps.$.status': 'finalized' } },
  );
  return true;
}

export async function aggregateCustomerSpendMap(org, user, customerIds = [], requestedStoreId = null) {
  const map = new Map();
  if (!customerIds.length) return map;

  const storeFilter = storeScopedQuery(org, user, requestedStoreId);
  const useMongoAgg =
    mongoose.connection.readyState === 1 &&
    RetailSale.find === RetailSale.base.Model.find;

  if (useMongoAgg) {
    const match = {
      organizationId: toObjectId(org),
      customerId: { $in: customerIds.map(toObjectId) },
      status: 'completed',
    };
    if (storeFilter.storeId) {
      match.storeId = storeFilter.storeId.$in
        ? { $in: storeFilter.storeId.$in.map(toObjectId) }
        : toObjectId(storeFilter.storeId);
    }
    const rows = await RetailSale.aggregate([
      { $match: match },
      {
        $group: {
          _id: '$customerId',
          billsCount: { $sum: 1 },
          totalSpentPaise: { $sum: '$billTotalPaise' },
          netPaidPaise: { $sum: { $ifNull: ['$amountPayablePaise', '$billTotalPaise'] } },
          totalLoyaltyDiscountPaise: { $sum: { $ifNull: ['$loyaltyDiscountPaise', 0] } },
          lastPurchaseDate: { $max: '$saleDate' },
        },
      },
    ]);
    for (const r of rows) {
      map.set(String(r._id), {
        billsCount: Number(r.billsCount || 0),
        totalSpentPaise: Number(r.totalSpentPaise || 0),
        netPaidPaise: Number(r.netPaidPaise || 0),
        totalLoyaltyDiscountPaise: Number(r.totalLoyaltyDiscountPaise || 0),
        lastPurchaseDate: r.lastPurchaseDate || null,
      });
    }
    return map;
  }

  const completedSales = await RetailSale.find({
    ...storeFilter,
    customerId: { $in: customerIds },
    status: 'completed',
  });
  for (const s of completedSales) {
    const cid = String(s.customerId);
    const cur = map.get(cid) || zeroStats();
    cur.billsCount += 1;
    cur.totalSpentPaise += Number(s.billTotalPaise || 0);
    cur.netPaidPaise += Number(s.amountPayablePaise ?? s.billTotalPaise ?? 0);
    cur.totalLoyaltyDiscountPaise += Number(s.loyaltyDiscountPaise || 0);
    if (!cur.lastPurchaseDate || (s.saleDate && s.saleDate > cur.lastPurchaseDate)) {
      cur.lastPurchaseDate = s.saleDate || cur.lastPurchaseDate;
    }
    map.set(cid, cur);
  }
  return map;
}

export async function getLoyaltySettings(org, user) {
  assertCustomerAccess(user);
  const orgDoc = await Organization.findById(org);
  if (!orgDoc) throw new HttpError(404, 'Organization not found');
  return resolveLoyaltyRules(orgDoc);
}

export async function updateLoyaltySettings(org, user, body) {
  assertOwnerOnly(user, 'Only the Shop Owner can change loyalty settings');
  const orgDoc = await Organization.findById(org);
  if (!orgDoc) throw new HttpError(404, 'Organization not found');
  const current = resolveLoyaltyRules(orgDoc);
  const nextRules = validateLoyaltyRulesInput(body, current);

  const updated = await Organization.findByIdAndUpdate(
    org,
    { $set: { retailLoyaltyRules: nextRules } },
    { new: true },
  );

  await appendIdempotentAudit({
    organizationId: org,
    storeId: null,
    action: 'retail.loyalty.settings_updated',
    stockBucket: 'none',
    referenceType: 'organization',
    referenceId: orgDoc._id,
    idempotencyKey: `loyalty:settings:${Date.now()}:${Math.random().toString(36).slice(2, 8)}`,
    actorId: user._id,
    actorName: user.name,
    actorRole: user.role,
    summary: `Loyalty program ${nextRules.enabled ? 'enabled' : 'disabled'} (${nextRules.paisePerPointEarned / 100}/pt, ₹${nextRules.pointValuePaise / 100} value)`,
    metadata: nextRules,
  }).catch(() => {});

  return resolveLoyaltyRules(updated);
}

export async function listCustomers(org, user, query = {}) {
  assertCustomerAccess(user);
  const filter = { organizationId: org };
  if (query.active === 'true') filter.active = true;
  if (query.active === 'false') filter.active = false;

  const rawSearch = String(query.search || '').trim();
  if (rawSearch) {
    const regex = new RegExp(escapeRegex(rawSearch), 'i');
    filter.$or = [
      { name: regex },
      { mobile: regex },
      { mobileKey: regex },
    ];
  }

  const limit = Math.min(100, Math.max(1, Number.parseInt(query.limit, 10) || 50));
  const customers = await Customer.find(filter).sort({ name: 1 }).limit(limit);
  const statsMap = await aggregateCustomerSpendMap(
    org,
    user,
    customers.map(c => c._id),
    query.storeId,
  );

  return customers.map(c => customerView(c, statsMap.get(String(c._id)) || zeroStats()));
}

export async function getCustomerDetail(org, user, id, query = {}) {
  assertCustomerAccess(user);
  if (!validId(String(id || ''))) throw new HttpError(400, 'Invalid customer ID');
  const customer = await Customer.findOne({ _id: id, organizationId: org });
  if (!customer) throw new HttpError(404, 'Customer not found');

  const storeFilter = storeScopedQuery(org, user, query.storeId);
  const txnFilter = {
    organizationId: org,
    customerId: customer._id,
    ...(user.role === 'employee'
      ? { $or: [{ storeId: null }, { storeId: { $in: Array.isArray(user.storeIds) ? user.storeIds : [] } }] }
      : (query.storeId ? { storeId: query.storeId } : {})),
  };

  const [statsMap, sales, txns, orgDoc] = await Promise.all([
    aggregateCustomerSpendMap(org, user, [customer._id], query.storeId),
    RetailSale.find({ ...storeFilter, customerId: customer._id, status: 'completed' }).sort({ createdAt: -1 }).limit(50),
    LoyaltyTransaction.find(txnFilter).sort({ at: -1, createdAt: -1 }).limit(100),
    Organization.findById(org),
  ]);

  return {
    customer: customerView(customer, statsMap.get(String(customer._id)) || zeroStats()),
    sales: sales.map(s => saleView(s, user)),
    transactions: txns.map(loyaltyTxnView),
    loyaltyRules: resolveLoyaltyRules(orgDoc),
  };
}

export async function createCustomer(org, user, body) {
  assertCustomerAccess(user);
  const fields = validateCustomerFields(body, { partial: false });
  try {
    const doc = await Customer.create({
      organizationId: org,
      ...fields,
      active: true,
      pointsBalance: 0,
      lifetimeEarnedPoints: 0,
      lifetimeRedeemedPoints: 0,
      createdBy: user._id,
      createdByName: user.name,
    });
    return customerView(doc, zeroStats());
  } catch (err) {
    if (err?.code === 11000) {
      throw new HttpError(409, 'A customer with this mobile number already exists');
    }
    throw err;
  }
}

export async function updateCustomer(org, user, id, body) {
  assertOwnerOnly(user, 'Only the Shop Owner can edit or deactivate customers');
  if (!validId(String(id || ''))) throw new HttpError(400, 'Invalid customer ID');
  const fields = validateCustomerFields(body, { partial: true });

  try {
    const updated = await Customer.findOneAndUpdate(
      { _id: id, organizationId: org },
      { $set: fields },
      { new: true },
    );
    if (!updated) throw new HttpError(404, 'Customer not found');
    const statsMap = await aggregateCustomerSpendMap(org, user, [updated._id]);
    return customerView(updated, statsMap.get(String(updated._id)) || zeroStats());
  } catch (err) {
    if (err?.code === 11000) {
      throw new HttpError(409, 'A customer with this mobile number already exists');
    }
    throw err;
  }
}

export async function adjustCustomerPoints(org, user, id, body, { _faultHook } = {}) {
  assertOwnerOnly(user, 'Only the Shop Owner can manually adjust loyalty points');
  const parsed = validateManualAdjustmentInput(id, body);
  const adjKey = `adj:${parsed.idempotencyKey}`;

  const existingTxn = await LoyaltyTransaction.findOne({ organizationId: org, idempotencyKey: parsed.idempotencyKey });
  if (existingTxn) {
    if (
      String(existingTxn.customerId) !== String(id) ||
      (existingTxn.payloadHash && existingTxn.payloadHash !== parsed.payloadHash)
    ) {
      throw new HttpError(409, 'Idempotency key already used with a different adjustment payload');
    }
    const cust = await Customer.findOne({ _id: id, organizationId: org });
    if (cust) {
      await markLoyaltyOpFinalized(org, cust._id, adjKey, null, parsed.type);
    }
    return {
      customer: cust ? customerView(cust) : null,
      transaction: loyaltyTxnView(existingTxn),
      replayed: true,
    };
  }

  const customer = await Customer.findOne({ _id: id, organizationId: org });
  if (!customer) throw new HttpError(404, 'Customer not found');
  if (customer.active === false) {
    throw new HttpError(409, 'Inactive customer accounts cannot receive manual point adjustments');
  }

  const existingPendingOp = (customer.appliedLoyaltyOps || []).find(op => op.key === adjKey);
  let targetCustomer = customer;

  if (existingPendingOp) {
    if (existingPendingOp.payloadHash && existingPendingOp.payloadHash !== parsed.payloadHash) {
      throw new HttpError(409, 'Idempotency key already used with a different adjustment payload');
    }
  } else {
    const updateFilter = {
      _id: customer._id,
      organizationId: org,
      active: true,
      'appliedLoyaltyOps.key': { $ne: adjKey },
      ...(parsed.signedDelta < 0 ? { pointsBalance: { $gte: parsed.points } } : {}),
    };
    const updated = await Customer.findOneAndUpdate(
      updateFilter,
      {
        $inc: {
          pointsBalance: parsed.signedDelta,
          ...(parsed.signedDelta > 0
            ? { lifetimeEarnedPoints: parsed.points }
            : { lifetimeRedeemedPoints: parsed.points }),
        },
        $push: {
          appliedLoyaltyOps: {
            key: adjKey,
            saleId: null,
            type: parsed.type,
            pointsDelta: parsed.signedDelta,
            payloadHash: parsed.payloadHash,
            status: 'pending',
            at: new Date(),
          },
        },
      },
      { new: true },
    );

    if (!updated) {
      const check = await Customer.findOne({ _id: customer._id, organizationId: org });
      const racedOp = (check?.appliedLoyaltyOps || []).find(op => op.key === adjKey);
      if (racedOp) {
        if (racedOp.payloadHash && racedOp.payloadHash !== parsed.payloadHash) {
          throw new HttpError(409, 'Idempotency key already used with a different adjustment payload');
        }
        targetCustomer = check;
      } else {
        throw new HttpError(
          409,
          `Customer has only ${Number(check?.pointsBalance || 0)} points available`,
          null,
          'INSUFFICIENT_POINTS',
        );
      }
    } else {
      targetCustomer = updated;
    }

    if (_faultHook) {
      await _faultHook('after_adj_balance_update', { customer: targetCustomer });
    }
  }

  const txn = await appendIdempotentLoyaltyTxn({
    organizationId: org,
    storeId: null,
    customerId: targetCustomer._id,
    saleId: null,
    billNumber: '',
    idempotencyKey: parsed.idempotencyKey,
    payloadHash: parsed.payloadHash,
    type: parsed.type,
    pointsDelta: parsed.signedDelta,
    balanceAfter: Number(targetCustomer.pointsBalance || 0),
    reason: parsed.reason,
    actorId: user._id,
    actorName: user.name,
    actorRole: user.role,
    at: new Date(),
  });

  if (_faultHook) {
    await _faultHook('after_adj_ledger', { customer: targetCustomer, txn });
  }

  await markLoyaltyOpFinalized(org, targetCustomer._id, adjKey, null, parsed.type);
  await pruneFinalizedLoyaltyOps(org, targetCustomer._id);

  await appendIdempotentAudit({
    organizationId: org,
    storeId: null,
    action: 'retail.loyalty.adjusted',
    stockBucket: 'none',
    referenceType: 'customer',
    referenceId: targetCustomer._id,
    idempotencyKey: `audit:loyalty:${parsed.idempotencyKey}`,
    actorId: user._id,
    actorName: user.name,
    actorRole: user.role,
    summary: `${parsed.signedDelta > 0 ? '+' : ''}${parsed.signedDelta} points for ${targetCustomer.name} (${parsed.reason})`,
    metadata: {
      customerId: String(targetCustomer._id),
      pointsDelta: parsed.signedDelta,
      balanceAfter: targetCustomer.pointsBalance,
    },
  }).catch(() => {});

  const statsMap = await aggregateCustomerSpendMap(org, user, [targetCustomer._id]);
  const fresh = await Customer.findOne({ _id: targetCustomer._id, organizationId: org });
  return {
    customer: customerView(fresh || targetCustomer, statsMap.get(String(targetCustomer._id)) || zeroStats()),
    transaction: loyaltyTxnView(txn),
    replayed: false,
  };
}
