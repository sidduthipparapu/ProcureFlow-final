import { budgetRequests, isRecord, recordList } from './recordLists.js';
import { budgetPeriod } from './purchaseRules.js';
const labels={'submitted':'Request submitted','approved':'Approval recorded','rejected':'Request rejected','quotation added':'Quotation added','purchase order created':'Purchase order created','delivery received':'Delivery received','invoice recorded':'Invoice recorded','payment recorded':'Payment recorded'};
export function visibleRequest(r,user){return user.role!=='employee'||String(r.requesterId)===String(user._id);}
export function historyRows(budgets,user){const rows=[];for(const b of budgets){if(user.role==='manager'&&String(b.departmentId?._id||b.departmentId)!==String(user.departmentId))continue;for(const r of budgetRequests(b)){if(!visibleRequest(r,user))continue;for(const [i,h] of (Array.isArray(r.history)?r.history:[]).entries()){if(!isRecord(h)||!Number.isFinite(Date.parse(h.at)))continue;rows.push({id:`event:${r._id}:${i}`,requestId:String(r._id),title:labels[h.action]||h.action,action:h.action,actor:h.actorName,role:h.actorRole,detail:r.title,department:b.departmentId?.name||'Department',at:h.at,note:h.note||'',target:`/modules/requests?request=${r._id}`});}}}return rows.sort(newest);}
export const newest=(a,b)=>new Date(b.at)-new Date(a.at)||String(a.id).localeCompare(String(b.id));
export function notificationsFor(budgets,user,now=new Date()){
 const items=historyRows(budgets,user).filter(h=>h.action!=='submitted').map(h=>({id:h.id,title:h.title,detail:`${h.detail} · ${h.department}`,at:h.at,kind:'update',target:h.target}));
 const {year,month}=budgetPeriod(now);
 for(const b of budgets){const dep=String(b.departmentId?._id||b.departmentId);if(user.role==='manager'&&dep!==String(user.departmentId))continue;
  for(const r of budgetRequests(b)){if(!visibleRequest(r,user))continue;if(r.status==='pending'&&r.approvalRoles?.[r.approvalIndex]===user.role&&String(r.requesterId)!==String(user._id))items.push({id:`approval:${r._id}:${r.approvalIndex}`,title:'Approval required',detail:`${r.title} · ${b.departmentId?.name||'Department'}`,at:recordList(r.history).at(-1)?.at||r.submittedAt,kind:'action',target:`/modules/approvals?request=${r._id}`});
   if(['admin','procurement'].includes(user.role)&&r.order?.status==='ordered'&&r.order.expectedDelivery&&new Date(r.order.expectedDelivery)<now)items.push({id:`delivery:${r._id}`,title:'Delivery overdue',detail:`${r.title} · ${r.order.vendorName}`,at:r.order.expectedDelivery,kind:'warning',target:`/modules/orders?request=${r._id}`});
  }
  if(user.role!=='employee'&&b.year===year){const m=b.months?.[month];const used=(m?.committedPaise||0)+(m?.actualPaise||0);const rate=m?.allocatedPaise?used/m.allocatedPaise:0;if(rate>=.8){const level=rate>=1?100:rate>=.9?90:80;items.push({id:`budget:${b._id}:${month}:${level}`,title:level===100?'Monthly budget exhausted':'Monthly budget threshold reached',detail:`${b.departmentId?.name||'Department'} · ${Math.round(rate*100)}% utilized`,at:b.updatedAt||now,kind:'warning',target:`/modules/budgets?department=${dep}&year=${year}&month=${month}&period=monthly`});}}
 }
 return items.sort((a,b)=>(a.kind==='action'?0:1)-(b.kind==='action'?0:1)||newest(a,b)).slice(0,100);
}

