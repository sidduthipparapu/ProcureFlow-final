import Store from '../models/Store.js';
import Product from '../models/Product.js';
import InventoryLot from '../models/InventoryLot.js';
import StockMovement from '../models/StockMovement.js';
import StockAdjustment from '../models/StockAdjustment.js';
import WastageRecord from '../models/WastageRecord.js';
import QuarantineOperation from '../models/QuarantineOperation.js';
import { HttpError } from '../utils/HttpError.js';
import { validId, hasStoreAccess } from '../utils/retailMasterRules.js';
import { fromMilliUnits, toMilliUnits, indiaToday } from '../utils/retailProcurementRules.js';
import { nextSequenceNumber } from './retailProcurementService.js';
import { resolveOrgStoreId } from './retailMasterService.js';
import {
  acquireMutationGuards,
  releaseGuards,
  renewGuards,
  atomicDeductLot,
  upsertAndPromoteFencedLot,
  appendIdempotentMovement,
  appendIdempotentAudit,
  markLotDeductionFinalized,
} from './stockMutationGuardService.js';
import {
  normalizeIdempotencyKey,
  sha256Payload,
  requireMilliQuantity,
  allocateLotsForDeduction,
  validateAdjustmentInput,
  requiresAdjustmentApproval,
  validateWastageInput,
  validateQuarantineInput,
  isLotExpired,
  toIsoDay,
  redactCostFieldsForRole,
  roundCostPaiseFromMilli,
  storeScopedQuery,
} from '../utils/retailInventoryRules.js';

async function requireActiveStoreAndAccess(org, user, storeId) {
  if (!hasStoreAccess(user, storeId)) {
    throw new HttpError(403, 'You are not authorized for this store');
  }
  const store = await Store.findOne({ _id: storeId, organizationId: org });
  if (!store) throw new HttpError(404, 'Store not found');
  if (store.active === false) throw new HttpError(409, 'Store is inactive and cannot mutate stock');
  return store;
}

// ==========================================
// 1. QUARANTINE & RELEASE WORKFLOW
// ==========================================

