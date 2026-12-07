'use strict';
/**
 * A tiny MODEL of the PostgreSQL behaviour the coupon fix relies on. It is NOT PostgreSQL and does not execute
 * real SQL: it recognises the exact statements in backend/lib/coupons.js and applies READ COMMITTED semantics:
 *   - a statement sees only rows committed before it started (plus the transaction's own uncommitted rows)
 *   - SELECT ... FOR UPDATE takes a row lock that other transactions queue on until COMMIT/ROLLBACK
 * It exists to test the control flow under concurrency. The real SQL must still be tested on a Neon branch.
 */
class FakePostgres {
  constructor({ coupons }) {
    this.coupons = coupons;               // array of coupon rows
    this.redemptions = [];                // committed rows
    this.locks = new Map();               // coupon id -> { holder, queue: [] }
    this.log = [];
  }
  async connect() { return new FakeClient(this); }
  query(sql, params) { return new FakeClient(this).query(sql, params); }   // pool-style single statement (autocommit)
}
class FakeClient {
  constructor(db) { this.db = db; this.pending = []; this.held = new Set(); this.inTx = false; }
  async acquire(couponId) {
    const db = this.db; let lock = db.locks.get(couponId);
    if (!lock) { lock = { holder: null, queue: [] }; db.locks.set(couponId, lock); }
    if (lock.holder === this || lock.holder === null) { lock.holder = this; this.held.add(couponId); return; }
    await new Promise(resolve => lock.queue.push(resolve));         // wait for the holder to finish
    lock.holder = this; this.held.add(couponId);
  }
  release() {
    for (const id of this.held) { const lock = this.db.locks.get(id); lock.holder = null; const next = lock.queue.shift(); if (next) next(); }
    this.held.clear();
  }
  visible() { return this.db.redemptions.concat(this.pending); }   // READ COMMITTED: committed rows + own uncommitted
  async query(sql, params = []) {
    await new Promise(r => setImmediate(r));                         // yield so concurrent transactions interleave
    const q = String(sql).replace(/\s+/g, ' ').trim();
    if (q === 'BEGIN') { this.inTx = true; return { rows: [], rowCount: 0 }; }
    if (q === 'COMMIT') { this.db.redemptions.push(...this.pending); this.pending = []; this.inTx = false; this.release(); return { rows: [], rowCount: 0 }; }
    if (q === 'ROLLBACK') { this.pending = []; this.inTx = false; this.release(); return { rows: [], rowCount: 0 }; }
    if (q.startsWith('SELECT * FROM coupons WHERE UPPER(code) = $1 AND active = TRUE')) {
      const row = this.db.coupons.find(c => c.code.toUpperCase() === params[0] && c.active);
      if (row && q.endsWith('FOR UPDATE')) await this.acquire(row.id);
      return { rows: row ? [{ ...row }] : [], rowCount: row ? 1 : 0 };
    }
    if (q.startsWith('SELECT COUNT(*) AS count FROM coupon_redemptions WHERE coupon_id = $1') && !q.includes('LOWER(email)')) {
      return { rows: [{ count: String(this.visible().filter(r => r.coupon_id === params[0]).length) }] };
    }
    if (q.includes('FROM coupon_redemptions WHERE coupon_id = $1 AND (LOWER(email) = $2')) {
      const n = this.visible().filter(r => r.coupon_id === params[0] && (String(r.email).toLowerCase() === params[1] || (params[2] != null && r.user_id === params[2]))).length;
      return { rows: [{ count: String(n) }] };
    }
    if (q.startsWith('INSERT INTO coupon_redemptions')) {
      const [coupon_id, order_id, user_id, email, discount_amount] = params;
      this.pending.push({ coupon_id, order_id, user_id, email, discount_amount }); return { rows: [], rowCount: 1 };
    }
    throw new Error('FakePostgres: unsupported statement: ' + q.slice(0, 80));
  }
  release_() {}
}
module.exports = { FakePostgres };
