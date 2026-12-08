import { Router } from 'express';
import { requireAuth, requireRole, requireBusinessType } from '../middleware/authMiddleware.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import { recordAdminEvent } from '../services/activityService.js';
import * as service from '../services/retailSalesService.js';

const router = Router();
router.use(requireAuth, requireBusinessType('retail'));

router.get('/sales', requireRole('admin', 'employee'), asyncHandler(async (req, res) => {
  res.json(await service.listSales(req.organizationId, req.user, req.query));
}));

router.get('/sales/:id', requireRole('admin', 'employee'), asyncHandler(async (req, res) => {
  res.json(await service.getSaleDetail(req.organizationId, req.user, req.params.id));
}));

router.post('/sales', requireRole('admin', 'employee'), asyncHandler(async (req, res) => {
  const { sale, replayed } = await service.createSale(req.organizationId, req.user, req.body);
  if (!replayed) {
    await recordAdminEvent(req, 'POS bill completed', `${sale.billNumber} · ${sale.storeCode}`);
  }
  res.status(replayed ? 200 : 201).json(sale);
}));

router.post('/sales/:id/reconcile', requireRole('admin', 'employee'), asyncHandler(async (req, res) => {
  const result = await service.reconcileSaleById(req.organizationId, req.user, req.params.id);
  await recordAdminEvent(req, 'POS bill reconciled', `${result.billNumber} · ${result.storeCode}`);
  res.json(result);
}));

export default router;