export async function reconcileQuarantineOp(org, qop, { _faultHook = null } = {}) {
  if (qop.status === 'completed') return qop;

  const guardCtx = await acquireMutationGuards(
    org,
    [{ storeId: qop.storeId, productId: qop.productId }],
    { holderType: 'quarantine_op', holderId: qop._id, mode: 'mutate', _faultHook },
  );
  const lockedEpoch = guardCtx.epochs[`${qop.storeId}:${qop.productId}`];

  try {
    qop.lockToken = guardCtx.lockToken;
    qop.lockedEpoch = lockedEpoch;
    await qop.save();

    const parentLot = await InventoryLot.findOne({ _id: qop.lotId, organizationId: org, storeId: qop.storeId });
    if (!parentLot) throw new HttpError(404, 'Inventory lot not found');

    if (qop.action === 'quarantine_full') {
      if (!qop.lotUpdated) {
        if (parentLot.status !== 'quarantined') {
          const updated = await InventoryLot.findOneAndUpdate(
            {
              _id: parentLot._id,
              organizationId: org,
              storeId: qop.storeId,
              status: 'active',
              quantityOnHandMilli: { $gte: qop.quantityMilli },
              fenceEpoch: { $lte: lockedEpoch },
            },
            {
              $set: {
                status: 'quarantined',
                fenceEpoch: lockedEpoch,
                quarantinedAt: qop.createdAt || new Date(),
                quarantinedBy: qop.actorId,
                quarantineReason: qop.reason,
                quarantineNotes: qop.notes || '',
              },
            },
            { new: true },
          );
          if (!updated) {
            const check = await InventoryLot.findById(parentLot._id).lean();
            if (!check || check.status !== 'quarantined') {
              throw new HttpError(409, 'Lot could not be quarantined under current guard epoch', null, 'GUARD_FENCE_LOST');
            }
          }
        }
        qop.lotUpdated = true;
        await qop.save();
        if (_faultHook) await _faultHook('after_quarantine_lot_update', { qop });
      }

      if (!qop.movementsDone) {
        const now = new Date();
        await appendIdempotentMovement({
          organizationId: org,
          storeId: qop.storeId,
          productId: qop.productId,
          lotId: parentLot._id,
          type: 'quarantine_hold',
          stockBucket: 'sellable',
          quantityDeltaMilli: -qop.quantityMilli,
          unit: parentLot.unit,
          unitCostPaise: Number(parentLot.unitCostPaise || 0),
          reason: `Quarantine ${qop.operationNumber}: moved out of sellable stock (${qop.reason})`,
          referenceType: 'quarantine_op',
          referenceId: qop._id,
          sourceLineKey: '0:sellable_out',
          actorId: qop.actorId,
          actorName: qop.actorName,
          actorRole: qop.actorRole,
          at: now,
        });
        await appendIdempotentMovement({
          organizationId: org,
          storeId: qop.storeId,
          productId: qop.productId,
          lotId: parentLot._id,
          type: 'quarantine_hold',
          stockBucket: 'quarantined',
          quantityDeltaMilli: qop.quantityMilli,
          unit: parentLot.unit,
          unitCostPaise: Number(parentLot.unitCostPaise || 0),
          reason: `Quarantine ${qop.operationNumber}: held as quarantined (non-sellable)`,
          referenceType: 'quarantine_op',
          referenceId: qop._id,
          sourceLineKey: '0:quarantine_in',
          actorId: qop.actorId,
          actorName: qop.actorName,
          actorRole: qop.actorRole,
          at: now,
        });
        qop.movementsDone = true;
        await qop.save();
        if (_faultHook) await _faultHook('after_quarantine_movements', { qop });
      }

      if (!qop.auditDone) {
        await appendIdempotentAudit({
          organizationId: org,
          storeId: qop.storeId,
          productId: qop.productId,
          lotId: parentLot._id,
          action: 'retail.lot.quarantined',
          stockBucket: 'quarantined',
          referenceType: 'quarantine_op',
          referenceId: qop._id,
          idempotencyKey: `audit:${qop._id}:quarantined`,
          actorId: qop.actorId,
          actorName: qop.actorName,
          actorRole: qop.actorRole,
          summary: `Full lot quarantined (${fromMilliUnits(qop.quantityMilli)} ${parentLot.unit}) — ${qop.reason}`,
          metadata: { operationNumber: qop.operationNumber, quantity: fromMilliUnits(qop.quantityMilli), unit: parentLot.unit },
        });
        qop.auditDone = true;
        await qop.save();
      }
    } else if (qop.action === 'quarantine_split') {
      if (!qop.lotUpdated) {
        await atomicDeductLot({
          organizationId: org,
          storeId: qop.storeId,
          lotId: parentLot._id,
          deductMilli: qop.quantityMilli,
          opKey: qop.opKey,
          refType: 'quarantine_split',
          refId: qop._id,
          allowedStatuses: ['active'],
          lockedEpoch,
        });
        qop.lotUpdated = true;
        await qop.save();
        if (_faultHook) await _faultHook('after_quarantine_split_deduct', { qop });
      }

      if (!qop.childLotPromoted || !qop.childLotId) {
        await renewGuards(org, guardCtx.guards, guardCtx.lockToken);
        const { lot: child } = await upsertAndPromoteFencedLot({
          organizationId: org,
          storeId: qop.storeId,
          productId: qop.productId,
          sourceType: 'quarantine_split',
          sourceRefId: qop._id,
          sourceLineKey: qop.childSourceLineKey || '0',
          parentLotId: parentLot._id,
          unit: parentLot.unit,
          unitCostPaise: Number(parentLot.unitCostPaise || 0),
          qtyMilli: qop.quantityMilli,
          batchNumber: parentLot.batchNumber || '',
          mfgDate: parentLot.mfgDate || null,
          expiryDate: parentLot.expiryDate || null,
          receivedAt: parentLot.receivedAt || new Date(),
          targetStatus: 'quarantined',
          quarantineMeta: {
            quarantinedAt: qop.createdAt || new Date(),
            quarantinedBy: qop.actorId,
            quarantineReason: qop.reason,
            quarantineNotes: qop.notes || '',
          },
          lockedEpoch,
          heldGuards: guardCtx.guards,
          lockToken: guardCtx.lockToken,
          _faultHook,
        });
        qop.childLotId = child._id;
        qop.childLotCreated = true;
        qop.childLotPromoted = true;
        await qop.save();
      }

      if (!qop.movementsDone) {
        const now = new Date();
        await appendIdempotentMovement({
          organizationId: org,
          storeId: qop.storeId,
          productId: qop.productId,
          lotId: parentLot._id,
          type: 'quarantine_hold',
          stockBucket: 'sellable',
          quantityDeltaMilli: -qop.quantityMilli,
          unit: parentLot.unit,
          unitCostPaise: Number(parentLot.unitCostPaise || 0),
          reason: `Quarantine split ${qop.operationNumber}: moved out of sellable stock (${qop.reason})`,
          referenceType: 'quarantine_op',
          referenceId: qop._id,
          sourceLineKey: '0:sellable_out',
          actorId: qop.actorId,
          actorName: qop.actorName,
          actorRole: qop.actorRole,
          at: now,
        });
        await appendIdempotentMovement({
          organizationId: org,
          storeId: qop.storeId,
          productId: qop.productId,
          lotId: qop.childLotId,
          type: 'quarantine_hold',
          stockBucket: 'quarantined',
          quantityDeltaMilli: qop.quantityMilli,
          unit: parentLot.unit,
          unitCostPaise: Number(parentLot.unitCostPaise || 0),
          reason: `Quarantine split ${qop.operationNumber}: split into quarantined lot (non-sellable)`,
          referenceType: 'quarantine_op',
          referenceId: qop._id,
          sourceLineKey: '0:quarantine_in',
          actorId: qop.actorId,
          actorName: qop.actorName,
          actorRole: qop.actorRole,
          at: now,
        });
        qop.movementsDone = true;
        await qop.save();
        if (_faultHook) await _faultHook('after_quarantine_movements', { qop });
      }

      if (!qop.auditDone) {
        await appendIdempotentAudit({
          organizationId: org,
          storeId: qop.storeId,
          productId: qop.productId,
          lotId: qop.childLotId,
          action: 'retail.lot.quarantine_split',
          stockBucket: 'quarantined',
          referenceType: 'quarantine_op',
          referenceId: qop._id,
          idempotencyKey: `audit:${qop._id}:quarantine_split`,
          actorId: qop.actorId,
          actorName: qop.actorName,
          actorRole: qop.actorRole,
          summary: `Partial quarantine split (${fromMilliUnits(qop.quantityMilli)} ${parentLot.unit}) from lot — ${qop.reason}`,
          metadata: { parentLotId: String(parentLot._id), childLotId: String(qop.childLotId), operationNumber: qop.operationNumber },
        });
        qop.auditDone = true;
        await qop.save();
      }
      await markLotDeductionFinalized(org, parentLot._id, qop.opKey);
    } else if (qop.action === 'release') {
      if (!qop.lotUpdated) {
        if (isLotExpired(parentLot)) {
          throw new HttpError(409, 'Expired quarantined lots cannot be released back to active sellable stock');
        }
        const updated = await InventoryLot.findOneAndUpdate(
          {
            _id: parentLot._id,
            organizationId: org,
            storeId: qop.storeId,
            status: 'quarantined',
            fenceEpoch: { $lte: lockedEpoch },
          },
          {
            $set: {
              status: 'active',
              fenceEpoch: lockedEpoch,
              quarantineNotes: qop.notes || parentLot.quarantineNotes || '',
            },
          },
          { new: true },
        );
        if (!updated) {
          const check = await InventoryLot.findById(parentLot._id).lean();
          if (!check || check.status !== 'active') {
            throw new HttpError(409, 'Quarantined lot could not be released', null, 'GUARD_FENCE_LOST');
          }
        }
        qop.lotUpdated = true;
        await qop.save();
      }

      if (!qop.movementsDone) {
        const now = new Date();
        await appendIdempotentMovement({
          organizationId: org,
          storeId: qop.storeId,
          productId: qop.productId,
          lotId: parentLot._id,
          type: 'quarantine_hold',
          stockBucket: 'quarantined',
          quantityDeltaMilli: -qop.quantityMilli,
          unit: parentLot.unit,
          unitCostPaise: Number(parentLot.unitCostPaise || 0),
          reason: `Release ${qop.operationNumber}: removed from quarantine`,
          referenceType: 'quarantine_op',
          referenceId: qop._id,
          sourceLineKey: '0:quarantine_out',
          actorId: qop.actorId,
          actorName: qop.actorName,
          actorRole: qop.actorRole,
          at: now,
        });
        await appendIdempotentMovement({
          organizationId: org,
          storeId: qop.storeId,
          productId: qop.productId,
          lotId: parentLot._id,
          type: 'quarantine_release',
          stockBucket: 'sellable',
          quantityDeltaMilli: qop.quantityMilli,
          unit: parentLot.unit,
          unitCostPaise: Number(parentLot.unitCostPaise || 0),
          reason: `Release ${qop.operationNumber}: returned to sellable stock`,
          referenceType: 'quarantine_op',
          referenceId: qop._id,
          sourceLineKey: '0:sellable_in',
          actorId: qop.actorId,
          actorName: qop.actorName,
          actorRole: qop.actorRole,
          at: now,
        });
        qop.movementsDone = true;
        await qop.save();
      }

      if (!qop.auditDone) {
        await appendIdempotentAudit({
          organizationId: org,
          storeId: qop.storeId,
          productId: qop.productId,
          lotId: parentLot._id,
          action: 'retail.lot.quarantine_released',
          stockBucket: 'sellable',
          referenceType: 'quarantine_op',
          referenceId: qop._id,
          idempotencyKey: `audit:${qop._id}:released`,
          actorId: qop.actorId,
          actorName: qop.actorName,
          actorRole: qop.actorRole,
          summary: `Quarantined lot released to sellable stock (${fromMilliUnits(qop.quantityMilli)} ${parentLot.unit})`,
          metadata: { operationNumber: qop.operationNumber },
        });
        qop.auditDone = true;
        await qop.save();
      }
    }

    qop.status = 'completed';
    qop.completedAt = new Date();
    qop.processingError = '';
    await qop.save();
    return qop;
  } catch (err) {
    if (err?.code === 'GUARD_OWNERSHIP_LOST' || err?.code === 'GUARD_FENCE_LOST') {
      qop.processingError = err.message;
      await qop.save().catch(() => {});
      throw err;
    }
    qop.processingError = String(err?.message || 'Quarantine operation failed').slice(0, 300);
    await qop.save().catch(() => {});
    throw err;
  } finally {
    await releaseGuards(org, guardCtx.guards, guardCtx.lockToken);
  }
}

