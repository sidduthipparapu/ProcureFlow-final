import mongoose from 'mongoose';
const schema=new mongoose.Schema({
  organizationId:{type:mongoose.Schema.Types.ObjectId,required:true,index:true},
  name:{type:String,required:true},nameKey:{type:String,required:true},category:String,
  email:String,phone:String,active:{type:Boolean,default:true},
},{timestamps:true});
schema.index({organizationId:1,nameKey:1},{unique:true});
export default mongoose.model('Vendor',schema);
