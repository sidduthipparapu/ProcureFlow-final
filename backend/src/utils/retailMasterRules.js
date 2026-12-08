import { HttpError } from './HttpError.js';
import { toPaise } from './budgetMath.js';
import { RETAIL_UNITS } from '../models/Product.js';

export const DECIMAL_UNITS = new Set(['kg', 'g', 'l', 'ml']);
export const RETAIL_TEAM_ROLES = ['employee', 'manager', 'procurement'];

export const validId = id => typeof id === 'string' && /^[a-f\d]{24}$/i.test(id);

function textField(value, label, max, required = true) {
  if (value === undefined && !required) return '';
  if (typeof value !== 'string') throw new HttpError(400, `Enter a valid ${label} (max ${max} characters)`);
  const trimmed = value.trim();
  if ((required && !trimmed) || trimmed.length > max) {
    throw new HttpError(400, `Enter a valid ${label} (max ${max} characters)`);
  }
  return trimmed;
}

export function validateQuantity(value, unit, { allowZero = true, label = 'quantity', max = 1000000 } = {}) {
  if (!RETAIL_UNITS.includes(unit)) throw new HttpError(400, 'Select a valid product unit');
  if (value === undefined || value === null || value === '') {
    if (allowZero) return 0;
    throw new HttpError(400, `Enter a valid ${label}`);
  }
  const str = String(value).trim();
  if (DECIMAL_UNITS.has(unit)) {
    if (!/^(0|[1-9]\d{0,6})(\.\d{1,3})?$/.test(str)) {
      throw new HttpError(400, `Enter a valid ${label} for ${unit} (up to 3 decimal places)`);
    }
    const num = Math.round(Number(str) * 1000) / 1000;
    if (num > max || (!allowZero && num <= 0)) {
      throw new HttpError(400, `Enter a ${label} ${allowZero ? 'from 0' : 'greater than 0'} up to ${max}`);
    }
    return num;
  }
  if (!/^(0|[1-9]\d{0,6})$/.test(str)) {
    throw new HttpError(400, `${label[0].toUpperCase() + label.slice(1)} must be a whole number for ${unit}`);
  }
  const num = Number(str);
  if (num > max || (!allowZero && num <= 0)) {
    throw new HttpError(400, `Enter a ${label} ${allowZero ? 'from 0' : 'greater than 0'} up to ${max}`);
  }
  return num;
}

export function validateTaxPercent(value) {
  if (value === undefined || value === null || value === '') return 0;
  const str = String(value).trim();
  if (!/^(0|[1-9]\d{0,2})(\.\d{1,2})?$/.test(str)) {
    throw new HttpError(400, 'Enter a valid tax percentage (0 to 100, up to 2 decimal places)');
  }
  const bps = Math.round(Number(str) * 100);
  if (bps < 0 || bps > 10000) {
    throw new HttpError(400, 'Tax percentage must be between 0 and 100');
  }
  return bps;
}

export function storeFields(body, partial = false) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new HttpError(400, 'Invalid store payload');
  const set = {};

  if (!partial || 'name' in body) {
    const name = textField(body.name, 'store name', 100, true);
    set.name = name;
    set.nameKey = name.toLowerCase();
  }
  if (!partial || 'code' in body) {
    const code = textField(body.code, 'store code', 24, true).toUpperCase();
    if (code.length < 2 || !/^[A-Z0-9_-]+$/.test(code)) {
      throw new HttpError(400, 'Store code must be 2–24 characters using letters, numbers, hyphens or underscores');
    }
    set.code = code;
    set.codeKey = code;
  }
  if (!partial || 'address' in body) set.address = textField(body.address, 'address', 250, false);
  if (!partial || 'city' in body) set.city = textField(body.city, 'city', 80, false);
  if (!partial || 'phone' in body) set.phone = textField(body.phone, 'phone', 30, false);
  if (!partial || 'email' in body) {
    const email = textField(body.email, 'email', 150, false).toLowerCase();
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new HttpError(400, 'Enter a valid store email');
    set.email = email;
  }
  if ('active' in body) {
    if (typeof body.active !== 'boolean') throw new HttpError(400, 'Invalid store active status');
    set.active = body.active;
  }
  if (partial && !Object.keys(set).length) throw new HttpError(400, 'No store updates provided');
  return set;
}