export async function quarantineLot(org, user, lotId, body, opts = {}) {
  if (!validId(lotId)) throw new HttpError(400, 'Invalid inventory lot ID');
  const lot = await InventoryLot.findOne({ _id: lotId, organizationId: org });
  if (!lot) throw new HttpError(404, 'Inventory lot not found');
  await requireActiveStoreAndAccess(org, user, lot.storeId);

  const parsed = validateQuarantineInput(body, lot);
  const existing = await QuarantineOperation.findOne({ organizationId: org, idempotencyKey: parsed.idempotencyKey });
  if (existing) {
    if (existing.payloadHash !== parsed.payloadHash) {
      throw new HttpError(409, 'Idempotency key already used with a different quarantine payload', null, 'IDEMPOTENCY_KEY_REUSE_MISMATCH');
    }
    if (existing.status === 'completed') {
      return { operation: redactCostFieldsForRole(existing, user.role), replayed: true };
    }
    const done = await reconcileQuarantineOp(org, existing, opts);
    return { operation: redactCostFieldsForRole(done, user.role), replayed: false };
  }

  const operationNumber = await nextSequenceNumber(org, 'qrn', 'QRN');
  let qop;
  try {
    qop = await QuarantineOperation.create({
      organizationId: org,
      operationNumber,
      storeId: lot.storeId,
      productId: lot.productId,
      lotId: lot._id,
      action: parsed.action,
      quantityMilli: parsed.quantityMilli,
      reason: parsed.reason,
      notes: parsed.notes,
      idempotencyKey: parsed.idempotencyKey,
      payloadHash: parsed.payloadHash,
      opKey: `qop:${parsed.idempotencyKey}:${lot._id}`,
      status: 'processing',
      actorId: user._id,
      actorName: user.name,
      actorRole: user.role,
    });
  } catch (err) {
    if (err?.code === 11000) {
      const raced = await QuarantineOperation.findOne({ organizationId: org, idempotencyKey: parsed.idempotencyKey });
      if (raced) {
        if (raced.payloadHash !== parsed.payloadHash) {
          throw new HttpError(409, 'Idempotency key already used with a different quarantine payload', null, 'IDEMPOTENCY_KEY_REUSE_MISMATCH');
        }
        if (raced.status === 'completed') return { operation: redactCostFieldsForRole(raced, user.role), replayed: true };
        const done = await reconcileQuarantineOp(org, raced, opts);
        return { operation: redactCostFieldsForRole(done, user.role), replayed: false };
      }
    }
    throw err;
  }

  const completed = await reconcileQuarantineOp(org, qop, opts);
  return { operation: redactCostFieldsForRole(completed, user.role), replayed: false };
}

export async function releaseQuarantinedLot(org, user, lotId, body, opts = {}) {
  if (!['admin', 'manager'].includes(user.role)) {
    throw new HttpError(403, 'Only administrators or assigned store managers may release quarantined stock');
  }
  if (!validId(lotId)) throw new HttpError(400, 'Invalid inventory lot ID');
  const lot = await InventoryLot.findOne({ _id: lotId, organizationId: org });
  if (!lot) throw new HttpError(404, 'Inventory lot not found');
  await requireActiveStoreAndAccess(org, user, lot.storeId);

  if (lot.status !== 'quarantined') throw new HttpError(409, 'Only quarantined lots can be released');
  if (isLotExpired(lot)) throw new HttpError(409, 'Expired lots cannot be released back to sellable stock');

  const idempotencyKey = normalizeIdempotencyKey(body?.idempotencyKey, 'quarantine-release');
  const notes = typeof body?.notes === 'string' ? body.notes.trim().slice(0, 300) : '';
  const qtyMilli = Number.isSafeInteger(lot.quantityOnHandMilli) ? lot.quantityOnHandMilli : toMilliUnits(lot.quantityOnHand || 0);
  if (qtyMilli <= 0) throw new HttpError(409, 'Quarantined lot has zero remaining quantity');
  const payloadHash = sha256Payload({ action: 'release', lotId: String(lot._id), quantityMilli: qtyMilli, notes });

  const existing = await QuarantineOperation.findOne({ organizationId: org, idempotencyKey });
  if (existing) {
    if (existing.payloadHash !== payloadHash) {
      throw new HttpError(409, 'Idempotency key already used with a different release payload', null, 'IDEMPOTENCY_KEY_REUSE_MISMATCH');
    }
    if (existing.status === 'completed') return { operation: redactCostFieldsForRole(existing, user.role), replayed: true };
    const done = await reconcileQuarantineOp(org, existing, opts);
    return { operation: redactCostFieldsForRole(done, user.role), replayed: false };
  }

  const operationNumber = await nextSequenceNumber(org, 'qrn', 'QRN');
  let qop;
  try {
    qop = await QuarantineOperation.create({
      organizationId: org,
      operationNumber,
      storeId: lot.storeId,
      productId: lot.productId,
      lotId: lot._id,
      action: 'release',
      quantityMilli: qtyMilli,
      reason: lot.quarantineReason || 'quality_hold',
      notes,
      idempotencyKey,
      payloadHash,
      opKey: `qrel:${idempotencyKey}:${lot._id}`,
      status: 'processing',
      actorId: user._id,
      actorName: user.name,
      actorRole: user.role,
    });
  } catch (err) {
    if (err?.code === 11000) {
      const raced = await QuarantineOperation.findOne({ organizationId: org, idempotencyKey });
      if (raced) {
        if (raced.payloadHash !== payloadHash) {
          throw new HttpError(409, 'Idempotency key already used with a different release payload', null, 'IDEMPOTENCY_KEY_REUSE_MISMATCH');
        }
        if (raced.status === 'completed') return { operation: redactCostFieldsForRole(raced, user.role), replayed: true };
        const done = await reconcileQuarantineOp(org, raced, opts);
        return { operation: redactCostFieldsForRole(done, user.role), replayed: false };
      }
    }
    throw err;
  }

  const completed = await reconcileQuarantineOp(org, qop, opts);
  return { operation: redactCostFieldsForRole(completed, user.role), replayed: false };
}

export async function reconcileQuarantineById(org, user, opId, opts = {}) {
  if (!validId(opId)) throw new HttpError(400, 'Invalid quarantine operation ID');
  const qop = await QuarantineOperation.findOne({ _id: opId, organizationId: org });
  if (!qop) throw new HttpError(404, 'Quarantine operation not found');
  if (!hasStoreAccess(user, qop.storeId)) throw new HttpError(403, 'Not authorized for this store');
  const completed = await reconcileQuarantineOp(org, qop, opts);
  return redactCostFieldsForRole(completed, user.role);
}

