import Vendor from '../models/Vendor.js';
import Store from '../models/Store.js';
import Product from '../models/Product.js';
import User from '../models/User.js';
import Organization from '../models/Organization.js';
import RetailSequence from '../models/RetailSequence.js';
import RetailPurchaseOrder from '../models/RetailPurchaseOrder.js';
import GoodsReceipt from '../models/GoodsReceipt.js';
import InventoryLot from '../models/InventoryLot.js';
import StockMovement from '../models/StockMovement.js';
import { HttpError } from '../utils/HttpError.js';
import { validId, vendorFields } from '../utils/sourcingRules.js';
import { hasStoreAccess } from '../utils/retailMasterRules.js';
import {
  acquireMutationGuards,
  releaseGuards,
  renewGuards,
  upsertAndPromoteFencedLot,
  appendIdempotentMovement,
  appendIdempotentAudit,
} from './stockMutationGuardService.js';
import { resolveOrgStoreId } from './retailMasterService.js';
import {
  indiaToday,
  toMilliUnits,
  approvalRequiredRoleForTotal,
  normalizePoInput,
  assertCanDecidePo,
  validateGrnInput,
  validateQuickReceiptInput,
  applyGrnToPoItems,
  poView,
  receivablePoView,
  grnView,
} from '../utils/retailProcurementRules.js';

export async function nextSequenceNumber(organizationId, key, prefix, now = new Date()) {
  const year = Number(indiaToday(now).slice(0, 4));
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const doc = await RetailSequence.findOneAndUpdate(
        { organizationId, key, year },
        { $inc: { seq: 1 } },
        { upsert: true, new: true },
      );
      return `${prefix}-${year}-${String(doc.seq).padStart(4, '0')}`;
    } catch (err) {
      if (err?.code === 11000 && attempt === 0) continue;
      throw err;
    }
  }
}

export function listRetailVendors(org) {
  return Vendor.find({ organizationId: org }).sort('name');
}

export async function createRetailVendor(org, body) {
  try {
    return await Vendor.create({ organizationId: org, ...vendorFields(body) });
  } catch (err) {
    if (err?.code === 11000) throw new HttpError(409, 'Vendor name already exists');
    throw err;
  }
}

export async function updateRetailVendor(org, id, body) {
  if (!validId(id) || typeof body?.active !== 'boolean') throw new HttpError(400, 'Invalid vendor status');
  const vendor = await Vendor.findOneAndUpdate(
    { _id: id, organizationId: org },
    { $set: { active: body.active } },
    { new: true },
  );
  if (!vendor) throw new HttpError(404, 'Vendor not found');
  return vendor;
}

async function assertEligibleApproverExists(org, po) {
  const excluded = [po.createdBy, ...(po.submittedBy ? [po.submittedBy] : [])];
  if (po.approvalRequiredRole === 'admin') {
    const hasAdmin = await User.exists({
      organizationId: org,
      role: 'admin',
      active: true,
      _id: { $nin: excluded },
    });
    if (!hasAdmin) {
      throw new HttpError(
        409,
        'Orders above ₹50,000 require approval from a different active Retail Administrator. Add another active administrator or reduce the order total to ₹50,000 or less before submitting.',
      );
    }
    return;
  }

  const hasApprover = await User.exists({
    organizationId: org,
    active: true,
    _id: { $nin: excluded },
    $or: [
      { role: 'admin' },
      { role: 'manager', storeIds: po.storeId },
    ],
  });
  if (!hasApprover) {
    throw new HttpError(
      409,
      'No eligible approver exists for this store. Assign an active Store Manager or add another Retail Administrator before submitting.',
    );
  }
}

async function loadPoMasterData(org, storeId, vendorId, productIds) {
  if (!validId(String(storeId || ''))) throw new HttpError(400, 'Select a valid destination store');
  if (!validId(String(vendorId || ''))) throw new HttpError(400, 'Select a valid supplier');

  const [store, vendor, products, orgDoc] = await Promise.all([
    Store.findOne({ _id: storeId, organizationId: org }),
    Vendor.findOne({ _id: vendorId, organizationId: org }),
    Product.find({ organizationId: org, _id: { $in: productIds } }),
    Organization.findById(org),
  ]);
  if (!store) throw new HttpError(404, 'Destination store not found');
  if (!vendor) throw new HttpError(404, 'Supplier not found');
  return {
    store,
    vendor,
    productMap: new Map(products.map(p => [String(p._id), p])),
    orgDoc,
  };
}

function poQueryForUser(org, user) {
  const filter = { organizationId: org };
  if (user.role === 'manager') {
    filter.storeId = { $in: Array.isArray(user.storeIds) ? user.storeIds : [] };
  }
  return filter;
}

export async function listRetailPos(org, user) {
  const rows = await RetailPurchaseOrder.find(poQueryForUser(org, user)).sort({ createdAt: -1 });
  return rows.map(po => poView(po, user));
}

