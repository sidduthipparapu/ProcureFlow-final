import bcrypt from 'bcryptjs';
import mongoose from 'mongoose';
import Store from '../models/Store.js';
import Product from '../models/Product.js';
import User from '../models/User.js';
import InventoryLot from '../models/InventoryLot.js';
import RetailSale from '../models/RetailSale.js';
import GoodsReceipt from '../models/GoodsReceipt.js';
import { HttpError } from '../utils/HttpError.js';
import { validateAuth } from '../validators/authValidator.js';
import { toMilliUnits, indiaToday, grnView } from '../utils/retailProcurementRules.js';
import { saleView } from '../utils/retailSaleRules.js';
import { classifyLotExpiry, buildUnitSafeSummary, redactCostFieldsForRole } from '../utils/retailInventoryRules.js';
import {
  validId,
  storeFields,
  productFields,
  productView,
  allowedStoreFilter,
  hasStoreAccess,
  resolveSingleStoreId,
  normalizeStoreIds,
  validateRoleStoreAssignment,
} from '../utils/retailMasterRules.js';

/**
 * Ensures a newly created or storeless retail organization gets a single active default
 * store ("Main Store", code "MAIN"). Never adds a second store or reactivates inactive stores
 * when any Store document already exists for the organization.
 */
export async function ensureDefaultRetailStore(organizationId) {
  const existingCount = await Store.countDocuments({ organizationId });
  if (existingCount > 0) {
    const active = await Store.findOne({ organizationId, active: true }).sort('createdAt');
    return { store: active || null, created: false, hasInactiveOnly: !active };
  }
  try {
    const store = await Store.findOneAndUpdate(
      { organizationId, codeKey: 'MAIN' },
      {
        $setOnInsert: {
          organizationId,
          name: 'Main Store',
          nameKey: 'main store',
          code: 'MAIN',
          codeKey: 'MAIN',
          active: true,
        },
      },
      { upsert: true, new: true },
    );
    return { store, created: true, hasInactiveOnly: false };
  } catch (err) {
    if (err?.code === 11000) {
      const existing = await Store.findOne({ organizationId, codeKey: 'MAIN' });
      return {
        store: existing || null,
        created: false,
        hasInactiveOnly: Boolean(existing && existing.active === false),
      };
    }
    throw err;
  }
}

export async function resolveOrgStoreId(organizationId, user, requestedStoreId = null) {
  const allStores = await Store.find({ organizationId }).sort('createdAt');
  return resolveSingleStoreId(user, allStores, requestedStoreId);
}

function mapDuplicateError(err, duplicateMessage) {
  if (err?.code === 11000) throw new HttpError(409, duplicateMessage);
  throw err;
}

export async function listStores(org, user) {
  return Store.find(allowedStoreFilter(org, user)).sort('name');
}

export async function getStoreDetail(org, user, id) {
  if (!validId(id)) throw new HttpError(400, 'Invalid store ID');
  const store = await Store.findOne({ _id: id, organizationId: org });
  if (!store) throw new HttpError(404, 'Store not found');
  if (!hasStoreAccess(user, store._id)) throw new HttpError(403, 'Access denied to this store');

  const members = await User.find({ organizationId: org, storeIds: store._id })
    .select('name email role active avatar')
    .sort('name');

  const team = members.map(m => ({
    _id: m._id,
    name: m.name,
    role: m.role,
    active: m.active,
    avatar: m.avatar || '',
    ...(user.role === 'employee' ? {} : { email: m.email }),
  }));

  const obj = typeof store.toObject === 'function' ? store.toObject() : store;
  return { ...obj, team };
}

export async function createStore(org, body) {
  const fields = storeFields(body, false);
  try {
    return await Store.create({ organizationId: org, ...fields });
  } catch (err) {
    mapDuplicateError(err, 'Store code already exists in this organization');
  }
}

export async function updateStore(org, id, body) {
  if (!validId(id)) throw new HttpError(400, 'Invalid store ID');
  const fields = storeFields(body, true);
  try {
    const updated = await Store.findOneAndUpdate(
      { _id: id, organizationId: org },
      { $set: fields },
      { new: true, runValidators: true },
    );
    if (!updated) throw new HttpError(404, 'Store not found');
    return updated;
  } catch (err) {
    mapDuplicateError(err, 'Store code already exists in this organization');
  }
}

export async function listProducts(org, user) {
  const products = await Product.find({ organizationId: org }).sort('name');
  return products.map(p => productView(p, user));
}

export async function createProduct(org, user, body) {
  const { set } = productFields(body, false);
  try {
    const product = await Product.create({ organizationId: org, ...set });
    return productView(product, user);
  } catch (err) {
    const msg = String(err?.message || '');
    const isBarcode = Boolean(err?.keyPattern?.barcode) || msg.includes('barcode');
    mapDuplicateError(
      err,
      isBarcode
        ? 'Barcode already exists in this organization'
        : 'Product SKU already exists in this organization',
    );
  }
}

