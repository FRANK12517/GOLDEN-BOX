const assert = require('node:assert/strict');
const test = require('node:test');

const hasDatabaseConfig = Boolean(process.env.DATABASE_URL || (process.env.TIDB_HOST && process.env.TIDB_USER && process.env.TIDB_PASSWORD));
const hasSessionConfig = Boolean(process.env.SESSION_SECRET && process.env.SESSION_SECRET.length >= 32);
const skipReason = !hasDatabaseConfig ? 'TiDB credentials are not configured' : !hasSessionConfig ? 'SESSION_SECRET (32+ characters) is not configured' : false;

test('GET /api/bootstrap executes its mysql2 snapshot queries', { skip: skipReason }, async t => {
  const { db, setSession } = require('../api/_lib/auth');
  const handler = require('../api/[...path]');
  const pool = db();
  t.after(async () => pool.end());

  const response = {
    statusCode: 200,
    headers: {},
    setHeader(name, value) { this.headers[name.toLowerCase()] = value; },
    end(value) { this.body = value; }
  };
  setSession(response, { id: 'owner' });
  const cookie = response.headers['set-cookie'].split(';', 1)[0];
  const request = { method: 'GET', url: '/api/bootstrap', headers: { cookie } };

  await handler(request, response);

  assert.equal(response.statusCode, 200, response.body);
  const payload = JSON.parse(response.body);
  assert.equal(payload.user.role, 'owner');
  assert.ok(payload.data);
  for (const key of ['members', 'contribs', 'loans', 'cfg', 'about', 'dev', 'archive', 'trash']) {
    assert.ok(Object.hasOwn(payload.data, key), `bootstrap response is missing ${key}`);
  }
});