export async function getRetailPoDetail(org, user, id) {
  if (!validId(id)) throw new HttpError(400, 'Invalid purchase order ID');
  const po = await RetailPurchaseOrder.findOne({ _id: id, organizationId: org });
  if (!po) throw new HttpError(404, 'Purchase order not found');
  if (user.role === 'manager' && !hasStoreAccess(user, po.storeId)) {
    throw new HttpError(403, 'Access denied to this store purchase order');
  }
  const grns = await GoodsReceipt.find({ organizationId: org, purchaseOrderId: po._id }).sort({ createdAt: -1 });
  return {
    ...poView(po, user),
    grns: grns.map(g => grnView(g, user)),
  };
}

export async function createRetailPo(org, user, body) {
  const productIds = Array.isArray(body?.items) ? body.items.map(i => String(i?.productId || '')).filter(validId) : [];
  const { store, vendor, productMap, orgDoc } = await loadPoMasterData(org, body?.storeId, body?.vendorId, productIds);
  const normalized = normalizePoInput(body, store, vendor, productMap);
  const approvalRequiredRole = approvalRequiredRoleForTotal(normalized.grandTotalPaise, orgDoc);
  const submitNow = body?.submit === true;

  if (submitNow) {
    await assertEligibleApproverExists(org, {
      createdBy: user._id,
      submittedBy: user._id,
      storeId: normalized.storeId,
      approvalRequiredRole,
    });
  }

  const poNumber = await nextSequenceNumber(org, 'po', 'RPO');
  const now = new Date();
  const history = [{ action: 'created', actorId: user._id, actorName: user.name, actorRole: user.role, note: '', at: now }];
  if (submitNow) {
    history.push({ action: 'submitted', actorId: user._id, actorName: user.name, actorRole: user.role, note: '', at: now });
  }

  const po = await RetailPurchaseOrder.create({
    organizationId: org,
    poNumber,
    ...normalized,
    status: submitNow ? 'pending_approval' : 'draft',
    approvalRequiredRole,
    createdBy: user._id,
    createdByName: user.name,
    ...(submitNow ? { submittedBy: user._id, submittedByName: user.name, submittedAt: now } : {}),
    history,
  });

  return poView(po, user);
}

export async function updateRetailPo(org, user, id, body) {
  if (!validId(id)) throw new HttpError(400, 'Invalid purchase order ID');
  const po = await RetailPurchaseOrder.findOne({ _id: id, organizationId: org });
  if (!po) throw new HttpError(404, 'Purchase order not found');
  if (po.status !== 'draft') throw new HttpError(409, 'Only draft purchase orders can be edited');

  const productIds = Array.isArray(body?.items) ? body.items.map(i => String(i?.productId || '')).filter(validId) : [];
  const { store, vendor, productMap, orgDoc } = await loadPoMasterData(org, body?.storeId, body?.vendorId, productIds);
  const normalized = normalizePoInput(body, store, vendor, productMap);

  Object.assign(po, normalized, {
    approvalRequiredRole: approvalRequiredRoleForTotal(normalized.grandTotalPaise, orgDoc),
  });
  po.history.push({ action: 'updated', actorId: user._id, actorName: user.name, actorRole: user.role, note: '', at: new Date() });
  await po.save();
  return poView(po, user);
}

export async function submitRetailPo(org, user, id) {
  if (!validId(id)) throw new HttpError(400, 'Invalid purchase order ID');
  const po = await RetailPurchaseOrder.findOne({ _id: id, organizationId: org });
  if (!po) throw new HttpError(404, 'Purchase order not found');
  if (po.status !== 'draft') throw new HttpError(409, 'Only draft purchase orders can be submitted');

  const productIds = (po.items || []).map(i => i.productId);
  const [store, vendor, products, orgDoc] = await Promise.all([
    Store.findOne({ _id: po.storeId, organizationId: org }),
    Vendor.findOne({ _id: po.vendorId, organizationId: org }),
    Product.find({ organizationId: org, _id: { $in: productIds } }),
    Organization.findById(org),
  ]);
  if (!store || store.active === false) throw new HttpError(409, 'Destination store is inactive');
  if (!vendor || vendor.active === false) throw new HttpError(409, 'Selected supplier is inactive');
  const productMap = new Map(products.map(p => [String(p._id), p]));
  for (const line of po.items) {
    const prod = productMap.get(String(line.productId));
    if (!prod || prod.active === false) {
      throw new HttpError(409, `Catalogue product ${line.productName} (${line.sku}) is inactive`);
    }
  }

  po.approvalRequiredRole = approvalRequiredRoleForTotal(po.grandTotalPaise, orgDoc);
  await assertEligibleApproverExists(org, {
    createdBy: po.createdBy,
    submittedBy: user._id,
    storeId: po.storeId,
    approvalRequiredRole: po.approvalRequiredRole,
  });

  const now = new Date();
  po.status = 'pending_approval';
  po.submittedBy = user._id;
  po.submittedByName = user.name;
  po.submittedAt = now;
  po.history.push({ action: 'submitted', actorId: user._id, actorName: user.name, actorRole: user.role, note: '', at: now });
  await po.save();
  return poView(po, user);
}

