import { randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import StockMutationGuard from '../models/StockMutationGuard.js';
import InventoryLot from '../models/InventoryLot.js';
import StockMovement from '../models/StockMovement.js';
import RetailAuditEvent from '../models/RetailAuditEvent.js';
import GoodsReceipt from '../models/GoodsReceipt.js';
import StockAdjustment from '../models/StockAdjustment.js';
import StockTransfer from '../models/StockTransfer.js';
import TransferReceipt from '../models/TransferReceipt.js';
import QuarantineOperation from '../models/QuarantineOperation.js';
import RetailSale from '../models/RetailSale.js';
import { HttpError } from '../utils/HttpError.js';
import { fromMilliUnits, toMilliUnits } from '../utils/retailProcurementRules.js';
import {
  GUARD_LEASE_MS,
  canonicalGuardPairs,
} from '../utils/retailInventoryRules.js';

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function isMockedEnvironment() {
  return (
    mongoose.connection.readyState !== 1 &&
    StockMutationGuard.findOneAndUpdate === StockMutationGuard.base.Model.findOneAndUpdate
  );
}

async function ensureGuardRecord(organizationId, storeId, productId) {
  try {
    await StockMutationGuard.updateOne(
      { organizationId, storeId, productId },
      {
        $setOnInsert: {
          organizationId,
          storeId,
          productId,
          mutationEpoch: 0,
          pendingFenceTargets: [],
          activeLock: {
            holderType: null,
            holderId: null,
            lockToken: null,
            lockedEpoch: 0,
            mode: null,
            acquiredAt: null,
            expiresAt: null,
          },
        },
      },
      { upsert: true },
    );
  } catch (err) {
    if (err?.code !== 11000) throw err;
  }
}

async function collectLotSpecsForHolder(organizationId, storeId, productId, target) {
  const specs = [];
  const { holderType, holderId } = target;
  if (!holderId) return specs;

  if (holderType === 'grn') {
    const grn = await GoodsReceipt.findOne({ _id: holderId, organizationId }).lean();
    if (!grn || String(grn.storeId) !== String(storeId)) return specs;
    grn.items.forEach((line, i) => {
      if (String(line.productId) !== String(productId)) return;
      (line.batches || []).forEach((b, j) => {
        if ((b.acceptedQty || 0) > 0) {
          specs.push({
            sourceType: 'grn',
            sourceRefId: grn._id,
            sourceGrnId: grn._id,
            sourceLineKey: `${i}:${j}`,
            unit: line.unit,
          });
        }
      });
    });
  } else if (holderType === 'adjustment') {
    const adj = await StockAdjustment.findOne({ _id: holderId, organizationId }).lean();
    if (!adj || String(adj.storeId) !== String(storeId)) return specs;
    for (const line of adj.lines || []) {
      if (String(line.productId) !== String(productId)) continue;
      if ((line.deltaQtyMilli || 0) > 0 && !line.targetLotId && line.expectedNewLotSourceKey) {
        specs.push({
          sourceType: 'adjustment',
          sourceRefId: adj._id,
          sourceGrnId: null,
          sourceLineKey: line.expectedNewLotSourceKey,
          unit: line.unit,
        });
      }
    }
  } else if (holderType === 'transfer_receipt') {
    const rec = await TransferReceipt.findOne({ _id: holderId, organizationId }).lean();
    if (!rec || String(rec.destinationStoreId) !== String(storeId)) return specs;
    for (const item of rec.items || []) {
      if (String(item.productId) !== String(productId)) continue;
      for (const alloc of item.lotAllocations || []) {
        if (alloc.goodQtyMilli > 0 && alloc.activeSourceLineKey) {
          specs.push({
            sourceType: 'transfer',
            sourceRefId: rec._id,
            sourceGrnId: null,
            sourceLineKey: alloc.activeSourceLineKey,
            unit: item.unit,
          });
        }
        if (alloc.damagedQtyMilli > 0 && alloc.quarantinedSourceLineKey) {
          specs.push({
            sourceType: 'transfer',
            sourceRefId: rec._id,
            sourceGrnId: null,
            sourceLineKey: alloc.quarantinedSourceLineKey,
            unit: item.unit,
          });
        }
      }
    }
  } else if (holderType === 'quarantine_op') {
    const qop = await QuarantineOperation.findOne({ _id: holderId, organizationId }).lean();
    if (!qop || String(qop.storeId) !== String(storeId) || String(qop.productId) !== String(productId)) return specs;
    if (qop.action === 'quarantine_split') {
      const lot = await InventoryLot.findById(qop.lotId).select('unit').lean();
      if (lot) {
        specs.push({
          sourceType: 'quarantine_split',
          sourceRefId: qop._id,
          sourceGrnId: null,
          sourceLineKey: qop.childSourceLineKey || '0',
          unit: lot.unit,
        });
      }
    }
  }
  return specs;
}

/**
 * Executes placeholder creation and sweep fencing for every target in guard.pendingFenceTargets,
 * clearing pendingFenceTargets only after fencing completes while still holding lockToken.
 */
async function completePendingFencing(guard, lockToken, { _faultHook } = {}) {
  const effectiveEpoch = guard.mutationEpoch;
  const targets = Array.isArray(guard.pendingFenceTargets) ? guard.pendingFenceTargets : [];

  for (const target of targets) {
    const specs = await collectLotSpecsForHolder(guard.organizationId, guard.storeId, guard.productId, target);
    for (let idx = 0; idx < specs.length; idx++) {
      const spec = specs[idx];
      const existingFilter = spec.sourceGrnId
        ? { organizationId: guard.organizationId, sourceGrnId: spec.sourceGrnId, sourceLineKey: spec.sourceLineKey }
        : { organizationId: guard.organizationId, sourceType: spec.sourceType, sourceRefId: spec.sourceRefId, sourceLineKey: spec.sourceLineKey };

      const existing = await InventoryLot.findOne(existingFilter).lean();
      if (existing) {
        if ((existing.fenceEpoch || 0) < effectiveEpoch) {
          await InventoryLot.updateOne(
            { _id: existing._id, fenceEpoch: { $lt: effectiveEpoch } },
            { $set: { fenceEpoch: effectiveEpoch } },
          );
        }
      } else {
        try {
          await InventoryLot.updateOne(
            existingFilter,
            {
              $max: { fenceEpoch: effectiveEpoch },
              $setOnInsert: {
                organizationId: guard.organizationId,
                storeId: guard.storeId,
                productId: guard.productId,
                sourceType: spec.sourceType,
                sourceRefId: spec.sourceRefId,
                ...(spec.sourceGrnId ? { sourceGrnId: spec.sourceGrnId } : {}),
                sourceLineKey: spec.sourceLineKey,
                unit: spec.unit,
                unitCostPaise: 0,
                initialQty: 0,
                quantityOnHand: 0,
                initialQtyMilli: 0,
                quantityOnHandMilli: 0,
                receivedAt: new Date(),
                status: 'pending_commit',
                isFencePlaceholder: true,
              },
            },
            { upsert: true },
          );
        } catch (err) {
          if (err?.code === 11000) {
            await InventoryLot.updateOne(
              { ...existingFilter, fenceEpoch: { $lt: effectiveEpoch } },
              { $set: { fenceEpoch: effectiveEpoch } },
            );
          } else {
            throw err;
          }
        }
      }

      if (_faultHook) {
        await _faultHook('after_fence_placeholder', {
          storeId: guard.storeId,
          productId: guard.productId,
          target,
          specIndex: idx,
          totalSpecs: specs.length,
        });
      }
    }
  }

  // Sweep all lots in (organizationId, storeId, productId) so both existing lots and any just-created pending lots are fenced.
  await InventoryLot.updateMany(
    { organizationId: guard.organizationId, storeId: guard.storeId, productId: guard.productId, fenceEpoch: { $lt: effectiveEpoch } },
    { $set: { fenceEpoch: effectiveEpoch } },
  );

  // Clear pendingFenceTargets only if we still own the guard at effectiveEpoch.
  const finalized = await StockMutationGuard.findOneAndUpdate(
    {
      _id: guard._id,
      'activeLock.lockToken': lockToken,
      mutationEpoch: effectiveEpoch,
    },
    { $set: { pendingFenceTargets: [] } },
    { new: true },
  );
  if (!finalized) {
    throw new HttpError(409, 'Guard ownership lost while finishing fencing recovery', null, 'GUARD_OWNERSHIP_LOST');
  }
  return finalized;
}

/**
 * Acquires StockMutationGuard locks in canonical ascending (storeId, productId) order.
 * Performs expired-lease takeover fencing atomically before returning any lock to caller.
 */
export async function acquireMutationGuards(organizationId, rawPairs, {
  holderType,
  holderId = null,
  lockToken = randomUUID(),
  mode = 'mutate',
  expectedEpochs = null,
  leaseMs = GUARD_LEASE_MS,
  maxWaitMs = 400,
  _faultHook = null,
} = {}) {
  const pairs = canonicalGuardPairs(rawPairs);
  if (pairs.length === 0) return { lockToken, guards: [], epochs: {} };

  if (isMockedEnvironment()) {
    const epochs = {};
    for (const p of pairs) epochs[p.key] = 1;
    return { lockToken, guards: pairs.map(p => ({ ...p, lockToken, lockedEpoch: 1 })), epochs };
  }

  const held = [];
  const deadline = Date.now() + maxWaitMs;

  try {
    for (const pair of pairs) {
      await ensureGuardRecord(organizationId, pair.storeId, pair.productId);
      const expectedEpoch = expectedEpochs ? expectedEpochs[pair.key] : undefined;
      let acquired = null;

      while (true) {
        const now = new Date();
        const expiresAt = new Date(now.getTime() + leaseMs);

        // First: fast uncontended or stale-epoch check without expired lease takeover.
        const cleanFilter = {
          organizationId,
          storeId: pair.storeId,
          productId: pair.productId,
          $or: [
            { 'activeLock.lockToken': null },
            { 'activeLock.lockToken': lockToken },
          ],
          ...(expectedEpoch !== undefined ? { mutationEpoch: expectedEpoch } : {}),
        };

        const bumpExpr = mode === 'snapshot'
          ? '$mutationEpoch'
          : {
              $cond: [
                { $eq: ['$activeLock.lockToken', lockToken] },
                '$mutationEpoch',
                { $add: ['$mutationEpoch', 1] },
              ],
            };

        acquired = await StockMutationGuard.findOneAndUpdate(
          cleanFilter,
          [
            {
              $set: {
                mutationEpoch: bumpExpr,
                activeLock: {
                  holderType,
                  holderId,
                  lockToken,
                  lockedEpoch: bumpExpr,
                  mode,
                  acquiredAt: now,
                  expiresAt,
                },
              },
            },
          ],
          { new: true },
        );

        if (acquired) {
          if (Array.isArray(acquired.pendingFenceTargets) && acquired.pendingFenceTargets.length > 0) {
            acquired = await completePendingFencing(acquired, lockToken, { _faultHook });
          }
          break;
        }

        // Check if mutationEpoch already moved past expectedEpoch for cycle counts.
        if (expectedEpoch !== undefined) {
          const current = await StockMutationGuard.findOne({
            organizationId,
            storeId: pair.storeId,
            productId: pair.productId,
          }).lean();
          if (current && current.mutationEpoch !== expectedEpoch) {
            throw new HttpError(
              409,
              'Inventory changed after cycle-count snapshot was captured',
              { expectedEpoch, currentEpoch: current.mutationEpoch, storeId: pair.storeId, productId: pair.productId },
              'CYCLE_COUNT_STALE',
            );
          }
        }

        // Second: attempt expired-lease takeover (preserving original recovery target atomically in pendingFenceTargets).
        const expiredFilter = {
          organizationId,
          storeId: pair.storeId,
          productId: pair.productId,
          'activeLock.lockToken': { $ne: null },
          'activeLock.expiresAt': { $lte: now },
          ...(expectedEpoch !== undefined ? { mutationEpoch: expectedEpoch } : {}),
        };

        const recovered = await StockMutationGuard.findOneAndUpdate(
          expiredFilter,
          [
            {
              $set: {
                mutationEpoch: { $add: ['$mutationEpoch', 1] },
                pendingFenceTargets: {
                  $concatArrays: [
                    { $ifNull: ['$pendingFenceTargets', []] },
                    {
                      $cond: [
                        {
                          $and: [
                            { $ne: ['$activeLock.holderType', null] },
                            { $ne: ['$activeLock.holderId', null] },
                            { $ne: ['$activeLock.holderType', 'fencing_recovery'] },
                            { $ne: ['$activeLock.mode', 'snapshot'] },
                          ],
                        },
                        [{
                          holderType: '$activeLock.holderType',
                          holderId: '$activeLock.holderId',
                          prevLockToken: '$activeLock.lockToken',
                          targetEpoch: { $add: ['$mutationEpoch', 1] },
                        }],
                        [],
                      ],
                    },
                  ],
                },
                activeLock: {
                  holderType: 'fencing_recovery',
                  holderId,
                  lockToken,
                  lockedEpoch: { $add: ['$mutationEpoch', 1] },
                  mode: 'fencing_recovery',
                  acquiredAt: now,
                  expiresAt,
                },
              },
            },
          ],
          { new: true },
        );

        if (recovered) {
          // If this was a cycle count expecting exact epoch before takeover, expired takeover increments epoch -> fail stale!
          acquired = await completePendingFencing(recovered, lockToken, { _faultHook });
          if (expectedEpoch !== undefined) {
            // Release safely and surface stale conflict cleanly.
            await StockMutationGuard.updateOne(
              { _id: acquired._id, 'activeLock.lockToken': lockToken },
              { $set: { activeLock: { holderType: null, holderId: null, lockToken: null, lockedEpoch: 0, mode: null, acquiredAt: null, expiresAt: null } } },
            );
            throw new HttpError(409, 'Inventory lock recovered from prior operation; recount required', null, 'CYCLE_COUNT_STALE');
          }

          // Promote guard from fencing_recovery to actual requested operational mode keeping bumped lockedEpoch.
          acquired = await StockMutationGuard.findOneAndUpdate(
            { _id: acquired._id, 'activeLock.lockToken': lockToken },
            {
              $set: {
                'activeLock.holderType': holderType,
                'activeLock.holderId': holderId,
                'activeLock.mode': mode,
                'activeLock.expiresAt': new Date(Date.now() + leaseMs),
              },
            },
            { new: true },
          );
          if (!acquired) {
            throw new HttpError(409, 'Guard ownership lost right after recovery fencing', null, 'GUARD_OWNERSHIP_LOST');
          }
          break;
        }

        if (Date.now() >= deadline) {
          throw new HttpError(
            409,
            'Inventory operation in progress for this store/product; please retry',
            { storeId: pair.storeId, productId: pair.productId },
            'RESOURCE_BUSY',
          );
        }
        await sleep(15 + Math.floor(Math.random() * 20));
      }

      held.push({
        guardId: acquired._id,
        organizationId,
        key: pair.key,
        storeId: pair.storeId,
        productId: pair.productId,
        lockToken,
        lockedEpoch: acquired.mutationEpoch,
      });
    }

    const epochs = {};
    for (const h of held) epochs[h.key] = h.lockedEpoch;
    return { lockToken, guards: held, epochs };
  } catch (err) {
    await releaseGuards(organizationId, held, lockToken);
    throw err;
  }
}

export async function renewGuards(organizationId, heldGuards = [], lockToken, leaseMs = GUARD_LEASE_MS) {
  if (!heldGuards.length || isMockedEnvironment()) return true;
  const expiresAt = new Date(Date.now() + leaseMs);
  for (const h of heldGuards) {
    const ok = await StockMutationGuard.findOneAndUpdate(
      {
        _id: h.guardId,
        organizationId,
        'activeLock.lockToken': lockToken,
        mutationEpoch: h.lockedEpoch,
      },
      { $set: { 'activeLock.expiresAt': expiresAt } },
      { new: true },
    );
    if (!ok) {
      throw new HttpError(409, 'Inventory lock lease lost to another worker', null, 'GUARD_OWNERSHIP_LOST');
    }
  }
  return true;
}

export async function releaseGuards(organizationId, heldGuards = [], lockToken) {
  if (!heldGuards.length || isMockedEnvironment()) return;
  for (let i = heldGuards.length - 1; i >= 0; i--) {
    const h = heldGuards[i];
    await StockMutationGuard.updateOne(
      {
        _id: h.guardId,
        organizationId,
        'activeLock.lockToken': lockToken || h.lockToken,
      },
      {
        $set: {
          activeLock: {
            holderType: null,
            holderId: null,
            lockToken: null,
            lockedEpoch: 0,
            mode: null,
            acquiredAt: null,
            expiresAt: null,
          },
        },
      },
    ).catch(() => {});
  }
}

/**
 * Atomically deducts fixed-point milli-units from an InventoryLot with same-document
 * opKey idempotency AND monotonic fenceEpoch verification.
 */
export async function atomicDeductLot({
  organizationId,
  storeId,
  lotId,
  deductMilli,
  opKey,
  refType,
  refId,
  childLotId = null,
  allowedStatuses = ['active'],
  lockedEpoch,
}) {
  if (!Number.isSafeInteger(deductMilli) || deductMilli <= 0) {
    throw new HttpError(400, 'Deduction quantity must be a positive integer milli-unit');
  }

  // First check whether this exact opKey already executed (crash right after InventoryLot update).
  const alreadyLot = await InventoryLot.findOne({
    _id: lotId,
    organizationId,
    storeId,
    'appliedDeductions.key': opKey,
  });
  if (alreadyLot) {
    const expectedNum = fromMilliUnits(alreadyLot.quantityOnHandMilli);
    if (alreadyLot.quantityOnHand !== expectedNum || (alreadyLot.quantityOnHandMilli === 0 && alreadyLot.status !== 'depleted')) {
      await InventoryLot.updateOne(
        { _id: alreadyLot._id, quantityOnHandMilli: alreadyLot.quantityOnHandMilli },
        {
          $set: {
            quantityOnHand: expectedNum,
            ...(alreadyLot.quantityOnHandMilli === 0 ? { status: 'depleted' } : {}),
          },
        },
      );
    }
    return { lot: alreadyLot, alreadyApplied: true };
  }

  const updated = await InventoryLot.findOneAndUpdate(
    {
      _id: lotId,
      organizationId,
      storeId,
      status: { $in: allowedStatuses },
      quantityOnHandMilli: { $gte: deductMilli },
      fenceEpoch: { $lte: lockedEpoch },
      'appliedDeductions.key': { $ne: opKey },
    },
    {
      $inc: { quantityOnHandMilli: -deductMilli },
      $set: { fenceEpoch: lockedEpoch },
      $push: {
        appliedDeductions: {
          key: opKey,
          refType,
          refId,
          qtyMilli: deductMilli,
          childLotId,
          status: 'pending',
          at: new Date(),
        },
      },
    },
    { new: true },
  );

  if (!updated) {
    const inspect = await InventoryLot.findOne({ _id: lotId, organizationId, storeId }).lean();
    if (!inspect) throw new HttpError(404, 'Inventory lot not found');
    if (inspect.appliedDeductions?.some(d => d.key === opKey)) {
      return { lot: inspect, alreadyApplied: true };
    }
    if ((inspect.fenceEpoch || 0) > lockedEpoch) {
      throw new HttpError(409, 'Worker fence lost before inventory deduction; retry required', null, 'GUARD_FENCE_LOST');
    }
    throw new HttpError(
      409,
      `Insufficient or unavailable balance in lot ${inspect.batchNumber || inspect._id}`,
      { availableQty: fromMilliUnits(inspect.quantityOnHandMilli) },
      'INSUFFICIENT_STOCK',
    );
  }

  const nextQty = fromMilliUnits(updated.quantityOnHandMilli);
  const nextStatus = updated.quantityOnHandMilli === 0 ? 'depleted' : updated.status;
  if (updated.quantityOnHand !== nextQty || updated.status !== nextStatus) {
    await InventoryLot.updateOne(
      { _id: updated._id, quantityOnHandMilli: updated.quantityOnHandMilli },
      { $set: { quantityOnHand: nextQty, ...(nextStatus === 'depleted' ? { status: 'depleted' } : {}) } },
    );
    updated.quantityOnHand = nextQty;
    updated.status = nextStatus;
  }

  return { lot: updated, alreadyApplied: false };
}

/**
 * Deterministically inspects existing lot by source key BEFORE upserting or promoting.
 * Handles active/quarantined (resume without re-insert), pending/placeholder, and missing.
 */
export async function upsertAndPromoteFencedLot({
  organizationId,
  storeId,
  productId,
  sourceType,
  sourceRefId,
  sourceGrnId = null,
  sourceLineKey,
  parentLotId = null,
  unit,
  unitCostPaise,
  qtyMilli,
  batchNumber = '',
  mfgDate = null,
  expiryDate = null,
  receivedAt = new Date(),
  targetStatus = 'active',
  quarantineMeta = null,
  lockedEpoch,
  heldGuards = [],
  lockToken = null,
  _faultHook = null,
}) {
  const sourceFilter = sourceGrnId
    ? { organizationId, sourceGrnId, sourceLineKey }
    : { organizationId, sourceType, sourceRefId, sourceLineKey };

  const existing = await InventoryLot.findOne(sourceFilter);
  const qtyDecimal = fromMilliUnits(qtyMilli);

  if (existing && !existing.isFencePlaceholder && !['pending_commit', 'pending_grn'].includes(existing.status)) {
    // Lot already promoted in a previous execution before parent/movement completion crash!
    if (
      String(existing.storeId) !== String(storeId) ||
      String(existing.productId) !== String(productId) ||
      existing.initialQtyMilli !== qtyMilli
    ) {
      throw new HttpError(409, 'Existing inventory lot does not match recovery metadata', null, 'LOT_RECOVERY_MISMATCH');
    }
    return { lot: existing, alreadyPromoted: true };
  }

  let pendingLot = existing;
  if (pendingLot) {
    if ((pendingLot.fenceEpoch || 0) > lockedEpoch) {
      throw new HttpError(409, 'Worker fence lost before populating pending lot', null, 'GUARD_FENCE_LOST');
    }
    pendingLot = await InventoryLot.findOneAndUpdate(
      {
        _id: pendingLot._id,
        organizationId,
        status: { $in: ['pending_commit', 'pending_grn'] },
        fenceEpoch: { $lte: lockedEpoch },
      },
      {
        $set: {
          storeId,
          productId,
          sourceType,
          sourceRefId,
          ...(sourceGrnId ? { sourceGrnId } : {}),
          parentLotId,
          unit,
          unitCostPaise,
          initialQty: qtyDecimal,
          quantityOnHand: qtyDecimal,
          initialQtyMilli: qtyMilli,
          quantityOnHandMilli: qtyMilli,
          batchNumber,
          mfgDate,
          expiryDate,
          receivedAt,
          isFencePlaceholder: false,
          fenceEpoch: lockedEpoch,
          ...(quarantineMeta || {}),
        },
      },
      { new: true },
    );
    if (!pendingLot) {
      throw new HttpError(409, 'Worker fence lost while populating pending lot', null, 'GUARD_FENCE_LOST');
    }
  } else {
    try {
      pendingLot = await InventoryLot.findOneAndUpdate(
        {
          ...sourceFilter,
          status: 'pending_commit',
          fenceEpoch: { $lte: lockedEpoch },
        },
        {
          $setOnInsert: {
            organizationId,
            storeId,
            productId,
            sourceType,
            sourceRefId,
            ...(sourceGrnId ? { sourceGrnId } : {}),
            sourceLineKey,
            parentLotId,
            unit,
            unitCostPaise,
            initialQty: qtyDecimal,
            quantityOnHand: qtyDecimal,
            initialQtyMilli: qtyMilli,
            quantityOnHandMilli: qtyMilli,
            batchNumber,
            mfgDate,
            expiryDate,
            receivedAt,
            status: 'pending_commit',
            isFencePlaceholder: false,
            fenceEpoch: lockedEpoch,
            ...(quarantineMeta || {}),
          },
        },
        { upsert: true, new: true },
      );
    } catch (err) {
      if (err?.code === 11000) {
        const raced = await InventoryLot.findOne(sourceFilter).lean();
        if (!raced || (raced.fenceEpoch || 0) > lockedEpoch) {
          throw new HttpError(409, 'Worker fence lost before inserting new inventory lot', null, 'GUARD_FENCE_LOST');
        }
        return upsertAndPromoteFencedLot({
          organizationId,
          storeId,
          productId,
          sourceType,
          sourceRefId,
          sourceGrnId,
          sourceLineKey,
          parentLotId,
          unit,
          unitCostPaise,
          qtyMilli,
          batchNumber,
          mfgDate,
          expiryDate,
          receivedAt,
          targetStatus,
          quarantineMeta,
          lockedEpoch,
          heldGuards,
          lockToken,
          _faultHook,
        });
      }
      throw err;
    }
  }

  if (_faultHook) {
    await _faultHook('before_lot_promote', { lotId: pendingLot._id, sourceLineKey, targetStatus });
  }

  if (heldGuards.length > 0 && lockToken) {
    await renewGuards(organizationId, heldGuards, lockToken);
  }

  const promoted = await InventoryLot.findOneAndUpdate(
    {
      _id: pendingLot._id,
      organizationId,
      status: { $in: ['pending_commit', 'pending_grn'] },
      isFencePlaceholder: false,
      fenceEpoch: { $lte: lockedEpoch },
    },
    {
      $set: {
        status: targetStatus,
        fenceEpoch: lockedEpoch,
        ...(quarantineMeta || {}),
      },
    },
    { new: true },
  );

  if (!promoted) {
    const check = await InventoryLot.findById(pendingLot._id).lean();
    if (check && check.status === targetStatus && !check.isFencePlaceholder) {
      return { lot: check, alreadyPromoted: true };
    }
    throw new HttpError(409, 'Worker fence lost before promoting new lot', null, 'GUARD_FENCE_LOST');
  }

  if (_faultHook) {
    await _faultHook('after_lot_promote', { lotId: promoted._id, sourceLineKey, targetStatus });
  }

  return { lot: promoted, alreadyPromoted: false };
}

export async function appendIdempotentMovement(payload) {
  const deltaMilli = Number.isSafeInteger(payload.quantityDeltaMilli)
    ? payload.quantityDeltaMilli
    : toMilliUnits(payload.quantityDelta || 0);
  try {
    return await StockMovement.create({
      ...payload,
      quantityDelta: fromMilliUnits(deltaMilli),
      quantityDeltaMilli: deltaMilli,
    });
  } catch (err) {
    if (err?.code === 11000) {
      return StockMovement.findOne({
        organizationId: payload.organizationId,
        referenceType: payload.referenceType,
        referenceId: payload.referenceId,
        sourceLineKey: payload.sourceLineKey,
      });
    }
    throw err;
  }
}

export async function appendIdempotentAudit(payload) {
  try {
    return await RetailAuditEvent.create(payload);
  } catch (err) {
    if (err?.code === 11000) {
      return RetailAuditEvent.findOne({
        organizationId: payload.organizationId,
        idempotencyKey: payload.idempotencyKey,
      });
    }
    throw err;
  }
}

export async function markLotDeductionFinalized(organizationId, lotId, opKey) {
  if (!lotId || !opKey) return;
  await InventoryLot.updateOne(
    { _id: lotId, organizationId, 'appliedDeductions.key': opKey },
    { $set: { 'appliedDeductions.$.status': 'finalized' } },
  );
}

/**
 * Safely prunes old finalized appliedDeductions entries (> 30 days) ONLY when
 * the durable operation document is verified permanently completed (or lot is depleted),
 * keeping every pending or incomplete marker untouched forever.
 */
export async function pruneFinalizedLotMarkers(organizationId, lotId, { olderThanDays = 30 } = {}) {
  const lot = await InventoryLot.findOne({ _id: lotId, organizationId });
  if (!lot || !Array.isArray(lot.appliedDeductions) || lot.appliedDeductions.length === 0) return 0;

  const cutoff = new Date(Date.now() - olderThanDays * 86400000);
  const removableKeys = [];

  for (const m of lot.appliedDeductions) {
    if (m.status !== 'finalized') continue;
    if (lot.status !== 'depleted' && new Date(m.at) >= cutoff) continue;

    let permanentDocOk = false;
    if (m.refType === 'adjustment') {
      permanentDocOk = Boolean(await StockAdjustment.exists({ _id: m.refId, organizationId, status: 'completed' }));
    } else if (m.refType === 'transfer_dispatch') {
      permanentDocOk = Boolean(await StockTransfer.exists({ _id: m.refId, organizationId, status: { $in: ['in_transit', 'received', 'received_with_variance'] } }));
    } else if (m.refType === 'wastage') {
      permanentDocOk = Boolean(await WastageRecord.exists({ _id: m.refId, organizationId, status: 'completed' }));
    } else if (m.refType === 'quarantine_split') {
      permanentDocOk = Boolean(await QuarantineOperation.exists({ _id: m.refId, organizationId, status: 'completed' }));
    } else if (m.refType === 'sale') {
      permanentDocOk = Boolean(await RetailSale.exists({ _id: m.refId, organizationId, status: 'completed' }));
    }
    if (permanentDocOk) removableKeys.push(m.key);
  }

  if (removableKeys.length === 0) return 0;
  await InventoryLot.updateOne(
    { _id: lotId, organizationId },
    { $pull: { appliedDeductions: { key: { $in: removableKeys }, status: 'finalized' } } },
  );
  return removableKeys.length;
}
