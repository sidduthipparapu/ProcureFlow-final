import mongoose from 'mongoose';
const schema=new mongoose.Schema({organizationId:{type:mongoose.Schema.Types.ObjectId,required:true},userId:{type:mongoose.Schema.Types.ObjectId,required:true},eventId:{type:String,required:true}},{timestamps:true});
schema.index({organizationId:1,userId:1,eventId:1},{unique:true});
export default mongoose.model('NotificationRead',schema);
