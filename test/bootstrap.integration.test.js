const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const test = require('node:test');

const hasDatabaseConfig = Boolean(process.env.DATABASE_URL || (process.env.TIDB_HOST && process.env.TIDB_USER && process.env.TIDB_PASSWORD));
const hasSessionConfig = Boolean(process.env.SESSION_SECRET && process.env.SESSION_SECRET.length >= 32);
const skipReason = !hasDatabaseConfig ? 'TiDB credentials are not configured' : !hasSessionConfig ? 'SESSION_SECRET (32+ characters) is not configured' : false;

test('GET /api/bootstrap executes its mysql2 snapshot queries', { skip: skipReason }, async t => {
  const { db, setSession } = require('../api/_lib/auth');
  const handler = require('../api/[...path]');
  const pool = db();
  let ownerSessionHash;
  t.after(async () => { if(ownerSessionHash)await pool.execute('DELETE FROM `app_sessions` WHERE `session_hash`=?',[ownerSessionHash]).catch(()=>{}); await pool.end(); });

  const response = {
    statusCode: 200,
    headers: {},
    setHeader(name, value) { this.headers[name.toLowerCase()] = value; },
    end(value) { this.body = value; }
  };
  await setSession(response, { id: 'owner' });
  const cookie = response.headers['set-cookie'].split(';', 1)[0];
  const claims = JSON.parse(Buffer.from(decodeURIComponent(cookie.slice(cookie.indexOf('=')+1)).split('.')[0],'base64url').toString());
  ownerSessionHash=crypto.createHash('sha256').update(claims.sid).digest('hex');
  const request = { method: 'GET', url: '/api/bootstrap', headers: { cookie } };

  await handler(request, response);

  assert.equal(response.statusCode, 200, response.body);
  const payload = JSON.parse(response.body);
  assert.equal(payload.user.role, 'owner');
  assert.ok(payload.data);
  for (const key of ['members', 'contribs', 'loans', 'loanRequests', 'cfg', 'about', 'dev', 'archive', 'trash']) {
    assert.ok(Object.hasOwn(payload.data, key), `bootstrap response is missing ${key}`);
  }
  assert.equal(payload.data.about.ver, `Version ${require('../package.json').version.split('.')[0]}.0 (Web Edition)`);

  const healthResponse = {statusCode:200,headers:{},setHeader(name,value){this.headers[name.toLowerCase()]=value;},end(value){this.body=value;}};
  await handler({method:'GET',url:'/api/health'},healthResponse);
  assert.equal(healthResponse.statusCode,200,healthResponse.body);
  const health=JSON.parse(healthResponse.body);
  assert.equal(health.database,'golden_box');
  assert.equal(health.version,require('../package.json').version);
  assert.equal(health.app_version,`Version ${require('../package.json').version.split('.')[0]}.0 (Web Edition)`);
});
