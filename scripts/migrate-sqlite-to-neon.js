
require("dotenv").config();

const path = require("path");
const { DatabaseSync } = require("node:sqlite");
const { Pool } = require("pg");

const sqlitePath = path.join(
  __dirname,
  "../backend/database/assets-gallery.db"
);

const tables = [
  "users",
  "categories",
  "collections",
  "products",
  "coupons",
  "product_collections",
  "product_images",
  "orders",
  "order_items",
  "product_reviews",
  "cart_items",
  "wishlist_items",
  "coupon_redemptions",
  "newsletter_subscribers",
  "contact_messages",
  "app_settings",
  "account_action_tokens",
  "customer_addresses",
  "inventory_adjustments"
];

const identityTables = [
  "users",
  "newsletter_subscribers",
  "contact_messages",
  "categories",
  "collections",
  "products",
  "product_images",
  "coupons",
  "product_reviews",
  "order_items",
  "coupon_redemptions",
  "customer_addresses",
  "inventory_adjustments"
];

async function migrate() {
  if (!process.env.DATABASE_URL) {
    throw new Error("DATABASE_URL is missing from .env");
  }

  const sqlite = new DatabaseSync(sqlitePath);
  const pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    ssl: { rejectUnauthorized: false }
  });

  let client;
  let transactionStarted = false;

  try {
    client = await pool.connect();

    // Confirm Neon is empty before importing anything.
    for (const table of tables) {
      const result = await client.query(
        `SELECT COUNT(*)::int AS total FROM "${table}"`
      );

      if (result.rows[0].total !== 0) {
        throw new Error(
          `Neon table "${table}" is not empty. Migration stopped safely.`
        );
      }
    }

    await client.query("BEGIN");
    transactionStarted = true;

    let totalRecords = 0;

    for (const table of tables) {
      const rows = sqlite
        .prepare(`SELECT * FROM "${table}"`)
        .all();

      if (rows.length === 0) {
        console.log(`${table}: 0 records (skipped)`);
        continue;
      }

      const columns = Object.keys(rows[0]);

      const columnSQL = columns
        .map(column => `"${column}"`)
        .join(", ");

      const placeholders = columns
        .map((_, index) => `$${index + 1}`)
        .join(", ");

      const insertSQL = `
        INSERT INTO "${table}" (${columnSQL})
        VALUES (${placeholders})
      `;

      for (const row of rows) {
        const values = columns.map(column => row[column]);
        await client.query(insertSQL, values);
      }

      totalRecords += rows.length;
      console.log(`${table}: ${rows.length} records copied`);
    }

    // Synchronize PostgreSQL identity sequences with imported IDs.
    for (const table of identityTables) {
      await client.query(
        `SELECT setval(
          pg_get_serial_sequence($1, 'id'),
          COALESCE(MAX(id), 1),
          MAX(id) IS NOT NULL
        )
        FROM "${table}"`,
        [table]
      );
    }

    await client.query("COMMIT");
    transactionStarted = false;

    console.log("\nMigration completed successfully.");
    console.log(`Total records copied: ${totalRecords}`);
  } catch (error) {
    if (client && transactionStarted) {
      await client.query("ROLLBACK");
    }

    console.error("\nMigration failed:", error.message);
    console.error("Any changes from this migration were rolled back.");
    process.exitCode = 1;
  } finally {
    sqlite.close();

    if (client) client.release();
    await pool.end();
  }
}

migrate();
