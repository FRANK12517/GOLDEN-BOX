const crypto = require('node:crypto');
const { db } = require('./db');

const COOKIE = 'gb_session';
const DAY = 7 * 24 * 60 * 60;
const IDLE_TIMEOUT_MINUTES = Number.parseInt(process.env.SESSION_IDLE_TIMEOUT_MINUTES || '15', 10);
const IDLE_WARNING_MINUTES = Number.parseInt(process.env.SESSION_IDLE_WARNING_MINUTES || '13', 10);
if (!Number.isInteger(IDLE_TIMEOUT_MINUTES) || !Number.isInteger(IDLE_WARNING_MINUTES) || IDLE_WARNING_MINUTES < 1 || IDLE_TIMEOUT_MINUTES <= IDLE_WARNING_MINUTES || IDLE_TIMEOUT_MINUTES > 120) throw new Error('Set SESSION_IDLE_WARNING_MINUTES below SESSION_IDLE_TIMEOUT_MINUTES (1–120)');
const IDLE_TIMEOUT_SECONDS = IDLE_TIMEOUT_MINUTES * 60;
const SETTINGS_ROLES = Object.freeze(['owner', 'admin', 'assistant']);
const ADMINISTRATOR_SETTING = 'administrator_user_id';
const ASSISTANT_ADMINISTRATOR_SETTING = 'assistant_administrator_user_id';
let leadershipInitialization;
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
function cookieValue(user, sessionId) {
  const payload = b64(JSON.stringify({ sub: user.id, sid: sessionId, exp: Math.floor(Date.now() / 1000) + DAY }));
  return `${payload}.${sign(payload)}`;
}
function parseCookies(req) {
  return Object.fromEntries(String(req.headers.cookie || '').split(';').map(x => x.trim()).filter(Boolean).map(x => {
    const i = x.indexOf('='); let value='';try{value=decodeURIComponent(x.slice(i + 1));}catch{}return [x.slice(0, i), value];
  }));
}
function sessionClaims(req) {
  const value = parseCookies(req)[COOKIE];
  if (!value) return null;
  const [payload, signature, extra] = value.split('.');
  if (!payload || !signature || extra) return null;
  let got, expected;
  try { got = Buffer.from(signature); expected = Buffer.from(sign(payload)); } catch { return null; }
  if (got.length !== expected.length || !crypto.timingSafeEqual(got, expected)) return null;
  let claims;
  try { claims = JSON.parse(Buffer.from(payload, 'base64url').toString()); } catch { return null; }
  if (!claims.sub || !claims.sid || claims.exp < Date.now() / 1000) return null;
  return claims;
}
const sessionDigest = sessionId => crypto.createHash('sha256').update(String(sessionId)).digest('hex');
const sqlDate = value => new Date(value).toISOString().slice(0, 19).replace('T', ' ');
let sessionSchemaPromise;
function ensureSessionSchema(pool = db()) {
  if (!sessionSchemaPromise) sessionSchemaPromise = (async () => {
    await pool.execute("CREATE TABLE IF NOT EXISTS `app_sessions` (`session_hash` CHAR(64) NOT NULL,`user_id` VARCHAR(64) NOT NULL,`member_id` VARCHAR(64) NULL,`created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,`last_activity_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,`expires_at` TIMESTAMP NOT NULL,`revoked_at` TIMESTAMP NULL DEFAULT NULL,`logout_reason` VARCHAR(32) NULL,PRIMARY KEY (`session_hash`),KEY `idx_app_sessions_user_expiry` (`user_id`,`expires_at`),CONSTRAINT `fk_app_sessions_user` FOREIGN KEY (`user_id`) REFERENCES `app_users` (`id`) ON DELETE CASCADE,CONSTRAINT `fk_app_sessions_member` FOREIGN KEY (`member_id`) REFERENCES `members` (`id`) ON DELETE SET NULL) ENGINE=InnoDB");
    await pool.execute("CREATE TABLE IF NOT EXISTS `session_autosaves` (`user_id` VARCHAR(64) NOT NULL,`member_id` VARCHAR(64) NULL,`active_view` VARCHAR(80) NOT NULL,`draft_state` JSON NOT NULL,`save_reason` ENUM('idle_warning','idle_logout','manual') NOT NULL DEFAULT 'manual',`saved_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,`created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,PRIMARY KEY (`user_id`),KEY `idx_session_autosaves_saved_at` (`saved_at`),CONSTRAINT `fk_session_autosaves_user` FOREIGN KEY (`user_id`) REFERENCES `app_users` (`id`) ON DELETE CASCADE,CONSTRAINT `fk_session_autosaves_member` FOREIGN KEY (`member_id`) REFERENCES `members` (`id`) ON DELETE SET NULL) ENGINE=InnoDB");
  })().catch(error => { sessionSchemaPromise = null; throw error; });
  return sessionSchemaPromise;
}
async function setSession(res, user) {
  const sessionId = crypto.randomBytes(32).toString('base64url');
  const expiresAt = sqlDate(Date.now() + IDLE_TIMEOUT_SECONDS * 1000);
  await ensureSessionSchema();
  await db().execute('INSERT INTO `app_sessions` (`session_hash`,`user_id`,`member_id`,`expires_at`) VALUES (?,?,?,?)', [sessionDigest(sessionId), user.id, user.member_id || null, expiresAt]);
  res.setHeader('Set-Cookie', `${COOKIE}=${encodeURIComponent(cookieValue(user, sessionId))}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${DAY}`);
}
function clearSession(res) {
  res.setHeader('Set-Cookie', `${COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`);
}
async function currentUser(req) {
  const claims = sessionClaims(req);
  if (!claims) return null;
  const [rows] = await db().execute(
    'SELECT u.id,u.display_name,u.role,u.member_id,u.is_active,u.staff_id AS owner_staff_id,m.account_number,m.full_name,m.staff_id,m.is_active AS member_active ' +
    'FROM `app_sessions` AS s JOIN `app_users` AS u ON u.`id`=s.`user_id` LEFT JOIN `members` AS m ON m.`id`=u.`member_id` ' +
    'WHERE s.`session_hash`=? AND s.`user_id`=? AND s.`revoked_at` IS NULL AND s.`expires_at`>CURRENT_TIMESTAMP AND u.`is_active`=1 LIMIT 1', [sessionDigest(claims.sid), claims.sub]);
  const u = rows[0];
  if (!u || Number(u.is_active) !== 1 || (u.member_id != null && Number(u.member_active) !== 1)) return null;
  const principal = { id: u.id, name: u.full_name || u.display_name, role: u.role, member_id: u.member_id, account_number: u.account_number, staff_id: u.staff_id || u.owner_staff_id };
  principal.role = await currentRole(principal, db());
  return principal;
}
async function touchSessionActivity(req, user) {
  const claims = sessionClaims(req);
  if (!claims || claims.sub !== user.id) return false;
  const [result] = await db().execute("UPDATE `app_sessions` SET `last_activity_at`=CURRENT_TIMESTAMP,`expires_at`=LEAST(TIMESTAMPADD(SECOND,?,CURRENT_TIMESTAMP),TIMESTAMPADD(SECOND,?,`created_at`)) WHERE `session_hash`=? AND `user_id`=? AND `revoked_at` IS NULL AND `expires_at`>CURRENT_TIMESTAMP", [IDLE_TIMEOUT_SECONDS, DAY, sessionDigest(claims.sid), user.id]);
  return result.affectedRows === 1;
}
async function invalidateSession(req, reason = 'user_logout') {
  const claims = sessionClaims(req);
  if (!claims) return;
  await db().execute('UPDATE `app_sessions` SET `revoked_at`=CURRENT_TIMESTAMP,`logout_reason`=? WHERE `session_hash`=? AND `user_id`=? AND `revoked_at` IS NULL', [reason, sessionDigest(claims.sid), claims.sub]);
}
function parseJson(value) { if (typeof value !== 'string') return value; try { return JSON.parse(value); } catch { return value; } }
async function currentRole(user, executor = db()) {
  let assignments;
  try {
    const [rows] = await executor.execute("SELECT la.`role_type`,la.`app_user_id` FROM `leadership_assignments` AS la JOIN `app_users` AS u ON u.`id`=la.`app_user_id` AND u.`is_active`=1 LEFT JOIN `members` AS m ON m.`id`=u.`member_id` WHERE (u.`id`='owner' AND la.`role_type`='administrator') OR (u.`member_id` IS NOT NULL AND m.`is_active`=1)");
    assignments = new Map(rows.map(row => [row.role_type, row.app_user_id]));
  } catch (error) {
    if (error.code !== 'ER_NO_SUCH_TABLE') throw error;
    const [rows] = await executor.execute('SELECT `setting_key`,`setting_value` FROM `app_settings` WHERE `setting_key` IN (?,?)', [ADMINISTRATOR_SETTING, ASSISTANT_ADMINISTRATOR_SETTING]);
    assignments = new Map(rows.map(row => [row.setting_key, parseJson(row.setting_value)]));
    if (assignments.get(ADMINISTRATOR_SETTING) === user.id) return user.id === 'owner' ? 'owner' : 'admin';
    if (assignments.get(ASSISTANT_ADMINISTRATOR_SETTING) === user.id) return 'assistant';
  }
  if (assignments.get('administrator') === user.id) return user.id === 'owner' ? 'owner' : 'admin';
  if (assignments.get('assistant_administrator') === user.id) return 'assistant';
  // The system owner remains the administrator until a valid, active registered member is assigned.
  if (!assignments.get('administrator') && (user.id === 'owner' || user.role === 'owner')) return 'owner';
  if (user.role === 'owner' || user.role === 'admin' || user.role === 'assistant') return 'member';
  return user.role;
}
async function ensureLeadershipAssignments(pool = db()) {
  if (!leadershipInitialization) leadershipInitialization = (async () => {
    await pool.execute("CREATE TABLE IF NOT EXISTS `leadership_assignments` (`role_type` ENUM('administrator','assistant_administrator') NOT NULL, `app_user_id` VARCHAR(64) NULL, `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP, `updated_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP, PRIMARY KEY (`role_type`), UNIQUE KEY `uq_leadership_user` (`app_user_id`), CONSTRAINT `fk_leadership_user` FOREIGN KEY (`app_user_id`) REFERENCES `app_users` (`id`)) ENGINE=InnoDB");
    await pool.execute("INSERT IGNORE INTO `app_users` (`id`,`member_id`,`display_name`,`username`,`staff_id`,`password_hash`,`role`,`setup_required`,`is_active`) VALUES ('owner',NULL,'FRANK ABBAN','owner','867615',NULL,'owner',1,1)");
    const conn = await pool.getConnection();
    try {
      await conn.beginTransaction();
      const [existing] = await conn.execute('SELECT `role_type`,`app_user_id` FROM `leadership_assignments` FOR UPDATE');
      const current = new Map(existing.map(row => [row.role_type, row.app_user_id]));
      const [legacy] = await conn.execute('SELECT `setting_key`,`setting_value` FROM `app_settings` WHERE `setting_key` IN (?,?)', [ADMINISTRATOR_SETTING, ASSISTANT_ADMINISTRATOR_SETTING]);
      const legacyValues = new Map(legacy.map(row => [row.setting_key, parseJson(row.setting_value)]));
      const validHolder = async (candidate, role) => {
        if (!candidate) return null;
        const [rows] = await conn.execute("SELECT u.`id` FROM `app_users` AS u LEFT JOIN `members` AS m ON m.`id`=u.`member_id` WHERE u.`id`=? AND u.`is_active`=1 AND ((?='administrator' AND u.`id`='owner') OR (u.`member_id` IS NOT NULL AND m.`is_active`=1)) LIMIT 1", [candidate, role]);
        return rows[0]?.id || null;
      };
      const adminCandidate = current.has('administrator') ? current.get('administrator') : legacyValues.get(ADMINISTRATOR_SETTING);
      let adminId = await validHolder(adminCandidate, 'administrator');
      if (!adminId) adminId = await validHolder('owner', 'administrator');
      const assistantCandidate = current.has('assistant_administrator') ? current.get('assistant_administrator') : legacyValues.get(ASSISTANT_ADMINISTRATOR_SETTING);
      let assistantId = await validHolder(assistantCandidate, 'assistant_administrator');
      if (assistantId === adminId) assistantId = null;
      await conn.execute("INSERT IGNORE INTO `leadership_assignments` (`role_type`,`app_user_id`) VALUES ('administrator',?),('assistant_administrator',?)", [adminId, assistantId]);
      await conn.execute("UPDATE `leadership_assignments` SET `app_user_id`=? WHERE `role_type`='administrator'", [adminId]);
      await conn.execute("UPDATE `leadership_assignments` SET `app_user_id`=? WHERE `role_type`='assistant_administrator'", [assistantId]);
      await conn.execute("UPDATE `app_users` SET `role`=CASE WHEN `id`=? THEN CASE WHEN `id`='owner' THEN 'owner' ELSE 'admin' END WHEN `id`=? THEN 'assistant' WHEN `role` IN ('owner','admin','assistant') THEN 'member' ELSE `role` END WHERE `role` IN ('owner','admin','assistant') OR `id` IN (?,?)", [adminId, assistantId, adminId, assistantId]);
      await conn.execute("UPDATE `members` AS m LEFT JOIN `app_users` AS u ON u.`member_id`=m.`id` SET m.`role`=CASE WHEN u.`role` IN ('admin','assistant') THEN u.`role` ELSE 'member' END WHERE m.`role` IN ('admin','assistant') OR u.`role` IN ('admin','assistant')");
      await conn.commit();
    } catch (error) { await conn.rollback(); throw error; }
    finally { conn.release(); }
  })().catch(error => { leadershipInitialization = null; throw error; });
  return leadershipInitialization;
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
module.exports = { db, setSession, clearSession, currentUser, currentRole, ensureLeadershipAssignments, ensureSessionSchema, touchSessionActivity, invalidateSession, IDLE_TIMEOUT_MINUTES, IDLE_WARNING_MINUTES, IDLE_TIMEOUT_SECONDS, requireRole, requireSettingsAccess, SETTINGS_ROLES, hashPassword, verifyPassword, assertSessionConfig };
