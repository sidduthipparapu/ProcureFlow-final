import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import ScrollableTable from '../components/ScrollableTable.jsx';
import WorkspaceIcon from '../components/WorkspaceIcon.jsx';
import { useAuth } from '../hooks/useAuth.js';
import { useWorkspaceData } from '../hooks/useWorkspaceData.js';
import { money } from '../services/budgetView.js';
import { formatTax } from '../services/retailMasterView.js';
import { statusLabel, statusPillClass } from '../services/retailInventoryService.js';
import { fetchSales, fetchSaleDetail, reconcilePosSale } from '../services/retailSalesService.js';
import { todayIndiaIso } from '../services/retailProcurementView.js';
import './retail.css';

export default function RetailSalesHistory() {
  const { session } = useAuth();
  const role = session.user.role;
  const isOwner = role === 'admin';
  const allowed = ['admin', 'employee'].includes(role);

  const stores = useWorkspaceData(isOwner ? '/retail/stores' : null);
  const activeStores = (stores.data || []).filter(s => s.active !== false);

  const [storeId, setStoreId] = useState('all');
  const [dateFilter, setDateFilter] = useState('');
  const [search, setSearch] = useState('');
  const [sales, setSales] = useState([]);
  const [summary, setSummary] = useState({ billsCount: 0, totalSalesPaise: 0 });
  const [selectedBill, setSelectedBill] = useState(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');

  async function reload() {
    if (!allowed) return;
    setLoading(true);
    setError('');
    try {
      const res = await fetchSales({
        storeId: isOwner ? storeId : undefined,
        date: dateFilter || undefined,
        search: search || undefined,
        limit: 100,
      });
      setSales(res.items || []);
      setSummary(res.summary || { billsCount: 0, totalSalesPaise: 0 });
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    reload();
  }, [storeId, dateFilter]);

  async function openBill(id) {
    setError('');
    try {
      const detail = await fetchSaleDetail(id);
      setSelectedBill(detail);
    } catch (err) {
      setError(err.message);
    }
  }

  async function resumeBill(id) {
    if (busy) return;
    setBusy(true);
    setError('');
    setMessage('');
    try {
      const resumed = await reconcilePosSale(id);
      setMessage(`Bill ${resumed.billNumber} completed cleanly.`);
      setSelectedBill(resumed);
      await reload();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  if (!allowed) {
    return (
      <section className="content">
        <h1>Sales History</h1>
        <p>Only Shop Owners and Cashiers can view sales history.</p>
      </section>
    );
  }

  const today = todayIndiaIso();

  return (
    <section className="content page-enter">
      <div className="pos-no-print">
        <span className="eyebrow">COUNTER CHECKOUT / SALES HISTORY</span>
        <div className="toolbar">
          <div>
            <h1>Sales History</h1>
            <p>Review completed bills, cash collected and itemized receipts.</p>
          </div>
          <Link className="dashboard-cta" to="/modules/pos">+ New POS Bill →</Link>
        </div>

        <div className="cards request-stats">
          <article className="stat-approved">
            <span className="pf-stat-label">Completed bills<WorkspaceIcon name="sales" size={18} /></span>
            <strong>{loading ? '…' : summary.billsCount}</strong>
            <small>{dateFilter ? `For ${dateFilter}` : 'Recent bills'}</small>
          </article>
          <article className="stat-approved">
            <span className="pf-stat-label">Cash sales total<WorkspaceIcon name="pos" size={18} /></span>
            <strong className="money-value">{loading ? '…' : money(summary.totalSalesPaise || 0)}</strong>
            <small>Tax-inclusive customer total</small>
          </article>
          <article className={sales.some(s => s.status !== 'completed') ? 'stat-rejected' : 'stat-approved'}>
            <span className="pf-stat-label">Needs recovery<WorkspaceIcon name="activity" size={18} /></span>
            <strong>{loading ? '…' : sales.filter(s => s.status !== 'completed').length}</strong>
            <small>Interrupted checkouts</small>
          </article>
        </div>

        {error && <p className="error" role="alert">{error}</p>}
        {message && <p className="success" role="status">{message}</p>}

        <article className="panel">
          <div className="toolbar mvp-toolbar">
            <h2>Bills ({sales.length})</h2>
            <div className="retail-inline-actions mvp-filters">
              {isOwner && activeStores.length > 1 && (
                <select aria-label="Filter by store" value={storeId} onChange={e => setStoreId(e.target.value)}>
                  <option value="all">All stores</option>
                  {activeStores.map(s => (
                    <option key={s._id} value={s._id}>{s.name} ({s.code})</option>
                  ))}
                </select>
              )}
              <input
                aria-label="Filter by date"
                type="date"
                max={today}
                value={dateFilter}
                onChange={e => setDateFilter(e.target.value)}
              />
              {dateFilter !== today && (
                <button type="button" className="secondary" onClick={() => setDateFilter(today)}>Today</button>
              )}
              {dateFilter && (
                <button type="button" className="secondary" onClick={() => setDateFilter('')}>All dates</button>
              )}
              <input
                aria-label="Search bills"
                placeholder="Search bill #, customer, mobile, item or cashier…"
                value={search}
                onChange={e => setSearch(e.target.value)}
              />
              <button type="button" className="secondary" onClick={reload}>Search</button>
            </div>
          </div>

          {loading ? (
            <p className="empty">Loading bills…</p>
          ) : sales.length ? (
            <ScrollableTable>
              <table>
                <thead>
                  <tr>
                    <th>Bill #</th>
                    <th>Date</th>
                    <th>Store</th>
                    <th>Customer</th>
                    <th>Cashier</th>
                    <th>Items</th>
                    <th>Net paid</th>
                    <th>Cash / Change</th>
                    <th>Status</th>
                    <th>Action</th>
                  </tr>
                </thead>
                <tbody>
                  {sales.map(s => (
                    <tr key={s._id}>
                      <td><strong>{s.billNumber}</strong></td>
                      <td>{s.saleDate}</td>
                      <td>{s.storeCode}</td>
                      <td>{s.customerName ? <>{s.customerName}<small><br />{s.customerMobile}</small></> : <small>Walk-in</small>}</td>
                      <td>{s.cashierName}</td>
                      <td>{s.items?.length || 0}</td>
                      <td>
                        <strong>{money(s.amountPayablePaise ?? s.billTotalPaise)}</strong>
                        {s.loyaltyDiscountPaise > 0 && <small><br />−{money(s.loyaltyDiscountPaise)} pts</small>}
                      </td>
                      <td>{money(s.cashTenderedPaise)}<br /><small>Change {money(s.changeDuePaise)}</small></td>
                      <td><span className={`pill ${statusPillClass(s.status)}`}>{statusLabel(s.status)}</span></td>
                      <td>
                        <div className="retail-inline-actions">
                          <button type="button" className="secondary" onClick={() => openBill(s._id)}>View</button>
                          {s.status !== 'completed' && (
                            <button type="button" disabled={busy} onClick={() => resumeBill(s._id)}>Resume</button>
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
              <strong>No bills recorded yet</strong>
              <p>Completed POS bills appear here immediately.</p>
              <Link to="/modules/pos">Open POS Billing →</Link>
            </div>
          )}
        </article>
      </div>

      {selectedBill && (
        <article className="panel reveal pos-receipt-card mvp-form-actions">
          <div className="toolbar pos-no-print">
            <div>
              <span className="eyebrow">BILL DETAILS</span>
              <h2>{selectedBill.billNumber} · {selectedBill.storeName} ({selectedBill.storeCode})</h2>
            </div>
            <div className="retail-inline-actions">
              <button type="button" onClick={() => window.print()}>Print bill</button>
              <button type="button" className="secondary" onClick={() => setSelectedBill(null)}>Close</button>
            </div>
          </div>

          <div className="pos-receipt-print">
            <h3>{session.organization.name}</h3>
            <p><small>{selectedBill.storeName} ({selectedBill.storeCode}) · Bill {selectedBill.billNumber} · {selectedBill.saleDate}</small></p>
            <p><small>Cashier: {selectedBill.cashierName} · Payment: Cash</small></p>
            {selectedBill.customerName && (
              <p><small>Customer: {selectedBill.customerName} ({selectedBill.customerMobile})</small></p>
            )}

            <ScrollableTable>
              <table>
                <thead>
                  <tr>
                    <th>Item</th>
                    <th>Qty</th>
                    <th>Rate (incl. tax)</th>
                    <th>Tax included</th>
                    <th>Amount</th>
                  </tr>
                </thead>
                <tbody>
                  {(selectedBill.items || []).map((line, idx) => (
                    <tr key={`${line.productId}-${idx}`}>
                      <td><strong>{line.productName}</strong><br /><small>{line.sku}</small></td>
                      <td>{line.qty} {line.unit}</td>
                      <td>{money(line.sellingPricePaise)}</td>
                      <td>{money(line.lineTaxIncludedPaise)} ({formatTax(line.taxRateBps)})</td>
                      <td><strong>{money(line.lineAmountPaise)}</strong></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </ScrollableTable>

            <div className="request-meta mvp-form-actions">
              <span>Taxable value<strong>{money(selectedBill.billSubtotalPaise)}</strong></span>
              <span>Included tax<strong>{money(selectedBill.billTaxPaise)}</strong></span>
              <span>Bill total<strong>{money(selectedBill.billTotalPaise)}</strong></span>
              {selectedBill.loyaltyDiscountPaise > 0 && (
                <span>Loyalty discount ({selectedBill.pointsRedeemed} pts)<strong>−{money(selectedBill.loyaltyDiscountPaise)}</strong></span>
              )}
              <span>Net cash paid<strong>{money(selectedBill.amountPayablePaise ?? selectedBill.billTotalPaise)}</strong></span>
              <span>Cash received<strong>{money(selectedBill.cashTenderedPaise)}</strong></span>
              <span>Change returned<strong>{money(selectedBill.changeDuePaise)}</strong></span>
              {selectedBill.pointsEarned > 0 && (
                <span>Points earned<strong>+{selectedBill.pointsEarned} pts</strong></span>
              )}
            </div>
          </div>
        </article>
      )}
    </section>
  );
}
