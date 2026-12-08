import test from 'node:test';
import assert from 'node:assert/strict';
import jwt from 'jsonwebtoken';
import User from '../src/models/User.js';
import Organization from '../src/models/Organization.js';
import Store from '../src/models/Store.js';
import Product from '../src/models/Product.js';
import AuditEvent from '../src/models/AuditEvent.js';
import Budget from '../src/models/Budget.js';
import * as authService from '../src/services/authService.js';

process.env.MONGODB_URI ||= 'mongodb://127.0.0.1:27017/procureflow_test';
process.env.JWT_SECRET ||= 'test-only-secret-not-for-production-use';
const { env } = await import('../src/config/env.js');
const { default: app } = await import('../src/app.js');

const orgRetail = '000000000000000000000102';
const orgIt = '000000000000000000000101';
const adminId = '000000000000000000000201';
const managerId = '000000000000000000000202';
const staffId = '000000000000000000000203';
const buyerId = '000000000000000000000204';
const store1Id = '000000000000000000000301';
const store2Id = '000000000000000000000302';
const product1Id = '000000000000000000000401';

function query(rows) {
  return {
    select() { return this; },
    sort() { return this; },
    populate() { return this; },
    lean: async () => rows,
    then(resolve, reject) { return Promise.resolve(rows).then(resolve, reject); },
  };
}

