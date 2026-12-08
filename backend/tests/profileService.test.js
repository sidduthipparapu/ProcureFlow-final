import test from 'node:test';
import assert from 'node:assert/strict';
import bcrypt from 'bcryptjs';
import User from '../src/models/User.js';
import Organization from '../src/models/Organization.js';
import {updateProfile,changePassword} from '../src/services/profileService.js';
import {requesterNames} from '../src/services/requesterNames.js';
const user={_id:'000000000000000000000001',organizationId:'000000000000000000000002',email:'rahul@example.com',name:'Rahul',role:'employee',active:true};
test('profile updates only the authenticated user and returns fresh public session',async t=>{
 t.mock.method(User,'findOneAndUpdate',async (filter,update,options)=>{assert.deepEqual(filter,{_id:user._id,organizationId:user.organizationId,active:true});assert.deepEqual(update,{$set:{name:'RH'}});assert.equal(options.runValidators,true);return {...user,name:'RH',passwordHash:'secret',sessionVersion:4};});
 t.mock.method(Organization,'findById',async id=>{assert.equal(id,user.organizationId);return {_id:id,name:'Workspace'};});
 const result=await updateProfile(user,{name:'RH'});assert.equal(result.session.user.name,'RH');assert.equal(result.session.user.email,user.email);assert.equal(result.session.user.passwordHash,undefined);assert.equal(result.session.sessionVersion,undefined);assert.equal(result.nameChanged,true);
 await assert.rejects(updateProfile(user,{name:'RH',email:'evil@example.com'}),/Only name/);
});
test('password checks current hash, rehashes, uses compare-and-set, revokes sessions',async t=>{
 const old=await bcrypt.hash('oldpass1',4);let writes=0;
 t.mock.method(User,'findOne',filter=>{assert.equal(filter._id,user._id);assert.equal(filter.organizationId,user.organizationId);return {select:async()=>({...user,passwordHash:old})};});
 t.mock.method(User,'updateOne',async(filter,update)=>{writes++;assert.equal(filter.passwordHash,old);assert.deepEqual(update.$inc,{sessionVersion:1});assert.equal(await bcrypt.compare('newpass2',update.$set.passwordHash),true);assert.notEqual(update.$set.passwordHash,'newpass2');return {modifiedCount:1};});
 await assert.rejects(changePassword(user,{currentPassword:'incorrect',newPassword:'newpass2',confirmPassword:'newpass2'}),/incorrect/);assert.equal(writes,0);
 await changePassword(user,{currentPassword:'oldpass1',newPassword:'newpass2',confirmPassword:'newpass2'});assert.equal(writes,1);
});
test('name resolution is organization-scoped and deduplicates requester IDs',async t=>{
 t.mock.method(User,'find',filter=>{assert.deepEqual(filter,{organizationId:user.organizationId,_id:{$in:[user._id]}});return {select:()=>({lean:async()=>[{_id:user._id,name:'RH'}]})};});
 const names=await requesterNames(user.organizationId,[{requesterId:user._id},{requesterId:user._id},{requesterId:'invalid'}]);assert.equal(names.get(user._id),'RH');
});
