import Store from '../models/Store.js';
import Product from '../models/Product.js';
import InventoryLot from '../models/InventoryLot.js';
import StockTransfer from '../models/StockTransfer.js';
import TransferReceipt from '../models/TransferReceipt.js';
import RetailAuditEvent from '../models/RetailAuditEvent.js';
import { HttpError } from '../utils/HttpError.js';
import { validId, hasStoreAccess } from '../utils/retailMasterRules.js';
import { fromMilliUnits, indiaToday } from '../utils/retailProcurementRules.js';
import { nextSequenceNumber } from './retailProcurementService.js';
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
  allocateLotsForDeduction,
  validateTransferCreateInput,
  buildTransferReceiptAllocations,
  isLotExpired,
  redactCostFieldsForRole,
} from '../utils/retailInventoryRules.js';

function transferVisibleToUser(transfer, user) {
  if (['admin', 'procurement'].includes(user.role)) return true;
  return hasStoreAccess(user, transfer.sourceStoreId) || hasStoreAccess(user, transfer.destinationStoreId);
}

export async function listTransfers(org, user, query = {}) {
  const filter = { organizationId: org };
  const isOrgWide = ['admin', 'procurement'].includes(user.role);
  const storeIds = Array.isArray(user.storeIds) ? user.storeIds : [];

  if (query.storeId) {
    if (!validId(query.storeId)) throw new HttpError(400, 'Invalid storeId');
    if (!hasStoreAccess(user, query.storeId)) throw new HttpError(403, 'Not authorized for this store');
    if (query.direction === 'outbound') filter.sourceStoreId = query.storeId;
    else if (query.direction === 'inbound') filter.destinationStoreId = query.storeId;
    else filter.$or = [{ sourceStoreId: query.storeId }, { destinationStoreId: query.storeId }];
  } else if (!isOrgWide) {
    if (query.direction === 'outbound') filter.sourceStoreId = { $in: storeIds };
    else if (query.direction === 'inbound') filter.destinationStoreId = { $in: storeIds };
    else filter.$or = [{ sourceStoreId: { $in: storeIds } }, { destinationStoreId: { $in: storeIds } }];
  }

  if (query.status && query.status !== 'all') filter.status = query.status;
  const rows = await StockTransfer.find(filter).sort({ createdAt: -1 }).limit(100).lean();
  return redactCostFieldsForRole(rows, user.role);
}

export async function getTransferDetail(org, user, id) {
  if (!validId(id)) throw new HttpError(400, 'Invalid transfer ID');
  const transfer = await StockTransfer.findOne({ _id: id, organizationId: org }).lean();
  if (!transfer) throw new HttpError(404, 'Stock transfer not found');
  if (!transferVisibleToUser(transfer, user)) throw new HttpError(403, 'Not authorized for this transfer');
  const receipts = await TransferReceipt.find({ organizationId: org, transferId: transfer._id }).sort({ createdAt: 1 }).lean();
  return redactCostFieldsForRole({ transfer, receipts }, user.role);
}

export async function listTransferReceipts(org, user, transferId = null) {
  const filter = { organizationId: org };
  if (transferId) {
    if (!validId(transferId)) throw new HttpError(400, 'Invalid transfer ID');
    filter.transferId = transferId;
  } else if (!['admin', 'procurement'].includes(user.role)) {
    const storeIds = Array.isArray(user.storeIds) ? user.storeIds : [];
    filter.$or = [{ sourceStoreId: { $in: storeIds } }, { destinationStoreId: { $in: storeIds } }];
  }
  const rows = await TransferReceipt.find(filter).sort({ createdAt: -1 }).limit(100).lean();
  return redactCostFieldsForRole(rows, user.role);
}

