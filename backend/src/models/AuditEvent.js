import mongoose from 'mongoose';
const schema=new mongoose.Schema({organizationId:{type:mongoose.Schema.Types.ObjectId,required:true},actor:String,role:String,action:String,detail:String,at:{type:Date,default:Date.now}});
schema.index({organizationId:1,at:-1});
export default mongoose.model('AuditEvent',schema);
