import mongoose from 'mongoose';
const schema = new mongoose.Schema({
  organizationId: { type: mongoose.Schema.Types.ObjectId, ref: 'Organization', required: true },
  name: { type: String, required: true, trim: true, maxlength: 100 },
  nameKey: { type: String, required: true },
}, { timestamps: true });
schema.index({ organizationId: 1, nameKey: 1 }, { unique: true });
export default mongoose.model('Department', schema);
