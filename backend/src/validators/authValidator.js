import { HttpError } from '../utils/HttpError.js';
import { BUSINESS_TYPES } from '../models/Organization.js';

export function validateAuth(body, register = false) {
  const { email, password, name, organizationName } = body || {};
  if (typeof email !== 'string' || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) throw new HttpError(400, 'Enter a valid email');
  if (typeof password !== 'string' || password.length < 8 || Buffer.byteLength(password, 'utf8') > 72) throw new HttpError(400, 'Password must be at least 8 characters and at most 72 UTF-8 bytes');
  const result = { email: email.trim().toLowerCase(), password };
  if (register) {
    if (typeof name !== 'string' || !name.trim() || name.trim().length > 100 || typeof organizationName !== 'string' || !organizationName.trim() || organizationName.trim().length > 120) throw new HttpError(400, 'Name and organization name are required');
    const regResult = { ...result, name: name.trim(), organizationName: organizationName.trim() };
    if (body?.businessType !== undefined) {
      if (!BUSINESS_TYPES.includes(body.businessType)) throw new HttpError(400, 'Select a valid business type');
      regResult.businessType = body.businessType;
    }
    return regResult;
  }
  const { selectedRole, rememberMe, portal } = body || {};
  if (selectedRole !== undefined) {
    if (!['admin', 'manager', 'procurement', 'employee'].includes(selectedRole)) throw new HttpError(400, 'Select a valid workspace role');
    result.selectedRole = selectedRole;
  }
  if (rememberMe !== undefined) {
    if (typeof rememberMe !== 'boolean') throw new HttpError(400, 'Invalid remember me setting');
    result.rememberMe = rememberMe;
  }
  if (portal !== undefined) {
    if (!BUSINESS_TYPES.includes(portal)) throw new HttpError(400, 'Invalid login portal');
    result.portal = portal;
  }
  return result;
}
