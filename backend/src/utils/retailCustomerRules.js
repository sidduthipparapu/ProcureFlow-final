import { HttpError } from './HttpError.js';
import { validId } from './retailMasterRules.js';
import { sha256Payload } from './retailInventoryRules.js';

export const DEFAULT_LOYALTY_RULES = Object.freeze({
  enabled: false,
  paisePerPointEarned: 10000, // 1 point per Rs. 100 net paid
  pointValuePaise: 100, // 1 point = Rs. 1 discount
  minRedeemPoints: 10,
  maxRedeemPercentBps: 5000, // Max 50% of bill total
});

export function resolveLoyaltyRules(orgDoc) {
  const raw = orgDoc?.retailLoyaltyRules;
  if (!raw || typeof raw !== 'object') {
    return { ...DEFAULT_LOYALTY_RULES };
  }
  return {
    enabled: raw.enabled === true,
    paisePerPointEarned: Number.isSafeInteger(raw.paisePerPointEarned) && raw.paisePerPointEarned >= 100
      ? raw.paisePerPointEarned
      : DEFAULT_LOYALTY_RULES.paisePerPointEarned,
    pointValuePaise: Number.isSafeInteger(raw.pointValuePaise) && raw.pointValuePaise >= 1
      ? raw.pointValuePaise
      : DEFAULT_LOYALTY_RULES.pointValuePaise,
    minRedeemPoints: Number.isSafeInteger(raw.minRedeemPoints) && raw.minRedeemPoints >= 1
      ? raw.minRedeemPoints
      : DEFAULT_LOYALTY_RULES.minRedeemPoints,
    maxRedeemPercentBps: Number.isInteger(raw.maxRedeemPercentBps) && raw.maxRedeemPercentBps >= 0 && raw.maxRedeemPercentBps <= 10000
      ? raw.maxRedeemPercentBps
      : DEFAULT_LOYALTY_RULES.maxRedeemPercentBps,
  };
}

export function normalizeMobile(raw) {
  if (typeof raw !== 'string' && typeof raw !== 'number') {
    throw new HttpError(400, 'Enter a valid customer mobile number');
  }
  let digits = String(raw).replace(/[\s\-()+]/g, '');
  if (!/^\d+$/.test(digits)) {
    throw new HttpError(400, 'Mobile number must contain only digits');
  }
  if (digits.length === 12 && digits.startsWith('91')) {
    digits = digits.slice(2);
  } else if (digits.length === 11 && digits.startsWith('0')) {
    digits = digits.slice(1);
  }
  if (digits.length < 10 || digits.length > 15) {
    throw new HttpError(400, 'Enter a valid 10-digit mobile number');
  }
  return digits;
}

export function validateCustomerFields(body, { partial = false } = {}) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new HttpError(400, 'Invalid customer payload');
  }
  const set = {};

  if (!partial || 'name' in body) {
    if (typeof body.name !== 'string') throw new HttpError(400, 'Enter a valid customer name');
    const name = body.name.trim();
    if (!name || name.length > 120) {
      throw new HttpError(400, 'Customer name must be 1–120 characters');
    }
    set.name = name;
    set.nameKey = name.toLowerCase();
  }

  if (!partial || 'mobile' in body) {
    const mobile = normalizeMobile(body.mobile);
    set.mobile = mobile;
    set.mobileKey = mobile;
  }

  if (!partial || 'notes' in body) {
    const notes = typeof body.notes === 'string' ? body.notes.trim().slice(0, 300) : '';
    set.notes = notes;
  }

  if ('active' in body) {
    if (typeof body.active !== 'boolean') {
      throw new HttpError(400, 'Invalid customer active status');
    }
    set.active = body.active;
  }

  if (partial && Object.keys(set).length === 0) {
    throw new HttpError(400, 'No customer updates provided');
  }
  return set;
}

export function validateLoyaltyRulesInput(body, current = DEFAULT_LOYALTY_RULES) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new HttpError(400, 'Invalid loyalty settings payload');
  }
  const enabled = 'enabled' in body ? body.enabled : current.enabled;
  if (typeof enabled !== 'boolean') {
    throw new HttpError(400, 'Loyalty enabled flag must be true or false');
  }

  const paisePerPointEarned = 'paisePerPointEarned' in body
    ? Number(body.paisePerPointEarned)
    : current.paisePerPointEarned;
  if (!Number.isSafeInteger(paisePerPointEarned) || paisePerPointEarned < 100 || paisePerPointEarned > 10000000) {
    throw new HttpError(400, 'Spend per earned point must be an integer between 100 paise (₹1) and 1,00,00,000 paise');
  }

  const pointValuePaise = 'pointValuePaise' in body
    ? Number(body.pointValuePaise)
    : current.pointValuePaise;
  if (!Number.isSafeInteger(pointValuePaise) || pointValuePaise < 1 || pointValuePaise > 100000) {
    throw new HttpError(400, 'Point value must be an integer between 1 and 1,00,000 paise');
  }

  const minRedeemPoints = 'minRedeemPoints' in body
    ? Number(body.minRedeemPoints)
    : current.minRedeemPoints;
  if (!Number.isSafeInteger(minRedeemPoints) || minRedeemPoints < 1 || minRedeemPoints > 100000) {
    throw new HttpError(400, 'Minimum redemption points must be an integer between 1 and 1,00,000');
  }

  const maxRedeemPercentBps = 'maxRedeemPercentBps' in body
    ? Number(body.maxRedeemPercentBps)
    : current.maxRedeemPercentBps;
  if (!Number.isSafeInteger(maxRedeemPercentBps) || maxRedeemPercentBps < 0 || maxRedeemPercentBps > 10000) {
    throw new HttpError(400, 'Maximum bill redemption must be between 0% and 100% (0–10000 bps)');
  }

  return {
    enabled,
    paisePerPointEarned,
    pointValuePaise,
    minRedeemPoints,
    maxRedeemPercentBps,
  };
}

