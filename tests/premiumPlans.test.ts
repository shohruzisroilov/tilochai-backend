import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { STAR_PLANS, getPlan } from '../src/config/premiumPlans.js';

describe('Premium Plans Config', () => {
  test('contains valid plan options', () => {
    assert.ok(Array.isArray(STAR_PLANS));
    assert.ok(STAR_PLANS.length >= 1);
    for (const plan of STAR_PLANS) {
      assert.ok(typeof plan.id === 'string');
      assert.ok(plan.months >= 1);
      assert.ok(plan.stars > 0);
    }
  });

  test('getPlan returns plan for valid id or null for invalid', () => {
    const validPlanId = STAR_PLANS[0].id;
    assert.notEqual(getPlan(validPlanId), null);
    assert.equal(getPlan('invalid_plan_id'), null);
  });
});
