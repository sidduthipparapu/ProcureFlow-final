import mongoose from 'mongoose';

const schema = new mongoose.Schema({
  organizationId: { type: mongoose.Schema.Types.ObjectId, ref: 'Organization', required: true },
  key: { type: String, required: true, enum: ['po', 'grn', 'adj', 'trf', 'trc', 'wst', 'qrn'] },
  year: { type: Number, required: true },
  seq: { type: Number, default: 0, min: 0 },
}, { timestamps: true });

schema.index({ organizationId: 1, key: 1, year: 1 }, { unique: true });

export default mongoose.model('RetailSequence', schema);
