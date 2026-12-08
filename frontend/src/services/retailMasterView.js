export const RETAIL_UNITS = [
  'pcs', 'kg', 'g', 'l', 'ml', 'pack', 'box', 'dozen', 'bottle', 'bag', 'carton', 'tray', 'bunch',
];

export const DECIMAL_UNITS = new Set(['kg', 'g', 'l', 'ml']);

export function canViewCost(role) {
  return ['admin', 'procurement'].includes(role);
}

export function formatTax(bps = 0) {
  const pct = Number(bps || 0) / 100;
  return `${Number.isInteger(pct) ? pct : Number(pct.toFixed(2))}%`;
}

export function filterStores(stores = [], search = '', status = 'all') {
  const needle = search.trim().toLowerCase();
  return stores.filter(s => {
    const active = s.active !== false;
    if (status === 'active' && !active) return false;
    if (status === 'inactive' && active) return false;
    if (!needle) return true;
    return `${s.name} ${s.code} ${s.city || ''} ${s.address || ''}`.toLowerCase().includes(needle);
  });
}

export function distinctCategories(products = []) {
  return [...new Set(products.map(p => p.category).filter(Boolean))].sort((a, b) => a.localeCompare(b));
}

export function filterProducts(products = [], { search = '', category = 'all', status = 'all', batchMode = 'all' } = {}) {
  const needle = search.trim().toLowerCase();
  return products.filter(p => {
    const active = p.active !== false;
    if (status === 'active' && !active) return false;
    if (status === 'inactive' && active) return false;
    if (category !== 'all' && p.category !== category) return false;
    if (batchMode === 'tracked' && !p.trackBatchExpiry) return false;
    if (batchMode === 'standard' && p.trackBatchExpiry) return false;
    if (!needle) return true;
    return `${p.name} ${p.sku} ${p.barcode || ''} ${p.brand || ''} ${p.category}`.toLowerCase().includes(needle);
  });
}

export function formatAssignedStores(storeIds = []) {
  if (!Array.isArray(storeIds) || !storeIds.length) return 'None assigned';
  return storeIds.map(s => `${s.name} (${s.code})`).join(', ');
}
