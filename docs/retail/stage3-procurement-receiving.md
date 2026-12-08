# Stage 3 — Retail Procurement, Multi-Line POs & Goods Receiving

## Implemented Scope

1. **Retail Suppliers (`/modules/vendors`, `/api/retail/vendors`):**
   - Reuses the organization-scoped `Vendor` collection without duplicating supplier models or altering IT `/api/vendors`.
2. **Multi-Line Retail Purchase Orders (`/modules/retail-orders`, `/api/retail/purchase-orders`):**
   - Draft, edit, submit, approve/reject, cancel, and receive multi-SKU orders per store and vendor.
   - Concurrency-safe PO numbering (`RPO-YYYY-0001`) via atomic `RetailSequence` (`$inc` with duplicate-upsert retry).
   - Historical snapshot of `productName`, `sku`, `unit`, `trackBatchExpiry`, `unitCostPaise` (before tax), and `taxRateBps`.
3. **Maker-Checker Approval & Deadlock Prevention:**
   - `₹50,000` (`5,000,000` paise) threshold evaluated against `grandTotalPaise` (inclusive of tax).
   - `<= ₹50,000`: an assigned `Store Manager` or a different active `Retail Administrator`.
   - `> ₹50,000`: a different active `Retail Administrator`.
   - Creator and submitter cannot approve their own PO (`403`). Submission is blocked (`409`) if no eligible approver exists.
4. **Goods Receiving / GRN & Inventory Foundation (`/modules/receiving`, `/api/retail/grns`):**
   - Partial and multi-GRN deliveries per PO (`ordered` → `partially_received` → `received`).
   - Separate capture of `acceptedQty`, `damagedQty`, and `rejectedQty` (blocking over-receiving).
   - Batch/expiry validation for `trackBatchExpiry: true` products (`expiryDate >= receivedDate`, `expiryDate >= mfgDate`, `mfgDate <= today`).
   - Resumable standalone-MongoDB consistency: `idempotencyKey` + SHA-256 `payloadHash` (`409` on mismatch), atomic PO `appliedGrnIds` + `__v` update, idempotent `InventoryLot` (`status: 'pending_grn'` until GRN completes, then `'active'`), and immutable append-only `StockMovement` ledger (`POST /api/retail/grns/:id/reconcile` for interrupted GRNs).
   - Store Staff (`employee`) never receive purchase-cost fields on any endpoint; assigned `Store Manager`s receive full PO financials for approvals while GRN/receivable payloads strip unit costs.

## Financial Calculation & Rounding Rules

- **Currency & Quantity Units:**
  - All monetary amounts are stored as **integer paise** (`1 INR = 100 paise`).
  - All quantities are converted to **integer milli-units** (`milliQty = Math.round(qty * 1000)`) for exact arithmetic (`kg/g/l/ml` up to 3 decimals; discrete units enforce integer `qty`).
  - `unitCostPaise` is strictly **before tax**; tax is calculated per line and added separately.
- **Line-Level Half-Up `BigInt` Rounding:**
  - `lineSubtotalPaise = Number((BigInt(milliQty) * BigInt(unitCostPaise) + 500n) / 1000n)`
  - `lineTaxPaise = Number((BigInt(lineSubtotalPaise) * BigInt(taxRateBps) + 5000n) / 10000n)`
  - `lineTotalPaise = lineSubtotalPaise + lineTaxPaise`
- **PO-Level Totals & Limits:**
  - `subtotalPaise = sum(items.lineSubtotalPaise)`
  - `taxTotalPaise = sum(items.lineTaxPaise)`
  - `grandTotalPaise = subtotalPaise + taxTotalPaise` (used for the `₹50,000` approval threshold)
  - Ceilings: max `100` lines per PO, max `100,000` quantity per line, max `₹1,00,00,000` (`1,000,000,000` paise) unit cost, max `₹9,99,99,99,999.99` (`999,999,999,999` paise) line/PO total.
