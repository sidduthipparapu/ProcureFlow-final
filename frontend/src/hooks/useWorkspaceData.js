import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../services/api.js';

const FOCUS_REFRESH_RE = /^\/(employees|purchase-requests|sourcing|analytics|retail\/stores|retail\/products|retail\/team|retail\/dashboard|retail\/vendors|retail\/purchase-orders|retail\/grns|retail\/quick-receipts|retail\/reports\/overview)(?:[/?]|$)/;

export function isValidWorkspacePayload(path, data) {
  if (!path) return false;
  if (/^\/analytics(?:[/?]|$)/.test(path)) {
    return Boolean(data?.budget && Array.isArray(data.rows) && Array.isArray(data.departments) && Array.isArray(data.trend) && Array.isArray(data.vendors) && data.metrics);
  }
  if (/^\/retail\/dashboard(?:[/?]|$)/.test(path)) {
    return Boolean(data && typeof data === 'object' && !Array.isArray(data) && typeof data.totalStores === 'number');
  }
  if (/^\/retail\/reports\/overview(?:[/?]|$)/.test(path)) {
    return Boolean(
      data
      && typeof data === 'object'
      && !Array.isArray(data)
      && data.range
      && typeof data.range.startDate === 'string'
      && data.salesSummary
      && typeof data.salesSummary.billsCount === 'number'
      && Array.isArray(data.salesByDay)
      && Array.isArray(data.bestSellingProducts)
      && data.purchaseSummary
      && data.stockSummary
      && Array.isArray(data.lowStockItems),
    );
  }
  return Array.isArray(data);
}

export function shouldRefreshWorkspaceOnFocus(path) {
  return Boolean(path && FOCUS_REFRESH_RE.test(path));
}

export function useWorkspaceData(path) {
  const [result,setResult] = useState({path:null,data:[],loading:true,error:''});
  const sequence=useRef(0);
  const reload = useCallback(async () => {
    const token=++sequence.current;
    if (!path) { setResult({path,data:[],loading:false,error:''}); return; }
    setResult(prev=>({path,data:prev.path===path?prev.data:[],loading:true,error:''}));
    try { const data=await api(path);
      if (!isValidWorkspacePayload(path, data)) throw new Error('Unexpected server data. Retry the request.');
      if(token===sequence.current)setResult({path,data,loading:false,error:''}); }
    catch(e) { if(token===sequence.current)setResult(prev=>({path,data:prev.path===path?prev.data:[],loading:false,error:e.message})); }
  },[path]);
  useEffect(()=>{reload();return()=>{sequence.current++;};},[reload]);
  // Refresh live account and request names when another tab changes a profile.
  useEffect(()=>{
    if(!shouldRefreshWorkspaceOnFocus(path))return;
    const refresh=()=>{if(document.visibilityState==='visible')reload();};
    window.addEventListener('focus',refresh);
    return()=>window.removeEventListener('focus',refresh);
  },[path,reload]);
  return {...(result.path===path?result:{data:[],loading:!!path,error:''}),reload};
}
