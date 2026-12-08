import mongoose from 'mongoose';

export const LOYALTY_TXN_TYPES = ['earn', 'redeem', 'adjust_add', 'adjust_deduct'];

const schema = new mongoose.Schema({
  organizationId: { type: mongoose.Schema.Types.ObjectId, ref: 'Organization', required: true, index: true },
  storeId: { type: mongoose.Schema.Types.ObjectId, ref: 'Store', default: null, index: true },
  customerId: { type: mongoose.Schema.Types.ObjectId, ref: 'Customer', required: true, index: true },
  saleId: { type: mongoose.Schema.Types.ObjectId, ref: 'RetailSale', default: null },
  billNumber: { type: String, default: '', trim: true },
  idempotencyKey: { type: String, required: true, trim: true, maxlength: 160 },
  payloadHash: { type: String, default: '' },
  type: { type: String, required: true, enum: LOYALTY_TXN_TYPES },
  pointsDelta: { type: Number, required: true },
  balanceAfter: { type: Number, required: true, min: 0 },
  reason: { type: String, default: '', trim: true, maxlength: 300 },
  actorId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  actorName: { type: String, required: true },
  actorRole: { type: String, required: true },
  at: { type: Date, default: Date.now },
}, { timestamps: { createdAt: true, updatedAt: false } });

schema.index({ organizationId: 1, idempotencyKey: 1 }, { unique: true });
schema.index(
  { organizationId: 1, saleId: 1, type: 1 },
  { unique: true, partialFilterExpression: { saleId: { $type: 'objectId' } } },
);
schema.index({ organizationId: 1, customerId: 1, at: -1 });

function immutableError() {
  return new Error('LoyaltyTransaction ledger is immutable and append-only');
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

export default mongoose.model('LoyaltyTransaction', schema);
