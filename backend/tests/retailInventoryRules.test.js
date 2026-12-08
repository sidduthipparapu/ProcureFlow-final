import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import {
  redactCostFieldsForRole,
  buildUnitSafeSummary,
  allocateLotsForDeduction,
  buildTransferReceiptAllocations,
  classifyLotExpiry,
  roundCostPaiseFromMilli,
  canonicalGuardPairs,
  validateAdjustmentInput,
} from '../src/utils/retailInventoryRules.js';
import { lineRemainingMilli } from '../src/utils/retailProcurementRules.js';
import StockMovement from '../src/models/StockMovement.js';
import RetailAuditEvent from '../src/models/RetailAuditEvent.js';
import InventoryLot from '../src/models/InventoryLot.js';

const oid = hex => new mongoose.Types.ObjectId(hex.padStart(24, '0'));

test('redactCostFieldsForRole recursively strips nested cost fields for manager & employee', () => {
  const sample = {
    valuationPaise: 50000,
    nested: { unitCostPaise: 1200, estimatedCostImpactPaise: 2400 },
    items: [
      { sku: 'SKU-1', availableQty: 10, unitCostPaise: 500, lineCostPaise: 5000 },
    ],
    error: { totalCostPaise: 9000, message: 'Cost hidden' },
  };

  const adminView = redactCostFieldsForRole(sample, 'admin');
  assert.equal(adminView.valuationPaise, 50000);

  const buyerView = redactCostFieldsForRole(sample, 'procurement');
  assert.equal(buyerView.nested.unitCostPaise, 1200);

  for (const role of ['manager', 'employee']) {
    const redacted = redactCostFieldsForRole(sample, role);
    assert.equal('valuationPaise' in redacted, false);
    assert.equal('unitCostPaise' in redacted.nested, false);
    assert.equal('estimatedCostImpactPaise' in redacted.nested, false);
    assert.equal('unitCostPaise' in redacted.items[0], false);
    assert.equal('lineCostPaise' in redacted.items[0], false);
    assert.equal('totalCostPaise' in redacted.error, false);
    assert.equal(redacted.items[0].sku, 'SKU-1');
    assert.equal(redacted.error.message, 'Cost hidden');
  }
});

test('Unit-safe KPI summary groups incompatible units separately and excludes pending/expired from sellable', () => {
  const s1 = oid('a1');
  const pKg = oid('b1');
  const pPcs = oid('b2');
  const today = '2026-12-08';

  const summary = buildUnitSafeSummary([
    { storeId: s1, productId: pKg, unit: 'kg', status: 'active', quantityOnHandMilli: 12500, unitCostPaise: 10000, expiryDate: '2026-12-20' },
    { storeId: s1, productId: pKg, unit: 'kg', status: 'pending_grn', quantityOnHandMilli: 5000, unitCostPaise: 10000, expiryDate: null },
    { storeId: s1, productId: pKg, unit: 'kg', status: 'pending_commit', quantityOnHandMilli: 5000, unitCostPaise: 10000, expiryDate: null },
    { storeId: s1, productId: pKg, unit: 'kg', status: 'active', quantityOnHandMilli: 3000, unitCostPaise: 10000, expiryDate: '2026-12-01' }, // expired
    { storeId: s1, productId: pPcs, unit: 'pcs', status: 'active', quantityOnHandMilli: 40000, unitCostPaise: 2000, expiryDate: null },
    { storeId: s1, productId: pPcs, unit: 'pcs', status: 'quarantined', quantityOnHandMilli: 2000, unitCostPaise: 2000, expiryDate: null },
  ], today, 14);

  assert.equal(summary.totalActiveSkus, 2);
  assert.equal(summary.expiringSoonLotCount, 1);
  assert.equal(summary.expiredLotCount, 1);
  assert.equal(summary.quarantinedLotCount, 1);
  assert.deepEqual(summary.totalsByUnit, [
    { unit: 'kg', sellableQty: 12.5, expiredQty: 3, quarantinedQty: 0 },
    { unit: 'pcs', sellableQty: 40, expiredQty: 0, quarantinedQty: 2 },
  ]);
  assert.equal(summary.valuationPaise, 125000 + 80000);
});