export async function createTransfer(org, user, body) {
  if (!['admin', 'procurement', 'manager'].includes(user.role)) {
    throw new HttpError(403, 'Store Staff cannot initiate inter-store transfers');
  }
  const productIds = (body?.items || []).map(i => i?.productId).filter(validId);
  const products = await Product.find({ organizationId: org, _id: { $in: productIds } }).lean();
  const productMap = new Map(products.map(p => [String(p._id), p]));

  const parsed = validateTransferCreateInput(body, productMap);
  const [sourceStore, destStore] = await Promise.all([
    Store.findOne({ _id: parsed.sourceStoreId, organizationId: org }),
    Store.findOne({ _id: parsed.destinationStoreId, organizationId: org }),
  ]);
  if (!sourceStore || sourceStore.active === false) throw new HttpError(409, 'Select an active source store');
  if (!destStore || destStore.active === false) throw new HttpError(409, 'Select an active destination store');

  if (user.role === 'manager') {
    const canSource = hasStoreAccess(user, sourceStore._id);
    const canDest = hasStoreAccess(user, destStore._id);
    if (!canSource && !canDest) {
      throw new HttpError(403, 'Managers can only create transfers involving their assigned stores');
    }
  }

  if (parsed.createIdempotencyKey) {
    const existing = await StockTransfer.findOne({ organizationId: org, createIdempotencyKey: parsed.createIdempotencyKey });
    if (existing) {
      if (existing.createPayloadHash !== parsed.createPayloadHash) {
        throw new HttpError(409, 'Idempotency key already used with a different transfer payload', null, 'IDEMPOTENCY_KEY_REUSE_MISMATCH');
      }
      return { transfer: redactCostFieldsForRole(existing, user.role), replayed: true };
    }
  }

  // Inbound request from another branch or manager request requires approval from source authority
  const hasSourceAuthority = ['admin', 'procurement'].includes(user.role) || hasStoreAccess(user, sourceStore._id);
  const initialStatus = hasSourceAuthority && body.submitForApproval !== true ? 'approved' : 'pending_approval';
  const transferNumber = await nextSequenceNumber(org, 'trf', 'TRF');

  let doc;
  try {
    doc = await StockTransfer.create({
      organizationId: org,
      transferNumber,
      sourceStoreId: sourceStore._id,
      sourceStoreName: sourceStore.name,
      sourceStoreCode: sourceStore.code,
      destinationStoreId: destStore._id,
      destinationStoreName: destStore.name,
      destinationStoreCode: destStore.code,
      status: initialStatus,
      items: parsed.items,
      createIdempotencyKey: parsed.createIdempotencyKey,
      createPayloadHash: parsed.createPayloadHash,
      notes: parsed.notes,
      requestedBy: user._id,
      requestedByName: user.name,
      requestedByRole: user.role,
      ...(initialStatus === 'approved' ? { approvedBy: user._id, approvedByName: user.name, approvedAt: new Date() } : {}),
    });
  } catch (err) {
    if (err?.code === 11000 && parsed.createIdempotencyKey) {
      const raced = await StockTransfer.findOne({ organizationId: org, createIdempotencyKey: parsed.createIdempotencyKey });
      if (raced) {
        if (raced.createPayloadHash !== parsed.createPayloadHash) {
          throw new HttpError(409, 'Idempotency key already used with a different transfer payload', null, 'IDEMPOTENCY_KEY_REUSE_MISMATCH');
        }
        return { transfer: redactCostFieldsForRole(raced, user.role), replayed: true };
      }
    }
    throw err;
  }

  return { transfer: redactCostFieldsForRole(doc, user.role), replayed: false };
}

export async function approveTransfer(org, user, id) {
  if (!['admin', 'procurement', 'manager'].includes(user.role)) throw new HttpError(403, 'Access denied');
  if (!validId(id)) throw new HttpError(400, 'Invalid transfer ID');
  const transfer = await StockTransfer.findOne({ _id: id, organizationId: org });
  if (!transfer) throw new HttpError(404, 'Transfer not found');
  if (!['admin', 'procurement'].includes(user.role) && !hasStoreAccess(user, transfer.sourceStoreId)) {
    throw new HttpError(403, 'Only Admin, Procurement, or an assigned Source Store Manager can approve this transfer');
  }
  if (String(transfer.requestedBy) === String(user._id)) {
    throw new HttpError(403, 'Self-approval of transfer requests is prohibited');
  }
  if (transfer.status !== 'pending_approval') {
    throw new HttpError(409, `Transfer in status "${transfer.status}" cannot be approved`);
  }

  const updated = await StockTransfer.findOneAndUpdate(
    { _id: transfer._id, organizationId: org, __v: transfer.__v, status: 'pending_approval' },
    { $set: { status: 'approved', approvedBy: user._id, approvedByName: user.name, approvedAt: new Date() }, $inc: { __v: 1 } },
    { new: true },
  );
  if (!updated) throw new HttpError(409, 'Transfer updated concurrently; refresh and retry');
  return redactCostFieldsForRole(updated, user.role);
}

export async function cancelTransfer(org, user, id, body = {}) {
  if (!['admin', 'procurement', 'manager'].includes(user.role)) throw new HttpError(403, 'Access denied');
  if (!validId(id)) throw new HttpError(400, 'Invalid transfer ID');
  const transfer = await StockTransfer.findOne({ _id: id, organizationId: org });
  if (!transfer) throw new HttpError(404, 'Transfer not found');
  if (!transferVisibleToUser(transfer, user)) throw new HttpError(403, 'Not authorized for this transfer');
  if (!['draft', 'pending_approval', 'approved'].includes(transfer.status)) {
    throw new HttpError(409, 'Dispatched or completed transfers cannot be cancelled');
  }

  const updated = await StockTransfer.findOneAndUpdate(
    { _id: transfer._id, organizationId: org, __v: transfer.__v, status: { $in: ['draft', 'pending_approval', 'approved'] } },
    {
      $set: {
        status: 'cancelled',
        cancelledBy: user._id,
        cancelledByName: user.name,
        cancelledAt: new Date(),
        cancelReason: typeof body?.reason === 'string' ? body.reason.trim().slice(0, 300) : '',
      },
      $inc: { __v: 1 },
    },
    { new: true },
  );
  if (!updated) throw new HttpError(409, 'Transfer state changed concurrently');
  return redactCostFieldsForRole(updated, user.role);
}

