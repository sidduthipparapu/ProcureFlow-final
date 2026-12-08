import test from 'node:test';
import assert from 'node:assert/strict';
import { api } from '../src/services/api.js';
test('successful JSON API replies are preserved',async t=>{t.mock.method(globalThis,'fetch',async()=>new Response(JSON.stringify([{id:'1'}]),{status:200}));assert.deepEqual(await api('/departments'),[{id:'1'}]);});
test('HTML error page is not treated as successful application data',async t=>{t.mock.method(globalThis,'fetch',async()=>new Response('<html>Not the API</html>',{status:200}));await assert.rejects(api('/departments'),/invalid response/);});
test('backend failure and unexpected null retain actionable messages',async t=>{const stub=t.mock.method(globalThis,'fetch',async()=>new Response(JSON.stringify({message:'Internal server error'}),{status:500}));await assert.rejects(api('/analytics'),e=>e.status===500&&e.message==='Internal server error');stub.mock.mockImplementation(async()=>new Response('null',{status:200}));await assert.rejects(api('/analytics'),/invalid response/);});
