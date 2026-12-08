import { HttpError } from './HttpError.js';
import { toPaise } from './budgetMath.js';
export const defaultRules = { managerLimitPaise: 1000000, procurementLimitPaise: 10000000 };
export function validateRules(body) {
  const managerLimitPaise = toPaise(body.managerLimit);
  const procurementLimitPaise = toPaise(body.procurementLimit);
  if (managerLimitPaise >= procurementLimitPaise) throw new HttpError(400, 'Procurement limit must be greater than manager limit');
  return { managerLimitPaise, procurementLimitPaise };
}
export function approvalChain(amount, rules = defaultRules) {
  const roles = ['manager'];
  if (amount > rules.managerLimitPaise) roles.push('procurement');
  if (amount > rules.procurementLimitPaise) roles.push('admin');
  return roles;
}
export function purchaseAmount(quantity, price) {
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > 100000) throw new HttpError(400, 'Enter a quantity from 1 to 100000');
  const unitPricePaise = toPaise(price);
  const amountPaise = quantity * unitPricePaise;
  if (!unitPricePaise || !Number.isSafeInteger(amountPaise) || amountPaise > 999999999999) throw new HttpError(400, 'Enter a valid positive purchase amount');
  return { unitPricePaise, amountPaise };
}
export function budgetPeriod(now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-GB', {timeZone:'Asia/Kolkata',year:'numeric',month:'numeric'}).formatToParts(now);
  return {year:Number(parts.find(p=>p.type==='year').value),month:Number(parts.find(p=>p.type==='month').value)-1};
}
export function approvalBudget(request, month) {
  if (!month) return null;
  const allocatedPaise = month.allocatedPaise ?? 0;
  const committedPaise = month.committedPaise ?? 0;
  const actualPaise = month.actualPaise ?? 0;
  const availablePaise = allocatedPaise - committedPaise - actualPaise;
  return {allocatedPaise, committedPaise, actualPaise, availablePaise,
    shortfallPaise: Math.max(0, request.amountPaise - availablePaise)};
}
const inr = paise => new Intl.NumberFormat('en-IN', {style:'currency', currency:'INR'}).format(paise/100);
export function decision(request, user, action, note, month) {
  if (request.status !== 'pending') throw new HttpError(409, 'Request already decided');
  if (String(request.requesterId) === String(user._id)) throw new HttpError(403, 'You cannot approve or reject your own request');
  if (request.approvalRoles?.[request.approvalIndex] !== user.role) throw new HttpError(403, 'This request is not assigned to your approval role');
  if (!['approve','reject'].includes(action)) throw new HttpError(400, 'Invalid decision');
  if (action === 'reject' && !note) throw new HttpError(400, 'Enter a rejection reason');
  if (action === 'reject') return { status:'rejected', approvalIndex:request.approvalIndex, reserve:0 };
  const approvalIndex = request.approvalIndex + 1;
  if (approvalIndex < request.approvalRoles.length) return {status:'pending',approvalIndex,reserve:0};
  const budget = approvalBudget(request, month);
  if (!budget) throw new HttpError(409, 'Budget month is missing. Ask an administrator to update the allocation.');
  if (budget.shortfallPaise > 0) throw new HttpError(409, `Insufficient monthly budget. Required ${inr(request.amountPaise)}, available ${inr(budget.availablePaise)}, shortfall ${inr(budget.shortfallPaise)}. Update the allocation and retry.`);
  return {status:'approved',approvalIndex,reserve:request.amountPaise};
}