export async function reconcileTransferDispatch(org, transfer, { actor = null, _faultHook = null } = {}) {
  if (['in_transit', 'received', 'received_with_variance'].includes(transfer.status)) return transfer;
  if (transfer.status !== 'dispatching') {
    throw new HttpError(409, `Transfer in status "${transfer.status}" cannot be reconciled for dispatch`);
  }

  const sourceStore = await Store.findOne({ _id: transfer.sourceStoreId, organizationId: org });
  if (!sourceStore || sourceStore.active === false) {
    throw new HttpError(409, 'Source store is inactive and cannot dispatch stock');
  }

  const guardCtx = await acquireMutationGuards(
    org,
    transfer.items.map(it => ({ storeId: transfer.sourceStoreId, productId: it.productId })),
    { holderType: 'transfer_dispatch', holderId: transfer._id, mode: 'mutate', _faultHook },
  );

  let lostGuard = false;
  try {
    transfer.lockToken = guardCtx.lockToken;
    transfer.lockedEpochs = guardCtx.epochs;

    // Allocate FEFO/FIFO lots once if not already frozen on the transfer document
    const todayIso = indiaToday();
    for (const item of transfer.items) {
      if (Array.isArray(item.dispatchedLots) && item.dispatchedLots.length > 0) continue;
      const lots = (await InventoryLot.find({
        organizationId: org,
        storeId: transfer.sourceStoreId,
        productId: item.productId,
        status: 'active',
        quantityOnHandMilli: { $gt: 0 },
      }).lean()).filter(l => !isLotExpired(l, todayIso));

      const picked = allocateLotsForDeduction(lots, item.requestedQtyMilli, item.trackBatchExpiry);
      item.dispatchedQtyMilli = item.requestedQtyMilli;
      item.dispatchedQty = fromMilliUnits(item.requestedQtyMilli);
      item.dispatchedLots = picked.map((p, k) => ({
        lotAllocKey: `${item.lineKey}:${k}`,
        opKey: `trf_dispatch:${transfer._id}:${item.lineKey}:${p.lotId}`,
        sourceLotId: p.lotId,
        batchNumber: p.batchNumber,
        expiryDate: p.expiryDate,
        unitCostPaise: p.unitCostPaise,
        qtyMilli: p.qtyMilli,
        receivedGoodMilli: 0,
        receivedDamagedMilli: 0,
        shortageMilli: 0,
        sourceDeducted: false,
        sourceMovementDone: false,
      }));
    }
    await transfer.save();

    for (const item of transfer.items) {
      const lockedEpoch = guardCtx.epochs[`${transfer.sourceStoreId}:${item.productId}`];
      for (const dl of item.dispatchedLots) {
        if (dl.sourceDeducted) continue;
        await renewGuards(org, guardCtx.guards, guardCtx.lockToken);
        await atomicDeductLot({
          organizationId: org,
          storeId: transfer.sourceStoreId,
          lotId: dl.sourceLotId,
          deductMilli: dl.qtyMilli,
          opKey: dl.opKey,
          refType: 'transfer_dispatch',
          refId: transfer._id,
          allowedStatuses: ['active'],
          lockedEpoch,
        });
        if (_faultHook) await _faultHook('after_transfer_source_deduct', { transfer, item, dl });
        dl.sourceDeducted = true;
        await transfer.save();
      }
    }

    transfer.dispatchStage = 'writing_movements';
    await transfer.save();

    const now = new Date();
    const actorInfo = actor || { _id: transfer.dispatchedBy || transfer.requestedBy, name: transfer.dispatchedByName || transfer.requestedByName, role: transfer.requestedByRole };
    for (const item of transfer.items) {
      for (const dl of item.dispatchedLots) {
        if (dl.sourceMovementDone) continue;
        await appendIdempotentMovement({
          organizationId: org,
          storeId: transfer.sourceStoreId,
          productId: item.productId,
          lotId: dl.sourceLotId,
          type: 'transfer_out',
          stockBucket: 'sellable',
          quantityDeltaMilli: -dl.qtyMilli,
          unit: item.unit,
          unitCostPaise: dl.unitCostPaise,
          reason: `Transfer ${transfer.transferNumber} dispatched to ${transfer.destinationStoreCode}`,
          referenceType: 'transfer',
          referenceId: transfer._id,
          sourceLineKey: dl.lotAllocKey,
          actorId: actorInfo._id,
          actorName: actorInfo.name,
          actorRole: actorInfo.role,
          at: now,
        });
        dl.sourceMovementDone = true;
        await transfer.save();
        if (_faultHook) await _faultHook('after_transfer_out_movement', { transfer, item, dl });
      }
    }

    for (const item of transfer.items) {
      for (const dl of item.dispatchedLots) {
        await markLotDeductionFinalized(org, dl.sourceLotId, dl.opKey);
      }
    }

    transfer.status = 'in_transit';
    transfer.dispatchStage = 'dispatched';
    transfer.dispatchedAt = transfer.dispatchedAt || new Date();
    transfer.processingError = '';
    await transfer.save();
    return transfer;
  } catch (err) {
    if (err?.code === 'GUARD_OWNERSHIP_LOST' || err?.code === 'GUARD_FENCE_LOST') lostGuard = true;
    transfer.processingError = String(err?.message || 'Transfer dispatch failed').slice(0, 300);
    await transfer.save().catch(() => {});
    throw err;
  } finally {
    if (!lostGuard) {
      await releaseGuards(org, guardCtx.guards, guardCtx.lockToken);
    }
  }
}

