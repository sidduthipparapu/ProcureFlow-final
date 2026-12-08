import app from './app.js';
import { connectDB } from './config/db.js';
import { env } from './config/env.js';
import User from './models/User.js';
import Department from './models/Department.js';
import Budget from './models/Budget.js';
import Vendor from './models/Vendor.js';
import Store from './models/Store.js';
import Product from './models/Product.js';
import RetailSequence from './models/RetailSequence.js';
import RetailPurchaseOrder from './models/RetailPurchaseOrder.js';
import GoodsReceipt from './models/GoodsReceipt.js';
import InventoryLot from './models/InventoryLot.js';
import StockMovement from './models/StockMovement.js';
import StockMutationGuard from './models/StockMutationGuard.js';
import RetailAuditEvent from './models/RetailAuditEvent.js';
import StockAdjustment from './models/StockAdjustment.js';
import StockTransfer from './models/StockTransfer.js';
import TransferReceipt from './models/TransferReceipt.js';
import WastageRecord from './models/WastageRecord.js';
import QuarantineOperation from './models/QuarantineOperation.js';
import RetailSale from './models/RetailSale.js';
import Customer from './models/Customer.js';
import LoyaltyTransaction from './models/LoyaltyTransaction.js';
import NotificationRead from './models/NotificationRead.js';
import AuditEvent from './models/AuditEvent.js';
try {
  await connectDB();
  await Promise.all([
    User,
    Department,
    Budget,
    Vendor,
    Store,
    Product,
    RetailSequence,
    RetailPurchaseOrder,
    GoodsReceipt,
    InventoryLot,
    StockMovement,
    StockMutationGuard,
    RetailAuditEvent,
    StockAdjustment,
    StockTransfer,
    TransferReceipt,
    WastageRecord,
    QuarantineOperation,
    RetailSale,
    Customer,
    LoyaltyTransaction,
    NotificationRead,
    AuditEvent,
  ].map(model => model.init())); // Ensure indexes before accepting requests; never auto-drops legacy indexes.
  app.listen(env.PORT, env.HOST, () => console.log(`ProcureFlow API: http://${env.HOST}:${env.PORT}`));
} catch (error) {
  if (error?.code === 85 || /IndexOptionsConflict|already exists with different options/i.test(error?.message || '')) {
    console.error('Stage 4 index migration required: run "npm run migrate:stage4 -- --dry-run" and "npm run migrate:stage4" before starting.');
  }
  console.error('Startup failed:', error.message);
  process.exit(1);
}