export async function updateProduct(org, user, id, body) {
  if (!validId(id)) throw new HttpError(400, 'Invalid product ID');
  const existing = await Product.findOne({ _id: id, organizationId: org });
  if (!existing) throw new HttpError(404, 'Product not found');

  const { set, unsetBarcode } = productFields(body, true, existing);
  const update = {};
  if (Object.keys(set).length) update.$set = set;
  if (unsetBarcode) update.$unset = { barcode: 1 };

  try {
    const updated = await Product.findOneAndUpdate(
      { _id: id, organizationId: org },
      update,
      { new: true, runValidators: true },
    );
    if (!updated) throw new HttpError(404, 'Product not found');
    return productView(updated, user);
  } catch (err) {
    const msg = String(err?.message || '');
    const isBarcode = Boolean(err?.keyPattern?.barcode) || msg.includes('barcode');
    mapDuplicateError(
      err,
      isBarcode
        ? 'Barcode already exists in this organization'
        : 'Product SKU already exists in this organization',
    );
  }
}

function publicTeamMember(user, storeMap) {
  const stores = (user.storeIds || [])
    .map(id => storeMap.get(String(id?._id || id)))
    .filter(Boolean)
    .map(s => ({ _id: s._id, name: s.name, code: s.code, active: s.active }));
  return {
    _id: user._id,
    name: user.name,
    email: user.email,
    role: user.role,
    active: user.active,
    avatar: user.avatar || '',
    storeIds: stores,
  };
}

async function orgStoreMap(org, ids = null) {
  const filter = ids ? { organizationId: org, _id: { $in: ids } } : { organizationId: org };
  const stores = await Store.find(filter);
  return new Map(stores.map(s => [String(s._id), s]));
}

export async function listRetailTeam(org) {
  const [users, stores] = await Promise.all([
    User.find({ organizationId: org }).select('name email role active avatar storeIds').sort('name'),
    orgStoreMap(org),
  ]);
  return users.map(u => publicTeamMember(u, stores));
}

export async function createRetailMember(org, body) {
  const { email, password } = validateAuth(body);
  const name = typeof body?.name === 'string' ? body.name.trim() : '';
  if (!name || name.length > 100) throw new HttpError(400, 'Enter a valid name');

  let requestedIds = normalizeStoreIds(body?.storeIds);
  if (requestedIds.length === 0 && body?.role === 'employee') {
    const allStores = await Store.find({ organizationId: org }).sort('createdAt');
    const singleId = resolveSingleStoreId({ role: 'admin' }, allStores, null);
    requestedIds = [singleId];
  }
  const storeMap = await orgStoreMap(org, requestedIds);
  const validIds = validateRoleStoreAssignment(body?.role, requestedIds, storeMap, []);

  try {
    const user = await User.create({
      organizationId: org,
      departmentId: null,
      storeIds: validIds,
      name,
      email,
      role: body.role,
      passwordHash: await bcrypt.hash(password, 12),
    });
    return publicTeamMember(user, storeMap);
  } catch (err) {
    mapDuplicateError(err, 'Email already registered');
  }
}

export async function updateRetailMember(org, actor, id, body) {
  if (!validId(id)) throw new HttpError(400, 'Invalid team member ID');
  if (String(id) === String(actor._id)) {
    throw new HttpError(403, 'You cannot modify your own role, store assignments, or account status');
  }

  const user = await User.findOne({ _id: id, organizationId: org, role: { $ne: 'admin' } });
  if (!user) throw new HttpError(404, 'Team member not found');

  if (body.active !== undefined) {
    if (typeof body.active !== 'boolean') throw new HttpError(400, 'Invalid account status');
    user.active = body.active;
  }

  const nextRole = body.role !== undefined ? body.role : user.role;
  const previousIds = (user.storeIds || []).map(String);
  const candidateIds = body.storeIds !== undefined ? normalizeStoreIds(body.storeIds) : previousIds;
  const storeMap = await orgStoreMap(org, candidateIds);
  const validatedIds = validateRoleStoreAssignment(nextRole, candidateIds, storeMap, previousIds);

  user.role = nextRole;
  user.storeIds = validatedIds;
  await user.save();

  return publicTeamMember(user, storeMap);
}

