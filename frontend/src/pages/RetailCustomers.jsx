import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import ScrollableTable from '../components/ScrollableTable.jsx';
import WorkspaceIcon from '../components/WorkspaceIcon.jsx';
import { useAuth } from '../hooks/useAuth.js';
import { useWorkspaceData } from '../hooks/useWorkspaceData.js';
import { money } from '../services/budgetView.js';
import { newOpKey } from '../services/retailInventoryService.js';
import {
  fetchLoyaltySettings,
  updateLoyaltySettings,
  fetchCustomers,
  fetchCustomerDetail,
  createCustomer,
  updateCustomer,
  adjustCustomerPoints,
} from '../services/retailCustomerService.js';
import './retail.css';

export default function RetailCustomers() {
  const { session } = useAuth();
  const role = session.user.role;
  const isOwner = role === 'admin';
  const allowed = ['admin', 'employee'].includes(role);

  const stores = useWorkspaceData(allowed ? '/retail/stores' : null);
  const activeStores = (stores.data || []).filter(s => s.active !== false);

  const [storeFilter, setStoreFilter] = useState('all');
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [customers, setCustomers] = useState([]);
  const [loyaltyRules, setLoyaltyRules] = useState({
    enabled: false,
    paisePerPointEarned: 10000,
    pointValuePaise: 100,
    minRedeemPoints: 10,
    maxRedeemPercentBps: 5000,
  });

  const [openAdd, setOpenAdd] = useState(false);
  const [newName, setNewName] = useState('');
  const [newMobile, setNewMobile] = useState('');
  const [newNotes, setNewNotes] = useState('');

  const [openRules, setOpenRules] = useState(false);
  const [rulesDraft, setRulesDraft] = useState({
    enabled: false,
    spendPerPointRupees: '100',
    pointValueRupees: '1',
    minRedeemPoints: '10',
    maxRedeemPercent: '50',
  });

  const [detail, setDetail] = useState(null);
  const [adjDirection, setAdjDirection] = useState('add');
  const [adjPoints, setAdjPoints] = useState('');
  const [adjReason, setAdjReason] = useState('');
  const [adjKey, setAdjKey] = useState(() => newOpKey('loy'));

  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');

  async function reloadAll() {
    if (!allowed) return;
    setLoading(true);
    setError('');
    try {
      const [custList, rules] = await Promise.all([
        fetchCustomers({
          search: search || undefined,
          active: statusFilter === 'all' ? undefined : (statusFilter === 'active' ? 'true' : 'false'),
          storeId: isOwner ? storeFilter : undefined,
          limit: 100,
        }),
        fetchLoyaltySettings(),
      ]);
      setCustomers(custList || []);
      setLoyaltyRules(rules);
      setRulesDraft({
        enabled: Boolean(rules.enabled),
        spendPerPointRupees: String(Math.round((rules.paisePerPointEarned || 10000) / 100)),
        pointValueRupees: String((rules.pointValuePaise || 100) / 100),
        minRedeemPoints: String(rules.minRedeemPoints || 10),
        maxRedeemPercent: String(Math.round((rules.maxRedeemPercentBps ?? 5000) / 100)),
      });
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    reloadAll();
  }, [statusFilter, storeFilter]);

  const reloadRef = useRef(reloadAll);
  reloadRef.current = reloadAll;
  const openDetailIdRef = useRef('');
  openDetailIdRef.current = detail?.customer?._id ? String(detail.customer._id) : '';
  const openDetailRef = useRef(openCustomerDetail);
  openDetailRef.current = openCustomerDetail;

  useEffect(() => {
    if (!allowed) return;
    const handleFocusRefresh = () => {
      if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;
      reloadRef.current();
      if (openDetailIdRef.current) {
        openDetailRef.current(openDetailIdRef.current);
      }
    };
    window.addEventListener('focus', handleFocusRefresh);
    document.addEventListener('visibilitychange', handleFocusRefresh);
    return () => {
      window.removeEventListener('focus', handleFocusRefresh);
      document.removeEventListener('visibilitychange', handleFocusRefresh);
    };
  }, [allowed]);

  async function openCustomerDetail(id) {
    setError('');
    try {
      const data = await fetchCustomerDetail(id, isOwner ? { storeId: storeFilter } : {});
      setDetail(data);
      setAdjKey(newOpKey('loy'));
    } catch (err) {
      setError(err.message);
    }
  }

  async function handleAddCustomer(e) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError('');
    setMessage('');
    try {
      const created = await createCustomer({ name: newName, mobile: newMobile, notes: newNotes });
      setNewName('');
      setNewMobile('');
      setNewNotes('');
      setOpenAdd(false);
      setMessage(`Customer ${created.name} (${created.mobile}) added.`);
      await reloadAll();
      await openCustomerDetail(created._id);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function handleSaveRules(e) {
    e.preventDefault();
    if (!isOwner || busy) return;
    setBusy(true);
    setError('');
    setMessage('');
    try {
      const saved = await updateLoyaltySettings({
        enabled: rulesDraft.enabled,
        paisePerPointEarned: Math.round(Number(rulesDraft.spendPerPointRupees) * 100),
        pointValuePaise: Math.round(Number(rulesDraft.pointValueRupees) * 100),
        minRedeemPoints: Number(rulesDraft.minRedeemPoints),
        maxRedeemPercentBps: Math.round(Number(rulesDraft.maxRedeemPercent) * 100),
      });
      setLoyaltyRules(saved);
      setOpenRules(false);
      setMessage(`Loyalty program ${saved.enabled ? 'activated' : 'disabled'} and settings saved.`);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function handleToggleActive(cust) {
    if (!isOwner || busy) return;
    setBusy(true);
    setError('');
    setMessage('');
    try {
      const updated = await updateCustomer(cust._id, { active: !cust.active });
      setMessage(`Customer ${updated.name} marked ${updated.active ? 'active' : 'inactive'}.`);
      await reloadAll();
      if (detail?.customer?._id === cust._id) {
        await openCustomerDetail(cust._id);
      }
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function handleAdjustPoints(e) {
    e.preventDefault();
    if (!isOwner || !detail?.customer || busy) return;
    setBusy(true);
    setError('');
    setMessage('');
    try {
      const res = await adjustCustomerPoints(detail.customer._id, {
        idempotencyKey: adjKey,
        direction: adjDirection,
        points: Number(adjPoints),
        reason: adjReason,
      });
      setMessage(`Loyalty balance updated: ${res.customer.pointsBalance} pts.`);
      setAdjPoints('');
      setAdjReason('');
      setAdjKey(newOpKey('loy'));
      await reloadAll();
      await openCustomerDetail(detail.customer._id);
    } catch (err) {
      if (err.status === 400 || err.status === 409) {
        setAdjKey(newOpKey('loy'));
      }
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  if (!allowed) {
    return (
      <section className="content">
        <h1>Customers</h1>
        <p>Only Shop Owners and Cashiers can access customer profiles.</p>
      </section>
    );
  }

  return (
    <section className="content page-enter">
      <span className="eyebrow">SHOP CUSTOMERS / LOYALTY POINTS</span>
      <div className="toolbar">
        <div>
          <h1>Customers &amp; Loyalty</h1>
          <p>
            {isOwner
              ? 'Manage customer profiles, view spending summaries and configure loyalty point rules.'
              : 'Look up or add customers and review purchase history for your store.'}
          </p>
        </div>
        <div className="retail-inline-actions">
          {isOwner && (
            <button type="button" className="secondary" onClick={() => setOpenRules(v => !v)}>
              {openRules ? 'Close loyalty rules' : 'Loyalty settings'}
            </button>
          )}
          <button type="button" onClick={() => { setOpenAdd(v => !v); setError(''); setMessage(''); }}>
            {openAdd ? 'Close form' : '+ Add customer'}
          </button>
        </div>
      </div>

      <div className="cards request-stats">
        <article className="stat-approved">
          <span className="pf-stat-label">Customers<WorkspaceIcon name="customers" size={18} /></span>
          <strong>{loading ? '…' : customers.length}</strong>
          <small>Registered in shop directory</small>
        </article>
        <article className={loyaltyRules.enabled ? 'stat-approved' : 'stat-pending'}>
          <span className="pf-stat-label">Loyalty program<WorkspaceIcon name="approvals" size={18} /></span>
          <strong>{loyaltyRules.enabled ? 'Enabled' : 'Disabled'}</strong>
          <small>
            {loyaltyRules.enabled
              ? `1 pt / ₹${Math.round(loyaltyRules.paisePerPointEarned / 100)} · ₹${loyaltyRules.pointValuePaise / 100}/pt`
              : 'Owner can activate in Loyalty settings'}
          </small>
        </article>
        <article>
          <span className="pf-stat-label">Total points held<WorkspaceIcon name="budgets" size={18} /></span>
          <strong>{loading ? '…' : customers.reduce((s, c) => s + Number(c.pointsBalance || 0), 0)}</strong>
          <small>Current customer balances</small>
        </article>
      </div>

      {error && <p className="error" role="alert">{error}</p>}
      {message && <p className="success" role="status">{message}</p>}

      {isOwner && openRules && (
        <form className="panel reveal mvp-form-panel" onSubmit={handleSaveRules}>
          <h2>Loyalty program settings</h2>
          <label className="retail-check">
            <input
              type="checkbox"
              checked={rulesDraft.enabled}
              onChange={e => setRulesDraft(prev => ({ ...prev, enabled: e.target.checked }))}
            />
            <span>Enable Loyalty Points Program<small>When disabled, customers can still be linked to bills without earning or redeeming points.</small></span>
          </label>
          <div className="form-grid mvp-form-actions">
            <label>Net spend per 1 earned point (₹)
              <input
                type="number"
                min="1"
                step="1"
                value={rulesDraft.spendPerPointRupees}
                onChange={e => setRulesDraft(prev => ({ ...prev, spendPerPointRupees: e.target.value }))}
                required
              />
            </label>
            <label>Point redemption value (₹ / pt)
              <input
                type="number"
                min="0.01"
                step="0.01"
                value={rulesDraft.pointValueRupees}
                onChange={e => setRulesDraft(prev => ({ ...prev, pointValueRupees: e.target.value }))}
                required
              />
            </label>
            <label>Minimum points to redeem
              <input
                type="number"
                min="1"
                step="1"
                value={rulesDraft.minRedeemPoints}
                onChange={e => setRulesDraft(prev => ({ ...prev, minRedeemPoints: e.target.value }))}
                required
              />
            </label>
            <label>Max bill discount (%)
              <input
                type="number"
                min="0"
                max="100"
                step="1"
                value={rulesDraft.maxRedeemPercent}
                onChange={e => setRulesDraft(prev => ({ ...prev, maxRedeemPercent: e.target.value }))}
                required
              />
            </label>
          </div>
          <div className="mvp-form-actions">
            <button type="submit" disabled={busy}>{busy ? 'Saving…' : 'Save loyalty settings'}</button>
          </div>
        </form>
      )}

      {openAdd && (
        <form className="panel reveal mvp-form-panel" onSubmit={handleAddCustomer}>
          <h2>Add new customer</h2>
          <div className="form-grid">
            <label>Customer name
              <input value={newName} onChange={e => setNewName(e.target.value)} maxLength={120} required placeholder="e.g. Ramesh Kumar" />
            </label>
            <label>Mobile number
              <input value={newMobile} onChange={e => setNewMobile(e.target.value)} maxLength={20} required placeholder="10-digit mobile" />
            </label>
            <label>Notes (optional)
              <input value={newNotes} onChange={e => setNewNotes(e.target.value)} maxLength={300} placeholder="Optional note" />
            </label>
          </div>
          <div className="mvp-form-actions">
            <button type="submit" disabled={busy}>{busy ? 'Saving…' : 'Save customer'}</button>
          </div>
        </form>
      )}

      <article className="panel">
        <div className="toolbar mvp-toolbar">
          <h2>Customer directory ({customers.length})</h2>
          <form
            className="retail-inline-actions mvp-filters"
            onSubmit={e => {
              e.preventDefault();
              reloadAll();
            }}
          >
            {isOwner && activeStores.length > 1 && (
              <select aria-label="Spend store scope" value={storeFilter} onChange={e => setStoreFilter(e.target.value)}>
                <option value="all">All stores</option>
                {activeStores.map(s => (
                  <option key={s._id} value={s._id}>{s.name} ({s.code})</option>
                ))}
              </select>
            )}
            <select aria-label="Customer status filter" value={statusFilter} onChange={e => setStatusFilter(e.target.value)}>
              <option value="all">All statuses</option>
              <option value="active">Active</option>
              <option value="inactive">Inactive</option>
            </select>
            <input
              aria-label="Search customers"
              placeholder="Search name or mobile…"
              value={search}
              onChange={e => setSearch(e.target.value)}
            />
            <button type="submit" className="secondary">Search</button>
          </form>
        </div>

        {loading ? (
          <p className="empty">Loading customers…</p>
        ) : customers.length ? (
          <ScrollableTable>
            <table>
              <thead>
                <tr>
                  <th>Customer</th>
                  <th>Mobile</th>
                  <th>Completed bills</th>
                  <th>Total spent</th>
                  <th>Points balance</th>
                  <th>Status</th>
                  <th>Action</th>
                </tr>
              </thead>
              <tbody>
                {customers.map(c => (
                  <tr key={c._id}>
                    <td><strong>{c.name}</strong></td>
                    <td>{c.mobile}</td>
                    <td>{c.billsCount ?? 0}</td>
                    <td>{money(c.totalSpentPaise ?? 0)}</td>
                    <td><strong>{c.pointsBalance} pts</strong></td>
                    <td><span className={`pill ${c.active ? 'request-approved' : 'request-rejected'}`}>{c.active ? 'Active' : 'Inactive'}</span></td>
                    <td>
                      <div className="retail-inline-actions">
                        <button type="button" className="secondary" onClick={() => openCustomerDetail(c._id)}>View</button>
                        {isOwner && (
                          <button type="button" className="secondary" disabled={busy} onClick={() => handleToggleActive(c)}>
                            {c.active ? 'Deactivate' : 'Activate'}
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
            <strong>No customers yet</strong>
            <p>Add customers here or directly while billing at POS.</p>
          </div>
        )}
      </article>

      {detail && (
        <article className="panel reveal mvp-form-actions">
          <div className="toolbar">
            <div>
              <span className="eyebrow">CUSTOMER PROFILE</span>
              <h2>{detail.customer.name} · {detail.customer.mobile}</h2>
            </div>
            <button type="button" className="secondary" onClick={() => setDetail(null)}>Close</button>
          </div>

          <div className="request-meta">
            <span>Points balance<strong>{detail.customer.pointsBalance} pts</strong></span>
            <span>Completed bills<strong>{detail.customer.billsCount ?? 0}</strong></span>
            <span>Total bill value<strong>{money(detail.customer.totalSpentPaise ?? 0)}</strong></span>
            <span>Net paid<strong>{money(detail.customer.netPaidPaise ?? 0)}</strong></span>
            <span>Last visit<strong>{detail.customer.lastPurchaseDate || '—'}</strong></span>
          </div>

          {isOwner && detail.customer.active && (
            <form className="mvp-upcoming-note" onSubmit={handleAdjustPoints}>
              <strong>Manual loyalty adjustment (Owner only)</strong>
              <div className="form-grid mvp-form-actions">
                <label>Action
                  <select value={adjDirection} onChange={e => { setAdjDirection(e.target.value); setAdjKey(newOpKey('loy')); }}>
                    <option value="add">Add points (+)</option>
                    <option value="deduct">Deduct points (-)</option>
                  </select>
                </label>
                <label>Points
                  <input
                    type="number"
                    min="1"
                    step="1"
                    required
                    value={adjPoints}
                    onChange={e => { setAdjPoints(e.target.value); if (error) setAdjKey(newOpKey('loy')); }}
                  />
                </label>
                <label>Reason
                  <input
                    maxLength={300}
                    required
                    placeholder="e.g. Goodwill credit / correction"
                    value={adjReason}
                    onChange={e => { setAdjReason(e.target.value); if (error) setAdjKey(newOpKey('loy')); }}
                  />
                </label>
              </div>
              <button type="submit" disabled={busy}>{busy ? 'Updating…' : 'Apply adjustment'}</button>
            </form>
          )}

          <div className="dashboard-grid mvp-form-actions">
            <div>
              <h3>Purchase history ({detail.sales.length})</h3>
              {detail.sales.length ? (
                <ScrollableTable>
                  <table>
                    <thead>
                      <tr>
                        <th>Bill #</th>
                        <th>Date</th>
                        <th>Store</th>
                        <th>Total</th>
                        <th>Net paid</th>
                      </tr>
                    </thead>
                    <tbody>
                      {detail.sales.map(s => (
                        <tr key={s._id}>
                          <td><strong>{s.billNumber}</strong></td>
                          <td>{s.saleDate}</td>
                          <td>{s.storeCode}</td>
                          <td>{money(s.billTotalPaise)}</td>
                          <td>{money(s.amountPayablePaise ?? s.billTotalPaise)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </ScrollableTable>
              ) : (
                <p className="hint">No completed bills in accessible stores.</p>
              )}
            </div>

            <div>
              <h3>Loyalty ledger ({detail.transactions.length})</h3>
              {detail.transactions.length ? (
                <ScrollableTable>
                  <table>
                    <thead>
                      <tr>
                        <th>Type</th>
                        <th>Points</th>
                        <th>Balance</th>
                        <th>Reference / Reason</th>
                      </tr>
                    </thead>
                    <tbody>
                      {detail.transactions.map(t => (
                        <tr key={t._id}>
                          <td>{t.type}</td>
                          <td><strong>{t.pointsDelta > 0 ? `+${t.pointsDelta}` : t.pointsDelta}</strong></td>
                          <td>{t.balanceAfter}</td>
                          <td>{t.billNumber || t.reason || '—'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </ScrollableTable>
              ) : (
                <p className="hint">No loyalty transactions recorded yet.</p>
              )}
            </div>
          </div>
          <div className="mvp-form-actions">
            <Link className="secondary" to="/modules/pos">Open POS Billing →</Link>
          </div>
        </article>
      )}
    </section>
  );
}
