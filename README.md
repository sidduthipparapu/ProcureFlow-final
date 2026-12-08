# ProcureFlow

Procurement & Vendor Management SaaS Platform | MERN | Final MVP

ProcureFlow translates organizational procurement requirements into a structured, role-based procure-to-pay workflow. One application serves multiple organizations with server-enforced tenant isolation.

## Functionality

- Workspace registration, secure cookie-based sessions, administrator-managed accounts and role-specific navigation.
- Departments, employees, annual allocations, monthly allocations and overall budget reporting.
- Employee purchase requisitions, configurable approval thresholds, budget reservation and request history.
- Vendor management, quotation comparison, purchase orders and delivery tracking.
- Full-order invoice recording, payment status tracking and financial reconciliation.
- Analytics: charts, spend, approval efficiency, savings and supplier performance.
- Report center: purchase, order, invoice and budget registers with search, filters, pagination and Excel-compatible CSV export.
- Role-scoped notifications, persistent read status, and administrator activity history.
- Personal profile with editable name and photo, immutable email, and password change with session revocation. Employee directories and purchase registers use current names; historical audit entries retain original actor names.
- Responsive, horizontally scrollable data tables with swipe, mouse drag and arrow controls.
- Responsive graphite-and-blue UI with CSS/SVG animations and reduced-motion support.

## Run locally

Follow [SETUP.md](SETUP.md). Frontend: http://localhost:5174; backend: http://localhost:5000; optional Docker MongoDB: host port 27018. Existing `.env` and database data remain in place. No additional package dependencies are needed for the final patch.

## Business analyst portfolio

[BRD](docs/BRD.md) · [FRD](docs/FRD.md) · [Business rules](docs/business-rules.md) · [Process flow](docs/process-flow.md) · [User stories](docs/user-stories.md) · [Acceptance criteria](docs/acceptance-criteria.md) · [UAT plan](docs/UAT-test-cases.md) · [Database design](docs/database-design.md) · [Architecture](docs/architecture.md) · [API reference](docs/api.md)

## Verification and limitations

Source implementation covers the agreed MVP. Run `npm.cmd test` in backend and frontend. The final patch passed 60 combined automated tests and source syntax checks in the generation environment; full dependency installation and browser/database integration and business-user UAT are not verified there. Execute the UAT plan locally. No measured business impact or customer sign-off is claimed.

INR and India calendar months are fixed defaults. A request and its budget ledger are embedded in a single department/year document for atomic updates on standalone MongoDB; this is a bounded demonstration design, not an enterprise-scale storage strategy. Notifications show up to 100 recent/current entries, refreshed on navigation, focus or manual refresh; audit history shows up to 500 latest events. Administrative audit writes are separate best-effort inserts, not a tamper-proof compliance log. No historical administrative changes are backfilled. One full-value invoice per delivered order; no real payments, partial deliveries, cancellation, subscription billing, supplier email, or ERP integration. Do not deploy publicly without production hardening and end-to-end tests.
