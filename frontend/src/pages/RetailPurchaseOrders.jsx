import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import ScrollableTable from '../components/ScrollableTable.jsx';
import WorkspaceIcon from '../components/WorkspaceIcon.jsx';
import { useAuth } from '../hooks/useAuth.js';
import { useWorkspaceData } from '../hooks/useWorkspaceData.js';
import { api } from '../services/api.js';
import { money } from '../services/budgetView.js';
import { DECIMAL_UNITS, formatTax } from '../services/retailMasterView.js';
import {
  poStatusLabel,
  poStatusPillClass,
  computeLinePreview,
  computePoPreview,
  todayIndiaIso,
} from '../services/retailProcurementView.js';
import './purchase.css';
import './sourcing.css';
import './retail.css';

const blankLine = () => ({ productId: '', orderedQty: '1', unitCost: '', taxPercent: '0' });
const dateFmt = d => d ? new Date(d).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', year: 'numeric' }) : '—';

export default function RetailPurchaseOrders() {
  const { session } = useAuth();
  const role = session.user.role;
  const canBuy = ['admin', 'procurement'].includes(role);
  const [params] = useSearchParams();

  const orders = useWorkspaceData('/retail/purchase-orders');
  const stores = useWorkspaceData('/retail/stores');
  const products = useWorkspaceData('/retail/products');
  const vendors = useWorkspaceData(canBuy ? '/retail/vendors' : null);

  const [openBuilder, setOpenBuilder] = useState(false);
  const [editingId, setEditingId] = useState('');
  const [storeId, setStoreId] = useState('');
  const [vendorId, setVendorId] = useState('');
  const [expectedDeliveryDate, setExpectedDeliveryDate] = useState('');
  const [notes, setNotes] = useState('');
  const [lines, setLines] = useState([blankLine()]);

  const [selectedId, setSelectedId] = useState(params.get('po') || '');
  const [detail, setDetail] = useState(null);
  const [decisionNote, setDecisionNote] = useState('');
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [storeFilter, setStoreFilter] = useState('all');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');

  const activeStores = stores.data.filter(s => s.active !== false);
  const activeVendors = vendors.data.filter(v => v.active !== false);
  const activeProducts = products.data.filter(p => p.active !== false);
  const productMap = new Map(products.data.map(p => [p._id, p]));

  async function loadDetail(id) {
    if (!id) { setDetail(null); return; }
    try {
      const data = await api(`/retail/purchase-orders/${id}`);
      setDetail(data);
    } catch (err) {
      setError(err.message);
    }
  }

  useEffect(() => {
    if (selectedId) loadDetail(selectedId);
  }, [selectedId]);

  function resetBuilder() {
    setEditingId('');
    setStoreId(activeStores[0]?._id || '');
    setVendorId(activeVendors[0]?._id || '');
    setExpectedDeliveryDate('');
    setNotes('');
    setLines([blankLine()]);
  }

  function startEdit(po) {
    setEditingId(po._id);
    setStoreId(String(po.storeId));
    setVendorId(String(po.vendorId));
    setExpectedDeliveryDate(po.expectedDeliveryDate ? new Date(po.expectedDeliveryDate).toISOString().slice(0, 10) : '');
    setNotes(po.notes || '');
    setLines(po.items.map(item => ({
      productId: String(item.productId),
      orderedQty: String(item.orderedQty),
      unitCost: String((item.unitCostPaise || 0) / 100),
      taxPercent: String((item.taxRateBps || 0) / 100),
    })));
    setOpenBuilder(true);
    setError('');
    setMessage('');
  }

  function pickProduct(idx, productId) {
    const prod = productMap.get(productId);
    setLines(prev => prev.map((line, i) => {
      if (i !== idx) return line;
      if (!prod) return { ...line, productId };
      return {
        ...line,
        productId,
        unitCost: prod.purchasePricePaise != null ? String(prod.purchasePricePaise / 100) : line.unitCost,
        taxPercent: String((prod.taxRateBps || 0) / 100),
      };
    }));
  }

  async function savePo(submit) {
    if (busy) return;
    setBusy(true); setError(''); setMessage('');
    try {
      const payload = { storeId, vendorId, expectedDeliveryDate, notes, items: lines, submit };
      let saved;
      if (editingId) {
        saved = await api(`/retail/purchase-orders/${editingId}`, { method: 'PATCH', body: JSON.stringify(payload) });
        if (submit) saved = await api(`/retail/purchase-orders/${editingId}/submit`, { method: 'POST', body: '{}' });
      } else {
        saved = await api('/retail/purchase-orders', { method: 'POST', body: JSON.stringify(payload) });
      }
      setOpenBuilder(false);
      resetBuilder();
      setSelectedId(saved._id);
      setDetail(saved);
      setMessage(submit ? `${saved.poNumber} submitted for approval.` : `${saved.poNumber} saved as draft.`);
      await orders.reload();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function submitDraft(id) {
    if (busy) return;
    setBusy(true); setError(''); setMessage('');
    try {
      const updated = await api(`/retail/purchase-orders/${id}/submit`, { method: 'POST', body: '{}' });
      setDetail(updated);
      setMessage(`${updated.poNumber} submitted for approval.`);
      await orders.reload();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function decide(id, action) {
    if (busy) return;
    setBusy(true); setError(''); setMessage('');
    try {
      const updated = await api(`/retail/purchase-orders/${id}/decision`, {
        method: 'POST',
        body: JSON.stringify({ action, note: decisionNote }),
      });
      setDecisionNote('');
      setDetail(updated);
      setMessage(action === 'approve' ? `${updated.poNumber} approved and ordered.` : `${updated.poNumber} rejected.`);
      await orders.reload();
    } catch (err) {
      setError(err.message);
      await orders.reload();
    } finally {
      setBusy(false);
    }
  }

  async function cancelOrder(id) {
    if (busy) return;
    setBusy(true); setError(''); setMessage('');
    try {
      const updated = await api(`/retail/purchase-orders/${id}/cancel`, { method: 'POST', body: JSON.stringify({ note: 'Cancelled by procurement' }) });
      setDetail(updated);
      setMessage(`${updated.poNumber} cancelled.`);
      await orders.reload();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  const preview = computePoPreview(lines);
  const rows = orders.data;
  const filtered = rows.filter(r =>
    (statusFilter === 'all' || r.status === statusFilter) &&
    (storeFilter === 'all' || String(r.storeId) === storeFilter) &&
    `${r.poNumber} ${r.vendorName} ${r.storeName} ${r.storeCode}`.toLowerCase().includes(search.toLowerCase()),
  );

  return (
    <section className="content page-enter sourcing">
      <span className="eyebrow">RETAIL PROCUREMENT / PURCHASE ORDERS</span>
      <div className="toolbar">
        <div>
          <h1>Retail purchase orders</h1>
          <p>Create multi-product supplier orders, route approvals and track partial or full deliveries.</p>
        </div>
        {canBuy && (
          <button
            type="button"
            onClick={() => {
              if (!openBuilder) resetBuilder();
              setOpenBuilder(v => !v);
              setError('');
              setMessage('');
            }}
          >
            {openBuilder ? 'Close builder' : '+ New purchase order'}
          </button>
        )}
      </div>

      <div className="cards">
        <article>
          <span className="pf-stat-label">Drafts<WorkspaceIcon name="retail-orders" size={18} /></span>
          <strong>{orders.loading ? '…' : rows.filter(r => r.status === 'draft').length}</strong>
          <small>Editable multi-line POs</small>
        </article>
        <article>
          <span className="pf-stat-label">Pending approval<WorkspaceIcon name="approvals" size={18} /></span>
          <strong>{orders.loading ? '…' : rows.filter(r => r.status === 'pending_approval').length}</strong>
          <small>Awaiting maker-checker decision</small>
        </article>
        <article>
          <span className="pf-stat-label">Ordered / partial<WorkspaceIcon name="receiving" size={18} /></span>
          <strong>{orders.loading ? '…' : rows.filter(r => ['ordered', 'partially_received'].includes(r.status)).length}</strong>
          <small>Open for goods receiving</small>
        </article>
        <article>
          <span className="pf-stat-label">Received<WorkspaceIcon name="inventory" size={18} /></span>
          <strong>{orders.loading ? '…' : rows.filter(r => r.status === 'received').length}</strong>
          <small>Completed deliveries</small>
        </article>
      </div>

      {(error || orders.error) && (
        <p className="error" role="alert">
          {error || orders.error} {orders.error && <button type="button" className="secondary" onClick={orders.reload}>Retry</button>}
        </p>
      )}
      {message && <p className="success" role="status">{message}</p>}

      {openBuilder && canBuy && (
        <div className="panel reveal">
          <div className="toolbar">
            <h2>{editingId ? 'Edit draft purchase order' : 'Create multi-line purchase order'}</h2>
            <button type="button" className="secondary" onClick={() => { setOpenBuilder(false); resetBuilder(); }}>Cancel</button>
          </div>
          {(!activeStores.length || !activeVendors.length || !activeProducts.length) ? (
            <p className="hint">
              Ensure at least one active store, active vendor and active product exist first.{' '}
              <Link to="/modules/vendors">Vendors →</Link> · <Link to="/modules/products">Products →</Link>
            </p>
          ) : (
            <form onSubmit={e => { e.preventDefault(); savePo(false); }}>
              <div className="form-grid">
                <label>Destination store
                  <select required value={storeId} onChange={e => setStoreId(e.target.value)}>
                    <option value="" disabled>Select store</option>
                    {activeStores.map(s => <option key={s._id} value={s._id}>{s.name} ({s.code})</option>)}
                  </select>
                </label>
                <label>Supplier
                  <select required value={vendorId} onChange={e => setVendorId(e.target.value)}>
                    <option value="" disabled>Select supplier</option>
                    {activeVendors.map(v => <option key={v._id} value={v._id}>{v.name}</option>)}
                  </select>
                </label>
                <label>Expected delivery date
                  <input type="date" min={todayIndiaIso()} value={expectedDeliveryDate} onChange={e => setExpectedDeliveryDate(e.target.value)} />
                </label>
                <label>Notes
                  <input maxLength={500} value={notes} onChange={e => setNotes(e.target.value)} placeholder="Delivery instructions or reference" />
                </label>
              </div>

              <div className="toolbar" style={{ marginTop: 14 }}>
                <h3>Line items ({lines.length})</h3>
                <button type="button" className="secondary" onClick={() => setLines(prev => [...prev, blankLine()])}>+ Add line</button>
              </div>

              <ScrollableTable>
                <table>
                  <thead>
                    <tr>
                      <th>Product</th>
                      <th>Qty</th>
                      <th>Unit cost (before tax)</th>
                      <th>Tax %</th>
                      <th>Line total</th>
                      <th>Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {lines.map((line, idx) => {
                      const prod = productMap.get(line.productId);
                      const decimal = prod && DECIMAL_UNITS.has(prod.unit);
                      const calc = computeLinePreview(line.orderedQty, line.unitCost, line.taxPercent);
                      return (
                        <tr key={idx}>
                          <td>
                            <select required value={line.productId} onChange={e => pickProduct(idx, e.target.value)}>
                              <option value="" disabled>Select product</option>
                              {activeProducts.map(p => (
                                <option key={p._id} value={p._id}>{p.name} ({p.sku} · {p.unit})</option>
                              ))}
                            </select>
                          </td>
                          <td>
                            <input
                              type="number"
                              required
                              min={decimal ? '0.001' : '1'}
                              step={decimal ? '0.001' : '1'}
                              value={line.orderedQty}
                              onChange={e => setLines(prev => prev.map((l, i) => i === idx ? { ...l, orderedQty: e.target.value } : l))}
                            />
                            {prod && <small>{prod.unit}</small>}
                          </td>
                          <td>
                            <input
                              type="number"
                              required
                              min="0"
                              step="0.01"
                              value={line.unitCost}
                              onChange={e => setLines(prev => prev.map((l, i) => i === idx ? { ...l, unitCost: e.target.value } : l))}
                            />
                          </td>
                          <td>
                            <input
                              type="number"
                              min="0"
                              max="100"
                              step="0.01"
                              value={line.taxPercent}
                              onChange={e => setLines(prev => prev.map((l, i) => i === idx ? { ...l, taxPercent: e.target.value } : l))}
                            />
                          </td>
                          <td>
                            <strong>{money(calc.lineTotalPaise)}</strong>
                            <small>Tax: {money(calc.lineTaxPaise)}</small>
                          </td>
                          <td>
                            {lines.length > 1 && (
                              <button type="button" className="secondary" onClick={() => setLines(prev => prev.filter((_, i) => i !== idx))}>Remove</button>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </ScrollableTable>

              <div className="rules-preview">
                <p>Subtotal: <strong>{money(preview.subtotalPaise)}</strong> · Tax: <strong>{money(preview.taxTotalPaise)}</strong> · Grand total: <strong>{money(preview.grandTotalPaise)}</strong></p>
                <p className="hint">
                  Approval rule: {preview.requiresAdminApproval
                    ? 'Above ₹50,000 — requires approval from another active Retail Administrator.'
                    : 'Up to ₹50,000 — assigned Store Manager or another Retail Administrator may approve.'}
                </p>
              </div>

              <div className="retail-inline-actions">
                <button type="submit" className="secondary" disabled={busy}>{busy ? 'Saving…' : 'Save as draft'}</button>
                <button type="button" disabled={busy} onClick={() => savePo(true)}>{busy ? 'Submitting…' : 'Submit for approval'}</button>
              </div>
            </form>
          )}
        </div>
      )}

      <article className="panel">
        <div className="toolbar">
          <h2>Order register ({filtered.length})</h2>
          <div className="sourcing-filters">
            <input aria-label="Search retail POs" placeholder="Search PO #, supplier or store" value={search} onChange={e => setSearch(e.target.value)} />
            <select aria-label="Store filter" value={storeFilter} onChange={e => setStoreFilter(e.target.value)}>
              <option value="all">All accessible stores</option>
              {stores.data.map(s => <option key={s._id} value={s._id}>{s.name} ({s.code})</option>)}
            </select>
            <select aria-label="Status filter" value={statusFilter} onChange={e => setStatusFilter(e.target.value)}>
              <option value="all">All statuses</option>
              {['draft', 'pending_approval', 'ordered', 'partially_received', 'received', 'rejected', 'cancelled'].map(st => (
                <option key={st} value={st}>{poStatusLabel(st)}</option>
              ))}
            </select>
          </div>
        </div>
        {orders.loading ? (
          <p className="empty">Loading purchase orders…</p>
        ) : filtered.length ? (
          <ScrollableTable>
            <table>
              <thead>
                <tr>
                  <th>PO #</th>
                  <th>Store</th>
                  <th>Supplier</th>
                  <th>Lines</th>
                  <th>Grand total</th>
                  <th>Status</th>
                  <th>Action</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map(po => (
                  <tr key={po._id}>
                    <td><strong>{po.poNumber}</strong><small>{dateFmt(po.createdAt)}</small></td>
                    <td>{po.storeName}<small>{po.storeCode}</small></td>
                    <td>{po.vendorName}</td>
                    <td>{po.items.length}</td>
                    <td><strong>{money(po.grandTotalPaise)}</strong><small>Tax: {money(po.taxTotalPaise)}</small></td>
                    <td><span className={`pill ${poStatusPillClass(po.status)}`}>{poStatusLabel(po.status)}</span></td>
                    <td>
                      <button type="button" className="secondary" onClick={() => { setSelectedId(po._id); setDecisionNote(''); setError(''); setMessage(''); }}>
                        {po.canApprove ? 'Review' : 'View'}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </ScrollableTable>
        ) : (
          <div className="dashboard-empty">
            <strong>No matching retail purchase orders</strong>
            <p>{canBuy ? 'Create a draft or submitted multi-line PO above.' : 'Purchase orders for your assigned stores will appear here.'}</p>
          </div>
        )}
      </article>

      {detail && (
        <article className="panel reveal" key={detail._id}>
          <div className="toolbar">
            <div>
              <span className="eyebrow">{detail.poNumber} · {poStatusLabel(detail.status).toUpperCase()}</span>
              <h2>{detail.vendorName} → {detail.storeName} ({detail.storeCode})</h2>
            </div>
            <button type="button" className="secondary" onClick={() => { setSelectedId(''); setDetail(null); }}>Close</button>
          </div>

          <div className="order-banner">
            <span className="eyebrow">HISTORICAL ORDER SNAPSHOT</span>
            <h2>{money(detail.grandTotalPaise)}</h2>
            <p>Subtotal {money(detail.subtotalPaise)} + Tax {money(detail.taxTotalPaise)}</p>
          </div>

          <div className="request-meta">
            <span>Created by<strong>{detail.createdByName}</strong></span>
            <span>Expected delivery<strong>{dateFmt(detail.expectedDeliveryDate)}</strong></span>
            <span>Approval required<strong>{detail.approvalRequiredRole === 'admin' ? 'Retail Administrator' : 'Store Manager / Admin'}</strong></span>
            <span>GRNs recorded<strong>{detail.appliedGrnIds?.length || 0}</strong></span>
          </div>
          {detail.notes && <p className="hint">Notes: {detail.notes}</p>}

          <h3>Line items</h3>
          <ScrollableTable>
            <table>
              <thead>
                <tr>
                  <th>Product</th>
                  <th>Ordered</th>
                  <th>Accepted</th>
                  <th>Damaged</th>
                  <th>Rejected</th>
                  <th>Remaining</th>
                  <th>Unit cost</th>
                  <th>Tax</th>
                  <th>Line total</th>
                </tr>
              </thead>
              <tbody>
                {detail.items.map(l => (
                  <tr key={l._id}>
                    <td><strong>{l.productName}</strong><small>{l.sku} · {l.trackBatchExpiry ? 'Batch/Expiry' : 'Standard'}</small></td>
                    <td>{l.orderedQty} {l.unit}</td>
                    <td>{l.acceptedQty || 0}</td>
                    <td>{l.damagedQty || 0}</td>
                    <td>{l.rejectedQty || 0}</td>
                    <td><strong>{l.remainingQty} {l.unit}</strong></td>
                    <td>{money(l.unitCostPaise)}</td>
                    <td>{formatTax(l.taxRateBps)}</td>
                    <td><strong>{money(l.lineTotalPaise)}</strong></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </ScrollableTable>

          <div className="retail-inline-actions" style={{ marginTop: 14 }}>
            {canBuy && detail.status === 'draft' && (
              <>
                <button type="button" className="secondary" disabled={busy} onClick={() => startEdit(detail)}>Edit draft</button>
                <button type="button" disabled={busy} onClick={() => submitDraft(detail._id)}>Submit for approval</button>
                <button type="button" className="reject-button" disabled={busy} onClick={() => cancelOrder(detail._id)}>Cancel draft</button>
              </>
            )}
            {canBuy && (detail.status === 'pending_approval' || (detail.status === 'ordered' && (!detail.appliedGrnIds || !detail.appliedGrnIds.length))) && (
              <button type="button" className="reject-button" disabled={busy} onClick={() => cancelOrder(detail._id)}>Cancel PO</button>
            )}
            {['ordered', 'partially_received'].includes(detail.status) && (
              <Link className="dashboard-cta" to={`/modules/receiving?po=${detail._id}`}>Receive goods (GRN) →</Link>
            )}
          </div>

          {detail.canApprove && (
            <div className="decision-panel" style={{ marginTop: 18 }}>
              <h3>Approval decision</h3>
              <label>Decision note (required when rejecting)
                <textarea rows={2} maxLength={500} value={decisionNote} onChange={e => setDecisionNote(e.target.value)} />
              </label>
              <div className="retail-inline-actions">
                <button type="button" disabled={busy} onClick={() => decide(detail._id, 'approve')}>Approve PO</button>
                <button type="button" className="reject-button" disabled={busy || !decisionNote.trim()} onClick={() => decide(detail._id, 'reject')}>Reject PO</button>
              </div>
            </div>
          )}

          {detail.grns?.length > 0 && (
            <div style={{ marginTop: 18 }}>
              <h3>Recorded goods receipts ({detail.grns.length})</h3>
              <ScrollableTable>
                <table>
                  <thead>
                    <tr>
                      <th>GRN #</th>
                      <th>Received date</th>
                      <th>Received by</th>
                      <th>Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {detail.grns.map(g => (
                      <tr key={g._id}>
                        <td><strong>{g.grnNumber}</strong><small>{g.deliveryReference || 'No ref'}</small></td>
                        <td>{g.receivedDate}</td>
                        <td>{g.receivedByName}</td>
                        <td><span className={`pill ${g.status === 'completed' ? 'good' : 'request-pending'}`}>{g.status}</span></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </ScrollableTable>
            </div>
          )}

          <h3 style={{ marginTop: 18 }}>Order timeline</h3>
          <ol className="request-timeline">
            {detail.history.map((h, i) => (
              <li key={i}>
                <strong>{h.actorName} · {h.action}</strong>
                <small>{h.actorRole} · {new Date(h.at).toLocaleString('en-IN')}</small>
                {h.note && <p>{h.note}</p>}
              </li>
            ))}
          </ol>
        </article>
      )}
    </section>
  );
}
