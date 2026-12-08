import mongoose from 'mongoose';
import { RETAIL_UNITS } from './Product.js';

const saleLotAllocationSchema = new mongoose.Schema({
  allocKey: { type: String, required: true, trim: true },
  lotId: { type: mongoose.Schema.Types.ObjectId, ref: 'InventoryLot', required: true },
  batchNumber: { type: String, default: '', trim: true },
  expiryDate: { type: String, default: '' },
  qtyMilli: { type: Number, required: true, min: 1 },
  qty: { type: Number, required: true, min: 0.001 },
  unitCostPaise: { type: Number, default: 0, min: 0 },
  opKey: { type: String, required: true, trim: true },
  lotApplied: { type: Boolean, default: false },
  movementDone: { type: Boolean, default: false },
}, { _id: false });

const saleLineSchema = new mongoose.Schema({
  productId: { type: mongoose.Schema.Types.ObjectId, ref: 'Product', required: true },
  productName: { type: String, required: true, trim: true },
  sku: { type: String, required: true, trim: true },
  barcode: { type: String, default: '', trim: true },
  unit: { type: String, required: true, enum: RETAIL_UNITS },
  trackBatchExpiry: { type: Boolean, default: false },
  qty: { type: Number, required: true, min: 0.001 },
  qtyMilli: { type: Number, required: true, min: 1 },
  sellingPricePaise: { type: Number, required: true, min: 0 },
  taxRateBps: { type: Number, default: 0, min: 0, max: 10000 },
  lineTaxablePaise: { type: Number, required: true, min: 0 },
  lineTaxIncludedPaise: { type: Number, required: true, min: 0 },
  lineAmountPaise: { type: Number, required: true, min: 0 },
  lotAllocations: { type: [saleLotAllocationSchema], default: [] },
}, { _id: false });

const schema = new mongoose.Schema({
  organizationId: { type: mongoose.Schema.Types.ObjectId, ref: 'Organization', required: true, index: true },
  storeId: { type: mongoose.Schema.Types.ObjectId, ref: 'Store', required: true, index: true },
  storeName: { type: String, required: true, trim: true },
  storeCode: { type: String, required: true, trim: true },
  billNumber: { type: String, required: true, trim: true },
  idempotencyKey: { type: String, required: true, trim: true, maxlength: 120 },
  payloadHash: { type: String, required: true },
  saleDate: { type: String, required: true },
  paymentMethod: { type: String, enum: ['cash'], default: 'cash', required: true },
  billSubtotalPaise: { type: Number, required: true, min: 0 },
  billTaxPaise: { type: Number, required: true, min: 0 },
  billTotalPaise: { type: Number, required: true, min: 0 },
  customerId: { type: mongoose.Schema.Types.ObjectId, ref: 'Customer', default: null, index: true },
  customerName: { type: String, default: '', trim: true, maxlength: 120 },
  customerMobile: { type: String, default: '', trim: true, maxlength: 20 },
  pointsRedeemed: { type: Number, default: 0, min: 0 },
  loyaltyDiscountPaise: { type: Number, default: 0, min: 0 },
  amountPayablePaise: { type: Number, default: null, min: 0 },
  pointsEarned: { type: Number, default: 0, min: 0 },
  cashTenderedPaise: { type: Number, required: true, min: 0 },
  changeDuePaise: { type: Number, required: true, min: 0 },
  status: { type: String, enum: ['processing', 'completed', 'failed'], default: 'processing', index: true },
  processingStage: {
    type: String,
    enum: [
      'created',
      'redeeming_points',
      'deducting_lots',
      'writing_movements',
      'awarding_loyalty',
      'writing_audit',
      'completed',
    ],
    default: 'created',
  },
  pointsRedeemedDone: { type: Boolean, default: false },
  redeemLedgerDone: { type: Boolean, default: false },
  pointsEarnedDone: { type: Boolean, default: false },
  earnLedgerDone: { type: Boolean, default: false },
  loyaltyFinalized: { type: Boolean, default: false },
  auditDone: { type: Boolean, default: false },
  processingError: { type: String, default: '' },
  retryCount: { type: Number, default: 0, min: 0 },
  cashierId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  cashierName: { type: String, required: true },
  cashierRole: { type: String, required: true },
  items: { type: [saleLineSchema], required: true },
  completedAt: { type: Date, default: null },
}, { timestamps: true });

schema.index({ organizationId: 1, idempotencyKey: 1 }, { unique: true });
schema.index({ organizationId: 1, billNumber: 1 }, { unique: true });
schema.index({ organizationId: 1, storeId: 1, saleDate: 1, status: 1, createdAt: -1 });
schema.index({ organizationId: 1, customerId: 1, storeId: 1, status: 1, createdAt: -1 });
schema.index({ organizationId: 1, createdAt: -1 });

function immutableError() {
  return new Error('Completed or failed RetailSale records are immutable and cannot be modified or deleted');
}

schema.post('init', function trackPersistedStatus(doc) {
  doc._persistedTerminal = doc.status === 'completed' || doc.status === 'failed';
});

schema.pre('save', function blockTerminalSave(next) {
  if (!this.isNew && this._persistedTerminal) {
    return next(immutableError());
  }
  next();
});

schema.post('save', function markPersistedTerminal(doc) {
  if (doc.status === 'completed' || doc.status === 'failed') {
    doc._persistedTerminal = true;
  }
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
  schema.pre(hook, function blockBulkOrQueryMutation(next) {
    next(immutableError());
  });
}

schema.statics.bulkWrite = async function blockSaleBulkWrite() {
  throw immutableError();
};

export default mongoose.model('RetailSale', schema);