export async function dispatchTransfer(org, user, id, body = {}, opts = {}) {
  if (!['admin', 'procurement', 'manager'].includes(user.role)) {
    throw new HttpError(403, 'Not authorized to dispatch transfers');
  }
  if (!validId(id)) throw new HttpError(400, 'Invalid transfer ID');
  const idempotencyKey = normalizeIdempotencyKey(body?.idempotencyKey, 'transfer-dispatch');
  const payloadHash = sha256Payload({ transferId: String(id), action: 'dispatch' });

  // Fast replay check across entire org for dispatchIdempotencyKey uniqueness
  const byKey = await StockTransfer.findOne({ organizationId: org, dispatchIdempotencyKey: idempotencyKey });
  if (byKey) {
    if (String(byKey._id) !== String(id) || byKey.dispatchPayloadHash !== payloadHash) {
      throw new HttpError(409, 'Dispatch idempotency key already used for a different payload', null, 'IDEMPOTENCY_KEY_REUSE_MISMATCH');
    }
    if (['in_transit', 'received', 'received_with_variance'].includes(byKey.status)) {
      return { transfer: redactCostFieldsForRole(byKey, user.role), replayed: true };
    }
    const done = await reconcileTransferDispatch(org, byKey, { actor: user, ...opts });
    return { transfer: redactCostFieldsForRole(done, user.role), replayed: false };
  }

  const transfer = await StockTransfer.findOne({ _id: id, organizationId: org });
  if (!transfer) throw new HttpError(404, 'Transfer not found');
  if (!hasStoreAccess(user, transfer.sourceStoreId)) {
    throw new HttpError(403, 'Only Admin, Procurement, or an assigned Source Store Manager can dispatch this transfer');
  }
  if (transfer.status !== 'approved') {
    throw new HttpError(409, `Transfer in status "${transfer.status}" cannot be dispatched`);
  }

  let claimed;
  try {
    claimed = await StockTransfer.findOneAndUpdate(
      { _id: transfer._id, organizationId: org, __v: transfer.__v, status: 'approved', dispatchIdempotencyKey: null },
      {
        $set: {
          status: 'dispatching',
          dispatchStage: 'deducting_lots',
          dispatchIdempotencyKey: idempotencyKey,
          dispatchPayloadHash: payloadHash,
          dispatchedBy: user._id,
          dispatchedByName: user.name,
        },
        $inc: { __v: 1 },
      },
      { new: true },
    );
  } catch (err) {
    if (err?.code !== 11000) throw err;
  }

  if (!claimed) {
    const raced = await StockTransfer.findOne({ _id: transfer._id, organizationId: org });
    if (raced?.dispatchIdempotencyKey === idempotencyKey) {
      if (['in_transit', 'received', 'received_with_variance'].includes(raced.status)) {
        return { transfer: redactCostFieldsForRole(raced, user.role), replayed: true };
      }
      const done = await reconcileTransferDispatch(org, raced, { actor: user, ...opts });
      return { transfer: redactCostFieldsForRole(done, user.role), replayed: false };
    }
    throw new HttpError(409, 'Transfer dispatch already claimed concurrently; refresh and retry');
  }

  const done = await reconcileTransferDispatch(org, claimed, { actor: user, ...opts });
  return { transfer: redactCostFieldsForRole(done, user.role), replayed: false };
}

