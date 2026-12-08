import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../services/api.js';
export function useWorkspaceData(path) {
  const [result,setResult] = useState({path:null,data:[],loading:true,error:''});
  const sequence=useRef(0);
  const reload = useCallback(async () => {
    const token=++sequence.current;
    if (!path) { setResult({path,data:[],loading:false,error:''}); return; }
    setResult(prev=>({path,data:prev.path===path?prev.data:[],loading:true,error:''}));
    try { const data=await api(path);
      const analytics=/^\/analytics(?:[/?]|$)/.test(path);
      const retailDashboard=/^\/retail\/dashboard(?:[/?]|$)/.test(path);
      const valid = analytics
        ? Boolean(data?.budget && Array.isArray(data.rows) && Array.isArray(data.departments) && Array.isArray(data.trend) && Array.isArray(data.vendors) && data.metrics)
        : retailDashboard
          ? Boolean(data && typeof data === 'object' && !Array.isArray(data) && typeof data.totalStores === 'number')
          : Array.isArray(data);
      if (!valid) throw new Error('Unexpected server data. Retry the request.');
      if(token===sequence.current)setResult({path,data,loading:false,error:''}); }
    catch(e) { if(token===sequence.current)setResult(prev=>({path,data:prev.path===path?prev.data:[],loading:false,error:e.message})); }
  },[path]);
  useEffect(()=>{reload();return()=>{sequence.current++;};},[reload]);
  // Refresh live account and request names when another tab changes a profile.
  useEffect(()=>{
    if(!path||!/^\/(employees|purchase-requests|sourcing|analytics|retail\/stores|retail\/products|retail\/team|retail\/dashboard|retail\/vendors|retail\/purchase-orders|retail\/grns|retail\/quick-receipts)(?:[/?]|$)/.test(path))return;
    const refresh=()=>{if(document.visibilityState==='visible')reload();};
    window.addEventListener('focus',refresh);
    return()=>window.removeEventListener('focus',refresh);
  },[path,reload]);
  return {...(result.path===path?result:{data:[],loading:!!path,error:''}),reload};
}
