import { api } from './api.js';

function toQuery(params = {}) {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== '' && v !== 'all') sp.set(k, String(v));
  }
  const s = sp.toString();
  return s ? `?${s}` : '';
}

export const fetchLoyaltySettings = () => api('/retail/loyalty/settings');
export const updateLoyaltySettings = body => api('/retail/loyalty/settings', { method: 'PUT', body: JSON.stringify(body) });

export const fetchCustomers = params => api(`/retail/customers${toQuery(params)}`);
export const fetchCustomerDetail = (id, params = {}) => api(`/retail/customers/${id}${toQuery(params)}`);
export const createCustomer = body => api('/retail/customers', { method: 'POST', body: JSON.stringify(body) });
export const updateCustomer = (id, body) => api(`/retail/customers/${id}`, { method: 'PATCH', body: JSON.stringify(body) });
export const adjustCustomerPoints = (id, body) => api(`/retail/customers/${id}/points`, { method: 'POST', body: JSON.stringify(body) });

export function computeLoyaltyCheckoutPreview({
  billTotalPaise = 0,
  pointsBalance = 0,
  redeemPoints = 0,
  loyaltyRules = null,
  hasCustomer = false,
}) {
  const enabled = loyaltyRules?.enabled === true;
  const paisePerPointEarned = Number(loyaltyRules?.paisePerPointEarned || 10000);
  const pointValuePaise = Number(loyaltyRules?.pointValuePaise || 100);
  const minRedeemPoints = Number(loyaltyRules?.minRedeemPoints || 10);
  const maxRedeemPercentBps = Number(loyaltyRules?.maxRedeemPercentBps ?? 5000);

  if (!hasCustomer || !enabled || billTotalPaise <= 0) {
    return {
      enabled,
      maxRedeemablePoints: 0,
      loyaltyDiscountPaise: 0,
      amountPayablePaise: Math.max(0, billTotalPaise),
      expectedPointsEarned: 0,
      validationError: '',
    };
  }

  const maxDiscountPaise = Number((BigInt(billTotalPaise) * BigInt(maxRedeemPercentBps)) / 10000n);
  const maxByBill = Math.floor(maxDiscountPaise / pointValuePaise);
  const maxRedeemablePoints = Math.max(0, Math.min(Number(pointsBalance || 0), maxByBill));

  const reqPts = Number(redeemPoints || 0);
  let validationError = '';
  if (reqPts !== 0) {
    if (!Number.isInteger(reqPts) || reqPts < 0) {
      validationError = 'Enter a whole number of points';
    } else if (reqPts < minRedeemPoints) {
      validationError = `Minimum redemption is ${minRedeemPoints} points`;
    } else if (reqPts > maxByBill) {
      validationError = `Max ${maxByBill} points (${maxRedeemPercentBps / 100}% of bill)`;
    } else if (reqPts > Number(pointsBalance || 0)) {
      validationError = `Only ${pointsBalance} points available`;
    }
  }

  const validPts = !validationError && reqPts > 0 ? reqPts : 0;
  const loyaltyDiscountPaise = validPts * pointValuePaise;
  const amountPayablePaise = billTotalPaise - loyaltyDiscountPaise;
  const expectedPointsEarned = Math.floor(amountPayablePaise / paisePerPointEarned);

  return {
    enabled,
    maxRedeemablePoints,
    loyaltyDiscountPaise,
    amountPayablePaise,
    expectedPointsEarned,
    validationError,
  };
}