export async function decideRetailPo(org, user, id, body) {
  if (!validId(id)) throw new HttpError(400, 'Invalid purchase order ID');
  const po = await RetailPurchaseOrder.findOne({ _id: id, organizationId: org });
  if (!po) throw new HttpError(404, 'Purchase order not found');

  const action = body?.action;
  const note = typeof body?.note === 'string' ? body.note.trim().slice(0, 500) : '';
  assertCanDecidePo(po, user, action, note);

  const now = new Date();
  po.status = action === 'approve' ? 'ordered' : 'rejected';
  po.decidedBy = user._id;
  po.decidedByName = user.name;
  po.decidedAt = now;
  po.decisionNote = note;
  po.history.push({
    action: action === 'approve' ? 'approved' : 'rejected',
    actorId: user._id,
    actorName: user.name,
    actorRole: user.role,
    note,
    at: now,
  });

  try {
    await po.save();
  } catch (err) {
    if (err?.name === 'VersionError') throw new HttpError(409, 'Purchase order changed concurrently. Refresh and retry.');
    throw err;
  }
  return poView(po, user);
}

export async function cancelRetailPo(org, user, id, body) {
  if (!validId(id)) throw new HttpError(400, 'Invalid purchase order ID');
  const po = await RetailPurchaseOrder.findOne({ _id: id, organizationId: org });
  if (!po) throw new HttpError(404, 'Purchase order not found');
  if (!['draft', 'pending_approval', 'ordered'].includes(po.status)) {
    throw new HttpError(409, 'Only draft, pending, or unreceived ordered POs can be cancelled');
  }
  if (Array.isArray(po.appliedGrnIds) && po.appliedGrnIds.length > 0) {
    throw new HttpError(409, 'Cannot cancel a purchase order after goods have been received');
  }

  const note = typeof body?.note === 'string' ? body.note.trim().slice(0, 500) : '';
  po.status = 'cancelled';
  po.history.push({ action: 'cancelled', actorId: user._id, actorName: user.name, actorRole: user.role, note, at: new Date() });
  await po.save();
  return poView(po, user);
}

function storeScopedFilter(org, user) {
  const filter = { organizationId: org };
  if (!['admin', 'procurement'].includes(user.role)) {
    filter.storeId = { $in: Array.isArray(user.storeIds) ? user.storeIds : [] };
  }
  return filter;
}

export async function listReceivablePos(org, user) {
  const filter = {
    ...storeScopedFilter(org, user),
    status: { $in: ['ordered', 'partially_received'] },
  };
  const rows = await RetailPurchaseOrder.find(filter).sort({ createdAt: -1 });
  return rows.map(po => receivablePoView(po, user));
}

export async function listGrns(org, user) {
  const filter = {
    ...storeScopedFilter(org, user),
    receiptType: { $in: ['po_grn', null] },
  };
  const rows = await GoodsReceipt.find(filter).sort({ createdAt: -1 });
  return rows.map(g => grnView(g, user));
}

