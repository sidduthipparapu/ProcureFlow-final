import mongoose from 'mongoose';

const schema = new mongoose.Schema({
  organizationId: { type: mongoose.Schema.Types.ObjectId, ref: 'Organization', required: true, index: true },
  name: { type: String, required: true, trim: true, maxlength: 100 },
  nameKey: { type: String, required: true, lowercase: true, trim: true },
  code: { type: String, required: true, trim: true, uppercase: true, maxlength: 24 },
  codeKey: { type: String, required: true, uppercase: true, trim: true },
  address: { type: String, default: '', trim: true, maxlength: 250 },
  city: { type: String, default: '', trim: true, maxlength: 80 },
  phone: { type: String, default: '', trim: true, maxlength: 30 },
  email: { type: String, default: '', trim: true, lowercase: true, maxlength: 150 },
  active: { type: Boolean, default: true },
}, { timestamps: true });

schema.index({ organizationId: 1, codeKey: 1 }, { unique: true });
schema.index({ organizationId: 1, active: 1, name: 1 });

export default mongoose.model('Store', schema);
