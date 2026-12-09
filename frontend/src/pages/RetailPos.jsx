import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import ScrollableTable from '../components/ScrollableTable.jsx';
import WorkspaceIcon from '../components/WorkspaceIcon.jsx';
import { useAuth } from '../hooks/useAuth.js';
import { useWorkspaceData } from '../hooks/useWorkspaceData.js';
import { money } from '../services/budgetView.js';
import { DECIMAL_UNITS, formatTax } from '../services/retailMasterView.js';
import { fetchStock, newOpKey } from '../services/retailInventoryService.js';
import {
  computePosCartPreview,
  computePosLinePreview,
  createPosSale,
  validatePosCustomerAttachment,
  findMatchingCustomerOnEnter,
} from '../services/retailSalesService.js';
import {
  fetchLoyaltySettings,
  fetchCustomers,
  createCustomer,
  computeLoyaltyCheckoutPreview,
} from '../services/retailCustomerService.js';
import './retail.css';

export default function RetailPos() {
  const { session } = useAuth();
  const role = session.user.role;
  const allowed = ['admin', 'employee'].includes(role);

  const stores = useWorkspaceData(allowed ? '/retail/stores' : null);
  const products = useWorkspaceData(allowed ? '/retail/products' : null);

  const activeStores = (stores.data || []).filter(s => s.active !== false);
  const isSingleStore = activeStores.length === 1;
  const isMultiStore = activeStores.length > 1;
  const [selectedStoreId, setSelectedStoreId] = useState('');
  const effectiveStoreId = isSingleStore ? String(activeStores[0]._id) : selectedStoreId;

  const [stockMap, setStockMap] = useState(() => new Map());
  const [stockLoading, setStockLoading] = useState(false);

  const [search, setSearch] = useState('');
  const [cart, setCart] = useState([]);
  const [cashTendered, setCashTendered] = useState('');
  const [loyaltyRules, setLoyaltyRules] = useState({ enabled: false, paisePerPointEarned: 10000, pointValuePaise: 100, minRedeemPoints: 10, maxRedeemPercentBps: 5000 });
  const [customerSearch, setCustomerSearch] = useState('');
  const [customerResults, setCustomerResults] = useState([]);
  const [customerSearchDone, setCustomerSearchDone] = useState(false);
  const custSearchSeqRef = useRef(0);
  const [selectedCustomer, setSelectedCustomer] = useState(null);
  const [quickAddOpen, setQuickAddOpen] = useState(false);
  const [quickCustName, setQuickCustName] = useState('');
  const [quickCustMobile, setQuickCustMobile] = useState('');
  const [redeemPoints, setRedeemPoints] = useState('0');
  const [idempotencyKey, setIdempotencyKey] = useState(() => newOpKey('sale'));
  const [completedBill, setCompletedBill] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');

  async function loadStoreStock(storeId) {
    if (!storeId) {
      setStockMap(new Map());
      return;
    }
    setStockLoading(true);
    try {
      const res = await fetchStock({ storeId, limit: 100 });
      const next = new Map();
      for (const row of res.items || []) {
        next.set(String(row.productId), Number(row.availableQty || 0));
      }
      setStockMap(next);
    } catch (err) {
      setError(err.message);
    } finally {
      setStockLoading(false);
    }
  }

  useEffect(() => {
    loadStoreStock(effectiveStoreId);
  }, [effectiveStoreId]);

  useEffect(() => {
    if (!allowed) return;
    fetchLoyaltySettings().then(setLoyaltyRules).catch(() => {});
  }, [allowed]);

  async function searchCustomers(query) {
    const seq = ++custSearchSeqRef.current;
    setCustomerSearch(query);
    if (!query.trim()) {
      setCustomerResults([]);
      setCustomerSearchDone(false);
      return;
    }
    try {
      const list = await fetchCustomers({ search: query.trim(), active: 'true', limit: 8 });
      if (seq !== custSearchSeqRef.current) return;
      setCustomerResults(list || []);
      setCustomerSearchDone(true);
    } catch (err) {
      if (seq !== custSearchSeqRef.current) return;
      setCustomerResults([]);
      setCustomerSearchDone(true);
      setError(err?.message || 'Unable to search customers');
    }
  }

  async function handleQuickAddCustomer(e) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const created = await createCustomer({ name: quickCustName, mobile: quickCustMobile });
      rotateKeyIfNeeded();
      setSelectedCustomer(created);
      setRedeemPoints('0');
      setQuickCustName('');
      setQuickCustMobile('');
      setQuickAddOpen(false);
      setCustomerSearch('');
      setCustomerResults([]);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  if (!allowed) {
    return (
      <section className="content">
        <h1>POS Billing</h1>
        <p>Only Shop Owners and Cashiers can create POS bills.</p>
      </section>
    );
  }

  const activeProducts = (products.data || []).filter(p => p.active !== false);
  const filteredProducts = activeProducts.filter(p => {
    const q = search.trim().toLowerCase();
    if (!q) return true;
    return `${p.name} ${p.sku} ${p.barcode || ''} ${p.category}`.toLowerCase().includes(q);
  });

  function rotateKeyIfNeeded() {
    if (error) setIdempotencyKey(newOpKey('sale'));
  }

  function addToCart(product) {
    if (!effectiveStoreId) {
      setError('Select an active store before adding items to the bill.');
      return;
    }
    const available = stockMap.get(String(product._id)) ?? 0;
    if (available <= 0) {
      setError(`${product.name} is out of stock in the selected store.`);
      return;
    }
    rotateKeyIfNeeded();
    setError('');
    setCompletedBill(null);
    setCart(prev => {
      const existing = prev.find(i => i.productId === String(product._id));
      if (existing) {
        const nextQty = Number((Number(existing.qty || 0) + 1).toFixed(3));
        if (nextQty > available) {
          setError(`Only ${available} ${product.unit} of ${product.name} available in stock.`);
          return prev;
        }
        return prev.map(i => (i.productId === existing.productId ? { ...i, qty: String(nextQty) } : i));
      }
      const initialQty = available < 1 && DECIMAL_UNITS.has(product.unit) ? String(available) : '1';
      return [
        ...prev,
        {
          productId: String(product._id),
          name: product.name,
          sku: product.sku,
          unit: product.unit,
          sellingPricePaise: Number(product.sellingPricePaise || 0),
          taxRateBps: Number(product.taxRateBps || 0),
          qty: initialQty,
        },
      ];
    });
  }

  function handleSearchKeyDown(e) {
    if (e.key !== 'Enter') return;
    const q = search.trim().toLowerCase();
    if (!q) return;
    e.preventDefault();
    const barcodeMatch = activeProducts.find(p => p.barcode && p.barcode.toLowerCase() === q)
      || (filteredProducts.length === 1 ? filteredProducts[0] : null);
    if (barcodeMatch) {
      addToCart(barcodeMatch);
      setSearch('');
    }
  }

  function updateCartQty(productId, rawVal) {
    rotateKeyIfNeeded();
    setError('');
    setCart(prev => prev.map(item => (item.productId === productId ? { ...item, qty: rawVal } : item)));
  }

  function stepCartQty(productId, delta) {
    const item = cart.find(i => i.productId === productId);
    if (!item) return;
    const avail = stockMap.get(productId) ?? 0;
    const next = Math.round((Number(item.qty || 0) + delta) * 1000) / 1000;
    if (next <= 0) {
      removeFromCart(productId);
      return;
    }
    if (next > avail) {
      setError(`Only ${avail} ${item.unit} available in stock.`);
      return;
    }
    updateCartQty(productId, String(next));
  }

  function removeFromCart(productId) {
    rotateKeyIfNeeded();
    setCart(prev => prev.filter(i => i.productId !== productId));
  }

  function clearBill() {
    setCart([]);
    setCashTendered('');
    setSelectedCustomer(null);
    setRedeemPoints('0');
    setCustomerSearch('');
    setCustomerResults([]);
    setCustomerSearchDone(false);
    setQuickAddOpen(false);
    setQuickCustName('');
    setQuickCustMobile('');
    setError('');
    setMessage('');
    setCompletedBill(null);
    setIdempotencyKey(newOpKey('sale'));
  }

  const cartPreview = computePosCartPreview(cart);
  const customerAttachmentWarning = validatePosCustomerAttachment({
    selectedCustomer,
    customerSearch,
    quickCustName,
    quickCustMobile,
  });
  const loyaltyPreview = computeLoyaltyCheckoutPreview({
    billTotalPaise: cartPreview.billTotalPaise,
    pointsBalance: selectedCustomer?.pointsBalance || 0,
    redeemPoints: Number(redeemPoints || 0),
    loyaltyRules,
    hasCustomer: Boolean(selectedCustomer),
  });
  const payablePaise = loyaltyPreview.amountPayablePaise;
  const cashTenderedPaise = String(cashTendered).trim() !== '' && Number.isFinite(Number(cashTendered))
    ? Math.round(Number(cashTendered) * 100)
    : -1;
  const changeDuePaise = cashTenderedPaise >= payablePaise
    ? cashTenderedPaise - payablePaise
    : null;

  async function checkout(e) {
    e.preventDefault();
    if (busy || !cart.length) return;
    if (!effectiveStoreId) {
      setError('Select a store before confirming checkout.');
      return;
    }
    if (customerAttachmentWarning) {
      setError(customerAttachmentWarning);
      return;
    }
    if (loyaltyPreview.validationError) {
      setError(loyaltyPreview.validationError);
      return;
    }
    setBusy(true);
    setError('');
    setMessage('');
    try {
      const redeemInt = selectedCustomer && loyaltyRules.enabled ? Math.max(0, Number(redeemPoints || 0)) : 0;
      const created = await createPosSale({
        idempotencyKey,
        ...(effectiveStoreId ? { storeId: effectiveStoreId } : {}),
        ...(selectedCustomer ? { customerId: selectedCustomer._id } : {}),
        ...(redeemInt > 0 ? { redeemPoints: redeemInt } : {}),
        paymentMethod: 'cash',
        cashTendered: String(cashTendered).trim(),
        items: cart.map(item => ({
          productId: item.productId,
          qty: item.qty,
        })),
      });

      setCompletedBill(created);
      setMessage(`Bill ${created.billNumber} confirmed · Change ${money(created.changeDuePaise || 0)}`);
      setCart([]);
      setCashTendered('');
      setSelectedCustomer(null);
      setRedeemPoints('0');
      setIdempotencyKey(newOpKey('sale'));
      await loadStoreStock(effectiveStoreId);
    } catch (err) {
      if (err.status === 400 || err.status === 409) {
        setIdempotencyKey(newOpKey('sale'));
      }
      setError(err.message);
      await loadStoreStock(effectiveStoreId);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="content page-enter">
      <div className="pos-no-print">
        <span className="eyebrow">COUNTER CHECKOUT / POS BILLING</span>
        <div className="toolbar">
          <div>
            <h1>POS Billing</h1>
            <p>Search items or scan barcodes, confirm cash received and print bills immediately.</p>
          </div>
          <div className="retail-inline-actions">
            {isSingleStore && (
              <span className="pill request-approved">
                {activeStores[0].name} ({activeStores[0].code})
              </span>
            )}
            <Link className="secondary" to="/modules/sales">Sales History →</Link>
          </div>
        </div>

        {(error || stores.error || products.error) && (
          <p className="error" role="alert">{error || stores.error || products.error}</p>
        )}
        {message && <p className="success" role="status">{message}</p>}

        {!stores.loading && !activeStores.length && (
          <p className="error" role="alert">
            No active store is available for billing. Contact your shop Owner / Admin to configure a store.
          </p>
        )}
      </div>

      {completedBill && (
        <article className="panel reveal pos-receipt-card">
          <div className="toolbar pos-no-print">
            <div>
              <span className="eyebrow">CONFIRMED BILL RECEIPT</span>
              <h2>{completedBill.billNumber} · {money(completedBill.billTotalPaise)}</h2>
            </div>
            <div className="retail-inline-actions">
              <button type="button" onClick={() => window.print()}>Print receipt</button>
              <button type="button" className="secondary" onClick={() => setCompletedBill(null)}>New bill</button>
            </div>
          </div>

          <div className="pos-receipt-print">
            <h3>{session.organization.name}</h3>
            <p><small>{completedBill.storeName} ({completedBill.storeCode}) · Bill {completedBill.billNumber}</small></p>
            <p><small>Date: {completedBill.saleDate} · Cashier: {completedBill.cashierName}</small></p>
            {completedBill.customerName && (
              <p><small>Customer: {completedBill.customerName} ({completedBill.customerMobile})</small></p>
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
                  {(completedBill.items || []).map((line, idx) => (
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
              <span>Taxable value<strong>{money(completedBill.billSubtotalPaise)}</strong></span>
              <span>Included tax<strong>{money(completedBill.billTaxPaise)}</strong></span>
              <span>Bill total<strong>{money(completedBill.billTotalPaise)}</strong></span>
              {completedBill.loyaltyDiscountPaise > 0 && (
                <span>Loyalty discount ({completedBill.pointsRedeemed} pts)<strong>−{money(completedBill.loyaltyDiscountPaise)}</strong></span>
              )}
              <span>Net cash payable<strong>{money(completedBill.amountPayablePaise ?? completedBill.billTotalPaise)}</strong></span>
              <span>Cash received<strong>{money(completedBill.cashTenderedPaise)}</strong></span>
              <span>Change returned<strong>{money(completedBill.changeDuePaise)}</strong></span>
              {completedBill.pointsEarned > 0 && (
                <span>Points earned<strong>+{completedBill.pointsEarned} pts</strong></span>
              )}
            </div>
          </div>
        </article>
      )}

      <div className="pos-layout pos-no-print">
        <article className="panel">
          <div className="toolbar mvp-toolbar">
            <h2>Products ({filteredProducts.length})</h2>
            <div className="retail-inline-actions mvp-filters">
              {isMultiStore && (
                <select
                  aria-label="Billing store"
                  value={selectedStoreId}
                  onChange={e => {
                    setSelectedStoreId(e.target.value);
                    setCart([]);
                    setError('');
                    setIdempotencyKey(newOpKey('sale'));
                  }}
                >
                  <option value="">Select store…</option>
                  {activeStores.map(s => (
                    <option key={s._id} value={s._id}>{s.name} ({s.code})</option>
                  ))}
                </select>
              )}
              <input
                aria-label="Search items or scan barcode"
                placeholder="Search item, SKU or scan barcode (Enter)…"
                value={search}
                onChange={e => setSearch(e.target.value)}
                onKeyDown={handleSearchKeyDown}
              />
            </div>
          </div>

          {products.loading ? (
            <p className="empty">Loading products…</p>
          ) : !effectiveStoreId && isMultiStore ? (
            <div className="dashboard-empty">
              <strong>Select a store to start billing</strong>
              <p>Choose your store above to load live shelf stock balances.</p>
            </div>
          ) : filteredProducts.length ? (
            <ScrollableTable>
              <table>
                <thead>
                  <tr>
                    <th>Product</th>
                    <th>Price (incl. tax)</th>
                    <th>Available stock</th>
                    <th>Action</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredProducts.map(p => {
                    const available = stockMap.get(String(p._id)) ?? 0;
                    const outOfStock = available <= 0;
                    return (
                      <tr key={p._id}>
                        <td>
                          <strong>{p.name}</strong>
                          <small><br />{p.sku}{p.barcode ? ` · ${p.barcode}` : ''}</small>
                        </td>
                        <td>
                          <strong>{money(p.sellingPricePaise)}</strong> / {p.unit}
                          {Number(p.taxRateBps) > 0 && <small><br />Incl. {formatTax(p.taxRateBps)} tax</small>}
                        </td>
                        <td>
                          {stockLoading ? '…' : (
                            <span className={`pill ${outOfStock ? 'request-rejected' : 'request-approved'}`}>
                              {available} {p.unit}
                            </span>
                          )}
                        </td>
                        <td>
                          <button
                            type="button"
                            disabled={busy || stockLoading || outOfStock}
                            onClick={() => addToCart(p)}
                          >
                            {outOfStock ? 'Out of stock' : '+ Add'}
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </ScrollableTable>
          ) : (
            <div className="dashboard-empty">
              <strong>No matching products</strong>
              <p>Try another name, SKU or barcode.</p>
            </div>
          )}
        </article>

        <form className="panel" onSubmit={checkout}>
          <div className="toolbar">
            <h2>Current bill ({cart.length})</h2>
            <button type="button" className="secondary" disabled={busy || !cart.length} onClick={clearBill}>
              Clear cart
            </button>
          </div>

          <div className="mvp-upcoming-note">
            <div className="toolbar">
              <div>
                <strong>Customer (optional)</strong>{' '}
                {selectedCustomer ? (
                  <span className="pill request-approved">Customer linked</span>
                ) : (
                  <span className="badge">Walk-in bill</span>
                )}
              </div>
              <div className="retail-inline-actions">
                {selectedCustomer && (
                  <button
                    type="button"
                    className="secondary"
                    onClick={() => { rotateKeyIfNeeded(); setSelectedCustomer(null); setRedeemPoints('0'); }}
                  >
                    Walk-in sale
                  </button>
                )}
                {!selectedCustomer && customerSearch.trim() && (
                  <button
                    type="button"
                    className="secondary"
                    onClick={() => { setCustomerSearch(''); setCustomerResults([]); setCustomerSearchDone(false); setError(''); }}
                  >
                    Clear search
                  </button>
                )}
                <button
                  type="button"
                  className="secondary"
                  onClick={() => {
                    setQuickAddOpen(v => {
                      const next = !v;
                      if (!next) {
                        setQuickCustName('');
                        setQuickCustMobile('');
                      }
                      return next;
                    });
                  }}
                >
                  {quickAddOpen ? 'Cancel' : '+ Quick add'}
                </button>
              </div>
            </div>

            {selectedCustomer ? (
              <p className="mvp-form-actions">
                <strong>{selectedCustomer.name}</strong> ({selectedCustomer.mobile}) ·{' '}
                <span className="pill request-approved">{selectedCustomer.pointsBalance} pts</span>
              </p>
            ) : (
              <>
                <input
                  aria-label="Search customer by mobile or name"
                  placeholder="Search customer mobile or name (leave blank for walk-in)…"
                  value={customerSearch}
                  onChange={e => searchCustomers(e.target.value)}
                  onKeyDown={e => {
                    if (e.key !== 'Enter') return;
                    e.preventDefault();
                    const matched = findMatchingCustomerOnEnter(customerSearch, customerResults);
                    if (matched) {
                      rotateKeyIfNeeded();
                      setSelectedCustomer(matched);
                      setRedeemPoints('0');
                      setCustomerSearch('');
                      setCustomerResults([]);
                      setCustomerSearchDone(false);
                      setError('');
                    } else if (customerResults.length > 1) {
                      setError('Multiple customers matched; click the customer button below to attach.');
                    } else if (customerSearchDone) {
                      setError('No matching active customer found. Use "+ Quick add" or clear search for Walk-in.');
                    }
                  }}
                />
                {customerResults.length > 0 ? (
                  <div className="retail-inline-actions mvp-form-actions">
                    {customerResults.map(c => (
                      <button
                        type="button"
                        key={c._id}
                        className="secondary"
                        onClick={() => {
                          rotateKeyIfNeeded();
                          setSelectedCustomer(c);
                          setRedeemPoints('0');
                          setCustomerSearch('');
                          setCustomerResults([]);
                          setCustomerSearchDone(false);
                          setError('');
                        }}
                      >
                        {c.name} ({c.mobile}) · {c.pointsBalance} pts
                      </button>
                    ))}
                  </div>
                ) : (
                  customerSearch.trim() && customerSearchDone && (
                    <small className="mvp-form-actions">No active customer matched &ldquo;{customerSearch.trim()}&rdquo;. Use + Quick add or clear search.</small>
                  )
                )}
              </>
            )}

            {quickAddOpen && (
              <div className="form-grid mvp-form-actions">
                <input
                  placeholder="Customer name"
                  value={quickCustName}
                  onChange={e => setQuickCustName(e.target.value)}
                  onKeyDown={e => {
                    if (e.key !== 'Enter') return;
                    e.preventDefault();
                    if (quickCustName.trim() && quickCustMobile.trim()) handleQuickAddCustomer(e);
                  }}
                />
                <input
                  placeholder="10-digit mobile"
                  value={quickCustMobile}
                  onChange={e => setQuickCustMobile(e.target.value)}
                  onKeyDown={e => {
                    if (e.key !== 'Enter') return;
                    e.preventDefault();
                    if (quickCustName.trim() && quickCustMobile.trim()) handleQuickAddCustomer(e);
                  }}
                />
                <button type="button" disabled={busy || !quickCustName.trim() || !quickCustMobile.trim()} onClick={handleQuickAddCustomer}>
                  Save &amp; attach
                </button>
              </div>
            )}

            {customerAttachmentWarning && (
              <p className="error mvp-form-actions" role="status">{customerAttachmentWarning}</p>
            )}

            {selectedCustomer && !loyaltyRules.enabled && (
              <small><br />Loyalty program is currently disabled; customer is attached without earning or redeeming points.</small>
            )}
          </div>

          {!cart.length ? (
            <div className="dashboard-empty">
              <strong>Cart is empty</strong>
              <p>Select items on the left or press Enter after scanning a barcode.</p>
            </div>
          ) : (
            <>
              <div className="pos-cart-list">
                {cart.map(item => {
                  const isDecimal = DECIMAL_UNITS.has(item.unit);
                  const calc = computePosLinePreview(item.qty, item.sellingPricePaise, item.taxRateBps);
                  const maxAvail = stockMap.get(item.productId) ?? 0;
                  return (
                    <div className="pos-cart-row" key={item.productId}>
                      <div>
                        <strong>{item.name}</strong>
                        <small>{money(item.sellingPricePaise)} / {item.unit} · Stock: {maxAvail} {item.unit}</small>
                      </div>
                      <div className="retail-inline-actions">
                        <button type="button" className="secondary" onClick={() => stepCartQty(item.productId, -1)}>−</button>
                        <input
                          aria-label={`Quantity for ${item.name}`}
                          type="number"
                          step={isDecimal ? '0.001' : '1'}
                          min={isDecimal ? '0.001' : '1'}
                          value={item.qty}
                          onChange={e => updateCartQty(item.productId, e.target.value)}
                          required
                        />
                        <button type="button" className="secondary" onClick={() => stepCartQty(item.productId, 1)}>+</button>
                        <strong>{money(calc.lineAmountPaise)}</strong>
                        <button type="button" className="secondary" aria-label={`Remove ${item.name}`} onClick={() => removeFromCart(item.productId)}>×</button>
                      </div>
                    </div>
                  );
                })}
              </div>

              <div className="pos-totals">
                <div><span>Taxable value</span><span>{money(cartPreview.billSubtotalPaise)}</span></div>
                <div><span>Included tax</span><span>{money(cartPreview.billTaxPaise)}</span></div>
                <div><span>Bill total (incl. tax)</span><span>{money(cartPreview.billTotalPaise)}</span></div>
                {loyaltyPreview.loyaltyDiscountPaise > 0 && (
                  <div><span>Loyalty discount ({redeemPoints} pts)</span><span>−{money(loyaltyPreview.loyaltyDiscountPaise)}</span></div>
                )}
                <div className="pos-grand-total"><strong>Net cash payable</strong><strong>{money(payablePaise)}</strong></div>
              </div>

              {selectedCustomer && loyaltyRules.enabled && (
                <div className="mvp-upcoming-note">
                  <div className="toolbar">
                    <strong>Redeem points (max {loyaltyPreview.maxRedeemablePoints} pts)</strong>
                    <button
                      type="button"
                      className="secondary"
                      disabled={loyaltyPreview.maxRedeemablePoints < loyaltyRules.minRedeemPoints}
                      onClick={() => { rotateKeyIfNeeded(); setRedeemPoints(String(loyaltyPreview.maxRedeemablePoints)); }}
                    >
                      Use max
                    </button>
                  </div>
                  <input
                    aria-label="Redeem loyalty points"
                    type="number"
                    min="0"
                    step="1"
                    value={redeemPoints}
                    onChange={e => { rotateKeyIfNeeded(); setRedeemPoints(e.target.value); }}
                  />
                  {loyaltyPreview.validationError ? (
                    <small className="error">{loyaltyPreview.validationError}</small>
                  ) : (
                    <small>Customer will earn <strong>+{loyaltyPreview.expectedPointsEarned} pts</strong> on completion.</small>
                  )}
                </div>
              )}

              <label className="mvp-form-actions">Cash received (₹)
                <input
                  type="number"
                  min="0"
                  step="0.01"
                  required
                  placeholder="Enter cash given by customer"
                  value={cashTendered}
                  onChange={e => { rotateKeyIfNeeded(); setCashTendered(e.target.value); }}
                />
              </label>

              <div className="retail-inline-actions mvp-form-actions">
                <button
                  type="button"
                  className="secondary"
                  onClick={() => {
                    rotateKeyIfNeeded();
                    setCashTendered((payablePaise / 100).toFixed(2));
                  }}
                >
                  Exact ({money(payablePaise)})
                </button>
                {[50, 100, 500].map(note => (
                  <button
                    type="button"
                    key={note}
                    className="secondary"
                    onClick={() => {
                      rotateKeyIfNeeded();
                      const current = Number(cashTendered) || 0;
                      setCashTendered((current + note).toFixed(2));
                    }}
                  >
                    +₹{note}
                  </button>
                ))}
              </div>

              {cashTendered !== '' && (
                <p className={changeDuePaise === null ? 'error' : 'success'}>
                  {changeDuePaise === null
                    ? `Short by ${money(payablePaise - cashTenderedPaise)}`
                    : `Change due to customer: ${money(changeDuePaise)}`}
                </p>
              )}

              <div className="mvp-form-actions">
                <button
                  type="submit"
                  className="pos-confirm-btn"
                  disabled={busy || !effectiveStoreId || changeDuePaise === null || Boolean(loyaltyPreview.validationError)}
                >
                  <WorkspaceIcon name="pos" size={18} />
                  <span>{busy ? 'Processing bill…' : `Confirm Bill · ${money(payablePaise)}`}</span>
                </button>
              </div>
            </>
          )}
        </form>
      </div>
    </section>
  );
}