export async function reconcileGrn(org, grnDoc, actorRole = 'procurement') {
  if (grnDoc.status === 'completed') return grnDoc;
  if (grnDoc.processingStage !== 'created') {
    grnDoc.retryCount = (grnDoc.retryCount || 0) + 1;
  }

  // Step 1: Atomically apply GRN quantities onto PO if not already applied.
  let poAlreadyApplied = Boolean(
    grnDoc.poUpdated ||
    await RetailPurchaseOrder.exists({ _id: grnDoc.purchaseOrderId, organizationId: org, appliedGrnIds: grnDoc._id }),
  );

  if (!poAlreadyApplied) {
    const po = await RetailPurchaseOrder.findOne({ _id: grnDoc.purchaseOrderId, organizationId: org });
    if (!po) throw new HttpError(404, 'Purchase order not found');
    const store = await Store.findOne({ _id: po.storeId, organizationId: org });
    if (!store || store.active === false) {
      grnDoc.status = 'failed';
      grnDoc.lastError = 'Destination store is inactive';
      await grnDoc.save();
      throw new HttpError(409, 'Destination store is inactive and cannot receive goods');
    }

    let applied;
    try {
      applied = applyGrnToPoItems(po.items, grnDoc.items);
    } catch (err) {
      grnDoc.status = 'failed';
      grnDoc.lastError = err.message;
      await grnDoc.save();
      throw err;
    }

    const updatedPo = await RetailPurchaseOrder.findOneAndUpdate(
      {
        _id: po._id,
        organizationId: org,
        __v: po.__v,
        appliedGrnIds: { $ne: grnDoc._id },
        status: { $in: ['ordered', 'partially_received'] },
      },
      {
        $set: { items: applied.items, status: applied.status },
        $push: {
          appliedGrnIds: grnDoc._id,
          history: {
            action: 'goods received',
            actorId: grnDoc.receivedBy,
            actorName: grnDoc.receivedByName,
            actorRole,
            note: grnDoc.grnNumber,
            at: new Date(),
          },
        },
        $inc: { __v: 1 },
      },
      { new: true },
    );

    if (!updatedPo) {
      const appliedNow = await RetailPurchaseOrder.exists({ _id: po._id, organizationId: org, appliedGrnIds: grnDoc._id });
      if (!appliedNow) {
        grnDoc.status = 'failed';
        grnDoc.lastError = 'Purchase order changed concurrently. Refresh and try again.';
        await grnDoc.save();
        throw new HttpError(409, 'Purchase order changed concurrently. Refresh and try again.');
      }
      poAlreadyApplied = true;
    } else {
      poAlreadyApplied = true;
    }
  }

  // Once PO.appliedGrnIds contains grnDoc._id, NEVER mark this GRN terminally failed.
  const acceptedPairs = (grnDoc.items || [])
    .filter(line => (line.batches || []).some(b => (b.acceptedQty || 0) > 0))
    .map(line => ({ storeId: grnDoc.storeId, productId: line.productId }));
  const guardCtx = await acquireMutationGuards(org, acceptedPairs, {
    holderType: 'grn',
    holderId: grnDoc._id,
    mode: 'mutate',
  });
  let lostGuard = false;

  try {
    if (!grnDoc.poUpdated || grnDoc.processingStage === 'created') {
      grnDoc.poUpdated = true;
      grnDoc.processingStage = 'po_updated';
      grnDoc.status = 'processing';
      grnDoc.lastError = '';
      await grnDoc.save();
    }

    // Step 2: Idempotent InventoryLot upserts (created as pending_grn until GRN completes).
    const receivedAt = new Date(`${grnDoc.receivedDate}T00:00:00.000Z`);
    for (let i = 0; i < grnDoc.items.length; i++) {
      const line = grnDoc.items[i];
      const lockedEpoch = guardCtx.epochs[`${grnDoc.storeId}:${line.productId}`] ?? 0;
      for (let j = 0; j < line.batches.length; j++) {
        const batch = line.batches[j];
        if (!batch.acceptedQty || batch.acceptedQty <= 0) continue;
        if (batch.lotUpserted && batch.lotId) continue;

        const sourceLineKey = `${i}:${j}`;
        const existingLot = typeof InventoryLot.findOne === 'function' && InventoryLot.db?.readyState === 1
          ? await InventoryLot.findOne({ organizationId: org, sourceGrnId: grnDoc._id, sourceLineKey })
          : null;
        let lot = existingLot;
        if (lot && !lot.isFencePlaceholder && lot.status === 'active') {
          batch.lotId = lot._id;
          batch.lotUpserted = true;
          continue;
        }
        if (lot && (lot.fenceEpoch || 0) > lockedEpoch) {
          throw new HttpError(409, 'GRN lot worker fence lost before upsert; retry reconcile', null, 'GUARD_FENCE_LOST');
        }
        const qtyMilli = toMilliUnits(batch.acceptedQty);
        lot = await InventoryLot.findOneAndUpdate(
          { organizationId: org, sourceGrnId: grnDoc._id, sourceLineKey },
          {
            ...(lot?.isFencePlaceholder ? {
              $set: {
                initialQty: batch.acceptedQty,
                quantityOnHand: batch.acceptedQty,
                initialQtyMilli: qtyMilli,
                quantityOnHandMilli: qtyMilli,
                batchNumber: batch.batchNumber || '',
                mfgDate: batch.mfgDate ? new Date(`${batch.mfgDate}T00:00:00.000Z`) : null,
                expiryDate: batch.expiryDate ? new Date(`${batch.expiryDate}T00:00:00.000Z`) : null,
                unitCostPaise: line.unitCostPaise,
                receivedAt,
                isFencePlaceholder: false,
                fenceEpoch: lockedEpoch,
                status: 'pending_grn',
              },
            } : {
              $setOnInsert: {
                organizationId: org,
                storeId: grnDoc.storeId,
                productId: line.productId,
                sourceType: 'grn',
                sourceRefId: grnDoc._id,
                sourceGrnId: grnDoc._id,
                sourceLineKey,
                batchNumber: batch.batchNumber || '',
                mfgDate: batch.mfgDate ? new Date(`${batch.mfgDate}T00:00:00.000Z`) : null,
                expiryDate: batch.expiryDate ? new Date(`${batch.expiryDate}T00:00:00.000Z`) : null,
                unit: line.unit,
                unitCostPaise: line.unitCostPaise,
                initialQty: batch.acceptedQty,
                quantityOnHand: batch.acceptedQty,
                initialQtyMilli: qtyMilli,
                quantityOnHandMilli: qtyMilli,
                fenceEpoch: lockedEpoch,
                receivedAt,
                status: 'pending_grn',
              },
            }),
          },
          { upsert: true, new: true },
        );
        batch.lotId = lot._id;
        batch.lotUpserted = true;
      }
    }
    grnDoc.processingStage = 'lots_upserted';
    grnDoc.lastError = '';
    await grnDoc.save();

    // Step 3: Idempotent append-only StockMovement creation.
    const now = new Date();
    for (let i = 0; i < grnDoc.items.length; i++) {
      const line = grnDoc.items[i];
      for (let j = 0; j < line.batches.length; j++) {
        const batch = line.batches[j];
        if (!batch.acceptedQty || batch.acceptedQty <= 0) continue;
        if (batch.movementRecorded) continue;

        const sourceLineKey = `${i}:${j}`;
        try {
          await StockMovement.create({
            organizationId: org,
            storeId: grnDoc.storeId,
            productId: line.productId,
            lotId: batch.lotId,
            type: 'grn_receipt',
            stockBucket: 'sellable',
            quantityDelta: batch.acceptedQty,
            quantityDeltaMilli: toMilliUnits(batch.acceptedQty),
            unit: line.unit,
            unitCostPaise: line.unitCostPaise,
            reason: `GRN ${grnDoc.grnNumber} (${grnDoc.poNumber})`,
            referenceType: 'grn',
            referenceId: grnDoc._id,
            sourceLineKey,
            actorId: grnDoc.receivedBy,
            actorName: grnDoc.receivedByName,
            actorRole,
            at: now,
          });
        } catch (err) {
          if (err?.code !== 11000) throw err;
        }
        batch.movementRecorded = true;
      }
    }
    grnDoc.processingStage = 'movements_recorded';
    grnDoc.lastError = '';
    await grnDoc.save();

    // Step 4: Verify all accepted batches finished and expose lots as active sellable stock.
    for (const line of grnDoc.items) {
      for (const batch of line.batches) {
        if (batch.acceptedQty > 0 && (!batch.lotUpserted || !batch.lotId || !batch.movementRecorded)) {
          throw new Error('GRN batch reconciliation incomplete');
        }
      }
    }

    await renewGuards(org, guardCtx.guards, guardCtx.lockToken);
    await InventoryLot.updateMany(
      { organizationId: org, sourceGrnId: grnDoc._id, status: 'pending_grn', isFencePlaceholder: { $ne: true } },
      { $set: { status: 'active' } },
    );

    grnDoc.status = 'completed';
    grnDoc.processingStage = 'completed';
    grnDoc.completedAt = new Date();
    grnDoc.lastError = '';
    await grnDoc.save();
    return grnDoc;
  } catch (err) {
    if (err?.code === 'GUARD_OWNERSHIP_LOST' || err?.code === 'GUARD_FENCE_LOST') lostGuard = true;
    grnDoc.status = 'processing';
    grnDoc.poUpdated = true;
    grnDoc.lastError = String(err?.message || 'GRN reconciliation interrupted').slice(0, 300);
    await grnDoc.save().catch(console.error);
    throw err;
  } finally {
    if (!lostGuard) {
      await releaseGuards(org, guardCtx.guards, guardCtx.lockToken);
    }
  }
}

