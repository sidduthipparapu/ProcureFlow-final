# Retail Business Rules

## 1. Roles & Store Access Matrix

Retail reuses the four backend role keys with retail-specific display titles and backend-enforced store access:

| Backend Role | Retail Display Title | Store Scope (Enforced on Backend) | Primary Responsibilities |
|---|---|---|---|
| `admin` | Retail Administrator | All organization stores | Store setup, user-store assignment, product catalogue, audit history, analytics |
| `procurement` | Procurement / Buyer | All organization stores | Vendors, multi-item POs, GRNs, stock replenishment, analytics & reports |
| `manager` | Store Manager | Assigned store(s) only | Store GRNs, inventory checks, movements, replenishment, POS import, store analytics |
| `employee` | Store Staff | Assigned store only | Store product lookups, receiving assistance, stock checks, movements, POS import |

## 2. Retail Budget Independence

- Retail purchasing operates independently of IT department/year `Budget` documents.
- Existing IT `Budget`, `Department`, `PurchaseRequest`, `Sourcing`, and `Invoice` workflows remain unchanged for IT organizations.

## 3. Inventory, Batch & Expiry Rules (Stages 3–5)

- **No negative inventory:** All stock deductions (sales, wastage, adjustments, transfers) must verify sufficient stock on hand atomically.
- **FEFO for expiry-tracked products:** Sales and deductions consume earliest-expiring active lots first (First-Expired, First-Out).
- **FIFO for non-expiry products:** Sales and deductions consume oldest received lots first (First-In, First-Out).
- **Auditable movements:** Every receipt, sale, wastage, transfer, or adjustment creates an immutable `StockMovement` record capturing actor, timestamp, store, product, quantity delta, and reason.

## 4. POS Integration & Future Loyalty (Stage 5)

- Initial MVP prioritizes **manual CSV POS sales import**, designed over an API-ready ingestion service.
- Each POS transaction requires a unique transaction ID for **idempotency** (preventing duplicate stock deductions on re-import or retry).
- POS sales support optional `customerReference` / `loyaltyMemberRef` fields for future loyalty integration without building a full points/rewards engine in the MVP.
- All monetary values (cost price, selling price, GRN value, sales totals) are stored in **integer paise** (`INR`).
