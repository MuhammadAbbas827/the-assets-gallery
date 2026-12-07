const { Pool } = require("pg");

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  // Without this, pg silently tries localhost:5432 and fails with a confusing ECONNREFUSED.
  console.error(
    "DATABASE_URL is not set. Add the Neon connection string to the hosting environment variables."
  );
}

const isLocalDatabase = /@(localhost|127\.0\.0\.1|\[::1\])(:|\/|$)/.test(connectionString || "");
const isServerless = Boolean(
  process.env.AWS_LAMBDA_FUNCTION_NAME || process.env.NETLIFY === "true" || process.env.VERCEL
);

const pool = new Pool({
  connectionString,
  // Neon requires TLS and presents a publicly trusted certificate, so verify it.
  // Only a local development database may run without TLS.
  ssl: isLocalDatabase ? undefined : { rejectUnauthorized: true },
  // Each serverless instance handles one request at a time; keep the pool small
  // so many concurrent instances do not exhaust Neon's connection limit.
  max: isServerless ? 3 : 10,
  idleTimeoutMillis: 30000,
  // Stay under Netlify's default 10-second function limit.
  connectionTimeoutMillis: 8000
});

pool.on("error", (error) => {
  // Log only the error code/message, never the connection string.
  console.error("Unexpected PostgreSQL pool error:", error.code || error.name, error.message);
});

module.exports = pool;
