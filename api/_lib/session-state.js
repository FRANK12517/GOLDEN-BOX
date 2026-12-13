'use strict';

const MAX_DRAFT_BYTES = 64 * 1024;
const MAX_DRAFT_FIELDS = 120;

function validateDraft(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw Object.assign(new Error('Draft state must be an object'), { status: 400 });
  const fields = payload.fields === undefined ? [] : payload.fields;
  if (!Array.isArray(fields) || fields.length > MAX_DRAFT_FIELDS) throw Object.assign(new Error('Draft contains too many form fields'), { status: 400 });
  const safeFields = fields.map((field, index) => {
    if (!field || typeof field !== 'object' || Array.isArray(field)) throw Object.assign(new Error(`Invalid draft field at position ${index + 1}`), { status: 400 });
    const key = String(field.key || '');
    const value = String(field.value ?? '');
    if (!/^[\w:.-]{1,100}$/.test(key) || value.length > 8000) throw Object.assign(new Error('Draft field key or value is invalid'), { status: 400 });
    return { key, value };
  });
  const scrollY = Number(payload.scrollY || 0);
  if (!Number.isFinite(scrollY) || scrollY < 0 || scrollY > 10_000_000) throw Object.assign(new Error('Draft scroll position is invalid'), { status: 400 });
  const result = { fields: safeFields, scrollY: Math.floor(scrollY) };
  if (Buffer.byteLength(JSON.stringify(result), 'utf8') > MAX_DRAFT_BYTES) throw Object.assign(new Error('Draft is too large to save'), { status: 413 });
  return result;
}

function validateDraftView(value) {
  const view = String(value || 'home');
  if (!/^[a-z0-9_-]{1,80}$/i.test(view)) throw Object.assign(new Error('Draft view is invalid'), { status: 400 });
  return view;
}

function validateSaveReason(value) {
  const reason = String(value || 'manual');
  if (!['idle_warning', 'idle_logout', 'manual'].includes(reason)) throw Object.assign(new Error('Draft save reason is invalid'), { status: 400 });
  return reason;
}

module.exports = { MAX_DRAFT_BYTES, MAX_DRAFT_FIELDS, validateDraft, validateDraftView, validateSaveReason };
