# Stage 2 — Store Management, Product Catalogue & Store Team

## Overview

Stage 2 establishes the retail master-data layer under `/api/retail/*` (guarded by `requireAuth` and `requireBusinessType('retail')`) without altering IT `Budget`, `Department`, `PurchaseRequest`, or `Finance` workflows.

## Implemented Capabilities

1. **Store Management (`/modules/stores`):**
   - Create, edit, search, filter, and soft-deactivate stores (`Store` model).
   - Unique `codeKey` per `organizationId` (case-insensitive).
   - Backend-enforced store visibility (`admin` and `procurement` see all organization stores; `manager` and `employee` see only their `User.storeIds`).
   - Store detail panel displays live assigned team members queried dynamically from `User.storeIds` (omitting email addresses for `employee` role).

2. **Product Catalogue (`/modules/products`):**
   - Manage master SKUs (`Product` model) with `sku`, optional `barcode`, `category`, `brand`, `unit`, `purchasePricePaise`, `sellingPricePaise`, `taxRateBps` (basis points), `reorderThreshold`, `trackBatchExpiry`, and `active`.
   - Supported supermarket units: `pcs`, `kg`, `g`, `l`, `ml`, `pack`, `box`, `dozen`, `bottle`, `bag`, `carton`, `tray`, `bunch`.
   - Quantity validation: weight/volume units (`kg`, `g`, `l`, `ml`) support up to 3 decimal places; discrete units require whole integers.
   - Backend price visibility enforcement: `purchasePricePaise` is returned **only** to `admin` and `procurement` and stripped server-side for `manager` and `employee`.
   - Partial unique index on `{ organizationId, barcode }` allows multiple products with blank barcodes while preventing duplicate non-empty barcodes.
   - No inventory stock quantities are stored on `Product`.

3. **Store Team & Assignments (`/modules/retail-employees`):**
   - `User.storeIds` is the single authoritative source of truth for store assignments.
   - `admin` creates retail accounts (`employee`, `manager`, `procurement`) and manages role, active status, and store assignments.
   - `employee`: restricted to 1 active assigned store; `manager`: 1 or more active assigned stores; `procurement`: all organization stores (`storeIds: []`).
   - Users cannot modify their own role, store assignments, or status via `/api/retail/team/:id` (`403`) or `/api/auth/profile` (`400`).

4. **Retail Master-Data Dashboard (`/`):**
   - `GET /api/retail/dashboard` computes role-scoped KPIs:
     - **Total / Active Stores:** Organization-wide for `admin`/`procurement`; assigned stores for `manager`/`employee`.
     - **Total Products / Product Categories:** Organization product catalogue counts.
     - **Team Assignments:** Non-admin assigned users count (organization-wide for `admin`/`procurement`; assigned-store team count for `manager`; omitted for `employee`).

## Historical Price Protection (Design Contract for Stages 3–5)

- Updating `Product.purchasePricePaise` or `Product.sellingPricePaise` updates only the current master catalogue record.
- Future `RetailPurchaseOrder` line items and `GoodsReceipt` lines (Stage 3) **must copy and persist** `unitCostPaise` / `purchasePricePaise` as immutable line snapshots at the time of order/receipt creation, never reading live `Product.purchasePricePaise` retroactively.
