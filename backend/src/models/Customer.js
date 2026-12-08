import mongoose from 'mongoose';

const appliedLoyaltyOpSchema = new mongoose.Schema({
  key: { type: String, required: true, trim: true, maxlength: 160 },
  saleId: { type: mongoose.Schema.Types.ObjectId, ref: 'RetailSale', default: null },
  type: { type: String, required: true, enum: ['redeem', 'earn', 'adjust_add', 'adjust_deduct'] },
  pointsDelta: { type: Number, required: true },
  payloadHash: { type: String, default: '' },
  status: { type: String, enum: ['pending', 'finalized'], default: 'pending' },
  at: { type: Date, default: Date.now },
}, { _id: false });

const schema = new mongoose.Schema({
  organizationId: { type: mongoose.Schema.Types.ObjectId, ref: 'Organization', required: true, index: true },
  name: { type: String, required: true, trim: true, maxlength: 120 },
  nameKey: { type: String, required: true, lowercase: true, trim: true },
  mobile: { type: String, required: true, trim: true, maxlength: 20 },
  mobileKey: { type: String, required: true, trim: true, maxlength: 20 },
  notes: { type: String, default: '', trim: true, maxlength: 300 },
  active: { type: Boolean, default: true },
  pointsBalance: { type: Number, default: 0, min: 0 },
  lifetimeEarnedPoints: { type: Number, default: 0, min: 0 },
  lifetimeRedeemedPoints: { type: Number, default: 0, min: 0 },
  appliedLoyaltyOps: { type: [appliedLoyaltyOpSchema], default: [] },
  createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  createdByName: { type: String, required: true },
}, { timestamps: true });

schema.index({ organizationId: 1, mobileKey: 1 }, { unique: true });
schema.index({ organizationId: 1, nameKey: 1, active: 1 });
schema.index({ organizationId: 1, 'appliedLoyaltyOps.key': 1 }, { sparse: true });

export default mongoose.model('Customer', schema);
