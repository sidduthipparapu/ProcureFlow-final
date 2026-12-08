import * as queryService from '../services/retailInventoryQueryService.js';
import * as opsService from '../services/retailInventoryOpsService.js';
import * as transferService from '../services/retailTransferService.js';
import * as replenishmentService from '../services/retailReplenishmentService.js';
import { recordAdminEvent } from '../services/activityService.js';

export async function summary(req, res) {
  res.json(await queryService.getInventorySummary(req.organizationId, req.user, req.query));
}

export async function stock(req, res) {
  res.json(await queryService.listInventoryStock(req.organizationId, req.user, req.query));
}

export async function lots(req, res) {
  res.json(await queryService.listInventoryLots(req.organizationId, req.user, req.query));
}

export async function expiring(req, res) {
  res.json(await queryService.listExpiringLots(req.organizationId, req.user, req.query));
}

export async function audit(req, res) {
  res.json(await queryService.listRetailAuditEvents(req.organizationId, req.user, req.query));
}

export async function quarantineLot(req, res) {
  const { operation, replayed } = await opsService.quarantineLot(req.organizationId, req.user, req.params.id, req.body);
  if (!replayed) {
    await recordAdminEvent(req, 'Inventory lot quarantined', `${operation.operationNumber} · ${operation.action}`);
  }
  res.status(replayed ? 200 : 201).json(operation);
}

export async function releaseLot(req, res) {
  const { operation, replayed } = await opsService.releaseQuarantinedLot(req.organizationId, req.user, req.params.id, req.body);
  if (!replayed) {
    await recordAdminEvent(req, 'Quarantined lot released', operation.operationNumber);
  }
  res.status(replayed ? 200 : 201).json(operation);
}

export async function reconcileQuarantine(req, res) {
  res.json(await opsService.reconcileQuarantineById(req.organizationId, req.user, req.params.id));
}

export async function movements(req, res) {
  res.json(await queryService.listStockMovements(req.organizationId, req.user, req.query));
}

export async function listAdjustments(req, res) {
  res.json(await opsService.listAdjustments(req.organizationId, req.user, req.query));
}

export async function getAdjustment(req, res) {
  res.json(await opsService.getAdjustmentDetail(req.organizationId, req.user, req.params.id));
}

export async function createAdjustment(req, res) {
  const { adjustment, replayed } = await opsService.createStockAdjustment(req.organizationId, req.user, req.body);
  if (!replayed) {
    await recordAdminEvent(req, 'Stock adjustment created', `${adjustment.adjustmentNumber} · ${adjustment.storeCode} · ${adjustment.status}`);
  }
  res.status(replayed ? 200 : 201).json(adjustment);
}

export async function approveAdjustment(req, res) {
  const result = await opsService.approveStockAdjustment(req.organizationId, req.user, req.params.id, req.body);
  await recordAdminEvent(req, 'Stock adjustment approved', `${result.adjustmentNumber} · ${result.storeCode}`);
  res.json(result);
}

export async function rejectAdjustment(req, res) {
  const result = await opsService.rejectStockAdjustment(req.organizationId, req.user, req.params.id, req.body);
  await recordAdminEvent(req, 'Stock adjustment rejected', `${result.adjustmentNumber} · ${result.storeCode}`);
  res.json(result);
}

export async function reconcileAdjustmentConflict(req, res) {
  const result = await opsService.reconcileCycleCountConflict(req.organizationId, req.user, req.params.id, req.body);
  await recordAdminEvent(req, 'Cycle count conflict reconciled', `${result.adjustmentNumber} · ${result.storeCode}`);
  res.json(result);
}

export async function reconcileAdjustment(req, res) {
  res.json(await opsService.reconcileAdjustmentById(req.organizationId, req.user, req.params.id));
}

export async function listWastage(req, res) {
  res.json(await opsService.listWastageRecords(req.organizationId, req.user, req.query));
}

export async function createWastage(req, res) {
  const { wastage, replayed } = await opsService.createWastageRecord(req.organizationId, req.user, req.body);
  if (!replayed) {
    await recordAdminEvent(req, 'Wastage record created', `${wastage.wastageNumber} · ${wastage.storeCode} · ${wastage.status}`);
  }
  res.status(replayed ? 200 : 201).json(wastage);
}

