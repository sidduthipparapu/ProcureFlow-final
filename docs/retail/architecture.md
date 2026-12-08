# Retail Architecture Guide

## Multi-Industry Isolation Model

1. **Tenant Industry Flag (`Organization.businessType`):**
   - Supported values: `'it'` and `'retail'`.
   - Default and fallback: any existing `Organization` record without `businessType` is resolved to `'it'` via `resolveBusinessType(org)`.
   - Never trust `businessType`, `organizationId`, `role`, or store permissions sent from the browser on business API calls. All tenant context is loaded from MongoDB inside `requireAuth` (`backend/src/middleware/authMiddleware.js`).

2. **Authentication Portals:**
   - IT & Services portal: `/login` and `/register`
   - Supermarkets & Retail portal: `/retail/login` and `/retail/register`
   - `POST /api/auth/register` accepts `businessType` (`'it'` default or `'retail'`).
   - `POST /api/auth/login` accepts `portal` (`'it'` or `'retail'`) and rejects cross-industry login attempts with HTTP `403` and an explicit portal link on the UI (no silent redirect).

3. **Backend Route Separation:**
   - IT-only routes (`workspaceRoutes.js`, `purchaseRoutes.js`, `sourcingRoutes.js`, `financeRoutes.js`) are protected per-route by `requireBusinessType('it')`.
   - Shared routes (`/api/auth/*`, `/api/notifications`, `/api/activity`) enforce `req.organizationId` and `req.businessType`: for `'retail'` organizations, `activityService.js` skips querying IT `Budget` documents so IT budget/request/delivery data cannot leak into retail feeds.

4. **Frontend Shell & Visual System:**
   - [modules.js](../../frontend/src/config/modules.js) switches module lists and role labels by `businessType` (`'it'` vs `'retail'`).
   - [DashboardLayout.jsx](../../frontend/src/layouts/DashboardLayout.jsx), [Dashboard.jsx](../../frontend/src/pages/Dashboard.jsx), [RetailDashboard.jsx](../../frontend/src/pages/RetailDashboard.jsx), and [ModulePage.jsx](../../frontend/src/pages/ModulePage.jsx) reuse existing ProcureFlow CSS tokens, cards, navigation indicators, animations, and reduced-motion rules.
