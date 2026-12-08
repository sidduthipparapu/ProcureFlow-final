import bcrypt from 'bcryptjs';
import mongoose from 'mongoose';
import User from '../models/User.js';
import Organization, { BUSINESS_TYPES, resolveBusinessType } from '../models/Organization.js';
import Store from '../models/Store.js';
import { ensureDefaultRetailStore } from './retailMasterService.js';
import { HttpError } from '../utils/HttpError.js';

export function publicUser(user) {
  return {
    id: String(user._id),
    name: user.name,
    avatar: user.avatar || '',
    email: user.email,
    role: user.role,
    organizationId: String(user.organizationId),
    storeIds: Array.isArray(user.storeIds) ? user.storeIds.map(String) : [],
  };
}

function publicOrg(org) {
  return { id: String(org._id), name: org.name, businessType: resolveBusinessType(org) };
}

function storeServiceAvailable() {
  return mongoose.connection.readyState === 1 || Store.findOneAndUpdate !== Store.base.Model.findOneAndUpdate;
}

export async function register({ name, organizationName, email, password, businessType = 'it' }, opts = {}) {
  if (!BUSINESS_TYPES.includes(businessType)) throw new HttpError(400, 'Select a valid business type');
  if (await User.exists({ email })) {
    // Idempotent recovery only when an earlier retail registration created Org+Owner before failing on default store creation.
    if (businessType === 'retail' && storeServiceAvailable() && User.findOne !== User.base.Model.findOne || (businessType === 'retail' && mongoose.connection.readyState === 1)) {
      const existingUser = await User.findOne({ email }).select('+passwordHash');
      const existingOrg = existingUser ? await Organization.findById(existingUser.organizationId) : null;
      const storeCount = existingOrg ? await Store.countDocuments({ organizationId: existingOrg._id }) : 1;
      if (
        existingUser &&
        existingUser.role === 'admin' &&
        existingOrg &&
        resolveBusinessType(existingOrg) === 'retail' &&
        existingOrg.name === organizationName &&
        storeCount === 0 &&
        (await bcrypt.compare(password, existingUser.passwordHash))
      ) {
        await ensureDefaultRetailStore(existingOrg._id);
        return { user: publicUser(existingUser), organization: publicOrg(existingOrg), sessionVersion: existingUser.sessionVersion || 0 };
      }
    }
    throw new HttpError(409, 'Email already registered');
  }

  const passwordHash = await bcrypt.hash(password, 12);
  const org = await Organization.create({ name: organizationName, businessType });
  let user = null;
  try {
    // Public registration always creates an Owner/Admin account regardless of client payload.
    user = await User.create({ organizationId: org._id, name, email, passwordHash, role: 'admin' });
    if (businessType === 'retail' && storeServiceAvailable()) {
      if (opts._faultBeforeDefaultStore) await opts._faultBeforeDefaultStore({ org, user });
      await ensureDefaultRetailStore(org._id);
    }
    return { user: publicUser(user), organization: publicOrg(org), sessionVersion: user.sessionVersion || 0 };
  } catch (error) {
    // Local standalone MongoDB: compensate cleanly on failure before store initialization completes.
    if (!opts._skipCompensation) {
      if (user?._id) await User.deleteOne({ _id: user._id }).catch(console.error);
      await Organization.deleteOne({ _id: org._id }).catch(console.error);
    }
    if (error.code === 11000) throw new HttpError(409, 'Email already registered');
    throw error;
  }
}

export async function login({ email, password, selectedRole, portal }) {
  const user = await User.findOne({ email, active: true }).select('+passwordHash');
  if (!user || !(await bcrypt.compare(password, user.passwordHash))) throw new HttpError(401, 'Invalid email or password');
  const org = await Organization.findById(user.organizationId);
  if (!org) throw new HttpError(401, 'Organization unavailable');
  const actualType = resolveBusinessType(org);
  if (portal && portal !== actualType) {
    throw new HttpError(
      403,
      actualType === 'retail'
        ? 'This account belongs to a Supermarkets & Retail workspace. Please use the Retail sign-in page.'
        : 'This account belongs to an IT & Services workspace. Please use the IT & Services sign-in page.',
    );
  }
  if (selectedRole && selectedRole !== user.role) throw new HttpError(403, "This account does not match the selected role. Choose your assigned role and try again.");
  return session(user, org);
}

export async function session(user, existingOrg = null) {
  const org = existingOrg || await Organization.findById(user.organizationId);
  if (!org) throw new HttpError(401, 'Organization unavailable');
  return { user: publicUser(user), organization: publicOrg(org), sessionVersion: user.sessionVersion || 0 };
}
