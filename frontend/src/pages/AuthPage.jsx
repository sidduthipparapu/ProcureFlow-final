import { useState } from 'react';
import { Link, Navigate, useSearchParams } from 'react-router-dom';
import { useAuth } from '../hooks/useAuth.js';
import './auth.css';

const portalConfig = {
  it: {
    overline: 'PROCUREMENT / WORKSPACE',
    headline: <>Purchasing,<br/>with clarity<span className="pf-brand-dot">.</span></>,
    intro: 'One workspace for smarter purchasing, transparent approvals and financial visibility.',
    flow: [['user', 'Request'], ['shield', 'Approve'], ['cart', 'Purchase']],
    footerIndex: '01 / PROCUREMENT WORKSPACE',
    footerTag: 'One platform. Connected teams. Clear decisions.',
    registerSubtitle: 'Set up your IT & Services organization or access an existing team.',
    loginSubtitle: 'Choose your role to access your IT & Services workspace.',
    orgPlaceholder: 'Company name',
    emailPlaceholder: 'you@company.com',
    loginPath: '/login',
    registerPath: '/register',
    otherLabel: 'Supermarkets & Retail workspace?',
    otherLoginPath: '/retail/login',
    otherRegisterPath: '/retail/register',
    otherAction: 'Go to Retail portal',
    roles: [
      { id: 'admin', title: 'Administrator', description: 'Manage workspace', icon: 'shield' },
      { id: 'manager', title: 'Manager', description: 'Review approvals', icon: 'users' },
      { id: 'procurement', title: 'Procurement Officer', description: 'Manage purchases', icon: 'cart' },
      { id: 'employee', title: 'Employee', description: 'Request & track', icon: 'user' },
    ],
  },
  retail: {
    overline: 'SHOP & MINI-MART WORKSPACE',
    headline: <>Shop control,<br/>made simple<span className="pf-brand-dot">.</span></>,
    intro: 'One clear workspace for shop products, daily stock balances and low-stock alerts.',
    flow: [['building', 'Shop'], ['cart', 'Stock'], ['layers', 'Alerts']],
    footerIndex: '02 / SHOP WORKSPACE',
    footerTag: 'Built for everyday store owners and counter staff.',
    registerSubtitle: 'Register your shop as Owner / Admin. Cashiers are added by the Owner inside Staff.',
    loginSubtitle: 'Choose Owner or Cashier to sign in to your shop workspace.',
    orgPlaceholder: 'Shop or mini-mart name (e.g. G-Mart)',
    emailPlaceholder: 'owner@yourshop.com',
    loginPath: '/retail/login',
    registerPath: '/retail/register',
    otherLabel: 'IT & Services workspace?',
    otherLoginPath: '/login',
    otherRegisterPath: '/register',
    otherAction: 'Go to IT & Services portal',
    roles: [
      { id: 'admin', title: 'Owner / Admin', description: 'Shop setup, stock & alerts', icon: 'shield' },
      { id: 'employee', title: 'Cashier / Staff', description: 'Read-only catalogue & stock', icon: 'user' },
    ],
  },
};

function Icon({ name, size = 20 }) {
  const paths = {
    shield: <><path d="M12 3 21 7v5c0 5-4 8-9 10-5-2-9-5-9-10V7z"/><path d="m8 12 3 3 5-6"/></>,
    users: <><circle cx="9" cy="8" r="3"/><path d="M3 20v-2a6 6 0 0 1 12 0v2M16 5a3 3 0 0 1 0 6m2 3a5 5 0 0 1 3 4v2"/></>,
    cart: <><path d="M3 4h3l2 11h11l2-8H7"/><circle cx="10" cy="19" r="1.4"/><circle cx="18" cy="19" r="1.4"/></>,
    user: <><circle cx="12" cy="8" r="4"/><path d="M4 21v-2a8 8 0 0 1 16 0v2"/></>,
    eye: <><path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/></>,
    eyeOff: <><path d="m3 3 18 18M10 5a12 12 0 0 1 12 7 19 19 0 0 1-3 4M6 6a19 19 0 0 0-4 6s4 7 10 7a11 11 0 0 0 5-1"/></>,
    check: <path d="m5 12 4 4L19 6"/>,
    building: <><rect x="4" y="3" width="16" height="18" rx="2"/><path d="M9 21v-5h6v5M8 7h2m4 0h2M8 11h2m4 0h2"/></>,
    layers: <><path d="m12 3 10 5-10 5L2 8l10-5Zm-10 9 10 5 10-5M2 16l10 5 10-5"/></>,
    arrow: <path d="M4 12h15m-6-6 6 6-6 6"/>,
  };
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{paths[name]}</svg>;
}

