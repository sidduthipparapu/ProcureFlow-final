import test from 'node:test';
import assert from 'node:assert/strict';
import { profileFields,passwordFields,currentRequesterName,MAX_AVATAR_BYTES } from '../src/utils/profileRules.js';
import { reportFor } from '../src/utils/financeRules.js';
test('profile only accepts trimmed name and image; email and role cannot change',()=>{
 assert.deepEqual(profileFields({name:' RH '}),{name:'RH'});
 for(const body of [{email:'changed@example.com'},{role:'admin'},{organizationId:'different'},{name:' '},{name:'x\n'},{name:'a'.repeat(101)},{}])assert.throws(()=>profileFields(body));
});
test('avatar accepts bounded JPEG data and explicit removal, rejects SVG or invalid data',()=>{
 const data='data:image/jpeg;base64,'+Buffer.from([255,216,255,224,0,2,255,217]).toString('base64');
 assert.equal(profileFields({avatar:data}).avatar,data);assert.deepEqual(profileFields({avatar:''}),{avatar:''});
 assert.throws(()=>profileFields({avatar:'data:image/svg+xml;base64,PHN2Zz4='}));assert.throws(()=>profileFields({avatar:'data:image/jpeg;base64,SGVsbG8='}));assert.throws(()=>profileFields({avatar:'data:image/jpeg;base64,'+Buffer.alloc(MAX_AVATAR_BYTES+1).toString('base64')}));
});
test('password validation checks current, confirmation, difference and bcrypt byte limits',()=>{
 assert.deepEqual(passwordFields({currentPassword:'oldpass1',newPassword:'newpass2',confirmPassword:'newpass2'}),{currentPassword:'oldpass1',newPassword:'newpass2'});
 for(const body of [{currentPassword:'',newPassword:'newpass2',confirmPassword:'newpass2'},{currentPassword:'oldpass1',newPassword:'newpass2',confirmPassword:'wrong'},{currentPassword:'oldpass1',newPassword:'oldpass1',confirmPassword:'oldpass1'},{currentPassword:'oldpass1',newPassword:'a'.repeat(73),confirmPassword:'a'.repeat(73)}])assert.throws(()=>passwordFields(body));
});
test('current requester name wins over snapshot and historical values remain unchanged',()=>{
 const request={_id:'r1',requesterId:'u1',requesterName:'Rahul',history:[{actorName:'Rahul'}],title:'Laptop',month:0,status:'pending',amountPaise:5000};
 const names=new Map([['u1','RH']]);assert.equal(currentRequesterName(request,names),'RH');assert.equal(currentRequesterName(request,new Map()),'Rahul');
 const report=reportFor([{departmentId:{_id:'d1',name:'IT'},year:2026,annualAmountPaise:0,months:[],requests:[request]}],{mode:'year',year:2026},names);
 assert.equal(report.rows[0].requesterName,'RH');assert.equal(request.requesterName,'Rahul');assert.equal(request.history[0].actorName,'Rahul');
});
