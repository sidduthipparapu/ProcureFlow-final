import { HttpError } from './HttpError.js';
import { purchaseAmount } from './purchaseRules.js';
export const validId=id=>typeof id==='string'&&/^[a-f\d]{24}$/i.test(id);
export function field(value,label,max,required=true){
  if(value===undefined&&!required)return '';
  if(typeof value!=='string'||value.trim().length>max||(required&&!value.trim()))throw new HttpError(400,`Enter a valid ${label} (max ${max} characters)`);
  return value.trim();
}
export function vendorFields(body){
  const name=field(body.name,'vendor name',100),email=field(body.email,'email',150,false);
  if(email&&!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))throw new HttpError(400,'Enter a valid vendor email');
  return {name,nameKey:name.toLowerCase(),category:field(body.category,'category',80),email,phone:field(body.phone,'phone',30,false)};
}
export function assertOpen(request){
  if(request.status!=='approved')throw new HttpError(409,'Only fully approved requests can be sourced');
  if(request.order)throw new HttpError(409,'A purchase order already exists for this request');
}
export function quotationFields(request,body){
  assertOpen(request);
  const deliveryDays=body.deliveryDays,warrantyMonths=body.warrantyMonths;
  if(!Number.isInteger(deliveryDays)||deliveryDays<1||deliveryDays>365)throw new HttpError(400,'Delivery must be 1–365 days');
  if(!Number.isInteger(warrantyMonths)||warrantyMonths<0||warrantyMonths>120)throw new HttpError(400,'Warranty must be 0–120 months');
  return {...purchaseAmount(request.quantity,body.unitPrice),deliveryDays,warrantyMonths,note:field(body.note,'note',500,false)};
}
export function orderReservation(request,quote,month){
  assertOpen(request);
  if(!quote||!Number.isSafeInteger(quote.amountPaise)||quote.amountPaise<=0)throw new HttpError(400,'Select a valid quotation');
  if(quote.amountPaise>request.amountPaise)throw new HttpError(409,'Quotation exceeds the approved amount. A new purchase request is required for a higher amount.');
  if(!month||!Number.isSafeInteger(month.committedPaise)||month.committedPaise<request.amountPaise)throw new HttpError(409,'Budget reservation is missing or inconsistent. Contact your administrator.');
  return month.committedPaise-request.amountPaise+quote.amountPaise;
}
export function assertDelivery(order){
  if(!order||order.status!=='ordered')throw new HttpError(409,'Only outstanding orders can be marked delivered');
}
