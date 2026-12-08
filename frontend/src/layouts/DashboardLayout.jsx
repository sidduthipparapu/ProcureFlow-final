import { useEffect, useState } from 'react';
import { NavLink, Outlet, useLocation } from 'react-router-dom';
import { Link } from 'react-router-dom';
import { useWorkspaceData } from '../hooks/useWorkspaceData.js';
import { useAuth } from '../hooks/useAuth.js';
import { modulesForRole, resolveBusinessType, roleLabels } from '../config/modules.js';
import Avatar from '../components/Avatar.jsx';
import WorkspaceIcon from '../components/WorkspaceIcon.jsx';

const industryGroups = {
  it: [
    ['Workspace', ['overview', 'employees', 'departments', 'budgets']],
    ['Procurement', ['requests', 'approvals', 'vendors', 'orders', 'invoices']],
    ['Intelligence', ['analytics', 'reports']],
    ['System', ['notifications', 'activity', 'settings']],
  ],
  retail: [
    ['Storefront', ['overview', 'pos', 'sales', 'customers', 'products', 'inventory']],
    ['Receiving & Suppliers', ['quick-receive', 'vendors', 'replenishment']],
    ['Management', ['retail-reports', 'retail-employees']],
  ],
};

export default function DashboardLayout() {
  const location = useLocation();
  const { session, signOut } = useAuth();
  const [error, setError] = useState('');
  const [menuOpen, setMenuOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const inbox=useWorkspaceData('/notifications');
  const unread=inbox.error?0:inbox.data.filter(n=>!n.read).length;
  useEffect(()=>{const update=()=>inbox.reload();window.addEventListener('pf-notification-change',update);window.addEventListener('focus',update);return()=>{window.removeEventListener('pf-notification-change',update);window.removeEventListener('focus',update);};},[inbox.reload]);
  useEffect(()=>{inbox.reload();},[location.pathname,inbox.reload]);
  useEffect(() => { setMenuOpen(false); }, [location.pathname]);
  useEffect(() => {
    if (!menuOpen) return;
    const close = e => { if (e.key === 'Escape') setMenuOpen(false); };
    window.addEventListener('keydown', close);
    return () => window.removeEventListener('keydown', close);
  }, [menuOpen]);
  const businessType = resolveBusinessType(session?.organization?.businessType);
  const groups = industryGroups[businessType];
  const roleTitles = roleLabels(businessType);
  const allowed = new Map([['overview', 'Overview'], ...modulesForRole(session.user.role, businessType).map(([id, name]) => [id, name])]);
  const current = location.pathname === '/' ? 'overview' : location.pathname === '/profile' ? 'profile' : location.pathname.split('/')[2];
  async function logout() { setBusy(true); setError(''); try { await signOut(); } catch(e) { setError(e.message); } finally { setBusy(false); } }
  return <div className={`shell pf-shell ${menuOpen ? 'mobile-menu-open' : ''}`}>
    <a className="pf-skip" href="#workspace-content">Skip to content</a>
    {menuOpen && <button className="pf-mobile-scrim" aria-label="Close navigation" onClick={() => setMenuOpen(false)}/>}
    <aside className="pf-sidebar" id="workspace-navigation">
      <NavLink end to="/" className="pf-shell-brand" onClick={() => setMenuOpen(false)}><span className="pf-shell-mark"><WorkspaceIcon name="logo" size={22}/></span><span>ProcureFlow<span className="dot">.</span><small>{businessType === 'retail' ? 'SHOP WORKSPACE' : 'WORKSPACE OS'}</small></span></NavLink>
      <div className="pf-workspace-chip"><span className="pf-company-icon"><WorkspaceIcon name="building" size={18}/></span><div><small>{businessType === 'retail' ? 'RETAIL SHOP' : 'YOUR ORGANIZATION'}</small><strong title={session.organization.name}>{session.organization.name}</strong></div></div>
      <nav className="pf-nav" aria-label="Workspace navigation">{groups.map(([label, ids]) => {
        const visible = ids.filter(id => allowed.has(id));
        return visible.length ? <div className="pf-nav-group" key={label}><span className="pf-nav-label">{label}</span>{visible.map(id => <NavLink end={id === 'overview'} key={id} to={id === 'overview' ? '/' : `/modules/${id}`} onClick={() => setMenuOpen(false)}><WorkspaceIcon name={id}/><span>{allowed.get(id)}</span><span className="pf-nav-indicator"/></NavLink>)}</div> : null;
      })}</nav>
      <NavLink to="/profile" className="pf-sidebar-footer pf-profile-link" aria-label="Open my profile" onClick={()=>setMenuOpen(false)}><Avatar user={session.user}/><div><strong>{session.user.name}</strong><small>My profile · {roleTitles[session.user.role] || session.user.role}</small></div></NavLink>
    </aside>
    <main className="main pf-main"><header className="pf-topbar"><div className="pf-breadcrumb"><button className="pf-menu-toggle secondary" type="button" onClick={() => setMenuOpen(v => !v)} aria-label={menuOpen ? 'Close navigation' : 'Open navigation'} aria-expanded={menuOpen} aria-controls="workspace-navigation"><WorkspaceIcon name={menuOpen ? 'close' : 'menu'}/></button><span className="pf-crumb-org">{session.organization.name}</span><span className="pf-crumb-sep">/</span><strong>{current==='profile'?'My profile':allowed.get(current) || 'Workspace'}</strong></div><div className="account pf-account"><Link to="/modules/notifications" className="pf-inbox-link" aria-label={`Notifications, ${unread} unread`}><WorkspaceIcon name="notifications" size={20}/>{unread>0&&<span>{unread>99?'99+':unread}</span>}</Link><Link to="/profile" className="pf-top-profile" aria-label="Open my profile" title="My profile"><Avatar user={session.user}/></Link><span className="pf-account-role"><span className="pf-online-dot"/>{roleTitles[session.user.role] || session.user.role}</span><button className="secondary pf-signout" disabled={busy} onClick={logout}><WorkspaceIcon name="logout" size={17}/><span>{busy ? 'Signing out…' : 'Sign out'}</span></button></div></header>
    {error && <p className="error pf-shell-error" role="alert">{error}</p>}<div id="workspace-content" className="route-enter" key={location.pathname} tabIndex={-1}><Outlet /></div></main>
  </div>;
}
