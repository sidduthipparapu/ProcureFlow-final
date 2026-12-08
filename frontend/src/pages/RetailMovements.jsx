import { useEffect, useState } from 'react';
import ScrollableTable from '../components/ScrollableTable.jsx';
import WorkspaceIcon from '../components/WorkspaceIcon.jsx';
import { useAuth } from '../hooks/useAuth.js';
import { useWorkspaceData } from '../hooks/useWorkspaceData.js';
import { money } from '../services/budgetView.js';
import { canSeeInventoryCost, fetchMovements } from '../services/retailInventoryService.js';
import './purchase.css';
import './sourcing.css';
import './retail.css';

const TYPES = [
  'grn_receipt',
  'adjustment_in',
  'adjustment_out',
  'transfer_in',
  'transfer_out',
  'wastage',
  'quarantine_hold',
  'quarantine_release',
  'sale',
];

export default function RetailMovements() {
  const { session } = useAuth();
  const showCost = canSeeInventoryCost(session.user.role);
  const stores = useWorkspaceData('/retail/stores');

  const [storeId, setStoreId] = useState('');
  const [type, setType] = useState('all');
  const [stockBucket, setStockBucket] = useState('all');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [search, setSearch] = useState('');
  const [rows, setRows] = useState([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [error, setError] = useState('');

  async function load(p = page) {
    setError('');
    try {
      const data = await fetchMovements({ storeId, type, stockBucket, fromDate, toDate, search, page: p, limit: 25 });
      setRows(data.items || []);
      setTotal(data.total || 0);
    } catch (err) {
      setError(err.message);
    }
  }

  useEffect(() => {
    load(page);
  }, [storeId, type, stockBucket, page]);

  return (
    <section className="content page-enter">
      <div className="module-hero">
        <div>
          <span className="eyebrow">IMMUTABLE STOCK LEDGER</span>
          <h1>Stock movements</h1>
          <p className="muted">Append-only audit trail across receipts, transfers, adjustments, wastage &amp; quarantine.</p>
        </div>
      </div>

      {error && <div className="auth-error" role="alert" style={{ marginBottom: 12 }}>{error}</div>}

      <article className="panel">
        <div className="toolbar">
          <h2><WorkspaceIcon name="movements" size={18} /> Ledger ({total})</h2>
          <div className="retail-inline-actions">
            <select value={storeId} onChange={e => { setPage(1); setStoreId(e.target.value); }}>
              <option value="">All stores</option>
              {(stores.data || []).map(s => <option key={s._id} value={s._id}>{s.name} ({s.code})</option>)}
            </select>
            <select value={type} onChange={e => { setPage(1); setType(e.target.value); }}>
              <option value="all">All types</option>
              {TYPES.map(t => <option key={t} value={t}>{t}</option>)}
            </select>
            <select value={stockBucket} onChange={e => { setPage(1); setStockBucket(e.target.value); }}>
              <option value="all">All buckets</option>
              <option value="sellable">Sellable</option>
              <option value="quarantined">Quarantined</option>
            </select>
            <input type="date" value={fromDate} onChange={e => setFromDate(e.target.value)} />
            <input type="date" value={toDate} onChange={e => setToDate(e.target.value)} />
            <input placeholder="Search SKU / reason" value={search} onChange={e => setSearch(e.target.value)} onKeyDown={e => e.key === 'Enter' && load(1)} />
            <button type="button" className="btn btn-secondary" onClick={() => load(1)}>Apply</button>
          </div>
        </div>

        <ScrollableTable>
          <table>
            <thead>
              <tr>
                <th>Time</th>
                <th>Store</th>
                <th>Product</th>
                <th>Type</th>
                <th>Bucket</th>
                <th>Delta</th>
                {showCost && <th>Unit Cost</th>}
                <th>Reason &amp; Reference</th>
                <th>Actor</th>
              </tr>
            </thead>
            <tbody>
              {rows.length === 0 ? (
                <tr><td colSpan={showCost ? 9 : 8} className="muted">No movements match these filters.</td></tr>
              ) : rows.map(m => (
                <tr key={m._id}>
                  <td>{new Date(m.at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })}</td>
                  <td>{m.storeCode}</td>
                  <td><strong>{m.productName}</strong> <span className="muted">({m.sku})</span></td>
                  <td>{m.type}</td>
                  <td>
                    <span className={`status-pill ${m.stockBucket === 'quarantined' ? 'request-pending' : 'request-approved'}`}>
                      {m.stockBucket}
                    </span>
                  </td>
                  <td><strong style={{ color: m.quantityDelta >= 0 ? '#166534' : '#991b1b' }}>{m.quantityDelta > 0 ? `+${m.quantityDelta}` : m.quantityDelta} {m.unit}</strong></td>
                  {showCost && <td>{money(m.unitCostPaise || 0)}</td>}
                  <td>{m.reason}</td>
                  <td>{m.actorName} ({m.actorRole})</td>
                </tr>
              ))}
            </tbody>
          </table>
        </ScrollableTable>

        <div className="retail-inline-actions" style={{ marginTop: 12 }}>
          <button type="button" className="btn btn-secondary" disabled={page <= 1} onClick={() => setPage(p => p - 1)}>Previous</button>
          <span className="muted">Page {page}</span>
          <button type="button" className="btn btn-secondary" disabled={page * 25 >= total} onClick={() => setPage(p => p + 1)}>Next</button>
        </div>
      </article>
    </section>
  );
}