test('FEFO vs FIFO allocation selects earliest expiry first for tracked items and strictly prevents negative stock', () => {
  const lots = [
    { _id: oid('1'), batchNumber: 'LATE', expiryDate: new Date('2027-01-10'), receivedAt: new Date('2026-01-01'), quantityOnHandMilli: 5000, unitCostPaise: 100 },
    { _id: oid('2'), batchNumber: 'SOON', expiryDate: new Date('2026-12-15'), receivedAt: new Date('2026-02-01'), quantityOnHandMilli: 4000, unitCostPaise: 100 },
  ];

  const fefo = allocateLotsForDeduction(lots, 6000, true);
  assert.equal(fefo[0].batchNumber, 'SOON');
  assert.equal(fefo[0].qtyMilli, 4000);
  assert.equal(fefo[1].batchNumber, 'LATE');
  assert.equal(fefo[1].qtyMilli, 2000);

  const fifo = allocateLotsForDeduction(lots, 6000, false);
  assert.equal(fifo[0].batchNumber, 'LATE');
  assert.equal(fifo[0].qtyMilli, 5000);

  assert.throws(() => allocateLotsForDeduction(lots, 10000, true), /Insufficient sellable stock/);
});

test('TransferReceipt lot allocation validates shortageMilli bounds and batch reconciliation', () => {
  const lot1 = oid('c1');
  const lot2 = oid('c2');
  const transfer = {
    _id: oid('d1'),
    items: [{
      lineKey: '0',
      productId: oid('e1'),
      productName: 'Rice',
      sku: 'RICE-1',
      unit: 'kg',
      dispatchedQtyMilli: 100000,
      cumulativeReceivedQtyMilli: 60000,
      cumulativeDamagedQtyMilli: 0,
      cumulativeShortageQtyMilli: 0,
      dispatchedLots: [
        { lotAllocKey: '0:0', sourceLotId: lot1, batchNumber: 'B1', expiryDate: null, unitCostPaise: 5000, qtyMilli: 60000, receivedGoodMilli: 60000, receivedDamagedMilli: 0, shortageMilli: 0 },
        { lotAllocKey: '0:1', sourceLotId: lot2, batchNumber: 'B2', expiryDate: null, unitCostPaise: 5200, qtyMilli: 40000, receivedGoodMilli: 0, receivedDamagedMilli: 0, shortageMilli: 0 },
      ],
    }],
  };

  const rec = buildTransferReceiptAllocations(transfer, {
    idempotencyKey: 'trc-receipt-2',
    receivedDate: '2026-12-08',
    items: [{ lineKey: '0', receivedQty: 30, damagedQty: 5, shortageQty: 5 }],
  }, '2026-12-08');

  assert.equal(rec.items[0].lotAllocations.length, 1);
  assert.equal(rec.items[0].lotAllocations[0].lotAllocKey, '0:1');
  assert.equal(rec.items[0].lotAllocations[0].goodQtyMilli, 30000);
  assert.equal(rec.items[0].lotAllocations[0].damagedQtyMilli, 5000);
  assert.equal(rec.items[0].lotAllocations[0].shortageMilli, 5000);

  assert.throws(() => buildTransferReceiptAllocations(transfer, {
    idempotencyKey: 'trc-over-1',
    items: [{ lineKey: '0', receivedQty: 41, damagedQty: 0, shortageQty: 0 }],
  }, '2026-12-08'), /exceeds remaining in-transit/);
});

test('Canonical guard sorting, lineRemainingMilli, BigInt rounding, and RetailAuditEvent immutability hold', () => {
  const pairs = canonicalGuardPairs([
    { storeId: '0002', productId: '000b' },
    { storeId: '0001', productId: '000z' },
    { storeId: '0002', productId: '000b' },
    { storeId: '0001', productId: '000a' },
  ]);
  assert.deepEqual(pairs.map(p => p.key), ['0001:000a', '0001:000z', '0002:000b']);

  assert.equal(lineRemainingMilli({ orderedQty: 10.5, acceptedQty: 3.125, damagedQty: 0.25, rejectedQty: 0.125 }), 7000);
  assert.equal(roundCostPaiseFromMilli(333, 10000), 3330);
  assert.equal(classifyLotExpiry({ expiryDate: '2026-12-07' }, '2026-12-08', 14), 'expired');

  assert.throws(() => validateAdjustmentInput({
    idempotencyKey: 'adj-key-1234',
    storeId: oid('1').toString(),
    mode: 'manual_delta',
    reasonCode: 'found_stock',
    lines: [{ productId: oid('2').toString(), deltaQty: 1.5 }],
  }, 'admin', new Map([[oid('2').toString(), { sku: 'P1', name: 'Pack', unit: 'pack', active: true }]])), /whole number/i);

  assert.ok(RetailAuditEvent.schema.indexes().some(([idx, opts]) => idx.idempotencyKey === 1 && opts.unique));
  assert.ok(StockMovement.schema.indexes().some(([idx]) => idx.stockBucket === 1));
  assert.ok(InventoryLot.schema.indexes().some(([idx, opts]) => idx.sourceType === 1 && opts.partialFilterExpression?.sourceRefId));
});
