# ProcureFlow Retail MVP — Business Analyst Case Study & Deployment Guide

> **Verification Notice:** This document strictly separates **Verified Implemented System Behavior** (confirmed in application source code and automated test suites across Phases 1–5) from **Illustrative Shop Context / Business Assumptions** and **Future Post-MVP Enhancements**.

---

## 1. Executive Summary & Business Problem

### 1.1 Illustrative Shop Context & Assumptions *(Non-Verified Domain Context)*
Neighborhood grocery stores ("kirana" and mini-supermarkets) commonly manage billing, supplier deliveries, shelf inventory, and regular customer repeat visits using disconnected paper registers, calculators, and informal notebooks. Common operational pain points in such shops include:
- Billing delays during rush hours due to manual item lookup and cash change errors.
- Silent stock-outs on fast-moving staples or expiry waste from unmonitored batches.
- Inability to track whether supplier costs or daily cash drawer totals match actual receipts and sales.
- Informal customer credit or repeat-buyer tracking without auditable balance history.

*(Quantitative baseline metrics such as shop SKU count, daily footfall, or percentage shrinkage reduction are business context assumptions for client discovery and are not measured telemetry inside the software.)*

### 1.2 Verified System Objectives *(Implemented)*
ProcureFlow Retail MVP delivers an integrated, role-separated single- and multi-store retail operations web workspace inside ProcureFlow (`businessType: 'retail'`), alongside complete isolation from the existing `businessType: 'it'` workspace:
1. **Shop Setup & RBAC (Phase 1):** Automatic default `"Main Store"` (`MAIN`) creation on retail registration, Owner/Admin vs store-scoped Cashier accounts, and strict cost/purchase-price redaction for Cashiers.
2. **Stock & Receiving Operations (Phase 2):** Product master with barcode/SKU/tax-inclusive selling price/unit (`pcs`, `kg`, `g`, `l`, `ml`, `pack`, `box`, `dozen`), atomic Quick Stock Receiving from Suppliers, FEFO/FIFO lot tracking, stock adjustments, and reorder threshold low-stock alerts.
3. **Counter POS Billing & Sales History (Phase 3):** Crash-safe integer-paise cash POS billing, automatic FEFO/FIFO stock deduction via distributed mutation locks (`StockMutationGuard`), unique sequential bill numbers (`BILL-...`), printable receipt summary, and searchable/paginated Sales History.
4. **Customers & Loyalty Program (Phase 4):** Customer directory searchable by mobile/name, store-scoped Cashier purchase summaries, opt-in Owner-controlled Loyalty Program (`enabled: false` default for existing and new organizations), atomic point redemption & earning, immutable `LoyaltyTransaction` ledger, and crash-safe marker reconciliation.
5. **Reports, Real-Time Overview & Deployment Readiness (Phase 5):** Real-time Owner & Cashier Shop Overview dashboard, Owner-only Daily / Weekly (last 7 IST calendar days) / Monthly / Custom reports ranked by revenue, spreadsheet-safe CSV exports, and Render + Vercel + MongoDB Atlas deployment configuration.

---

## 2. Stakeholder Analysis & Role Matrix *(Verified Behavior)*

| Stakeholder Persona | System Role (`User.role`) | Verified Permissions & Scope |
|---|---|---|
| **Shop Owner / Proprietor** | `admin` | Full organization access: Dashboard Overview (including recent sales & receipts + stock valuation), POS Billing, Sales History, Customers & Loyalty Settings/Point Adjustments, Products, Stock & Inventory, Receive Stock (Quick Receive), Low-Stock Alerts, Suppliers, Owner-only Reports & CSV Exports, Staff account management, Notifications. Can view all `unitCostPaise`, `purchasePricePaise`, and valuation figures. |
| **Counter Cashier / Staff** | `employee` | Assigned store(s) only (`storeIds`). Accesses POS Billing, Sales History (assigned store bills only), Customers (may search/create/attach customers to bills and view purchase summaries strictly scoped to assigned store(s)), read-only Products catalogue, read-only Stock & Inventory view, and Notifications. **Blocked** (`403` / hidden route) from Quick Receive, Suppliers, Low-Stock Alerts management, Staff management, Loyalty program settings / manual adjustments, and Owner Reports. All cost/valuation fields are redacted server-side via `redactCostFieldsForRole`. |
| **IT Workspace Users** | `businessType: 'it'` | Strictly isolated via `requireBusinessType('retail')` / frontend `resolveBusinessType()`; cannot invoke retail APIs or view retail UI routes. |

---

## 3. Functional Requirements & End-to-End Workflows *(Verified)*