export function productFields(body, partial = false, existingProduct = null) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new HttpError(400, 'Invalid product payload');
  const set = {};
  let unsetBarcode = false;

  if (!partial || 'name' in body) {
    const name = textField(body.name, 'product name', 140, true);
    set.name = name;
    set.nameKey = name.toLowerCase();
  }
  if (!partial || 'sku' in body) {
    const sku = textField(body.sku, 'SKU', 40, true).toUpperCase();
    if (sku.length < 2 || !/^[A-Z0-9._-]+$/.test(sku)) {
      throw new HttpError(400, 'SKU must be 2–40 characters using letters, numbers, dots, hyphens or underscores');
    }
    set.sku = sku;
    set.skuKey = sku;
  }
  if ('barcode' in body) {
    if (body.barcode === null || body.barcode === undefined || (typeof body.barcode === 'string' && !body.barcode.trim())) {
      if (partial) unsetBarcode = true;
    } else {
      const barcode = textField(body.barcode, 'barcode', 64, true);
      if (barcode.length < 3 || !/^[A-Za-z0-9-]+$/.test(barcode)) {
        throw new HttpError(400, 'Barcode must be 3–64 characters using letters, numbers or hyphens');
      }
      set.barcode = barcode;
    }
  }
  if (!partial || 'category' in body) {
    const category = textField(body.category, 'category', 80, true);
    set.category = category;
    set.categoryKey = category.toLowerCase();
  }
  if (!partial || 'brand' in body) set.brand = textField(body.brand, 'brand', 80, false);

  const effectiveUnit = 'unit' in body ? body.unit : (existingProduct?.unit || 'pcs');
  if (!partial || 'unit' in body) {
    if (!RETAIL_UNITS.includes(effectiveUnit)) throw new HttpError(400, 'Select a valid unit of measurement');
    set.unit = effectiveUnit;
  }

  if (!partial || 'purchasePrice' in body) set.purchasePricePaise = toPaise(body.purchasePrice);
  if (!partial || 'sellingPrice' in body) set.sellingPricePaise = toPaise(body.sellingPrice);
  if (!partial || 'taxPercent' in body) set.taxRateBps = validateTaxPercent(body.taxPercent);

  if (!partial || 'reorderThreshold' in body || 'unit' in body) {
    const rawThreshold = 'reorderThreshold' in body
      ? body.reorderThreshold
      : (existingProduct?.reorderThreshold ?? 0);
    set.reorderThreshold = validateQuantity(rawThreshold, effectiveUnit, { allowZero: true, label: 'reorder threshold' });
  }

  if (!partial || 'trackBatchExpiry' in body) {
    const val = 'trackBatchExpiry' in body ? body.trackBatchExpiry : false;
    if (typeof val !== 'boolean') throw new HttpError(400, 'Invalid batch/expiry tracking setting');
    set.trackBatchExpiry = val;
  }
  if ('active' in body) {
    if (typeof body.active !== 'boolean') throw new HttpError(400, 'Invalid product status');
    set.active = body.active;
  }
  if (partial && !Object.keys(set).length && !unsetBarcode) throw new HttpError(400, 'No product updates provided');
  return { set, unsetBarcode };
}

export function canViewPurchasePrice(user) {
  return Boolean(user && ['admin', 'procurement'].includes(user.role));
}

export function productView(product, user) {
  const obj = typeof product.toObject === 'function' ? product.toObject() : product;
  const view = {
    _id: obj._id,
    organizationId: obj.organizationId,
    name: obj.name,
    sku: obj.sku,
    barcode: obj.barcode || '',
    category: obj.category,
    brand: obj.brand || '',
    unit: obj.unit,
    sellingPricePaise: obj.sellingPricePaise,
    taxRateBps: obj.taxRateBps ?? 0,
    reorderThreshold: obj.reorderThreshold ?? 0,
    trackBatchExpiry: Boolean(obj.trackBatchExpiry),
    active: obj.active !== false,
    createdAt: obj.createdAt,
    updatedAt: obj.updatedAt,
  };
  if (canViewPurchasePrice(user)) {
    view.purchasePricePaise = obj.purchasePricePaise;
  }
  return view;
}

