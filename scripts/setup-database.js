require('dotenv').config();

const fs = require('fs');
const path = require('path');
const { Pool } = require('pg');

async function main() {
  if (!process.env.DATABASE_URL) {
    throw new Error('DATABASE_URL is required. Set it in .env before running db:setup.');
  }

  const schemaPath = path.join(__dirname, '../backend/database/schema.sql');
  const schema = fs.readFileSync(schemaPath, 'utf8');
  const pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    ssl: { rejectUnauthorized: true },
    max: 1,
    connectionTimeoutMillis: 15000
  });

  try {
    await pool.query(schema);
    console.log('PostgreSQL schema applied successfully.');

    // Idempotent, data-preserving migrations for databases created by older schemas.
    const migrationsDir = path.join(__dirname, '../backend/database/migrations');
    const migrations = fs.existsSync(migrationsDir)
      ? fs.readdirSync(migrationsDir).filter(name => name.endsWith('.sql')).sort()
      : [];
    for (const name of migrations) {
      await pool.query(fs.readFileSync(path.join(migrationsDir, name), 'utf8'));
      console.log(`Migration applied: ${name}`);
    }
  } finally {
    await pool.end();
  }
}

main().catch(error => {
  console.error('Database setup failed:', error.message);
  process.exitCode = 1;
});
