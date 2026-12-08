import { useState } from 'react';
import Avatar from '../components/Avatar.jsx';
import ScrollableTable from '../components/ScrollableTable.jsx';
import { useAuth } from '../hooks/useAuth.js';
import { useWorkspaceData } from '../hooks/useWorkspaceData.js';
import { api } from '../services/api.js';
import { roleLabels } from '../config/modules.js';
import { formatAssignedStores } from '../services/retailMasterView.js';
import './retail.css';

export default function RetailTeam() {
  const { session } = useAuth();
  const isOwner = session.user.role === 'admin';
  const labels = roleLabels('retail');

  const team = useWorkspaceData(isOwner ? '/retail/team' : null);
  const stores = useWorkspaceData(isOwner ? '/retail/stores' : null);

  const [openCreate, setOpenCreate] = useState(false);
  const [newRole, setNewRole] = useState('employee');
  const [newStoreIds, setNewStoreIds] = useState([]);
  const [editingMember, setEditingMember] = useState(null);
  const [editRole, setEditRole] = useState('employee');
  const [editStoreIds, setEditStoreIds] = useState([]);
  const [search, setSearch] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');

  if (!isOwner) {
    return (
      <section className="content">
        <h1>Staff</h1>
        <p>Only the shop Owner / Admin can manage Cashier / Staff accounts.</p>
      </section>
    );
  }

  const activeStores = stores.data.filter(s => s.active !== false);
  const isSingleStore = activeStores.length === 1;

  function toggleCheckbox(list, setter, id) {
    setter(list.includes(id) ? list.filter(x => x !== id) : [...list, id]);
  }

  async function submitCreate(e) {
    e.preventDefault();
    if (busy) return;
    const formEl = e.currentTarget;
    const raw = Object.fromEntries(new FormData(formEl));
    setBusy(true); setError(''); setMessage('');
    try {
      const storeIds = isSingleStore ? [] : newStoreIds;
      await api('/retail/team', {
        method: 'POST',
        body: JSON.stringify({ name: raw.name, email: raw.email, password: raw.password, role: newRole, storeIds }),
      });
      formEl.reset();
      setNewRole('employee');
      setNewStoreIds([]);
      setOpenCreate(false);
      setMessage('Staff account created.');
      await team.reload();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  function startAssign(member) {
    setEditingMember(member);
    setEditRole(member.role);
    setEditStoreIds((member.storeIds || []).map(s => String(s._id || s)));
    setError('');
    setMessage('');
  }

  async function submitAssign(e) {
    e.preventDefault();
    if (busy || !editingMember) return;
    setBusy(true); setError(''); setMessage('');
    try {
      const storeIds = editRole === 'procurement' ? [] : editStoreIds;
      await api(`/retail/team/${editingMember._id}`, {
        method: 'PATCH',
        body: JSON.stringify({ role: editRole, storeIds }),
      });
      setEditingMember(null);
      setMessage('Store assignments updated.');
      await team.reload();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function toggleActive(member) {
    if (busy) return;
    setBusy(true); setError(''); setMessage('');
    try {
      await api(`/retail/team/${member._id}`, { method: 'PATCH', body: JSON.stringify({ active: !member.active }) });
      setMessage(`Account ${member.active ? 'deactivated' : 'activated'}.`);
      await team.reload();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  const filtered = team.data.filter(m => `${m.name} ${m.email} ${labels[m.role] || m.role}`.toLowerCase().includes(search.toLowerCase()));

  function renderStorePicker(roleValue, selectedIds, setSelectedIds, availableStores) {
    if (roleValue === 'procurement') {
      return <p className="hint">Procurement / Buyers automatically access all stores within your organization.</p>;
    }
    if (roleValue === 'employee') {
      return (
        <label>Assigned store (1 required)
          <select required value={selectedIds[0] || ''} onChange={e => setSelectedIds(e.target.value ? [e.target.value] : [])}>
            <option value="" disabled>Select an active store</option>
            {availableStores.map(s => (
              <option key={s._id} value={s._id} disabled={s.active === false}>
                {s.name} ({s.code}){s.active === false ? ' · Inactive' : ''}
              </option>
            ))}
          </select>
        </label>
      );
    }
    return (
      <div>
        <label>Assigned stores (select 1 or more)</label>
        <div className="retail-checks">
          {availableStores.map(s => (
            <label key={s._id} className="retail-check">
              <input
                type="checkbox"
                checked={selectedIds.includes(s._id)}
                disabled={s.active === false && !selectedIds.includes(s._id)}
                onChange={() => toggleCheckbox(selectedIds, setSelectedIds, s._id)}
              />
              <span>{s.name}<small>{s.code}{s.active === false ? ' · Inactive' : ''}</small></span>
            </label>
          ))}
        </div>
      </div>
    );
  }

  return (
    <section className="content page-enter">
      <span className="eyebrow">SHOP WORKSPACE / STAFF ACCOUNTS</span>
      <div className="toolbar">
        <div>
          <h1>Staff</h1>
          <p>Add Cashier / Staff accounts for daily counter operations.</p>
        </div>
        <button type="button" onClick={() => { setOpenCreate(v => !v); setError(''); setMessage(''); }}>
          {openCreate ? 'Close form' : '+ Add staff member'}
        </button>
      </div>

      {(error || team.error || stores.error) && (
        <p className="error" role="alert">{error || team.error || stores.error}</p>
      )}
      {message && <p className="success" role="status">{message}</p>}

      {openCreate && (
        <form className="panel reveal" onSubmit={submitCreate}>
          <h2>Add shop staff account</h2>
          <div className="form-grid">
            <label>Full name<input name="name" maxLength={100} required /></label>
            <label>Email<input name="email" type="email" required /></label>
            <label>Initial password<input name="password" type="password" autoComplete="new-password" minLength={8} required /></label>
            <label>Role
              <select value={newRole} onChange={e => { setNewRole(e.target.value); setNewStoreIds([]); }}>
                <option value="employee">Cashier / Staff</option>
              </select>
            </label>
          </div>
          {!isSingleStore && renderStorePicker(newRole, newStoreIds, setNewStoreIds, activeStores)}
          {!activeStores.length && <p className="error">No active store is enabled; configure or reactivate a store first.</p>}
          <button disabled={busy || !activeStores.length}>{busy ? 'Creating…' : 'Create cashier account'}</button>
        </form>
      )}

      {editingMember && (
        <form className="panel reveal" onSubmit={submitAssign}>
          <div className="toolbar">
            <div>
              <span className="eyebrow">UPDATE ACCESS</span>
              <h2>{editingMember.name} · {editingMember.email}</h2>
            </div>
            <button type="button" className="secondary" onClick={() => setEditingMember(null)}>Cancel</button>
          </div>
          <div className="form-grid">
            <label>Role
              <select value={editRole} onChange={e => {
                const next = e.target.value;
                setEditRole(next);
                if (next === 'employee' && editStoreIds.length > 1) setEditStoreIds(editStoreIds.slice(0, 1));
              }}>
                <option value="employee">Cashier / Staff</option>
                {editRole === 'manager' && <option value="manager">Store Manager (legacy)</option>}
                {editRole === 'procurement' && <option value="procurement">Buyer (legacy)</option>}
              </select>
            </label>
          </div>
          {!isSingleStore && renderStorePicker(editRole, editStoreIds, setEditStoreIds, stores.data)}
          <button disabled={busy}>{busy ? 'Saving…' : 'Save updates'}</button>
        </form>
      )}

      <article className="panel">
        <div className="toolbar">
          <h2>{filtered.length} accounts</h2>
          <input aria-label="Search staff" placeholder="Search name, email or role" value={search} onChange={e => setSearch(e.target.value)} />
        </div>
        <ScrollableTable>
          <table>
            <thead>
              <tr>
                <th>Staff member</th>
                <th>Role</th>
                {!isSingleStore && <th>Store access</th>}
                <th>Status</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {filtered.map(m => {
                const isSelf = String(m._id) === String(session.user.id);
                const locked = m.role === 'admin' || isSelf;
                return (
                  <tr key={m._id}>
                    <td>
                      <div className="pf-employee-identity">
                        <Avatar user={m} />
                        <div><strong>{m.name}</strong><small>{m.email}</small></div>
                      </div>
                    </td>
                    <td>{labels[m.role] || m.role}</td>
                    {!isSingleStore && <td>{['admin', 'procurement'].includes(m.role) ? 'All organization stores' : formatAssignedStores(m.storeIds)}</td>}
                    <td><span className={`pill ${m.active ? 'good' : 'muted'}`}>{m.active ? 'Active' : 'Inactive'}</span></td>
                    <td>
                      {locked ? (
                        <small>{isSelf ? 'Current session' : 'Owner / Admin'}</small>
                      ) : (
                        <div className="retail-inline-actions">
                          {!isSingleStore && <button type="button" className="secondary" disabled={busy} onClick={() => startAssign(m)}>Assign stores</button>}
                          <button type="button" className="secondary" disabled={busy} onClick={() => toggleActive(m)}>
                            {m.active ? 'Deactivate' : 'Activate'}
                          </button>
                        </div>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </ScrollableTable>
        {team.loading && <p className="empty">Loading staff…</p>}
      </article>
    </section>
  );
}
