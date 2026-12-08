import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import * as controller from '../controllers/authController.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import { updateProfile,changePassword } from '../services/profileService.js';
import { recordAdminEvent } from '../services/activityService.js';
import { requireAuth } from '../middleware/authMiddleware.js';
const router = Router();
const limiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 30, standardHeaders: true, legacyHeaders: false, message: { message: 'Too many attempts; try later' } });
router.post('/register', limiter, asyncHandler(controller.register));
router.post('/login', limiter, asyncHandler(controller.login));
router.get('/me', requireAuth, asyncHandler(controller.me));
router.patch('/profile', requireAuth, asyncHandler(async(req,res)=>{
  const result=await updateProfile(req.user,req.body);
  if(result.nameChanged||result.photoChanged) await recordAdminEvent(req,'Profile updated',result.nameChanged?`Name changed to ${result.session.user.name}`:'Profile photo changed');
  res.json(result.session);
}));
router.post('/password', requireAuth, rateLimit({windowMs:15*60*1000,limit:10,standardHeaders:true,legacyHeaders:false,message:{message:'Too many password change attempts; try later'}}), asyncHandler(async(req,res)=>{
  await changePassword(req.user,req.body);
  controller.logout(req,res);
}));
router.post('/logout', controller.logout);
export default router;
