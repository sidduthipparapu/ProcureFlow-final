import test from 'node:test';
import assert from 'node:assert/strict';
import { computeLoyaltyCheckoutPreview } from '../src/services/retailCustomerService.js';

test('Loyalty checkout preview enforces disabled default, 10pt min, 50% cap, and net earn rule', () => {
  const disabled = computeLoyaltyCheckoutPreview({
    billTotalPaise: 42000,
    pointsBalance: 100,
    redeemPoints: 20,
    loyaltyRules: { enabled: false },
    hasCustomer: true,
  });
  assert.equal(disabled.enabled, false);
  assert.equal(disabled.loyaltyDiscountPaise, 0);
  assert.equal(disabled.amountPayablePaise, 42000);
  assert.equal(disabled.expectedPointsEarned, 0);

  const rules = { enabled: true, paisePerPointEarned: 10000, pointValuePaise: 100, minRedeemPoints: 10, maxRedeemPercentBps: 5000 };

  const valid = computeLoyaltyCheckoutPreview({
    billTotalPaise: 42000,
    pointsBalance: 100,
    redeemPoints: 20,
    loyaltyRules: rules,
    hasCustomer: true,
  });
  assert.equal(valid.validationError, '');
  assert.equal(valid.maxRedeemablePoints, 100);
  assert.equal(valid.loyaltyDiscountPaise, 2000);
  assert.equal(valid.amountPayablePaise, 40000);
  assert.equal(valid.expectedPointsEarned, 4);

  const belowMin = computeLoyaltyCheckoutPreview({
    billTotalPaise: 42000,
    pointsBalance: 100,
    redeemPoints: 5,
    loyaltyRules: rules,
    hasCustomer: true,
  });
  assert.match(belowMin.validationError, /Minimum redemption is 10/);
  assert.equal(belowMin.loyaltyDiscountPaise, 0);

  const aboveCap = computeLoyaltyCheckoutPreview({
    billTotalPaise: 10000,
    pointsBalance: 200,
    redeemPoints: 60,
    loyaltyRules: rules,
    hasCustomer: true,
  });
  assert.match(aboveCap.validationError, /Max 50 points/);
});
