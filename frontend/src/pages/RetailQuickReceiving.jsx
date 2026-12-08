import { useState } from 'react';
import { Link } from 'react-router-dom';
import ScrollableTable from '../components/ScrollableTable.jsx';
import WorkspaceIcon from '../components/WorkspaceIcon.jsx';
import { useAuth } from '../hooks/useAuth.js';
import { useWorkspaceData } from '../hooks/useWorkspaceData.js';
import { api } from '../services/api.js';
import { money } from '../services/budgetView.js';
import { DECIMAL_UNITS } from '../services/retailMasterView.js';
import { newIdempotencyKey, todayIndiaIso } from '../services/retailProcurementView.js';
import './retail.css';

const blankLine = () => ({
  productId: '',
  qty: '1',
  unitCost: '',
  batchNumber: '',
  expiryDate: '',
  mfgDate: '',
});

function computeQuickLineTotalPaise(line, product) {
  if (!product) return 0;
  const qtyNum = Number(line.qty);
  if (!Number.isFinite(qtyNum) || qtyNum <= 0) return 0;
  const hasCustom = line.unitCost !== undefined && line.unitCost !== null && String(line.unitCost).trim() !== '';
  const unitPaise = hasCustom
    ? Math.round(Number(line.unitCost) * 100)
    : Number(product.purchasePricePaise || 0);
  if (!Number.isFinite(unitPaise) || unitPaise < 0) return 0;
  const milli = Math.round(qtyNum * 1000);
  return Math.round((milli * unitPaise) / 1000);
}

