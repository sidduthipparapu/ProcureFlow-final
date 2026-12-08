import mongoose from 'mongoose';
import { RETAIL_UNITS } from './Product.js';

export const LOT_SOURCE_TYPES = ['grn', 'adjustment', 'transfer', 'quarantine_split'];
export const LOT_STATUSES = ['pending_grn', 'pending_commit', 'active', 'depleted', 'quarantined'];

const appliedDeductionSchema = new mongoose.Schema({
  key: { type: String, required: true, trim: true },
  refType: { type: String, required: true, trim: true },
  refId: { type: mongoose.Schema.Types.ObjectId, required: true },
  qtyMilli: { type: Number, required: true, min: 1 },
  childLotId: { type: mongoose.Schema.Types.ObjectId, default: null },
  status: { type: String, enum: ['pending', 'finalized'], default: 'pending' },
  at: { type: Date, default: Date.now },
}, { _id: false });

const schema = new mongoose.Schema({
  organizationId: { type: mongoose.Schema.Types.ObjectId, ref: 'Organization', required: true, index: true },
  storeId: { type: mongoose.Schema.Types.ObjectId, ref: 'Store', required: true, index: true },
  productId: { type: mongoose.Schema.Types.ObjectId, ref: 'Product', required: true, index: true },
  sourceType: { type: String, enum: LOT_SOURCE_TYPES, default: 'grn', required: true },
  sourceRefId: { type: mongoose.Schema.Types.ObjectId, default: null },
  sourceGrnId: { type: mongoose.Schema.Types.ObjectId, ref: 'GoodsReceipt', default: null },
  sourceLineKey: { type: String, required: true },
  parentLotId: { type: mongoose.Schema.Types.ObjectId, ref: 'InventoryLot', default: null },
  isFencePlaceholder: { type: Boolean, default: false },
  fenceEpoch: { type: Number, default: 0, min: 0 },
  batchNumber: { type: String, default: '', trim: true, maxlength: 64 },
  mfgDate: { type: Date, default: null },
  expiryDate: { type: Date, default: null },
  unit: { type: String, required: true, enum: RETAIL_UNITS },
  unitCostPaise: { type: Number, required: true, min: 0 },
  initialQty: { type: Number, required: true, min: 0 },
  quantityOnHand: { type: Number, required: true, min: 0 },
  initialQtyMilli: { type: Number, required: true, min: 0 },
  quantityOnHandMilli: { type: Number, required: true, min: 0 },
  receivedAt: { type: Date, required: true },
  status: {
    type: String,
    enum: LOT_STATUSES,
    default: 'pending_grn',
    index: true,
  },
  appliedDeductions: { type: [appliedDeductionSchema], default: [] },
  quarantinedAt: { type: Date, default: null },
  quarantinedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  quarantineReason: { type: String, default: '', trim: true, maxlength: 120 },
  quarantineNotes: { type: String, default: '', trim: true, maxlength: 300 },
}, { timestamps: true });

schema.pre('validate', function syncMilliDefaults(next) {
  if (this.initialQtyMilli === undefined || this.initialQtyMilli === null) {
    this.initialQtyMilli = Math.round(Number(this.initialQty || 0) * 1000);
  }
  if (this.quantityOnHandMilli === undefined || this.quantityOnHandMilli === null) {
    this.quantityOnHandMilli = Math.round(Number(this.quantityOnHand || 0) * 1000);
  }
  if (!this.sourceRefId && this.sourceGrnId) {
    this.sourceRefId = this.sourceGrnId;
  }
  next();
});

schema.index(
  { organizationId: 1, sourceGrnId: 1, sourceLineKey: 1 },
  { unique: true, partialFilterExpression: { sourceGrnId: { $type: 'objectId' } } },
);
schema.index(
  { organizationId: 1, sourceType: 1, sourceRefId: 1, sourceLineKey: 1 },
  { unique: true, partialFilterExpression: { sourceRefId: { $type: 'objectId' } } },
);
schema.index({ organizationId: 1, storeId: 1, productId: 1, status: 1, expiryDate: 1, receivedAt: 1 });
schema.index({ organizationId: 1, storeId: 1, status: 1, expiryDate: 1 });
schema.index({ organizationId: 1, 'appliedDeductions.key': 1 }, { sparse: true });

export default mongoose.model('InventoryLot', schema);
