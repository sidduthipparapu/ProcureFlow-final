import test from 'node:test';
import assert from 'node:assert/strict';
import jwt from 'jsonwebtoken';
import Budget from '../src/models/Budget.js';
import User from '../src/models/User.js';
process.env.MONGODB_URI ||= 'mongodb://127.0.0.1:27017/procureflow_test';
process.env.JWT_SECRET ||= 'test-only-secret-not-for-production-use';
const {env}=await import('../src/config/env.js');
const {default:app}=await import('../src/app.js');
const org='000000000000000000000001',id='000000000000000000000002',department='000000000000000000000003';
const user={_id:id,organizationId:org,role:'admin',active:true,sessionVersion:0};
const budget={year:2026,departmentId:{_id:department,name:'IT'},annualAmountPaise:100000,months:[]};
function query(rows){return {populate(){return this},lean:async()=>rows};}
test('real Express analytics endpoint returns HTTP 200 for old budgets with no requests',async t=>{
 t.mock.method(User,'findById',async()=>user);
 t.mock.method(Budget,'find',filter=>{assert.equal(filter.organizationId,org);return query([budget]);});
 const server=app.listen(0,'127.0.0.1');
 await new Promise((resolve,reject)=>{server.once('listening',resolve);server.once('error',reject)});
 t.after(()=>new Promise(resolve=>server.close(resolve)));
 const url=`http://127.0.0.1:${server.address().port}/api/analytics?mode=year&year=2026`;
 const token=jwt.sign({sv:0},env.JWT_SECRET,{subject:id,algorithm:'HS256'});
 const headers={Cookie:`procureflow_session=${token}`};
 const response=await fetch(url,{headers});assert.equal(response.status,200);const data=await response.json();assert.equal(data.budget.allocatedPaise,100000);assert.deepEqual(data.rows,[]);assert.equal(data.trend.length,12);
 user.role='employee';assert.equal((await fetch(url,{headers})).status,403);user.role='admin';
 assert.equal((await fetch(url)).status,401);
});
