const crypto = require('node:crypto');
const { db } = require('./db');

const COOKIE = 'gb_session';
const DAY = 7 * 24 * 60 * 60;
const SETTINGS_ROLES = Object.freeze(['owner', 'admin', 'assistant']);
const ADMINISTRATOR_SETTING = 'administrator_user_id';
const ASSISTANT_ADMINISTRATOR_SETTING = 'assistant_administrator_user_id';
function secret() {
  if (!process.env.SESSION_SECRET || process.env.SESSION_SECRET.length < 32) {
    const error = new Error('SESSION_SECRET must contain at least 32 characters');
    error.code = 'CONFIGURATION_ERROR';
    throw error;
  }
  return process.env.SESSION_SECRET;
}
function assertSessionConfig() { secret(); }
function b64(value) { return Buffer.from(value).toString('base64url'); }
function sign(value) { return crypto.createHmac('sha256', secret()).update(value).digest('base64url'); }
function cookieValue(user) {
  const payload = b64(JSON.stringify({ sub: user.id, exp: Math.floor(Date.now() / 1000) + DAY }));
  return `${payload}.${sign(payload)}`;
}
function parseCookies(req) {
  return Object.fromEntries(String(req.headers.cookie || '').split(';').map(x => x.trim()).filter(Boolean).map(x => {
    const i = x.indexOf('='); let value='';try{value=decodeURIComponent(x.slice(i + 1));}catch{}return [x.slice(0, i), value];
  }));
}
function setSession(res, user) {
  res.setHeader('Set-Cookie', `${COOKIE}=${encodeURIComponent(cookieValue(user))}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${DAY}`);
}
function clearSession(res) {
  res.setHeader('Set-Cookie', `${COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`);
}
async function currentUser(req) {
  const value = parseCookies(req)[COOKIE];
  if (!value) return null;
  const [payload, signature, extra] = value.split('.');
  if (!payload || !signature || extra) return null;
  const got = Buffer.from(signature), expected = Buffer.from(sign(payload));
  if (got.length !== expected.length || !crypto.timingSafeEqual(got, expected)) return null;
  let claims;
  try { claims = JSON.parse(Buffer.from(payload, 'base64url').toString()); } catch { return null; }
  if (!claims.sub || claims.exp < Date.now() / 1000) return null;
  const [rows] = await db().execute(
    `SELECT u.id,u.display_name,u.role,u.member_id,u.is_active,u.staff_id AS owner_staff_id,m.account_number,m.full_name,m.staff_id,m.is_active AS member_active
     FROM app_users u LEFT JOIN members m ON m.id=u.member_id WHERE u.id=? LIMIT 1`, [claims.sub]);
  const u = rows[0];
  if (!u || Number(u.is_active) !== 1 || (u.member_id != null && Number(u.member_active) !== 1)) return null;
  const principal = { id: u.id, name: u.full_name || u.display_name, role: u.role, member_id: u.member_id, account_number: u.account_number, staff_id: u.staff_id || u.owner_staff_id };
  principal.role = await currentRole(principal, db());
  return principal;
}
function parseJson(value) { if (typeof value !== 'string') return value; try { return JSON.parse(value); } catch { return value; } }
async function currentRole(user, executor = db()) {
  let assignments;
  try {
    const [rows] = await executor.execute('SELECT `role_type`,`app_user_id` FROM `leadership_assignments`');
    assignments = new Map(rows.map(row => [row.role_type, row.app_user_id]));
    if (assignments.get('administrator') === user.id) return user.id === 'owner' ? 'owner' : 'admin';
    if (assignments.get('assistant_administrator') === user.id) return 'assistant';
  } catch (error) {
    if (error.code !== 'ER_NO_SUCH_TABLE') throw error;
    const [rows] = await executor.execute('SELECT `setting_key`,`setting_value` FROM `app_settings` WHERE `setting_key` IN (?,?)', [ADMINISTRATOR_SETTING, ASSISTANT_ADMINISTRATOR_SETTING]);
    assignments = new Map(rows.map(row => [row.setting_key, parseJson(row.setting_value)]));
    if (assignments.get(ADMINISTRATOR_SETTING) === user.id) return user.id === 'owner' ? 'owner' : 'admin';
    if (assignments.get(ASSISTANT_ADMINISTRATOR_SETTING) === user.id) return 'assistant';
  }
  if (user.role === 'owner' || user.role === 'admin' || user.role === 'assistant') return 'member';
  return user.role;
}
function requireRole(user, roles) {
  if (!user) { const e = new Error('Sign in required'); e.status = 401; throw e; }
  if (!roles.includes(user.role)) { const e = new Error('Your role cannot perform this action'); e.status = 403; throw e; }
  return user;
}
function requireSettingsAccess(user) { return requireRole(user, SETTINGS_ROLES); }
function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const derived = crypto.scryptSync(password, salt, 64);
  return `scrypt$${salt.toString('base64url')}$${derived.toString('base64url')}`;
}
function verifyPassword(password, encoded) {
  const [scheme, salt, hash] = String(encoded || '').split('$');
  if (scheme !== 'scrypt' || !salt || !hash) return false;
  const expected = Buffer.from(hash, 'base64url');
  const actual = crypto.scryptSync(password, Buffer.from(salt, 'base64url'), expected.length);
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
}
module.exports = { db, setSession, clearSession, currentUser, currentRole, requireRole, requireSettingsAccess, SETTINGS_ROLES, hashPassword, verifyPassword, assertSessionConfig };
