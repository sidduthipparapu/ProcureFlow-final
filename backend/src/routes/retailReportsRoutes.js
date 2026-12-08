import { Router } from 'express';
import { requireAuth, requireRole, requireBusinessType } from '../middleware/authMiddleware.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import * as service from '../services/retailReportsService.js';

const router = Router();
router.use(requireAuth, requireBusinessType('retail'));

router.get('/reports/overview', requireRole('admin'), asyncHandler(async (req, res) => {
  res.json(await service.retailReportsOverview(req.organizationId, req.user, req.query));
}));

export default router;
