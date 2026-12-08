# Acceptance criteria (MVP)

| Story | Given / When / Then |
|---|---|
| US-01 | Given a new email, when registering a workspace, then create an organization and first administrator; do not accept caller-selected role or tenant. |
| US-02 | Given an authenticated employee, when submitting valid items and justification, then create a pending request in that employee's organization. |
| US-03 | Given INR 50,000 available for both month and year, when final approval reserves INR 30,000, then INR 20,000 remains; repeating approval cannot reserve again. |
| US-03 | Given insufficient monthly or annual funds, when approving a request, then refuse normal approval and leave balances unchanged. |
| US-04 | Given quotations for a request, when selecting a supplier, then store chosen vendor and reason. |
| US-05 | Given saved thresholds, when submitting a new request, then require the configured approval sequence. |
| US-06 | Given two months with INR 10,000 and INR 20,000 actual spend, when selecting the year, then show INR 30,000 (not a multiplied monthly figure). |
| US-07 | Given a selected report type and filters, when downloading CSV, then export all matching authorized rows, not just the current page. |
| US-08 | Given two employees in one organization, when one opens notifications, then do not show the other employee's purchase history. |
| US-09 | Given a pending request assigned to the current approver, when opening inbox, then display an approval-required entry; marking it read must not approve the request. |
| US-10 | Given an admin, when opening activity history, then show organization-scoped events with actor, action and time; non-admin API calls are denied. |
