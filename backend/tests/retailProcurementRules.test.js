import test from 'node:test';
import assert from 'node:assert/strict';
import StockMovement from '../src/models/StockMovement.js';
import {
  computeLineAmounts,
  computePoTotals,
  approvalRequiredRoleForTotal,
  assertCanDecidePo,
  validateGrnInput,
  applyGrnToPoItems,
  poView,
  receivablePoView,
  grnView,
} from '../src/utils/retailProcurementRules.js';

const poId = '000000000000000000000501';
const line1Id = '000000000000000000000601';
const line2Id = '000000000000000000000602';
const store1Id = '000000000000000000000301';
const store2Id = '000000000000000000000302';
const prod1Id = '000000000000000000000401';
const prod2Id = '000000000000000000000402';
const creatorId = '000000000000000000000201';
const submitterId = '000000000000000000000202';
const approverId = '000000000000000000000203';

test('computes fractional quantity and tax with exact BigInt half-up paise rounding', () => {
  // 120.500 kg * 6833 paise = 823376.5 -> rounds half-up to 823377 paise.
  // 5% (500 bps) of 823377 = 41168.85 -> 41169 paise.
  const line = computeLineAmounts(120.5, 6833, 500);
  assert.deepEqual(line, {
    lineSubtotalPaise: 823377,
    lineTaxPaise: 41169,
    lineTotalPaise: 864546,
  });

  // 0.333 kg * 10001 paise = 3330.333 -> 3330; 18% of 3330 = 599.4 -> 599.
  const line2 = computeLineAmounts(0.333, 10001, 1800);
  assert.deepEqual(line2, {
    lineSubtotalPaise: 3330,
    lineTaxPaise: 599,
    lineTotalPaise: 3929,
  });

  const totals = computePoTotals([line, line2]);
  assert.deepEqual(totals, {
    subtotalPaise: 826707,
    taxTotalPaise: 41768,
    grandTotalPaise: 868475,
  });
});

test('approval threshold evaluates grandTotalPaise including tax and enforces maker-checker', () => {
  assert.equal(approvalRequiredRoleForTotal(5000000), 'manager'); // Exactly INR 50,000
  assert.equal(approvalRequiredRoleForTotal(5000001), 'admin'); // INR 50,000.01 after tax

  const po = {
    status: 'pending_approval',
    storeId: store1Id,
    approvalRequiredRole: 'manager',
    createdBy: creatorId,
    submittedBy: submitterId,
  };

  assert.throws(() => assertCanDecidePo(po, { _id: creatorId, role: 'admin' }, 'approve', ''), /Maker-checker/);
  assert.throws(() => assertCanDecidePo(po, { _id: submitterId, role: 'admin' }, 'approve', ''), /Maker-checker/);
  assert.throws(() => assertCanDecidePo(po, { _id: approverId, role: 'manager', storeIds: [store2Id] }, 'approve', ''), /not authorized/);
  assert.doesNotThrow(() => assertCanDecidePo(po, { _id: approverId, role: 'manager', storeIds: [store1Id] }, 'approve', ''));
  assert.throws(() => assertCanDecidePo({ ...po, approvalRequiredRole: 'admin' }, { _id: approverId, role: 'manager', storeIds: [store1Id] }, 'approve', ''), /exceeds/);
  assert.doesNotThrow(() => assertCanDecidePo({ ...po, approvalRequiredRole: 'admin' }, { _id: approverId, role: 'admin' }, 'approve', ''));
});

