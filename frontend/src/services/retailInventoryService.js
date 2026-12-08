import { api } from './api.js';
import { canViewCost } from './retailMasterView.js';

export function newOpKey(prefix = 'op') {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return `${prefix}-${globalThis.crypto.randomUUID()}`;
  }
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export function formatUnitTotals(totalsByUnit = []) {
  if (!Array.isArray(totalsByUnit) || totalsByUnit.length === 0) return '0 units';
  return totalsByUnit.map(u => `${u.sellableQty} ${u.unit}`).join(' · ');
}

export function statusPillClass(status) {
  if (['completed', 'received', 'active', 'covered_by_confirmed'].includes(status)) return 'request-approved';
  if (['rejected', 'cancelled', 'expired', 'stale_conflict', 'failed', 'needs_draft'].includes(status)) return 'request-rejected';
  return 'request-pending';
}

export function statusLabel(status) {
  const labels = {
    pending_approval: 'Pending approval',
    stale_conflict: 'Stale conflict',
    processing: 'Processing',
    completed: 'Completed',
    rejected: 'Rejected',
    approved: 'Approved',
    dispatching: 'Dispatching',
    in_transit: 'In transit',
    received: 'Received',
    received_with_variance: 'Received w/ variance',
    cancelled: 'Cancelled',
    active: 'Active',
    quarantined: 'Quarantined',
    depleted: 'Depleted',
    needs_draft: 'Reorder needed',
    covered_by_draft: 'Draft PO open',
    covered_by_confirmed: 'Incoming PO/Trf',
  };
  return labels[status] || status;
}

export function canSeeInventoryCost(role) {
  return canViewCost(role);
}

export function canCreateReplenishmentPo(role) {
  return ['admin', 'procurement'].includes(role);
}

function toQuery(params = {}) {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== '' && v !== 'all') sp.set(k, String(v));
  }
  const s = sp.toString();
  return s ? `?${s}` : '';
}

export const fetchSummary = params => api(`/retail/inventory/summary${toQuery(params)}`);
export const fetchStock = params => api(`/retail/inventory/stock${toQuery(params)}`);
export const fetchLots = params => api(`/retail/inventory/lots${toQuery(params)}`);
export const fetchExpiring = params => api(`/retail/inventory/expiring${toQuery(params)}`);
export const fetchAuditEvents = params => api(`/retail/inventory/audit${toQuery(params)}`);
export const quarantineLot = (id, body) => api(`/retail/inventory/lots/${id}/quarantine`, { method: 'POST', body: JSON.stringify(body) });
export const releaseLot = (id, body) => api(`/retail/inventory/lots/${id}/release`, { method: 'POST', body: JSON.stringify(body) });

export const fetchMovements = params => api(`/retail/movements${toQuery(params)}`);

export const fetchAdjustments = params => api(`/retail/adjustments${toQuery(params)}`);
export const createAdjustment = body => api('/retail/adjustments', { method: 'POST', body: JSON.stringify(body) });
export const approveAdjustment = (id, body = {}) => api(`/retail/adjustments/${id}/approve`, { method: 'POST', body: JSON.stringify(body) });
export const rejectAdjustment = (id, reason) => api(`/retail/adjustments/${id}/reject`, { method: 'POST', body: JSON.stringify({ reason }) });
export const reconcileAdjustmentConflict = (id, body) => api(`/retail/adjustments/${id}/reconcile-conflict`, { method: 'POST', body: JSON.stringify(body) });
export const reconcileAdjustment = id => api(`/retail/adjustments/${id}/reconcile`, { method: 'POST', body: '{}' });

export const fetchTransfers = params => api(`/retail/transfers${toQuery(params)}`);
export const fetchTransferDetail = id => api(`/retail/transfers/${id}`);
export const createTransfer = body => api('/retail/transfers', { method: 'POST', body: JSON.stringify(body) });
export const approveTransfer = id => api(`/retail/transfers/${id}/approve`, { method: 'POST', body: '{}' });
export const dispatchTransfer = (id, idempotencyKey) => api(`/retail/transfers/${id}/dispatch`, { method: 'POST', body: JSON.stringify({ idempotencyKey }) });
export const receiveTransfer = (id, body) => api(`/retail/transfers/${id}/receive`, { method: 'POST', body: JSON.stringify(body) });
export const cancelTransfer = (id, reason) => api(`/retail/transfers/${id}/cancel`, { method: 'POST', body: JSON.stringify({ reason }) });
export const reconcileTransfer = id => api(`/retail/transfers/${id}/reconcile`, { method: 'POST', body: '{}' });
export const reconcileTransferReceipt = receiptId => api(`/retail/transfer-receipts/${receiptId}/reconcile`, { method: 'POST', body: '{}' });

export const fetchWastage = params => api(`/retail/wastage${toQuery(params)}`);
export const createWastage = body => api('/retail/wastage', { method: 'POST', body: JSON.stringify(body) });
export const approveWastage = (id, body = {}) => api(`/retail/wastage/${id}/approve`, { method: 'POST', body: JSON.stringify(body) });
export const rejectWastage = (id, reason) => api(`/retail/wastage/${id}/reject`, { method: 'POST', body: JSON.stringify({ reason }) });
export const reconcileWastage = id => api(`/retail/wastage/${id}/reconcile`, { method: 'POST', body: '{}' });

export const fetchReplenishment = params => api(`/retail/replenishment${toQuery(params)}`);
export const createReplenishmentDraftPo = body => api('/retail/replenishment/create-draft-po', { method: 'POST', body: JSON.stringify(body) });
export const updateReplenishmentDraftPo = (poId, body) => api(`/retail/replenishment/draft-pos/${poId}`, { method: 'PUT', body: JSON.stringify(body) });
