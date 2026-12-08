import { useState, useMemo } from 'react';
import { Link } from 'react-router-dom';
import { useWorkspaceData } from '../hooks/useWorkspaceData.js';
import { money } from '../services/budgetView.js';
import { formatUnitTotals } from '../services/retailInventoryService.js';
import {
  todayIstIso,
  retailReportsPath,
  buildDailySalesCsv,
  buildBestSellersCsv,
  buildLowStockCsv,
  triggerCsvDownload,
} from '../services/retailReportsService.js';
import WorkspaceIcon from '../components/WorkspaceIcon.jsx';
import './retail.css';

const PERIODS = [
  ['daily', 'Daily'],
  ['weekly', 'Weekly (Last 7 days)'],
  ['monthly', 'Monthly'],
  ['custom', 'Custom range'],
];

export default function RetailReports() {
  const initialToday = useMemo(() => todayIstIso(), []);
  const [period, setPeriod] = useState('weekly');
  const [date, setDate] = useState(initialToday);
  const [startDate, setStartDate] = useState(initialToday);
  const [endDate, setEndDate] = useState(initialToday);
  const [storeId, setStoreId] = useState('');

  const path = retailReportsPath({ period, date, startDate, endDate, storeId });
  const source = useWorkspaceData(path);
  const report = source.data && !Array.isArray(source.data) ? source.data : null;

  const rangeLabel = report?.range
    ? report.range.startDate === report.range.endDate
      ? report.range.startDate
      : `${report.range.startDate} to ${report.range.endDate} (${report.range.daysCount} days)`
    : '';
  const exportTag = report?.range ? `${report.range.period}-${report.range.startDate}-to-${report.range.endDate}` : 'shop';

  const summary = report?.salesSummary || {};
  const purchases = report?.purchaseSummary || {};
  const stock = report?.stockSummary || {};
  const salesByDay = report?.salesByDay || [];
  const bestSellers = report?.bestSellingProducts || [];
  const lowStockItems = report?.lowStockItems || [];

  return (
    <section className="content page-enter">
      <span className="eyebrow">SHOP INTELLIGENCE · OWNER REPORTS</span>
      <div className="toolbar">
        <div>
          <h1>Sales, Purchase &amp; Stock Reports</h1>
          <p className="hint">
            Completed counter bills, verified stock deliveries and live low-stock replenishment status (IST calendar dates).
          </p>
        </div>
        <div className="retail-inline-actions">
          <Link className="secondary" to="/modules/sales">Sales History →</Link>
          <Link className="secondary" to="/modules/replenishment">Low-Stock Alerts →</Link>
        </div>
      </div>

      <article className="panel">
        <div className="toolbar">
          <h2>Report filters</h2>
          {rangeLabel && <span className="badge">IST Range: {rangeLabel}</span>}
        </div>
        <div className="retail-inline-actions" role="group" aria-label="Report period">
          {PERIODS.map(([key, label]) => (
            <button
              key={key}
              type="button"
              className={period === key ? '' : 'secondary'}
              aria-pressed={period === key}
              onClick={() => setPeriod(key)}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="filter-grid">
          {period !== 'custom' ? (
            <label>
              {period === 'monthly' ? 'Month anchor date (IST)' : 'Selected date (IST)'}
              <input type="date" value={date} onChange={e => setDate(e.target.value || initialToday)} />
            </label>
          ) : (
            <>
              <label>
                Start date (IST)
                <input type="date" value={startDate} onChange={e => setStartDate(e.target.value)} />
              </label>
              <label>
                End date (IST)
                <input type="date" value={endDate} onChange={e => setEndDate(e.target.value)} />
              </label>
            </>
          )}

          {(report?.stores?.length || 0) > 1 && (
            <label>
              Store
              <select value={storeId} onChange={e => setStoreId(e.target.value)}>
                <option value="">All shop stores</option>
                {report.stores.map(s => (
                  <option key={s._id} value={s._id}>{s.name} ({s.code})</option>
                ))}
              </select>
            </label>
          )}
        </div>
      </article>

      {source.error && (
        <p className="error" role="alert">
          {source.error} <button type="button" className="secondary" onClick={source.reload}>Retry</button>
        </p>
      )}

      <div className="cards request-stats">
        <article className="stat-approved">
          <span className="pf-stat-label">Net cash sales<WorkspaceIcon name="pos" size={18} /></span>
          <strong>{source.loading ? '…' : money(summary.netSalesPaise || 0)}</strong>
          <small>
            Gross {money(summary.grossSalesPaise || 0)} · Discount {money(summary.loyaltyDiscountPaise || 0)}
          </small>
        </article>

        <article className="stat-approved">
          <span className="pf-stat-label">Completed bills<WorkspaceIcon name="sales" size={18} /></span>
          <strong>{source.loading ? '…' : summary.billsCount ?? 0}</strong>
          <small>Included tax: {money(summary.includedTaxPaise || 0)}</small>
        </article>

        <article className="stat-approved">
          <span className="pf-stat-label">Average bill value<WorkspaceIcon name="retail-reports" size={18} /></span>
          <strong>{source.loading ? '…' : money(summary.averageBillPaise || 0)}</strong>
          <small>Across {summary.billsCount ?? 0} completed bill{(summary.billsCount ?? 0) === 1 ? '' : 's'}</small>
        </article>

        <article className="stat-approved">
          <span className="pf-stat-label">Purchases received<WorkspaceIcon name="quick-receive" size={18} /></span>
          <strong>{source.loading ? '…' : money(purchases.totalPurchaseCostPaise || 0)}</strong>
          <small>
            {purchases.receiptsCount ?? 0} completed receipt{(purchases.receiptsCount ?? 0) === 1 ? '' : 's'}
          </small>
        </article>
      </div>

      <article className="panel">
        <div className="toolbar">
          <div>
            <h2>Current inventory snapshot</h2>
            <p className="hint">Live active, unexpired stock lots across selected store scope.</p>
          </div>
          <div className="retail-inline-actions">
            <span className="badge">Sellable value: {money(stock.sellableValuationPaise || 0)}</span>
            <span className="badge">{stock.totalActiveSkus ?? 0} active SKUs</span>
            <span className={`badge ${stock.lowStockCount > 0 ? 'request-rejected' : ''}`}>
              {stock.lowStockCount ?? 0} low stock ({stock.outOfStockCount ?? 0} out)
            </span>
          </div>
        </div>
        <p className="hint">
          Sellable stock by unit: {formatUnitTotals(stock.totalsByUnit || [])}
          {stock.expiredLotsCount > 0 ? ` · ${stock.expiredLotsCount} expired lot(s) excluded` : ''}
          {stock.quarantinedLotsCount > 0 ? ` · ${stock.quarantinedLotsCount} quarantined lot(s)` : ''}
        </p>
      </article>

      <div className="dashboard-grid">
        <article className="panel">
          <div className="toolbar">
            <div>
              <h2>Sales breakdown by day</h2>
              <p className="hint">Only completed POS bills in the selected period.</p>
            </div>
            <button
              type="button"
              className="secondary"
              disabled={!report || !salesByDay.length}
              onClick={() => triggerCsvDownload(`procureflow-daily-sales-${exportTag}.csv`, buildDailySalesCsv(report))}
            >
              ↓ Export Daily Sales CSV
            </button>
          </div>
          {salesByDay.length > 0 ? (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Date (IST)</th>
                    <th>Bills</th>
                    <th>Net sales</th>
                    <th>Avg bill</th>
                  </tr>
                </thead>
                <tbody>
                  {salesByDay.map(day => (
                    <tr key={day.date}>
                      <td><strong>{day.date}</strong></td>
                      <td>{day.billsCount}</td>
                      <td>{money(day.netSalesPaise)}</td>
                      <td>{money(day.averageBillPaise)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="dashboard-empty">
              <strong>{source.loading ? 'Loading daily sales…' : 'No days in selected range'}</strong>
            </div>
          )}
        </article>

        <article className="panel">
          <div className="toolbar">
            <div>
              <h2>Best-selling products</h2>
              <p className="hint">Ranked by line sales revenue in completed bills.</p>
            </div>
            <button
              type="button"
              className="secondary"
              disabled={!report || !bestSellers.length}
              onClick={() => triggerCsvDownload(`procureflow-best-sellers-${exportTag}.csv`, buildBestSellersCsv(report))}
            >
              ↓ Export Best Sellers CSV
            </button>
          </div>
          {bestSellers.length > 0 ? (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>#</th>
                    <th>Product</th>
                    <th>Qty sold</th>
                    <th>Revenue</th>
                  </tr>
                </thead>
                <tbody>
                  {bestSellers.map((item, idx) => (
                    <tr key={`${item.sku || item.productName}-${idx}`}>
                      <td>{idx + 1}</td>
                      <td><strong>{item.productName}</strong><br /><small>{item.sku}</small></td>
                      <td>{item.qty} {item.unit}</td>
                      <td><strong>{money(item.salesAmountPaise)}</strong></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="dashboard-empty">
              <strong>{source.loading ? 'Ranking products…' : 'No completed product sales in this period'}</strong>
              <p>Complete bills in POS Billing to view top revenue products.</p>
            </div>
          )}
        </article>
      </div>

      <article className="panel">
        <div className="toolbar">
          <div>
            <h2>Low-stock alert report</h2>
            <p className="hint">Products whose active, unexpired stock is at or below reorder threshold.</p>
          </div>
          <button
            type="button"
            className="secondary"
            disabled={!report || !lowStockItems.length}
            onClick={() => triggerCsvDownload(`procureflow-low-stock-${todayIstIso()}.csv`, buildLowStockCsv(report))}
          >
            ↓ Export Low-Stock CSV
          </button>
        </div>
        {lowStockItems.length > 0 ? (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Product</th>
                  <th>Store</th>
                  <th>Available</th>
                  <th>Threshold</th>
                  <th>Shortfall</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {lowStockItems.map(item => (
                  <tr key={`${item.storeId}:${item.productId}`}>
                    <td><strong>{item.productName}</strong><br /><small>{item.sku} · {item.category}</small></td>
                    <td>{item.storeCode}</td>
                    <td>{item.availableQty} {item.unit}</td>
                    <td>{item.reorderThreshold} {item.unit}</td>
                    <td>{item.shortfallQty} {item.unit}</td>
                    <td>
                      <span className={`badge ${item.isOutOfStock ? 'request-rejected' : 'request-pending'}`}>
                        {item.isOutOfStock ? 'Out of stock' : 'Low stock'}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="dashboard-empty">
            <strong>{source.loading ? 'Checking reorder thresholds…' : 'No low-stock products right now'}</strong>
            <p>All active products with reorder thresholds are above minimum stock.</p>
          </div>
        )}
      </article>
    </section>
  );
}
