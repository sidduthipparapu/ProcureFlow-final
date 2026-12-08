import { budgetRequests } from '../utils/recordLists.js';
import mongoose from 'mongoose';
import { requesterNames } from './requesterNames.js';
import { currentRequesterName } from '../utils/profileRules.js';
import Budget from '../models/Budget.js';
import Vendor from '../models/Vendor.js';
import { HttpError } from '../utils/HttpError.js';
import { validId,field,vendorFields,assertOpen,quotationFields,orderReservation,assertDelivery } from '../utils/sourcingRules.js';
export const listVendors=org=>Vendor.find({organizationId:org}).sort('name');
export async function createVendor(org,body){
  try{return await Vendor.create({organizationId:org,...vendorFields(body)});}catch(e){if(e.code===11000)throw new HttpError(409,'Vendor name already exists');throw e;}
}
export async function updateVendor(org,id,body){
  if(!validId(id)||typeof body.active!=='boolean')throw new HttpError(400,'Invalid vendor status');
  const v=await Vendor.findOneAndUpdate({_id:id,organizationId:org},{$set:{active:body.active}},{new:true});
  if(!v)throw new HttpError(404,'Vendor not found');return v;
}
function view(b,r,names=new Map()){return {_id:r._id,title:r.title,requesterName:currentRequesterName(r,names),departmentName:b.departmentId?.name||'Department',quantity:r.quantity,amountPaise:r.amountPaise,year:b.year,month:r.month,quotations:r.quotations||[],order:r.order||null,submittedAt:r.submittedAt};}
export async function listSourcing(org){
  const budgets=await Budget.find({organizationId:org,'requests.status':'approved'}).select('departmentId year requests').populate('departmentId','name');
  const names=await requesterNames(org,budgets.flatMap(b=>budgetRequests(b).filter(r=>r.status==='approved')));
  return budgets.flatMap(b=>budgetRequests(b).filter(r=>r.status==='approved').map(r=>view(b,r,names))).sort((a,b)=>new Date(b.submittedAt)-new Date(a.submittedAt));
}
async function load(org,id){
  if(!validId(id))throw new HttpError(400,'Invalid request ID');
  const b=await Budget.findOne({organizationId:org,'requests._id':id});
  const r=b?.requests?.id(id);if(!r)throw new HttpError(404,'Request not found');return {b,r};
}
async function save(b){try{await b.save();}catch(e){if(e instanceof mongoose.Error.VersionError)throw new HttpError(409,'Request changed. Refresh and try again.');throw e;}}
async function activeVendor(org,id){if(!validId(String(id)))throw new HttpError(400,'Select a vendor');const v=await Vendor.findOne({_id:id,organizationId:org,active:true});if(!v)throw new HttpError(409,'Vendor is unavailable or inactive');return v;}
function event(r,user,action,note=''){r.history.push({action,actorName:user.name,actorRole:user.role,note,at:new Date()});}
export async function addQuotation(org,user,id,body){
  const {b,r}=await load(org,id);assertOpen(r);const v=await activeVendor(org,body.vendorId);
  if(r.quotations.length>=30)throw new HttpError(409,'Maximum 30 quotations per request');
  if(r.quotations.some(q=>String(q.vendorId)===String(v._id)))throw new HttpError(409,'A quotation from this vendor already exists');
  r.quotations.push({vendorId:v._id,vendorName:v.name,...quotationFields(r,body),createdAt:new Date()});
  event(r,user,'quotation added',v.name);await save(b);return view(b,r,await requesterNames(org,[r]));
}
export async function createOrder(org,user,id,body){
  const {b,r}=await load(org,id);assertOpen(r);
  if(!validId(body.quotationId))throw new HttpError(400,'Select a quotation');
  const quote=r.quotations.id(body.quotationId);if(!quote)throw new HttpError(404,'Quotation not found');
  const vendor=await activeVendor(org,quote.vendorId);
  const reason=field(body.selectionReason,'selection reason',500);
  const month=b.months?.[r.month];const committed=orderReservation(r,quote,month);
  const now=new Date();r.order={quotationId:quote._id,vendorId:vendor._id,vendorName:vendor.name,unitPricePaise:quote.unitPricePaise,amountPaise:quote.amountPaise,quantity:r.quantity,selectionReason:reason,expectedDelivery:new Date(now.getTime()+quote.deliveryDays*86400000),createdAt:now,status:'ordered'};
  month.committedPaise=committed;event(r,user,'purchase order created',vendor.name);await save(b);return view(b,r,await requesterNames(org,[r]));
}
export async function deliverOrder(org,user,id){
  const {b,r}=await load(org,id);assertDelivery(r.order);r.order.status='delivered';r.order.deliveredAt=new Date();event(r,user,'delivery received');await save(b);return view(b,r,await requesterNames(org,[r]));
}
