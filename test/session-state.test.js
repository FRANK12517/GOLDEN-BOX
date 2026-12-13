const assert = require('node:assert/strict');
const test = require('node:test');
const { validateDraft, validateDraftView, validateSaveReason } = require('../api/_lib/session-state');

test('autosave draft validation keeps only bounded, well-shaped form state', () => {
  assert.deepEqual(validateDraft({ fields: [{ key: 'amount', value: '23.40' }], scrollY: 82.7 }), { fields: [{ key: 'amount', value: '23.40' }], scrollY: 82 });
  assert.throws(() => validateDraft(null), { status: 400 });
  assert.throws(() => validateDraft({ fields: [{ key: 'invalid key', value: 'x' }] }), { status: 400 });
  assert.throws(() => validateDraft({ fields: [{ key: 'notes', value: 'x'.repeat(8001) }] }), { status: 400 });
  assert.throws(() => validateDraft({ fields: Array.from({ length: 9 }, (_, i) => ({ key: `field_${i}`, value: 'x'.repeat(8000) })) }), { status: 413 });
});

test('autosave accepts safe route names and known reasons only', () => {
  assert.equal(validateDraftView('loan-requests'), 'loan-requests');
  assert.throws(() => validateDraftView('../settings'), { status: 400 });
  assert.equal(validateSaveReason('idle_warning'), 'idle_warning');
  assert.throws(() => validateSaveReason('arbitrary'), { status: 400 });
});
