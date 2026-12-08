import mongoose from 'mongoose';

const pendingFenceTargetSchema = new mongoose.Schema({
  holderType: { type: String, required: true, trim: true },
  holderId: { type: mongoose.Schema.Types.ObjectId, required: true },
  prevLockToken: { type: String, required: true, trim: true },
  targetEpoch: { type: Number, required: true, min: 1 },
}, { _id: false });

const activeLockSchema = new mongoose.Schema({
  holderType: { type: String, default: null },
  holderId: { type: mongoose.Schema.Types.ObjectId, default: null },
  lockToken: { type: String, default: null },
  lockedEpoch: { type: Number, default: 0 },
  mode: { type: String, enum: ['mutate', 'snapshot', 'fencing_recovery', null], default: null },
  acquiredAt: { type: Date, default: null },
  expiresAt: { type: Date, default: null },
}, { _id: false });

const schema = new mongoose.Schema({
  organizationId: { type: mongoose.Schema.Types.ObjectId, ref: 'Organization', required: true },
  storeId: { type: mongoose.Schema.Types.ObjectId, ref: 'Store', required: true },
  productId: { type: mongoose.Schema.Types.ObjectId, ref: 'Product', required: true },
  mutationEpoch: { type: Number, default: 0, min: 0 },
  pendingFenceTargets: { type: [pendingFenceTargetSchema], default: [] },
  activeLock: { type: activeLockSchema, default: () => ({}) },
}, { timestamps: true });

schema.index({ organizationId: 1, storeId: 1, productId: 1 }, { unique: true });

export default mongoose.model('StockMutationGuard', schema);
