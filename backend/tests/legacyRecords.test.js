import test from 'node:test';
import assert from 'node:assert/strict';
import Budget from '../src/models/Budget.js';
import User from '../src/models/User.js';
import { analytics, listInvoices } from '../src/services/financeService.js';
import { listRequests } from '../src/services/purchaseService.js';
import { listSourcing } from '../src/services/sourcingService.js';
import { requesterNames } from '../src/services/requesterNames.js';
import { historyRows, notificationsFor } from '../src/utils/activityRules.js';
import { summarizeBudget, validateAllocation } from '../src/utils/budgetMath.js';
const org='000000000000000000000001', dep='000000000000000000000002', employee='000000000000000000000003', other='000000000000000000000004';
const admin={role:'admin',_id:other}, manager={role:'manager',_id:other,departmentId:dep};
const month={allocatedPaise:100000,committedPaise:20000,actualPaise:0};
const request={_id:'000000000000000000000005',requesterId:employee,requesterName:'Rahul',title:'Monitor',month:11,status:'approved',amountPaise:20000,submittedAt:'2026-12-01T00:00:00Z',history:[null,{action:'approved',at:'2026-12-01T02:00:00Z'}]};
const base={_id:'000000000000000000000006',departmentId:{_id:dep,name:'IT'},year:2026,annualAmountPaise:1200000,months:Array.from({length:12},()=>month)};
// Reproduce actual .lean() shape: no Mongoose schema defaults for old records.
const missing={...base,year:2025};
const current={...base,requests:[undefined,null,request]};
function query(rows){return {select(){return this},populate(){return this},lean:async()=>rows,then(resolve,reject){return Promise.resolve(rows).then(resolve,reject)}};}
function mockNames(t){t.mock.method(User,'find',filter=>{assert.equal(filter.organizationId,org);assert.deepEqual(filter._id.$in,[employee]);return query([{_id:employee,name:'RH'}]);});}
test('analytics and reports handle pre-purchase budgets with missing requests',async t=>{
  t.mock.method(Budget,'find',filter=>{assert.equal(filter.organizationId,org);return query([missing]);});
  t.mock.method(User,'find',()=>{throw Error('No name lookup needed for empty budgets');});
  const result=await analytics(org,admin,{mode:'year',year:'2025'});
  assert.equal(result.rows.length,0);assert.equal(result.budget.allocatedPaise,1200000);assert.equal(result.trend.length,12);
});
test('all periods preserve valid requests and resolve updated names alongside legacy budgets',async t=>{
  t.mock.method(Budget,'find',filter=>query([missing,current].filter(b=>!filter.year||b.year===filter.year)));
  mockNames(t);
  for(const q of [{mode:'month',year:'2026',month:'11'},{mode:'year',year:'2026'},{mode:'all'}]){
    const result=await analytics(org,admin,q);assert.equal(result.rows.length,1);assert.equal(result.rows[0].requesterName,'RH');assert.equal(result.metrics.approved,1);assert.equal(result.metrics.averageApprovalHours,2);
  }
});
test('manager scope is enforced and missing department yields empty analytics',async t=>{
  t.mock.method(Budget,'find',filter=>{assert.equal(filter.organizationId,org);assert.equal(filter.departmentId,dep);return query([current]);});mockNames(t);
  assert.equal((await analytics(org,manager,{mode:'all'})).rows.length,1);
  await assert.rejects(analytics(org,manager,{mode:'all',departmentId:other}),e=>e.status===403);
  assert.equal((await analytics(org,{role:'manager'},{mode:'all'})).rows.length,0);
});
test('name lookup tolerates missing/null entries and keeps tenant filter',async t=>{mockNames(t);assert.equal((await requesterNames(org,[undefined,null,{requesterId:employee},{}])).get(employee),'RH');assert.equal((await requesterNames(org,undefined)).size,0);});
test('purchase, sourcing and invoice lists tolerate missing request arrays',async t=>{
  const r={...request,order:{status:'delivered',amountPaise:20000},toObject(){return {...request,order:this.order}}};
  t.mock.method(Budget,'find',filter=>{assert.equal(filter.organizationId,org);return query([missing,{...base,requests:[null,r]}]);});mockNames(t);
  assert.equal((await listRequests(org,admin))[0].requesterName,'RH');assert.equal((await listSourcing(org))[0].requesterName,'RH');assert.equal((await listInvoices(org)).length,1);
});
test('notifications and activity skip empty request and history slots without renumbering events',()=>{const events=historyRows([missing,current],admin);assert.equal(events.length,1);assert.equal(events[0].id,`event:${request._id}:1`);assert.ok(notificationsFor([missing,current],admin).some(e=>e.id===events[0].id));});
test('budget reports maintain 12 month slots for incomplete records and protect commitments',()=>{const result=summarizeBudget({annualAmountPaise:100000,months:[null,{allocatedPaise:10000,committedPaise:2000}]});assert.equal(result.months.length,12);assert.equal(result.annual.availablePaise,98000);assert.throws(()=>validateAllocation(10000,Array(12).fill(0),[{committedPaise:1000}]),/cannot be lower/);});
test('JSON arrays are rejected instead of being passed to service functions',async()=>{process.env.MONGODB_URI ||= 'mongodb://127.0.0.1:27017/procureflow_test';process.env.JWT_SECRET ||= 'test-only-secret-not-for-production-use';const {checkOrigin}=await import('../src/middleware/originMiddleware.js');for(const body of [[],null,undefined]){let error;checkOrigin({method:'POST',get:()=>undefined,is:()=>true,body},{},e=>{error=e});assert.equal(error.status,400);}});
