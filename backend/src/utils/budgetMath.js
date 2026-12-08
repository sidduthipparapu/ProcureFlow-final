import { HttpError } from './HttpError.js';
export function toPaise(value) {
  // Accept decimal rupee strings with at most two decimal places.
  if (!/^(0|[1-9]\d{0,9})(\.\d{1,2})?$/.test(String(value))) throw new HttpError(400, 'Enter a valid non-negative amount (up to 2 decimal places)');
  const [whole, fraction = ''] = String(value).split('.');
  return Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
}
export function summarize(allocatedPaise, committedPaise, actualPaise) {
  const used = committedPaise + actualPaise;
  return { allocatedPaise, committedPaise, actualPaise, availablePaise: allocatedPaise - used, utilization: allocatedPaise ? used / allocatedPaise * 100 : null };
}
export function summarizeBudget(budget) {
  const months = Array.from({length:12}, (_,i) => {
    const m = budget.months?.[i];
    return summarize(m?.allocatedPaise ?? 0, m?.committedPaise ?? 0, m?.actualPaise ?? 0);
  });
  const sum = key => months.reduce((total, m) => total + m[key], 0);
  return { months, annual: summarize(budget.annualAmountPaise ?? 0, sum('committedPaise'), sum('actualPaise')), unallocatedPaise: (budget.annualAmountPaise ?? 0) - sum('allocatedPaise') };
}
export function validateAllocation(annual, allocations, previous = []) {
  if (allocations.length !== 12) throw new HttpError(400, 'Provide all 12 monthly allocations');
  if (allocations.reduce((a,b) => a+b,0) > annual) throw new HttpError(400, 'Monthly allocations cannot exceed the annual budget');
  allocations.forEach((amount, i) => {
    const m = previous?.[i];
    if (m && amount < (m.committedPaise ?? 0) + (m.actualPaise ?? 0)) throw new HttpError(400, `Month ${i+1}: allocation cannot be lower than committed and actual expenditure`);
  });
}
