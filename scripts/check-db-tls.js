// Read-only connection check: no migrations, DDL, or application startup.
require('dotenv').config({ quiet: true });
const db = require('../src/db/pool.js');

async function main() {
  if (!process.env.DATABASE_URL && !process.env.SQL_HOST && !process.env.PGHOST) {
    throw Object.assign(new Error(), { code: 'DB_CONFIG_MISSING' });
  }
  const pool = db.getPool();
  let client;
  try {
    client = await pool.connect();
    const stream = client.connection.stream;
    if (!stream.encrypted || !stream.authorized) {
      throw Object.assign(new Error(), { code: 'DB_TLS_NOT_VERIFIED' });
    }
    await client.query('SELECT 1');
    console.log(JSON.stringify({
      success: true, encrypted: true, certificateVerified: true,
      protocol: stream.getProtocol(), cipher: stream.getCipher().name,
    }));
  } finally {
    if (client) client.release();
    await pool.end();
  }
}

main().catch(error => {
  // Do not log config/connection strings or credentials, including on failure.
  console.error(JSON.stringify({ success: false, code: error.code || 'DB_TLS_CHECK_FAILED' }));
  process.exitCode = 1;
});
