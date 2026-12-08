import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computePosLinePreview,
  computePosCartPreview,
  validatePosCustomerAttachment,
} from '../src/services/retailSalesService.js';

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

test('validatePosCustomerAttachment allows clean Walk-in or linked customer and blocks dangling search/quick-add text', () => {
  assert.equal(validatePosCustomerAttachment({ selectedCustomer: null, customerSearch: '' }), '');
  assert.equal(
    validatePosCustomerAttachment({ selectedCustomer: { _id: 'c1' }, customerSearch: 'Ramesh' }),
    '',
  );

  const searchErr = validatePosCustomerAttachment({ selectedCustomer: null, customerSearch: '98765' });
  assert.match(searchErr, /Select a matching customer/i);

  const quickNameErr = validatePosCustomerAttachment({ selectedCustomer: null, quickCustName: 'Ramesh' });
  assert.match(quickNameErr, /Save & attach/i);

  const quickMobileErr = validatePosCustomerAttachment({ selectedCustomer: null, quickCustMobile: '9876543210' });
  assert.match(quickMobileErr, /Save & attach/i);
});
