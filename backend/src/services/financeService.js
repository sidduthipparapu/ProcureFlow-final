import { budgetRequests } from '../utils/recordLists.js';
import mongoose from 'mongoose';
import { requesterNames } from './requesterNames.js';
import Budget from '../models/Budget.js';
import { HttpError } from '../utils/HttpError.js';
import { validId } from '../utils/sourcingRules.js';
import { invoiceFields,paymentFields,parsePeriod,reportFor } from '../utils/financeRules.js';
function view(b,r){return {_id:r._id,title:r.title,departmentName:b.departmentId?.name||'Department',year:b.year,month:r.month,order:r.order,invoice:r.invoice||null};}
export async function listInvoices(org){const budgets=await Budget.find({organizationId:org,'requests.order.status':'delivered'}).select('departmentId year requests').populate('departmentId','name');return budgets.flatMap(b=>budgetRequests(b).filter(r=>r.order?.status==='delivered').map(r=>view(b,r)));}
async function load(org,id){if(!validId(id))throw new HttpError(400,'Invalid request ID');const b=await Budget.findOne({organizationId:org,'requests._id':id}).populate('departmentId','name');const r=b?.requests?.id(id);if(!r)throw new HttpError(404,'Request not found');return {b,r};}
async function save(b){try{await b.save();}catch(e){if(e instanceof mongoose.Error.VersionError)throw new HttpError(409,'Record changed. Refresh and retry.');throw e;}}
function event(r,user,action,note){r.history.push({action,actorName:user.name,actorRole:user.role,note,at:new Date()});}
export async function recordInvoice(org,user,id,body){const {b,r}=await load(org,id),month=b.months?.[r.month],result=invoiceFields(r,body,month);r.invoice={...result.invoice,recordedBy:user.name};month.committedPaise=result.committedPaise;month.actualPaise=result.actualPaise;event(r,user,'invoice recorded','Supplier invoice recorded');await save(b);return view(b,r);}
export async function markPaid(org,user,id,body){const {b,r}=await load(org,id);const payment=paymentFields(r,body);Object.assign(r.invoice,payment);event(r,user,'payment recorded','Invoice marked paid');await save(b);return view(b,r);}
export async function analytics(org,user,query){const period=parsePeriod(query),filter={organizationId:org};if(period.mode!=='all')filter.year=period.year;if(user.role==='manager'){if(!user.departmentId)return reportFor([],period);filter.departmentId=user.departmentId;}if(query.departmentId){if(!validId(query.departmentId))throw new HttpError(400,'Invalid department');if(user.role==='manager'&&String(user.departmentId)!==query.departmentId)throw new HttpError(403,'Access denied');filter.departmentId=query.departmentId;}const budgets=await Budget.find(filter).populate('departmentId','name').lean();return reportFor(budgets,period,await requesterNames(org,budgets.flatMap(budgetRequests)));}
