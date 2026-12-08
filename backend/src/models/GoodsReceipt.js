import mongoose from 'mongoose';
import { RETAIL_UNITS } from './Product.js';

const batchSchema = new mongoose.Schema({
  batchNumber: { type: String, default: '', trim: true, maxlength: 64 },
  mfgDate: { type: String, default: '' },
  expiryDate: { type: String, default: '' },
  acceptedQty: { type: Number, required: true, min: 0 },
  lotId: { type: mongoose.Schema.Types.ObjectId, ref: 'InventoryLot', default: null },
  lotUpserted: { type: Boolean, default: false },
  movementRecorded: { type: Boolean, default: false },
}, { _id: false });

const grnLineSchema = new mongoose.Schema({
  poLineId: {
    type: mongoose.Schema.Types.ObjectId,
    default: null,
    required: function () {
      const parent = typeof this.ownerDocument === 'function' ? this.ownerDocument() : this.parent?.();
      return (parent?.receiptType || 'po_grn') === 'po_grn';
    },
  },
  productId: { type: mongoose.Schema.Types.ObjectId, ref: 'Product', required: true },
  productName: { type: String, required: true, trim: true },
  sku: { type: String, required: true, trim: true },
  unit: { type: String, required: true, enum: RETAIL_UNITS },
  trackBatchExpiry: { type: Boolean, default: false },
  unitCostPaise: { type: Number, required: true, min: 0 },
  taxRateBps: { type: Number, default: 0, min: 0, max: 10000 },
  orderedQtySnapshot: { type: Number, default: 0, min: 0 },
  previouslyProcessedQty: { type: Number, default: 0, min: 0 },
  receivedQty: { type: Number, required: true, min: 0 },
  acceptedQty: { type: Number, required: true, min: 0 },
  damagedQty: { type: Number, default: 0, min: 0 },
  rejectedQty: { type: Number, default: 0, min: 0 },
  discrepancyNote: { type: String, default: '', trim: true, maxlength: 300 },
  batches: { type: [batchSchema], default: [] },
}, { _id: false });

const schema = new mongoose.Schema({
  organizationId: { type: mongoose.Schema.Types.ObjectId, ref: 'Organization', required: true, index: true },
  receiptType: { type: String, enum: ['po_grn', 'quick_receive'], default: 'po_grn', index: true },
  grnNumber: { type: String, required: true, trim: true },
  idempotencyKey: { type: String, required: true, trim: true, maxlength: 120 },
  payloadHash: { type: String, required: true },
  purchaseOrderId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'RetailPurchaseOrder',
    default: null,
    required: function () { return (this.receiptType || 'po_grn') === 'po_grn'; },
    index: true,
  },
  poNumber: {
    type: String,
    default: '',
    trim: true,
    required: function () { return (this.receiptType || 'po_grn') === 'po_grn'; },
  },
  storeId: { type: mongoose.Schema.Types.ObjectId, ref: 'Store', required: true, index: true },
  storeName: { type: String, required: true, trim: true },
  storeCode: { type: String, required: true, trim: true },
  vendorId: { type: mongoose.Schema.Types.ObjectId, ref: 'Vendor', required: true },
  vendorName: { type: String, required: true, trim: true },
  receivedDate: { type: String, required: true },
  deliveryReference: { type: String, default: '', trim: true, maxlength: 80 },
  notes: { type: String, default: '', trim: true, maxlength: 500 },
  totalCostPaise: { type: Number, default: 0, min: 0 },
  status: { type: String, enum: ['processing', 'completed', 'failed'], default: 'processing' },
  processingStage: {
    type: String,
    enum: ['created', 'po_updated', 'lots_upserted', 'movements_recorded', 'completed'],
    default: 'created',
  },
  poUpdated: { type: Boolean, default: false },
  lastError: { type: String, default: '' },
  retryCount: { type: Number, default: 0, min: 0 },
  receivedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  receivedByName: { type: String, required: true },
  items: { type: [grnLineSchema], required: true },
  completedAt: { type: Date, default: null },
}, { timestamps: true });

schema.index({ organizationId: 1, idempotencyKey: 1 }, { unique: true });
schema.index({ organizationId: 1, grnNumber: 1 }, { unique: true });
schema.index({ organizationId: 1, purchaseOrderId: 1, createdAt: -1 });
schema.index({ organizationId: 1, receiptType: 1, storeId: 1, createdAt: -1 });

export default mongoose.model('GoodsReceipt', schema);
