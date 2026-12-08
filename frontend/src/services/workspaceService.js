import { api } from './api.js';
export const createDepartment = data => api('/departments',{method:'POST',body:JSON.stringify(data)});
export const createEmployee = data => api('/employees',{method:'POST',body:JSON.stringify(data)});
export const updateEmployee = (id,data) => api(`/employees/${id}`,{method:'PATCH',body:JSON.stringify(data)});
export const saveBudget = data => api('/budgets',{method:'PUT',body:JSON.stringify(data)});
