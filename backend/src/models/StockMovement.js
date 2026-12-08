import mongoose from 'mongoose';
import { RETAIL_UNITS } from './Product.js';

export const MOVEMENT_TYPES = [
  'grn_receipt',
  'sale',
  'adjustment_in',
  'adjustment_out',
  'transfer_in',
  'transfer_out',
  'wastage',
  'quarantine_hold',
  'quarantine_release',
];

export const STOCK_BUCKETS = ['sellable', 'quarantined'];

const schema = new mongoose.Schema({
  organizationId: { type: mongoose.Schema.Types.ObjectId, ref: 'Organization', required: true, index: true },
  storeId: { type: mongoose.Schema.Types.ObjectId, ref: 'Store', required: true, index: true },
  productId: { type: mongoose.Schema.Types.ObjectId, ref: 'Product', required: true, index: true },
  lotId: { type: mongoose.Schema.Types.ObjectId, ref: 'InventoryLot', default: null },
  type: { type: String, required: true, enum: MOVEMENT_TYPES },
  stockBucket: { type: String, enum: STOCK_BUCKETS, default: 'sellable', required: true },
  quantityDelta: { type: Number, required: true },
  quantityDeltaMilli: { type: Number, default: null },
  unit: { type: String, required: true, enum: RETAIL_UNITS },
  unitCostPaise: { type: Number, required: true, min: 0 },
  reason: { type: String, required: true, trim: true, maxlength: 300 },
  referenceType: { type: String, required: true, trim: true },
  referenceId: { type: mongoose.Schema.Types.ObjectId, required: true },
  sourceLineKey: { type: String, required: true },
  actorId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  actorName: { type: String, required: true },
  actorRole: { type: String, required: true },
  at: { type: Date, default: Date.now },
}, { timestamps: { createdAt: true, updatedAt: false } });

schema.pre('validate', function syncDeltaMilli(next) {
  if (this.quantityDeltaMilli === undefined || this.quantityDeltaMilli === null) {
    this.quantityDeltaMilli = Math.round(Number(this.quantityDelta || 0) * 1000);
  }
  next();
});

schema.index({ organizationId: 1, referenceType: 1, referenceId: 1, sourceLineKey: 1 }, { unique: true });
schema.index({ organizationId: 1, storeId: 1, productId: 1, at: -1 });
schema.index({ organizationId: 1, at: -1 });
schema.index({ organizationId: 1, storeId: 1, at: -1 });
schema.index({ organizationId: 1, type: 1, at: -1 });
schema.index({ organizationId: 1, stockBucket: 1, at: -1 });

function immutableError() {
  return new Error('StockMovement ledger is immutable and append-only');
}

schema.pre('save', function blockOverwrite(next) {
  if (!this.isNew) return next(immutableError());
  next();
});

for (const hook of [
  'updateOne',
  'updateMany',
  'findOneAndUpdate',
  'replaceOne',
  'deleteOne',
  'deleteMany',
  'findOneAndDelete',
  'findOneAndReplace',
]) {
  schema.pre(hook, function blockMutation(next) {
    next(immutableError());
  });
}

schema.statics.bulkWrite = async function blockBulkMutations(ops = []) {
  const forbidden = Array.isArray(ops) && ops.some(op =>
    op && (op.updateOne || op.updateMany || op.replaceOne || op.deleteOne || op.deleteMany),
  );
  if (forbidden) throw immutableError();
  return mongoose.Model.bulkWrite.call(this, ops);
};

export default mongoose.model('StockMovement', schema);
