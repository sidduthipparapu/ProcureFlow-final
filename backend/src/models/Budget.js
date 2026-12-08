import mongoose from 'mongoose';
const month = new mongoose.Schema({
  allocatedPaise: { type: Number, default: 0, min: 0 },
  committedPaise: { type: Number, default: 0, min: 0 },
  actualPaise: { type: Number, default: 0, min: 0 },
}, { _id: false });
// Requests live in the same budget document so approval and reservation are atomic
// on the local standalone MongoDB server (no replica set required).
const event = new mongoose.Schema({ action:String, actorName:String, actorRole:String, note:String, at:Date }, {_id:false});
const quotation = new mongoose.Schema({
  vendorId:{type:mongoose.Schema.Types.ObjectId,required:true}, vendorName:String,
  unitPricePaise:Number, amountPaise:Number, deliveryDays:Number, warrantyMonths:Number,
  note:String, createdAt:Date,
});
const order = new mongoose.Schema({
  quotationId:mongoose.Schema.Types.ObjectId, vendorId:mongoose.Schema.Types.ObjectId, vendorName:String,
  unitPricePaise:Number, amountPaise:Number, quantity:Number, selectionReason:String,
  expectedDelivery:Date, createdAt:Date, deliveredAt:Date,
  status:{type:String,enum:['ordered','delivered'],default:'ordered'},
},{_id:false});
const invoice = new mongoose.Schema({
  number:{type:String,required:true}, amountPaise:{type:Number,required:true},
  issuedOn:{type:String,required:true}, recordedAt:Date, recordedBy:String,
  status:{type:String,enum:['unpaid','paid'],default:'unpaid'}, paidAt:Date, paymentReference:String,
},{_id:false});
const purchase = new mongoose.Schema({
  requesterId:{type:mongoose.Schema.Types.ObjectId,required:true}, requesterName:String,
  title:{type:String,required:true}, justification:{type:String,required:true}, quantity:Number,
  unitPricePaise:Number, amountPaise:Number, month:Number, priority:String,
  status:{type:String,enum:['pending','approved','rejected'],default:'pending'},
  approvalRoles:[String], approvalIndex:{type:Number,default:0}, history:[event],
  submittedAt:Date, quotations:{type:[quotation],default:[]}, order:{type:order,default:undefined}, invoice:{type:invoice,default:undefined},
});
const schema = new mongoose.Schema({
  organizationId: { type: mongoose.Schema.Types.ObjectId, ref: 'Organization', required: true },
  departmentId: { type: mongoose.Schema.Types.ObjectId, ref: 'Department', required: true },
  year: { type: Number, required: true },
  annualAmountPaise: { type: Number, required: true, min: 0 },
  requests: { type:[purchase], default:[] },
  months: { type: [month], required: true, default: () => Array.from({ length: 12 }, () => ({})) },
}, { timestamps: true, optimisticConcurrency: true });
schema.index({ organizationId: 1, departmentId: 1, year: 1 }, { unique: true });
export default mongoose.model('Budget', schema);