export function computeMaxRedeemPoints(billTotalPaise, rules = DEFAULT_LOYALTY_RULES) {
  if (!Number.isSafeInteger(billTotalPaise) || billTotalPaise <= 0 || !rules.enabled || rules.pointValuePaise <= 0) {
    return 0;
  }
  const maxDiscountPaise = Number((BigInt(billTotalPaise) * BigInt(rules.maxRedeemPercentBps)) / 10000n);
  return Math.floor(maxDiscountPaise / rules.pointValuePaise);
}

export function computeLoyaltyPointsEarned(amountPayablePaise, rules = DEFAULT_LOYALTY_RULES) {
  if (!rules?.enabled || !Number.isSafeInteger(amountPayablePaise) || amountPayablePaise <= 0) {
    return 0;
  }
  return Math.floor(amountPayablePaise / rules.paisePerPointEarned);
}

export function normalizeAdjustmentIdempotencyKey(rawKey) {
  const key = typeof rawKey === 'string' ? rawKey.trim() : '';
  if (!key || key.length > 120 || !/^[A-Za-z0-9._:-]+$/.test(key)) {
    throw new HttpError(400, 'Valid adjustment idempotencyKey is required');
  }
  return key;
}

export function validateManualAdjustmentInput(customerId, body) {
  if (!validId(String(customerId || ''))) throw new HttpError(400, 'Invalid customer ID');
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new HttpError(400, 'Invalid loyalty adjustment payload');
  }

  const idempotencyKey = normalizeAdjustmentIdempotencyKey(body.idempotencyKey);

  let type = body.type;
  if (!type && body.direction) {
    type = body.direction === 'deduct' ? 'adjust_deduct' : body.direction === 'add' ? 'adjust_add' : null;
  }
  if (!['adjust_add', 'adjust_deduct'].includes(type)) {
    throw new HttpError(400, 'Adjustment type must be adjust_add or adjust_deduct');
  }

  const pointsNum = Number(body.points);
  if (!Number.isSafeInteger(pointsNum) || pointsNum < 1 || pointsNum > 1000000) {
    throw new HttpError(400, 'Points must be a whole number between 1 and 10,00,000');
  }

  const reason = typeof body.reason === 'string' ? body.reason.trim().slice(0, 300) : '';
  if (!reason) {
    throw new HttpError(400, 'Enter a reason for adjusting loyalty points');
  }

  const signedDelta = type === 'adjust_deduct' ? -pointsNum : pointsNum;
  const payloadHash = sha256Payload({
    customerId: String(customerId),
    type,
    points: pointsNum,
    reason,
  });

  return { idempotencyKey, type, points: pointsNum, signedDelta, reason, payloadHash };
}

export function customerView(doc, stats = null) {
  const obj = typeof doc.toObject === 'function' ? doc.toObject() : doc;
  return {
    _id: obj._id,
    organizationId: obj.organizationId,
    name: obj.name,
    mobile: obj.mobile,
    notes: obj.notes || '',
    active: obj.active !== false,
    pointsBalance: Number(obj.pointsBalance || 0),
    lifetimeEarnedPoints: Number(obj.lifetimeEarnedPoints || 0),
    lifetimeRedeemedPoints: Number(obj.lifetimeRedeemedPoints || 0),
    createdAt: obj.createdAt,
    updatedAt: obj.updatedAt,
    ...(stats ? {
      billsCount: Number(stats.billsCount || 0),
      totalSpentPaise: Number(stats.totalSpentPaise || 0),
      netPaidPaise: Number(stats.netPaidPaise || 0),
      totalLoyaltyDiscountPaise: Number(stats.totalLoyaltyDiscountPaise || 0),
      lastPurchaseDate: stats.lastPurchaseDate || null,
    } : {}),
  };
}

export function loyaltyTxnView(doc) {
  const obj = typeof doc.toObject === 'function' ? doc.toObject() : doc;
  return {
    _id: obj._id,
    storeId: obj.storeId || null,
    customerId: obj.customerId,
    saleId: obj.saleId || null,
    billNumber: obj.billNumber || '',
    type: obj.type,
    pointsDelta: Number(obj.pointsDelta || 0),
    balanceAfter: Number(obj.balanceAfter || 0),
    reason: obj.reason || '',
    actorName: obj.actorName,
    actorRole: obj.actorRole,
    at: obj.at,
  };
}
