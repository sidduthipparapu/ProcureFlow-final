# Functional Requirements Document (MVP scope)

| ID | Requirement | Status |
|---|---|---|
| FR-01 | Register an organization and first administrator; sign in/out and verify session | Implemented in source; integration pending |
| FR-02 | Admin manages departments and organization members with roles | Implemented in source; integration pending |
| FR-03 | Admin allocates annual budget and monthly portions; show monthly/yearly/overall totals | Implemented in source; integration pending |
| FR-04 | Employees create and submit itemized purchase requests | Implemented in source; integration pending |
| FR-05 | Authorized approvers review requests and budget; approve/reject with reason | Implemented in source; integration pending |
| FR-06 | Procurement officer records and compares vendor quotations | Implemented in source; integration pending |
| FR-07 | Create purchase order from approved request and record delivery | Implemented in source; integration pending |
| FR-08 | Record supplier invoice and payment status, not actual payments | Implemented in source; integration pending |
| FR-09 | Analytics: spend, utilization, approval time, on-time delivery; date/department filters | Implemented in source; integration pending |
| FR-10 | In-app alerts and audit history | Implemented in source; integration pending |
| FR-11 | Export scoped business data as CSV | Implemented in source; integration pending |
| FR-12 | Admin configures approval thresholds; budget alerts use fixed 80%, 90% and 100% thresholds | Implemented in source; integration pending |

## Non-functional requirements (targets, not test results)

- Tenant isolation: every business read/write uses the authenticated organization ID.
- Authorization: role and department ownership checked server-side.
- Security: passwords hashed, HTTP-only session cookies, validated input, HTTPS in production.
- Usability: responsive pages with clear validation and status feedback.
- Performance: aim for dashboard requests under two seconds on agreed sample data; measure later.
- Reliability: budget adjustments must not double-count the same purchase or allow conflicting reservations.

## Final module behavior

- FR-13: Analytics presents KPI cards, department comparisons, monthly trends and supplier performance; Reports presents four searchable record registers and filtered CSV export.
- FR-14: In-app notifications are scoped to the authenticated role and organization; employees see only their own requests and managers only their department. Read status is per account.
- FR-15: Administrators can search the latest 500 workspace activity events. Procurement history is stored with the request; administration logs begin at this release.

All requirements above describe the implemented MVP source or specified quality targets, not confirmed stakeholder acceptance.

## Account and responsive tables
- All authenticated roles can view their profile, change their display name and upload/remove a profile photo. Email, role, department and organization are read-only from self-service profile.
- The current password must be verified before changing passwords. A successful change invalidates prior sessions.
- Employee lists and current procurement registers must resolve current display names by stable user IDs. Historical audit event names are preserved.
- Wide data tables must support touch scrolling, mouse dragging and explicit horizontal controls without expanding the entire viewport.
