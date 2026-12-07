'use strict';
/**
 * Rate limiter that is shared across serverless instances by keeping counters in the existing
 * PostgreSQL database (table `rate_limits`, no new service needed).
 *
 * - Fixed window, one atomic upsert per check, so concurrent instances cannot undercount.
 * - Keys are SHA-256 hashed before storage: no raw IP addresses or emails are written.
 * - If the database is unreachable (or the migration has not been applied yet) it falls back to a
 *   per-instance in-memory window instead of failing open, and logs the reason once.
 */
const crypto = require('crypto');

const UPSERT_SQL =
  'INSERT INTO rate_limits (key, window_start, count) VALUES ($1, $2, 1) ' +
  'ON CONFLICT (key) DO UPDATE SET ' +
  'window_start = CASE WHEN rate_limits.window_start <= $3 THEN $2 ELSE rate_limits.window_start END, ' +
  'count = CASE WHEN rate_limits.window_start <= $3 THEN 1 ELSE rate_limits.count + 1 END ' +
  'RETURNING count';

function createRateLimiter({ query, now = () => Date.now(), logger = console, random = Math.random }) {
  const memory = new Map();
  let warned = false;

  function memoryLimited(key, max, windowMs) {
    const current = now();
    const attempts = (memory.get(key) || []).filter(time => time > current - windowMs);
    if (attempts.length >= max) { memory.set(key, attempts); return true; }
    attempts.push(current);
    memory.set(key, attempts);
    if (memory.size > 2000) {
      for (const [k, values] of memory) if (!values.some(time => time > current - windowMs)) memory.delete(k);
    }
    return false;
  }

  async function isLimited(key, max, windowMs) {
    const hashed = crypto.createHash('sha256').update(String(key)).digest('hex');
    const current = now();
    try {
      const result = await query(UPSERT_SQL, [hashed, current, current - windowMs]);
      if (random() < 0.01) {
        // Opportunistic housekeeping; failure here is irrelevant to the caller.
        query('DELETE FROM rate_limits WHERE window_start < $1', [current - 24 * 60 * 60 * 1000]).catch(() => {});
      }
      return Number(result.rows[0].count) > max;
    } catch (error) {
      if (!warned) { warned = true; logger.warn('Shared rate limiter unavailable, using per-instance fallback:', error.message); }
      return memoryLimited(key, max, windowMs);
    }
  }

  return { isLimited };
}

module.exports = { createRateLimiter, UPSERT_SQL };
