import { monthNames,money } from './budgetView.js';
import { rupees } from './financeView.js';
const text=v=>v??'';
const period=r=>`${monthNames[r.month]||''} ${r.year}`;
const id=r=>`PR-${String(r.id).slice(-8).toUpperCase()}`;
const col=(label,value,exportValue=value)=>({label,value,exportValue});
export const reportTypes={
 purchases:{label:'Purchase requests',description:'Requisition register with approval decisions and estimated costs.',columns:[col('Request',r=>r.title),col('Request ID',id),col('Requested by',r=>r.requesterName||''),col('Department',r=>r.department),col('Budget period',period),col('Approval',r=>r.status),col('Estimate (INR)',r=>money(r.estimatePaise),r=>rupees(r.estimatePaise))],status:r=>r.status,states:['pending','approved','rejected']},
 orders:{label:'Purchase orders',description:'Supplier orders, approved estimates and delivery status.',columns:[col('Order',r=>`PO-${String(r.id).slice(-8).toUpperCase()}`),col('Item',r=>r.title),col('Department',r=>r.department),col('Supplier',r=>r.vendor),col('Budget period',period),col('Delivery',r=>r.orderStatus),col('Order value (INR)',r=>money(r.orderPaise),r=>rupees(r.orderPaise))],status:r=>r.orderStatus,states:['ordered','delivered']},
 invoices:{label:'Invoice register',description:'Recorded invoices with payment status and outstanding values.',columns:[col('Invoice',r=>r.invoiceNumber),col('Item',r=>r.title),col('Department',r=>r.department),col('Supplier',r=>r.vendor),col('Budget period',period),col('Payment',r=>r.paymentStatus),col('Invoice value (INR)',r=>money(r.invoicePaise),r=>rupees(r.invoicePaise))],status:r=>r.paymentStatus,states:['unpaid','paid']},
 budgets:{label:'Department budgets',description:'Allocation, commitments, expenditure and available balance by department.',columns:[col('Department',r=>r.name),...['allocated','committed','actual','available'].map(k=>col(`${k[0].toUpperCase()+k.slice(1)} (INR)`,r=>money(r[`${k}Paise`]),r=>rupees(r[`${k}Paise`]))),col('Utilization (%)',r=>r.utilization==null?'—':r.utilization.toFixed(1),r=>r.utilization==null?'':Number(r.utilization.toFixed(2)))],states:[],status:()=>''}
};
export function reportRows(data,type,search='',status='all'){if(!data)return [];const config=reportTypes[type];let rows=type==='budgets'?data.departments||[]:data.rows||[];if(type==='orders')rows=rows.filter(r=>r.orderStatus);if(type==='invoices')rows=rows.filter(r=>r.invoiceNumber);const needle=search.trim().toLowerCase();return rows.filter(r=>(status==='all'||config.status(r)===status)&&(!needle||config.columns.some(c=>String(text(c.value(r))).toLowerCase().includes(needle))));}
export function exportRows(rows,type){const columns=reportTypes[type].columns;return {headers:columns.map(c=>c.label),rows:rows.map(r=>columns.map(c=>c.exportValue(r)))};}