export function retailNotificationsFor(orders, user, now = new Date()) {
  const items = [];
  const storeSet = new Set((user.storeIds || []).map(String));
  const isOrgWide = ['admin', 'procurement'].includes(user.role);

  for (const po of recordList(orders)) {
    if (!isOrgWide && !storeSet.has(String(po.storeId))) continue;

    if (
      po.status === 'pending_approval' &&
      String(po.createdBy) !== String(user._id) &&
      (!po.submittedBy || String(po.submittedBy) !== String(user._id)) &&
      (user.role === 'admin' || (user.role === 'manager' && po.approvalRequiredRole === 'manager'))
    ) {
      items.push({
        id: `retail-po-approval:${po._id}`,
        title: 'Retail PO approval required',
        detail: `${po.poNumber} · ${po.vendorName} · ${po.storeCode}`,
        at: po.submittedAt || po.createdAt || now,
        kind: 'action',
        target: `/modules/retail-orders?po=${po._id}`,
      });
    }

    if (
      isOrgWide &&
      ['ordered', 'partially_received'].includes(po.status) &&
      po.expectedDeliveryDate &&
      new Date(po.expectedDeliveryDate) < now
    ) {
      items.push({
        id: `retail-po-overdue:${po._id}`,
        title: 'Retail delivery overdue',
        detail: `${po.poNumber} · ${po.vendorName} · ${po.storeCode}`,
        at: po.expectedDeliveryDate,
        kind: 'warning',
        target: `/modules/retail-orders?po=${po._id}`,
      });
    }

    for (const [i, h] of recordList(po.history).entries()) {
      if (!['approved', 'rejected', 'goods received', 'cancelled'].includes(h.action)) continue;
      items.push({
        id: `retail-po-event:${po._id}:${i}`,
        title: `Retail PO ${h.action}`,
        detail: `${po.poNumber} · ${po.storeCode}${h.note ? ` · ${h.note}` : ''}`,
        at: h.at || po.updatedAt || now,
        kind: 'update',
        target: user.role === 'employee' ? '/modules/receiving' : `/modules/retail-orders?po=${po._id}`,
      });
    }
  }

  return items
    .sort((a, b) => (a.kind === 'action' ? 0 : 1) - (b.kind === 'action' ? 0 : 1) || newest(a, b))
    .slice(0, 100);
}

export function retailInventoryNotificationsFor({ adjustments = [], transfers = [], wastage = [] }, user, now = new Date()) {
  const items = [];
  const storeSet = new Set((user.storeIds || []).map(String));
  const isOrgWide = ['admin', 'procurement'].includes(user.role);

  for (const adj of recordList(adjustments)) {
    if (!isOrgWide && !storeSet.has(String(adj.storeId))) continue;
    if (user.role === 'admin' && adj.status === 'pending_approval' && String(adj.createdBy) !== String(user._id)) {
      items.push({
        id: `retail-adj-approval:${adj._id}`,
        title: 'Stock adjustment approval required',
        detail: `${adj.adjustmentNumber} · ${adj.storeCode} · ${adj.mode}`,
        at: adj.createdAt || now,
        kind: 'action',
        target: '/modules/inventory?tab=adjustments',
      });
    } else if (user.role === 'admin' && adj.status === 'stale_conflict') {
      items.push({
        id: `retail-adj-stale:${adj._id}`,
        title: 'Cycle count conflict detected',
        detail: `${adj.adjustmentNumber} · ${adj.storeCode}`,
        at: adj.updatedAt || now,
        kind: 'warning',
        target: '/modules/inventory?tab=adjustments',
      });
    }
  }

  for (const trf of recordList(transfers)) {
    const canSource = isOrgWide || storeSet.has(String(trf.sourceStoreId));
    const canDest = isOrgWide || storeSet.has(String(trf.destinationStoreId));
    if (!canSource && !canDest) continue;
    if (
      trf.status === 'pending_approval' &&
      ['admin', 'procurement', 'manager'].includes(user.role) &&
      canSource &&
      String(trf.requestedBy) !== String(user._id)
    ) {
      items.push({
        id: `retail-trf-approval:${trf._id}`,
        title: 'Inter-store transfer approval required',
        detail: `${trf.transferNumber} · ${trf.sourceStoreCode} → ${trf.destinationStoreCode}`,
        at: trf.createdAt || now,
        kind: 'action',
        target: '/modules/inventory?tab=transfers',
      });
    } else if (trf.status === 'in_transit' && canDest) {
      items.push({
        id: `retail-trf-transit:${trf._id}`,
        title: 'Incoming transfer in transit',
        detail: `${trf.transferNumber} · ${trf.sourceStoreCode} → ${trf.destinationStoreCode}`,
        at: trf.dispatchedAt || trf.updatedAt || now,
        kind: 'action',
        target: '/modules/inventory?tab=transfers',
      });
    }
  }

  for (const w of recordList(wastage)) {
    if (!isOrgWide && !storeSet.has(String(w.storeId))) continue;
    if (
      w.status === 'pending_approval' &&
      String(w.createdBy) !== String(user._id) &&
      (user.role === 'admin' || (user.role === 'manager' && w.createdByRole === 'employee'))
    ) {
      items.push({
        id: `retail-wst-approval:${w._id}`,
        title: 'Wastage write-off approval required',
        detail: `${w.wastageNumber} · ${w.storeCode} · ${w.reason}`,
        at: w.createdAt || now,
        kind: 'action',
        target: '/modules/inventory?tab=expiry',
      });
    }
  }

  return items;
}
