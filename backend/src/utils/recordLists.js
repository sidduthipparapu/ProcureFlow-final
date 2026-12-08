// Older MongoDB records may predate embedded request/history arrays. Lean queries
// return the stored shape without Mongoose defaults. Ignore empty array slots,
// while preserving every existing object and its original index where needed.
export function recordList(value) {
  return Array.isArray(value) ? value.filter(isRecord) : [];
}
export function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
export function budgetRequests(budget) {
  return recordList(budget?.requests);
}
