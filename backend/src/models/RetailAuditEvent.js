import mongoose from 'mongoose';

export const RETAIL_AUDIT_ACTIONS = [
  'retail.lot.quarantined',
  'retail.lot.quarantine_split',
  'retail.lot.quarantine_released',
  'retail.transfer.received_damaged',
  'retail.transfer.shortage_recorded',
  'retail.wastage.posted',
  'retail.adjustment.posted',
  'retail.adjustment.stale_reconciled',
  'retail.quick_receive.posted',
  'retail.sale.posted',
  'retail.loyalty.adjusted',
  'retail.loyalty.settings_updated',
];

const schema = new mongoose.Schema({
  organizationId: { type: mongoose.Schema.Types.ObjectId, ref: 'Organization', required: true, index: true },
  storeId: { type: mongoose.Schema.Types.ObjectId, ref: 'Store', default: null },
  productId: { type: mongoose.Schema.Types.ObjectId, ref: 'Product', default: null },
  lotId: { type: mongoose.Schema.Types.ObjectId, ref: 'InventoryLot', default: null },
  action: { type: String, required: true, enum: RETAIL_AUDIT_ACTIONS },
  stockBucket: { type: String, enum: ['sellable', 'quarantined', 'none'], default: 'none' },
  referenceType: {
    type: String,
    required: true,
    enum: ['quarantine_op', 'transfer_receipt', 'wastage', 'adjustment', 'quick_receive', 'sale', 'customer', 'organization'],
  },
  referenceId: { type: mongoose.Schema.Types.ObjectId, required: true },
  idempotencyKey: { type: String, required: true, trim: true, maxlength: 160 },
  actorId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  actorName: { type: String, required: true },
  actorRole: { type: String, required: true },
  summary: { type: String, required: true, trim: true, maxlength: 300 },
  metadata: { type: mongoose.Schema.Types.Mixed, default: {} },
  at: { type: Date, default: Date.now },
}, { timestamps: { createdAt: true, updatedAt: false } });

schema.index({ organizationId: 1, idempotencyKey: 1 }, { unique: true });
schema.index({ organizationId: 1, referenceType: 1, referenceId: 1, action: 1, lotId: 1 }, { unique: true });
schema.index({ organizationId: 1, storeId: 1, at: -1 });
schema.index({ organizationId: 1, referenceType: 1, referenceId: 1, at: -1 });

function immutableError() {
  return new Error('RetailAuditEvent log is immutable and append-only');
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

export default mongoose.model('RetailAuditEvent', schema);