// ==========================================
// 2. STOCK ADJUSTMENTS & CYCLE COUNTS
// ==========================================

async function loadSellableLotsForProduct(org, storeId, productId, targetLotId = null) {
  const todayIso = indiaToday();
  const q = {
    organizationId: org,
    storeId,
    productId,
    status: 'active',
    quantityOnHandMilli: { $gt: 0 },
    ...(targetLotId ? { _id: targetLotId } : {}),
  };
  const lots = await InventoryLot.find(q).lean();
  return lots.filter(l => !isLotExpired(l, todayIso));
}

export async function listAdjustments(org, user, query = {}) {
  const filter = storeScopedQuery(org, user, query.storeId);
  if (query.status && query.status !== 'all') filter.status = query.status;
  if (query.mode && query.mode !== 'all') filter.mode = query.mode;
  const rows = await StockAdjustment.find(filter).sort({ createdAt: -1 }).limit(100).lean();
  return redactCostFieldsForRole(rows, user.role);
}

export async function getAdjustmentDetail(org, user, id) {
  if (!validId(id)) throw new HttpError(400, 'Invalid adjustment ID');
  const adj = await StockAdjustment.findOne({ _id: id, organizationId: org }).lean();
  if (!adj) throw new HttpError(404, 'Stock adjustment not found');
  if (!hasStoreAccess(user, adj.storeId)) throw new HttpError(403, 'Not authorized for this store');
  return redactCostFieldsForRole(adj, user.role);
}

export async function reconcileAdjustment(org, adj, { actor = null, _faultHook = null } = {}) {
  if (adj.status === 'completed') return adj;
  if (['rejected', 'stale_conflict'].includes(adj.status)) return adj;

  const expectedEpochs = adj.mode === 'cycle_count'
    ? Object.fromEntries(adj.lines.map(l => [`${adj.storeId}:${l.productId}`, l.snapshotEpoch]))
    : null;

  let guardCtx;
  try {
    guardCtx = await acquireMutationGuards(
      org,
      adj.lines.map(l => ({ storeId: adj.storeId, productId: l.productId })),
      {
        holderType: 'adjustment',
        holderId: adj._id,
        mode: 'mutate',
        expectedEpochs: adj.processingStage === 'created' ? expectedEpochs : null,
        _faultHook,
      },
    );
  } catch (err) {
    if (err?.code === 'CYCLE_COUNT_STALE' && adj.mode === 'cycle_count') {
      const liveRows = [];
      for (const line of adj.lines) {
        const lots = await loadSellableLotsForProduct(org, adj.storeId, line.productId, line.targetLotId);
        const liveQtyMilli = lots.reduce((s, l) => s + l.quantityOnHandMilli, 0);
        liveRows.push({
          sku: line.sku,
          snapshotExpectedQty: fromMilliUnits(line.expectedQtyMilli || 0),
          liveExpectedQty: fromMilliUnits(liveQtyMilli),
        });
      }
      adj.status = 'stale_conflict';
      adj.conflictDetails = {
        detectedAt: new Date(),
        reason: err.message,
        lines: liveRows,
      };
      await adj.save();
      throw new HttpError(409, err.message, { adjustment: adj }, 'CYCLE_COUNT_STALE');
    }
    throw err;
  }

  let lostGuard = false;
  try {
    adj.lockToken = guardCtx.lockToken;
    adj.lockedEpochs = guardCtx.epochs;
    adj.status = 'processing';
    if (adj.processingStage === 'created') adj.processingStage = 'applying_lots';

    // Plan allocations once on first execution, preserving existing allocations on resume!
    for (const line of adj.lines) {
      if (line.deltaQtyMilli === 0) continue;
      if (Array.isArray(line.lotAllocations) && line.lotAllocations.length > 0) continue;

      if (line.deltaQtyMilli > 0) {
        if (!line.expectedNewLotSourceKey) line.expectedNewLotSourceKey = `${line.lineKey}:gain`;
        line.lotAllocations = [{
          allocKey: line.expectedNewLotSourceKey,
          opKey: `adj:${adj._id}:${line.lineKey}:in`,
          lotId: null,
          batchNumber: line.batchNumber || '',
          expiryDate: line.expiryDate || null,
          qtyMilli: line.deltaQtyMilli,
          unitCostPaise: line.unitCostPaise,
          lotApplied: false,
          lotPromoted: false,
          movementDone: false,
        }];
      } else {
        const sellableLots = await loadSellableLotsForProduct(org, adj.storeId, line.productId, line.targetLotId);
        const picked = allocateLotsForDeduction(sellableLots, Math.abs(line.deltaQtyMilli), line.trackBatchExpiry);
        line.lotAllocations = picked.map((p, k) => ({
          allocKey: `${line.lineKey}:${k}`,
          opKey: `adj:${adj._id}:${line.lineKey}:${p.lotId}`,
          lotId: p.lotId,
          batchNumber: p.batchNumber,
          expiryDate: p.expiryDate,
          qtyMilli: p.qtyMilli,
          unitCostPaise: p.unitCostPaise,
          lotApplied: false,
          lotPromoted: true,
          movementDone: false,
        }));
      }
    }
    await adj.save();

    // Execute lot gains & deductions per line
    for (const line of adj.lines) {
      const pairKey = `${adj.storeId}:${line.productId}`;
      const lockedEpoch = guardCtx.epochs[pairKey];
      const lineGuards = guardCtx.guards.filter(g => g.key === pairKey);

      for (const alloc of line.lotAllocations) {
        if (line.deltaQtyMilli > 0) {
          if (!alloc.lotApplied || !alloc.lotPromoted) {
            await renewGuards(org, guardCtx.guards, guardCtx.lockToken);
            const { lot } = await upsertAndPromoteFencedLot({
              organizationId: org,
              storeId: adj.storeId,
              productId: line.productId,
              sourceType: 'adjustment',
              sourceRefId: adj._id,
              sourceLineKey: alloc.allocKey,
              unit: line.unit,
              unitCostPaise: alloc.unitCostPaise,
              qtyMilli: alloc.qtyMilli,
              batchNumber: alloc.batchNumber || '',
              expiryDate: alloc.expiryDate ? new Date(`${alloc.expiryDate}T00:00:00.000Z`) : null,
              receivedAt: adj.createdAt || new Date(),
              targetStatus: 'active',
              lockedEpoch,
              heldGuards: lineGuards,
              lockToken: guardCtx.lockToken,
              _faultHook,
            });
            alloc.lotId = lot._id;
            alloc.lotApplied = true;
            alloc.lotPromoted = true;
            await adj.save();
          }
        } else if (!alloc.lotApplied) {
          await renewGuards(org, guardCtx.guards, guardCtx.lockToken);
          await atomicDeductLot({
            organizationId: org,
            storeId: adj.storeId,
            lotId: alloc.lotId,
            deductMilli: alloc.qtyMilli,
            opKey: alloc.opKey,
            refType: 'adjustment',
            refId: adj._id,
            allowedStatuses: ['active'],
            lockedEpoch,
          });
          if (_faultHook) await _faultHook('after_adjustment_lot_deduct', { adj, line, alloc });
          alloc.lotApplied = true;
          await adj.save();
        }
      }
    }

    adj.processingStage = 'writing_movements';
    await adj.save();

    const now = new Date();
    const actorInfo = actor || { _id: adj.approvedBy || adj.createdBy, name: adj.approvedByName || adj.createdByName, role: adj.createdByRole };
    for (const line of adj.lines) {
      const sign = line.deltaQtyMilli > 0 ? 1 : -1;
      for (const alloc of line.lotAllocations) {
        if (alloc.movementDone) continue;
        await appendIdempotentMovement({
          organizationId: org,
          storeId: adj.storeId,
          productId: line.productId,
          lotId: alloc.lotId,
          type: sign > 0 ? 'adjustment_in' : 'adjustment_out',
          stockBucket: 'sellable',
          quantityDeltaMilli: sign * alloc.qtyMilli,
          unit: line.unit,
          unitCostPaise: alloc.unitCostPaise,
          reason: `${adj.adjustmentNumber} (${adj.mode} · ${adj.reasonCode})`,
          referenceType: 'adjustment',
          referenceId: adj._id,
          sourceLineKey: alloc.allocKey,
          actorId: actorInfo._id,
          actorName: actorInfo.name,
          actorRole: actorInfo.role,
          at: now,
        });
        alloc.movementDone = true;
        await adj.save();
        if (_faultHook) await _faultHook('after_adjustment_movement', { adj, line, alloc });
      }
    }

    if (!adj.auditDone) {
      await appendIdempotentAudit({
        organizationId: org,
        storeId: adj.storeId,
        action: 'retail.adjustment.posted',
        stockBucket: 'sellable',
        referenceType: 'adjustment',
        referenceId: adj._id,
        idempotencyKey: `audit:${adj._id}:posted`,
        actorId: actorInfo._id,
        actorName: actorInfo.name,
        actorRole: actorInfo.role,
        summary: `Stock adjustment ${adj.adjustmentNumber} (${adj.mode}) posted (${adj.lines.length} line(s))`,
        metadata: { adjustmentNumber: adj.adjustmentNumber, mode: adj.mode, reasonCode: adj.reasonCode },
      });
      adj.auditDone = true;
    }

    for (const line of adj.lines) {
      if (line.deltaQtyMilli < 0) {
        for (const alloc of line.lotAllocations) {
          await markLotDeductionFinalized(org, alloc.lotId, alloc.opKey);
        }
      }
    }

    adj.status = 'completed';
    adj.processingStage = 'completed';
    adj.processingError = '';
    adj.completedAt = new Date();
    await adj.save();
    return adj;
  } catch (err) {
    if (err?.code === 'GUARD_OWNERSHIP_LOST' || err?.code === 'GUARD_FENCE_LOST') lostGuard = true;
    adj.processingError = String(err?.message || 'Adjustment failed').slice(0, 300);
    await adj.save().catch(() => {});
    throw err;
  } finally {
    if (!lostGuard) {
      await releaseGuards(org, guardCtx.guards, guardCtx.lockToken);
    }
  }
}

