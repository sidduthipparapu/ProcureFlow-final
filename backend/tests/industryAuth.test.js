import test from 'node:test';
import assert from 'node:assert/strict';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import User from '../src/models/User.js';
import Organization, { resolveBusinessType } from '../src/models/Organization.js';
import Budget from '../src/models/Budget.js';
import AuditEvent from '../src/models/AuditEvent.js';
import NotificationRead from '../src/models/NotificationRead.js';
import * as authService from '../src/services/authService.js';

process.env.MONGODB_URI ||= 'mongodb://127.0.0.1:27017/procureflow_test';
process.env.JWT_SECRET ||= 'test-only-secret-not-for-production-use';
const { env } = await import('../src/config/env.js');
const { default: app } = await import('../src/app.js');

const orgIt = '000000000000000000000101';
const orgRetail = '000000000000000000000102';
const userId = '000000000000000000000201';

function query(rows) {
  return {
    select() { return this; },
    populate() { return this; },
    sort() { return this; },
    limit() { return this; },
    lean: async () => rows,
  };
}

test('legacy organizations without businessType resolve to it', () => {
  assert.equal(resolveBusinessType(undefined), 'it');
  assert.equal(resolveBusinessType({ _id: orgIt, name: 'Legacy Corp' }), 'it');
  assert.equal(resolveBusinessType({ _id: orgRetail, name: 'Fresh Mart', businessType: 'retail' }), 'retail');
});

test('register defaults to it and accepts retail businessType', async t => {
  t.mock.method(User, 'exists', async () => null);
  let createdOrgPayload;
  t.mock.method(Organization, 'create', async doc => {
    createdOrgPayload = doc;
    return { _id: doc.businessType === 'retail' ? orgRetail : orgIt, name: doc.name, businessType: doc.businessType };
  });
  t.mock.method(User, 'create', async doc => ({
    _id: userId,
    organizationId: doc.organizationId,
    name: doc.name,
    email: doc.email,
    role: doc.role,
    sessionVersion: 0,
  }));

  const itSession = await authService.register({
    name: 'Alice',
    organizationName: 'Acme IT',
    email: 'alice@acme.test',
    password: 'Password123',
  });
  assert.equal(createdOrgPayload.businessType, 'it');
  assert.equal(itSession.organization.businessType, 'it');

  const retailSession = await authService.register({
    name: 'Bob',
    organizationName: 'Fresh Mart',
    email: 'bob@fresh.test',
    password: 'Password123',
    businessType: 'retail',
  });
  assert.equal(createdOrgPayload.businessType, 'retail');
  assert.equal(retailSession.organization.businessType, 'retail');
});

test('login rejects cross-industry portal attempts and allows matching portals including legacy orgs', async t => {
  const passwordHash = await bcrypt.hash('Password123', 4);
  let activeOrg = { _id: orgIt, name: 'Legacy IT' }; // No businessType field (legacy record).

  t.mock.method(User, 'findOne', () => ({
    select: async () => ({
      _id: userId,
      organizationId: activeOrg._id,
      name: 'Alex',
      email: 'alex@example.com',
      role: 'admin',
      active: true,
      sessionVersion: 0,
      passwordHash,
    }),
  }));
  t.mock.method(Organization, 'findById', async () => activeOrg);

  const legacyResult = await authService.login({
    email: 'alex@example.com',
    password: 'Password123',
    selectedRole: 'admin',
    portal: 'it',
  });
  assert.equal(legacyResult.organization.businessType, 'it');

  await assert.rejects(
    authService.login({
      email: 'alex@example.com',
      password: 'Password123',
      selectedRole: 'admin',
      portal: 'retail',
    }),
    err => err.status === 403 && /IT & Services/.test(err.message),
  );

  activeOrg = { _id: orgRetail, name: 'Fresh Mart', businessType: 'retail' };
  await assert.rejects(
    authService.login({
      email: 'alex@example.com',
      password: 'Password123',
      selectedRole: 'admin',
      portal: 'it',
    }),
    err => err.status === 403 && /Retail/.test(err.message),
  );

  const retailResult = await authService.login({
    email: 'alex@example.com',
    password: 'Password123',
    selectedRole: 'admin',
    portal: 'retail',
  });
  assert.equal(retailResult.organization.businessType, 'retail');
});

test('retail users are blocked from IT-only APIs and shared activity/notifications do not leak IT budgets', async t => {
  const currentUser = { _id: userId, organizationId: orgRetail, name: 'Retail Admin', role: 'admin', active: true, sessionVersion: 0 };
  let currentOrg = { _id: orgRetail, name: 'Fresh Mart', businessType: 'retail' };

  t.mock.method(User, 'findById', async () => currentUser);
  t.mock.method(Organization, 'findById', async () => currentOrg);
  t.mock.method(Budget, 'find', () => {
    if (currentOrg.businessType === 'retail') throw new Error('Budget model must not be queried for retail organizations');
    return query([{ year: 2026, departmentId: { _id: '000000000000000000000301', name: 'IT' }, annualAmountPaise: 50000, months: [] }]);
  });
  t.mock.method(NotificationRead, 'find', filter => {
    assert.equal(String(filter.organizationId), String(currentUser.organizationId));
    return query([]);
  });
  t.mock.method(AuditEvent, 'find', filter => {
    assert.equal(String(filter.organizationId), String(currentUser.organizationId));
    return query([{ _id: 'e1', action: 'Profile updated', actor: 'Retail Admin', role: 'admin', detail: 'Name updated', at: new Date('2026-12-08T00:00:00Z') }]);
  });

  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve, reject) => { server.once('listening', resolve); server.once('error', reject); });
  t.after(() => new Promise(resolve => server.close(resolve)));

  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const token = jwt.sign({ sv: 0 }, env.JWT_SECRET, { subject: userId, algorithm: 'HS256' });
  const headers = { Cookie: `procureflow_session=${token}` };

  // Retail user blocked from all IT-only endpoints.
  for (const path of ['/api/departments', '/api/employees', '/api/budgets', '/api/purchase-requests', '/api/approval-rules', '/api/vendors', '/api/sourcing', '/api/invoices', '/api/analytics?mode=year&year=2026']) {
    const res = await fetch(`${baseUrl}${path}`, { headers });
    assert.equal(res.status, 403, `Expected 403 for retail on ${path}`);
  }

  // Retail user gets clean notifications (empty) and org-scoped audit events without touching Budget.
  const notifRes = await fetch(`${baseUrl}/api/notifications`, { headers });
  assert.equal(notifRes.status, 200);
  assert.deepEqual(await notifRes.json(), []);

  const actRes = await fetch(`${baseUrl}/api/activity`, { headers });
  assert.equal(actRes.status, 200);
  const events = await actRes.json();
  assert.equal(events.length, 1);
  assert.equal(events[0].action, 'Profile updated');

  // Legacy IT organization (missing businessType) continues accessing IT endpoints normally.
  currentUser.organizationId = orgIt;
  currentOrg = { _id: orgIt, name: 'Legacy IT' };
  const itRes = await fetch(`${baseUrl}/api/analytics?mode=year&year=2026`, { headers });
  assert.equal(itRes.status, 200);
});