export async function approveWastage(req, res) {
  const result = await opsService.approveWastageRecord(req.organizationId, req.user, req.params.id, req.body);
  await recordAdminEvent(req, 'Wastage approved', `${result.wastageNumber} · ${result.storeCode}`);
  res.json(result);
}

export async function rejectWastage(req, res) {
  const result = await opsService.rejectWastageRecord(req.organizationId, req.user, req.params.id, req.body);
  await recordAdminEvent(req, 'Wastage rejected', `${result.wastageNumber} · ${result.storeCode}`);
  res.json(result);
}

export async function reconcileWastage(req, res) {
  res.json(await opsService.reconcileWastageById(req.organizationId, req.user, req.params.id));
}

export async function listTransfers(req, res) {
  res.json(await transferService.listTransfers(req.organizationId, req.user, req.query));
}

export async function getTransfer(req, res) {
  res.json(await transferService.getTransferDetail(req.organizationId, req.user, req.params.id));
}

export async function createTransfer(req, res) {
  const { transfer, replayed } = await transferService.createTransfer(req.organizationId, req.user, req.body);
  if (!replayed) {
    await recordAdminEvent(req, 'Inter-store transfer created', `${transfer.transferNumber} · ${transfer.sourceStoreCode} -> ${transfer.destinationStoreCode}`);
  }
  res.status(replayed ? 200 : 201).json(transfer);
}

export async function approveTransfer(req, res) {
  const result = await transferService.approveTransfer(req.organizationId, req.user, req.params.id);
  await recordAdminEvent(req, 'Inter-store transfer approved', result.transferNumber);
  res.json(result);
}

export async function cancelTransfer(req, res) {
  const result = await transferService.cancelTransfer(req.organizationId, req.user, req.params.id, req.body);
  await recordAdminEvent(req, 'Inter-store transfer cancelled', result.transferNumber);
  res.json(result);
}

export async function dispatchTransfer(req, res) {
  const { transfer, replayed } = await transferService.dispatchTransfer(req.organizationId, req.user, req.params.id, req.body);
  if (!replayed) {
    await recordAdminEvent(req, 'Inter-store transfer dispatched', `${transfer.transferNumber} · ${transfer.sourceStoreCode} -> ${transfer.destinationStoreCode}`);
  }
  res.status(200).json(transfer);
}

export async function reconcileTransfer(req, res) {
  const transfer = await transferService.getTransferDetail(req.organizationId, req.user, req.params.id);
  const { default: StockTransfer } = await import('../models/StockTransfer.js');
  const doc = await StockTransfer.findOne({ _id: transfer.transfer._id, organizationId: req.organizationId });
  const done = await transferService.reconcileTransferDispatch(req.organizationId, doc, { actor: req.user });
  res.json(done);
}

export async function listTransferReceipts(req, res) {
  res.json(await transferService.listTransferReceipts(req.organizationId, req.user, req.params.id || null));
}

export async function receiveTransfer(req, res) {
  const result = await transferService.createTransferReceipt(req.organizationId, req.user, req.params.id, req.body);
  if (!result.replayed) {
    await recordAdminEvent(req, 'Transfer receipt recorded', `${result.receipt.receiptNumber} · ${result.transfer.transferNumber}`);
  }
  res.status(result.replayed ? 200 : 201).json(result);
}

export async function reconcileTransferReceipt(req, res) {
  res.json(await transferService.reconcileTransferReceiptById(req.organizationId, req.user, req.params.receiptId));
}

export async function listReplenishment(req, res) {
  res.json(await replenishmentService.listReplenishmentSuggestions(req.organizationId, req.user, req.query));
}

export async function createReplenishmentDraftPo(req, res) {
  const po = await replenishmentService.createDraftPoFromReplenishment(req.organizationId, req.user, req.body);
  await recordAdminEvent(req, 'Replenishment draft PO created', `${po.poNumber} · ${po.storeCode}`);
  res.status(201).json(po);
}

export async function updateReplenishmentDraftPo(req, res) {
  const po = await replenishmentService.updateReplenishmentDraftPo(req.organizationId, req.user, req.params.poId, req.body);
  await recordAdminEvent(req, 'Replenishment draft PO updated', `${po.poNumber} · ${po.storeCode}`);
  res.json(po);
}
