import { Router } from 'express';
import { requireAuth, requireRole, requireBusinessType } from '../middleware/authMiddleware.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import * as ctrl from '../controllers/retailInventoryController.js';

const router = Router();
router.use(requireAuth, requireBusinessType('retail'));

// Inventory Dashboard, Lots, Expiry & Quarantine
router.get('/inventory/summary', asyncHandler(ctrl.summary));
router.get('/inventory/stock', asyncHandler(ctrl.stock));
router.get('/inventory/lots', asyncHandler(ctrl.lots));
router.get('/inventory/expiring', asyncHandler(ctrl.expiring));
router.get('/inventory/audit', asyncHandler(ctrl.audit));
router.post('/inventory/lots/:id/quarantine', requireRole('admin', 'procurement', 'manager'), asyncHandler(ctrl.quarantineLot));
router.post('/inventory/lots/:id/release', requireRole('admin', 'manager'), asyncHandler(ctrl.releaseLot));
router.post('/inventory/quarantine-ops/:id/reconcile', requireRole('admin', 'procurement', 'manager'), asyncHandler(ctrl.reconcileQuarantine));

// Stock Movements Ledger
router.get('/movements', asyncHandler(ctrl.movements));

// Stock Adjustments & Cycle Counts
router.get('/adjustments', asyncHandler(ctrl.listAdjustments));
router.get('/adjustments/:id', asyncHandler(ctrl.getAdjustment));
router.post('/adjustments', requireRole('admin', 'procurement', 'manager'), asyncHandler(ctrl.createAdjustment));
router.post('/adjustments/:id/approve', requireRole('admin'), asyncHandler(ctrl.approveAdjustment));
router.post('/adjustments/:id/reject', requireRole('admin'), asyncHandler(ctrl.rejectAdjustment));
router.post('/adjustments/:id/reconcile-conflict', requireRole('admin'), asyncHandler(ctrl.reconcileAdjustmentConflict));
router.post('/adjustments/:id/reconcile', requireRole('admin', 'procurement', 'manager'), asyncHandler(ctrl.reconcileAdjustment));

// Wastage Write-Offs
router.get('/wastage', asyncHandler(ctrl.listWastage));
router.post('/wastage', requireRole('admin', 'procurement', 'manager'), asyncHandler(ctrl.createWastage));
router.post('/wastage/:id/approve', requireRole('admin', 'manager'), asyncHandler(ctrl.approveWastage));
router.post('/wastage/:id/reject', requireRole('admin', 'manager'), asyncHandler(ctrl.rejectWastage));
router.post('/wastage/:id/reconcile', requireRole('admin', 'procurement', 'manager'), asyncHandler(ctrl.reconcileWastage));

// Inter-Store Transfers & Partial Transfer Receipts
router.get('/transfers', asyncHandler(ctrl.listTransfers));
router.get('/transfers/:id', asyncHandler(ctrl.getTransfer));
router.post('/transfers', requireRole('admin', 'procurement', 'manager'), asyncHandler(ctrl.createTransfer));
router.post('/transfers/:id/approve', requireRole('admin', 'procurement', 'manager'), asyncHandler(ctrl.approveTransfer));
router.post('/transfers/:id/cancel', requireRole('admin', 'procurement', 'manager'), asyncHandler(ctrl.cancelTransfer));
router.post('/transfers/:id/dispatch', requireRole('admin', 'procurement', 'manager'), asyncHandler(ctrl.dispatchTransfer));
router.post('/transfers/:id/reconcile', requireRole('admin', 'procurement', 'manager'), asyncHandler(ctrl.reconcileTransfer));
router.get('/transfers/:id/receipts', asyncHandler(ctrl.listTransferReceipts));
router.get('/transfer-receipts', asyncHandler(ctrl.listTransferReceipts));
router.post('/transfers/:id/receive', asyncHandler(ctrl.receiveTransfer));
router.post('/transfer-receipts/:receiptId/reconcile', requireRole('admin', 'procurement', 'manager'), asyncHandler(ctrl.reconcileTransferReceipt));

// Replenishment & Draft PO Builder
router.get('/replenishment', requireRole('admin', 'procurement', 'manager'), asyncHandler(ctrl.listReplenishment));
router.post('/replenishment/create-draft-po', requireRole('admin', 'procurement'), asyncHandler(ctrl.createReplenishmentDraftPo));
router.put('/replenishment/draft-pos/:poId', requireRole('admin', 'procurement'), asyncHandler(ctrl.updateReplenishmentDraftPo));

export default router;
