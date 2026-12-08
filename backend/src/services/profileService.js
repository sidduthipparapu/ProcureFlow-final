import bcrypt from 'bcryptjs';
import User from '../models/User.js';
import { HttpError } from '../utils/HttpError.js';
import { profileFields, passwordFields } from '../utils/profileRules.js';
import { session } from './authService.js';
export async function updateProfile(user,body) {
  const fields=profileFields(body);
  const updated=await User.findOneAndUpdate({_id:user._id,organizationId:user.organizationId,active:true},{$set:fields},{new:true,runValidators:true});
  if(!updated)throw new HttpError(401,'Please sign in');
  const {sessionVersion,...publicSession}=await session(updated);
  return {session:publicSession, nameChanged:fields.name!==undefined&&fields.name!==user.name, photoChanged:fields.avatar!==undefined&&fields.avatar!==(user.avatar||'')};
}
export async function changePassword(user,body) {
  const {currentPassword,newPassword}=passwordFields(body);
  const account=await User.findOne({_id:user._id,organizationId:user.organizationId,active:true}).select('+passwordHash');
  if(!account)throw new HttpError(401,'Please sign in');
  if(!await bcrypt.compare(currentPassword,account.passwordHash))throw new HttpError(400,'Current password is incorrect');
  const passwordHash=await bcrypt.hash(newPassword,12);
  const result=await User.updateOne({_id:account._id,organizationId:user.organizationId,active:true,passwordHash:account.passwordHash},{$set:{passwordHash},$inc:{sessionVersion:1}});
  if(!result.modifiedCount)throw new HttpError(409,'Password was changed elsewhere. Sign in again.');
}
