import test from 'node:test';
import assert from 'node:assert/strict';
import {approvalChain,validateRules,purchaseAmount,budgetPeriod,decision} from '../src/utils/purchaseRules.js';
const manager={_id:'manager',role:'manager'}, employee={_id:'employee',role:'employee'}, procurement={_id:'proc',role:'procurement'};
const month={allocatedPaise:5000000,committedPaise:1000000,actualPaise:500000};
const request={requesterId:'employee',status:'pending',approvalRoles:['manager','procurement'],approvalIndex:0,amountPaise:2000000};
test('approval thresholds include exact boundaries',()=>{assert.deepEqual(approvalChain(1000000),['manager']);assert.deepEqual(approvalChain(1000001),['manager','procurement']);assert.deepEqual(approvalChain(10000001),['manager','procurement','admin']);});
test('custom thresholds and invalid ordering',()=>{const rules=validateRules({managerLimit:'20000',procurementLimit:'50000'});assert.deepEqual(approvalChain(1500000,rules),['manager']);assert.throws(()=>validateRules({managerLimit:'50',procurementLimit:'10'}));});
test('money uses integer paise and positive quantity',()=>{assert.deepEqual(purchaseAmount(3,'10.25'),{unitPricePaise:1025,amountPaise:3075});assert.throws(()=>purchaseAmount(0,'10'));assert.throws(()=>purchaseAmount(1,'0'));});
test('month is fixed using India timezone',()=>assert.deepEqual(budgetPeriod(new Date('2026-12-31T19:00:00Z')),{year:2027,month:0}));
test('intermediate approvals reserve nothing',()=>assert.deepEqual(decision(request,manager,'approve','',month),{status:'pending',approvalIndex:1,reserve:0}));
test('final approval reserves once, insufficient funds rejected',()=>{const final={...request,approvalIndex:1};assert.equal(decision(final,procurement,'approve','',month).reserve,2000000);assert.throws(()=>decision(final,procurement,'approve','',{...month,allocatedPaise:2000000}),/Insufficient/);assert.throws(()=>decision({...final,status:'approved'},procurement,'approve','',month));});
test('wrong role and self approval blocked',()=>{assert.throws(()=>decision(request,procurement,'approve','',month));assert.throws(()=>decision(request,employee,'approve','',month));});
test('rejection needs reason and reserves nothing',()=>{assert.throws(()=>decision(request,manager,'reject','',month));assert.equal(decision(request,manager,'reject','Not required',month).reserve,0);});
test('administrator final approval reserves funds after manager and officer',()=>{
  const admin={_id:'admin',role:'admin'};
  const high={...request,amountPaise:12000000,approvalRoles:['manager','procurement','admin']};
  const funded={allocatedPaise:20000000,actualPaise:2000000,committedPaise:3000000};
  const first=decision(high,manager,'approve','',funded);
  const second=decision({...high,...first},procurement,'approve','',funded);
  assert.deepEqual(second,{status:'pending',approvalIndex:2,reserve:0});
  assert.deepEqual(decision({...high,...second},admin,'approve','',funded),{status:'approved',approvalIndex:3,reserve:12000000});
  assert.throws(()=>decision({...high,...second},admin,'approve','',{...funded,allocatedPaise:10000000}),/Insufficient monthly budget.*shortfall/);
});
test('final approval handles missing month without a server crash',()=>{
  assert.throws(()=>decision({...request,approvalIndex:1},procurement,'approve','',undefined),/Budget month is missing/);
});
test('final approval accepts exact remaining budget',()=>{
  assert.equal(decision({...request,approvalIndex:1},procurement,'approve','',{allocatedPaise:3500000,committedPaise:1000000,actualPaise:500000}).reserve,2000000);
});