export async function createStockAdjustment(org, user, body, opts = {}) {
  if (!['admin', 'procurement', 'manager'].includes(user.role)) {
    throw new HttpError(403, 'Not authorized to submit stock adjustments');
  }
  const resolvedStoreId = await resolveOrgStoreId(org, user, body?.storeId);
  const store = await requireActiveStoreAndAccess(org, user, resolvedStoreId);
  const productIds = (body?.lines || []).map(l => l?.productId).filter(validId);
  const products = await Product.find({ organizationId: org, _id: { $in: productIds } }).lean();
  const productMap = new Map(products.map(p => [String(p._id), p]));

  const parsed = validateAdjustmentInput({ ...body, storeId: String(store._id) }, user.role, productMap);
  const existing = await StockAdjustment.findOne({ organizationId: org, mode: parsed.mode, idempotencyKey: parsed.idempotencyKey });
  if (existing) {
    if (existing.payloadHash !== parsed.payloadHash) {
      throw new HttpError(409, 'Idempotency key already used with a different adjustment payload', null, 'IDEMPOTENCY_KEY_REUSE_MISMATCH');
    }
    if (['completed', 'pending_approval', 'rejected', 'stale_conflict'].includes(existing.status)) {
      return { adjustment: redactCostFieldsForRole(existing, user.role), replayed: true };
    }
    const done = await reconcileAdjustment(org, existing, { actor: user, ...opts });
    return { adjustment: redactCostFieldsForRole(done, user.role), replayed: false };
  }

  let snapshotCapturedAt = null;
  if (parsed.mode === 'cycle_count') {
    // Acquire snapshot-mode StockMutationGuards in canonical sorted order BEFORE reading balances or epochs!
    const snapCtx = await acquireMutationGuards(
      org,
      parsed.lines.map(l => ({ storeId: store._id, productId: l.productId })),
      { holderType: 'cycle_count_snapshot', mode: 'snapshot', _faultHook: opts._faultHook },
    );
    try {
      snapshotCapturedAt = new Date();
      for (const line of parsed.lines) {
        const lots = await loadSellableLotsForProduct(org, store._id, line.productId, line.targetLotId);
        const expectedQtyMilli = lots.reduce((s, l) => s + l.quantityOnHandMilli, 0);
        line.snapshotEpoch = snapCtx.epochs[`${store._id}:${line.productId}`];
        line.expectedQtyMilli = expectedQtyMilli;
        line.expectedQty = fromMilliUnits(expectedQtyMilli);
        line.expectedLotSnapshot = lots.map(l => ({
          lotId: l._id,
          quantityOnHandMilli: l.quantityOnHandMilli,
          status: l.status,
        }));
        line.deltaQtyMilli = line.physicalQtyMilli - expectedQtyMilli;
        line.deltaQty = fromMilliUnits(line.deltaQtyMilli);
        line.expectedNewLotSourceKey = line.deltaQtyMilli > 0 ? `${line.lineKey}:gain` : null;
        line.lineCostImpactPaise = roundCostPaiseFromMilli(Math.abs(line.deltaQtyMilli), line.unitCostPaise);
      }
      if (opts._faultHook) await opts._faultHook('during_cycle_count_snapshot', { snapCtx, lines: parsed.lines });
    } finally {
      await releaseGuards(org, snapCtx.guards, snapCtx.lockToken);
    }
  } else {
    for (const line of parsed.lines) {
      line.expectedNewLotSourceKey = line.deltaQtyMilli > 0 ? `${line.lineKey}:gain` : null;
      line.lineCostImpactPaise = roundCostPaiseFromMilli(Math.abs(line.deltaQtyMilli), line.unitCostPaise);
    }
  }

  const approvalMeta = requiresAdjustmentApproval(parsed.lines, user.role);
  const adjustmentNumber = await nextSequenceNumber(org, 'adj', 'ADJ');

  let adj;
  try {
    adj = await StockAdjustment.create({
      organizationId: org,
      adjustmentNumber,
      storeId: store._id,
      storeName: store.name,
      storeCode: store.code,
      mode: parsed.mode,
      status: approvalMeta.required ? 'pending_approval' : 'processing',
      reasonCode: parsed.reasonCode,
      notes: parsed.notes,
      approvalRequired: approvalMeta.required,
      estimatedCostImpactPaise: approvalMeta.estimatedCostImpactPaise,
      snapshotCapturedAt,
      lines: parsed.lines,
      idempotencyKey: parsed.idempotencyKey,
      payloadHash: parsed.payloadHash,
      createdBy: user._id,
      createdByName: user.name,
      createdByRole: user.role,
    });
  } catch (err) {
    if (err?.code === 11000) {
      const raced = await StockAdjustment.findOne({ organizationId: org, mode: parsed.mode, idempotencyKey: parsed.idempotencyKey });
      if (raced) {
        if (raced.payloadHash !== parsed.payloadHash) {
          throw new HttpError(409, 'Idempotency key already used with a different adjustment payload', null, 'IDEMPOTENCY_KEY_REUSE_MISMATCH');
        }
        if (['completed', 'pending_approval', 'rejected', 'stale_conflict'].includes(raced.status)) {
          return { adjustment: redactCostFieldsForRole(raced, user.role), replayed: true };
        }
        const done = await reconcileAdjustment(org, raced, { actor: user, ...opts });
        return { adjustment: redactCostFieldsForRole(done, user.role), replayed: false };
      }
    }
    throw err;
  }

  if (adj.status === 'pending_approval') {
    return { adjustment: redactCostFieldsForRole(adj, user.role), replayed: false };
  }

  const completed = await reconcileAdjustment(org, adj, { actor: user, ...opts });
  return { adjustment: redactCostFieldsForRole(completed, user.role), replayed: false };
}