export function allowedStoreFilter(org, user) {
  const filter = { organizationId: org };
  if (!['admin', 'procurement'].includes(user?.role)) {
    filter._id = { $in: Array.isArray(user?.storeIds) ? user.storeIds : [] };
  }
  return filter;
}

export function hasStoreAccess(user, storeId) {
  if (['admin', 'procurement'].includes(user?.role)) return true;
  return Array.isArray(user?.storeIds) && user.storeIds.some(id => String(id) === String(storeId));
}

export function resolveSingleStoreId(user, allStores = [], requestedStoreId = null) {
  const activeStores = allStores.filter(s => s.active !== false);
  const accessibleActive = ['admin', 'procurement'].includes(user?.role)
    ? activeStores
    : activeStores.filter(s => hasStoreAccess(user, s._id));

  if (requestedStoreId !== undefined && requestedStoreId !== null && String(requestedStoreId).trim() !== '') {
    const id = String(requestedStoreId).trim();
    if (!validId(id)) throw new HttpError(400, 'Select a valid store');
    const found = allStores.find(s => String(s._id) === id);
    if (!found) throw new HttpError(404, 'Store not found');
    if (!hasStoreAccess(user, found._id)) {
      throw new HttpError(403, 'You are not authorized for this store');
    }
    if (found.active === false) {
      throw new HttpError(409, 'Store is inactive; ask the shop Owner to reactivate a store first', null, 'INACTIVE_STORE');
    }
    return String(found._id);
  }

  if (accessibleActive.length === 1) {
    return String(accessibleActive[0]._id);
  }
  if (accessibleActive.length > 1) {
    throw new HttpError(400, 'Select a store (multiple active stores exist)', null, 'STORE_SELECTION_REQUIRED');
  }
  if (allStores.length > 0) {
    throw new HttpError(
      409,
      'Your shop has no active store. Ask the shop Owner to reactivate or configure a store.',
      null,
      'NO_ACTIVE_STORE',
    );
  }
  throw new HttpError(
    409,
    'No store is configured for this shop. Contact your Owner/Admin to configure a store.',
    null,
    'NO_ACTIVE_STORE',
  );
}

export function normalizeStoreIds(storeIds) {
  if (storeIds === undefined || storeIds === null) return [];
  if (!Array.isArray(storeIds)) throw new HttpError(400, 'Store assignments must be an array');
  const unique = [];
  const seen = new Set();
  for (const raw of storeIds) {
    const id = String(raw || '');
    if (!validId(id)) throw new HttpError(400, 'Select valid store IDs');
    if (!seen.has(id)) {
      seen.add(id);
      unique.push(id);
    }
  }
  return unique;
}

export function validateRoleStoreAssignment(role, uniqueStoreIds, existingStoreMap, previousStoreIds = []) {
  if (!RETAIL_TEAM_ROLES.includes(role)) throw new HttpError(400, 'Invalid retail team role');
  if (role === 'procurement') return [];

  const prevSet = new Set(previousStoreIds.map(String));
  for (const id of uniqueStoreIds) {
    const store = existingStoreMap.get(id);
    if (!store) throw new HttpError(404, 'Assigned store not found in this organization');
    if (!store.active && !prevSet.has(id)) {
      throw new HttpError(409, `Store ${store.name} (${store.code}) is inactive and cannot receive new assignments`);
    }
  }

  if (role === 'employee' && uniqueStoreIds.length !== 1) {
    throw new HttpError(400, 'Store Staff must be assigned to exactly one active store');
  }
  if (role === 'manager' && uniqueStoreIds.length < 1) {
    throw new HttpError(400, 'Store Manager must be assigned to at least one store');
  }
  return uniqueStoreIds;
}