function applyReceiptToTransferItems(transferItems, receiptItems) {
  const recMap = new Map(receiptItems.map(r => [r.lineKey, r]));
  let allAccounted = true;
  let hasAnyVariance = false;

  const updatedItems = transferItems.map(item => {
    const plain = typeof item.toObject === 'function' ? item.toObject() : { ...item };
    const rec = recMap.get(plain.lineKey);
    if (rec) {
      plain.cumulativeReceivedQtyMilli = (plain.cumulativeReceivedQtyMilli || 0) + rec.receivedQtyMilli;
      plain.cumulativeDamagedQtyMilli = (plain.cumulativeDamagedQtyMilli || 0) + rec.damagedQtyMilli;
      plain.cumulativeShortageQtyMilli = (plain.cumulativeShortageQtyMilli || 0) + rec.shortageQtyMilli;
      plain.cumulativeReceivedQty = fromMilliUnits(plain.cumulativeReceivedQtyMilli);
      plain.cumulativeDamagedQty = fromMilliUnits(plain.cumulativeDamagedQtyMilli);
      plain.cumulativeShortageQty = fromMilliUnits(plain.cumulativeShortageQtyMilli);

      const allocByKey = new Map(rec.lotAllocations.map(a => [a.lotAllocKey, a]));
      plain.dispatchedLots = plain.dispatchedLots.map(dl => {
        const alloc = allocByKey.get(dl.lotAllocKey);
        if (!alloc) return dl;
        const nextGood = (dl.receivedGoodMilli || 0) + alloc.goodQtyMilli;
        const nextDmg = (dl.receivedDamagedMilli || 0) + alloc.damagedQtyMilli;
        const nextShort = (dl.shortageMilli || 0) + alloc.shortageMilli;
        if (nextGood + nextDmg + nextShort > dl.qtyMilli) {
          throw new HttpError(409, `${plain.sku}: source lot receipt allocation exceeded dispatched quantity`);
        }
        return {
          ...dl,
          receivedGoodMilli: nextGood,
          receivedDamagedMilli: nextDmg,
          shortageMilli: nextShort,
        };
      });
    }

    const totalAccounted =
      (plain.cumulativeReceivedQtyMilli || 0) +
      (plain.cumulativeDamagedQtyMilli || 0) +
      (plain.cumulativeShortageQtyMilli || 0);
    if (totalAccounted < plain.dispatchedQtyMilli) allAccounted = false;
    if ((plain.cumulativeDamagedQtyMilli || 0) > 0 || (plain.cumulativeShortageQtyMilli || 0) > 0) {
      hasAnyVariance = true;
    }
    return plain;
  });

  const nextStatus = allAccounted
    ? (hasAnyVariance ? 'received_with_variance' : 'received')
    : 'in_transit';
  return { items: updatedItems, status: nextStatus, closed: allAccounted };
}

