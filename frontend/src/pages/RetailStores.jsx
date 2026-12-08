import { useState } from 'react';
import Avatar from '../components/Avatar.jsx';
import ScrollableTable from '../components/ScrollableTable.jsx';
import WorkspaceIcon from '../components/WorkspaceIcon.jsx';
import { useAuth } from '../hooks/useAuth.js';
import { useWorkspaceData } from '../hooks/useWorkspaceData.js';
import { api } from '../services/api.js';
import { roleLabels } from '../config/modules.js';
import { filterStores } from '../services/retailMasterView.js';
import './retail.css';

const emptyForm = { name: '', code: '', city: '', phone: '', email: '', address: '' };

export default function RetailStores() {
  const { session } = useAuth();
  const isAdmin = session.user.role === 'admin';
  const labels = roleLabels('retail');
  const stores = useWorkspaceData('/retail/stores');

  const [openCreate, setOpenCreate] = useState(false);
  const [form, setForm] = useState(emptyForm);
  const [editingId, setEditingId] = useState('');
  const [editForm, setEditForm] = useState(emptyForm);
  const [detail, setDetail] = useState(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('all');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');

  const rows = stores.data;
  const filtered = filterStores(rows, search, status);
  const activeCount = rows.filter(s => s.active !== false).length;

  async function submitCreate(e) {
    e.preventDefault();
    if (busy) return;
    setBusy(true); setError(''); setMessage('');
    try {
      await api('/retail/stores', { method: 'POST', body: JSON.stringify(form) });
      setForm(emptyForm);
      setOpenCreate(false);
      setMessage('Store created successfully.');
      await stores.reload();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  function startEdit(store) {
    setEditingId(store._id);
    setEditForm({
      name: store.name || '',
      code: store.code || '',
      city: store.city || '',
      phone: store.phone || '',
      email: store.email || '',
      address: store.address || '',
    });
    setError('');
    setMessage('');
  }

  async function submitEdit(e) {
    e.preventDefault();
    if (busy || !editingId) return;
    setBusy(true); setError(''); setMessage('');
    try {
      const updated = await api(`/retail/stores/${editingId}`, { method: 'PATCH', body: JSON.stringify(editForm) });
      setEditingId('');
      setMessage('Store updated successfully.');
      await stores.reload();
      if (detail?._id === updated._id) await loadDetail(updated._id);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function toggleStatus(store) {
    if (busy) return;
    setBusy(true); setError(''); setMessage('');
    try {
      await api(`/retail/stores/${store._id}`, { method: 'PATCH', body: JSON.stringify({ active: !store.active }) });
      setMessage(`Store ${store.active ? 'deactivated' : 'activated'} successfully.`);
      await stores.reload();
      if (detail?._id === store._id) await loadDetail(store._id);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function loadDetail(id) {
    setDetailLoading(true); setError('');
    try {
      setDetail(await api(`/retail/stores/${id}`));
    } catch (err) {
      setError(err.message);
    } finally {
      setDetailLoading(false);
    }
  }

  return (
    <section className="content page-enter">
      <span className="eyebrow">RETAIL WORKSPACE / STORE LOCATIONS</span>
      <div className="toolbar">
        <div>
          <h1>Stores</h1>
          <p>{isAdmin ? 'Create, edit and manage supermarket branches and store access.' : 'View retail stores accessible to your account.'}</p>
        </div>
        {isAdmin && (
          <button type="button" onClick={() => { setOpenCreate(v => !v); setError(''); setMessage(''); }}>
            {openCreate ? 'Close form' : '+ Add store'}
          </button>
        )}
      </div>

      <div className="cards">
        <article>
          <span className="pf-stat-label">Accessible stores<WorkspaceIcon name="stores" size={18} /></span>
          <strong>{stores.loading ? '…' : rows.length}</strong>
          <small>{['admin', 'procurement'].includes(session.user.role) ? 'Organization-wide' : 'Assigned to you'}</small>
        </article>
        <article>
          <span className="pf-stat-label">Active stores<WorkspaceIcon name="approvals" size={18} /></span>
          <strong>{stores.loading ? '…' : activeCount}</strong>
          <small>Ready for operations</small>
        </article>
        <article>
          <span className="pf-stat-label">Inactive stores<WorkspaceIcon name="close" size={18} /></span>
          <strong>{stores.loading ? '…' : rows.length - activeCount}</strong>
          <small>Soft-deactivated</small>
        </article>
      </div>

      {(error || stores.error) && (
        <p className="error" role="alert">
          {error || stores.error} {stores.error && <button type="button" className="secondary" onClick={stores.reload}>Retry</button>}
        </p>
      )}
      {message && <p className="success" role="status">{message}</p>}

      {openCreate && isAdmin && (
        <form className="panel reveal" onSubmit={submitCreate}>
          <h2>Add store</h2>
          <div className="form-grid">
            <label>Store name<input required maxLength={100} value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} placeholder="e.g. Indiranagar Fresh Mart" /></label>
            <label>Store code<input required minLength={2} maxLength={24} value={form.code} onChange={e => setForm({ ...form, code: e.target.value })} placeholder="e.g. BLR-01" /></label>
            <label>City<input maxLength={80} value={form.city} onChange={e => setForm({ ...form, city: e.target.value })} placeholder="Bengaluru" /></label>
            <label>Phone<input type="tel" maxLength={30} value={form.phone} onChange={e => setForm({ ...form, phone: e.target.value })} placeholder="+91 80 4000 1122" /></label>
            <label>Email<input type="email" maxLength={150} value={form.email} onChange={e => setForm({ ...form, email: e.target.value })} placeholder="store@company.com" /></label>
            <label>Address<input maxLength={250} value={form.address} onChange={e => setForm({ ...form, address: e.target.value })} placeholder="Street address and landmark" /></label>
          </div>
          <button disabled={busy}>{busy ? 'Saving…' : 'Create store'}</button>
        </form>
      )}

      {editingId && isAdmin && (
        <form className="panel reveal" onSubmit={submitEdit}>
          <div className="toolbar">
            <h2>Edit store</h2>
            <button type="button" className="secondary" onClick={() => setEditingId('')}>Cancel</button>
          </div>
          <div className="form-grid">
            <label>Store name<input required maxLength={100} value={editForm.name} onChange={e => setEditForm({ ...editForm, name: e.target.value })} /></label>
            <label>Store code<input required minLength={2} maxLength={24} value={editForm.code} onChange={e => setEditForm({ ...editForm, code: e.target.value })} /></label>
            <label>City<input maxLength={80} value={editForm.city} onChange={e => setEditForm({ ...editForm, city: e.target.value })} /></label>
            <label>Phone<input type="tel" maxLength={30} value={editForm.phone} onChange={e => setEditForm({ ...editForm, phone: e.target.value })} /></label>
            <label>Email<input type="email" maxLength={150} value={editForm.email} onChange={e => setEditForm({ ...editForm, email: e.target.value })} /></label>
            <label>Address<input maxLength={250} value={editForm.address} onChange={e => setEditForm({ ...editForm, address: e.target.value })} /></label>
          </div>
          <button disabled={busy}>{busy ? 'Updating…' : 'Save changes'}</button>
        </form>
      )}

      <article className="panel">
        <div className="toolbar">
          <h2>Store directory ({filtered.length})</h2>
          <div className="retail-inline-actions">
            <input aria-label="Search stores" placeholder="Search name, code or city" value={search} onChange={e => setSearch(e.target.value)} />
            <select aria-label="Store status filter" value={status} onChange={e => setStatus(e.target.value)}>
              <option value="all">All statuses</option>
              <option value="active">Active</option>
              <option value="inactive">Inactive</option>
            </select>
          </div>
        </div>
        {stores.loading ? (
          <p className="empty">Loading stores…</p>
        ) : filtered.length ? (
          <ScrollableTable>
            <table>
              <thead>
                <tr>
                  <th>Store</th>
                  <th>Code</th>
                  <th>Location</th>
                  <th>Contact</th>
                  <th>Status</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map(s => (
                  <tr key={s._id}>
                    <td><strong>{s.name}</strong><small>{s.address || 'No address recorded'}</small></td>
                    <td><strong>{s.code}</strong></td>
                    <td>{s.city || '—'}</td>
                    <td>{s.phone || '—'}<small>{s.email || ''}</small></td>
                    <td><span className={`pill ${s.active !== false ? 'good' : 'muted'}`}>{s.active !== false ? 'Active' : 'Inactive'}</span></td>
                    <td>
                      <div className="retail-inline-actions">
                        <button type="button" className="secondary" disabled={detailLoading} onClick={() => loadDetail(s._id)}>Details</button>
                        {isAdmin && <button type="button" className="secondary" disabled={busy} onClick={() => startEdit(s)}>Edit</button>}
                        {isAdmin && (
                          <button type="button" className="secondary" disabled={busy} onClick={() => toggleStatus(s)}>
                            {s.active !== false ? 'Deactivate' : 'Activate'}
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </ScrollableTable>
        ) : (
          <div className="dashboard-empty">
            <strong>No matching stores</strong>
            <p>{isAdmin ? 'Add your first retail store above to start assigning managers and staff.' : 'Ask your Retail Administrator to assign your store access.'}</p>
          </div>
        )}
      </article>

      {detail && (
        <article className="panel reveal" key={detail._id}>
          <div className="toolbar">
            <div>
              <span className="eyebrow">STORE DETAILS · {detail.code}</span>
              <h2>{detail.name}</h2>
            </div>
            <button type="button" className="secondary" onClick={() => setDetail(null)}>Close</button>
          </div>
          <div className="request-meta">
            <span>Status<strong>{detail.active !== false ? 'Active' : 'Inactive'}</strong></span>
            <span>City<strong>{detail.city || '—'}</strong></span>
            <span>Phone<strong>{detail.phone || '—'}</strong></span>
            <span>Email<strong>{detail.email || '—'}</strong></span>
          </div>
          {detail.address && <p className="hint">Address: {detail.address}</p>}
          <h3>Assigned store team ({detail.team?.length || 0})</h3>
          {detail.team?.length ? (
            <ScrollableTable>
              <table>
                <thead>
                  <tr>
                    <th>Member</th>
                    <th>Role</th>
                    <th>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {detail.team.map(m => (
                    <tr key={m._id}>
                      <td>
                        <div className="pf-employee-identity">
                          <Avatar user={m} />
                          <div>
                            <strong>{m.name}</strong>
                            {m.email && <small>{m.email}</small>}
                          </div>
                        </div>
                      </td>
                      <td>{labels[m.role] || m.role}</td>
                      <td><span className={`pill ${m.active ? 'good' : 'muted'}`}>{m.active ? 'Active' : 'Inactive'}</span></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </ScrollableTable>
          ) : (
            <p className="hint">No managers or staff are currently assigned to this store.</p>
          )}
        </article>
      )}
    </section>
  );
}