export async function approveStockAdjustment(org, user, id, body = {}, opts = {}) {
  if (user.role !== 'admin') throw new HttpError(403, 'Only Retail Administrator can approve stock adjustments');
  if (!validId(id)) throw new HttpError(400, 'Invalid adjustment ID');

  const approveKey = body?.idempotencyKey ? normalizeIdempotencyKey(body.idempotencyKey, 'approve-adjustment') : `adj-app:${id}`;
  const adj = await StockAdjustment.findOne({ _id: id, organizationId: org });
  if (!adj) throw new HttpError(404, 'Stock adjustment not found');
  if (String(adj.createdBy) === String(user._id)) {
    throw new HttpError(403, 'Self-approval is prohibited for pending stock adjustments');
  }
  if (adj.status === 'completed') return redactCostFieldsForRole(adj, user.role);
  if (adj.status === 'stale_conflict') throw new HttpError(409, 'Adjustment has a stale snapshot conflict and requires reconciliation', { adjustment: adj }, 'CYCLE_COUNT_STALE');
  if (adj.status !== 'pending_approval' && adj.status !== 'processing') {
    throw new HttpError(409, `Adjustment in status "${adj.status}" cannot be approved`);
  }

  if (adj.status === 'pending_approval') {
    const claimed = await StockAdjustment.findOneAndUpdate(
      { _id: adj._id, organizationId: org, __v: adj.__v, status: 'pending_approval' },
      {
        $set: {
          status: 'processing',
          approveIdempotencyKey: approveKey,
          approvedBy: user._id,
          approvedByName: user.name,
          approvedAt: new Date(),
        },
        $inc: { __v: 1 },
      },
      { new: true },
    );
    if (!claimed) throw new HttpError(409, 'Adjustment modified concurrently; refresh and retry');
    Object.assign(adj, claimed.toObject());
  }

  const done = await reconcileAdjustment(org, adj, { actor: user, ...opts });
  return redactCostFieldsForRole(done, user.role);
}

export async function rejectStockAdjustment(org, user, id, body = {}) {
  if (user.role !== 'admin') throw new HttpError(403, 'Only Retail Administrator can reject stock adjustments');
  if (!validId(id)) throw new HttpError(400, 'Invalid adjustment ID');
  const reason = typeof body?.reason === 'string' ? body.reason.trim().slice(0, 300) : '';
  if (!reason) throw new HttpError(400, 'Rejection reason is required');

  const adj = await StockAdjustment.findOne({ _id: id, organizationId: org });
  if (!adj) throw new HttpError(404, 'Stock adjustment not found');
  if (String(adj.createdBy) === String(user._id) && adj.status === 'pending_approval') {
    throw new HttpError(403, 'Self-rejection/decision is prohibited; assign another admin');
  }
  if (!['pending_approval', 'stale_conflict'].includes(adj.status)) {
    throw new HttpError(409, 'Only pending or conflicted adjustments can be rejected');
  }
  adj.status = 'rejected';
  adj.rejectedBy = user._id;
  adj.rejectedByName = user.name;
  adj.rejectedAt = new Date();
  adj.rejectionReason = reason;
  await adj.save();
  return redactCostFieldsForRole(adj, user.role);
}

export async function reconcileCycleCountConflict(org, user, id, body = {}, opts = {}) {
  if (user.role !== 'admin') throw new HttpError(403, 'Only Retail Administrator can reconcile cycle-count conflicts');
  if (!validId(id)) throw new HttpError(400, 'Invalid adjustment ID');
  const adj = await StockAdjustment.findOne({ _id: id, organizationId: org });
  if (!adj) throw new HttpError(404, 'Stock adjustment not found');
  if (adj.status !== 'stale_conflict') throw new HttpError(409, 'Adjustment is not in stale_conflict state');

  const mode = String(body?.resolutionMode || '');
  if (!['apply_original_delta', 'apply_new_physical_count'].includes(mode)) {
    throw new HttpError(400, 'resolutionMode must be apply_original_delta or apply_new_physical_count');
  }
  const reason = typeof body?.reason === 'string' ? body.reason.trim().slice(0, 300) : '';
  if (!reason) throw new HttpError(400, 'Supervisor reconciliation reason is required');

  const snapCtx = await acquireMutationGuards(
    org,
    adj.lines.map(l => ({ storeId: adj.storeId, productId: l.productId })),
    { holderType: 'cycle_count_reconcile', mode: 'snapshot' },
  );
  try {
    const newQtyMap = new Map((body.lines || []).map(l => [String(l.lineKey), l.newPhysicalQty]));
    for (const line of adj.lines) {
      const lots = await loadSellableLotsForProduct(org, adj.storeId, line.productId, line.targetLotId);
      const liveExpectedMilli = lots.reduce((s, l) => s + l.quantityOnHandMilli, 0);
      line.snapshotEpoch = snapCtx.epochs[`${adj.storeId}:${line.productId}`];
      line.expectedQtyMilli = liveExpectedMilli;
      line.expectedQty = fromMilliUnits(liveExpectedMilli);
      line.expectedLotSnapshot = lots.map(l => ({ lotId: l._id, quantityOnHandMilli: l.quantityOnHandMilli, status: l.status }));
      if (mode === 'apply_new_physical_count') {
        const overrideQty = newQtyMap.has(line.lineKey) ? newQtyMap.get(line.lineKey) : line.physicalQty;
        const parsed = requireMilliQuantity(overrideQty, line.unit, { allowZero: true, label: `${line.sku} newPhysicalQty` });
        line.physicalQty = parsed.qty;
        line.physicalQtyMilli = parsed.qtyMilli;
        line.deltaQtyMilli = line.physicalQtyMilli - liveExpectedMilli;
        line.deltaQty = fromMilliUnits(line.deltaQtyMilli);
      } else {
        line.physicalQtyMilli = liveExpectedMilli + line.deltaQtyMilli;
        line.physicalQty = fromMilliUnits(line.physicalQtyMilli);
      }
      line.lotAllocations = [];
      line.expectedNewLotSourceKey = line.deltaQtyMilli > 0 ? `${line.lineKey}:gain` : null;
      line.lineCostImpactPaise = roundCostPaiseFromMilli(Math.abs(line.deltaQtyMilli), line.unitCostPaise);
    }
    adj.snapshotCapturedAt = new Date();
    adj.status = 'processing';
    adj.processingStage = 'created';
    adj.approvedBy = user._id;
    adj.approvedByName = user.name;
    adj.approvedAt = new Date();
    adj.notes = `${adj.notes ? `${adj.notes} | ` : ''}Supervisor reconciliation: ${reason}`.slice(0, 500);
    await adj.save();
  } finally {
    await releaseGuards(org, snapCtx.guards, snapCtx.lockToken);
  }

  const completed = await reconcileAdjustment(org, adj, { actor: user, ...opts });
  return redactCostFieldsForRole(completed, user.role);
}