export async function createGrn(org, user, body) {
  const purchaseOrderId = String(body?.purchaseOrderId || '');
  if (!validId(purchaseOrderId)) throw new HttpError(400, 'Select a valid purchase order');

  const po = await RetailPurchaseOrder.findOne({ _id: purchaseOrderId, organizationId: org });
  if (!po) throw new HttpError(404, 'Purchase order not found');
  if (!hasStoreAccess(user, po.storeId)) {
    throw new HttpError(403, 'You are not authorized to receive goods for this store');
  }

  const store = await Store.findOne({ _id: po.storeId, organizationId: org });
  if (!store || store.active === false) {
    throw new HttpError(409, 'Destination store is inactive and cannot receive goods');
  }

  const rawKey = typeof body?.idempotencyKey === 'string' ? body.idempotencyKey.trim() : '';
  const existing = rawKey
    ? await GoodsReceipt.findOne({ organizationId: org, idempotencyKey: rawKey })
    : null;
  const alreadyOnPo = existing
    ? Boolean(
      existing.status === 'completed' ||
      existing.poUpdated ||
      await RetailPurchaseOrder.exists({ _id: existing.purchaseOrderId, organizationId: org, appliedGrnIds: existing._id }),
    )
    : false;

  const parsed = validateGrnInput(po, body, new Date(), { resuming: alreadyOnPo });

  if (existing) {
    if (existing.payloadHash !== parsed.payloadHash) {
      throw new HttpError(409, 'Idempotency key already used with a different request payload');
    }
    if (existing.status === 'completed') {
      return { grn: grnView(existing, user), replayed: true };
    }
    if (existing.status === 'failed' && !alreadyOnPo) {
      existing.status = 'processing';
      existing.lastError = '';
      existing.retryCount = (existing.retryCount || 0) + 1;
      await existing.save();
    }
    const completed = await reconcileGrn(org, existing, user.role);
    return { grn: grnView(completed, user), replayed: false };
  }

  const grnNumber = await nextSequenceNumber(org, 'grn', 'GRN');
  let grnDoc;
  try {
    grnDoc = await GoodsReceipt.create({
      organizationId: org,
      grnNumber,
      idempotencyKey: parsed.idempotencyKey,
      payloadHash: parsed.payloadHash,
      purchaseOrderId: po._id,
      poNumber: po.poNumber,
      storeId: po.storeId,
      storeName: po.storeName,
      storeCode: po.storeCode,
      vendorId: po.vendorId,
      vendorName: po.vendorName,
      receivedDate: parsed.receivedDate,
      deliveryReference: parsed.deliveryReference,
      notes: parsed.notes,
      status: 'processing',
      processingStage: 'created',
      poUpdated: false,
      receivedBy: user._id,
      receivedByName: user.name,
      items: parsed.items,
    });
  } catch (err) {
    if (err?.code === 11000) {
      const raced = await GoodsReceipt.findOne({ organizationId: org, idempotencyKey: parsed.idempotencyKey });
      if (raced) {
        if (raced.payloadHash !== parsed.payloadHash) {
          throw new HttpError(409, 'Idempotency key already used with a different request payload');
        }
        if (raced.status === 'completed') return { grn: grnView(raced, user), replayed: true };
        const finished = await reconcileGrn(org, raced, user.role);
        return { grn: grnView(finished, user), replayed: false };
      }
    }
    throw err;
  }

  const completed = await reconcileGrn(org, grnDoc, user.role);
  return { grn: grnView(completed, user), replayed: false };
}

