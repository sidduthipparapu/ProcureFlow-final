import { recordList } from '../utils/recordLists.js';
import User from '../models/User.js';
// Resolve current display names by stable user IDs. Historical event actor names remain snapshots.
export async function requesterNames(org,requests) {
  const ids=[...new Set(recordList(requests).map(r=>String(r.requesterId||'')).filter(id=>/^[a-f\d]{24}$/i.test(id)))];
  if(!ids.length)return new Map();
  const users=await User.find({organizationId:org,_id:{$in:ids}}).select('name').lean();
  return new Map(users.map(u=>[String(u._id),u.name]));
}
