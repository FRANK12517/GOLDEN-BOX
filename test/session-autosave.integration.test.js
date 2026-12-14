const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const test = require('node:test');
const { generateAccountNumber } = require('../api/_lib/accounts');

const databaseUrl = process.env.TIDB_TEST_DATABASE_URL;
const sessionSecret = process.env.TEST_SESSION_SECRET;
const skipReason = !databaseUrl ? 'TIDB_TEST_DATABASE_URL is not configured' : !sessionSecret || sessionSecret.length < 32 ? 'TEST_SESSION_SECRET (32+ characters) is not configured' : false;

test('autosave is private per user and idle logout revokes its server session', { skip: skipReason }, async t => {
  const previousUrl = process.env.DATABASE_URL, previousSecret = process.env.SESSION_SECRET;
  process.env.DATABASE_URL = databaseUrl;
  process.env.SESSION_SECRET = sessionSecret;
  const { db, setSession } = require('../api/_lib/auth');
  const handler = require('../api/[...path]');
  const pool = db();
  const conn = await pool.getConnection();
  const token = crypto.randomUUID();
  const people = [0, 1].map(index => {
    const id = crypto.randomUUID();
    return { id, memberId: crypto.randomUUID(), account: generateAccountNumber(), staff: `auto-${token}-${index}`, name: `Autosave ${token} ${index}` };
  });
  const output = () => ({ statusCode: 200, headers: {}, setHeader(name, value) { this.headers[name.toLowerCase()] = value; }, end(value) { this.body = value; } });
  const cookies = [];
  async function call(index, method, path, body) {
    const res = output();
    await handler({ method, url: `/api/${path}`, headers: { cookie: cookies[index] }, body }, res);
    return { status: res.statusCode, body: JSON.parse(res.body || '{}') };
  }
  t.after(async () => {
    try {
      for (const person of people) {
        await conn.execute('DELETE FROM `session_autosaves` WHERE `user_id`=?', [person.id]);
        await conn.execute('DELETE FROM `app_sessions` WHERE `user_id`=?', [person.id]);
        await conn.execute('DELETE FROM `app_users` WHERE `id`=?', [person.id]);
        await conn.execute('DELETE FROM `members` WHERE `id`=?', [person.memberId]);
      }
    } finally {
      conn.release();
      await pool.end();
      if (previousUrl === undefined) delete process.env.DATABASE_URL; else process.env.DATABASE_URL = previousUrl;
      if (previousSecret === undefined) delete process.env.SESSION_SECRET; else process.env.SESSION_SECRET = previousSecret;
    }
  });

  for (let i = 0; i < people.length; i++) {
    const p = people[i];
    await conn.execute('INSERT INTO `members` (`id`,`account_number`,`full_name`,`normalized_name`,`staff_id`,`phone`,`next_of_kin`,`role`) VALUES (?,?,?,?,?,?,?,\'member\')', [p.memberId, p.account, p.name, p.name.toLowerCase(), p.staff, '0240000000', 'Test Contact']);
    await conn.execute('INSERT INTO `app_users` (`id`,`member_id`,`display_name`,`username`,`staff_id`,`role`,`setup_required`,`is_active`) VALUES (?,?,?,?,?,\'member\',0,1)', [p.id, p.memberId, p.name, p.staff.toLowerCase(), p.staff]);
    const session = output();
    await setSession(session, { id: p.id, member_id: p.memberId });
    cookies[i] = session.headers['set-cookie'].split(';', 1)[0];
  }

  const saved = await call(0, 'POST', 'session/autosave', { active_view: 'contributions', reason: 'idle_warning', draft_state: { fields: [{ key: 'amount', value: '23.50' }], scrollY: 40 } });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  const unauthenticated = output();
  await handler({ method: 'GET', url: '/api/session/autosave', headers: {} }, unauthenticated);
  assert.equal(unauthenticated.statusCode, 401);
  const oversized = await call(0, 'POST', 'session/autosave', { active_view: 'contributions', draft_state: { fields: Array.from({ length: 9 }, (_, i) => ({ key: `f${i}`, value: 'x'.repeat(8000) })) } });
  assert.equal(oversized.status, 413);
  assert.equal((await call(0, 'GET', 'session/autosave')).body.draft.active_view, 'contributions');
  assert.equal((await call(1, 'GET', 'session/autosave')).body.draft, null, 'a different user must not see the draft');
  assert.equal((await call(0, 'POST', 'session/activity', {})).status, 200);
  assert.equal((await call(1, 'POST', 'session/autosave', { active_view: 'home', draft_state: { fields: [{ key: 'name', value: 'private' }] } })).status, 200);

  const logout = await call(0, 'POST', 'auth/logout', { reason: 'idle_timeout' });
  assert.equal(logout.status, 200);
  assert.equal(logout.body.reason, 'idle_timeout');
  assert.equal((await call(0, 'GET', 'auth/me')).status, 401);
  const [[sessionRow]] = await conn.execute('SELECT `revoked_at`,`logout_reason` FROM `app_sessions` WHERE `user_id`=? ORDER BY `created_at` DESC LIMIT 1', [people[0].id]);
  assert.ok(sessionRow.revoked_at);
  assert.equal(sessionRow.logout_reason, 'idle_timeout');
  assert.equal((await call(1, 'GET', 'session/autosave')).body.draft.active_view, 'home', 'the other user draft remains isolated');
});
