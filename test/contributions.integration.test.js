const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const test = require('node:test');
const { generateAccountNumber } = require('../api/_lib/accounts');

const testDatabaseUrl = process.env.TIDB_TEST_DATABASE_URL;
const testSessionSecret = process.env.TEST_SESSION_SECRET;
const skipReason = !testDatabaseUrl ? 'TIDB_TEST_DATABASE_URL is not configured' : !testSessionSecret || testSessionSecret.length < 32 ? 'TEST_SESSION_SECRET (32+ characters) is not configured' : false;

test('contribution API persists cash, MTN and Telecel modes in TiDB', { skip: skipReason }, async t => {
  const priorUrl = process.env.DATABASE_URL;
  const priorSecret = process.env.SESSION_SECRET;
  process.env.DATABASE_URL = testDatabaseUrl;
  process.env.SESSION_SECRET = testSessionSecret;
  const { db, setSession } = require('../api/_lib/auth');
  const handler = require('../api/[...path]');
  const pool = db();
  let connection;
  let ownerSessionHash;
  let registeredMemberId;
  const memberId = crypto.randomUUID();
  const testId = crypto.randomUUID();
  const staffId = `it-${testId}`;
  const accountNumber = generateAccountNumber();
  const response = { headers: {}, setHeader(name, value) { this.headers[name.toLowerCase()] = value; }, end(body) { this.body = body; } };
  await setSession(response, { id: 'owner' });
  const cookie = response.headers['set-cookie'].split(';', 1)[0];
  const claims = JSON.parse(Buffer.from(decodeURIComponent(cookie.slice(cookie.indexOf('=') + 1)).split('.')[0], 'base64url').toString());
  ownerSessionHash = crypto.createHash('sha256').update(claims.sid).digest('hex');

  async function call(method, body, path = '/api/contributions') {
    const res = { statusCode: 200, setHeader(name, value) { this.headers ||= {}; this.headers[name.toLowerCase()] = value; }, end(value) { this.body = value; } };
    await handler({ method, url: path, headers: { cookie }, body }, res);
    return { status: res.statusCode, body: JSON.parse(res.body || '{}') };
  }

  try {
    const profile = await call('GET', undefined, '/api/profile');
    assert.equal(profile.status, 200, JSON.stringify(profile.body));
    assert.equal(profile.body.app_version, `Version ${require('../package.json').version.split('.')[0]}.0 (Web Edition)`);
    assert.equal(profile.body.developer_title, 'We provide reliable IT and financial solutions for groups and organisations. From systems and support to financial tools and strategy, we help organisations run efficiently, make better decisions, and build for long-term success.');
    const profileWrite = await call('PATCH', { developer_name: 'Edited by test' }, '/api/profile');
    assert.equal(profileWrite.status, 403, JSON.stringify(profileWrite.body));
    const registered = await call('POST', { name: `Account Allocation ${testId}`, staff_id: `new-${testId}`, phone: '0241234567', next_of_kin: 'Integration Contact', role: 'member' }, '/api/members');
    assert.equal(registered.status, 201, JSON.stringify(registered.body));
    assert.match(registered.body.account_number, /^22011020\d{5}$/);
    registeredMemberId = registered.body.id;
    connection = await pool.getConnection();
    await connection.execute('INSERT INTO members(id,account_number,full_name,normalized_name,staff_id,phone,next_of_kin,role) VALUES(?,?,?,?,?,?,?,?)', [memberId, accountNumber, `Contribution IT ${testId}`, `contribution it ${testId}`, staffId, '0241234567', 'IT Contact', 'member']);
    assert.equal((await call('GET', undefined, '/api/members/by-account/not-an-account')).status, 400);
    const missingAccount = await call('GET', undefined, '/api/members/by-account/2201102099999');
    assert.equal(missingAccount.status, 404);
    const lookup = await call('GET', undefined, `/api/members/by-account/${accountNumber}`);
    assert.equal(lookup.status, 200, JSON.stringify(lookup.body));
    assert.deepEqual([lookup.body.member.id, lookup.body.member.account_number, lookup.body.member.staff_id], [memberId, accountNumber, staffId]);
    const created = [];
    for (const input of [
      { amount: '10.00', date: '2026-01-05', contribution_mode: 'CASH', momo_network: 'MTN', momo_phone: '0241234567', momo_transaction_id: 'must-be-cleared' },
      { amount: '11.00', date: '2026-01-06', contribution_mode: 'MOBILE_MONEY', momo_network: 'MTN', momo_phone: '024 123 4567', momo_transaction_id: `MTN-${testId}` },
      { amount: '12.00', date: '2026-01-07', contribution_mode: 'MOBILE_MONEY', momo_network: 'TELECEL', momo_phone: '+233241234567', momo_transaction_id: `TEL-${testId}` }
    ]) {
      const result = await call('POST', { ...input, member_id: memberId });
      assert.equal(result.status, 201, JSON.stringify(result.body));
      created.push(result.body.id);
    }
    const mismatch = await call('POST', { member_id: memberId, account_number: '2201102099999', amount: '15.00', date: '2026-01-08', contribution_mode: 'CASH' });
    assert.equal(mismatch.status, 400);
    const [rows] = await connection.execute('SELECT contribution_mode,momo_network,momo_phone,momo_transaction_id FROM contributions WHERE id IN (?,?,?) ORDER BY contribution_date', created);
    assert.deepEqual(rows.map(row => [row.contribution_mode, row.momo_network, row.momo_phone, row.momo_transaction_id]), [
      ['CASH', null, null, null],
      ['MOBILE_MONEY', 'MTN', '0241234567', `MTN-${testId}`],
      ['MOBILE_MONEY', 'TELECEL', '+233241234567', `TEL-${testId}`]
    ]);
    const bootstrap = await call('GET', undefined, '/api/bootstrap');
    assert.equal(bootstrap.status, 200, JSON.stringify(bootstrap.body));
    assert.deepEqual(bootstrap.body.data.contribs.filter(item => created.includes(item.id)).map(item => item.mode), ['CASH', 'MOBILE_MONEY', 'MOBILE_MONEY']);
    const bypass = await call('PATCH', { amount: '13.00', contribution_mode: 'CASH' }, `/api/contributions/${created[1]}`);
    assert.equal(bypass.status, 403, JSON.stringify(bypass.body));
    const deniedRole = await call('POST', { actor_role: 'admin', error_description: 'wrong amount', correction_type: 'AMOUNT', correction_note: 'test', amount: '13.00' }, `/api/contributions/${created[1]}/corrections`);
    assert.equal(deniedRole.status, 403, JSON.stringify(deniedRole.body));
    const corrected = await call('POST', { actor_role: 'owner', member_id: memberId, amount: '13.00', date: '2026-01-06', note: 'Corrected in integration test', contribution_mode: 'CASH', error_description: 'Recorded amount and mode were wrong', correction_type: 'PAYMENT_DETAILS', correction_note: 'Verified against payment receipt' }, `/api/contributions/${created[1]}/corrections`);
    assert.equal(corrected.status, 200, JSON.stringify(corrected.body));
    const deleted = await call('DELETE', undefined, `/api/contributions/${created[0]}`);
    assert.equal(deleted.status, 403, JSON.stringify(deleted.body));
    assert.equal(deleted.body.error, 'Contribution records cannot be deleted; use Make corrections instead.');
    const [updated] = await connection.execute('SELECT amount,contribution_mode,momo_network,momo_phone,momo_transaction_id,last_corrected_by_role FROM contributions WHERE id=?', [created[1]]);
    assert.deepEqual([updated[0].amount, updated[0].contribution_mode, updated[0].momo_network, updated[0].momo_phone, updated[0].momo_transaction_id, updated[0].last_corrected_by_role], ['13.00', 'CASH', null, null, null, 'owner']);
    const [audit] = await connection.execute('SELECT error_description,correction_type,correction_note,actor_role,actor_id FROM contribution_corrections WHERE contribution_id=?', [created[1]]);
    assert.equal(audit.length, 1);
    assert.deepEqual([audit[0].error_description, audit[0].correction_type, audit[0].correction_note, audit[0].actor_role, audit[0].actor_id], ['Recorded amount and mode were wrong', 'PAYMENT_DETAILS', 'Verified against payment receipt', 'owner', 'owner']);
    const listed = await call('GET');
    assert.equal(listed.status, 200);
    assert.equal(listed.body.items.filter(item => created.includes(item.id)).length, 3);
    const refreshedLookup = await call('GET', undefined, `/api/members/by-account/${accountNumber}`);
    assert.equal(refreshedLookup.status, 200, JSON.stringify(refreshedLookup.body));
    assert.equal(refreshedLookup.body.contributions.length, 3);
    assert.equal(refreshedLookup.body.transaction_history.filter(item => item.type === 'contribution').length, 3);
  } finally {
    if(ownerSessionHash)await pool.execute('DELETE FROM `app_sessions` WHERE `session_hash`=?',[ownerSessionHash]).catch(()=>{});
    if (connection) {
      await connection.execute('DELETE FROM contribution_corrections WHERE contribution_id IN (SELECT id FROM contributions WHERE member_id=?)', [memberId]).catch(() => {});
      await connection.execute('DELETE FROM contribution_record_guards WHERE contribution_id IN (SELECT id FROM contributions WHERE member_id=?)', [memberId]).catch(() => {});
      await connection.execute('DELETE FROM contributions WHERE member_id=?', [memberId]).catch(() => {});
      await connection.execute('DELETE FROM members WHERE id=?', [memberId]).catch(() => {});
      if (registeredMemberId) {
        await connection.execute('DELETE FROM `app_users` WHERE `member_id`=?', [registeredMemberId]).catch(() => {});
        await connection.execute('DELETE FROM `members` WHERE `id`=?', [registeredMemberId]).catch(() => {});
      }
      connection.release();
    }
    await pool.end();
    if (priorUrl === undefined) delete process.env.DATABASE_URL; else process.env.DATABASE_URL = priorUrl;
    if (priorSecret === undefined) delete process.env.SESSION_SECRET; else process.env.SESSION_SECRET = priorSecret;
  }
});
