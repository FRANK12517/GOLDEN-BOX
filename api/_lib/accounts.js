'use strict';

const crypto = require('node:crypto');

const ACCOUNT_PREFIX = '22011020';
const ACCOUNT_PATTERN = /^22011020\d{5}$/;
const ACCOUNT_ATTEMPTS = 128;
const ACCOUNT_LOCK_KEY = 'account_number_lock';
let schemaReady;

function hasTrivialSuffix(value) {
  const digits = [...value].map(Number);
  const ascending = digits.every((digit, index) => index === 0 || digit === digits[index - 1] + 1);
  const descending = digits.every((digit, index) => index === 0 || digit === digits[index - 1] - 1);
  return /^([0-9])\1{4}$/.test(value) || ascending || descending;
}

function generateAccountNumber(randomInt = crypto.randomInt) {
  for (let attempt = 0; attempt < ACCOUNT_ATTEMPTS; attempt++) {
    const digits = Array.from({ length: 5 }, () => String(randomInt(0, 10)));
    for (let i = digits.length - 1; i > 0; i--) {
      const j = randomInt(0, i + 1);
      [digits[i], digits[j]] = [digits[j], digits[i]];
    }
    const suffix = digits.join('');
    if (hasTrivialSuffix(suffix)) continue;
    return ACCOUNT_PREFIX + suffix;
  }
  throw Object.assign(new Error('Could not generate a mixed-up account number. Try again.'), { status: 503, code: 'ACCOUNT_NUMBER_GENERATION_FAILED' });
}

async function lockAccountAllocator(conn) {
  await conn.execute('INSERT IGNORE INTO `system_counters` (`counter_key`,`counter_value`) VALUES (?,0)', [ACCOUNT_LOCK_KEY]);
  await conn.execute('SELECT `counter_value` FROM `system_counters` WHERE `counter_key`=? FOR UPDATE', [ACCOUNT_LOCK_KEY]);
}

async function allocateUniqueAccountNumber(conn, reserved = new Set(), generate = generateAccountNumber) {
  for (let attempt = 0; attempt < ACCOUNT_ATTEMPTS; attempt++) {
    const account = generate();
    if (reserved.has(account)) continue;
    const [used] = await conn.execute('SELECT `id` FROM `members` WHERE `account_number`=? LIMIT 1', [account]);
    if (!used.length) {
      reserved.add(account);
      return account;
    }
  }
  throw Object.assign(new Error('Could not allocate a unique Golden Box account number after repeated collisions.'), { status: 409, code: 'ACCOUNT_NUMBER_COLLISION' });
}

async function hasUniqueAccountIndex(executor) {
  const [rows] = await executor.execute("SELECT `INDEX_NAME` FROM `information_schema`.`statistics` WHERE `TABLE_SCHEMA`=DATABASE() AND `TABLE_NAME`='members' AND `COLUMN_NAME`='account_number' AND `NON_UNIQUE`=0 LIMIT 1");
  return rows.length > 0;
}

async function hasAccountFormatCheck(executor) {
  const [rows] = await executor.execute("SELECT `CONSTRAINT_NAME` FROM `information_schema`.`table_constraints` WHERE `TABLE_SCHEMA`=DATABASE() AND `TABLE_NAME`='members' AND `CONSTRAINT_TYPE`='CHECK' AND `CONSTRAINT_NAME`='chk_members_account_format' LIMIT 1");
  return rows.length > 0;
}

async function migrateLegacyAccounts(pool) {
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    await lockAccountAllocator(conn);
    const [members] = await conn.execute('SELECT `id`,`account_number` FROM `members` ORDER BY `created_at`,`id` FOR UPDATE');
    const reserved = new Set();
    let updated = 0;
    for (const member of members) {
      const current = String(member.account_number || '').trim();
      if (ACCOUNT_PATTERN.test(current) && !hasTrivialSuffix(current.slice(-5)) && !reserved.has(current)) {
        reserved.add(current);
        continue;
      }
      const account = await allocateUniqueAccountNumber(conn, reserved);
      await conn.execute('UPDATE `members` SET `account_number`=? WHERE `id`=?', [account, member.id]);
      updated++;
    }
    await conn.commit();

    if (!await hasUniqueAccountIndex(pool)) {
      try { await pool.query('CREATE UNIQUE INDEX `uq_members_account_number` ON `members` (`account_number`)'); }
      catch (error) {
        if (!['ER_DUP_KEYNAME', 'ER_DUP_ENTRY', '1061', '1062'].includes(error.code)) throw error;
        if (!await hasUniqueAccountIndex(pool)) throw error;
      }
    }
    if (!await hasAccountFormatCheck(pool)) {
      try { await pool.query("ALTER TABLE `members` ADD CONSTRAINT `chk_members_account_format` CHECK (`account_number` REGEXP '^22011020[0-9]{5}$')"); }
      catch (error) { if (!await hasAccountFormatCheck(pool)) throw error; }
    }
    return { updated };
  } catch (error) {
    try { await conn.rollback(); } catch {}
    throw error;
  } finally { conn.release(); }
}

function ensureAccountNumberSchema(pool) {
  if (!schemaReady) schemaReady = migrateLegacyAccounts(pool).catch(error => { schemaReady = null; throw error; });
  return schemaReady;
}

module.exports = {
  ACCOUNT_PREFIX,
  ACCOUNT_PATTERN,
  ACCOUNT_LOCK_KEY,
  hasTrivialSuffix,
  generateAccountNumber,
  lockAccountAllocator,
  allocateUniqueAccountNumber,
  migrateLegacyAccounts,
  ensureAccountNumberSchema
};