export async function reconcileGrnById(org, user, id) {
  if (!validId(id)) throw new HttpError(400, 'Invalid GRN ID');
  const grnDoc = await GoodsReceipt.findOne({ _id: id, organizationId: org });
  if (!grnDoc) throw new HttpError(404, 'Goods receipt not found');
  if ((grnDoc.receiptType || 'po_grn') !== 'po_grn') {
    throw new HttpError(409, 'Quick stock receipts must be reconciled via quick-receipt endpoints');
  }
  if (grnDoc.status === 'failed' && !grnDoc.poUpdated) {
    const poHasGrn = await RetailPurchaseOrder.exists({ _id: grnDoc.purchaseOrderId, organizationId: org, appliedGrnIds: grnDoc._id });
    if (!poHasGrn) throw new HttpError(409, 'This failed GRN never modified PO quantities and cannot be reconciled; submit a new receipt.');
  }
  const completed = await reconcileGrn(org, grnDoc, user.role);
  return grnView(completed, user);
}

function assertOwnerQuickReceiveAccess(user) {
  if (!user || user.role !== 'admin') {
    throw new HttpError(403, 'Quick stock receiving is restricted to the Shop Owner');
  }
}

export async function listQuickReceipts(org, user, query = {}) {
  assertOwnerQuickReceiveAccess(user);
  const filter = { organizationId: org, receiptType: 'quick_receive' };
  if (query?.storeId !== undefined && query.storeId !== null && String(query.storeId).trim() !== '') {
    const storeId = String(query.storeId).trim();
    if (!validId(storeId)) throw new HttpError(400, 'Invalid store ID filter');
    const storeExists = await Store.findOne({ _id: storeId, organizationId: org });
    if (!storeExists) throw new HttpError(404, 'Store not found');
    filter.storeId = storeId;
  }
  const rows = await GoodsReceipt.find(filter).sort({ createdAt: -1 }).limit(100);
  return rows.map(r => grnView(r, user));
}

