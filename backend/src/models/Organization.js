import mongoose from 'mongoose';

export const BUSINESS_TYPES = ['it', 'retail'];

export function resolveBusinessType(org) {
  return org?.businessType === 'retail' ? 'retail' : 'it';
}

const schema = new mongoose.Schema({
  name: { type: String, required: true, trim: true, maxlength: 120 },
  businessType: { type: String, enum: BUSINESS_TYPES, default: 'it' },
  approvalRules: { managerLimitPaise:{type:Number,default:1000000}, procurementLimitPaise:{type:Number,default:10000000} },
  retailApprovalRules: { storeManagerLimitPaise: { type: Number, default: 5000000 } },
  retailLoyaltyRules: {
    enabled: { type: Boolean, default: false },
    paisePerPointEarned: { type: Number, default: 10000, min: 100 },
    pointValuePaise: { type: Number, default: 100, min: 1 },
    minRedeemPoints: { type: Number, default: 10, min: 1 },
    maxRedeemPercentBps: { type: Number, default: 5000, min: 0, max: 10000 },
  },
  currency: { type: String, default: 'INR', enum: ['INR'] },
  timezone: { type: String, default: 'Asia/Kolkata' },
}, { timestamps: true });
export default mongoose.model('Organization', schema);
