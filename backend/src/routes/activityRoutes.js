import { Router } from 'express';
import { requireAuth,requireRole } from '../middleware/authMiddleware.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import * as service from '../services/activityService.js';
const router=Router();
router.get('/notifications',requireAuth,asyncHandler(async(req,res)=>res.json(await service.notifications(req.organizationId,req.user,req.businessType))));
router.post('/notifications/read',requireAuth,asyncHandler(async(req,res)=>res.json(await service.markRead(req.organizationId,req.user,req.body,req.businessType))));
router.get('/activity',requireAuth,requireRole('admin'),asyncHandler(async(req,res)=>res.json(await service.audit(req.organizationId,req.user,req.businessType))));
export default router;
