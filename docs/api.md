# API reference

Implemented source code (integration pending):

| Method | Path | Description |
|---|---|---|
| GET | /api/health | Database connectivity |
| POST | /api/auth/register | Create organization and first admin (name, organizationName, email, password) |
| POST | /api/auth/login | Sign in (email, password) |
| GET | /api/auth/me | Current authenticated user and organization |
| POST | /api/auth/logout | Clear session cookie; send JSON `{}` |

Auth uses HTTP-only `procureflow_session` cookie. Login also accepts `selectedRole` and `rememberMe` (see auth validator). Business routes below are scoped to the authenticated organization; manager data is department-scoped where applicable.

| Method | Path | Access |
|---|---|---|
| GET | /api/departments | Admin, manager, procurement |
| POST | /api/departments | Admin |
| GET / POST | /api/employees | Admin |
| PATCH | /api/employees/:id | Admin |
| GET / PUT | /api/budgets | Read: admin, manager, procurement; write: admin |
| GET / POST | /api/purchase-requests | Read: all roles, scoped; create: employee |
| POST | /api/purchase-requests/:id/decision | Assigned approver only |
| GET / PUT | /api/approval-rules | Admin |
| GET / POST | /api/vendors | Admin, procurement |
| PATCH | /api/vendors/:id | Admin, procurement |
| GET | /api/sourcing | Admin, procurement |
| POST | /api/sourcing/:id/quotations | Admin, procurement |
| POST | /api/sourcing/:id/order | Admin, procurement |
| POST | /api/sourcing/:id/deliver | Admin, procurement |
| GET | /api/invoices | Admin, procurement |
| POST | /api/invoices/:id | Admin, procurement |
| POST | /api/invoices/:id/pay | Admin, procurement |
| GET | /api/analytics?mode=year&year=2026 | Admin, manager, procurement |
| GET | /api/notifications | All roles; scope enforced |
| POST | /api/notifications/read | All roles; `{ids:[...]}` or `{all:true}` |
| GET | /api/activity | Admin only |

Analytics accepts mode `month`, `year`, or `all`, month 0–11, year and optional `departmentId`. Report center uses the same scoped API and exports only the selected register's matching rows client-side. No extra export service is required.

## Self-service account endpoints

| Method | Path | Access / behavior |
|---|---|---|
| PATCH | /api/auth/profile | Signed-in user only. Accepts `name` and/or `avatar` (JPEG data URL, max 150 KiB decoded; empty string removes photo). Email, role, department and tenant are rejected. Returns updated public session. |
| POST | /api/auth/password | Signed-in user only. Requires `currentPassword`, `newPassword`, `confirmPassword`; verifies and hashes the new password, invalidates all prior sessions and clears the current cookie. Rate limited. |

`GET /api/auth/me` includes the account avatar. Admin employee listing includes current names and avatars; request/sourcing/report reads resolve current requester names by stable user ID within the organization. Timeline actor names are historical snapshots.
