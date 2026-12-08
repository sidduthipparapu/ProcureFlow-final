import mongoose from 'mongoose';
import { RETAIL_UNITS } from './Product.js';

const receiptLotAllocSchema = new mongoose.Schema({
  allocKey: { type: String, required: true },
  lotAllocKey: { type: String, required: true },
  sourceLotId: { type: mongoose.Schema.Types.ObjectId, ref: 'InventoryLot', required: true },
  batchNumber: { type: String, default: '' },
  expiryDate: { type: String, default: null },
  unitCostPaise: { type: Number, required: true, min: 0 },
  goodQtyMilli: { type: Number, default: 0, min: 0 },
  damagedQtyMilli: { type: Number, default: 0, min: 0 },
  shortageMilli: { type: Number, default: 0, min: 0 },
  activeSourceLineKey: { type: String, default: null },
  quarantinedSourceLineKey: { type: String, default: null },
  activeLotCreated: { type: Boolean, default: false },
  activeLotPromoted: { type: Boolean, default: false },
  activeLotId: { type: mongoose.Schema.Types.ObjectId, ref: 'InventoryLot', default: null },
  activeMovementDone: { type: Boolean, default: false },
  quarantinedLotCreated: { type: Boolean, default: false },
  quarantinedLotPromoted: { type: Boolean, default: false },
  quarantinedLotId: { type: mongoose.Schema.Types.ObjectId, ref: 'InventoryLot', default: null },
  quarantinedMovementDone: { type: Boolean, default: false },
  damagedAuditDone: { type: Boolean, default: false },
  shortageAuditDone: { type: Boolean, default: false },
}, { _id: false });

const receiptItemSchema = new mongoose.Schema({
  lineKey: { type: String, required: true },
  productId: { type: mongoose.Schema.Types.ObjectId, ref: 'Product', required: true },
  productName: { type: String, required: true, trim: true },
  sku: { type: String, required: true, trim: true },
  unit: { type: String, required: true, enum: RETAIL_UNITS },
  receivedQty: { type: Number, default: 0, min: 0 },
  receivedQtyMilli: { type: Number, default: 0, min: 0 },
  damagedQty: { type: Number, default: 0, min: 0 },
  damagedQtyMilli: { type: Number, default: 0, min: 0 },
  shortageQty: { type: Number, default: 0, min: 0 },
  shortageQtyMilli: { type: Number, default: 0, min: 0 },
  notes: { type: String, default: '', trim: true, maxlength: 300 },
  lotAllocations: { type: [receiptLotAllocSchema], default: [] },
}, { _id: false });

const schema = new mongoose.Schema({
  organizationId: { type: mongoose.Schema.Types.ObjectId, ref: 'Organization', required: true, index: true },
  receiptNumber: { type: String, required: true, trim: true },
  transferId: { type: mongoose.Schema.Types.ObjectId, ref: 'StockTransfer', required: true, index: true },
  transferNumber: { type: String, required: true, trim: true },
  sourceStoreId: { type: mongoose.Schema.Types.ObjectId, ref: 'Store', required: true },
  sourceStoreCode: { type: String, required: true },
  destinationStoreId: { type: mongoose.Schema.Types.ObjectId, ref: 'Store', required: true, index: true },
  destinationStoreCode: { type: String, required: true },
  idempotencyKey: { type: String, required: true, trim: true, maxlength: 120 },
  payloadHash: { type: String, required: true },
  receivedDate: { type: String, required: true },
  status: { type: String, enum: ['created', 'processing', 'completed', 'failed'], default: 'processing' },
  processingStage: {
    type: String,
    enum: ['created', 'transfer_updated', 'applying_lots', 'writing_movements', 'completed'],
    default: 'created',
  },
  transferUpdated: { type: Boolean, default: false },
  auditDone: { type: Boolean, default: false },
  lockToken: { type: String, default: null },
  lockedEpochs: { type: mongoose.Schema.Types.Mixed, default: null },
  retryCount: { type: Number, default: 0, min: 0 },
  lastError: { type: String, default: '' },
  receivedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  receivedByName: { type: String, required: true },
  receivedByRole: { type: String, required: true },
  notes: { type: String, default: '', trim: true, maxlength: 500 },
  items: { type: [receiptItemSchema], required: true },
  completedAt: { type: Date, default: null },
}, { timestamps: true });

schema.index({ organizationId: 1, receiptNumber: 1 }, { unique: true });
schema.index({ organizationId: 1, transferId: 1, idempotencyKey: 1 }, { unique: true });
schema.index({ organizationId: 1, idempotencyKey: 1 }, { unique: true });
schema.index({ organizationId: 1, destinationStoreId: 1, createdAt: -1 });

export default mongoose.model('TransferReceipt', schema);