export async function reconcileTransferReceipt(org, receipt, { _faultHook = null } = {}) {
  if (receipt.status === 'completed') return receipt;
  if (receipt.processingStage !== 'created') {
    receipt.retryCount = (receipt.retryCount || 0) + 1;
  }

  let transferApplied = Boolean(
    receipt.transferUpdated ||
    await StockTransfer.exists({ _id: receipt.transferId, organizationId: org, appliedReceiptIds: receipt._id }),
  );

  if (!transferApplied) {
    const transfer = await StockTransfer.findOne({ _id: receipt.transferId, organizationId: org });
    if (!transfer) throw new HttpError(404, 'Parent stock transfer not found');
    let next;
    try {
      next = applyReceiptToTransferItems(transfer.items, receipt.items);
    } catch (err) {
      receipt.status = 'failed';
      receipt.lastError = err.message;
      await receipt.save();
      throw err;
    }

    const updated = await StockTransfer.findOneAndUpdate(
      {
        _id: transfer._id,
        organizationId: org,
        __v: transfer.__v,
        appliedReceiptIds: { $ne: receipt._id },
        status: 'in_transit',
      },
      {
        $set: {
          items: next.items,
          status: next.status,
          ...(next.closed ? { closedAt: new Date() } : {}),
        },
        $push: { appliedReceiptIds: receipt._id },
        $inc: { __v: 1 },
      },
      { new: true },
    );
    if (!updated) {
      const existsNow = await StockTransfer.exists({ _id: transfer._id, organizationId: org, appliedReceiptIds: receipt._id });
      if (!existsNow) {
        receipt.status = 'failed';
        receipt.lastError = 'Stock transfer modified concurrently; refresh and retry';
        await receipt.save();
        throw new HttpError(409, 'Stock transfer modified concurrently; refresh and retry');
      }
    }
    transferApplied = true;
  }

  // Once receipt._id is in appliedReceiptIds, keep receipt recoverable forever.
  const guardCtx = await acquireMutationGuards(
    org,
    receipt.items.map(it => ({ storeId: receipt.destinationStoreId, productId: it.productId })),
    { holderType: 'transfer_receipt', holderId: receipt._id, mode: 'mutate', _faultHook },
  );

  let lostGuard = false;
  try {
    receipt.lockToken = guardCtx.lockToken;
    receipt.lockedEpochs = guardCtx.epochs;
    if (!receipt.transferUpdated || receipt.processingStage === 'created') {
      receipt.transferUpdated = true;
      receipt.processingStage = 'transfer_updated';
      receipt.status = 'processing';
      receipt.lastError = '';
      await receipt.save();
    }

    const receivedAt = new Date(`${receipt.receivedDate}T00:00:00.000Z`);
    for (const item of receipt.items) {
      const pairKey = `${receipt.destinationStoreId}:${item.productId}`;
      const lockedEpoch = guardCtx.epochs[pairKey];
      const itemGuards = guardCtx.guards.filter(g => g.key === pairKey);

      for (const alloc of item.lotAllocations) {
        if (alloc.goodQtyMilli > 0 && (!alloc.activeLotCreated || !alloc.activeLotPromoted)) {
          await renewGuards(org, guardCtx.guards, guardCtx.lockToken);
          const { lot } = await upsertAndPromoteFencedLot({
            organizationId: org,
            storeId: receipt.destinationStoreId,
            productId: item.productId,
            sourceType: 'transfer',
            sourceRefId: receipt._id,
            sourceLineKey: alloc.activeSourceLineKey,
            parentLotId: alloc.sourceLotId,
            unit: item.unit,
            unitCostPaise: alloc.unitCostPaise,
            qtyMilli: alloc.goodQtyMilli,
            batchNumber: alloc.batchNumber || '',
            expiryDate: alloc.expiryDate ? new Date(`${alloc.expiryDate}T00:00:00.000Z`) : null,
            receivedAt,
            targetStatus: 'active',
            lockedEpoch,
            heldGuards: itemGuards,
            lockToken: guardCtx.lockToken,
            _faultHook,
          });
          alloc.activeLotId = lot._id;
          alloc.activeLotCreated = true;
          alloc.activeLotPromoted = true;
          await receipt.save();
        }

        if (alloc.damagedQtyMilli > 0 && (!alloc.quarantinedLotCreated || !alloc.quarantinedLotPromoted)) {
          await renewGuards(org, guardCtx.guards, guardCtx.lockToken);
          const { lot: qLot } = await upsertAndPromoteFencedLot({
            organizationId: org,
            storeId: receipt.destinationStoreId,
            productId: item.productId,
            sourceType: 'transfer',
            sourceRefId: receipt._id,
            sourceLineKey: alloc.quarantinedSourceLineKey,
            parentLotId: alloc.sourceLotId,
            unit: item.unit,
            unitCostPaise: alloc.unitCostPaise,
            qtyMilli: alloc.damagedQtyMilli,
            batchNumber: alloc.batchNumber || '',
            expiryDate: alloc.expiryDate ? new Date(`${alloc.expiryDate}T00:00:00.000Z`) : null,
            receivedAt,
            targetStatus: 'quarantined',
            quarantineMeta: {
              quarantinedAt: new Date(),
              quarantinedBy: receipt.receivedBy,
              quarantineReason: 'damaged_in_transit',
              quarantineNotes: `Transfer ${receipt.transferNumber} (${receipt.receiptNumber})`,
            },
            lockedEpoch,
            heldGuards: itemGuards,
            lockToken: guardCtx.lockToken,
            _faultHook,
          });
          alloc.quarantinedLotId = qLot._id;
          alloc.quarantinedLotCreated = true;
          alloc.quarantinedLotPromoted = true;
          await receipt.save();
        }
      }
    }

    receipt.processingStage = 'applying_lots';
    await receipt.save();

    const now = new Date();
    for (const item of receipt.items) {
      for (const alloc of item.lotAllocations) {
        if (alloc.goodQtyMilli > 0 && !alloc.activeMovementDone) {
          await appendIdempotentMovement({
            organizationId: org,
            storeId: receipt.destinationStoreId,
            productId: item.productId,
            lotId: alloc.activeLotId,
            type: 'transfer_in',
            stockBucket: 'sellable',
            quantityDeltaMilli: alloc.goodQtyMilli,
            unit: item.unit,
            unitCostPaise: alloc.unitCostPaise,
            reason: `Transfer receipt ${receipt.receiptNumber} (${receipt.transferNumber}) from ${receipt.sourceStoreCode}`,
            referenceType: 'transfer_receipt',
            referenceId: receipt._id,
            sourceLineKey: `${alloc.allocKey}:good`,
            actorId: receipt.receivedBy,
            actorName: receipt.receivedByName,
            actorRole: receipt.receivedByRole,
            at: now,
          });
          alloc.activeMovementDone = true;
          await receipt.save();
        }

        if (alloc.damagedQtyMilli > 0 && !alloc.quarantinedMovementDone) {
          await appendIdempotentMovement({
            organizationId: org,
            storeId: receipt.destinationStoreId,
            productId: item.productId,
            lotId: alloc.quarantinedLotId,
            type: 'transfer_in',
            stockBucket: 'quarantined',
            quantityDeltaMilli: alloc.damagedQtyMilli,
            unit: item.unit,
            unitCostPaise: alloc.unitCostPaise,
            reason: `Transfer receipt ${receipt.receiptNumber}: damaged in transit — quarantined (non-sellable)`,
            referenceType: 'transfer_receipt',
            referenceId: receipt._id,
            sourceLineKey: `${alloc.allocKey}:dmg`,
            actorId: receipt.receivedBy,
            actorName: receipt.receivedByName,
            actorRole: receipt.receivedByRole,
            at: now,
          });
          alloc.quarantinedMovementDone = true;
          await receipt.save();
        }

        if (alloc.damagedQtyMilli > 0 && !alloc.damagedAuditDone) {
          await appendIdempotentAudit({
            organizationId: org,
            storeId: receipt.destinationStoreId,
            productId: item.productId,
            lotId: alloc.quarantinedLotId,
            action: 'retail.transfer.received_damaged',
            stockBucket: 'quarantined',
            referenceType: 'transfer_receipt',
            referenceId: receipt._id,
            idempotencyKey: `audit:${receipt._id}:${alloc.allocKey}:dmg`,
            actorId: receipt.receivedBy,
            actorName: receipt.receivedByName,
            actorRole: receipt.receivedByRole,
            summary: `${fromMilliUnits(alloc.damagedQtyMilli)} ${item.unit} of ${item.sku} received damaged into quarantine (${receipt.receiptNumber})`,
            metadata: { transferNumber: receipt.transferNumber, receiptNumber: receipt.receiptNumber, batchNumber: alloc.batchNumber },
          });
          alloc.damagedAuditDone = true;
          await receipt.save();
          if (_faultHook) await _faultHook('after_transfer_damaged_audit', { receipt, item, alloc });
        }

        if (alloc.shortageMilli > 0 && !alloc.shortageAuditDone) {
          await appendIdempotentAudit({
            organizationId: org,
            storeId: receipt.destinationStoreId,
            productId: item.productId,
            lotId: alloc.sourceLotId,
            action: 'retail.transfer.shortage_recorded',
            stockBucket: 'none',
            referenceType: 'transfer_receipt',
            referenceId: receipt._id,
            idempotencyKey: `audit:${receipt._id}:${alloc.allocKey}:short`,
            actorId: receipt.receivedBy,
            actorName: receipt.receivedByName,
            actorRole: receipt.receivedByRole,
            summary: `${fromMilliUnits(alloc.shortageMilli)} ${item.unit} missing in transit (${receipt.receiptNumber}); no destination lot created`,
            metadata: { transferNumber: receipt.transferNumber, receiptNumber: receipt.receiptNumber, batchNumber: alloc.batchNumber },
          });
          alloc.shortageAuditDone = true;
          await receipt.save();
        }
      }
    }

    receipt.processingStage = 'completed';
    receipt.status = 'completed';
    receipt.auditDone = true;
    receipt.completedAt = new Date();
    receipt.lastError = '';
    await receipt.save();
    return receipt;
  } catch (err) {
    if (err?.code === 'GUARD_OWNERSHIP_LOST' || err?.code === 'GUARD_FENCE_LOST') lostGuard = true;
    receipt.status = 'processing';
    receipt.transferUpdated = true;
    receipt.lastError = String(err?.message || 'Transfer receipt recovery needed').slice(0, 300);
    await receipt.save().catch(() => {});
    throw err;
  } finally {
    if (!lostGuard) {
      await releaseGuards(org, guardCtx.guards, guardCtx.lockToken);
    }
  }
}

