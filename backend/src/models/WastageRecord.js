import mongoose from 'mongoose';
import { RETAIL_UNITS } from './Product.js';

export const WASTAGE_REASONS = [
  'expired',
  'spoiled',
  'damaged',
  'broken_packaging',
  'quality_rejection',
  'pest_or_contamination',
  'recall_disposal',
];

const wastageLineSchema = new mongoose.Schema({
  lineKey: { type: String, required: true },
  opKey: { type: String, required: true },
  lotId: { type: mongoose.Schema.Types.ObjectId, ref: 'InventoryLot', required: true },
  productId: { type: mongoose.Schema.Types.ObjectId, ref: 'Product', required: true },
  productName: { type: String, required: true, trim: true },
  sku: { type: String, required: true, trim: true },
  unit: { type: String, required: true, enum: RETAIL_UNITS },
  sourceBucket: { type: String, enum: ['sellable', 'quarantined'], required: true },
  batchNumber: { type: String, default: '' },
  expiryDate: { type: String, default: null },
  qtyMilli: { type: Number, required: true, min: 1 },
  quantity: { type: Number, required: true, min: 0 },
  unitCostPaise: { type: Number, required: true, min: 0 },
  lineCostPaise: { type: Number, required: true, min: 0 },
  lotDeducted: { type: Boolean, default: false },
  movementDone: { type: Boolean, default: false },
}, { _id: false });

const schema = new mongoose.Schema({
  organizationId: { type: mongoose.Schema.Types.ObjectId, ref: 'Organization', required: true, index: true },
  wastageNumber: { type: String, required: true, trim: true },
  storeId: { type: mongoose.Schema.Types.ObjectId, ref: 'Store', required: true, index: true },
  storeName: { type: String, required: true, trim: true },
  storeCode: { type: String, required: true, trim: true },
  status: {
    type: String,
    enum: ['pending_approval', 'processing', 'completed', 'rejected'],
    default: 'processing',
  },
  reason: { type: String, required: true, enum: WASTAGE_REASONS },
  notes: { type: String, default: '', trim: true, maxlength: 500 },
  totalCostPaise: { type: Number, required: true, min: 0 },
  lines: { type: [wastageLineSchema], required: true },
  idempotencyKey: { type: String, required: true, trim: true, maxlength: 120 },
  payloadHash: { type: String, required: true },
  approveIdempotencyKey: { type: String, default: null },
  lockToken: { type: String, default: null },
  lockedEpochs: { type: mongoose.Schema.Types.Mixed, default: null },
  auditDone: { type: Boolean, default: false },
  processingStage: {
    type: String,
    enum: ['created', 'deducting_lots', 'writing_movements', 'completed'],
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
}, { timestamps: true });

schema.index({ organizationId: 1, wastageNumber: 1 }, { unique: true });
schema.index({ organizationId: 1, idempotencyKey: 1 }, { unique: true });
schema.index(
  { organizationId: 1, approveIdempotencyKey: 1 },
  { unique: true, partialFilterExpression: { approveIdempotencyKey: { $type: 'string' } } },
);
schema.index({ organizationId: 1, storeId: 1, status: 1, createdAt: -1 });

export default mongoose.model('WastageRecord', schema);
