import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import ScrollableTable from '../components/ScrollableTable.jsx';
import WorkspaceIcon from '../components/WorkspaceIcon.jsx';
import { useAuth } from '../hooks/useAuth.js';
import { useWorkspaceData } from '../hooks/useWorkspaceData.js';
import { money } from '../services/budgetView.js';
import {
  canCreateReplenishmentPo,
  canSeeInventoryCost,
  statusLabel,
  statusPillClass,
  fetchReplenishment,
  createReplenishmentDraftPo,
  updateReplenishmentDraftPo,
} from '../services/retailInventoryService.js';
import './purchase.css';
import './sourcing.css';
import './retail.css';

export default function RetailReplenishment() {
  const { session } = useAuth();
  const role = session.user.role;
  const canOrder = canCreateReplenishmentPo(role);
  const showCost = canSeeInventoryCost(role);

  const stores = useWorkspaceData('/retail/stores');
  const vendors = useWorkspaceData(canOrder ? '/retail/vendors' : null);

  const [storeId, setStoreId] = useState('');
  const [multiplier, setMultiplier] = useState('2');
  const [includeCovered, setIncludeCovered] = useState(false);
  const [search, setSearch] = useState('');

  const [items, setItems] = useState([]);
  const [existingDrafts, setExistingDrafts] = useState([]);
  const [selectedKeys, setSelectedKeys] = useState({});
  const [qtyEdits, setQtyEdits] = useState({});
  const [selectedVendorId, setSelectedVendorId] = useState('');
  const [editingDraft, setEditingDraft] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');

  async function load() {
    setError('');
    try {
      const res = await fetchReplenishment({
        storeId,
        targetMultiplier: multiplier,
        includePipelineCovered: includeCovered ? 'true' : 'false',
        search,
      });
      setItems(res.items || []);
      setExistingDrafts(res.existingDraftPos || []);
      const qInit = {};
      for (const it of res.items || []) {
        qInit[`${it.storeId}:${it.productId}`] = String(it.suggestedOrderQty || '');
      }
      setQtyEdits(qInit);
    } catch (err) {
      setError(err.message);
    }
  }

  useEffect(() => {
    load();
  }, [storeId, multiplier, includeCovered]);

  useEffect(() => {
    const activeVendors = (vendors.data || []).filter(v => v.active !== false);
    if (!selectedVendorId && activeVendors.length) setSelectedVendorId(String(activeVendors[0]._id));
  }, [vendors.data]);

  function toggleRow(key) {
    setSelectedKeys(prev => ({ ...prev, [key]: !prev[key] }));
  }

  async function handleCreateDraft() {
    const chosen = items.filter(it => selectedKeys[`${it.storeId}:${it.productId}`]);
    if (chosen.length === 0) {
      setError('Select at least one replenishment item first');
      return;
    }
    const storeIds = [...new Set(chosen.map(c => String(c.storeId)))];
    if (storeIds.length > 1) {
      setError('Draft PO must target one destination store at a time; filter by store or select rows from one branch');
      return;
    }
    if (!selectedVendorId) {
      setError('Select a supplier');
      return;
    }

    setBusy(true); setError(''); setMessage('');
    try {
      const po = await createReplenishmentDraftPo({
        storeId: storeIds[0],
        vendorId: selectedVendorId,
        items: chosen.map(c => ({
          productId: c.productId,
          orderedQty: Number(qtyEdits[`${c.storeId}:${c.productId}`] || c.suggestedOrderQty),
          unitCost: ((c.unitCostPaise || 0) / 100).toFixed(2),
          taxPercent: '0',
        })),
      });
      setMessage(`Created draft purchase order ${po.poNumber} for ${po.storeCode}.`);
      setSelectedKeys({});
      await load();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function handleSaveDraftEdit(e) {
    e.preventDefault();
    if (!editingDraft) return;
    setBusy(true); setError(''); setMessage('');
    try {
      const updated = await updateReplenishmentDraftPo(editingDraft._id, {
        vendorId: editingDraft.vendorId,
        items: editingDraft.items.map(it => ({
          productId: it.productId,
          orderedQty: Number(it.orderedQty),
          unitCost: ((it.unitCostPaise || 0) / 100).toFixed(2),
          taxPercent: '0',
        })),
      });
      setMessage(`Updated draft PO ${updated.poNumber}.`);
      setEditingDraft(null);
      await load();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  const activeVendors = (vendors.data || []).filter(v => v.active !== false);

  return (
    <section className="content page-enter">
      <div className="module-hero">
        <div>
          <span className="eyebrow">STOCK REPLENISHMENT &amp; DRAFT PO PIPELINE</span>
          <h1>Replenishment alerts</h1>
          <p className="muted">Net position after confirmed POs, in-transit transfers &amp; open draft PO deduplication.</p>
        </div>
        <div className="retail-inline-actions">
          <select value={storeId} onChange={e => setStoreId(e.target.value)}>
            <option value="">All stores</option>
            {(stores.data || []).map(s => <option key={s._id} value={s._id}>{s.name} ({s.code})</option>)}
          </select>
          <select value={multiplier} onChange={e => setMultiplier(e.target.value)}>
            <option value="1.5">Target cover: 1.5x threshold</option>
            <option value="2">Target cover: 2x threshold</option>
            <option value="3">Target cover: 3x threshold</option>
          </select>
          <label className="retail-check" style={{ padding: '6px 10px' }}>
            <input type="checkbox" checked={includeCovered} onChange={e => setIncludeCovered(e.target.checked)} />
            <span>Show incoming covered</span>
          </label>
        </div>
      </div>

      {error && <div className="auth-error" role="alert" style={{ marginBottom: 12 }}>{error}</div>}
      {message && (
        <div className="notice" style={{ marginBottom: 12 }}>
          {message} <Link to="/modules/retail-orders">Open Purchase Orders →</Link>
        </div>
      )}

      {canOrder && (
        <article className="panel" style={{ marginBottom: 16 }}>
          <div className="toolbar">
            <h2><WorkspaceIcon name="replenishment" size={18} /> Create Draft PO from Selection</h2>
            <div className="retail-inline-actions">
              <select value={selectedVendorId} onChange={e => setSelectedVendorId(e.target.value)}>
                <option value="">Select supplier</option>
                {activeVendors.map(v => <option key={v._id} value={v._id}>{v.name}</option>)}
              </select>
              <button type="button" className="btn" disabled={busy} onClick={handleCreateDraft}>
                Create Draft PO
              </button>
            </div>
          </div>
        </article>
      )}

      <article className="panel" style={{ marginBottom: 16 }}>
        <div className="toolbar">
          <h2>Shortage &amp; Reorder Suggestions ({items.length})</h2>
          <div className="retail-inline-actions">
            <input placeholder="Search product / SKU" value={search} onChange={e => setSearch(e.target.value)} onKeyDown={e => e.key === 'Enter' && load()} />
            <button type="button" className="btn btn-secondary" onClick={load}>Filter</button>
          </div>
        </div>
        <ScrollableTable>
          <table>
            <thead>
              <tr>
                {canOrder && <th>Pick</th>}
                <th>Branch</th>
                <th>Product</th>
                <th>Sellable / Thresh</th>
                <th>Confirmed PO / Transfer</th>
                <th>Open Drafts</th>
                <th>Suggested Qty</th>
                <th>Status</th>
                {showCost && <th>Est. Cost</th>}
              </tr>
            </thead>
            <tbody>
              {items.length === 0 ? (
                <tr><td colSpan={canOrder ? (showCost ? 9 : 8) : (showCost ? 8 : 7)} className="muted">All products meet target coverage.</td></tr>
              ) : items.map(it => {
                const key = `${it.storeId}:${it.productId}`;
                const disabledPick = it.replenishmentStatus !== 'needs_draft';
                return (
                  <tr key={key}>
                    {canOrder && (
                      <td>
                        <input
                          type="checkbox"
                          disabled={disabledPick}
                          checked={Boolean(selectedKeys[key])}
                          onChange={() => toggleRow(key)}
                        />
                      </td>
                    )}
                    <td>{it.storeCode}</td>
                    <td><strong>{it.productName}</strong> <span className="muted">({it.sku})</span></td>
                    <td>{it.sellableQty} / {it.reorderThreshold} {it.unit}</td>
                    <td>PO: {it.confirmedIncomingPoQty} · Trf: {it.incomingTransferQty}</td>
                    <td>
                      {it.draftOrPendingPoQty > 0
                        ? `${it.draftOrPendingPoQty} (${(it.existingDraftPos || []).map(d => d.poNumber).join(', ')})`
                        : '0'}
                    </td>
                    <td>
                      {canOrder && !disabledPick ? (
                        <input
                          type="number"
                          step="0.001"
                          style={{ width: 90 }}
                          value={qtyEdits[key] ?? ''}
                          onChange={e => setQtyEdits(p => ({ ...p, [key]: e.target.value }))}
                        />
                      ) : (
                        <span>{it.suggestedOrderQty} {it.unit}</span>
                      )}
                    </td>
                    <td><span className={`status-pill ${statusPillClass(it.replenishmentStatus)}`}>{statusLabel(it.replenishmentStatus)}</span></td>
                    {showCost && <td>{money(it.estimatedOrderCostPaise || 0)}</td>}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </ScrollableTable>
      </article>

      {canOrder && existingDrafts.length > 0 && (
        <article className="panel">
          <h2>Open Draft &amp; Pending-Approval POs ({existingDrafts.length})</h2>
          <ScrollableTable>
            <table>
              <thead>
                <tr>
                  <th>PO #</th>
                  <th>Branch</th>
                  <th>Supplier</th>
                  <th>Origin</th>
                  <th>Status</th>
                  {showCost && <th>Total</th>}
                  <th>Action</th>
                </tr>
              </thead>
              <tbody>
                {existingDrafts.map(po => (
                  <tr key={po._id}>
                    <td>{po.poNumber}</td>
                    <td>{po.storeCode}</td>
                    <td>{po.vendorName}</td>
                    <td>{po.sourceType}</td>
                    <td><span className={`status-pill ${statusPillClass(po.status)}`}>{statusLabel(po.status)}</span></td>
                    {showCost && <td>{money(po.grandTotalPaise || 0)}</td>}
                    <td>
                      {po.status === 'draft' && (
                        <button type="button" className="btn btn-secondary" onClick={() => setEditingDraft(JSON.parse(JSON.stringify(po)))}>
                          Review / Edit Draft
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </ScrollableTable>

          {editingDraft && (
            <form className="form-grid" onSubmit={handleSaveDraftEdit} style={{ marginTop: 16 }}>
              <h3>Edit Draft {editingDraft.poNumber}</h3>
              {editingDraft.items.map((line, i) => (
                <div key={line.productId} className="retail-inline-actions" style={{ gridColumn: '1 / -1' }}>
                  <strong>{line.sku} · {line.productName}</strong>
                  <input
                    type="number"
                    step="0.001"
                    min="0.001"
                    value={line.orderedQty}
                    onChange={e => setEditingDraft(prev => ({
                      ...prev,
                      items: prev.items.map((x, j) => j === i ? { ...x, orderedQty: e.target.value } : x),
                    }))}
                  />
                </div>
              ))}
              <div className="retail-inline-actions" style={{ gridColumn: '1 / -1' }}>
                <button type="submit" className="btn" disabled={busy}>Save Draft Changes</button>
                <button type="button" className="btn btn-secondary" onClick={() => setEditingDraft(null)}>Cancel</button>
              </div>
            </form>
          )}
        </article>
      )}
    </section>
  );
}