test('validates expiry dates, future mfg dates, milli-unit remaining qty, and partial PO status', () => {
  const now = new Date('2026-12-08T06:00:00Z');
  const po = {
    _id: poId,
    status: 'ordered',
    items: [
      { _id: line1Id, productId: prod1Id, productName: 'Milk', sku: 'M1', unit: 'l', trackBatchExpiry: true, orderedQty: 10, unitCostPaise: 5400, taxRateBps: 500, acceptedQty: 0, damagedQty: 0, rejectedQty: 0 },
      { _id: line2Id, productId: prod2Id, productName: 'Rice', sku: 'R1', unit: 'kg', trackBatchExpiry: false, orderedQty: 10, unitCostPaise: 6000, taxRateBps: 0, acceptedQty: 0, damagedQty: 0, rejectedQty: 0 },
    ],
  };

  // Expired batch rejected
  assert.throws(() => validateGrnInput(po, {
    idempotencyKey: 'k1',
    receivedDate: '2026-12-08',
    items: [{ poLineId: line1Id, acceptedQty: 5, batches: [{ batchNumber: 'B1', expiryDate: '2026-12-07', acceptedQty: 5 }] }],
  }, now), /expired goods/i);

  // Future mfgDate rejected
  assert.throws(() => validateGrnInput(po, {
    idempotencyKey: 'k1',
    receivedDate: '2026-12-08',
    items: [{ poLineId: line1Id, acceptedQty: 5, batches: [{ batchNumber: 'B1', mfgDate: '2026-12-09', expiryDate: '2026-12-20', acceptedQty: 5 }] }],
  }, now), /manufacturing date/i);

  // expiryDate < mfgDate rejected (even when expiryDate >= receivedDate)
  assert.throws(() => validateGrnInput(po, {
    idempotencyKey: 'k1',
    receivedDate: '2026-12-05',
    items: [{ poLineId: line1Id, acceptedQty: 5, batches: [{ batchNumber: 'B1', mfgDate: '2026-12-07', expiryDate: '2026-12-06', acceptedQty: 5 }] }],
  }, now), /on or after manufacturing date/i);

  // Partial decimal receiving: 3.333 accepted + 0.667 damaged -> remaining 6.000 -> partially_received
  const validGrn = validateGrnInput(po, {
    idempotencyKey: 'k2',
    receivedDate: '2026-12-08',
    items: [{ poLineId: line2Id, acceptedQty: '3.333', damagedQty: '0.667', rejectedQty: '0' }],
  }, now);
  const partial = applyGrnToPoItems(po.items, validGrn.items);
  assert.equal(partial.status, 'partially_received');
  assert.equal(partial.items[1].acceptedQty, 3.333);
  assert.equal(partial.items[1].damagedQty, 0.667);

  // Over-receiving blocked
  const poPartial = { ...po, status: 'partially_received', items: partial.items };
  assert.throws(() => validateGrnInput(poPartial, {
    idempotencyKey: 'k3',
    receivedDate: '2026-12-08',
    items: [{ poLineId: line2Id, acceptedQty: '6.001' }],
  }, now), /exceeds remaining/);
});

test('price visibility strips costs for staff while giving assigned managers PO financial totals', () => {
  const po = {
    _id: poId,
    poNumber: 'RPO-2026-0001',
    storeId: store1Id,
    storeName: 'Main',
    storeCode: 'S1',
    vendorId: 'v1',
    vendorName: 'Dairy Co',
    status: 'pending_approval',
    approvalRequiredRole: 'manager',
    subtotalPaise: 54000,
    taxTotalPaise: 2700,
    grandTotalPaise: 56700,
    createdBy: creatorId,
    items: [{ _id: line1Id, productId: prod1Id, productName: 'Milk', sku: 'M1', unit: 'l', orderedQty: 10, unitCostPaise: 5400, taxRateBps: 500, lineTotalPaise: 56700 }],
  };

  const mgrPo = poView(po, { _id: approverId, role: 'manager', storeIds: [store1Id] });
  assert.equal(mgrPo.grandTotalPaise, 56700);
  assert.equal(mgrPo.items[0].unitCostPaise, 5400);

  const staffRec = receivablePoView(po, { _id: 'staff', role: 'employee', storeIds: [store1Id] });
  assert.equal('unitCostPaise' in staffRec.items[0], false);
  assert.equal('grandTotalPaise' in staffRec, false);

  const staffGrn = grnView({ _id: 'g1', items: [{ productName: 'Milk', unitCostPaise: 5400, taxRateBps: 500, acceptedQty: 5 }] }, { role: 'employee' });
  assert.equal('unitCostPaise' in staffGrn.items[0], false);
  const adminGrn = grnView({ _id: 'g1', items: [{ productName: 'Milk', unitCostPaise: 5400, taxRateBps: 500, acceptedQty: 5 }] }, { role: 'admin' });
  assert.equal(adminGrn.items[0].unitCostPaise, 5400);
});

test('StockMovement ledger blocks all update, replace, delete, non-new save, and bulk mutation operations', async () => {
  for (const op of ['updateOne', 'updateMany', 'findOneAndUpdate', 'replaceOne', 'deleteOne', 'deleteMany', 'findOneAndDelete', 'findOneAndReplace']) {
    await assert.rejects(StockMovement[op]({}, {}), /immutable and append-only/);
  }
  await assert.rejects(StockMovement.findByIdAndUpdate(poId, { $set: { quantityDelta: 99 } }), /immutable and append-only/);
  await assert.rejects(StockMovement.findByIdAndDelete(poId), /immutable and append-only/);
  const existingDoc = new StockMovement({
    organizationId: '000000000000000000000102',
    storeId: store1Id,
    productId: prod1Id,
    type: 'grn_receipt',
    quantityDelta: 5,
    unit: 'l',
    unitCostPaise: 5400,
    reason: 'Test',
    referenceType: 'grn',
    referenceId: poId,
    sourceLineKey: '0:0',
    actorId: creatorId,
    actorName: 'User',
    actorRole: 'procurement',
  });
  existingDoc.isNew = false;
  await assert.rejects(existingDoc.save(), /immutable and append-only/);
  await assert.rejects(StockMovement.bulkWrite([{ updateOne: { filter: {}, update: { $set: { quantityDelta: 99 } } } }]), /immutable and append-only/);
  await assert.rejects(StockMovement.bulkWrite([{ deleteMany: { filter: {} } }]), /immutable and append-only/);
});
