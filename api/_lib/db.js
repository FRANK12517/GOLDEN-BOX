const mysql = require('mysql2/promise');

function configuration() {
  if (process.env.DATABASE_URL) {
    const u = new URL(process.env.DATABASE_URL);
    return {
      host: u.hostname, port: Number(u.port || process.env.TIDB_PORT || 4000),
      user: decodeURIComponent(u.username), password: decodeURIComponent(u.password),
      database: (u.pathname || '/golden_box').slice(1) || 'golden_box'
    };
  }
  const required = ['TIDB_HOST', 'TIDB_USER', 'TIDB_PASSWORD'];
  for (const key of required) if (!process.env[key]) throw new Error(`Missing ${key}`);
  return {
    host: process.env.TIDB_HOST, port: Number(process.env.TIDB_PORT || 4000),
    user: process.env.TIDB_USER, password: process.env.TIDB_PASSWORD,
    database: process.env.TIDB_DATABASE || 'golden_box'
  };
}

let pool;
function db() {
  if (!pool) pool = mysql.createPool({
    ...configuration(), waitForConnections: true, connectionLimit: 5,
    maxIdle: 2, idleTimeout: 60000, queueLimit: 0, enableKeepAlive: true,
    ssl: { minVersion: 'TLSv1.2', rejectUnauthorized: true, ...(process.env.TIDB_CA ? { ca: process.env.TIDB_CA } : {}) },
    decimalNumbers: false, dateStrings: true, timezone: 'Z'
  });
  return pool;
}
module.exports = { db };
