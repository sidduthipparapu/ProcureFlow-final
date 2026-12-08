import test from 'node:test';
import assert from 'node:assert/strict';
import {
  poStatusLabel,
  poStatusPillClass,
  computeLinePreview,
  computePoPreview,
  batchAcceptedTotal,
  newIdempotencyKey,
} from '../src/services/retailProcurementView.js';

test('formats PO status labels and pill classes', () => {
  assert.equal(poStatusLabel('partially_received'), 'Partially received');
  assert.equal(poStatusPillClass('ordered'), 'request-approved');
  assert.equal(poStatusPillClass('rejected'), 'request-rejected');
  assert.equal(poStatusPillClass('pending_approval'), 'request-pending');
});

test('computes multi-line PO totals and ₹50,000 approval threshold accurately', () => {
  const l1 = computeLinePreview('10', '4500', '5');
  assert.deepEqual(l1, { lineSubtotalPaise: 4500000, lineTaxPaise: 225000, lineTotalPaise: 4725000 });

  const under = computePoPreview([{ orderedQty: '10', unitCost: '4500', taxPercent: '5' }]);
  assert.equal(under.grandTotalPaise, 4725000);
  assert.equal(under.requiresAdminApproval, false);

  const over = computePoPreview([
    { orderedQty: '10', unitCost: '4500', taxPercent: '5' },
    { orderedQty: '10', unitCost: '300', taxPercent: '0' },
  ]);
  assert.equal(over.grandTotalPaise, 5025000);
  assert.equal(over.requiresAdminApproval, true);
});

test('sums decimal batch quantities and generates distinct idempotency keys', () => {
  assert.equal(batchAcceptedTotal([{ acceptedQty: '1.25' }, { acceptedQty: '2.125' }]), 3.375);
  assert.notEqual(newIdempotencyKey(), newIdempotencyKey());
});
