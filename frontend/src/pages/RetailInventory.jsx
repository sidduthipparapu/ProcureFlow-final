import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import ScrollableTable from '../components/ScrollableTable.jsx';
import WorkspaceIcon from '../components/WorkspaceIcon.jsx';
import { useAuth } from '../hooks/useAuth.js';
import { useWorkspaceData } from '../hooks/useWorkspaceData.js';
import { money } from '../services/budgetView.js';
import {
  newOpKey,
  formatUnitTotals,
  canSeeInventoryCost,
  fetchSummary,
  fetchStock,
  fetchLots,
  createAdjustment,
} from '../services/retailInventoryService.js';
import './retail.css';

const SIMPLE_REASONS = [
  ['found_stock', 'Stock restock / found'],
  ['data_correction', 'Count correction'],
  ['shrinkage', 'Damaged / wastage'],
  ['sampling_or_internal_use', 'Shop use / sampling'],
];

export default function RetailInventory() {
  const { session } = useAuth();
  const role = session.user.role;
  const isOwner = role === 'admin';
  const showCost = canSeeInventoryCost(role);

  const products = useWorkspaceData('/retail/products');
  const activeProducts = (products.data || []).filter(p => p.active !== false);

  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [summary, setSummary] = useState(null);
  const [stockRows, setStockRows] = useState([]);
  const [loading, setLoading] = useState(true);

  const [selectedRow, setSelectedRow] = useState(null);
  const [selectedLots, setSelectedLots] = useState([]);

  const [openAdjust, setOpenAdjust] = useState(false);
  const [adjProductId, setAdjProductId] = useState('');
  const [adjDirection, setAdjDirection] = useState('add');
  const [adjQty, setAdjQty] = useState('1');
  const [adjReason, setAdjReason] = useState('found_stock');
  const [adjBatch, setAdjBatch] = useState('');
  const [adjExpiry, setAdjExpiry] = useState('');
  const [adjNotes, setAdjNotes] = useState('');
  const [adjKey, setAdjKey] = useState(() => newOpKey('adj'));

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');

  async function refresh() {
    setLoading(true);
    setError('');
    try {
      const [sum, stk] = await Promise.all([
        fetchSummary({}),
        fetchStock({ search, status: statusFilter, limit: 100 }),
      ]);
      setSummary(sum);
      setStockRows(stk.items || []);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    refresh();
  }, [statusFilter]);

  async function openBatches(row) {
    setSelectedRow(row);
    try {
      const data = await fetchLots({ storeId: row.storeId, productId: row.productId, status: 'active', limit: 50 });
      setSelectedLots(data.items || []);
    } catch (err) {
      setError(err.message);
    }
  }

  function openQuickAdjustForProduct(row) {
    setAdjProductId(String(row.productId));
    setAdjDirection('add');
    setAdjQty('1');
    setAdjReason('found_stock');
    setAdjBatch('');
    setAdjExpiry('');
    setAdjNotes('');
    setAdjKey(newOpKey('adj'));
    setOpenAdjust(true);
    setError('');
    setMessage('');
  }

  async function handleAdjustSubmit(e) {
    e.preventDefault();
    if (!isOwner || busy) return;
    setBusy(true);
    setError('');
    setMessage('');
    try {
      const qtyNum = Number(adjQty);
      const signed = adjDirection === 'remove' ? -Math.abs(qtyNum) : Math.abs(qtyNum);
      const res = await createAdjustment({
        idempotencyKey: adjKey,
        mode: 'manual_delta',
        reasonCode: adjReason,
        notes: adjNotes,
        lines: [{
          productId: adjProductId,
          deltaQty: signed,
          ...(adjBatch ? { batchNumber: adjBatch } : {}),
          ...(adjExpiry ? { expiryDate: adjExpiry } : {}),
        }],
      });
      setMessage(`Stock updated (${res.adjustmentNumber}).`);
      setOpenAdjust(false);
      setAdjKey(newOpKey('adj'));
      await refresh();
      if (selectedRow) await openBatches(selectedRow);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  const chosenProduct = activeProducts.find(p => String(p._id) === adjProductId);

  return (
    <section className="content page-enter">
      <span className="eyebrow">SHOP INVENTORY / LIVE BALANCES</span>
      <div className="toolbar">
        <div>
          <h1>Stock &amp; Inventory</h1>
          <p>{isOwner ? 'Check live shelf quantities and record simple stock additions or reductions.' : 'Read-only live shop stock quantities.'}</p>
        </div>
        {isOwner && (
          <div className="retail-inline-actions">
            <Link className="secondary" to="/modules/quick-receive">Receive stock →</Link>
            <button
              type="button"
              onClick={() => {
                setOpenAdjust(v => !v);
                setError('');
                setMessage('');
                setAdjKey(newOpKey('adj'));
              }}
            >
              {openAdjust ? 'Close adjustment' : '+ Quick stock adjustment'}
            </button>
          </div>
        )}
      </div>

      {error && <p className="error" role="alert">{error}</p>}
      {message && <p className="success" role="status">{message}</p>}

      <div className="cards request-stats">
        <article className="stat-approved">
          <span className="pf-stat-label">In-stock SKUs<WorkspaceIcon name="inventory" size={18} /></span>
          <strong>{loading ? '…' : (summary?.totalActiveSkus ?? 0)}</strong>
          <small>Active sellable products</small>
        </article>
        <article>
          <span className="pf-stat-label">Sellable quantities<WorkspaceIcon name="products" size={18} /></span>
          <strong className="mvp-phase-value">{loading ? '…' : formatUnitTotals(summary?.totalsByUnit || [])}</strong>
          <small>Excludes expired &amp; held stock</small>
        </article>
        <article className={(summary?.lowStockCount || 0) > 0 ? 'stat-rejected' : 'stat-approved'}>
          <span className="pf-stat-label">Low-stock alerts<WorkspaceIcon name="replenishment" size={18} /></span>
          <strong>{loading ? '…' : (summary?.lowStockCount ?? 0)}</strong>
          <small>At or below threshold</small>
        </article>
        {showCost && (
          <article>
            <span className="pf-stat-label">Stock value (cost)<WorkspaceIcon name="budgets" size={18} /></span>
            <strong className="money-value">{loading ? '…' : money(summary?.valuationPaise || 0)}</strong>
            <small>Owner cost valuation</small>
          </article>
        )}
      </div>

      {isOwner && openAdjust && (
        <form className="panel reveal mvp-form-panel" onSubmit={handleAdjustSubmit}>
          <div className="toolbar">
            <h2>Quick stock adjustment</h2>
            <button type="button" className="secondary" onClick={() => setOpenAdjust(false)}>Cancel</button>
          </div>
          <div className="form-grid">
            <label>Product
              <select value={adjProductId} onChange={e => setAdjProductId(e.target.value)} required>
                <option value="">Choose a product</option>
                {activeProducts.map(p => (
                  <option key={p._id} value={p._id}>{p.name} ({p.sku} · {p.unit})</option>
                ))}
              </select>
            </label>
            <label>Action
              <select value={adjDirection} onChange={e => setAdjDirection(e.target.value)}>
                <option value="add">Add to stock (+)</option>
                <option value="remove">Remove from stock (-)</option>
              </select>
            </label>
            <label>Quantity {chosenProduct ? `(${chosenProduct.unit})` : ''}
              <input type="number" step="0.001" min="0.001" value={adjQty} onChange={e => setAdjQty(e.target.value)} required />
            </label>
            <label>Reason
              <select value={adjReason} onChange={e => setAdjReason(e.target.value)}>
                {SIMPLE_REASONS.map(([val, lbl]) => <option key={val} value={val}>{lbl}</option>)}
              </select>
            </label>
            {adjDirection === 'add' && chosenProduct?.trackBatchExpiry && (
              <>
                <label>Batch code<input value={adjBatch} onChange={e => setAdjBatch(e.target.value)} placeholder="e.g. B-101" required /></label>
                <label>Expiry date<input type="date" value={adjExpiry} onChange={e => setAdjExpiry(e.target.value)} required /></label>
              </>
            )}
            <label>Notes (optional)
              <input value={adjNotes} onChange={e => setAdjNotes(e.target.value)} placeholder="Optional note" />
            </label>
          </div>
          <div className="retail-inline-actions mvp-form-actions">
            <button type="submit" disabled={busy}>{busy ? 'Updating…' : 'Save adjustment'}</button>
          </div>
        </form>
      )}

      <article className="panel">
        <div className="toolbar mvp-toolbar">
          <h2>Current stock ({stockRows.length})</h2>
          <div className="retail-inline-actions mvp-filters">
            <input
              aria-label="Search stock"
              placeholder="Search item or SKU…"
              value={search}
              onChange={e => setSearch(e.target.value)}
              onKeyDown={e => e.key === 'Enter' && refresh()}
            />
            <select aria-label="Filter stock status" value={statusFilter} onChange={e => setStatusFilter(e.target.value)}>
              <option value="all">All items</option>
              <option value="in_stock">In stock</option>
              <option value="low_stock">Low stock</option>
              <option value="out_of_stock">Out of stock</option>
            </select>
            <button type="button" className="secondary" onClick={refresh}>Search</button>
          </div>
        </div>

        <ScrollableTable>
          <table>
            <thead>
              <tr>
                <th>Product</th>
                <th>Category</th>
                <th>Available</th>
                <th>Threshold</th>
                <th>Status</th>
                {showCost && <th>Stock Value</th>}
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {stockRows.length === 0 ? (
                <tr>
                  <td colSpan={showCost ? 7 : 6} className="empty">
                    {loading ? 'Loading shop stock…' : 'No stock records match this view.'}
                  </td>
                </tr>
              ) : stockRows.map(row => {
                const statusText = row.availableQty <= 0 ? 'Out of stock' : row.isLowStock ? 'Low stock' : 'In stock';
                const pillCls = row.availableQty <= 0 || row.isLowStock ? 'request-rejected' : 'request-approved';
                return (
                  <tr key={`${row.storeId}:${row.productId}`}>
                    <td>
                      <strong>{row.productName}</strong>
                      <br />
                      <small>{row.sku} · {row.unit}</small>
                    </td>
                    <td>{row.category}</td>
                    <td><strong>{row.availableQty} {row.unit}</strong></td>
                    <td>{row.reorderThreshold} {row.unit}</td>
                    <td><span className={`pill ${pillCls}`}>{statusText}</span></td>
                    {showCost && <td>{money(row.valuationPaise || 0)}</td>}
                    <td>
                      <div className="retail-inline-actions">
                        {isOwner && (
                          <button type="button" className="secondary" onClick={() => openQuickAdjustForProduct(row)}>
                            Adjust
                          </button>
                        )}
                        <button type="button" className="secondary" onClick={() => openBatches(row)}>
                          Batches ({row.activeLotCount})
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </ScrollableTable>
      </article>

      {selectedRow && (
        <article className="panel reveal">
          <div className="toolbar">
            <h3>Active batches — {selectedRow.productName}</h3>
            <button type="button" className="secondary" onClick={() => setSelectedRow(null)}>Close</button>
          </div>
          <ScrollableTable>
            <table>
              <thead>
                <tr>
                  <th>Batch</th>
                  <th>Expiry</th>
                  <th>Quantity on hand</th>
                  <th>Received</th>
                  {showCost && <th>Unit cost</th>}
                </tr>
              </thead>
              <tbody>
                {selectedLots.length === 0 ? (
                  <tr><td colSpan={showCost ? 5 : 4} className="empty">No active batches on hand.</td></tr>
                ) : selectedLots.map(lot => (
                  <tr key={lot._id}>
                    <td>{lot.batchNumber || 'Standard'}</td>
                    <td>{lot.expiryDate || '—'}</td>
                    <td><strong>{lot.quantityOnHand} {lot.unit}</strong></td>
                    <td>{new Date(lot.receivedAt).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata' })}</td>
                    {showCost && <td>{money(lot.unitCostPaise || 0)}</td>}
                  </tr>
                ))}
              </tbody>
            </table>
          </ScrollableTable>
        </article>
      )}
    </section>
  );
}
