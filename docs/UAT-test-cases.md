# UAT test cases (planned; not executed)

| ID | Scenario | Expected result | Status |
|---|---|---|---|
| UAT-01 | Register, sign out, sign in, refresh | Correct workspace and persisted session | Pending |
| UAT-02 | Wrong password | Login rejected | Pending |
| UAT-03 | Create two organizations | Separate workspace records | Pending |
| UAT-04 | Employee attempts approval | Rejected | Pending |
| UAT-05 | Request exceeds monthly or annual budget | Approval blocked | Pending |
| UAT-06 | Approve within budget twice | Reserve once | Pending |
| UAT-07 | Post invoice against reserved PO | Commitment replaced by actual amount | Pending |
| UAT-08 | Select month, year, overall | Totals match source records | Pending |
| UAT-09 | Attempt cross-organization record access | Denied without disclosing record | Pending |
| UAT-10 | Export scoped CSV | Only authorized records | Pending |
| UAT-11 | Open Analytics and Reports | Charts/KPIs vs searchable registers, not duplicate layouts | Pending |
| UAT-12 | Select invoice register and filter paid status | Only matching invoices; CSV agrees with register | Pending |
| UAT-13 | Create request and approve as manager | Correct role sees inbox update, other employee does not | Pending |
| UAT-14 | Mark notification read and refresh/sign in again | Read status persists for that user only | Pending |
| UAT-15 | Create department or vendor, open activity as admin | New administrative event visible; employee API denied | Pending |
| UAT-16 | Select quotation, hover, navigate on mobile | Text remains readable; borders and motion do not hide controls | Pending |
| UAT-17 | Activate system reduced-motion setting | Decorative animations stop | Pending |

| UAT-18 | Open profile from header or sidebar on each role | Profile available; email is read-only | Pending |
| UAT-19 | Rename Rahul to RH; refresh or refocus admin employee and request views | Current name RH appears in directory, old requests and reports; prior audit events retain original name | Pending |
| UAT-20 | Upload a JPG/PNG/WebP, save, refresh, remove and save | Avatar persists and updates; initials return after removal | Pending |
| UAT-21 | Enter incorrect current password, then matching valid new password | Incorrect password rejected; successful change signs out; old password and sessions fail | Pending |
| UAT-22 | PATCH profile with email, role, or organizationId | Rejected; protected account fields unchanged | Pending |
| UAT-23 | Chrome mobile emulation at 390 px: swipe table left/right, use arrow controls and mouse drag | All columns and action buttons reachable; whole page stays within viewport | Pending |

No actual business users have signed off. Local developer verification is not formal UAT.
