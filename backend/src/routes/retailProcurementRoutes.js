import { Router } from 'express';
import { requireAuth, requireRole, requireBusinessType } from '../middleware/authMiddleware.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import { recordAdminEvent } from '../services/activityService.js';
import * as service from '../services/retailProcurementService.js';

const router = Router();
router.use(requireAuth, requireBusinessType('retail'));

// Suppliers (reusing Vendor model scoped by organizationId)
router.get('/vendors', requireRole('admin', 'procurement'), asyncHandler(async (req, res) => {
  res.json(await service.listRetailVendors(req.organizationId));
}));

router.post('/vendors', requireRole('admin', 'procurement'), asyncHandler(async (req, res) => {
  const result = await service.createRetailVendor(req.organizationId, req.body);
  await recordAdminEvent(req, 'Retail vendor created', result.name);
  res.status(201).json(result);
}));

router.patch('/vendors/:id', requireRole('admin', 'procurement'), asyncHandler(async (req, res) => {
  const result = await service.updateRetailVendor(req.organizationId, req.params.id, req.body);
  await recordAdminEvent(req, 'Retail vendor updated', `${result.name} · ${result.active ? 'active' : 'inactive'}`);
  res.json(result);
}));

// Multi-line Retail Purchase Orders
router.get('/purchase-orders', requireRole('admin', 'procurement', 'manager'), asyncHandler(async (req, res) => {
  res.json(await service.listRetailPos(req.organizationId, req.user));
}));

router.get('/purchase-orders/:id', requireRole('admin', 'procurement', 'manager'), asyncHandler(async (req, res) => {
  res.json(await service.getRetailPoDetail(req.organizationId, req.user, req.params.id));
}));

router.post('/purchase-orders', requireRole('admin', 'procurement'), asyncHandler(async (req, res) => {
  const result = await service.createRetailPo(req.organizationId, req.user, req.body);
  await recordAdminEvent(req, result.status === 'pending_approval' ? 'Retail PO submitted' : 'Retail PO created', `${result.poNumber} · ${result.storeCode}`);
  res.status(201).json(result);
}));

router.patch('/purchase-orders/:id', requireRole('admin', 'procurement'), asyncHandler(async (req, res) => {
  const result = await service.updateRetailPo(req.organizationId, req.user, req.params.id, req.body);
  await recordAdminEvent(req, 'Retail PO updated', `${result.poNumber} · ${result.storeCode}`);
  res.json(result);
}));

router.post('/purchase-orders/:id/submit', requireRole('admin', 'procurement'), asyncHandler(async (req, res) => {
  const result = await service.submitRetailPo(req.organizationId, req.user, req.params.id);
  await recordAdminEvent(req, 'Retail PO submitted', `${result.poNumber} · ${result.storeCode}`);
  res.json(result);
}));

router.post('/purchase-orders/:id/decision', requireRole('admin', 'manager'), asyncHandler(async (req, res) => {
  const result = await service.decideRetailPo(req.organizationId, req.user, req.params.id, req.body);
  await recordAdminEvent(req, `Retail PO ${result.status === 'ordered' ? 'approved' : 'rejected'}`, `${result.poNumber} · ${result.storeCode}`);
  res.json(result);
}));

router.post('/purchase-orders/:id/cancel', requireRole('admin', 'procurement'), asyncHandler(async (req, res) => {
  const result = await service.cancelRetailPo(req.organizationId, req.user, req.params.id, req.body);
  await recordAdminEvent(req, 'Retail PO cancelled', `${result.poNumber} · ${result.storeCode}`);
  res.json(result);
}));

// Goods Receiving Notes (GRN)
router.get('/grns/receivable', asyncHandler(async (req, res) => {
  res.json(await service.listReceivablePos(req.organizationId, req.user));
}));

router.get('/grns', asyncHandler(async (req, res) => {
  res.json(await service.listGrns(req.organizationId, req.user));
}));

router.post('/grns', asyncHandler(async (req, res) => {
  const { grn, replayed } = await service.createGrn(req.organizationId, req.user, req.body);
  if (!replayed) {
    await recordAdminEvent(req, 'Goods receipt completed', `${grn.grnNumber} · ${grn.poNumber} · ${grn.storeCode}`);
  }
  res.status(replayed ? 200 : 201).json(grn);
}));

router.post('/grns/:id/reconcile', requireRole('admin'), asyncHandler(async (req, res) => {
  const result = await service.reconcileGrnById(req.organizationId, req.user, req.params.id);
  await recordAdminEvent(req, 'Goods receipt reconciled', `${result.grnNumber} · ${result.poNumber}`);
  res.json(result);
}));

// MVP Phase 2: Owner-only Quick Stock Receiving (no PO required)
router.get('/quick-receipts', requireRole('admin'), asyncHandler(async (req, res) => {
  res.json(await service.listQuickReceipts(req.organizationId, req.user, req.query));
}));

router.post('/quick-receipts', requireRole('admin'), asyncHandler(async (req, res) => {
  const { receipt, replayed } = await service.createQuickReceipt(req.organizationId, req.user, req.body);
  if (!replayed) {
    await recordAdminEvent(req, 'Quick stock receipt completed', `${receipt.grnNumber} · ${receipt.vendorName} · ${receipt.storeCode}`);
  }
  res.status(replayed ? 200 : 201).json(receipt);
}));

router.post('/quick-receipts/:id/reconcile', requireRole('admin'), asyncHandler(async (req, res) => {
  const result = await service.reconcileQuickReceiptById(req.organizationId, req.user, req.params.id);
  await recordAdminEvent(req, 'Quick stock receipt reconciled', `${result.grnNumber} · ${result.storeCode}`);
  res.json(result);
}));

export default router;