export async function reconcileAdjustmentById(org, user, id, opts = {}) {
  if (!validId(id)) throw new HttpError(400, 'Invalid adjustment ID');
  const adj = await StockAdjustment.findOne({ _id: id, organizationId: org });
  if (!adj) throw new HttpError(404, 'Stock adjustment not found');
  if (!hasStoreAccess(user, adj.storeId)) throw new HttpError(403, 'Not authorized for this store');
  if (adj.status !== 'processing') throw new HttpError(409, 'Only in-progress adjustments can be reconciled');
  const completed = await reconcileAdjustment(org, adj, { actor: user, ...opts });
  return redactCostFieldsForRole(completed, user.role);
}

// ==========================================
// 3. WASTAGE WORKFLOW
// ==========================================

export async function listWastageRecords(org, user, query = {}) {
  const filter = storeScopedQuery(org, user, query.storeId);
  if (query.status && query.status !== 'all') filter.status = query.status;
  if (query.reason && query.reason !== 'all') filter.reason = query.reason;
  const rows = await WastageRecord.find(filter).sort({ createdAt: -1 }).limit(100).lean();
  return redactCostFieldsForRole(rows, user.role);
}

export async function reconcileWastage(org, wastage, { actor = null, _faultHook = null } = {}) {
  if (wastage.status === 'completed' || wastage.status === 'rejected') return wastage;

  const guardCtx = await acquireMutationGuards(
    org,
    wastage.lines.map(l => ({ storeId: wastage.storeId, productId: l.productId })),
    { holderType: 'wastage', holderId: wastage._id, mode: 'mutate', _faultHook },
  );

  let lostGuard = false;
  try {
    wastage.lockToken = guardCtx.lockToken;
    wastage.lockedEpochs = guardCtx.epochs;
    wastage.status = 'processing';
    if (wastage.processingStage === 'created') wastage.processingStage = 'deducting_lots';
    await wastage.save();

    for (const line of wastage.lines) {
      if (line.lotDeducted) continue;
      await renewGuards(org, guardCtx.guards, guardCtx.lockToken);
      const lockedEpoch = guardCtx.epochs[`${wastage.storeId}:${line.productId}`];
      await atomicDeductLot({
        organizationId: org,
        storeId: wastage.storeId,
        lotId: line.lotId,
        deductMilli: line.qtyMilli,
        opKey: line.opKey,
        refType: 'wastage',
        refId: wastage._id,
        allowedStatuses: ['active', 'quarantined'],
        lockedEpoch,
      });
      line.lotDeducted = true;
      await wastage.save();
      if (_faultHook) await _faultHook('after_wastage_lot_deduct', { wastage, line });
    }

    wastage.processingStage = 'writing_movements';
    await wastage.save();

    const now = new Date();
    const actorInfo = actor || { _id: wastage.approvedBy || wastage.createdBy, name: wastage.approvedByName || wastage.createdByName, role: wastage.createdByRole };
    for (const line of wastage.lines) {
      if (line.movementDone) continue;
      await appendIdempotentMovement({
        organizationId: org,
        storeId: wastage.storeId,
        productId: line.productId,
        lotId: line.lotId,
        type: 'wastage',
        stockBucket: line.sourceBucket,
        quantityDeltaMilli: -line.qtyMilli,
        unit: line.unit,
        unitCostPaise: line.unitCostPaise,
        reason: `Wastage ${wastage.wastageNumber}: ${wastage.reason}`,
        referenceType: 'wastage',
        referenceId: wastage._id,
        sourceLineKey: line.lineKey,
        actorId: actorInfo._id,
        actorName: actorInfo.name,
        actorRole: actorInfo.role,
        at: now,
      });
      line.movementDone = true;
      await wastage.save();
      if (_faultHook) await _faultHook('after_wastage_movement', { wastage, line });
    }

    if (!wastage.auditDone) {
      await appendIdempotentAudit({
        organizationId: org,
        storeId: wastage.storeId,
        action: 'retail.wastage.posted',
        stockBucket: 'quarantined',
        referenceType: 'wastage',
        referenceId: wastage._id,
        idempotencyKey: `audit:${wastage._id}:wastage`,
        actorId: actorInfo._id,
        actorName: actorInfo.name,
        actorRole: actorInfo.role,
        summary: `Wastage ${wastage.wastageNumber} (${wastage.reason}) posted (${wastage.lines.length} line(s))`,
        metadata: { wastageNumber: wastage.wastageNumber, reason: wastage.reason },
      });
      wastage.auditDone = true;
    }

    for (const line of wastage.lines) {
      await markLotDeductionFinalized(org, line.lotId, line.opKey);
    }

    wastage.status = 'completed';
    wastage.processingStage = 'completed';
    wastage.processingError = '';
    wastage.completedAt = new Date();
    await wastage.save();
    return wastage;
  } catch (err) {
    if (err?.code === 'GUARD_OWNERSHIP_LOST' || err?.code === 'GUARD_FENCE_LOST') lostGuard = true;
    wastage.processingError = String(err?.message || 'Wastage failed').slice(0, 300);
    await wastage.save().catch(() => {});
    throw err;
  } finally {
    if (!lostGuard) {
      await releaseGuards(org, guardCtx.guards, guardCtx.lockToken);
    }
  }
}

