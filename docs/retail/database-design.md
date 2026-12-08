# Retail Database Design (Stage 1 & Planned Collections)

## Stage 1 & Stage 2 Changes (Implemented)

- **`organizations` (`Organization.js`):**
  - Added `businessType: { type: String, enum: ['it', 'retail'], default: 'it' }`.
  - Backward compatibility: legacy `Organization` documents without `businessType` resolve to `'it'` at read/auth time without requiring destructive DB migrations.

- **`users` (`User.js`):**
  - Added `storeIds: [{ type: ObjectId, ref: 'Store' }]` (default `[]`) as the single authoritative source of truth for retail store assignments, indexed via `{ organizationId: 1, storeIds: 1 }`. Existing IT users without `storeIds` remain completely compatible.

- **`stores` (`Store.js`):**
  - `organizationId`, `name`, `nameKey`, `code`, `codeKey`, `address`, `city`, `phone`, `email`, `active`.
  - Unique index `{ organizationId: 1, codeKey: 1 }`; query index `{ organizationId: 1, active: 1, name: 1 }`.

- **`products` (`Product.js`):**
  - `organizationId`, `name`, `nameKey`, `sku`, `skuKey`, `barcode` (omitted when blank), `category`, `categoryKey`, `brand`, `unit`, `purchasePricePaise`, `sellingPricePaise`, `taxRateBps`, `reorderThreshold`, `trackBatchExpiry`, `active`.
  - Unique index `{ organizationId: 1, skuKey: 1 }`; partial unique index `{ organizationId: 1, barcode: 1 }` (`{ barcode: { $type: 'string', $gt: '' } }`); category index `{ organizationId: 1, categoryKey: 1, active: 1 }`.
  - Contains no inventory quantities.

- **`retailsequences` (`RetailSequence.js`):** Atomic `{ organizationId, key, year, seq }` counter generating unique `RPO-YYYY-NNNN` and `GRN-YYYY-NNNN` numbers.
- **`retailpurchaseorders` (`RetailPurchaseOrder.js`):** Multi-line POs referencing `Vendor` + `Store` + `Product`, storing immutable historical `unitCostPaise` / `taxRateBps` snapshots, `appliedGrnIds` atomic duplicate-GRN guard, and `optimisticConcurrency: true`.
- **`goodsreceipts` (`GoodsReceipt.js`):** Partial/full GRNs with unique `{ organizationId, idempotencyKey }`, SHA-256 `payloadHash`, resumable `processingStage` / `poUpdated`, and per-batch `lotUpserted` / `movementRecorded` tracking.
- **`inventorylots` (`InventoryLot.js`):** `organizationId`, `storeId`, `productId`, `sourceGrnId`, `sourceLineKey` (unique), `batchNumber`, `mfgDate`, `expiryDate`, `unitCostPaise`, `initialQty`, `quantityOnHand`, `receivedAt`, `status` (`'pending_grn'` until GRN completes, then `'active'`).
- **`stockmovements` (`StockMovement.js`):** Immutable append-only ledger (schema hooks block all updates, replacements, deletes, and bulk mutations) with unique `{ organizationId, referenceType, referenceId, sourceLineKey }`.

## Planned Retail Collections (Stages 4–5)

1. **`possales` / `posimportbatches` (Stage 5):** Unique compound index `{ organizationId, storeId, externalTransactionId }` for idempotent POS ingestion, plus optional `customerRef` for future loyalty integration.
