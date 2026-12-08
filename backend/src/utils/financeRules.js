import { budgetRequests, recordList } from './recordLists.js';
import { currentRequesterName } from './profileRules.js';
import { HttpError } from './HttpError.js';
import { field } from './sourcingRules.js';
import { summarize } from './budgetMath.js';
export function invoiceFields(r,body,month,now=new Date()){
  if(r.status!=='approved'||r.order?.status!=='delivered')throw new HttpError(409,'Record delivery before creating an invoice');
  if(r.invoice)throw new HttpError(409,'An invoice already exists for this order');
  const number=field(body.number,'invoice number',80), issuedOn=body.issuedOn;
  if(typeof issuedOn!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(issuedOn)||!Number.isFinite(Date.parse(issuedOn))||new Date(issuedOn).toISOString().slice(0,10)!==issuedOn)throw new HttpError(400,'Enter a valid invoice date');
  const today=new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Kolkata',year:'numeric',month:'2-digit',day:'2-digit'}).format(now);
  if(issuedOn>today)throw new HttpError(400,'Invoice date cannot be in the future');
  const amountPaise=r.order.amountPaise;
  if(!Number.isSafeInteger(amountPaise)||amountPaise<=0||!month||!Number.isSafeInteger(month.committedPaise)||month.committedPaise<amountPaise||!Number.isSafeInteger(month.actualPaise)||month.actualPaise<0)throw new HttpError(409,'Budget reservation is inconsistent. Contact your administrator.');
  return {invoice:{number,issuedOn,amountPaise,status:'unpaid',recordedAt:now},committedPaise:month.committedPaise-amountPaise,actualPaise:month.actualPaise+amountPaise};
}
export function paymentFields(r,body,now=new Date()){
  if(!r.invoice||r.invoice.status!=='unpaid')throw new HttpError(409,'Only unpaid invoices can be marked paid');
  return {status:'paid',paidAt:now,paymentReference:field(body.paymentReference,'payment reference',120)};
}
export function parsePeriod(q){
  const mode=q.mode||'year';if(!['month','year','all'].includes(mode))throw new HttpError(400,'Invalid reporting period');
  if(mode==='all')return {mode};const year=Number(q.year),month=Number(q.month);
  if(!Number.isInteger(year)||year<2000||year>2100)throw new HttpError(400,'Invalid reporting year');
  if(mode==='month'&&(!Number.isInteger(month)||month<0||month>11))throw new HttpError(400,'Invalid reporting month');
  return {mode,year,month};
}
export function reportFor(budgets,period,names=new Map()){
  const departments=new Map(),vendors=new Map(),trend=new Map(),rows=[];
  let allocated=0,committed=0,actual=0,pending=0,approved=0,rejected=0,ordered=0,delivered=0,onTime=0,savings=0,unpaid=0,paid=0,approvalMs=0,approvalCount=0;
  for(const b of budgets){
    if(period.mode!=='all'&&b.year!==period.year)continue;
    const depId=String(b.departmentId?._id||b.departmentId),name=b.departmentId?.name||'Department';
    const d=departments.get(depId)||{name,allocatedPaise:0,committedPaise:0,actualPaise:0};
    const m=b.months||[], idxs=period.mode==='month'?[period.month]:Array.from({length:12},(_,i)=>i);
    const allocation=period.mode==='month'?(m[period.month]?.allocatedPaise||0):b.annualAmountPaise||0;
    allocated+=allocation;d.allocatedPaise+=allocation;
    for(const i of idxs){const x=m[i]||{},c=x.committedPaise||0,a=x.actualPaise||0;committed+=c;actual+=a;d.committedPaise+=c;d.actualPaise+=a;const key=`${b.year}-${String(i+1).padStart(2,'0')}`,t=trend.get(key)||{period:key,allocatedPaise:0,committedPaise:0,actualPaise:0};t.allocatedPaise+=x.allocatedPaise||0;t.committedPaise+=c;t.actualPaise+=a;trend.set(key,t);}
    departments.set(depId,d);
    for(const r of budgetRequests(b)){if(!idxs.includes(r.month))continue;
      if(r.status==='pending')pending++;if(r.status==='approved'){approved++;const last=[...recordList(r.history)].reverse().find(e=>e.action==='approved');const delta=Date.parse(last?.at)-Date.parse(r.submittedAt);if(Number.isFinite(delta)&&delta>=0){approvalMs+=delta;approvalCount++;}}if(r.status==='rejected')rejected++;
      const o=r.order,inv=r.invoice;
      if(o){ordered++;savings+=r.amountPaise-o.amountPaise;const id=String(o.vendorId),v=vendors.get(id)||{name:o.vendorName,orders:0,delivered:0,onTime:0,orderValuePaise:0};v.orders++;v.orderValuePaise+=o.amountPaise;if(o.status==='delivered'){delivered++;v.delivered++;if(o.deliveredAt&&o.expectedDelivery&&new Date(o.deliveredAt)<=new Date(o.expectedDelivery)){onTime++;v.onTime++;}}vendors.set(id,v);}
      if(inv){if(inv.status==='paid')paid+=inv.amountPaise;else unpaid+=inv.amountPaise;}
      rows.push({id:String(r._id),title:r.title,requesterName:currentRequesterName(r,names),department:name,year:b.year,month:r.month,status:r.status,estimatePaise:r.amountPaise,orderPaise:o?.amountPaise||0,vendor:o?.vendorName||'',invoiceNumber:inv?.number||'',invoicePaise:inv?.amountPaise||0,paymentStatus:inv?.status||'',orderStatus:o?.status||''});
    }
  }
  return {period,budget:summarize(allocated,committed,actual),metrics:{pending,approved,rejected,ordered,delivered,onTime,savingsPaise:savings,paidPaise:paid,unpaidPaise:unpaid,approvalRate:approved+rejected?approved/(approved+rejected)*100:null,onTimeRate:delivered?onTime/delivered*100:null,averageApprovalHours:approvalCount?approvalMs/approvalCount/3600000:null},departments:[...departments.values()].map(d=>({name:d.name,...summarize(d.allocatedPaise,d.committedPaise,d.actualPaise)})),vendors:[...vendors.values()].sort((a,b)=>b.orderValuePaise-a.orderValuePaise),trend:[...trend.values()].sort((a,b)=>a.period.localeCompare(b.period)),rows};
}
