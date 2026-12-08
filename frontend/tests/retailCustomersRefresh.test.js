import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

test('RetailCustomers registers focus/visibility refresh and Enter-submit search while keeping store isolation', async t => {
  const customersSrc = fs.readFileSync(new URL('../src/pages/RetailCustomers.jsx', import.meta.url), 'utf8');
  assert.match(customersSrc, /window\.addEventListener\('focus', handleFocusRefresh\)/);
  assert.match(customersSrc, /document\.addEventListener\('visibilitychange', handleFocusRefresh\)/);
  assert.match(customersSrc, /window\.removeEventListener\('focus', handleFocusRefresh\)/);
  assert.match(customersSrc, /document\.removeEventListener\('visibilitychange', handleFocusRefresh\)/);
  assert.match(customersSrc, /<form[\s\S]*onSubmit=\{e => \{[\s\S]*e\.preventDefault\(\);[\s\S]*reloadAll\(\);[\s\S]*<button type="submit"/);
  assert.match(customersSrc, /storeId: isOwner \? storeFilter : undefined/);

  const posSrc = fs.readFileSync(new URL('../src/pages/RetailPos.jsx', import.meta.url), 'utf8');
  assert.match(posSrc, /validatePosCustomerAttachment/);
  assert.match(posSrc, /Customer linked/);
  assert.match(posSrc, /Walk-in bill/);

  t.mock.method(globalThis, 'fetch', async () => new Response(JSON.stringify([]), { status: 200 }));
  const { fetchCustomers } = await import('../src/services/retailCustomerService.js');
  await fetchCustomers({ search: '98765', storeId: 'all' });
  const [calledUrl] = globalThis.fetch.mock.calls[0].arguments;
  assert.equal(calledUrl, '/api/retail/customers?search=98765');
});
