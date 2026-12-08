import { Link } from 'react-router-dom';
import WorkspaceIcon from '../components/WorkspaceIcon.jsx';
import { useAuth } from '../hooks/useAuth.js';
import { useWorkspaceData } from '../hooks/useWorkspaceData.js';
import { roleLabels } from '../config/modules.js';
import { money } from '../services/budgetView.js';
import { formatUnitTotals } from '../services/retailInventoryService.js';
import './dashboard.css';
import './retail.css';

export default function RetailDashboard() {
  const { session } = useAuth();
  const role = session.user.role;
  const isOwner = role === 'admin';
  const labels = roleLabels('retail');
  const dashboard = useWorkspaceData('/retail/dashboard');
  const stats = dashboard.data && !Array.isArray(dashboard.data) ? dashboard.data : null;

  const cards = [
    {
      label: "Today's sales",
      value: dashboard.loading ? '…' : (stats ? money(stats.todaySalesPaise || 0) : '—'),
      hint: 'Completed cash bills today (IST)',
      icon: 'pos',
      tone: 'stat-approved',
    },
    {
      label: 'Bills today',
      value: dashboard.loading ? '…' : (stats ? stats.todayBillsCount ?? 0 : '—'),
      hint: 'Counter receipts issued today',
      icon: 'sales',
      tone: 'stat-approved',
    },
    {
      label: 'Low-stock products',
      value: dashboard.loading ? '…' : (stats ? stats.lowStockCount ?? 0 : '—'),
      hint: stats?.lowStockCount > 0 ? 'Items at or below threshold' : 'All stocked items above threshold',
      icon: 'replenishment',
      tone: stats?.lowStockCount > 0 ? 'stat-rejected' : 'stat-approved',
    },
    {
      label: 'Sellable shelf stock',
      value: dashboard.loading ? '…' : (stats ? stats.sellableSkusCount ?? 0 : '—'),
      hint: stats?.totalsByUnit?.length ? formatUnitTotals(stats.totalsByUnit) : 'Verified active stock SKUs',
      icon: 'inventory',
      tone: 'stat-approved',
    },
  ];

  return (
    <section className="content dashboard-overview">
      <span className="eyebrow">SHOP OVERVIEW</span>
      <div className="welcome pf-dashboard-hero">
        <div className="pf-hero-copy">
          <span className="pf-hero-kicker"><span /> {stats?.singleStore ? `${stats.singleStore.name} (${stats.singleStore.code})` : 'YOUR SHOP WORKSPACE'}</span>
          <h1>{isOwner ? 'Shop overview' : 'Cashier counter workspace'}</h1>
          <p>
            Welcome, {session.user.name}.{' '}
            {isOwner
              ? 'Check live stock balances, manage products and track low-stock alerts in one clear view.'
              : 'Browse shop items and verify live sellable stock availability.'}
          </p>
          <span className="pf-hero-org">
            <WorkspaceIcon name="stores" size={16} />
            {session.organization.name} · {labels[role] || role}
          </span>
        </div>
        <div className="pf-hero-art" aria-hidden="true">
          <div className="pf-orbit pf-orbit-one" />
          <div className="pf-orbit pf-orbit-two" />
          <div className="pf-hero-symbol"><WorkspaceIcon name="stores" size={58} /></div>
          <span className="pf-hero-tag">SHOP / PRODUCTS / STOCK</span>
        </div>
      </div>

      {stats?.hasInactiveOnlyStores && (
        <p className="error" role="alert">
          No active store is currently enabled for this shop. An Owner/Admin must reactivate a store before recording stock changes.
        </p>
      )}

      <div className="toolbar">
        <h2 className="section-title">Daily summary</h2>
        <div className="retail-inline-actions">
          <Link className="dashboard-cta" to="/modules/pos">Open POS Billing →</Link>
          <Link className="secondary" to="/modules/sales">Sales History →</Link>
          {isOwner && <Link className="secondary" to="/modules/retail-reports">Reports &amp; CSV →</Link>}
        </div>
      </div>

      {dashboard.error && (
        <p className="error" role="alert">
          {dashboard.error} <button type="button" className="secondary" onClick={dashboard.reload}>Retry</button>
        </p>
      )}

      <div className="cards request-stats">
        {cards.map(c => (
          <article key={c.label} className={c.tone}>
            <span className="pf-stat-label">{c.label}<WorkspaceIcon name={c.icon} size={18} /></span>
            <strong className={c.textValue ? 'mvp-phase-value' : ''}>{dashboard.error ? '—' : c.value}</strong>
            <small>{c.hint}</small>
          </article>
        ))}
      </div>

      <div className="dashboard-grid">
        <article className="panel">
          <div className="toolbar">
            <h2>Low-stock watchlist</h2>
            {isOwner && <Link to="/modules/replenishment">View all alerts →</Link>}
          </div>
          {stats?.lowStockItems?.length > 0 ? (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Item</th>
                    <th>Available</th>
                    <th>Threshold</th>
                  </tr>
                </thead>
                <tbody>
                  {stats.lowStockItems.map(item => (
                    <tr key={`${item.storeId}:${item.productId}`}>
                      <td><strong>{item.productName}</strong><br /><small>{item.sku}</small></td>
                      <td>{item.availableQty} {item.unit}</td>
                      <td>{item.reorderThreshold} {item.unit}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="dashboard-empty">
              <strong>{dashboard.loading ? 'Checking stock…' : 'No low-stock alerts right now'}</strong>
              <p>Active products with configured reorder thresholds are above their minimums.</p>
            </div>
          )}
        </article>

        <article className="panel">
          <h2>Quick actions</h2>
          <div className="quick-links">
            <Link to="/modules/pos">POS Billing →</Link>
            <Link to="/modules/sales">Sales History →</Link>
            <Link to="/modules/customers">Customers &amp; Loyalty →</Link>
            <Link to="/modules/products">Browse products ({stats ? stats.activeProducts : '—'}) →</Link>
            <Link to="/modules/inventory">Stock &amp; Inventory →</Link>
            {isOwner && <Link to="/modules/quick-receive">Receive stock →</Link>}
            {isOwner && <Link to="/modules/replenishment">Low-stock alerts →</Link>}
            {isOwner && <Link to="/modules/vendors">Suppliers →</Link>}
            {isOwner && <Link to="/modules/retail-reports">Reports &amp; CSV exports →</Link>}
            {isOwner && <Link to="/modules/retail-employees">Staff accounts →</Link>}
            <Link to="/profile">My profile →</Link>
          </div>
        </article>
      </div>

      <div className="dashboard-grid">
        <article className="panel">
          <div className="toolbar">
            <h2>Recent sales</h2>
            <Link to="/modules/sales">All sales →</Link>
          </div>
          {stats?.recentSales?.length > 0 ? (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Bill #</th>
                    <th>Date</th>
                    <th>Cashier / Customer</th>
                    <th>Amount</th>
                  </tr>
                </thead>
                <tbody>
                  {stats.recentSales.map(sale => (
                    <tr key={sale._id}>
                      <td><strong>{sale.billNumber}</strong><br /><small>{sale.storeCode}</small></td>
                      <td>{sale.saleDate}</td>
                      <td>{sale.cashierName}{sale.customerName ? ` · ${sale.customerName}` : ''}</td>
                      <td><strong>{money(sale.amountPayablePaise ?? sale.billTotalPaise ?? 0)}</strong></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="dashboard-empty">
              <strong>{dashboard.loading ? 'Loading recent sales…' : 'No completed sales yet'}</strong>
              <p>Completed counter bills will appear here immediately after checkout.</p>
            </div>
          )}
        </article>

        {isOwner && (
          <article className="panel">
            <div className="toolbar">
              <h2>Recent stock received</h2>
              <Link to="/modules/quick-receive">Receive stock →</Link>
            </div>
            {stats?.recentReceipts?.length > 0 ? (
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Receipt #</th>
                      <th>Supplier</th>
                      <th>Date</th>
                      <th>Total cost</th>
                    </tr>
                  </thead>
                  <tbody>
                    {stats.recentReceipts.map(grn => (
                      <tr key={grn._id}>
                        <td>
                          <strong>{grn.grnNumber}</strong>
                          <br />
                          <small>{grn.receiptType === 'quick_receive' ? 'Quick receive' : 'PO GRN'} · {grn.storeCode}</small>
                        </td>
                        <td>{grn.vendorName}</td>
                        <td>{grn.receivedDate}</td>
                        <td><strong>{money(grn.totalCostPaise || 0)}</strong></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <div className="dashboard-empty">
                <strong>{dashboard.loading ? 'Loading receipts…' : 'No stock receipts yet'}</strong>
                <p>Supplier deliveries recorded via Receive Stock will appear here.</p>
              </div>
            )}
          </article>
        )}
      </div>
    </section>
  );
}