### 3.1 Inventory Receiving Workflow (Phase 2)
- **Trigger:** Supplier delivery arrives at the store (`POST /api/retail/quick-receive`).
- **Actor:** Shop Owner (`admin`).
- **Inputs:** Store, Supplier (`Vendor`), received date (IST), optional delivery reference/notes, `idempotencyKey`, and line items (product, quantity, unit cost, optional batch number + expiry date for batch-tracked items).
- **Verified Safeguards:**
  - `QuickReceive` creates a `GoodsReceipt` (`receiptType: 'quick_receive'`, initially `status: 'processing'`), acquires `StockMutationGuard` locks, upserts `InventoryLot` records, appends idempotent `StockMovement` entries, records audit events, and transitions receipt `status` to `'completed'`.
  - Duplicate submissions with identical `idempotencyKey` and payload hash replay cleanly; mismatched payload returns `409 Conflict`.

### 3.2 Crash-Safe POS Counter Billing & Loyalty Workflow (Phases 3–4)
- **Trigger:** Customer brings items to the POS counter (`POST /api/retail/sales`).
- **Actor:** Owner (`admin`) or Cashier (`employee`).
- **Verified Arithmetic & Rules:**
  - `sellingPricePaise` on `Product` is **tax-inclusive**; included tax (`lineTaxIncludedPaise`) is extracted mathematically using `taxRateBps` and BigInt half-up rounding, never added on top.
  - Quantities support 3 decimal places internally as integer milli-units (`qtyMilli`, e.g., `1.250 kg = 1250`).
  - Only active, unexpired lots (`status === 'active'`, excluding expired lots) can be sold; allocations follow **FEFO** (earliest expiry date first) then **FIFO** (oldest receipt first).
  - Cash payments only (`paymentMethod: 'cash'`); system validates `cashTenderedPaise >= amountPayablePaise` and computes `changeDuePaise`.
- **Verified Crash-Recovery Execution Order:**
  1. Validate input & stock, acquire sorted `StockMutationGuard` locks, recheck live stock inside locks to prevent overselling.
  2. Persist `RetailSale` with `status: 'processing'`.
  3. Atomically redeem customer loyalty points (if requested and Loyalty is `enabled` on the Organization).
  4. Atomically deduct lots via `atomicDeductLot` and append idempotent `StockMovement` records.
  5. Award earned loyalty points and append immutable `LoyaltyTransaction` ledger records.
  6. Append audit event, mark `RetailSale` `status: 'completed'`, and finalize loyalty markers only after completed sale + ledger verification (`reconcileSaleById` and replay path in `createSale` both finalize pending markers without repeating point or stock mutations).
  7. Completed/failed `RetailSale` and `LoyaltyTransaction` documents are schema-immutable against modification or deletion.

### 3.3 Owner Reports & Dashboard Overview (Phase 5)
- **Dashboard (`GET /api/retail/dashboard`):**
  - Displays today's (IST) completed net sales (`todaySalesPaise`), today's bill count (`todayBillsCount`), low-stock product count, unit-grouped active sellable SKUs (`totalsByUnit`), low-stock watchlist, top 5 `recentSales` (store-scoped, cost-redacted for Cashiers), and Owner-only top 5 `recentReceipts`.
- **Owner Reports (`GET /api/retail/reports/overview`, `admin` only):**
  - Supports IST calendar period filters:
    - `daily`: `[date, date]`
    - `weekly`: **last 7 IST calendar days ending on the selected date** (`[date - 6 days, date]`)
    - `monthly`: full calendar month containing `date`
    - `custom`: explicit `[startDate, endDate]` bounded to 366 days
  - Optional store filter (`storeId`) for multi-store Owners.
  - Aggregates only `status === 'completed'` `RetailSale` bills and `status === 'completed'` `GoodsReceipt` deliveries (handling both header `totalCostPaise` and line-level fallback for legacy PO-GRNs).
  - Ranks **Best-Selling Products** strictly by **sales revenue (`salesAmountPaise` descending)** with quantity and product name tie-breakers.
  - Exports **Daily Sales CSV**, **Best Sellers CSV**, and **Low-Stock CSV** using formula-injection safe quoting (`csvCell` / `csvText` from `frontend/src/services/financeView.js`).

---

## 4. Business Process Documentation (As-Is vs To-Be)

### 4.1 As-Is Manual Process *(Illustrative Assumption)*
1. Cashier checks item prices from shelf stickers and sums totals on a desk calculator.
2. Owner estimates stock levels by physically walking aisles at closing time.
3. Credit/points are noted in a paper register prone to overwriting or duplicate counting.
4. Daily totals are tallied by hand from paper bill books at the end of the week.

