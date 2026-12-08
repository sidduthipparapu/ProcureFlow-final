# Architecture and file guide

## Request flow

Browser -> React page -> frontend service -> Vite proxy -> Express route -> middleware -> controller -> service -> Mongoose model -> MongoDB.

## Backend files

| File/folder | Responsibility |
|---|---|
| src/server.js | Database connection, index initialization and HTTP server |
| src/app.js | Express, middleware, health endpoint, routes and errors |
| src/config/env.js | Load and validate secrets/configuration |
| src/config/db.js | MongoDB connection |
| src/models/Organization.js, User.js | Organization and account schemas |
| src/routes/authRoutes.js | Auth endpoints and rate limits |
| src/controllers/authController.js | HTTP inputs/outputs and cookie handling |
| src/services/authService.js | Register/login/session business logic |
| src/middleware/authMiddleware.js | Verify JWT, load current user, tenant and role |
| src/middleware/originMiddleware.js | Check origin and JSON write requests |
| src/middleware/errorMiddleware.js | Consistent API errors |
| src/validators/authValidator.js | Validate and normalize login/register input |
| src/utils/ | Error class and async route wrapper |
| tests/ | Validation unit tests |

## Frontend files

| File/folder | Responsibility |
|---|---|
| index.html, src/main.jsx | Browser and React entry |
| src/App.jsx | Routes |
| src/pages/AuthPage.jsx | Registration/login form |
| src/pages/Dashboard.jsx | Role-specific workspace overview and KPIs |
| src/pages/ModulePage.jsx | Role-protected module dispatch |
| src/layouts/DashboardLayout.jsx | Sidebar and account header |
| src/config/modules.js | Role-based module navigation |
| src/services/api.js | Shared fetch client |
| src/services/authService.js | Authentication API functions |
| src/context/AuthContext.jsx | Session state |
| src/hooks/useAuth.js | Access auth context |
| src/components/ProtectedRoute.jsx | Redirect unauthenticated visitors |
| src/index.css | Responsive application styling |
| vite.config.js | Dev server and API proxy |



## Business module files

- `workspaceService.js` / `workspaceRoutes.js`: departments, employees, allocations.
- `purchaseService.js` / `purchaseRules.js`: requests, rules, decision and atomic budget reservation.
- `sourcingService.js` / `sourcingRules.js`: vendors, quotations, order and delivery.
- `financeService.js` / `financeRules.js`: invoice posting, payment status, aggregation.
- `activityService.js` / `activityRules.js`: scoped notification feed, read markers, history.
- `Finance.jsx`: invoice register and analytical dashboard. `Reports.jsx` and `reportView.js`: separate record registers and CSV. `Activity.jsx`: notification inbox and audit history.
- `premium.css` and `final.css`: consistent responsive styling, contrast, borders and CSS motion.

Procurement history and budget changes are persisted in the same document. Administrative audit entries are written separately after successful mutations; a failed audit insert is logged and does not falsely indicate that the original mutation failed. This is not a compliance-grade audit system.
