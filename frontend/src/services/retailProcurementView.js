export const STORE_MANAGER_LIMIT_PAISE = 5000000;

export function poStatusLabel(status) {
  const labels = {
    draft: 'Draft',
    pending_approval: 'Pending approval',
    ordered: 'Ordered',
    partially_received: 'Partially received',
    received: 'Received',
    rejected: 'Rejected',
    cancelled: 'Cancelled',
  };
  return labels[status] || status;
}

export function poStatusPillClass(status) {
  if (status === 'received' || status === 'ordered') return 'request-approved';
  if (status === 'rejected' || status === 'cancelled') return 'request-rejected';
  return 'request-pending';
}

export function computeLinePreview(orderedQty, unitCost, taxPercent = '0') {
  const qtyNum = Number(orderedQty);
  const costNum = Number(unitCost);
  const taxNum = Number(taxPercent || 0);
  if (!Number.isFinite(qtyNum) || qtyNum <= 0 || !Number.isFinite(costNum) || costNum < 0 || !Number.isFinite(taxNum) || taxNum < 0) {
    return { lineSubtotalPaise: 0, lineTaxPaise: 0, lineTotalPaise: 0 };
  }
  const milliQty = Math.round(qtyNum * 1000);
  const unitCostPaise = Math.round(costNum * 100);
  const taxBps = Math.round(taxNum * 100);
  const lineSubtotalPaise = Math.round((milliQty * unitCostPaise) / 1000);
  const lineTaxPaise = Math.round((lineSubtotalPaise * taxBps) / 10000);
  return {
    lineSubtotalPaise,
    lineTaxPaise,
    lineTotalPaise: lineSubtotalPaise + lineTaxPaise,
  };
}

export function computePoPreview(lines = []) {
  let subtotalPaise = 0;
  let taxTotalPaise = 0;
  for (const line of lines) {
    const calc = computeLinePreview(line.orderedQty, line.unitCost, line.taxPercent);
    subtotalPaise += calc.lineSubtotalPaise;
    taxTotalPaise += calc.lineTaxPaise;
  }
  const grandTotalPaise = subtotalPaise + taxTotalPaise;
  return {
    subtotalPaise,
    taxTotalPaise,
    grandTotalPaise,
    requiresAdminApproval: grandTotalPaise > STORE_MANAGER_LIMIT_PAISE,
  };
}

export function batchAcceptedTotal(batches = []) {
  const milli = batches.reduce((sum, b) => sum + Math.round((Number(b.acceptedQty) || 0) * 1000), 0);
  return Math.round(milli) / 1000;
}

export function newIdempotencyKey() {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return `grn-${globalThis.crypto.randomUUID()}`;
  }
  return `grn-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export function todayIndiaIso() {
  return new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}
