const assert = require('node:assert/strict');
const test = require('node:test');
const { contributionBins, chartShares } = require('../api/_lib/insights');

test('contribution histogram covers ranges without gaps and counts members', () => {
  const bins = contributionBins([{ contributions_cents: 0 }, { contributions_cents: 49999 }, { contributions_cents: 50000 }, { contributions_cents: 199999 }, { contributions_cents: 200000 }, { contributions_cents: 1000000 }]);
  assert.deepEqual(bins.map(x => x.count), [2, 2, 1, 0, 1]);
});

test('donut shares calculate readable percentages and handle empty totals', () => {
  assert.deepEqual(chartShares([{ label: 'A', value_cents: 25000 }, { label: 'B', value_cents: 75000 }]), [{ label: 'A', value: '250.00', percentage: 25 }, { label: 'B', value: '750.00', percentage: 75 }]);
  assert.deepEqual(chartShares([{ label: 'Empty', value_cents: 0 }]), [{ label: 'Empty', value: '0.00', percentage: 0 }]);
});
