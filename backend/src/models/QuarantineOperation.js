import mongoose from 'mongoose';

export const QUARANTINE_ACTIONS = ['quarantine_full', 'quarantine_split', 'release'];
export const QUARANTINE_REASONS = ['near_expiry', 'expired', 'damaged_on_shelf', 'damaged_in_transit', 'recall', 'quality_hold'];

const schema = new mongoose.Schema({
  organizationId: { type: mongoose.Schema.Types.ObjectId, ref: 'Organization', required: true, index: true },
  operationNumber: { type: String, required: true, trim: true },
  storeId: { type: mongoose.Schema.Types.ObjectId, ref: 'Store', required: true, index: true },
  productId: { type: mongoose.Schema.Types.ObjectId, ref: 'Product', required: true },
  lotId: { type: mongoose.Schema.Types.ObjectId, ref: 'InventoryLot', required: true },
  childLotId: { type: mongoose.Schema.Types.ObjectId, ref: 'InventoryLot', default: null },
  childSourceLineKey: { type: String, default: '0' },
  action: { type: String, required: true, enum: QUARANTINE_ACTIONS },
  quantityMilli: { type: Number, required: true, min: 1 },
  reason: { type: String, default: 'quality_hold', trim: true, maxlength: 120 },
  notes: { type: String, default: '', trim: true, maxlength: 300 },
  idempotencyKey: { type: String, required: true, trim: true, maxlength: 120 },
  payloadHash: { type: String, required: true },
  opKey: { type: String, required: true },
  status: { type: String, enum: ['processing', 'completed'], default: 'processing' },
  lotUpdated: { type: Boolean, default: false },
  childLotCreated: { type: Boolean, default: false },
  childLotPromoted: { type: Boolean, default: false },
  movementsDone: { type: Boolean, default: false },
  auditDone: { type: Boolean, default: false },
  lockToken: { type: String, default: null },
  lockedEpoch: { type: Number, default: null },
  processingError: { type: String, default: '' },
  actorId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  actorName: { type: String, required: true },
  actorRole: { type: String, required: true },
  completedAt: { type: Date, default: null },
}, { timestamps: true });

schema.index({ organizationId: 1, operationNumber: 1 }, { unique: true });
schema.index({ organizationId: 1, action: 1, idempotencyKey: 1 }, { unique: true });
schema.index({ organizationId: 1, idempotencyKey: 1 }, { unique: true });
schema.index({ organizationId: 1, lotId: 1, createdAt: -1 });

export default mongoose.model('QuarantineOperation', schema);
