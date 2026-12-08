# Configurable business rules (MVP)

## Budget policy

Use calendar years/months in Asia/Kolkata for MVP; store amounts in integer paise. Admin defines annual allocation and monthly allocations for a department. Sum of monthly allocations must not exceed the annual ceiling. No automatic rollover unless later specified. A budget for a missing period is not unlimited.

- Reserve approved estimated amounts against both the selected month and its year; store original budget period on each request.
- When an order is created, adjust reservation to the approved order amount; require further review if it exceeds the approved amount or available budget.
- When actual expense is posted (invoice accepted in MVP), reduce outstanding commitment and add the actual expense; release unused reservation on order price adjustment. Payment status is separate, not a second expense.
- Available = allocated - outstanding commitments - actual expense. Utilization may show actual-only and combined utilization separately. Guard against zero allocations.
- Annual allocated amount is the annual ceiling, not annual ceiling plus monthly allocations. Yearly spending = sum of actual expenses for that year's budget periods. Overall allocation = sum of annual ceilings; overall spending = sum of actual expenses across years. Monthly sums use actual recorded months, not multiplication. Show unallocated annual funds separately.
- Warning threshold is fixed at 80%; critical is 90%; exhausted is 100%. At insufficient budget, block approval until authorized budget adjustment/review. No bypass in MVP.

## Approval policy

Example configurable organization thresholds: up to INR 10,000 manager; above INR 10,000 through INR 100,000 manager then procurement officer; above INR 100,000 manager then procurement officer then admin. Snapshot policy on submission. No self-approval. Every decision records actor, time and reason. Enforce required order, tenant and department restrictions. Rejected requests do not reserve funds; cancellation is outside MVP scope. Final approval reserves funds exactly once. Budget and embedded requests use optimistic concurrency within one document; separate multi-document transaction support is outside MVP scope.

## Data ownership

Organization ID always derived from authenticated account. Vendors, requests, quotations, orders, budgets and invoices must all belong to the same organization. Role cannot be assigned by public signup, except creating the first admin for a new workspace. Administrator provisioning is implemented; invitations are outside MVP scope.

## Supplier comparison

Compare recorded price, delivery estimate and warranty. Record the selection reason. Lowest price is not automatically best.

## Reporting and activity

Analytics summarizes the selected original budget period. Reports filter and export the purchase, order, invoice or department-budget register. Invoice/payment dates do not shift the original budget period. Notifications show actionable approvals, status updates, overdue deliveries and budget thresholds; marking read does not change business state. Audit history is admin-only and combines persisted procurement timelines with new administrative events.
