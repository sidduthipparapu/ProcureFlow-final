# Database design (implemented MVP)

Database: `procureflow` (MongoDB). Business data is scoped by authenticated organization ID.

| Collection | Key data |
|---|---|
| organizations | name, currency, timezone, approval rules |
| users | organizationId, departmentId, name, email, passwordHash, role, active |
| departments | organizationId, name, normalized name key |
| budgets | organizationId, departmentId, year, annualAmountPaise, 12 monthly records, embedded purchase requests |
| vendors | organizationId, name, category, contact fields, active |
| notificationreads | organizationId, userId, eventId, timestamps |
| auditevents | organizationId, actor, role, action, detail, timestamp |

A budget is uniquely indexed by organization, department and year. Its requests contain submission data, approval chain, status, history, quotations, one order and one full-value invoice. Budget document optimistic concurrency prevents simultaneous changes from silently overwriting each other. Integer paise prevent floating-point currency drift. This is a bounded MVP choice to keep budget and request updates atomic without a replica set; a production design should separate growing records and use transactional ledger operations. Notification read markers have a compound unique index and are checked against the current authorized notification list. Audit records never store raw request bodies or passwords.

## Profile extension
`User.avatar` stores a small JPEG data URL (optional, empty by default). `User.sessionVersion` defaults to zero and increments on password change. No destructive migration is required. The existing unique email and organization/role relationships remain unchanged. Requester IDs remain stable; display names are resolved from the current user records, with stored snapshots as fallback. Audit entries retain the actor name at the time of the event.