### 4.2 To-Be Automated Process *(Verified Flow)*
```
[Supplier Delivery] -> Quick Receive (Owner) -> InventoryLot (+ StockMovement)
                                                       |
[Counter Customer]  -> POS Billing (Owner/Cashier) ----+-> StockMutationGuard Lock
                           |                                  |
                           v                                  v
                  Optional Customer Attach         FEFO/FIFO Lot Deduction
                  & Loyalty Redeem (if enabled)               |
                           |                                  v
                           +------> Immutable RetailSale (completed) + Receipt Print
                                              |
                                              v
                               Owner Reports (Daily/7d Weekly/Monthly/Custom) + CSV Export
```

---

## 5. Key Acceptance Criteria Summary *(Verified in Automated Tests)*
- Weekly report with anchor `2026-04-10` strictly covers `2026-04-04` through `2026-04-10` (7 IST calendar days).
- Best-selling products rank highest-revenue items first even when lower-priced items have higher unit volume.
- `processing` and `failed` `GoodsReceipt` records are excluded from purchase cost totals; only `status === 'completed'` receipts count.
- Cashiers receive `403` on `/api/retail/reports/overview`, cannot view `recentReceipts` on the dashboard, and never receive supplier cost prices.
- CSV export prefixes cells starting with `=`, `+`, `-`, `@`, `\t`, `\r`, or `\n` with `'` after leading whitespace checks to block Excel formula injection.
- Sales History filters (`billNumber`, `cashierName`, `storeName`, `storeCode`, `items.productName`, `items.sku`) run in MongoDB before limit `100`, with totals computed over all matched bills.

---

## 6. Deployment Architecture (Vercel + Render + MongoDB Atlas)

### 6.1 Topology & Same-Origin Cookie Strategy
The frontend issues requests to `/api/*` using `credentials: 'same-origin'` (`frontend/src/services/api.js`), while the backend issues `HttpOnly`, `SameSite=Lax`, `Secure` (in production) session cookies (`procureflow_session`).

To preserve `same-origin` cookies without loosening `SameSite` or exposing cross-site CSRF surface:
- **Frontend (Vercel):** Uses `frontend/vercel.json` rewrites to proxy `/api/(.*)` server-side to the Render backend URL (`https://<your-render-service>.onrender.com/api/$1`), and rewrites all other paths `/(.*)` to `/index.html` for React Router SPA navigation.
- **Backend (Render):**
  - Listens on `env.HOST` (defaults to `0.0.0.0`) and `env.PORT` (`backend/src/server.js`).
  - Sets `app.set('trust proxy', 1)` (`backend/src/app.js`) so `express-rate-limit` and TLS proxy headers resolve client IPs accurately behind Render/Vercel reverse proxies.
  - Initializes Mongoose model indexes (`model.init()`) including `RetailSale`, `Customer`, and `LoyaltyTransaction` before serving HTTP traffic.
  - Validates `Origin` header on state-changing requests via `checkOrigin` against `APP_ORIGIN` (supports comma-separated origins).
- **Database (MongoDB Atlas):** Dedicated cluster URI supplied via `MONGODB_URI`; least-privilege database user and IP allowlist configured per Render outbound egress.

### 6.2 Configuration Checklist Before Go-Live
1. Copy `backend/.env.example` values into **Render Dashboard -> Environment**:
   - `NODE_ENV=production`
   - `HOST=0.0.0.0`
   - `MONGODB_URI=<atlas-connection-string>`
   - `JWT_SECRET=<random-32+-char-secret>`
   - `APP_ORIGIN=https://<your-vercel-app>.vercel.app`
2. Update the backend destination hostname in `frontend/vercel.json` to match your live Render URL.
3. Verify `/api/health` returns `200 { "status": "ok", "database": "connected" }` after deploy.

---

## 7. Future Post-MVP Enhancements *(Not Implemented in MVP)*
The following items remain explicitly outside the verified Phase 1–5 MVP scope and are candidates for future iterations:
- UPI / Card / Split-tender payment gateway integrations (MVP supports cash checkout only).
- Customer credit ledger ("khata" / pay-later receivables).
- Full Purchase Order -> Goods Receipt -> Vendor Invoice matching enabled inside Retail UI (schema/legacy endpoints exist on backend, gated off Retail MVP UI).
- GST GSTR-1 / HSN-wise tax filing return exports and thermal ESC/POS hardware printer drivers.
- Automated WhatsApp/SMS bill receipts and expiry reminder campaigns.
