import mongoose from 'mongoose';
const schema = new mongoose.Schema({
  organizationId: { type: mongoose.Schema.Types.ObjectId, ref: 'Organization', required: true, index: true },
  departmentId: { type: mongoose.Schema.Types.ObjectId, ref: "Department", default: null },
  storeIds: { type: [{ type: mongoose.Schema.Types.ObjectId, ref: 'Store' }], default: [] },
  name: { type: String, required: true, trim: true, maxlength: 100 },
  email: { type: String, required: true, unique: true, lowercase: true, trim: true },
  avatar: { type: String, default: '' },
  sessionVersion: { type: Number, default: 0, min: 0 },
  passwordHash: { type: String, required: true, select: false },
  role: { type: String, enum: ['admin', 'manager', 'procurement', 'employee'], default: 'employee' },
  active: { type: Boolean, default: true },
}, { timestamps: true });
schema.index({ organizationId: 1, storeIds: 1 });
export default mongoose.model('User', schema);
