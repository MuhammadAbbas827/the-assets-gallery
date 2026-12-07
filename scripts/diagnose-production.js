'use strict';

/**
 * READ-ONLY production diagnostic. Runs SELECT statements only.
 * It never writes, deletes, re-encrypts, or prints any secret or setting value.
 *
 * Usage (from the project root, with the environment you want to test):
 *   DATABASE_URL=... APP_ENCRYPTION_KEY=... node scripts/diagnose-production.js
 *
 * To find out whether an OLDER key (for example the one in your local .env)
 * can decrypt the rows that the current key cannot, list candidates here.
 * This variable is used by this diagnostic only; the application ignores it:
 *   DIAG_CANDIDATE_KEYS="first-old-key,second-old-key" node scripts/diagnose-production.js
 *
 * Output identifies candidate keys by position (#1, #2 ...) only.
 */

require('dotenv').config();
const { Pool } = require('pg');
const { deriveKey, decryptValue, parseStoredValue, SettingsCryptoError } = require('../backend/lib/settings-crypto');

const FLAG_COLUMNS = [
  ['users', 'email_verified'],
  ['newsletter_subscribers', 'active'],
  ['categories', 'active'],
  ['collections', 'active'],
  ['products', 'active'],
  ['products', 'featured'],
  ['products', 'best_seller'],
  ['products', 'new_arrival'],
  ['orders', 'email_sent'],
  ['coupons', 'active'],
  ['customer_addresses', 'is_default']
];

const line = (label, value) => console.log(`${label.padEnd(44)} ${value}`);

async function main() {
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required.');

  const local = /@(localhost|127\.0\.0\.1)(:|\/|$)/.test(process.env.DATABASE_URL);
  const pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    ssl: local ? undefined : { rejectUnauthorized: true },
    max: 1,
    connectionTimeoutMillis: 10000
  });

  try {
    console.log('\n== Environment (presence only) ==');
    for (const name of ['DATABASE_URL', 'JWT_SECRET', 'APP_ENCRYPTION_KEY', 'BLOB_READ_WRITE_TOKEN', 'PUBLIC_BASE_URL']) {
      line(name, process.env[name] ? 'set' : 'MISSING');
    }
    line('JWT_SECRET length >= 32', String(process.env.JWT_SECRET || '').length >= 32 ? 'yes' : 'NO');
    line('APP_ENCRYPTION_KEY length >= 32', String(process.env.APP_ENCRYPTION_KEY || '').length >= 32 ? 'yes' : 'NO');

    console.log('\n== Database connection ==');
    const now = await pool.query('SELECT NOW() AS now');
    line('Connected', `yes (server time ${now.rows[0].now.toISOString()})`);

    console.log('\n== Flag column types (code expects boolean) ==');
    let needsMigration = false;
    for (const [table, column] of FLAG_COLUMNS) {
      const result = await pool.query(
        `SELECT data_type FROM information_schema.columns
         WHERE table_schema = current_schema() AND table_name = $1 AND column_name = $2`,
        [table, column]
      );
      const type = result.rows[0]?.data_type || 'TABLE/COLUMN MISSING';
      if (type !== 'boolean') needsMigration = true;
      line(`${table}.${column}`, type + (type === 'boolean' ? '' : '   <-- needs migration 001'));
    }
    const identity = await pool.query(
      `SELECT is_identity FROM information_schema.columns
       WHERE table_schema = current_schema() AND table_name = 'products' AND column_name = 'id'`
    );
    const identityOk = identity.rows[0]?.is_identity === 'YES' ||
      (await pool.query(`SELECT pg_get_serial_sequence('products','id') AS s`)).rows[0]?.s;
    if (!identityOk) needsMigration = true;
    line('products.id auto-generated', identityOk ? 'yes' : 'NO   <-- needs migration 001');
    console.log(needsMigration
      ? '\n=> Apply backend/database/migrations/001_align_schema_with_code.sql (try it on a Neon branch first).'
      : '\n=> Schema flag columns match the application code.');

    console.log('\n== Accounts ==');
    const admins = await pool.query(`SELECT COUNT(*)::int AS n FROM users WHERE role = 'admin'`);
    line('Admin accounts', String(admins.rows[0].n));

    console.log('\n== Encrypted settings (names and status only) ==');
    const rows = (await pool.query('SELECT name, value_encrypted FROM app_settings ORDER BY name')).rows;
    if (!rows.length) line('app_settings rows', 'none (nothing to decrypt)');

    const currentKey = deriveKey(process.env.APP_ENCRYPTION_KEY);
    const candidates = String(process.env.DIAG_CANDIDATE_KEYS || '')
      .split(',').map(value => value.trim()).filter(Boolean)
      .map((value, index) => ({ label: `candidate #${index + 1}`, key: deriveKey(value) }))
      .filter(candidate => candidate.key);

    let unreadable = 0;
    for (const row of rows) {
      let status;
      try {
        parseStoredValue(row.value_encrypted);
        try {
          decryptValue(row.value_encrypted, currentKey);
          status = 'OK with current APP_ENCRYPTION_KEY';
        } catch (error) {
          if (!(error instanceof SettingsCryptoError)) throw error;
          unreadable += 1;
          const match = candidates.find(candidate => {
            try { decryptValue(row.value_encrypted, candidate.key); return true; } catch { return false; }
          });
          status = error.code === 'ENCRYPTION_KEY_MISSING'
            ? 'CANNOT TEST: APP_ENCRYPTION_KEY is missing/short'
            : match
              ? `UNREADABLE with current key, but DECRYPTS with ${match.label}  <-- that is the original key`
              : 'UNREADABLE with current key' + (candidates.length ? ' and with every candidate key' : ' (no candidate keys supplied)');
        }
      } catch (error) {
        unreadable += 1;
        status = `STORED VALUE MALFORMED (${error.code || error.name})`;
      }
      line(row.name, status);
    }

    if (unreadable) {
      console.log(
        `\n=> ${unreadable} setting(s) cannot be read with the current key.\n` +
        '   Do NOT save new credentials over them yet. Set APP_ENCRYPTION_KEY in Netlify to the key\n' +
        '   that was active when they were saved (check your local .env, password manager, old\n' +
        '   deploys), redeploy, and re-run this script. Nothing was modified by this diagnostic.'
      );
    } else if (rows.length) {
      console.log('\n=> Every stored setting decrypts with the current APP_ENCRYPTION_KEY.');
    }
  } finally {
    await pool.end();
  }
}

main().catch(error => {
  // Message only; never print connection strings or stack traces containing them.
  console.error('Diagnostic failed:', error.code || error.name, '-', error.message);
  process.exitCode = 1;
});
