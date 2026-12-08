import { Router } from 'express';
import { requireAuth, requireRole, requireBusinessType } from '../middleware/authMiddleware.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import { HttpError } from '../utils/HttpError.js';
import { recordAdminEvent } from '../services/activityService.js';
import * as service from '../services/retailMasterService.js';

const router = Router();
router.use(requireAuth, requireBusinessType('retail'));

router.get('/dashboard', asyncHandler(async (req, res) => {
  res.json(await service.retailDashboard(req.organizationId, req.user));
}));

router.get('/stores', asyncHandler(async (req, res) => {
  res.json(await service.listStores(req.organizationId, req.user));
}));

router.get('/stores/:id', asyncHandler(async (req, res) => {
  res.json(await service.getStoreDetail(req.organizationId, req.user, req.params.id));
}));

router.post('/stores', requireRole('admin'), asyncHandler(async (req, res) => {
  const result = await service.createStore(req.organizationId, req.body);
  await recordAdminEvent(req, 'Store created', `${result.name} (${result.code})`);
  res.status(201).json(result);
}));

router.patch('/stores/:id', requireRole('admin'), asyncHandler(async (req, res) => {
  const result = await service.updateStore(req.organizationId, req.params.id, req.body);
  await recordAdminEvent(req, 'Store updated', `${result.name} (${result.code}) · ${result.active ? 'active' : 'inactive'}`);
  res.json(result);
}));

router.get('/products', asyncHandler(async (req, res) => {
  res.json(await service.listProducts(req.organizationId, req.user));
}));

router.post('/products', requireRole('admin', 'procurement'), asyncHandler(async (req, res) => {
  const result = await service.createProduct(req.organizationId, req.user, req.body);
  await recordAdminEvent(req, 'Product created', `${result.name} (${result.sku})`);
  res.status(201).json(result);
}));

router.patch('/products/:id', requireRole('admin', 'procurement'), asyncHandler(async (req, res) => {
  const result = await service.updateProduct(req.organizationId, req.user, req.params.id, req.body);
  await recordAdminEvent(req, 'Product updated', `${result.name} (${result.sku}) · ${result.active ? 'active' : 'inactive'}`);
  res.json(result);
}));

router.delete('/products/:id', requireRole('admin', 'procurement'), asyncHandler(async () => {
  throw new HttpError(405, 'Products cannot be deleted; deactivate the product instead');
}));

router.get('/team', requireRole('admin'), asyncHandler(async (req, res) => {
  res.json(await service.listRetailTeam(req.organizationId));
}));

router.post('/team', requireRole('admin'), asyncHandler(async (req, res) => {
  const result = await service.createRetailMember(req.organizationId, req.body);
  await recordAdminEvent(req, 'Retail team member created', `${result.name} · ${result.role}`);
  res.status(201).json(result);
}));

router.patch('/team/:id', requireRole('admin'), asyncHandler(async (req, res) => {
  const result = await service.updateRetailMember(req.organizationId, req.user, req.params.id, req.body);
  await recordAdminEvent(req, 'Retail team updated', `${result.name} · ${result.role} · ${result.active ? 'active' : 'inactive'}`);
  res.json(result);
}));

export default router;
