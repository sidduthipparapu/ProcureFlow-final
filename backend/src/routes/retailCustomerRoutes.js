import { Router } from 'express';
import { requireAuth, requireRole, requireBusinessType } from '../middleware/authMiddleware.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import { recordAdminEvent } from '../services/activityService.js';
import * as service from '../services/retailCustomerService.js';

const router = Router();
router.use(requireAuth, requireBusinessType('retail'));

router.get('/loyalty/settings', requireRole('admin', 'employee'), asyncHandler(async (req, res) => {
  res.json(await service.getLoyaltySettings(req.organizationId, req.user));
}));

router.put('/loyalty/settings', requireRole('admin'), asyncHandler(async (req, res) => {
  const result = await service.updateLoyaltySettings(req.organizationId, req.user, req.body);
  await recordAdminEvent(req, 'Loyalty settings updated', `Enabled: ${result.enabled}`);
  res.json(result);
}));

router.get('/customers', requireRole('admin', 'employee'), asyncHandler(async (req, res) => {
  res.json(await service.listCustomers(req.organizationId, req.user, req.query));
}));

router.post('/customers', requireRole('admin', 'employee'), asyncHandler(async (req, res) => {
  const created = await service.createCustomer(req.organizationId, req.user, req.body);
  await recordAdminEvent(req, 'Customer added', `${created.name} (${created.mobile})`);
  res.status(201).json(created);
}));

router.get('/customers/:id', requireRole('admin', 'employee'), asyncHandler(async (req, res) => {
  res.json(await service.getCustomerDetail(req.organizationId, req.user, req.params.id, req.query));
}));

router.patch('/customers/:id', requireRole('admin'), asyncHandler(async (req, res) => {
  const updated = await service.updateCustomer(req.organizationId, req.user, req.params.id, req.body);
  await recordAdminEvent(req, 'Customer updated', `${updated.name} · ${updated.active ? 'active' : 'inactive'}`);
  res.json(updated);
}));

router.post('/customers/:id/points', requireRole('admin'), asyncHandler(async (req, res) => {
  const { customer, transaction, replayed } = await service.adjustCustomerPoints(
    req.organizationId,
    req.user,
    req.params.id,
    req.body,
  );
  if (!replayed) {
    await recordAdminEvent(req, 'Loyalty points adjusted', `${customer?.name || req.params.id} · ${transaction.pointsDelta} pts`);
  }
  res.status(replayed ? 200 : 201).json({ customer, transaction });
}));

export default router;