export async function reconcileQuickReceipt(org, grnDoc, user, { _faultHook } = {}) {
  assertOwnerQuickReceiveAccess(user);
  if ((grnDoc.receiptType || 'po_grn') !== 'quick_receive') {
    throw new HttpError(409, 'Only quick stock receipts can be reconciled here');
  }
  if (grnDoc.status === 'completed') return grnDoc;

  if (grnDoc.processingStage !== 'created') {
    grnDoc.retryCount = (grnDoc.retryCount || 0) + 1;
  }

  const pairs = (grnDoc.items || [])
    .filter(line => (line.batches || []).some(b => (b.acceptedQty || 0) > 0))
    .map(line => ({ storeId: grnDoc.storeId, productId: line.productId }));

  const guardCtx = await acquireMutationGuards(org, pairs, {
    holderType: 'grn',
    holderId: grnDoc._id,
    mode: 'mutate',
  });
  let lostGuard = false;

  try {
    if (_faultHook) {
      await _faultHook('after_guard_acquired', { grnDoc, guardCtx });
    }

    const receivedAt = new Date(`${grnDoc.receivedDate}T00:00:00.000Z`);
    for (let i = 0; i < grnDoc.items.length; i += 1) {
      const line = grnDoc.items[i];
      const lockedEpoch = guardCtx.epochs[`${grnDoc.storeId}:${line.productId}`] ?? 0;
      for (let j = 0; j < (line.batches || []).length; j += 1) {
        const batch = line.batches[j];
        if (!batch.acceptedQty || batch.acceptedQty <= 0) continue;
        const sourceLineKey = `${i}:${j}`;
        const qtyMilli = toMilliUnits(batch.acceptedQty);
        const { lot } = await upsertAndPromoteFencedLot({
          organizationId: org,
          storeId: grnDoc.storeId,
          productId: line.productId,
          sourceType: 'grn',
          sourceRefId: grnDoc._id,
          sourceGrnId: grnDoc._id,
          sourceLineKey,
          unit: line.unit,
          unitCostPaise: line.unitCostPaise,
          qtyMilli,
          batchNumber: batch.batchNumber || '',
          mfgDate: batch.mfgDate ? new Date(`${batch.mfgDate}T00:00:00.000Z`) : null,
          expiryDate: batch.expiryDate ? new Date(`${batch.expiryDate}T00:00:00.000Z`) : null,
          receivedAt,
          targetStatus: 'active',
          lockedEpoch,
          heldGuards: guardCtx.guards,
          lockToken: guardCtx.lockToken,
          _faultHook,
        });
        batch.lotId = lot._id;
        batch.lotUpserted = true;
      }
    }
    grnDoc.processingStage = 'lots_upserted';
    grnDoc.lastError = '';
    await grnDoc.save();

    if (_faultHook) {
      await _faultHook('after_lots_upserted', { grnDoc });
    }

    const now = new Date();
    for (let i = 0; i < grnDoc.items.length; i += 1) {
      const line = grnDoc.items[i];
      for (let j = 0; j < (line.batches || []).length; j += 1) {
        const batch = line.batches[j];
        if (!batch.acceptedQty || batch.acceptedQty <= 0) continue;
        const sourceLineKey = `${i}:${j}`;
        await appendIdempotentMovement({
          organizationId: org,
          storeId: grnDoc.storeId,
          productId: line.productId,
          lotId: batch.lotId,
          type: 'grn_receipt',
          stockBucket: 'sellable',
          quantityDelta: batch.acceptedQty,
          quantityDeltaMilli: toMilliUnits(batch.acceptedQty),
          unit: line.unit,
          unitCostPaise: line.unitCostPaise,
          reason: `Quick receive ${grnDoc.grnNumber} (${grnDoc.vendorName})`,
          referenceType: 'grn',
          referenceId: grnDoc._id,
          sourceLineKey,
          actorId: grnDoc.receivedBy,
          actorName: grnDoc.receivedByName,
          actorRole: user.role,
          at: now,
        });
        batch.movementRecorded = true;
      }
    }
    grnDoc.processingStage = 'movements_recorded';
    grnDoc.lastError = '';
    await grnDoc.save();

    if (_faultHook) {
      await _faultHook('before_complete', { grnDoc });
    }

    for (const line of grnDoc.items) {
      for (const batch of line.batches || []) {
        if (batch.acceptedQty > 0 && (!batch.lotUpserted || !batch.lotId || !batch.movementRecorded)) {
          throw new Error('Quick receipt reconciliation incomplete');
        }
      }
    }

    await appendIdempotentAudit({
      organizationId: org,
      storeId: grnDoc.storeId,
      productId: grnDoc.items.length === 1 ? grnDoc.items[0].productId : null,
      action: 'retail.quick_receive.posted',
      stockBucket: 'sellable',
      referenceType: 'quick_receive',
      referenceId: grnDoc._id,
      idempotencyKey: `quick_receive:${grnDoc._id}`,
      actorId: grnDoc.receivedBy,
      actorName: grnDoc.receivedByName,
      actorRole: user.role,
      summary: `Quick receive ${grnDoc.grnNumber} from ${grnDoc.vendorName} (${grnDoc.storeCode})`,
      metadata: {
        storeCode: grnDoc.storeCode,
        vendorId: String(grnDoc.vendorId),
        totalCostPaise: grnDoc.totalCostPaise || 0,
      },
    });

    await renewGuards(org, guardCtx.guards, guardCtx.lockToken);
    grnDoc.status = 'completed';
    grnDoc.processingStage = 'completed';
    grnDoc.completedAt = new Date();
    grnDoc.lastError = '';
    await grnDoc.save();
    return grnDoc;
  } catch (err) {
    if (err?.code === 'GUARD_OWNERSHIP_LOST' || err?.code === 'GUARD_FENCE_LOST') lostGuard = true;
    grnDoc.status = 'processing';
    grnDoc.lastError = String(err?.message || 'Quick receiving interrupted').slice(0, 300);
    await grnDoc.save().catch(console.error);
    throw err;
  } finally {
    if (!lostGuard) {
      await releaseGuards(org, guardCtx.guards, guardCtx.lockToken);
    }
  }
}

