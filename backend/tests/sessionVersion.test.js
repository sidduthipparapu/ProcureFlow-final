import test from 'node:test';
import assert from 'node:assert/strict';
import jwt from 'jsonwebtoken';
import User from '../src/models/User.js';
process.env.MONGODB_URI='mongodb://127.0.0.1:27017/test';
process.env.JWT_SECRET='test-secret-only-01234567890123456789012345';
const {requireAuth}=await import('../src/middleware/authMiddleware.js');
const id='000000000000000000000001';
const token=claims=>jwt.sign(claims,process.env.JWT_SECRET,{subject:id,algorithm:'HS256',expiresIn:'1h'});
const check=async cookie=>{const req={cookies:{procureflow_session:cookie}};let error;await requireAuth(req,{},err=>{error=err;});return {req,error};};
test('legacy and current sessions work before password change; stale sessions are rejected afterwards',async t=>{
 let version=0;t.mock.method(User,'findById',async key=>{assert.equal(key,id);return {_id:id,organizationId:'org',active:true,sessionVersion:version};});
 const legacy=token({}),initial=token({sv:0});assert.equal((await check(legacy)).error,undefined);assert.equal((await check(initial)).error,undefined);
 version=1;assert.equal((await check(legacy)).error.status,401);assert.equal((await check(initial)).error.status,401);assert.equal((await check(token({sv:1}))).req.organizationId,'org');
});
