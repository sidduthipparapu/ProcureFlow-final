import { useState } from 'react';
import ScrollableTable from '../components/ScrollableTable.jsx';
import WorkspaceIcon from '../components/WorkspaceIcon.jsx';
import { useAuth } from '../hooks/useAuth.js';
import { useWorkspaceData } from '../hooks/useWorkspaceData.js';
import { api } from '../services/api.js';
import { money } from '../services/budgetView.js';
import {
  RETAIL_UNITS,
  DECIMAL_UNITS,
  canViewCost,
  formatTax,
  distinctCategories,
  filterProducts,
} from '../services/retailMasterView.js';
import './retail.css';

const blankProduct = {
  name: '',
  sku: '',
  barcode: '',
  category: '',
  brand: '',
  unit: 'pcs',
  purchasePrice: '',
  sellingPrice: '',
  taxPercent: '0',
  reorderThreshold: '0',
  trackBatchExpiry: false,
};

export default function RetailProducts() {
  const { session } = useAuth();
  const role = session.user.role;
  const canManage = ['admin', 'procurement'].includes(role);
  const showCost = canViewCost(role);

  const products = useWorkspaceData('/retail/products');
  const [openCreate, setOpenCreate] = useState(false);
  const [form, setForm] = useState(blankProduct);
  const [editingId, setEditingId] = useState('');
  const [editForm, setEditForm] = useState(blankProduct);
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState('all');
  const [status, setStatus] = useState('all');
  const [batchMode, setBatchMode] = useState('all');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');

  const rows = products.data;
  const categories = distinctCategories(rows);
  const filtered = filterProducts(rows, { search, category, status, batchMode });

  async function submitCreate(e) {
    e.preventDefault();
    if (busy) return;
    setBusy(true); setError(''); setMessage('');
    try {
      await api('/retail/products', { method: 'POST', body: JSON.stringify(form) });
      setForm(blankProduct);
      setOpenCreate(false);
      setMessage('Product added to catalogue.');
      await products.reload();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  function startEdit(p) {
    setEditingId(p._id);
    setEditForm({
      name: p.name || '',
      sku: p.sku || '',
      barcode: p.barcode || '',
      category: p.category || '',
      brand: p.brand || '',
      unit: p.unit || 'pcs',
      purchasePrice: p.purchasePricePaise != null ? String(p.purchasePricePaise / 100) : '',
      sellingPrice: String((p.sellingPricePaise || 0) / 100),
      taxPercent: String((p.taxRateBps || 0) / 100),
      reorderThreshold: String(p.reorderThreshold ?? 0),
      trackBatchExpiry: Boolean(p.trackBatchExpiry),
    });
    setError('');
    setMessage('');
  }

  async function submitEdit(e) {
    e.preventDefault();
    if (busy || !editingId) return;
    setBusy(true); setError(''); setMessage('');
    try {
      await api(`/retail/products/${editingId}`, { method: 'PATCH', body: JSON.stringify(editForm) });
      setEditingId('');
      setMessage('Product updated successfully.');
      await products.reload();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function toggleStatus(p) {
    if (busy) return;
    setBusy(true); setError(''); setMessage('');
    try {
      await api(`/retail/products/${p._id}`, { method: 'PATCH', body: JSON.stringify({ active: !p.active }) });
      setMessage(`Product ${p.active ? 'deactivated' : 'activated'}.`);
      await products.reload();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  function renderFormFields(state, setState) {
    const decimalUnit = DECIMAL_UNITS.has(state.unit);
    return (
      <>
        <div className="form-grid">
          <label>Product name<input required maxLength={140} value={state.name} onChange={e => setState({ ...state, name: e.target.value })} placeholder="e.g. Organic Toned Milk 1L" /></label>
          <label>SKU<input required minLength={2} maxLength={40} value={state.sku} onChange={e => setState({ ...state, sku: e.target.value })} placeholder="e.g. DRY-MILK-1L" /></label>
          <label>Barcode (optional)<input maxLength={64} value={state.barcode} onChange={e => setState({ ...state, barcode: e.target.value })} placeholder="e.g. 8901234567890" /></label>
          <label>Category<input required maxLength={80} value={state.category} onChange={e => setState({ ...state, category: e.target.value })} placeholder="e.g. Dairy" /></label>
          <label>Brand<input maxLength={80} value={state.brand} onChange={e => setState({ ...state, brand: e.target.value })} placeholder="e.g. Nandini" /></label>
          <label>Unit of measurement
            <select value={state.unit} onChange={e => setState({ ...state, unit: e.target.value })}>
              {RETAIL_UNITS.map(u => <option key={u} value={u}>{u}</option>)}
            </select>
          </label>
          <label>Purchase price (INR)<input type="number" min="0" step="0.01" required value={state.purchasePrice} onChange={e => setState({ ...state, purchasePrice: e.target.value })} /></label>
          <label>Selling price (INR)<input type="number" min="0" step="0.01" required value={state.sellingPrice} onChange={e => setState({ ...state, sellingPrice: e.target.value })} /></label>
          <label>Tax % (optional)<input type="number" min="0" max="100" step="0.01" value={state.taxPercent} onChange={e => setState({ ...state, taxPercent: e.target.value })} /></label>
          <label>Reorder threshold ({state.unit})
            <input type="number" min="0" max="1000000" step={decimalUnit ? '0.001' : '1'} required value={state.reorderThreshold} onChange={e => setState({ ...state, reorderThreshold: e.target.value })} />
            <small>{decimalUnit ? 'Up to 3 decimal places allowed' : 'Whole number required for this unit'}</small>
          </label>
        </div>
        <label className="retail-check">
          <input type="checkbox" checked={state.trackBatchExpiry} onChange={e => setState({ ...state, trackBatchExpiry: e.target.checked })} />
          <span>Enable batch &amp; expiry tracking (FEFO)<small>Requires batch codes and expiry dates on future goods receipts.</small></span>
        </label>
      </>
    );
  }

  return (
    <section className="content page-enter">
      <span className="eyebrow">RETAIL WORKSPACE / PRODUCT CATALOGUE</span>
      <div className="toolbar">
        <div>
          <h1>Products</h1>
          <p>Manage master SKUs, optional barcodes, pricing, tax and batch/expiry rules.</p>
        </div>
        {canManage && (
          <button type="button" onClick={() => { setOpenCreate(v => !v); setError(''); setMessage(''); }}>
            {openCreate ? 'Close form' : '+ Add product'}
          </button>
        )}
      </div>

      <div className="cards">
        <article>
          <span className="pf-stat-label">Total products<WorkspaceIcon name="products" size={18} /></span>
          <strong>{products.loading ? '…' : rows.length}</strong>
          <small>Master catalogue SKUs</small>
        </article>
        <article>
          <span className="pf-stat-label">Active SKUs<WorkspaceIcon name="approvals" size={18} /></span>
          <strong>{products.loading ? '…' : rows.filter(p => p.active !== false).length}</strong>
          <small>Available for ordering</small>
        </article>
        <article>
          <span className="pf-stat-label">Categories<WorkspaceIcon name="overview" size={18} /></span>
          <strong>{products.loading ? '…' : categories.length}</strong>
          <small>Distinct product groups</small>
        </article>
        <article>
          <span className="pf-stat-label">Expiry tracked<WorkspaceIcon name="receiving" size={18} /></span>
          <strong>{products.loading ? '…' : rows.filter(p => p.trackBatchExpiry).length}</strong>
          <small>FEFO batch-controlled</small>
        </article>
      </div>

      {(error || products.error) && (
        <p className="error" role="alert">
          {error || products.error} {products.error && <button type="button" className="secondary" onClick={products.reload}>Retry</button>}
        </p>
      )}
      {message && <p className="success" role="status">{message}</p>}

      {openCreate && canManage && (
        <form className="panel reveal" onSubmit={submitCreate}>
          <h2>Add product</h2>
          {renderFormFields(form, setForm)}
          <button disabled={busy}>{busy ? 'Saving…' : 'Create product'}</button>
        </form>
      )}

      {editingId && canManage && (
        <form className="panel reveal" onSubmit={submitEdit}>
          <div className="toolbar">
            <h2>Edit product</h2>
            <button type="button" className="secondary" onClick={() => setEditingId('')}>Cancel</button>
          </div>
          {renderFormFields(editForm, setEditForm)}
          <button disabled={busy}>{busy ? 'Updating…' : 'Save changes'}</button>
        </form>
      )}

      <article className="panel">
        <div className="toolbar">
          <h2>Catalogue ({filtered.length})</h2>
        </div>
        <div className="filter-grid">
          <label>Search<input aria-label="Search products" placeholder="Search name, SKU, barcode or brand" value={search} onChange={e => setSearch(e.target.value)} /></label>
          <label>Category
            <select aria-label="Product category" value={category} onChange={e => setCategory(e.target.value)}>
              <option value="all">All categories</option>
              {categories.map(c => <option key={c} value={c}>{c}</option>)}
            </select>
          </label>
          <label>Batch tracking
            <select aria-label="Batch tracking filter" value={batchMode} onChange={e => setBatchMode(e.target.value)}>
              <option value="all">All products</option>
              <option value="tracked">Expiry tracked (FEFO)</option>
              <option value="standard">Standard (FIFO)</option>
            </select>
          </label>
          <label>Status
            <select aria-label="Product status filter" value={status} onChange={e => setStatus(e.target.value)}>
              <option value="all">All statuses</option>
              <option value="active">Active</option>
              <option value="inactive">Inactive</option>
            </select>
          </label>
        </div>

        {!showCost && <p className="hint">Selling prices are shown for your role. Purchase costs are restricted to Retail Administrators and Procurement / Buyers.</p>}

        {products.loading ? (
          <p className="empty">Loading products…</p>
        ) : filtered.length ? (
          <ScrollableTable>
            <table>
              <thead>
                <tr>
                  <th>Product</th>
                  <th>SKU / Barcode</th>
                  <th>Category</th>
                  <th>Unit</th>
                  {showCost && <th>Purchase cost</th>}
                  <th>Selling price</th>
                  <th>Tax</th>
                  <th>Reorder level</th>
                  <th>Tracking</th>
                  <th>Status</th>
                  {canManage && <th>Actions</th>}
                </tr>
              </thead>
              <tbody>
                {filtered.map(p => (
                  <tr key={p._id}>
                    <td><strong>{p.name}</strong><small>{p.brand || 'Unbranded'}</small></td>
                    <td><strong>{p.sku}</strong><small>{p.barcode || 'No barcode'}</small></td>
                    <td>{p.category}</td>
                    <td>{p.unit}</td>
                    {showCost && <td>{money(p.purchasePricePaise)}</td>}
                    <td>{money(p.sellingPricePaise)}</td>
                    <td>{formatTax(p.taxRateBps)}</td>
                    <td>{p.reorderThreshold} {p.unit}</td>
                    <td><span className={`pill ${p.trackBatchExpiry ? 'request-pending' : 'muted'}`}>{p.trackBatchExpiry ? 'Batch / FEFO' : 'Standard / FIFO'}</span></td>
                    <td><span className={`pill ${p.active !== false ? 'good' : 'muted'}`}>{p.active !== false ? 'Active' : 'Inactive'}</span></td>
                    {canManage && (
                      <td>
                        <div className="retail-inline-actions">
                          <button type="button" className="secondary" disabled={busy} onClick={() => startEdit(p)}>Edit</button>
                          <button type="button" className="secondary" disabled={busy} onClick={() => toggleStatus(p)}>
                            {p.active !== false ? 'Deactivate' : 'Activate'}
                          </button>
                        </div>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </ScrollableTable>
        ) : (
          <div className="dashboard-empty">
            <strong>No matching products</strong>
            <p>{canManage ? 'Add your first retail SKU above.' : 'Products added by procurement or administration will appear here.'}</p>
          </div>
        )}
      </article>
    </section>
  );
}
