import { api } from './api.js';
export const login = data => api('/auth/login', { method: 'POST', body: JSON.stringify(data) });
export const register = data => api('/auth/register', { method: 'POST', body: JSON.stringify(data) });
export const me = () => api('/auth/me');
export const logout = () => api('/auth/logout', { method: 'POST', body: '{}' });

export const updateProfile = data => api('/auth/profile', { method: 'PATCH', body: JSON.stringify(data) });
export const changePassword = data => api('/auth/password', { method: 'POST', body: JSON.stringify(data) });