export async function createWastageRecord(org, user, body, opts = {}) {
  if (!['admin', 'procurement', 'manager'].includes(user.role)) {
    throw new HttpError(403, 'Not authorized to submit wastage records');
  }
  const resolvedStoreId = await resolveOrgStoreId(org, user, body?.storeId);
  const store = await requireActiveStoreAndAccess(org, user, resolvedStoreId);
  const lotIds = (body?.lines || []).map(l => l?.lotId).filter(validId);
  const lots = await InventoryLot.find({ organizationId: org, storeId: store._id, _id: { $in: lotIds } }).lean();
  const lotMap = new Map(lots.map(l => [String(l._id), l]));
  const products = await Product.find({ organizationId: org, _id: { $in: lots.map(l => l.productId) } }).lean();
  const productMap = new Map(products.map(p => [String(p._id), p]));

  const parsed = validateWastageInput({ ...body, storeId: String(store._id) }, lotMap, productMap, user.role);
  const existing = await WastageRecord.findOne({ organizationId: org, idempotencyKey: parsed.idempotencyKey });
  if (existing) {
    if (existing.payloadHash !== parsed.payloadHash) {
      throw new HttpError(409, 'Idempotency key already used with a different wastage payload', null, 'IDEMPOTENCY_KEY_REUSE_MISMATCH');
    }
    if (['completed', 'pending_approval', 'rejected'].includes(existing.status)) {
      return { wastage: redactCostFieldsForRole(existing, user.role), replayed: true };
    }
    const done = await reconcileWastage(org, existing, { actor: user, ...opts });
    return { wastage: redactCostFieldsForRole(done, user.role), replayed: false };
  }

  const wastageNumber = await nextSequenceNumber(org, 'wst', 'WST');
  let doc;
  try {
    doc = await WastageRecord.create({
      organizationId: org,
      wastageNumber,
      storeId: store._id,
      storeName: store.name,
      storeCode: store.code,
      status: parsed.approvalRequired ? 'pending_approval' : 'processing',
      reason: parsed.reason,
      notes: parsed.notes,
      totalCostPaise: parsed.totalCostPaise,
      lines: parsed.lines.map(l => ({
        ...l,
        opKey: `wst:${parsed.idempotencyKey}:${l.lineKey}:${l.lotId}`,
      })),
      idempotencyKey: parsed.idempotencyKey,
      payloadHash: parsed.payloadHash,
      createdBy: user._id,
      createdByName: user.name,
      createdByRole: user.role,
    });
  } catch (err) {
    if (err?.code === 11000) {
      const raced = await WastageRecord.findOne({ organizationId: org, idempotencyKey: parsed.idempotencyKey });
      if (raced) {
        if (raced.payloadHash !== parsed.payloadHash) {
          throw new HttpError(409, 'Idempotency key already used with a different wastage payload', null, 'IDEMPOTENCY_KEY_REUSE_MISMATCH');
        }
        if (['completed', 'pending_approval', 'rejected'].includes(raced.status)) {
          return { wastage: redactCostFieldsForRole(raced, user.role), replayed: true };
        }
        const done = await reconcileWastage(org, raced, { actor: user, ...opts });
        return { wastage: redactCostFieldsForRole(done, user.role), replayed: false };
      }
    }
    throw err;
  }

  if (doc.status === 'pending_approval') {
    return { wastage: redactCostFieldsForRole(doc, user.role), replayed: false };
  }

  const completed = await reconcileWastage(org, doc, { actor: user, ...opts });
  return { wastage: redactCostFieldsForRole(completed, user.role), replayed: false };
}

export async function approveWastageRecord(org, user, id, body = {}, opts = {}) {
  if (!['admin', 'manager'].includes(user.role)) throw new HttpError(403, 'Not authorized to approve wastage');
  if (!validId(id)) throw new HttpError(400, 'Invalid wastage ID');
  const wastage = await WastageRecord.findOne({ _id: id, organizationId: org });
  if (!wastage) throw new HttpError(404, 'Wastage record not found');
  if (!hasStoreAccess(user, wastage.storeId)) throw new HttpError(403, 'Not authorized for this store');
  if (String(wastage.createdBy) === String(user._id)) throw new HttpError(403, 'Self-approval is prohibited');
  if (user.role === 'manager' && wastage.createdByRole !== 'employee') {
    throw new HttpError(403, 'Managers can approve staff wastage submissions only; high-value manager write-offs require Admin');
  }
  if (wastage.status === 'completed') return redactCostFieldsForRole(wastage, user.role);
  if (wastage.status !== 'pending_approval' && wastage.status !== 'processing') {
    throw new HttpError(409, `Wastage in status "${wastage.status}" cannot be approved`);
  }

  if (wastage.status === 'pending_approval') {
    wastage.status = 'processing';
    wastage.approveIdempotencyKey = body?.idempotencyKey ? normalizeIdempotencyKey(body.idempotencyKey, 'approve-wastage') : `wst-app:${id}`;
    wastage.approvedBy = user._id;
    wastage.approvedByName = user.name;
    wastage.approvedAt = new Date();
    await wastage.save();
  }

  const completed = await reconcileWastage(org, wastage, { actor: user, ...opts });
  return redactCostFieldsForRole(completed, user.role);
}

export async function rejectWastageRecord(org, user, id, body = {}) {
  if (!['admin', 'manager'].includes(user.role)) throw new HttpError(403, 'Not authorized to reject wastage');
  if (!validId(id)) throw new HttpError(400, 'Invalid wastage ID');
  const reason = typeof body?.reason === 'string' ? body.reason.trim().slice(0, 300) : '';
  if (!reason) throw new HttpError(400, 'Rejection reason is required');
  const wastage = await WastageRecord.findOne({ _id: id, organizationId: org });
  if (!wastage) throw new HttpError(404, 'Wastage record not found');
  if (!hasStoreAccess(user, wastage.storeId)) throw new HttpError(403, 'Not authorized for this store');
  if (String(wastage.createdBy) === String(user._id)) throw new HttpError(403, 'Self-rejection is prohibited');
  if (wastage.status !== 'pending_approval') throw new HttpError(409, 'Only pending wastage records can be rejected');

  wastage.status = 'rejected';
  wastage.rejectedBy = user._id;
  wastage.rejectedByName = user.name;
  wastage.rejectedAt = new Date();
  wastage.rejectionReason = reason;
  await wastage.save();
  return redactCostFieldsForRole(wastage, user.role);
}

export async function reconcileWastageById(org, user, id, opts = {}) {
  if (!['admin', 'procurement', 'manager'].includes(user.role)) throw new HttpError(403, 'Access denied');
  if (!validId(id)) throw new HttpError(400, 'Invalid wastage ID');
  const wastage = await WastageRecord.findOne({ _id: id, organizationId: org });
  if (!wastage) throw new HttpError(404, 'Wastage record not found');
  if (!hasStoreAccess(user, wastage.storeId)) throw new HttpError(403, 'Not authorized for this store');
  if (wastage.status !== 'processing') throw new HttpError(409, 'Only in-progress wastage records can be reconciled');
  const done = await reconcileWastage(org, wastage, { actor: user, ...opts });
  return redactCostFieldsForRole(done, user.role);
}