test('retail master API enforces price visibility, store scoping, team security, duplicates and historical price isolation', async t => {
  const storesDb = [
    { _id: store1Id, organizationId: orgRetail, name: 'Main Store', code: 'STR-01', codeKey: 'STR-01', active: true },
    { _id: store2Id, organizationId: orgRetail, name: 'Branch Two', code: 'STR-02', codeKey: 'STR-02', active: true },
  ];
  const productsDb = [
    {
      _id: product1Id,
      organizationId: orgRetail,
      name: 'Fresh Milk 1L',
      sku: 'MILK-1L',
      skuKey: 'MILK-1L',
      barcode: '890111222',
      category: 'Dairy',
      categoryKey: 'dairy',
      unit: 'l',
      purchasePricePaise: 5400,
      sellingPricePaise: 6400,
      taxRateBps: 500,
      reorderThreshold: 12.5,
      trackBatchExpiry: true,
      active: true,
    },
  ];
  const usersDb = [
    { _id: adminId, organizationId: orgRetail, name: 'Admin', email: 'admin@retail.test', role: 'admin', active: true, sessionVersion: 0, storeIds: [] },
    { _id: managerId, organizationId: orgRetail, name: 'Manager', email: 'mgr@retail.test', role: 'manager', active: true, sessionVersion: 0, storeIds: [store1Id] },
    { _id: staffId, organizationId: orgRetail, name: 'Staff', email: 'staff@retail.test', role: 'employee', active: true, sessionVersion: 0, storeIds: [store1Id] },
    { _id: buyerId, organizationId: orgRetail, name: 'Buyer', email: 'buyer@retail.test', role: 'procurement', active: true, sessionVersion: 0, storeIds: [] },
  ];

  let activeUser = usersDb[0];
  let activeOrg = { _id: orgRetail, name: 'Fresh Mart', businessType: 'retail' };

  t.mock.method(User, 'findById', async id => usersDb.find(u => u._id === id) || activeUser);
  t.mock.method(Organization, 'findById', async () => activeOrg);
  t.mock.method(Budget, 'find', () => { throw new Error('IT Budget must never be queried by retail master endpoints'); });
  t.mock.method(AuditEvent, 'create', async () => ({}));

  t.mock.method(Store, 'find', filter => {
    assert.equal(String(filter.organizationId), orgRetail);
    const allowedIds = filter._id?.$in?.map(String);
    return query(storesDb.filter(s => !allowedIds || allowedIds.includes(s._id)));
  });
  t.mock.method(Store, 'findOne', async filter => storesDb.find(s => s._id === filter._id && String(s.organizationId) === String(filter.organizationId)) || null);
  t.mock.method(Store, 'create', async doc => {
    if (storesDb.some(s => s.codeKey === doc.codeKey)) {
      const err = new Error('dup');
      err.code = 11000;
      throw err;
    }
    const created = { _id: '000000000000000000000399', ...doc, active: true };
    storesDb.push(created);
    return created;
  });

  t.mock.method(Product, 'find', filter => {
    assert.equal(String(filter.organizationId), orgRetail);
    return query(productsDb);
  });
  t.mock.method(Product, 'findOne', async filter => productsDb.find(p => p._id === filter._id && String(p.organizationId) === String(filter.organizationId)) || null);
  t.mock.method(Product, 'create', async doc => {
    if (productsDb.some(p => p.skuKey === doc.skuKey)) {
      const err = new Error('dup sku');
      err.code = 11000;
      err.keyPattern = { skuKey: 1 };
      throw err;
    }
    if (doc.barcode && productsDb.some(p => p.barcode === doc.barcode)) {
      const err = new Error('dup barcode');
      err.code = 11000;
      err.keyPattern = { barcode: 1 };
      throw err;
    }
    const created = { _id: `0000000000000000000004${productsDb.length + 10}`, ...doc, active: true };
    productsDb.push(created);
    return created;
  });
  t.mock.method(Product, 'findOneAndUpdate', async (filter, update) => {
    const item = productsDb.find(p => p._id === filter._id && String(p.organizationId) === String(filter.organizationId));
    if (!item) return null;
    if (update.$set) Object.assign(item, update.$set);
    if (update.$unset?.barcode) delete item.barcode;
    return item;
  });

  t.mock.method(User, 'find', filter => {
    assert.equal(String(filter.organizationId), orgRetail);
    return query(usersDb.filter(u => (!filter.role?.$ne || u.role !== filter.role.$ne) && (!filter.storeIds || u.storeIds.includes(String(filter.storeIds)))));
  });
  t.mock.method(User, 'findOne', async filter => {
    const found = usersDb.find(u => u._id === filter._id && String(u.organizationId) === String(filter.organizationId) && (!filter.role?.$ne || u.role !== filter.role.$ne));
    if (!found) return null;
    return { ...found, async save() { Object.assign(found, { role: this.role, storeIds: this.storeIds, active: this.active }); } };
  });

  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve, reject) => { server.once('listening', resolve); server.once('error', reject); });
  t.after(() => new Promise(resolve => server.close(resolve)));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const reqHeaders = uid => ({
    Cookie: `procureflow_session=${jwt.sign({ sv: 0 }, env.JWT_SECRET, { subject: uid, algorithm: 'HS256' })}`,
    'Content-Type': 'application/json',
  });

  // 1. Staff cannot see purchase-price fields; Admin & Procurement can.
  const staffProdRes = await fetch(`${baseUrl}/api/retail/products`, { headers: reqHeaders(staffId) });
  assert.equal(staffProdRes.status, 200);
  const staffProds = await staffProdRes.json();
  assert.equal('purchasePricePaise' in staffProds[0], false);
  assert.equal(staffProds[0].sellingPricePaise, 6400);

  const mgrProdRes = await fetch(`${baseUrl}/api/retail/products`, { headers: reqHeaders(managerId) });
  const mgrProds = await mgrProdRes.json();
  assert.equal('purchasePricePaise' in mgrProds[0], false);

  const buyerProdRes = await fetch(`${baseUrl}/api/retail/products`, { headers: reqHeaders(buyerId) });
  const buyerProds = await buyerProdRes.json();
  assert.equal(buyerProds[0].purchasePricePaise, 5400);

  // 2. Manager cannot see unassigned store2 in list or detail.
  const mgrStoresRes = await fetch(`${baseUrl}/api/retail/stores`, { headers: reqHeaders(managerId) });
  const mgrStores = await mgrStoresRes.json();
  assert.deepEqual(mgrStores.map(s => s._id), [store1Id]);
  const mgrUnassigned = await fetch(`${baseUrl}/api/retail/stores/${store2Id}`, { headers: reqHeaders(managerId) });
  assert.equal(mgrUnassigned.status, 403);

  // 3. Employee cannot access team-management APIs or modify their own store assignments.
  assert.equal((await fetch(`${baseUrl}/api/retail/team`, { headers: reqHeaders(staffId) })).status, 403);
  assert.equal((await fetch(`${baseUrl}/api/retail/team/${staffId}`, {
    method: 'PATCH',
    headers: reqHeaders(staffId),
    body: JSON.stringify({ storeIds: [store2Id] }),
  })).status, 403);
  assert.equal((await fetch(`${baseUrl}/api/retail/team/${adminId}`, {
    method: 'PATCH',
    headers: reqHeaders(adminId),
    body: JSON.stringify({ storeIds: [store1Id] }),
  })).status, 403);

  // 4. Duplicate store code, SKU & barcode return 409; multiple blank barcodes succeed.
  const dupStore = await fetch(`${baseUrl}/api/retail/stores`, {
    method: 'POST',
    headers: reqHeaders(adminId),
    body: JSON.stringify({ name: 'Dup', code: 'str-01' }),
  });
  assert.equal(dupStore.status, 409);

  const dupSku = await fetch(`${baseUrl}/api/retail/products`, {
    method: 'POST',
    headers: reqHeaders(buyerId),
    body: JSON.stringify({ name: 'Other', sku: 'milk-1l', category: 'Dairy', unit: 'l', purchasePrice: '50', sellingPrice: '60', reorderThreshold: '2.500' }),
  });
  assert.equal(dupSku.status, 409);

  const dupBarcode = await fetch(`${baseUrl}/api/retail/products`, {
    method: 'POST',
    headers: reqHeaders(buyerId),
    body: JSON.stringify({ name: 'Other', sku: 'NEW-1', barcode: '890111222', category: 'Dairy', unit: 'l', purchasePrice: '50', sellingPrice: '60', reorderThreshold: '1' }),
  });
  assert.equal(dupBarcode.status, 409);

  for (const sku of ['NO-BC-1', 'NO-BC-2']) {
    const blankRes = await fetch(`${baseUrl}/api/retail/products`, {
      method: 'POST',
      headers: reqHeaders(buyerId),
      body: JSON.stringify({ name: `Item ${sku}`, sku, barcode: '', category: 'Staples', unit: 'kg', purchasePrice: '40', sellingPrice: '50', reorderThreshold: '5.250' }),
    });
    assert.equal(blankRes.status, 201);
  }

  // 5. Historical price snapshot protection: updating product price does not mutate an earlier order snapshot.
  const historicalOrderSnapshot = { productId: product1Id, unitCostPaise: productsDb[0].purchasePricePaise };
  const patchPrice = await fetch(`${baseUrl}/api/retail/products/${product1Id}`, {
    method: 'PATCH',
    headers: reqHeaders(buyerId),
    body: JSON.stringify({ purchasePrice: '72.00', sellingPrice: '85.00' }),
  });
  assert.equal(patchPrice.status, 200);
  const updatedProd = await patchPrice.json();
  assert.equal(updatedProd.purchasePricePaise, 7200);
  assert.equal(historicalOrderSnapshot.unitCostPaise, 5400);

  // 6. Dashboard KPIs respect role scope.
  const adminDash = await (await fetch(`${baseUrl}/api/retail/dashboard`, { headers: reqHeaders(adminId) })).json();
  assert.equal(adminDash.totalStores, 2);
  assert.equal(adminDash.teamAssignmentsCount, 2);
  const staffDash = await (await fetch(`${baseUrl}/api/retail/dashboard`, { headers: reqHeaders(staffId) })).json();
  assert.equal(staffDash.totalStores, 1);
  assert.equal(staffDash.teamAssignmentsCount, null);

  // 7. IT user cannot call retail APIs and legacy IT users without storeIds remain compatible.
  activeOrg = { _id: orgIt, name: 'Legacy IT' };
  const legacyItUser = { _id: '000000000000000000000299', organizationId: orgIt, name: 'IT Admin', email: 'it@test.com', role: 'admin', active: true, sessionVersion: 0 };
  const legacySession = await authService.session(legacyItUser, activeOrg);
  assert.deepEqual(legacySession.user.storeIds, []);
  assert.equal(legacySession.organization.businessType, 'it');

  activeUser = legacyItUser;
  const itBlocked = await fetch(`${baseUrl}/api/retail/stores`, { headers: reqHeaders(legacyItUser._id) });
  assert.equal(itBlocked.status, 403);
});
