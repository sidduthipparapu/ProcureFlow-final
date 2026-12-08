import { budgetRequests } from '../utils/recordLists.js';
import mongoose from 'mongoose';
import { requesterNames } from './requesterNames.js';
import { currentRequesterName } from '../utils/profileRules.js';
import Budget from '../models/Budget.js';
import Organization from '../models/Organization.js';
import Department from '../models/Department.js';
import { HttpError } from '../utils/HttpError.js';
import { defaultRules, validateRules, approvalChain, purchaseAmount, budgetPeriod, decision, approvalBudget } from '../utils/purchaseRules.js';
const validId = id => typeof id === 'string' && /^[a-f\d]{24}$/i.test(id);
const text = (value,max) => typeof value === 'string' ? value.trim().slice(0,max+1) : '';
async function save(budget) {
  try { await budget.save(); }
  catch(e) { if (e instanceof mongoose.Error.VersionError) throw new HttpError(409,'Another user changed this budget or request. Refresh and retry.'); throw e; }
}
export async function rules(org) {
  const o = await Organization.findById(org);
  if (!o) throw new HttpError(404,'Workspace not found');
  return {managerLimitPaise:o.approvalRules?.managerLimitPaise ?? defaultRules.managerLimitPaise,procurementLimitPaise:o.approvalRules?.procurementLimitPaise ?? defaultRules.procurementLimitPaise};
}
export async function updateRules(org,body) {
  const value = validateRules(body);
  const o=await Organization.findByIdAndUpdate(org,{$set:{approvalRules:value}},{new:true});
  if(!o) throw new HttpError(404,'Workspace not found');
  return value;
}
function view(b,r,user,departmentName,names=new Map()) {
  const {quotations,order,invoice,...publicRequest}=r.toObject();
  return {...publicRequest, requesterName:currentRequesterName(r,names), orderStatus:order?.status || null, invoiceStatus:invoice?.status || null, ...(user.role!=='employee'&&r.status==='pending'?{budgetCheck:approvalBudget(r,b.months?.[r.month])}:{}), departmentName, departmentId:String(b.departmentId?._id||b.departmentId),year:b.year,nextRole:r.status==='pending'?r.approvalRoles?.[r.approvalIndex]:null,
    canDecide:r.status==='pending'&&r.approvalRoles?.[r.approvalIndex]===user.role&&String(r.requesterId)!==String(user._id)};
}
export async function listRequests(org,user) {
  const query={organizationId:org};
  if (user.role==='manager') {if(!user.departmentId)return [];query.departmentId=user.departmentId;}
  if(user.role==='employee') query['requests.requesterId']=user._id;
  const budgets=await Budget.find(query).select(user.role==='employee'?'departmentId year requests':'departmentId year requests months').populate('departmentId','name');
  const names=await requesterNames(org,budgets.flatMap(b=>budgetRequests(b).filter(r=>user.role!=='employee'||String(r.requesterId)===String(user._id))));
  const result=[];
  for(const b of budgets) for(const r of budgetRequests(b)) {
    if(user.role==='employee'&&String(r.requesterId)!==String(user._id))continue;
    result.push(view(b,r,user,b.departmentId?.name||'Department',names));
  }
  return result.sort((a,b)=>new Date(b.submittedAt)-new Date(a.submittedAt));
}
export async function createRequest(org,user,body) {
  if(!user.departmentId) throw new HttpError(400,'Ask your administrator to assign a department');
  const title=text(body.title,120),justification=text(body.justification,500);
  if(!title||title.length>120||!justification||justification.length>500)throw new HttpError(400,'Enter a title (120 characters) and justification (500 characters)');
  if(!['normal','high','urgent'].includes(body.priority))throw new HttpError(400,'Select a valid priority');
  const amount=purchaseAmount(body.quantity,body.unitPrice);
  const {year,month}=budgetPeriod();
  const dep=await Department.findOne({_id:user.departmentId,organizationId:org});
  if(!dep)throw new HttpError(400,'Department is unavailable');
  const b=await Budget.findOne({organizationId:org,departmentId:dep._id,year});
  if(!b)throw new HttpError(409,'Ask your administrator to set a budget for this year before submitting');
  const approvalRoles=approvalChain(amount.amountPaise,await rules(org));
  const at=new Date();
  b.requests.push({requesterId:user._id,requesterName:user.name,title,justification,quantity:body.quantity,...amount,month,priority:body.priority,approvalRoles,submittedAt:at,history:[{action:'submitted',actorName:user.name,actorRole:user.role,at}]});
  const r=b.requests[b.requests.length-1];
  await save(b);
  return view(b,r,user,dep.name);
}
export async function decideRequest(org,user,id,body) {
  if(!validId(id))throw new HttpError(400,'Invalid request ID');
  const query={organizationId:org,'requests._id':id};
  if(user.role==='manager'){if(!user.departmentId)throw new HttpError(403,'Department required');query.departmentId=user.departmentId;}
  const b=await Budget.findOne(query);
  if(!b)throw new HttpError(404,'Purchase request not found');
  const r=b.requests?.id(id);
  if(!r)throw new HttpError(404,'Purchase request not found');
  const note=text(body.note,500);
  if(note.length>500)throw new HttpError(400,'Note must be 500 characters or fewer');
  const result=decision(r,user,body.action,note,b.months?.[r.month]);
  r.status=result.status;r.approvalIndex=result.approvalIndex;
  if(result.reserve)b.months[r.month].committedPaise=(b.months[r.month].committedPaise ?? 0)+result.reserve;
  r.history.push({action:body.action==='reject'?'rejected':'approved',actorName:user.name,actorRole:user.role,note,at:new Date()});
  await save(b);
  const dep=await Department.findOne({_id:b.departmentId,organizationId:org});
  return view(b,r,user,dep?.name||'Department',await requesterNames(org,[r]));
}
