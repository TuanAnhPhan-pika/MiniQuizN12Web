const { Pool } = require('pg');
const fs = require('node:fs');
const path = require('node:path');
const tls = require('node:tls');

let pool = null;
let forceSqlHost = false;

function getSslConfig(host) {
  const normalizedHost = String(host).replace(/^\[|\]$/g, '').toLowerCase();
  if (['localhost', '127.0.0.1', '::1'].includes(normalizedHost) || normalizedHost.startsWith('/')) return false;
  const caPath = process.env.DATABASE_SSL_CA_FILE || path.join(__dirname, 'certs', 'supabase-root-2021.crt');
  const ca = fs.readFileSync(caPath, 'utf8');
  return { rejectUnauthorized: true, ca: [...tls.rootCertificates, ca] };
}

function getPoolConfig() {
  if (process.env.DATABASE_URL && !forceSqlHost) {
    let url;
    try {
      url = new URL(process.env.DATABASE_URL);
      if (!['postgres:', 'postgresql:'].includes(url.protocol)) throw new Error();
    } catch {
      throw new Error('DATABASE_URL phải là PostgreSQL URI hợp lệ.');
    }
    const host = url.searchParams.get('host') || url.hostname;
    // pg reparses SSL query parameters and would replace our verified CA config.
    for (const key of ['ssl', 'sslmode', 'sslcert', 'sslkey', 'sslrootcert', 'sslnegotiation', 'uselibpqcompat']) {
      url.searchParams.delete(key);
    }
    return {
      connectionString: url.toString(),
      ssl: getSslConfig(host),
      max: 20,
      idleTimeoutMillis: 30000,
      connectionTimeoutMillis: 10000,
    };
  }

  return getSqlHostConfig();
}

function getSqlHostConfig() {
  const host = process.env.SQL_HOST || process.env.PGHOST || '127.0.0.1';
  const isUnixSocket = host.startsWith('/');

  return {
    host: host,
    port: isUnixSocket ? undefined : Number(process.env.SQL_PORT || process.env.PGPORT || 5432),
    user: process.env.SQL_USER || process.env.PGUSER || 'postgres',
    password: process.env.SQL_PASSWORD || process.env.PGPASSWORD || '',
    database: process.env.SQL_DB_NAME || process.env.PGDATABASE || 'postgres',
    ssl: getSslConfig(host),
    max: 20,
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 10000,
  };
}

// Explicit compatibility hook for AI Studio startup recovery. Never retry writes
// or switch databases automatically after a query/transaction failure.
async function fallbackToSqlHost() {
  if (forceSqlHost || !process.env.SQL_HOST) return false;
  forceSqlHost = true;
  if (pool) {
    const oldPool = pool;
    pool = null;
    try { await oldPool.end(); } catch {}
  }
  return true;
}

function getPool() {
  if (!pool) {
    const config = getPoolConfig();
    pool = new Pool(config);

    pool.on('error', (err) => {
      console.error('Lỗi bất ngờ trên idle PostgreSQL client:', err.message);
    });
  }
  return pool;
}

async function query(text, params) {
  const p = getPool();
  const start = Date.now();
  try {
    const res = await p.query(text, params);
    return res;
  } catch (err) {
    console.error('Lỗi thực thi PostgreSQL query:', err.message, { text: text.slice(0, 100) });
    throw err;
  }
}

async function withTransaction(callback) {
  const p = getPool();
  const client = await p.connect();
  try {
    await client.query('BEGIN');
    const result = await callback(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch (rbErr) {
      console.error('Lỗi ROLLBACK PostgreSQL:', rbErr.message);
    }
    throw err;
  } finally {
    client.release();
  }
}

module.exports = {
  getPool,
  query,
  withTransaction,
  fallbackToSqlHost,
};
