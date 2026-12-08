import mongoose from 'mongoose';
import Budget from '../models/Budget.js';
import RetailPurchaseOrder from '../models/RetailPurchaseOrder.js';
import StockAdjustment from '../models/StockAdjustment.js';
import StockTransfer from '../models/StockTransfer.js';
import WastageRecord from '../models/WastageRecord.js';
import RetailAuditEvent from '../models/RetailAuditEvent.js';
import NotificationRead from '../models/NotificationRead.js';
import AuditEvent from '../models/AuditEvent.js';
import { historyRows, notificationsFor, retailNotificationsFor, retailInventoryNotificationsFor, newest } from '../utils/activityRules.js';
import { HttpError } from '../utils/HttpError.js';
async function visibleBudgets(org,user,businessType='it'){if(businessType!=='it')return [];const q={organizationId:org};if(user.role==='manager'){if(!user.departmentId)return [];q.departmentId=user.departmentId;}if(user.role==='employee')q['requests.requesterId']=user._id;return Budget.find(q).select('departmentId year months requests updatedAt').populate('departmentId','name').lean();}
async function visibleRetailOrders(org,user){
  if(mongoose.connection.readyState!==1&&RetailPurchaseOrder.find===mongoose.Model.find)return [];
  const q={organizationId:org};
  if(!['admin','procurement'].includes(user.role))q.storeId={$in:Array.isArray(user.storeIds)?user.storeIds:[]};
  return RetailPurchaseOrder.find(q).select('poNumber storeId storeCode vendorName status approvalRequiredRole expectedDeliveryDate createdBy submittedBy submittedAt createdAt updatedAt history').sort({updatedAt:-1}).limit(100).lean();
}
async function visibleRetailInventoryItems(org, user) {
  if (mongoose.connection.readyState !== 1) return { adjustments: [], transfers: [], wastage: [] };
  const isOrgWide = ['admin', 'procurement'].includes(user.role);
  const storeIds = Array.isArray(user.storeIds) ? user.storeIds : [];
  const storeQ = isOrgWide ? { organizationId: org } : { organizationId: org, storeId: { $in: storeIds } };
  const trfQ = isOrgWide
    ? { organizationId: org }
    : { organizationId: org, $or: [{ sourceStoreId: { $in: storeIds } }, { destinationStoreId: { $in: storeIds } }] };
  const [adjustments, transfers, wastage] = await Promise.all([
    StockAdjustment.find({ ...storeQ, status: { $in: ['pending_approval', 'stale_conflict'] } }).sort({ createdAt: -1 }).limit(50).lean(),
    StockTransfer.find({ ...trfQ, status: { $in: ['pending_approval', 'in_transit'] } }).sort({ updatedAt: -1 }).limit(50).lean(),
    WastageRecord.find({ ...storeQ, status: 'pending_approval' }).sort({ createdAt: -1 }).limit(50).lean(),
  ]);
  return { adjustments, transfers, wastage };
}
export async function notifications(org,user,businessType='it'){
  let items;
  if (businessType === 'retail') {
    const [orders, inv] = await Promise.all([visibleRetailOrders(org, user), visibleRetailInventoryItems(org, user)]);
    items = [...retailNotificationsFor(orders, user), ...retailInventoryNotificationsFor(inv, user)]
      .sort((a, b) => (a.kind === 'action' ? 0 : 1) - (b.kind === 'action' ? 0 : 1) || newest(a, b))
      .slice(0, 100);
  } else {
    items = notificationsFor(await visibleBudgets(org, user, businessType), user);
  }
  const marks=await NotificationRead.find({organizationId:org,userId:user._id,eventId:{$in:items.map(i=>i.id)}}).select('eventId').lean();const read=new Set(marks.map(m=>m.eventId));return items.map(i=>({...i,read:read.has(i.id)}));
}
export async function markRead(org,user,body,businessType='it'){const items=await notifications(org,user,businessType);const ids=body.all===true?items.map(i=>i.id):body.ids;if(!Array.isArray(ids)||ids.length>100||ids.some(x=>typeof x!=='string'))throw new HttpError(400,'Invalid notification selection');const allowed=new Set(items.map(i=>i.id));if(ids.some(i=>!allowed.has(i)))throw new HttpError(404,'Notification no longer available. Refresh and retry.');const unique=[...new Set(ids)];if(unique.length)try{await NotificationRead.bulkWrite(unique.map(eventId=>({updateOne:{filter:{organizationId:org,userId:user._id,eventId},update:{$setOnInsert:{organizationId:org,userId:user._id,eventId}},upsert:true}})),{ordered:false});}catch(e){if(e.code!==11000||e.writeErrors?.some(x=>x.code!==11000))throw e;}return notifications(org,user,businessType);}
export async function audit(org,user,businessType='it'){
  const retailAuditPromise = businessType === 'retail' && mongoose.connection.readyState === 1
    ? RetailAuditEvent.find({ organizationId: org }).sort({ at: -1 }).limit(250).lean()
    : Promise.resolve([]);
  const [budgets, events, retailEvents] = await Promise.all([
    visibleBudgets(org, user, businessType),
    AuditEvent.find({ organizationId: org }).sort({ at: -1 }).limit(500).lean(),
    retailAuditPromise,
  ]);
  const mappedRetail = retailEvents.map(r => ({
    id: `retail-audit:${r._id}`,
    title: r.action,
    action: r.action,
    actor: r.actorName,
    role: r.actorRole,
    detail: r.summary,
    at: r.at,
    department: 'Inventory',
    note: '',
  }));
  return [...historyRows(budgets, user), ...events.map(e => ({ id: `admin:${e._id}`, title: e.action, action: e.action, actor: e.actor, role: e.role, detail: e.detail, at: e.at, department: 'Workspace', note: '' })), ...mappedRetail].sort(newest).slice(0, 500);
}
// Administrative mutations and their separate audit inserts are not transactional on standalone MongoDB.
// Never log request bodies, credentials or tokens. Procurement timeline events are atomic with the request itself.
export async function recordAdminEvent(req,action,detail){try{await AuditEvent.create({organizationId:req.organizationId,actor:req.user.name,role:req.user.role,action,detail:String(detail||'').slice(0,200)});}catch(e){console.error('Administrative audit insert failed',e.code||e.name);}}
