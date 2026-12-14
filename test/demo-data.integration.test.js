const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const test = require('node:test');
const { generateAccountNumber } = require('../api/_lib/accounts');

const databaseUrl = process.env.TIDB_TEST_DATABASE_URL;
const sessionSecret = process.env.TEST_SESSION_SECRET;
const skipReason = !databaseUrl ? 'TIDB_TEST_DATABASE_URL is not configured' : !sessionSecret || sessionSecret.length < 32 ? 'TEST_SESSION_SECRET (32+ characters) is not configured' : false;

test('demo routes require the System Owner, load idempotently and reset only tagged sample rows', { skip: skipReason }, async t => {
  const previousUrl = process.env.DATABASE_URL, previousSecret = process.env.SESSION_SECRET;
  process.env.DATABASE_URL = databaseUrl;
  process.env.SESSION_SECRET = sessionSecret;
  const { db, setSession } = require('../api/_lib/auth');
  const handler = require('../api/[...path]');
  const pool = db(), conn = await pool.getConnection(), token = crypto.randomUUID();
  const memberId = crypto.randomUUID(), userId = crypto.randomUUID(), contributionId = crypto.randomUUID();
  const account = generateAccountNumber(), staff = `demo-test-${token}`;
  const name = `Demo isolation ${token}`;
  const output = () => ({ statusCode: 200, headers: {}, setHeader(key, value) { this.headers[key.toLowerCase()] = value; }, end(body) { this.body = body; } });
  const ownerResponse = output(), memberResponse = output();
  let ownerCookie = '', memberCookie = '', ownerSessionHash = '', memberSessionHash = '', loadedDemo = false;
  async function call(cookie, method, path, body) {
    const response = output();
    await handler({ method, url: `/api/${path}`, headers: cookie ? { cookie } : {}, body }, response);
    return { status: response.statusCode, body: JSON.parse(response.body || '{}') };
  }
  t.after(async () => {
    try {
      if (loadedDemo && ownerCookie) await call(ownerCookie, 'POST', 'demo/reset').catch(() => {});
      await conn.execute('DELETE FROM `contribution_record_guards` WHERE `contribution_id`=?', [contributionId]).catch(() => {});
      await conn.execute('DELETE FROM `contributions` WHERE `id`=?', [contributionId]).catch(() => {});
      if(ownerSessionHash&&memberSessionHash)await conn.execute('DELETE FROM `app_sessions` WHERE `session_hash` IN (?,?)', [ownerSessionHash,memberSessionHash]).catch(() => {});
      await conn.execute('DELETE FROM `app_users` WHERE `id`=?', [userId]).catch(() => {});
      await conn.execute('DELETE FROM `members` WHERE `id`=?', [memberId]).catch(() => {});
    } finally {
      conn.release();
      await pool.end();
      if (previousUrl === undefined) delete process.env.DATABASE_URL; else process.env.DATABASE_URL = previousUrl;
      if (previousSecret === undefined) delete process.env.SESSION_SECRET; else process.env.SESSION_SECRET = previousSecret;
    }
  });

  await conn.execute('INSERT INTO `members` (`id`,`account_number`,`full_name`,`normalized_name`,`staff_id`,`phone`,`next_of_kin`,`role`) VALUES (?,?,?,?,?,?,?,\'member\')', [memberId, account, name, name.toLowerCase(), staff, '0240000000', 'Test Contact']);
  await conn.execute('INSERT INTO `app_users` (`id`,`member_id`,`display_name`,`username`,`staff_id`,`role`,`setup_required`,`is_active`) VALUES (?,?,?,?,?,\'member\',0,1)', [userId, memberId, name, staff.toLowerCase(), staff]);
  await conn.execute('INSERT INTO `contributions` (`id`,`member_id`,`amount`,`contribution_date`,`note`,`is_demo`,`created_by_user_id`) VALUES (?,?,?,CURRENT_DATE,?,0,\'owner\')', [contributionId, memberId, '19.25', 'non-sample test record']);
  await conn.execute('INSERT IGNORE INTO `contribution_record_guards` (`contribution_id`) VALUES (?)', [contributionId]);
  await setSession(ownerResponse, { id: 'owner', member_id: null });
  await setSession(memberResponse, { id: userId, member_id: memberId });
  ownerCookie = ownerResponse.headers['set-cookie'].split(';', 1)[0];
  memberCookie = memberResponse.headers['set-cookie'].split(';', 1)[0];
  const sessionDigest = cookie => crypto.createHash('sha256').update(JSON.parse(Buffer.from(decodeURIComponent(cookie.slice(cookie.indexOf('=')+1)).split('.')[0],'base64url').toString()).sid).digest('hex');
  ownerSessionHash = sessionDigest(ownerCookie); memberSessionHash = sessionDigest(memberCookie);

  assert.equal((await call('', 'POST', 'demo/load', {})).status, 401);
  assert.equal((await call('', 'POST', 'demo/reset', {})).status, 401);
  assert.equal((await call(memberCookie, 'POST', 'demo/load', {})).status, 403);
  assert.equal((await call(memberCookie, 'POST', 'demo/reset', {})).status, 403);
  const first = await call(ownerCookie, 'POST', 'demo/load', {});
  assert.equal(first.status, 200, JSON.stringify(first.body));
  loadedDemo = true;
  const [[countBefore]] = await conn.execute('SELECT COUNT(*) AS `n` FROM `demo_data_records` WHERE `batch_key`=?', ['golden-box-demo-v1']);
  assert.ok(Number(countBefore.n) > 0);
  const second = await call(ownerCookie, 'POST', 'demo/load', {});
  assert.equal(second.status, 200, JSON.stringify(second.body));
  assert.equal(Object.values(second.body.loaded).reduce((sum, value) => sum + Number(value), 0), 0, 'a repeat load must not insert duplicate sample records');
  const reset = await call(ownerCookie, 'POST', 'demo/reset', {});
  assert.equal(reset.status, 200, JSON.stringify(reset.body));
  loadedDemo = false;
  const [[countAfter]] = await conn.execute('SELECT COUNT(*) AS `n` FROM `demo_data_records` WHERE `batch_key`=?', ['golden-box-demo-v1']);
  assert.equal(Number(countAfter.n), 0);
  const [[realRecord]] = await conn.execute('SELECT `amount`,`is_demo` FROM `contributions` WHERE `id`=?', [contributionId]);
  assert.deepEqual([String(realRecord.amount), Number(realRecord.is_demo)], ['19.25', 0]);
});
