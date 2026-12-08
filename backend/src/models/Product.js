import mongoose from 'mongoose';

export const RETAIL_UNITS = ['pcs', 'kg', 'g', 'l', 'ml', 'pack', 'box', 'dozen', 'bottle', 'bag', 'carton', 'tray', 'bunch'];

const schema = new mongoose.Schema({
  organizationId: { type: mongoose.Schema.Types.ObjectId, ref: 'Organization', required: true, index: true },
  name: { type: String, required: true, trim: true, maxlength: 140 },
  nameKey: { type: String, required: true, lowercase: true, trim: true },
  sku: { type: String, required: true, trim: true, uppercase: true, maxlength: 40 },
  skuKey: { type: String, required: true, uppercase: true, trim: true },
  barcode: { type: String, trim: true, maxlength: 64, default: undefined },
  category: { type: String, required: true, trim: true, maxlength: 80 },
  categoryKey: { type: String, required: true, lowercase: true, trim: true },
  brand: { type: String, default: '', trim: true, maxlength: 80 },
  unit: { type: String, required: true, enum: RETAIL_UNITS, default: 'pcs' },
  purchasePricePaise: { type: Number, required: true, min: 0 },
  sellingPricePaise: { type: Number, required: true, min: 0 },
  taxRateBps: { type: Number, default: 0, min: 0, max: 10000 },
  reorderThreshold: { type: Number, default: 0, min: 0 },
  trackBatchExpiry: { type: Boolean, default: false },
  active: { type: Boolean, default: true },
}, { timestamps: true });

schema.index({ organizationId: 1, skuKey: 1 }, { unique: true });
schema.index(
  { organizationId: 1, barcode: 1 },
  { unique: true, partialFilterExpression: { barcode: { $type: 'string', $gt: '' } } },
);
schema.index({ organizationId: 1, categoryKey: 1, active: 1 });

export default mongoose.model('Product', schema);
