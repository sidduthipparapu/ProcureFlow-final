import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import ScrollableTable from '../components/ScrollableTable.jsx';
import WorkspaceIcon from '../components/WorkspaceIcon.jsx';
import { useAuth } from '../hooks/useAuth.js';
import { useWorkspaceData } from '../hooks/useWorkspaceData.js';
import { api } from '../services/api.js';
import { money } from '../services/budgetView.js';
import { DECIMAL_UNITS, canViewCost } from '../services/retailMasterView.js';
import {
  poStatusLabel,
  batchAcceptedTotal,
  newIdempotencyKey,
  todayIndiaIso,
} from '../services/retailProcurementView.js';
import './retail.css';

const blankBatch = (defaultQty = '') => ({ batchNumber: '', mfgDate: '', expiryDate: '', acceptedQty: defaultQty });

export default function RetailReceiving() {
  const { session } = useAuth();
  const role = session.user.role;
  const showCost = canViewCost(role);
  const isAdmin = role === 'admin';
  const [params] = useSearchParams();

  const receivable = useWorkspaceData('/retail/grns/receivable');
  const grns = useWorkspaceData('/retail/grns');

  const [selectedPoId, setSelectedPoId] = useState(params.get('po') || '');
  const [idempotencyKey, setIdempotencyKey] = useState(() => newIdempotencyKey());
  const [receivedDate, setReceivedDate] = useState(() => todayIndiaIso());
  const [deliveryReference, setDeliveryReference] = useState('');
  const [notes, setNotes] = useState('');
  const [lineInputs, setLineInputs] = useState({});
  const [selectedGrn, setSelectedGrn] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');

  const selectedPo = receivable.data.find(p => String(p._id) === selectedPoId) || null;

  useEffect(() => {
    if (!selectedPo) {
      setLineInputs({});
      return;
    }
    const init = {};
    for (const line of selectedPo.items) {
      if (line.remainingQty <= 0) continue;
      init[line._id] = {
        acceptedQty: '0',
        damagedQty: '0',
        rejectedQty: '0',
        discrepancyNote: '',
        batches: line.trackBatchExpiry ? [blankBatch('0')] : [],
      };
    }
    setLineInputs(init);
    setIdempotencyKey(newIdempotencyKey());
  }, [selectedPoId, selectedPo?.items?.length]);

  function updateLine(lineId, patch) {
    setLineInputs(prev => ({
      ...prev,
      [lineId]: { ...prev[lineId], ...patch },
    }));
  }

  function updateBatch(lineId, idx, patch) {
    setLineInputs(prev => {
      const current = prev[lineId];
      const nextBatches = current.batches.map((b, i) => i === idx ? { ...b, ...patch } : b);
      return { ...prev, [lineId]: { ...current, batches: nextBatches } };
    });
  }

  async function submitGrn(e) {
    e.preventDefault();
    if (busy || !selectedPo) return;
    setBusy(true); setError(''); setMessage('');
    try {
      const items = selectedPo.items
        .filter(line => line.remainingQty > 0)
        .map(line => {
          const input = lineInputs[line._id] || {};
          return {
            poLineId: line._id,
            acceptedQty: input.acceptedQty || '0',
            damagedQty: input.damagedQty || '0',
            rejectedQty: input.rejectedQty || '0',
            discrepancyNote: input.discrepancyNote || '',
            ...(line.trackBatchExpiry && Number(input.acceptedQty) > 0 ? { batches: input.batches || [] } : {}),
          };
        })
        .filter(item => Number(item.acceptedQty) > 0 || Number(item.damagedQty) > 0 || Number(item.rejectedQty) > 0);

      const created = await api('/retail/grns', {
        method: 'POST',
        body: JSON.stringify({
          purchaseOrderId: selectedPo._id,
          idempotencyKey,
          receivedDate,
          deliveryReference,
          notes,
          items,
        }),
      });

      setMessage(`Goods receipt ${created.grnNumber} completed and stock lots updated.`);
      setSelectedGrn(created);
      setDeliveryReference('');
      setNotes('');
      setSelectedPoId('');
      setIdempotencyKey(newIdempotencyKey());
      await Promise.all([receivable.reload(), grns.reload()]);
    } catch (err) {
      setError(err.message);
      await Promise.all([receivable.reload(), grns.reload()]);
    } finally {
      setBusy(false);
    }
  }

  async function reconcile(id) {
    if (busy) return;
    setBusy(true); setError(''); setMessage('');
    try {
      const res = await api(`/retail/grns/${id}/reconcile`, { method: 'POST', body: '{}' });
      setMessage(`${res.grnNumber} reconciled and marked completed.`);
      setSelectedGrn(res);
      await Promise.all([receivable.reload(), grns.reload()]);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  const today = todayIndiaIso();

  return (
    <section className="content page-enter">
      <span className="eyebrow">RETAIL PROCUREMENT / GOODS RECEIVING</span>
      <div className="toolbar">
        <div>
          <h1>Goods receiving (GRN)</h1>
          <p>Inspect incoming supplier deliveries, record damaged/rejected quantities and capture batch expiry dates.</p>
        </div>
      </div>

      <div className="cards">
        <article>
          <span className="pf-stat-label">Receivable POs<WorkspaceIcon name="retail-orders" size={18} /></span>
          <strong>{receivable.loading ? '…' : receivable.data.length}</strong>
          <small>Ordered or partially received</small>
        </article>
        <article>
          <span className="pf-stat-label">Completed GRNs<WorkspaceIcon name="receiving" size={18} /></span>
          <strong>{grns.loading ? '…' : grns.data.filter(g => g.status === 'completed').length}</strong>
          <small>Stock lots &amp; ledger posted</small>
        </article>
        <article>
          <span className="pf-stat-label">Needs reconciliation<WorkspaceIcon name="activity" size={18} /></span>
          <strong>{grns.loading ? '…' : grns.data.filter(g => g.status === 'processing').length}</strong>
          <small>Interrupted GRNs awaiting resume</small>
        </article>
      </div>

      {(error || receivable.error || grns.error) && (
        <p className="error" role="alert">{error || receivable.error || grns.error}</p>
      )}
      {message && <p className="success" role="status">{message}</p>}

      <article className="panel">
        <div className="toolbar">
          <h2>Receive delivery against PO</h2>
        </div>
        <label>Select purchase order
          <select value={selectedPoId} onChange={e => { setSelectedPoId(e.target.value); setError(''); setMessage(''); }}>
            <option value="">Choose an ordered / partial PO</option>
            {receivable.data.map(po => (
              <option key={po._id} value={po._id}>
                {po.poNumber} · {po.vendorName} → {po.storeName} ({po.storeCode}) [{poStatusLabel(po.status)}]
              </option>
            ))}
          </select>
        </label>

        {selectedPo && (
          <form onSubmit={submitGrn} style={{ marginTop: 16 }}>
            <div className="form-grid">
              <label>Received date
                <input type="date" required max={today} value={receivedDate} onChange={e => setReceivedDate(e.target.value)} />
              </label>
              <label>Supplier delivery note / challan
                <input maxLength={80} value={deliveryReference} onChange={e => setDeliveryReference(e.target.value)} placeholder="e.g. CHLN-1042" />
              </label>
              <label>Receiving notes
                <input maxLength={500} value={notes} onChange={e => setNotes(e.target.value)} placeholder="Optional remarks" />
              </label>
            </div>

            <ScrollableTable>
              <table>
                <thead>
                  <tr>
                    <th>Product</th>
                    <th>Ordered</th>
                    <th>Prev. processed</th>
                    <th>Remaining</th>
                    {showCost && <th>Agreed cost</th>}
                    <th>Accepted</th>
                    <th>Damaged</th>
                    <th>Rejected</th>
                    <th>Discrepancy note</th>
                  </tr>
                </thead>
                <tbody>
                  {selectedPo.items.filter(l => l.remainingQty > 0).map(line => {
                    const input = lineInputs[line._id] || { acceptedQty: '0', damagedQty: '0', rejectedQty: '0', discrepancyNote: '', batches: [] };
                    const step = DECIMAL_UNITS.has(line.unit) ? '0.001' : '1';
                    return (
                      <tr key={line._id}>
                        <td>
                          <strong>{line.productName}</strong>
                          <small>{line.sku} · {line.unit} · {line.trackBatchExpiry ? 'Batch/Expiry required' : 'Standard'}</small>
                        </td>
                        <td>{line.orderedQty} {line.unit}</td>
                        <td>{(line.acceptedQty || 0) + (line.damagedQty || 0) + (line.rejectedQty || 0)}</td>
                        <td><strong>{line.remainingQty} {line.unit}</strong></td>
                        {showCost && <td>{money(line.unitCostPaise)}</td>}
                        <td>
                          <input type="number" min="0" step={step} value={input.acceptedQty} onChange={e => updateLine(line._id, { acceptedQty: e.target.value })} />
                        </td>
                        <td>
                          <input type="number" min="0" step={step} value={input.damagedQty} onChange={e => updateLine(line._id, { damagedQty: e.target.value })} />
                        </td>
                        <td>
                          <input type="number" min="0" step={step} value={input.rejectedQty} onChange={e => updateLine(line._id, { rejectedQty: e.target.value })} />
                        </td>
                        <td>
                          <input maxLength={300} value={input.discrepancyNote} onChange={e => updateLine(line._id, { discrepancyNote: e.target.value })} placeholder="Damage / rejection reason" />
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </ScrollableTable>

            {selectedPo.items
              .filter(l => l.remainingQty > 0 && l.trackBatchExpiry && Number(lineInputs[l._id]?.acceptedQty) > 0)
              .map(line => {
                const input = lineInputs[line._id];
                const step = DECIMAL_UNITS.has(line.unit) ? '0.001' : '1';
                const sum = batchAcceptedTotal(input.batches);
                return (
                  <div className="rules-preview" key={`batch-${line._id}`}>
                    <div className="toolbar">
                      <div>
                        <strong>Batches for {line.productName} ({line.sku})</strong>
                        <small> Accepted total: {input.acceptedQty} {line.unit} · Batch sum: {sum} {line.unit}</small>
                      </div>
                      <button
                        type="button"
                        className="secondary"
                        onClick={() => updateLine(line._id, { batches: [...input.batches, blankBatch('0')] })}
                      >
                        + Add batch
                      </button>
                    </div>
                    {input.batches.map((b, bIdx) => (
                      <div className="form-grid" key={bIdx} style={{ marginTop: 10 }}>
                        <label>Batch number
                          <input required maxLength={64} value={b.batchNumber} onChange={e => updateBatch(line._id, bIdx, { batchNumber: e.target.value })} placeholder="e.g. B-2026-01" />
                        </label>
                        <label>Mfg date (optional)
                          <input type="date" max={today} value={b.mfgDate} onChange={e => updateBatch(line._id, bIdx, { mfgDate: e.target.value })} />
                        </label>
                        <label>Expiry date
                          <input type="date" required min={receivedDate} value={b.expiryDate} onChange={e => updateBatch(line._id, bIdx, { expiryDate: e.target.value })} />
                        </label>
                        <label>Batch qty ({line.unit})
                          <input type="number" required min={step} step={step} value={b.acceptedQty} onChange={e => updateBatch(line._id, bIdx, { acceptedQty: e.target.value })} />
                        </label>
                        {input.batches.length > 1 && (
                          <div className="form-action">
                            <button
                              type="button"
                              className="secondary"
                              onClick={() => updateLine(line._id, { batches: input.batches.filter((_, i) => i !== bIdx) })}
                            >
                              Remove batch
                            </button>
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                );
              })}

            <div className="retail-inline-actions" style={{ marginTop: 14 }}>
              <button disabled={busy}>{busy ? 'Recording receipt…' : 'Record goods receipt'}</button>
            </div>
          </form>
        )}
      </article>

      <article className="panel">
        <div className="toolbar">
          <h2>Goods receipt history ({grns.data.length})</h2>
        </div>
        {grns.loading ? (
          <p className="empty">Loading goods receipts…</p>
        ) : grns.data.length ? (
          <ScrollableTable>
            <table>
              <thead>
                <tr>
                  <th>GRN #</th>
                  <th>PO #</th>
                  <th>Store</th>
                  <th>Supplier</th>
                  <th>Received date</th>
                  <th>Received by</th>
                  <th>Status</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {grns.data.map(g => (
                  <tr key={g._id}>
                    <td><strong>{g.grnNumber}</strong><small>{g.deliveryReference || 'No ref'}</small></td>
                    <td>{g.poNumber}</td>
                    <td>{g.storeName}<small>{g.storeCode}</small></td>
                    <td>{g.vendorName}</td>
                    <td>{g.receivedDate}</td>
                    <td>{g.receivedByName}</td>
                    <td>
                      <span className={`pill ${g.status === 'completed' ? 'good' : g.status === 'failed' ? 'request-rejected' : 'request-pending'}`}>
                        {g.status}
                      </span>
                    </td>
                    <td>
                      <div className="retail-inline-actions">
                        <button type="button" className="secondary" onClick={() => setSelectedGrn(g)}>View</button>
                        {isAdmin && g.status === 'processing' && (
                          <button type="button" disabled={busy} onClick={() => reconcile(g._id)}>Reconcile</button>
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
            <strong>No goods receipts yet</strong>
            <p>Approved purchase orders ready for receiving appear in the selector above.</p>
          </div>
        )}
      </article>

      {selectedGrn && (
        <article className="panel reveal" key={selectedGrn._id}>
          <div className="toolbar">
            <div>
              <span className="eyebrow">{selectedGrn.grnNumber} · {selectedGrn.poNumber}</span>
              <h2>{selectedGrn.vendorName} → {selectedGrn.storeName}</h2>
            </div>
            <button type="button" className="secondary" onClick={() => setSelectedGrn(null)}>Close</button>
          </div>
          <div className="request-meta">
            <span>Received date<strong>{selectedGrn.receivedDate}</strong></span>
            <span>Received by<strong>{selectedGrn.receivedByName}</strong></span>
            <span>Stage<strong>{selectedGrn.processingStage}</strong></span>
            <span>Status<strong>{selectedGrn.status}</strong></span>
          </div>
          {selectedGrn.lastError && <p className="error">Last error: {selectedGrn.lastError}</p>}
          <ScrollableTable>
            <table>
              <thead>
                <tr>
                  <th>Product</th>
                  <th>Received</th>
                  <th>Accepted</th>
                  <th>Damaged</th>
                  <th>Rejected</th>
                  {showCost && <th>Unit cost</th>}
                  <th>Batches</th>
                </tr>
              </thead>
              <tbody>
                {selectedGrn.items.map((item, idx) => (
                  <tr key={idx}>
                    <td><strong>{item.productName}</strong><small>{item.sku} · {item.unit}</small></td>
                    <td>{item.receivedQty} {item.unit}</td>
                    <td><strong>{item.acceptedQty}</strong></td>
                    <td>{item.damagedQty}</td>
                    <td>{item.rejectedQty}</td>
                    {showCost && <td>{money(item.unitCostPaise)}</td>}
                    <td>
                      {item.batches?.length
                        ? item.batches.map((b, bi) => (
                          <small key={bi}>
                            {b.batchNumber ? `${b.batchNumber} (${b.acceptedQty}) · Exp ${b.expiryDate}` : `Standard lot (${b.acceptedQty})`}
                          </small>
                        ))
                        : '—'}
                    </td>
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
