# ProcureFlow Retail (Supermarkets & Retail Operations)

ProcureFlow Retail extends the existing ProcureFlow multi-tenant SaaS platform to support **Supermarkets & Retail** organizations alongside existing **IT & Services** organizations—without modifying or breaking IT procurement, budgets, or accounting workflows.

## Rollout Stages

| Stage | Scope | Status |
|---|---|---|
| Stage 1 | Multi-industry `Organization.businessType` (`it` \| `retail`), backward compatibility for legacy orgs, separate `/retail/login` & `/retail/register` portals, server-side industry guards, Retail workspace shell | **Implemented** |
| Stage 2 | Store management, store-scoped user permissions (`User.storeIds`), and Product catalogue (SKUs, barcodes, 13 units, decimal/integer reorder thresholds, integer-paise pricing, backend cost visibility) | **Implemented** |
| Stage 3 | Multi-item Retail Purchase Orders (reusing `Vendor`), maker-checker approval, and Goods Receiving Notes (GRNs) with batch/expiry, `InventoryLot`, and immutable `StockMovement` | **Implemented** |
| Stage 4 | Store inventory balances, manual adjustments/wastage/transfers, and Replenishment alerts | Planned |
| Stage 5 | Idempotent CSV POS sales import (API-ready), FEFO/FIFO stock deduction, Retail Analytics & CSV Reports, optional customer/loyalty metadata | Planned |

## Documents

- [Architecture](architecture.md)
- [Business rules](business-rules.md)
- [Database design](database-design.md)
- [Stage 2 Master Data](stage2-master-data.md)
- [Stage 3 Procurement & Receiving](stage3-procurement-receiving.md)
