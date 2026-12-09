import { useState, useMemo } from 'react';
import { Link } from 'react-router-dom';
import { useWorkspaceData } from '../hooks/useWorkspaceData.js';
import { money } from '../services/budgetView.js';
import { formatUnitTotals } from '../services/retailInventoryService.js';
import {
  todayIstIso,
  retailReportsPath,
  formatItemsSoldSummary,
  buildDailySalesCsv,
  buildBestSellersCsv,
  buildLowStockCsv,
  triggerCsvDownload,
} from '../services/retailReportsService.js';
import WorkspaceIcon from '../components/WorkspaceIcon.jsx';
import './retail.css';

const PERIODS = [
  ['daily', 'Daily Sales'],
  ['monthly', 'Monthly Sales'],
  ['yearly', 'Yearly Sales'],
];

export default function RetailReports() {
  const initialToday = useMemo(() => todayIstIso(), []);
  const initialYear = Number(initialToday.slice(0, 4));
  const [period, setPeriod] = useState('daily');
  const [dailyDate, setDailyDate] = useState(initialToday);
  const [monthValue, setMonthValue] = useState(initialToday.slice(0, 7));
  const [yearValue, setYearValue] = useState(String(initialYear));
  const [storeId, setStoreId] = useState('');

  const anchorDate = period === 'daily'
    ? dailyDate
    : period === 'monthly'
      ? `${monthValue}-01`
      : `${yearValue}-01-01`;

  const path = retailReportsPath({ period, date: anchorDate, storeId });
  const source = useWorkspaceData(path);
  const report = source.data && !Array.isArray(source.data) ? source.data : null;

  const yearChoices = useMemo(() => {
    const out = [];
    for (let y = initialYear; y >= initialYear - 5; y -= 1) {
      out.push(String(y));
    }
    return out;
  }, [initialYear]);

  const rangeLabel = report?.range
    ? report.range.startDate === report.range.endDate
      ? report.range.startDate
      : `${report.range.startDate} to ${report.range.endDate}`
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
            Completed counter bills, verified stock deliveries and live low-stock status (IST calendar dates).
          </p>
        </div>
        <div className="retail-inline-actions">
          <Link className="secondary" to="/modules/sales">Sales History →</Link>
          <Link className="secondary" to="/modules/replenishment">Low-Stock Alerts →</Link>
        </div>
      </div>

      <article className="panel">
        <div className="toolbar">
          <h2>Report period</h2>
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
          {period === 'daily' && (
            <label>
              Day (IST)
              <input type="date" value={dailyDate} onChange={e => setDailyDate(e.target.value || initialToday)} />
            </label>
          )}
          {period === 'monthly' && (
            <label>
              Month (IST)
              <input type="month" value={monthValue} onChange={e => setMonthValue(e.target.value || initialToday.slice(0, 7))} />
            </label>
          )}
          {period === 'yearly' && (
            <label>
              Year (IST)
              <select value={yearValue} onChange={e => setYearValue(e.target.value || String(initialYear))}>
                {yearChoices.map(y => (
                  <option key={y} value={y}>{y}</option>
                ))}
              </select>
            </label>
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
          <span className="pf-stat-label">Total sales<WorkspaceIcon name="pos" size={18} /></span>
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
          <span className="pf-stat-label">Items sold<WorkspaceIcon name="products" size={18} /></span>
          <strong>{source.loading ? '…' : summary.totalItemsQty ?? 0}</strong>
          <small>{formatItemsSoldSummary(summary)}</small>
        </article>

        <article className="stat-approved">
          <span className="pf-stat-label">Average bill value<WorkspaceIcon name="retail-reports" size={18} /></span>
          <strong>{source.loading ? '…' : money(summary.averageBillPaise || 0)}</strong>
          <small>Across {summary.billsCount ?? 0} completed bill{(summary.billsCount ?? 0) === 1 ? '' : 's'}</small>
        </article>
      </div>

      <article className="panel">
        <div className="toolbar">
          <div>
            <h2>Purchases &amp; inventory snapshot</h2>
            <p className="hint">
              {purchases.receiptsCount ?? 0} completed delivery receipt{(purchases.receiptsCount ?? 0) === 1 ? '' : 's'} totaling{' '}
              <strong>{money(purchases.totalPurchaseCostPaise || 0)}</strong> in this period.
            </p>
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
              <strong>{source.loading ? 'Loading sales breakdown…' : 'No completed sales in selected period'}</strong>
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