export async function createTransferReceipt(org, user, transferId, body, opts = {}) {
  if (!validId(transferId)) throw new HttpError(400, 'Invalid transfer ID');
  const transfer = await StockTransfer.findOne({ _id: transferId, organizationId: org });
  if (!transfer) throw new HttpError(404, 'Stock transfer not found');
  if (!hasStoreAccess(user, transfer.destinationStoreId)) {
    throw new HttpError(403, 'You are not authorized to receive transfers at this destination store');
  }
  const destStore = await Store.findOne({ _id: transfer.destinationStoreId, organizationId: org });
  if (!destStore || destStore.active === false) {
    throw new HttpError(409, 'Destination store is inactive and cannot receive goods');
  }

  const rawKey = typeof body?.idempotencyKey === 'string' ? body.idempotencyKey.trim() : '';
  const existing = rawKey
    ? await TransferReceipt.findOne({ organizationId: org, idempotencyKey: rawKey })
    : null;

  if (existing) {
    if (String(existing.transferId) !== String(transfer._id)) {
      throw new HttpError(409, 'Idempotency key already used for a different transfer', null, 'IDEMPOTENCY_KEY_REUSE_MISMATCH');
    }
    const existingHashOnlyCheck = body;
    // Validate payload against transfer (or if completed return replay directly after checking canonical body shape)
    const parsedCheck = buildTransferReceiptAllocations(
      { ...transfer.toObject(), items: transfer.items.map(it => ({ ...it.toObject(), cumulativeReceivedQtyMilli: 0, cumulativeDamagedQtyMilli: 0, cumulativeShortageQtyMilli: 0, dispatchedLots: it.dispatchedLots.map(dl => ({ ...dl.toObject(), receivedGoodMilli: 0, receivedDamagedMilli: 0, shortageMilli: 0 })) })) },
      existingHashOnlyCheck,
    );
    if (existing.payloadHash !== parsedCheck.payloadHash) {
      throw new HttpError(409, 'Idempotency key already used with a different receipt payload', null, 'IDEMPOTENCY_KEY_REUSE_MISMATCH');
    }
    if (existing.status === 'completed') {
      const latestTransfer = await StockTransfer.findOne({ _id: transfer._id, organizationId: org }).lean();
      return {
        receipt: redactCostFieldsForRole(existing, user.role),
        transfer: redactCostFieldsForRole(latestTransfer, user.role),
        replayed: true,
      };
    }
    const done = await reconcileTransferReceipt(org, existing, opts);
    const latestTransfer = await StockTransfer.findOne({ _id: transfer._id, organizationId: org }).lean();
    return {
      receipt: redactCostFieldsForRole(done, user.role),
      transfer: redactCostFieldsForRole(latestTransfer, user.role),
      replayed: false,
    };
  }

  if (transfer.status !== 'in_transit') {
    throw new HttpError(409, `Transfer in status "${transfer.status}" is not currently in transit`);
  }

  const parsed = buildTransferReceiptAllocations(transfer, body);
  const receiptNumber = await nextSequenceNumber(org, 'trc', 'TRC');

  let rec;
  try {
    rec = await TransferReceipt.create({
      organizationId: org,
      receiptNumber,
      transferId: transfer._id,
      transferNumber: transfer.transferNumber,
      sourceStoreId: transfer.sourceStoreId,
      sourceStoreCode: transfer.sourceStoreCode,
      destinationStoreId: transfer.destinationStoreId,
      destinationStoreCode: transfer.destinationStoreCode,
      idempotencyKey: parsed.idempotencyKey,
      payloadHash: parsed.payloadHash,
      receivedDate: parsed.receivedDate,
      notes: parsed.notes,
      status: 'processing',
      processingStage: 'created',
      receivedBy: user._id,
      receivedByName: user.name,
      receivedByRole: user.role,
      items: parsed.items,
    });
  } catch (err) {
    if (err?.code === 11000) {
      const raced = await TransferReceipt.findOne({ organizationId: org, idempotencyKey: parsed.idempotencyKey });
      if (raced) {
        if (String(raced.transferId) !== String(transfer._id) || raced.payloadHash !== parsed.payloadHash) {
          throw new HttpError(409, 'Idempotency key already used with a different receipt payload', null, 'IDEMPOTENCY_KEY_REUSE_MISMATCH');
        }
        if (raced.status === 'completed') {
          const latestTransfer = await StockTransfer.findOne({ _id: transfer._id, organizationId: org }).lean();
          return {
            receipt: redactCostFieldsForRole(raced, user.role),
            transfer: redactCostFieldsForRole(latestTransfer, user.role),
            replayed: true,
          };
        }
        const done = await reconcileTransferReceipt(org, raced, opts);
        const latestTransfer = await StockTransfer.findOne({ _id: transfer._id, organizationId: org }).lean();
        return {
          receipt: redactCostFieldsForRole(done, user.role),
          transfer: redactCostFieldsForRole(latestTransfer, user.role),
          replayed: false,
        };
      }
    }
    throw err;
  }

  const done = await reconcileTransferReceipt(org, rec, opts);
  const latestTransfer = await StockTransfer.findOne({ _id: transfer._id, organizationId: org }).lean();
  return {
    receipt: redactCostFieldsForRole(done, user.role),
    transfer: redactCostFieldsForRole(latestTransfer, user.role),
    replayed: false,
  };
}

export async function reconcileTransferReceiptById(org, user, receiptId, opts = {}) {
  if (!['admin', 'procurement', 'manager'].includes(user.role)) throw new HttpError(403, 'Access denied');
  if (!validId(receiptId)) throw new HttpError(400, 'Invalid receipt ID');
  const receipt = await TransferReceipt.findOne({ _id: receiptId, organizationId: org });
  if (!receipt) throw new HttpError(404, 'Transfer receipt not found');
  if (!hasStoreAccess(user, receipt.destinationStoreId)) throw new HttpError(403, 'Not authorized for this store');
  const done = await reconcileTransferReceipt(org, receipt, opts);
  return redactCostFieldsForRole(done, user.role);
}