export async function retailDashboard(org, user) {
  const storeFilter = allowedStoreFilter(org, user);
  const isOrgWide = ['admin', 'procurement'].includes(user.role);

  const [stores, products] = await Promise.all([
    Store.find(storeFilter),
    Product.find({ organizationId: org }),
  ]);

  let teamAssignmentsCount = null;
  let totalTeamMembers = null;

  if (isOrgWide) {
    const users = await User.find({ organizationId: org, role: { $ne: 'admin' } }).select('storeIds active');
    totalTeamMembers = users.length;
    teamAssignmentsCount = users.filter(u => Array.isArray(u.storeIds) && u.storeIds.length > 0).length;
  } else if (user.role === 'manager') {
    const assigned = Array.isArray(user.storeIds) ? user.storeIds : [];
    const members = assigned.length
      ? await User.find({ organizationId: org, role: { $ne: 'admin' }, storeIds: { $in: assigned } }).select('_id')
      : [];
    teamAssignmentsCount = members.length;
  }

  const categoryCount = new Set(
    products.map(p => p.categoryKey || String(p.category || '').trim().toLowerCase()).filter(Boolean),
  ).size;

  const activeStoresList = stores.filter(s => s.active !== false);
  const hasInactiveOnlyStores = stores.length > 0 && activeStoresList.length === 0;
  const activeStoreIds = activeStoresList.map(s => s._id);

  // Compute live verified sellable stock and low-stock count only when InventoryLot is available (excluding expired, quarantined, pending_grn, pending_commit).
  let sellableSkusCount = 0;
  let lowStockCount = 0;
  let totalsByUnit = [];
  let lowStockItems = [];

  const lotDbReady = mongoose.connection.readyState === 1 || InventoryLot.find !== InventoryLot.base.Model.find;
  if (lotDbReady && activeStoreIds.length > 0) {
    const todayIso = indiaToday();
    const lots = await InventoryLot.find({
      organizationId: org,
      storeId: { $in: activeStoreIds },
      status: 'active',
      quantityOnHandMilli: { $gt: 0 },
    });
    const summary = buildUnitSafeSummary(lots, todayIso);
    sellableSkusCount = summary.totalActiveSkus;
    totalsByUnit = summary.totalsByUnit;

    const sellableByStoreProd = new Map();
    for (const lot of lots) {
      if (lot.status !== 'active') continue;
      if (classifyLotExpiry(lot, todayIso) === 'expired') continue;
      const key = `${lot.storeId}:${lot.productId}`;
      const q = Number.isSafeInteger(lot.quantityOnHandMilli) ? lot.quantityOnHandMilli : toMilliUnits(lot.quantityOnHand || 0);
      sellableByStoreProd.set(key, (sellableByStoreProd.get(key) || 0) + q);
    }

    for (const s of activeStoresList) {
      for (const p of products) {
        if (p.active === false) continue;
        const threshMilli = toMilliUnits(p.reorderThreshold || 0);
        if (threshMilli <= 0) continue;
        const availMilli = sellableByStoreProd.get(`${s._id}:${p._id}`) || 0;
        if (availMilli <= threshMilli) {
          lowStockCount += 1;
          if (lowStockItems.length < 5) {
            lowStockItems.push({
              storeId: s._id,
              storeCode: s.code,
              productId: p._id,
              sku: p.sku,
              productName: p.name,
              unit: p.unit,
              availableQty: Number((availMilli / 1000).toFixed(3)),
              reorderThreshold: Number(p.reorderThreshold || 0),
            });
          }
        }
      }
    }
  }

  let todaySalesPaise = 0;
  let todayBillsCount = 0;
  let recentSales = [];
  const saleDbReady = mongoose.connection.readyState === 1 || RetailSale.find !== RetailSale.base.Model.find;
  if (saleDbReady && activeStoreIds.length > 0) {
    const todayIso = indiaToday();
    const todaySales = await RetailSale.find({
      organizationId: org,
      storeId: { $in: activeStoreIds },
      saleDate: todayIso,
      status: 'completed',
    }).select('billTotalPaise amountPayablePaise');
    todayBillsCount = todaySales.length;
    todaySalesPaise = todaySales.reduce((sum, s) => sum + Number(s.amountPayablePaise ?? s.billTotalPaise ?? 0), 0);

    const recentQuery = RetailSale.find({
      organizationId: org,
      storeId: { $in: activeStoreIds },
      status: 'completed',
    });
    if (recentQuery && typeof recentQuery.sort === 'function') {
      const rows = await recentQuery.sort({ completedAt: -1, createdAt: -1 }).limit(5);
      recentSales = rows.map(s => saleView(s, user));
    }
  }

  let recentReceipts = [];
  const receiptDbReady = mongoose.connection.readyState === 1 || GoodsReceipt.find !== GoodsReceipt.base.Model.find;
  if (user.role === 'admin' && receiptDbReady && activeStoreIds.length > 0) {
    const receiptQuery = GoodsReceipt.find({
      organizationId: org,
      storeId: { $in: activeStoreIds },
      status: 'completed',
    });
    if (receiptQuery && typeof receiptQuery.sort === 'function') {
      const rows = await receiptQuery.sort({ completedAt: -1, createdAt: -1 }).limit(5);
      recentReceipts = rows.map(r => grnView(r, user));
    }
  }

  return redactCostFieldsForRole({
    scope: isOrgWide ? 'organization' : 'store',
    totalStores: stores.length,
    activeStores: activeStoresList.length,
    hasInactiveOnlyStores,
    singleStore: activeStoresList.length === 1
      ? { _id: activeStoresList[0]._id, name: activeStoresList[0].name, code: activeStoresList[0].code }
      : null,
    totalProducts: products.length,
    activeProducts: products.filter(p => p.active !== false).length,
    categoryCount,
    batchTrackedProducts: products.filter(p => Boolean(p.trackBatchExpiry)).length,
    teamAssignmentsCount,
    totalTeamMembers,
    todaySalesPaise,
    todayBillsCount,
    sellableSkusCount,
    lowStockCount,
    totalsByUnit,
    lowStockItems,
    recentSales,
    recentReceipts,
  }, user.role);
}