export default function RetailQuickReceiving() {
  const { session } = useAuth();
  const isOwner = session.user.role === 'admin';

  const stores = useWorkspaceData(isOwner ? '/retail/stores' : null);
  const vendors = useWorkspaceData(isOwner ? '/retail/vendors' : null);
  const products = useWorkspaceData(isOwner ? '/retail/products' : null);
  const receipts = useWorkspaceData(isOwner ? '/retail/quick-receipts' : null);

  const activeStores = (stores.data || []).filter(s => s.active !== false);
  const activeVendors = (vendors.data || []).filter(v => v.active !== false);
  const activeProducts = (products.data || []).filter(p => p.active !== false);
  const isSingleStore = activeStores.length === 1;
  const isMultiStore = activeStores.length > 1;
  const productMap = new Map(activeProducts.map(p => [String(p._id), p]));

  const [storeId, setStoreId] = useState('');
  const [vendorId, setVendorId] = useState('');
  const [receivedDate, setReceivedDate] = useState(() => todayIndiaIso());
  const [deliveryReference, setDeliveryReference] = useState('');
  const [notes, setNotes] = useState('');
  const [lines, setLines] = useState(() => [blankLine()]);
  const [idempotencyKey, setIdempotencyKey] = useState(() => newIdempotencyKey());
  const [historySearch, setHistorySearch] = useState('');
  const [selectedReceipt, setSelectedReceipt] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');

  if (!isOwner) {
    return (
      <section className="content">
        <h1>Receive Stock</h1>
        <p>Only the shop Owner / Admin can record incoming stock deliveries.</p>
      </section>
    );
  }

  const today = todayIndiaIso();

  function rotateKeyIfAfterError() {
    if (error) {
      setIdempotencyKey(newIdempotencyKey());
    }
  }

  function updateLine(index, patch) {
    rotateKeyIfAfterError();
    setLines(prev => prev.map((line, i) => (i === index ? { ...line, ...patch } : line)));
  }

  function addLine() {
    rotateKeyIfAfterError();
    setLines(prev => [...prev, blankLine()]);
  }

  function removeLine(index) {
    rotateKeyIfAfterError();
    setLines(prev => (prev.length > 1 ? prev.filter((_, i) => i !== index) : prev));
  }

  function resetDraft() {
    setStoreId('');
    setVendorId('');
    setReceivedDate(todayIndiaIso());
    setDeliveryReference('');
    setNotes('');
    setLines([blankLine()]);
    setIdempotencyKey(newIdempotencyKey());
    setError('');
  }

  async function submitQuickReceive(e) {
    e.preventDefault();
    if (busy) return;
    if (!activeStores.length) {
      setError('No active store is enabled for this shop. Configure or reactivate a store first.');
      return;
    }
    if (isMultiStore && !storeId) {
      setError('Select a store before confirming stock receipt.');
      return;
    }

    setBusy(true);
    setError('');
    setMessage('');
    try {
      const payload = {
        idempotencyKey,
        ...(isMultiStore ? { storeId } : (isSingleStore ? { storeId: activeStores[0]._id } : {})),
        vendorId,
        receivedDate,
        deliveryReference,
        notes,
        items: lines.map(line => {
          const product = productMap.get(line.productId);
          return {
            productId: line.productId,
            qty: line.qty,
            ...(String(line.unitCost ?? '').trim() !== '' ? { unitCost: String(line.unitCost).trim() } : {}),
            ...(product?.trackBatchExpiry ? {
              batchNumber: line.batchNumber,
              expiryDate: line.expiryDate,
              ...(line.mfgDate ? { mfgDate: line.mfgDate } : {}),
            } : {}),
          };
        }),
      };

      const created = await api('/retail/quick-receipts', {
        method: 'POST',
        body: JSON.stringify(payload),
      });

      setMessage(`Stock updated · Receipt ${created.grnNumber} (${created.storeCode}) completed.`);
      setSelectedReceipt(created);
      setVendorId('');
      setDeliveryReference('');
      setNotes('');
      setLines([blankLine()]);
      setIdempotencyKey(newIdempotencyKey());
      await receipts.reload();
    } catch (err) {
      setError(err.message);
      await receipts.reload();
    } finally {
      setBusy(false);
    }
  }

  async function resumeReceipt(id) {
    if (busy) return;
    setBusy(true);
    setError('');
    setMessage('');
    try {
      const resumed = await api(`/retail/quick-receipts/${id}/reconcile`, {
        method: 'POST',
        body: '{}',
      });
      setMessage(`Receipt ${resumed.grnNumber} recovered and stock updated.`);
      setSelectedReceipt(resumed);
      await receipts.reload();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  const completedReceipts = receipts.data.filter(r => r.status === 'completed');
  const pendingReceipts = receipts.data.filter(r => r.status !== 'completed');
  const completedTotalPaise = completedReceipts.reduce((sum, r) => sum + Number(r.totalCostPaise || 0), 0);

  const estimatedTotalPaise = lines.reduce(
    (sum, line) => sum + computeQuickLineTotalPaise(line, productMap.get(line.productId)),
    0,
  );

  const filteredHistory = receipts.data.filter(r => {
    const q = historySearch.trim().toLowerCase();
    if (!q) return true;
    return `${r.grnNumber} ${r.vendorName} ${r.deliveryReference || ''} ${r.storeCode} ${r.storeName}`.toLowerCase().includes(q);
  });

  return (
    <section className="content page-enter">
      <span className="eyebrow">SHOP INVENTORY / QUICK STOCK RECEIVING</span>
      <div className="toolbar">
        <div>
          <h1>Receive Stock</h1>
          <p>Select a supplier, enter received product quantities and add stock directly to shelf inventory.</p>
        </div>
        <div className="retail-inline-actions">
          <Link className="secondary" to="/modules/vendors">Manage suppliers →</Link>
          <Link className="secondary" to="/modules/inventory">View live stock →</Link>
        </div>
      </div>

      <div className="cards request-stats">
        <article className="stat-approved">
          <span className="pf-stat-label">Completed receipts<WorkspaceIcon name="quick-receive" size={18} /></span>
          <strong>{receipts.loading ? '…' : completedReceipts.length}</strong>
          <small>Added to sellable stock</small>
        </article>
        <article>
          <span className="pf-stat-label">Active suppliers<WorkspaceIcon name="vendors" size={18} /></span>
          <strong>{vendors.loading ? '…' : activeVendors.length}</strong>
          <small>Available for receiving</small>
        </article>
        <article>
          <span className="pf-stat-label">Total received value<WorkspaceIcon name="budgets" size={18} /></span>
          <strong className="money-value">{receipts.loading ? '…' : money(completedTotalPaise)}</strong>
          <small>Historical purchase cost</small>
        </article>
        <article className={pendingReceipts.length > 0 ? 'stat-rejected' : 'stat-approved'}>
          <span className="pf-stat-label">Pending recovery<WorkspaceIcon name="activity" size={18} /></span>
          <strong>{receipts.loading ? '…' : pendingReceipts.length}</strong>
          <small>{pendingReceipts.length > 0 ? 'Interrupted receipts ready to resume' : 'All receipts posted'}</small>
        </article>
      </div>

      {(error || stores.error || vendors.error || products.error || receipts.error) && (
        <p className="error" role="alert">
          {error || stores.error || vendors.error || products.error || receipts.error}
        </p>
      )}
      {message && <p className="success" role="status">{message}</p>}

      {!stores.loading && !activeStores.length && (
        <p className="error" role="alert">
          No active store is currently configured. Enable or configure a store before receiving stock.
        </p>
      )}

      {!vendors.loading && !activeVendors.length && (
        <article className="panel">
          <strong>Add a supplier first</strong>
          <p>Register at least one active supplier before recording incoming stock deliveries.</p>
          <Link className="dashboard-cta" to="/modules/vendors">Add supplier →</Link>
        </article>
      )}

      <form className="panel mvp-form-panel" onSubmit={submitQuickReceive}>
        <div className="toolbar">
          <div>
            <h2>New quick stock receipt</h2>
            {isSingleStore && (
              <small>Receiving into: <strong>{activeStores[0].name} ({activeStores[0].code})</strong></small>
            )}
          </div>
          <button type="button" className="secondary" disabled={busy} onClick={resetDraft}>
            Clear draft
          </button>
        </div>

        <div className="form-grid">
          {isMultiStore && (
            <label>Store (required)
              <select
                value={storeId}
                onChange={e => { rotateKeyIfAfterError(); setStoreId(e.target.value); }}
                required
              >
                <option value="">Select store…</option>
                {activeStores.map(s => (
                  <option key={s._id} value={s._id}>{s.name} ({s.code})</option>
                ))}
              </select>
            </label>
          )}

          <label>Supplier (required)
            <select
              value={vendorId}
              onChange={e => { rotateKeyIfAfterError(); setVendorId(e.target.value); }}
              required
              disabled={!activeVendors.length}
            >
              <option value="">Choose supplier…</option>
              {activeVendors.map(v => (
                <option key={v._id} value={v._id}>{v.name}{v.category ? ` · ${v.category}` : ''}</option>
              ))}
            </select>
          </label>

          <label>Received date
            <input
              type="date"
              max={today}
              value={receivedDate}
              onChange={e => { rotateKeyIfAfterError(); setReceivedDate(e.target.value); }}
              required
            />
          </label>

          <label>Supplier bill / ref (optional)
            <input
              maxLength={80}
              placeholder="e.g. INV-2041"
              value={deliveryReference}
              onChange={e => { rotateKeyIfAfterError(); setDeliveryReference(e.target.value); }}
            />
          </label>

          <label>Notes (optional)
            <input
              maxLength={500}
              placeholder="Optional delivery note"
              value={notes}
              onChange={e => { rotateKeyIfAfterError(); setNotes(e.target.value); }}
            />
          </label>
        </div>

        <div className="toolbar mvp-form-actions">
          <h3>Products received ({lines.length})</h3>
          <button type="button" className="secondary" disabled={busy || !activeProducts.length} onClick={addLine}>
            + Add product
          </button>
        </div>

        <ScrollableTable>
          <table>
            <thead>
              <tr>
                <th>Product</th>
                <th>Quantity</th>
                <th>Unit cost (optional ₹)</th>
                <th>Batch &amp; expiry (if tracked)</th>
                <th>Line total</th>
                <th>Action</th>
              </tr>
            </thead>
            <tbody>
              {lines.map((line, idx) => {
                const prod = productMap.get(line.productId);
                const isDecimal = prod && DECIMAL_UNITS.has(prod.unit);
                const defaultCost = prod ? (Number(prod.purchasePricePaise || 0) / 100).toFixed(2) : '';
                const lineTotalPaise = computeQuickLineTotalPaise(line, prod);
                return (
                  <tr key={idx}>
                    <td>
                      <select
                        aria-label={`Product line ${idx + 1}`}
                        value={line.productId}
                        onChange={e => updateLine(idx, {
                          productId: e.target.value,
                          batchNumber: '',
                          expiryDate: '',
                          mfgDate: '',
                        })}
                        required
                      >
                        <option value="">Select product…</option>
                        {activeProducts.map(p => (
                          <option key={p._id} value={p._id}>{p.name} ({p.sku} · {p.unit})</option>
                        ))}
                      </select>
                    </td>
                    <td>
                      <input
                        aria-label={`Quantity line ${idx + 1}`}
                        type="number"
                        step={isDecimal ? '0.001' : '1'}
                        min={isDecimal ? '0.001' : '1'}
                        value={line.qty}
                        onChange={e => updateLine(idx, { qty: e.target.value })}
                        required
                      />
                      {prod && <small>{prod.unit}</small>}
                    </td>
                    <td>
                      <input
                        aria-label={`Unit cost line ${idx + 1}`}
                        type="number"
                        min="0"
                        step="0.01"
                        placeholder={defaultCost ? `Catalog ₹${defaultCost}` : 'Catalog cost'}
                        value={line.unitCost}
                        onChange={e => updateLine(idx, { unitCost: e.target.value })}
                      />
                    </td>
                    <td>
                      {prod?.trackBatchExpiry ? (
                        <div className="retail-inline-actions">
                          <input
                            aria-label={`Batch code line ${idx + 1}`}
                            placeholder="Batch code *"
                            maxLength={64}
                            value={line.batchNumber}
                            onChange={e => updateLine(idx, { batchNumber: e.target.value })}
                            required
                          />
                          <input
                            aria-label={`Expiry date line ${idx + 1}`}
                            type="date"
                            min={receivedDate}
                            value={line.expiryDate}
                            onChange={e => updateLine(idx, { expiryDate: e.target.value })}
                            required
                          />
                        </div>
                      ) : (
                        <small>Not expiry tracked</small>
                      )}
                    </td>
                    <td><strong>{money(lineTotalPaise)}</strong></td>
                    <td>
                      <button
                        type="button"
                        className="secondary"
                        disabled={busy || lines.length <= 1}
                        onClick={() => removeLine(idx)}
                      >
                        Remove
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </ScrollableTable>

        <div className="toolbar mvp-form-actions">
          <strong>Estimated receipt total: {money(estimatedTotalPaise)}</strong>
          <button
            type="submit"
            disabled={busy || !activeStores.length || !activeVendors.length || !activeProducts.length}
          >
            {busy ? 'Receiving stock…' : 'Confirm & Add Stock'}
          </button>
        </div>
      </form>

      <article className="panel">
        <div className="toolbar mvp-toolbar">
          <h2>Receiving history ({filteredHistory.length})</h2>
          <div className="retail-inline-actions mvp-filters">
            <input
              aria-label="Search receiving history"
              placeholder="Search receipt #, supplier, bill ref or store…"
              value={historySearch}
              onChange={e => setHistorySearch(e.target.value)}
            />
          </div>
        </div>

        {receipts.loading ? (
          <p className="empty">Loading receiving history…</p>
        ) : filteredHistory.length ? (
          <ScrollableTable>
            <table>
              <thead>
                <tr>
                  <th>Receipt #</th>
                  <th>Date</th>
                  <th>Supplier</th>
                  <th>Store</th>
                  <th>Items</th>
                  <th>Total cost</th>
                  <th>Status</th>
                  <th>Action</th>
                </tr>
              </thead>
              <tbody>
                {filteredHistory.map(r => (
                  <tr key={r._id}>
                    <td><strong>{r.grnNumber}</strong></td>
                    <td>{r.receivedDate}</td>
                    <td>
                      {r.vendorName}
                      {r.deliveryReference && <small><br />Ref: {r.deliveryReference}</small>}
                    </td>
                    <td>{r.storeCode}</td>
                    <td>{r.items?.length || 0}</td>
                    <td>{money(r.totalCostPaise || 0)}</td>
                    <td>
                      <span className={`pill ${r.status === 'completed' ? 'request-approved' : 'request-pending'}`}>
                        {r.status === 'completed' ? 'Completed' : 'Pending recovery'}
                      </span>
                    </td>
                    <td>
                      <div className="retail-inline-actions">
                        <button type="button" className="secondary" onClick={() => setSelectedReceipt(r)}>View</button>
                        {r.status !== 'completed' && (
                          <button type="button" disabled={busy} onClick={() => resumeReceipt(r._id)}>Resume</button>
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
            <strong>No quick stock receipts yet</strong>
            <p>Submit the form above to record your first incoming supplier delivery.</p>
          </div>
        )}
      </article>

      {selectedReceipt && (
        <article className="panel reveal mvp-form-actions">
          <div className="toolbar">
            <div>
              <span className="eyebrow">QUICK STOCK RECEIPT</span>
              <h2>{selectedReceipt.grnNumber} · {selectedReceipt.vendorName}</h2>
            </div>
            <button type="button" className="secondary" onClick={() => setSelectedReceipt(null)}>Close</button>
          </div>

          <div className="request-meta">
            <span>Store<strong>{selectedReceipt.storeName} ({selectedReceipt.storeCode})</strong></span>
            <span>Received date<strong>{selectedReceipt.receivedDate}</strong></span>
            <span>Supplier ref<strong>{selectedReceipt.deliveryReference || '—'}</strong></span>
            <span>Total cost<strong>{money(selectedReceipt.totalCostPaise || 0)}</strong></span>
            <span>Recorded by<strong>{selectedReceipt.receivedByName}</strong></span>
          </div>
          {selectedReceipt.notes && <p><small>Notes: {selectedReceipt.notes}</small></p>}

          <ScrollableTable>
            <table>
              <thead>
                <tr>
                  <th>Product</th>
                  <th>Received qty</th>
                  <th>Unit cost</th>
                  <th>Line total</th>
                  <th>Batch / Expiry</th>
                </tr>
              </thead>
              <tbody>
                {(selectedReceipt.items || []).map((item, idx) => {
                  const lineTotal = Math.round((Math.round(Number(item.acceptedQty || 0) * 1000) * Number(item.unitCostPaise || 0)) / 1000);
                  const batchText = (item.batches || [])
                    .filter(b => b.batchNumber || b.expiryDate)
                    .map(b => `${b.batchNumber || 'Lot'}${b.expiryDate ? ` (Exp: ${b.expiryDate})` : ''}`)
                    .join(', ');
                  return (
                    <tr key={`${item.productId}-${idx}`}>
                      <td><strong>{item.productName}</strong><br /><small>{item.sku}</small></td>
                      <td>{item.acceptedQty} {item.unit}</td>
                      <td>{money(item.unitCostPaise || 0)}</td>
                      <td>{money(lineTotal)}</td>
                      <td>{batchText || '—'}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </ScrollableTable>
        </article>
      )}
    </section>
  );
}
