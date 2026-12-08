export const modules = [
  ['employees', 'Employees', 'Manage employee accounts and roles'],
  ['departments', 'Departments', 'Manage departments and users'],
  ['budgets', 'Budgets', 'Monthly, yearly and all-time budget reporting'],
  ['requests', 'Purchase requests', 'Submit and track purchase requirements'],
  ['approvals', 'Approvals', 'Review requests and apply business rules'],
  ['vendors', 'Vendors', 'Compare supplier quotations'],
  ['orders', 'Purchase orders', 'Create orders and track delivery'],
  ['invoices', 'Invoices', 'Record invoices and payment status'],
  ['analytics', 'Analytics', 'Procurement metrics and period filters'],
  ['notifications', 'Notifications', 'In-app alerts'],
  ['activity', 'Activity history', 'Audit actions and request timeline'],
  ['reports', 'Reports', 'CSV exports'],
  ['settings', 'Settings', 'Organization policies and approval limits'],
];

// Local-market MVP active retail modules (Phase 5): Reports & Export + Deployment.
export const retailModules = [
  ['pos', 'POS Billing', 'Fast counter checkout with cash payment and receipt printing'],
  ['sales', 'Sales History', 'View completed bills and printed receipts'],
  ['customers', 'Customers', 'Manage customer profiles, purchase history and loyalty points'],
  ['products', 'Products', 'Manage shop items, prices, barcodes and units'],
  ['inventory', 'Stock & Inventory', 'View live stock quantities and simple stock adjustments'],
  ['quick-receive', 'Receive Stock', 'Record incoming supplier deliveries and add stock'],
  ['replenishment', 'Low-Stock Alerts', 'Items at or below reorder threshold'],
  ['vendors', 'Suppliers', 'Manage wholesale suppliers'],
  ['retail-reports', 'Reports', 'Daily, weekly and monthly sales, purchases and low-stock CSV exports'],
  ['retail-employees', 'Staff', 'Manage Owner and Cashier accounts'],
  ['notifications', 'Notifications', 'In-app shop alerts'],
];

export const retailModuleStages = {};

// One shared navigation policy. API authorization is enforced independently.
const roleModules = {
  admin: modules.map(([id]) => id),
  manager: ['budgets', 'requests', 'approvals', 'analytics', 'notifications', 'reports'],
  procurement: ['budgets', 'requests', 'approvals', 'vendors', 'orders', 'invoices', 'analytics', 'notifications', 'reports'],
  employee: ['requests', 'notifications'],
};

const retailRoleModules = {
  admin: retailModules.map(([id]) => id),
  employee: ['pos', 'sales', 'customers', 'products', 'inventory', 'notifications'],
  // Preserved legacy role keys mapped safely onto MVP views:
  manager: ['products', 'inventory', 'replenishment', 'notifications'],
  procurement: ['products', 'inventory', 'replenishment', 'vendors', 'notifications'],
};

const industryRoleLabels = {
  it: { admin: 'Administrator', manager: 'Manager', procurement: 'Procurement officer', employee: 'Employee' },
  retail: { admin: 'Owner / Admin', manager: 'Store Manager', procurement: 'Buyer', employee: 'Cashier / Staff' },
};

export function resolveBusinessType(businessType) {
  return businessType === 'retail' ? 'retail' : 'it';
}

export function roleLabels(businessType = 'it') {
  return industryRoleLabels[resolveBusinessType(businessType)];
}

export function modulesList(businessType = 'it') {
  return resolveBusinessType(businessType) === 'retail' ? retailModules : modules;
}

export function canAccessModule(role, id, businessType = 'it') {
  const map = resolveBusinessType(businessType) === 'retail' ? retailRoleModules : roleModules;
  return Object.hasOwn(map, role) && map[role].includes(id);
}

export function modulesForRole(role, businessType = 'it') {
  return modulesList(businessType).filter(([id]) => canAccessModule(role, id, businessType));
}