export async function createQuickReceipt(org, user, body, { _faultHook } = {}) {
  assertOwnerQuickReceiveAccess(user);

  const rawKey = typeof body?.idempotencyKey === 'string' ? body.idempotencyKey.trim() : '';
  const existing = rawKey
    ? await GoodsReceipt.findOne({ organizationId: org, idempotencyKey: rawKey })
    : null;
  if (existing && (existing.receiptType || 'po_grn') !== 'quick_receive') {
    throw new HttpError(409, 'Idempotency key already used by a purchase order goods receipt');
  }

  const requestedStoreId = body?.storeId ?? null;
  const resolvedStoreId = await resolveOrgStoreId(org, user, requestedStoreId);
  const vendorId = String(body?.vendorId || '');
  if (!validId(vendorId)) throw new HttpError(400, 'Select a valid supplier');

  const rawItems = Array.isArray(body?.items) ? body.items : [];
  const productIds = [...new Set(rawItems.map(i => String(i?.productId || '')).filter(validId))];

  const [store, vendor, products] = await Promise.all([
    Store.findOne({ _id: resolvedStoreId, organizationId: org }),
    Vendor.findOne({ _id: vendorId, organizationId: org }),
    Product.find({ organizationId: org, _id: { $in: productIds } }),
  ]);
  const productMap = new Map(products.map(p => [String(p._id), p]));

  const parsed = validateQuickReceiptInput(body, store, vendor, productMap, new Date(), {
    resuming: Boolean(existing),
  });

  if (existing) {
    if (existing.payloadHash !== parsed.payloadHash) {
      throw new HttpError(409, 'Idempotency key already used with a different request payload');
    }
    if (existing.status === 'completed') {
      return { receipt: grnView(existing, user), replayed: true };
    }
    existing.status = 'processing';
    existing.lastError = '';
    existing.retryCount = (existing.retryCount || 0) + 1;
    await existing.save();
    const completed = await reconcileQuickReceipt(org, existing, user, { _faultHook });
    return { receipt: grnView(completed, user), replayed: false };
  }

  const grnNumber = await nextSequenceNumber(org, 'quick_receive', 'RCV');
  let grnDoc;
  try {
    grnDoc = await GoodsReceipt.create({
      organizationId: org,
      receiptType: 'quick_receive',
      grnNumber,
      idempotencyKey: parsed.idempotencyKey,
      payloadHash: parsed.payloadHash,
      purchaseOrderId: null,
      poNumber: '',
      storeId: store._id,
      storeName: store.name,
      storeCode: store.code,
      vendorId: vendor._id,
      vendorName: vendor.name,
      receivedDate: parsed.receivedDate,
      deliveryReference: parsed.deliveryReference,
      notes: parsed.notes,
      totalCostPaise: parsed.totalCostPaise,
      status: 'processing',
      processingStage: 'created',
      poUpdated: false,
      receivedBy: user._id,
      receivedByName: user.name,
      items: parsed.items,
    });
  } catch (err) {
    if (err?.code === 11000) {
      const raced = await GoodsReceipt.findOne({ organizationId: org, idempotencyKey: parsed.idempotencyKey });
      if (raced) {
        if ((raced.receiptType || 'po_grn') !== 'quick_receive') {
          throw new HttpError(409, 'Idempotency key already used by a purchase order goods receipt');
        }
        if (raced.payloadHash !== parsed.payloadHash) {
          throw new HttpError(409, 'Idempotency key already used with a different request payload');
        }
        if (raced.status === 'completed') return { receipt: grnView(raced, user), replayed: true };
        const finished = await reconcileQuickReceipt(org, raced, user, { _faultHook });
        return { receipt: grnView(finished, user), replayed: false };
      }
    }
    throw err;
  }

  const completed = await reconcileQuickReceipt(org, grnDoc, user, { _faultHook });
  return { receipt: grnView(completed, user), replayed: false };
}

export async function reconcileQuickReceiptById(org, user, id, { _faultHook } = {}) {
  assertOwnerQuickReceiveAccess(user);
  if (!validId(id)) throw new HttpError(400, 'Invalid receipt ID');
  const grnDoc = await GoodsReceipt.findOne({ _id: id, organizationId: org });
  if (!grnDoc) throw new HttpError(404, 'Quick receipt not found');
  if ((grnDoc.receiptType || 'po_grn') !== 'quick_receive') {
    throw new HttpError(409, 'Use PO GRN reconciliation for purchase order receipts');
  }
  const completed = await reconcileQuickReceipt(org, grnDoc, user, { _faultHook });
  return grnView(completed, user);
}
