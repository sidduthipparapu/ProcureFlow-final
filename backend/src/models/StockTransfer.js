import mongoose from 'mongoose';
import { RETAIL_UNITS } from './Product.js';

export const TRANSFER_STATUSES = [
  'draft',
  'pending_approval',
  'approved',
  'dispatching',
  'in_transit',
  'received',
  'received_with_variance',
  'cancelled',
];

const dispatchedLotSchema = new mongoose.Schema({
  lotAllocKey: { type: String, required: true },
  opKey: { type: String, required: true },
  sourceLotId: { type: mongoose.Schema.Types.ObjectId, ref: 'InventoryLot', required: true },
  batchNumber: { type: String, default: '' },
  expiryDate: { type: String, default: null },
  unitCostPaise: { type: Number, required: true, min: 0 },
  qtyMilli: { type: Number, required: true, min: 1 },
  receivedGoodMilli: { type: Number, default: 0, min: 0 },
  receivedDamagedMilli: { type: Number, default: 0, min: 0 },
  shortageMilli: { type: Number, default: 0, min: 0 },
  sourceDeducted: { type: Boolean, default: false },
  sourceMovementDone: { type: Boolean, default: false },
}, { _id: false });

const transferItemSchema = new mongoose.Schema({
  lineKey: { type: String, required: true },
  productId: { type: mongoose.Schema.Types.ObjectId, ref: 'Product', required: true },
  productName: { type: String, required: true, trim: true },
  sku: { type: String, required: true, trim: true },
  unit: { type: String, required: true, enum: RETAIL_UNITS },
  trackBatchExpiry: { type: Boolean, default: false },
  requestedQty: { type: Number, required: true, min: 0 },
  requestedQtyMilli: { type: Number, required: true, min: 1 },
  dispatchedQty: { type: Number, default: 0, min: 0 },
  dispatchedQtyMilli: { type: Number, default: 0, min: 0 },
  cumulativeReceivedQty: { type: Number, default: 0, min: 0 },
  cumulativeReceivedQtyMilli: { type: Number, default: 0, min: 0 },
  cumulativeDamagedQty: { type: Number, default: 0, min: 0 },
  cumulativeDamagedQtyMilli: { type: Number, default: 0, min: 0 },
  cumulativeShortageQty: { type: Number, default: 0, min: 0 },
  cumulativeShortageQtyMilli: { type: Number, default: 0, min: 0 },
  dispatchedLots: { type: [dispatchedLotSchema], default: [] },
}, { _id: false });

const schema = new mongoose.Schema({
  organizationId: { type: mongoose.Schema.Types.ObjectId, ref: 'Organization', required: true, index: true },
  transferNumber: { type: String, required: true, trim: true },
  sourceStoreId: { type: mongoose.Schema.Types.ObjectId, ref: 'Store', required: true, index: true },
  sourceStoreName: { type: String, required: true, trim: true },
  sourceStoreCode: { type: String, required: true, trim: true },
  destinationStoreId: { type: mongoose.Schema.Types.ObjectId, ref: 'Store', required: true, index: true },
  destinationStoreName: { type: String, required: true, trim: true },
  destinationStoreCode: { type: String, required: true, trim: true },
  status: { type: String, enum: TRANSFER_STATUSES, default: 'pending_approval', index: true },
  items: { type: [transferItemSchema], required: true },
  appliedReceiptIds: { type: [{ type: mongoose.Schema.Types.ObjectId, ref: 'TransferReceipt' }], default: [] },
  createIdempotencyKey: { type: String, default: null },
  createPayloadHash: { type: String, default: '' },
  dispatchIdempotencyKey: { type: String, default: null },
  dispatchPayloadHash: { type: String, default: '' },
  dispatchStage: {
    type: String,
    enum: ['none', 'deducting_lots', 'writing_movements', 'dispatched'],
    default: 'none',
  },
  lockToken: { type: String, default: null },
  lockedEpochs: { type: mongoose.Schema.Types.Mixed, default: null },
  processingError: { type: String, default: '' },
  notes: { type: String, default: '', trim: true, maxlength: 500 },
  requestedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  requestedByName: { type: String, required: true },
  requestedByRole: { type: String, required: true },
  approvedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  approvedByName: { type: String, default: '' },
  approvedAt: { type: Date, default: null },
  dispatchedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  dispatchedByName: { type: String, default: '' },
  dispatchedAt: { type: Date, default: null },
  closedAt: { type: Date, default: null },
  cancelledBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  cancelledByName: { type: String, default: '' },
  cancelledAt: { type: Date, default: null },
  cancelReason: { type: String, default: '', trim: true, maxlength: 300 },
}, { timestamps: true, optimisticConcurrency: true });

schema.index({ organizationId: 1, transferNumber: 1 }, { unique: true });
schema.index(
  { organizationId: 1, createIdempotencyKey: 1 },
  { unique: true, partialFilterExpression: { createIdempotencyKey: { $type: 'string' } } },
);
schema.index(
  { organizationId: 1, dispatchIdempotencyKey: 1 },
  { unique: true, partialFilterExpression: { dispatchIdempotencyKey: { $type: 'string' } } },
);
schema.index({ organizationId: 1, sourceStoreId: 1, status: 1, createdAt: -1 });
schema.index({ organizationId: 1, destinationStoreId: 1, status: 1, createdAt: -1 });

export default mongoose.model('StockTransfer', schema);
