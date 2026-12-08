import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import User from '../models/User.js';
import Organization, { resolveBusinessType } from '../models/Organization.js';
import { env } from '../config/env.js';
import { HttpError } from '../utils/HttpError.js';
import { asyncHandler } from '../utils/asyncHandler.js';

export const requireAuth = asyncHandler(async (req, res, next) => {
  let payload;
  try { payload = jwt.verify(req.cookies.procureflow_session, env.JWT_SECRET, { algorithms: ['HS256'] }); }
  catch { throw new HttpError(401, 'Please sign in'); }
  const user = await User.findById(payload.sub);
  if (!user || !user.active || (payload.sv ?? 0) !== (user.sessionVersion ?? 0)) throw new HttpError(401, 'Please sign in');
  let businessType = 'it';
  if (mongoose.connection.readyState === 1 || Organization.findById !== mongoose.Model.findById) {
    const org = await Organization.findById(user.organizationId);
    if (!org) throw new HttpError(401, 'Organization unavailable');
    businessType = resolveBusinessType(org);
  }
  // Tenant, role, and business type come from the database, never the request body.
  req.user = user;
  req.organizationId = user.organizationId;
  req.businessType = businessType;
  next();
});

export const requireRole = (...roles) => (req, res, next) => {
  if (!req.user || !roles.includes(req.user.role)) return next(new HttpError(403, 'Access denied'));
  next();
};

export const requireBusinessType = (...types) => (req, res, next) => {
  if (!req.user || !types.includes(req.businessType || 'it')) {
    return next(new HttpError(403, 'This module is not available for your organization business type'));
  }
  next();
};
