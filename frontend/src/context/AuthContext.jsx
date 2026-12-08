import { createContext, useEffect, useState } from 'react';
import * as auth from '../services/authService.js';
import { resolveBusinessType } from '../config/modules.js';

export const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  const [session, setSession] = useState(null);
  const [loading, setLoading] = useState(true);
  const [lastPortal, setLastPortal] = useState('it');

  function applySession(data) {
    setSession(data);
    if (data?.organization) setLastPortal(resolveBusinessType(data.organization.businessType));
  }

  useEffect(() => {
    let active = true;
    auth.me().then(data => { if (active) applySession(data); }).catch(() => {}).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, []);

  async function signIn(data) { applySession(await auth.login(data)); }
  async function signUp(data) { applySession(await auth.register(data)); }
  async function signOut() {
    if (session?.organization) setLastPortal(resolveBusinessType(session.organization.businessType));
    await auth.logout();
    setSession(null);
  }
  async function saveProfile(data) { const updated = await auth.updateProfile(data); applySession(updated); return updated; }
  async function changePassword(data) {
    if (session?.organization) setLastPortal(resolveBusinessType(session.organization.businessType));
    await auth.changePassword(data);
    setSession(null);
  }

  return <AuthContext.Provider value={{ session, loading, lastPortal, signIn, signUp, signOut, saveProfile, changePassword }}>{children}</AuthContext.Provider>;
}
