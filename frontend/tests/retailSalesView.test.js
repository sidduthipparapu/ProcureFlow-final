import test from 'node:test';
import assert from 'node:assert/strict';
import { computePosLinePreview, computePosCartPreview } from '../src/services/retailSalesService.js';

test('POS client preview extracts tax-inclusive GST using BigInt rounding without adding tax twice', () => {
  assert.deepEqual(computePosLinePreview('1', 10500, 500), {
    lineTaxablePaise: 10000,
    lineTaxIncludedPaise: 500,
    lineAmountPaise: 10500,
  });

  assert.deepEqual(computePosLinePreview('1.375', 12000, 500), {
    lineTaxablePaise: 15714,
    lineTaxIncludedPaise: 786,
    lineAmountPaise: 16500,
  });

  const cart = computePosCartPreview([
    { qty: '1', sellingPricePaise: 10500, taxRateBps: 500 },
    { qty: '2', sellingPricePaise: 4000, taxRateBps: 0 },
  ]);
  assert.deepEqual(cart, {
    billSubtotalPaise: 18000,
    billTaxPaise: 500,
    billTotalPaise: 18500,
  });
});