export default function AuthPage({ register = false, businessType = 'it' }) {
  const portal = businessType === 'retail' ? 'retail' : 'it';
  const copy = portalConfig[portal];
  const { session, loading, signIn, signUp } = useAuth();
  const [params] = useSearchParams();
  const [role, setRole] = useState(() => copy.roles.some(r => r.id === params.get('role')) ? params.get('role') : 'admin');
  const [mode, setMode] = useState('create');
  const [showPassword, setShowPassword] = useState(false);
  const [rememberMe, setRememberMe] = useState(false);
  const [error, setError] = useState('');
  const [portalMismatch, setPortalMismatch] = useState(false);
  const [busy, setBusy] = useState(false);
  const activeRole = copy.roles.find(r => r.id === role);
  if (session) return <Navigate to="/" replace />;
  if (loading) return <main className="pf-auth-wait"><span className="pf-spinner"/> Loading workspace…</main>;

  async function submit(event) {
    event.preventDefault();
    if (busy || (register && mode !== 'create')) return;
    setError(''); setPortalMismatch(false); setBusy(true);
    setShowPassword(false);
    const data = Object.fromEntries(new FormData(event.currentTarget));
    try {
      if (register) await signUp({ ...data, businessType: portal });
      else await signIn({ ...data, selectedRole: role, rememberMe, portal });
    } catch (e) {
      const msg = e.message || 'Unable to connect. Please try again.';
      setError(msg);
      setPortalMismatch(e.status === 403 && /sign-in page/i.test(msg));
    }
    finally { setBusy(false); }
  }
  return <main className="auth-screen pf-auth">
    <section className="auth-intro pf-auth-intro">
      <div className="pf-brand"><span className="pf-brand-icon"><Icon name="layers" size={25}/></span>ProcureFlow<span className="pf-brand-dot">.</span></div>
      <div className="pf-intro-content"><span className="pf-overline">{copy.overline}</span><h1>{copy.headline}</h1><p>{copy.intro}</p>
        <div className="pf-flow" aria-hidden="true">{copy.flow.map(([icon,label],i)=><div key={label} className="pf-flow-step" style={{animationDelay:`${i*90}ms`}}><Icon name={icon}/><span>{label}</span></div>)}</div>
      </div>
      <div className="pf-intro-footer"><span className="pf-intro-index">{copy.footerIndex}</span><small>{copy.footerTag}</small></div>
    </section>
    <section className="auth-panel pf-auth-panel">
      <div className="auth-form pf-auth-form">
        <span className="eyebrow">{register ? 'GET STARTED' : 'WORKSPACE ACCESS'}</span>
        <h2>{register ? (portal === 'retail' ? 'Create retail workspace' : 'Create your workspace') : (portal === 'retail' ? 'Retail workspace sign in' : 'Welcome back')}</h2>
        <p className="pf-auth-subtitle">{register ? copy.registerSubtitle : copy.loginSubtitle}</p>
        {register ? <div className="pf-role-grid pf-register-grid" role="group" aria-label="Registration options">
          {[['create','building','Register shop', portal === 'retail' ? 'Owner / Admin only' : 'For administrators'],['join','users','Cashier / Staff login','Added by shop Owner']].map(([id,icon,title,description])=><button type="button" key={id} className={`pf-role ${mode===id?'is-selected':''}`} aria-pressed={mode===id} disabled={busy} onClick={()=>{setMode(id);setError('');setPortalMismatch(false);setShowPassword(false);}}><span className="pf-role-top"><Icon name={icon}/>{mode===id&&<Icon name="check" size={17}/>}</span><strong>{title}</strong><small>{description}</small></button>)}
        </div> : <div className="pf-role-grid" role="group" aria-label="Sign-in role">{copy.roles.map(r=><button type="button" key={r.id} className={`pf-role ${role===r.id?'is-selected':''}`} aria-pressed={role===r.id} disabled={busy} onClick={()=>{setRole(r.id);setError('');setPortalMismatch(false);}}><span className="pf-role-top"><Icon name={r.icon}/>{role===r.id&&<Icon name="check" size={17}/>}</span><strong>{r.title}</strong><small>{r.description}</small></button>)}</div>}
        {register && mode==='join' ? <div className="pf-join pf-auth-motion"><h3>Already part of a team?</h3><p>Your workspace administrator creates your account and assigns your role. Ask them for your login credentials, then select your role to sign in.</p><Link className="pf-primary" to={`${copy.loginPath}?role=employee`}>Go to sign in <Icon name="arrow" size={17}/></Link><small>Self-service invitations are not available yet.</small></div> : <form key={`${portal}-${register ? 'create' : 'signin'}`} id={register ? "register-form" : "signin-form"} method="post" autoComplete="on" className="pf-fields pf-auth-motion" onSubmit={submit} aria-busy={busy}>
          {register&&<div className="pf-name-grid"><label>Full name<input name="name" autoComplete="name" placeholder="Your name" required maxLength={100} disabled={busy}/></label><label>Organization<input name="organizationName" autoComplete="organization" placeholder={copy.orgPlaceholder} required maxLength={120} disabled={busy}/></label></div>}
          <label>Email address<input id={register ? "register-email" : "login-email"} name="email" type="email" autoComplete="username" autoCapitalize="none" spellCheck={false} placeholder={copy.emailPlaceholder} required maxLength={254}/></label>
          <label>Password<span className="pf-password"><input id={register ? "new-password" : "current-password"} name="password" type={showPassword?'text':'password'} autoComplete={register?'new-password':'current-password'} placeholder={register?'At least 8 characters':'Enter your password'} minLength={register?8:undefined} required/><button className="pf-eye" type="button" aria-label={showPassword?'Hide password':'Show password'} aria-pressed={showPassword} onClick={()=>setShowPassword(x=>!x)}><Icon name={showPassword?'eyeOff':'eye'}/></button></span></label>
          {!register&&<label className="pf-remember"><input id="remember-me" type="checkbox" checked={rememberMe} disabled={busy} onChange={e=>setRememberMe(e.target.checked)}/><span>Remember me <small>Keep me signed in for 7 days</small></span></label>}
          {!register&&params.get('passwordChanged')==='1'&&!error&&<p className="success" role="status">Password changed. Sign in with your new password.</p>}
          {error&&<p className="error pf-auth-error" role="alert">{error}{portalMismatch&&<> <Link to={copy.otherLoginPath}>{copy.otherAction} →</Link></>}</p>}
          <button className="pf-primary" type="submit" disabled={busy}>{busy?<><span className="pf-spinner"/>{register?'Creating workspace…':'Signing in…'}</>:<>{register?'Create workspace':`Sign in as ${activeRole.title}`}<Icon name="arrow" size={18}/></>}</button>
        </form>}
        <p className="pf-auth-switch">{register?'Already have an account?':'New organization?'} <Link to={register?copy.loginPath:copy.registerPath}>{register?'Sign in':'Create workspace'}</Link></p>
        <p className="pf-auth-switch">{copy.otherLabel} <Link to={register?copy.otherRegisterPath:copy.otherLoginPath}>{copy.otherAction}</Link></p>
      </div>
    </section>
  </main>;
}
