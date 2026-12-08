import test from 'node:test';
import assert from 'node:assert/strict';
import { validateAuth } from '../src/validators/authValidator.js';
test('normalizes email and ignores untrusted role and tenant', () => {
  assert.deepEqual(validateAuth({ email: ' TEST@example.com ', password: 'Test1234', role: 'admin', organizationId: 'other' }), { email: 'test@example.com', password: 'Test1234' });
});
test('requires organization name for registration', () => {
  assert.throws(() => validateAuth({ email: 'test@example.com', password: 'Test1234', name: 'Test' }, true));
});
test('rejects invalid email and short or oversized passwords', () => {
  for (const body of [{email:'test',password:'Test1234'},{email:'a@b.com',password:'short'},{email:'a@b.com',password:'x'.repeat(73)}]) assert.throws(() => validateAuth(body));
});

test('validates optional login role and remember me', () => {
  const base = { email: 'a@b.com', password: 'Test1234' };
  assert.deepEqual(validateAuth({...base, selectedRole:'manager', rememberMe:true}), {...base, selectedRole:'manager', rememberMe:true});
  assert.throws(() => validateAuth({...base, selectedRole:'owner'}));
  assert.throws(() => validateAuth({...base, rememberMe:'true'}));
  assert.deepEqual(validateAuth({...base, name:'Test', organizationName:'Org', selectedRole:'employee', rememberMe:true}, true), {...base, name:'Test', organizationName:'Org'});
});

test('validates businessType on register and portal on login', () => {
  const base = { email: 'a@b.com', password: 'Test1234' };
  assert.deepEqual(validateAuth({...base, name:'Test', organizationName:'Fresh Mart', businessType:'retail'}, true), {...base, name:'Test', organizationName:'Fresh Mart', businessType:'retail'});
  assert.throws(() => validateAuth({...base, name:'Test', organizationName:'Org', businessType:'other'}, true));
  assert.deepEqual(validateAuth({...base, portal:'retail'}), {...base, portal:'retail'});
  assert.throws(() => validateAuth({...base, portal:'other'}));
});
