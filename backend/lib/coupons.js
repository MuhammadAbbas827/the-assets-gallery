'use strict';
/**
 * Coupon evaluation and redemption.
 *
 * Race condition this fixes: usage limits were counted on a *separate pooled connection* before the order
 * transaction inserted its redemption row. Two simultaneous checkouts both counted the same number of prior
 * uses, both passed, and the limit was exceeded.
 *
 * Fix: inside the order transaction (db = the transaction's client, lock = true) the coupon row is selected
 * FOR UPDATE. Concurrent orders using the same coupon queue on that row lock. Under PostgreSQL's default
 * READ COMMITTED isolation, each later COUNT(*) is a new statement and therefore sees redemptions committed by
 * the order that held the lock before it. If an order rolls back, its redemption row (inserted in the same
 * transaction) disappears with it, so failed orders never consume a use.
 *
 * Lock order used by both order routes: cart/product rows first, then the coupon row (consistent -> no deadlock).
 * The read-only /api/coupons/validate call keeps lock = false (no row locks for a preview).
 */
async function evaluateCoupon(db, { code, subtotal, userId = null, email = '', at = new Date().toISOString(), lock = false }) {
  const normalizedCode = String(code || '').trim().toUpperCase();
  if (!normalizedCode || normalizedCode.length > 40) return null;

  const couponResult = await db.query(
    'SELECT * FROM coupons WHERE UPPER(code) = $1 AND active = TRUE' + (lock ? ' FOR UPDATE' : ''),
    [normalizedCode]
  );
  const coupon = couponResult.rows[0];

  if (!coupon || (coupon.starts_at && coupon.starts_at > at) ||
      (coupon.expires_at && coupon.expires_at <= at) ||
      subtotal < coupon.min_subtotal) return null;

  if (coupon.max_uses !== null) {
    const usesResult = await db.query(
      'SELECT COUNT(*) AS count FROM coupon_redemptions WHERE coupon_id = $1',
      [coupon.id]
    );
    if (Number(usesResult.rows[0].count) >= coupon.max_uses) return null;
  }

  if (coupon.max_uses_per_customer !== null) {
    const usesResult = await db.query(
      `
        SELECT COUNT(*) AS count
        FROM coupon_redemptions
        WHERE coupon_id = $1
          AND (LOWER(email) = $2 OR ($3::integer IS NOT NULL AND user_id = $3))
      `,
      [coupon.id, String(email || '').toLowerCase(), userId ?? null]
    );
    if (Number(usesResult.rows[0].count) >= coupon.max_uses_per_customer) return null;
  }

  // Integer arithmetic only (PKR has no minor unit here): floor() keeps the discount a whole number, never above the subtotal.
  const discount = coupon.discount_type === 'percentage'
    ? Math.floor(subtotal * coupon.discount_value / 100)
    : Math.min(subtotal, coupon.discount_value);

  return { coupon, discount };
}

// Must run on the same transaction client that evaluated the coupon with lock = true.
async function redeemCoupon(client, { couponId, orderId, userId = null, email, discount, createdAt }) {
  await client.query(
    `
      INSERT INTO coupon_redemptions (
        coupon_id, order_id, user_id, email, discount_amount, created_at
      )
      VALUES ($1, $2, $3, $4, $5, $6)
    `,
    [couponId, orderId, userId, email, discount, createdAt]
  );
}

module.exports = { evaluateCoupon, redeemCoupon };
