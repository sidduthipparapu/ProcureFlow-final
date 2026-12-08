import mongoose from 'mongoose';
import { RETAIL_UNITS } from './Product.js';

export const ADJUSTMENT_MODES = ['cycle_count', 'manual_delta'];
export const ADJUSTMENT_STATUSES = ['pending_approval', 'processing', 'stale_conflict', 'completed', 'rejected'];
export const ADJUSTMENT_REASONS = [
  'cycle_count_variance',
  'found_stock',
  'opening_balance',
  'shrinkage',
  'theft_or_loss',
  'sampling_or_internal_use',
  'data_correction',
];

const lotSnapshotSchema = new mongoose.Schema({
  lotId: { type: mongoose.Schema.Types.ObjectId, ref: 'InventoryLot', required: true },
  quantityOnHandMilli: { type: Number, required: true, min: 0 },
  status: { type: String, required: true },
}, { _id: false });

const allocationSchema = new mongoose.Schema({
  allocKey: { type: String, required: true },
  opKey: { type: String, required: true },
  lotId: { type: mongoose.Schema.Types.ObjectId, ref: 'InventoryLot', default: null },
  batchNumber: { type: String, default: '' },
  expiryDate: { type: String, default: null },
  qtyMilli: { type: Number, required: true, min: 1 },
  unitCostPaise: { type: Number, required: true, min: 0 },
  lotApplied: { type: Boolean, default: false },
  lotPromoted: { type: Boolean, default: false },
  movementDone: { type: Boolean, default: false },
}, { _id: false });

const lineSchema = new mongoose.Schema({
  lineKey: { type: String, required: true },
  productId: { type: mongoose.Schema.Types.ObjectId, ref: 'Product', required: true },
  productName: { type: String, required: true, trim: true },
  sku: { type: String, required: true, trim: true },
  unit: { type: String, required: true, enum: RETAIL_UNITS },
  trackBatchExpiry: { type: Boolean, default: false },
  targetLotId: { type: mongoose.Schema.Types.ObjectId, ref: 'InventoryLot', default: null },
  batchNumber: { type: String, default: '', trim: true, maxlength: 64 },
  expiryDate: { type: String, default: null },
  expectedNewLotSourceKey: { type: String, default: null },
  snapshotEpoch: { type: Number, default: null },
  expectedQty: { type: Number, default: null },
  expectedQtyMilli: { type: Number, default: null },
  expectedLotSnapshot: { type: [lotSnapshotSchema], default: [] },
  physicalQty: { type: Number, default: null },
  physicalQtyMilli: { type: Number, default: null },
  deltaQty: { type: Number, required: true },
  deltaQtyMilli: { type: Number, required: true },
  unitCostPaise: { type: Number, required: true, min: 0 },
  lineCostImpactPaise: { type: Number, required: true, min: 0 },
  lotAllocations: { type: [allocationSchema], default: [] },
}, { _id: false });

const schema = new mongoose.Schema({
  organizationId: { type: mongoose.Schema.Types.ObjectId, ref: 'Organization', required: true, index: true },
  adjustmentNumber: { type: String, required: true, trim: true },
  storeId: { type: mongoose.Schema.Types.ObjectId, ref: 'Store', required: true, index: true },
  storeName: { type: String, required: true, trim: true },
  storeCode: { type: String, required: true, trim: true },
  mode: { type: String, required: true, enum: ADJUSTMENT_MODES },
  status: { type: String, required: true, enum: ADJUSTMENT_STATUSES, default: 'processing' },
  reasonCode: { type: String, required: true, enum: ADJUSTMENT_REASONS },
  notes: { type: String, default: '', trim: true, maxlength: 500 },
  approvalRequired: { type: Boolean, default: false },
  estimatedCostImpactPaise: { type: Number, default: 0, min: 0 },
  snapshotCapturedAt: { type: Date, default: null },
  conflictDetails: { type: mongoose.Schema.Types.Mixed, default: null },
  lines: { type: [lineSchema], required: true },
  idempotencyKey: { type: String, required: true, trim: true, maxlength: 120 },
  payloadHash: { type: String, required: true },
  approveIdempotencyKey: { type: String, default: null },
  lockToken: { type: String, default: null },
  lockedEpochs: { type: mongoose.Schema.Types.Mixed, default: null },
  auditDone: { type: Boolean, default: false },
  processingStage: {
    type: String,
    enum: ['created', 'applying_lots', 'writing_movements', 'completed'],
    default: 'created',
  },
  processingError: { type: String, default: '' },
  createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  createdByName: { type: String, required: true },
  createdByRole: { type: String, required: true },
  approvedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  approvedByName: { type: String, default: '' },
  approvedAt: { type: Date, default: null },
  rejectedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  rejectedByName: { type: String, default: '' },
  rejectedAt: { type: Date, default: null },
  rejectionReason: { type: String, default: '', trim: true, maxlength: 300 },
  completedAt: { type: Date, default: null },
}, { timestamps: true, optimisticConcurrency: true });

schema.index({ organizationId: 1, adjustmentNumber: 1 }, { unique: true });
schema.index({ organizationId: 1, mode: 1, idempotencyKey: 1 }, { unique: true });
schema.index(
  { organizationId: 1, approveIdempotencyKey: 1 },
  { unique: true, partialFilterExpression: { approveIdempotencyKey: { $type: 'string' } } },
);
schema.index({ organizationId: 1, storeId: 1, status: 1, createdAt: -1 });

export default mongoose.model('StockAdjustment', schema);
