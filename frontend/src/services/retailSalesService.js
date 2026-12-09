import { api } from './api.js';

function toQuery(params = {}) {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== '' && v !== 'all') sp.set(k, String(v));
  }
  const s = sp.toString();
  return s ? `?${s}` : '';
}

export const fetchSales = params => api(`/retail/sales${toQuery(params)}`);
export const fetchSaleDetail = id => api(`/retail/sales/${id}`);
export const createPosSale = body => api('/retail/sales', { method: 'POST', body: JSON.stringify(body) });
export const reconcilePosSale = id => api(`/retail/sales/${id}/reconcile`, { method: 'POST', body: '{}' });

/**
 * Exact BigInt tax-inclusive calculation mirroring backend retailSaleRules.
 */
export function computePosLinePreview(qty, sellingPricePaise, taxRateBps = 0) {
  const qtyNum = Number(qty);
  if (!Number.isFinite(qtyNum) || qtyNum <= 0 || !Number.isFinite(sellingPricePaise) || sellingPricePaise < 0) {
    return { lineTaxablePaise: 0, lineTaxIncludedPaise: 0, lineAmountPaise: 0 };
  }
  const qtyMilli = Math.round(qtyNum * 1000);
  if (qtyMilli <= 0) return { lineTaxablePaise: 0, lineTaxIncludedPaise: 0, lineAmountPaise: 0 };

  const priceBig = BigInt(Math.round(sellingPricePaise));
  const rateBps = Math.max(0, Math.round(Number(taxRateBps || 0)));
  const lineAmountBig = (BigInt(qtyMilli) * priceBig + 500n) / 1000n;
  const denomBig = 10000n + BigInt(rateBps);
  const taxBig = rateBps > 0 ? (lineAmountBig * BigInt(rateBps) + denomBig / 2n) / denomBig : 0n;

  const lineAmountPaise = Number(lineAmountBig);
  const lineTaxIncludedPaise = Number(taxBig);
  return {
    lineTaxablePaise: lineAmountPaise - lineTaxIncludedPaise,
    lineTaxIncludedPaise,
    lineAmountPaise,
  };
}

export function computePosCartPreview(lines = []) {
  let billTotalPaise = 0;
  let billTaxPaise = 0;
  for (const line of lines) {
    const calc = computePosLinePreview(line.qty, line.sellingPricePaise, line.taxRateBps);
    billTotalPaise += calc.lineAmountPaise;
    billTaxPaise += calc.lineTaxIncludedPaise;
  }
  return {
    billSubtotalPaise: billTotalPaise - billTaxPaise,
    billTaxPaise,
    billTotalPaise,
  };
}

/**
 * Blocks POS checkout if customer search or Quick Add fields have unsaved text
 * while no customer has been selected/attached.
 */
export function validatePosCustomerAttachment({
  selectedCustomer = null,
  customerSearch = '',
  quickCustName = '',
  quickCustMobile = '',
} = {}) {
  if (selectedCustomer?._id) return '';
  if (String(quickCustName || '').trim() || String(quickCustMobile || '').trim()) {
    return 'Click "Save & attach" to link the new customer, or clear/cancel Quick add for a Walk-in bill.';
  }
  if (String(customerSearch || '').trim()) {
    return 'Select a matching customer from the list, or clear customer search for a Walk-in bill.';
  }
  return '';
}

/**
 * When staff presses Enter in POS customer search, selects either an exact
 * mobile/name match or the single matching customer instead of submitting checkout.
 */
export function findMatchingCustomerOnEnter(rawQuery, results = []) {
  if (!Array.isArray(results) || results.length === 0) return null;
  if (results.length === 1) return results[0];
  const q = String(rawQuery || '').trim().toLowerCase();
  if (!q) return null;
  const digits = q.replace(/\D+/g, '');
  if (digits.length >= 10) {
    const byMobile = results.find(c => String(c.mobile || '').replace(/\D+/g, '') === digits);
    if (byMobile) return byMobile;
  }
  const exactNames = results.filter(c => String(c.name || '').trim().toLowerCase() === q);
  return exactNames.length === 1 ? exactNames[0] : null;
}
