import mongoose from 'mongoose';
import { RETAIL_UNITS } from './Product.js';

const lineSchema = new mongoose.Schema({
  productId: { type: mongoose.Schema.Types.ObjectId, ref: 'Product', required: true },
  productName: { type: String, required: true, trim: true },
  sku: { type: String, required: true, trim: true },
  unit: { type: String, required: true, enum: RETAIL_UNITS },
  trackBatchExpiry: { type: Boolean, default: false },
  orderedQty: { type: Number, required: true, min: 0 },
  unitCostPaise: { type: Number, required: true, min: 0 },
  taxRateBps: { type: Number, default: 0, min: 0, max: 10000 },
  lineSubtotalPaise: { type: Number, required: true, min: 0 },
  lineTaxPaise: { type: Number, required: true, min: 0 },
  lineTotalPaise: { type: Number, required: true, min: 0 },
  acceptedQty: { type: Number, default: 0, min: 0 },
  damagedQty: { type: Number, default: 0, min: 0 },
  rejectedQty: { type: Number, default: 0, min: 0 },
});

const historySchema = new mongoose.Schema({
  action: { type: String, required: true },
  actorId: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  actorName: { type: String, required: true },
  actorRole: { type: String, required: true },
  note: { type: String, default: '' },
  at: { type: Date, default: Date.now },
}, { _id: false });

const schema = new mongoose.Schema({
  organizationId: { type: mongoose.Schema.Types.ObjectId, ref: 'Organization', required: true, index: true },
  poNumber: { type: String, required: true, trim: true },
  storeId: { type: mongoose.Schema.Types.ObjectId, ref: 'Store', required: true, index: true },
  storeName: { type: String, required: true, trim: true },
  storeCode: { type: String, required: true, trim: true },
  vendorId: { type: mongoose.Schema.Types.ObjectId, ref: 'Vendor', required: true, index: true },
  vendorName: { type: String, required: true, trim: true },
  status: {
    type: String,
    enum: ['draft', 'pending_approval', 'ordered', 'partially_received', 'received', 'rejected', 'cancelled'],
    default: 'draft',
  },
  sourceType: { type: String, enum: ['manual', 'replenishment'], default: 'manual' },
  approvalRequiredRole: { type: String, enum: ['manager', 'admin'], default: 'manager' },
  expectedDeliveryDate: { type: Date, default: null },
  notes: { type: String, default: '', trim: true, maxlength: 500 },
  items: { type: [lineSchema], required: true },
  subtotalPaise: { type: Number, required: true, min: 0 },
  taxTotalPaise: { type: Number, required: true, min: 0 },
  grandTotalPaise: { type: Number, required: true, min: 0 },
  appliedGrnIds: { type: [{ type: mongoose.Schema.Types.ObjectId, ref: 'GoodsReceipt' }], default: [] },
  createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  createdByName: { type: String, required: true },
  submittedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  submittedByName: { type: String, default: '' },
  submittedAt: { type: Date, default: null },
  decidedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  decidedByName: { type: String, default: '' },
  decidedAt: { type: Date, default: null },
  decisionNote: { type: String, default: '' },
  history: { type: [historySchema], default: [] },
}, { timestamps: true, optimisticConcurrency: true });

schema.index({ organizationId: 1, poNumber: 1 }, { unique: true });
schema.index({ organizationId: 1, storeId: 1, status: 1, createdAt: -1 });

export default mongoose.model('RetailPurchaseOrder', schema);
