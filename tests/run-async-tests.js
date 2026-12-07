'use strict';
// Dependency-free async tests with mocks (no database, Blob, SMTP or payment service is contacted).
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');
const { isBlobUrl, deleteBlobIfUnreferenced, REFERENCE_COLUMNS } = require('../backend/lib/blob-cleanup');
const { createRateLimiter } = require('../backend/lib/rate-limiter');
const { CSP, PRIVATE_PAGES } = require('../backend/lib/security-headers');
const { evaluateCoupon, redeemCoupon } = require('../backend/lib/coupons');
const { FakePostgres } = require('./helpers/fake-postgres');
const sc = require('../backend/lib/settings-crypto');
const queue = [];
const test = (name, fn) => queue.push([name, fn]);
const BLOB = 'https://abc123.public.blob.vercel-storage.com/products/x.jpg';
const silent = { error() {}, warn() {} };

// ---------- Blob cleanup ----------
test('blob: recognises only https Vercel Blob URLs', () => {
  assert(isBlobUrl(BLOB));
  for (const bad of ['/assets/images/products/a.svg', '/uploads/products/a.jpg', 'http://abc.public.blob.vercel-storage.com/a.jpg',
    'https://evil.example.com/a.jpg', 'https://public.blob.vercel-storage.com.evil.com/a.jpg', '', null, undefined]) assert(!isBlobUrl(bad), String(bad));
});
test('blob: deletes an unreferenced blob', async () => {
  const deleted = [];
  const r = await deleteBlobIfUnreferenced({ query: async () => ({ rowCount: 0 }), del: async u => deleted.push(u), url: BLOB, logger: silent });
  assert.deepStrictEqual(r, { deleted: true, reason: 'deleted' }); assert.deepStrictEqual(deleted, [BLOB]);
});
test('blob: checks every table that can reference an image', async () => {
  const seen = [];
  await deleteBlobIfUnreferenced({ query: async sql => { seen.push(sql); return { rowCount: 0 }; }, del: async () => {}, url: BLOB, logger: silent });
  for (const [table, column] of REFERENCE_COLUMNS) assert(seen.some(sql => sql.includes(`FROM ${table} WHERE ${column} = $1`)), table);
  for (const t of ['products', 'product_images', 'categories', 'collections', 'order_items']) assert(seen.some(s => s.includes(t)), t);
});
for (const [table] of REFERENCE_COLUMNS) {
  test(`blob: NOT deleted while still referenced by ${table}`, async () => {
    let called = false;
    const r = await deleteBlobIfUnreferenced({ query: async sql => ({ rowCount: sql.includes(`FROM ${table} `) ? 1 : 0 }), del: async () => { called = true; }, url: BLOB, logger: silent });
    assert.strictEqual(r.reason, 'still-referenced'); assert.strictEqual(called, false);
  });
}
test('blob: local and foreign URLs are never deleted', async () => {
  let called = false;
  for (const url of ['/assets/images/products/ferrari-3d-wall-art.jpeg', '/uploads/products/a.jpg', 'https://example.com/a.jpg']) {
    const r = await deleteBlobIfUnreferenced({ query: async () => ({ rowCount: 0 }), del: async () => { called = true; }, url, logger: silent });
    assert.strictEqual(r.reason, 'not-a-blob-url');
  }
  assert.strictEqual(called, false);
});
test('blob: no delete function (token not configured) -> nothing happens', async () => {
  assert.strictEqual((await deleteBlobIfUnreferenced({ query: async () => ({ rowCount: 0 }), url: BLOB, logger: silent })).reason, 'blob-not-configured');
});
test('blob: database or Blob errors are swallowed, never thrown', async () => {
  const a = await deleteBlobIfUnreferenced({ query: async () => { throw new Error('db down'); }, del: async () => {}, url: BLOB, logger: silent });
  const b = await deleteBlobIfUnreferenced({ query: async () => ({ rowCount: 0 }), del: async () => { throw new Error('blob down'); }, url: BLOB, logger: silent });
  assert.strictEqual(a.reason, 'error'); assert.strictEqual(b.reason, 'error');
});

// ---------- Rate limiter ----------
function fakeDb() {
  const rows = new Map();
  return { rows, query: async (sql, [key, start, cutoff]) => {
    if (!sql.startsWith('INSERT INTO rate_limits')) return { rowCount: 0, rows: [] };
    const row = rows.get(key);
    if (!row || row.window_start <= cutoff) rows.set(key, { window_start: start, count: 1 });
    else row.count += 1;
    return { rows: [{ count: rows.get(key).count }] };
  } };
}
test('rate limiter: allows up to max, then blocks', async () => {
  const db = fakeDb(); const lim = createRateLimiter({ query: db.query, logger: silent, random: () => 1 });
  for (let i = 0; i < 3; i++) assert.strictEqual(await lim.isLimited('login:1.2.3.4', 3, 60000), false);
  assert.strictEqual(await lim.isLimited('login:1.2.3.4', 3, 60000), true);
});
test('rate limiter: window expiry resets the counter', async () => {
  let t = 1000; const db = fakeDb(); const lim = createRateLimiter({ query: db.query, now: () => t, logger: silent, random: () => 1 });
  for (let i = 0; i < 3; i++) await lim.isLimited('k', 2, 1000);
  assert.strictEqual(await lim.isLimited('k', 2, 1000), true);
  t += 1500; assert.strictEqual(await lim.isLimited('k', 2, 1000), false);
});
test('rate limiter: keys are independent and stored hashed (no raw email/IP)', async () => {
  const db = fakeDb(); const lim = createRateLimiter({ query: db.query, logger: silent, random: () => 1 });
  await lim.isLimited('login:9.9.9.9:victim@example.com', 1, 60000); await lim.isLimited('login:8.8.8.8:other@example.com', 1, 60000);
  assert.strictEqual(db.rows.size, 2);
  for (const key of db.rows.keys()) assert(/^[0-9a-f]{64}$/.test(key) && !key.includes('example'));
});
test('rate limiter: shared across instances (two limiters, one store)', async () => {
  const db = fakeDb(); const a = createRateLimiter({ query: db.query, logger: silent, random: () => 1 }), b = createRateLimiter({ query: db.query, logger: silent, random: () => 1 });
  await a.isLimited('same', 2, 60000); await b.isLimited('same', 2, 60000);
  assert.strictEqual(await a.isLimited('same', 2, 60000), true);
});
test('rate limiter: database failure falls back to in-memory limiting (does not fail open)', async () => {
  const lim = createRateLimiter({ query: async () => { throw new Error('relation "rate_limits" does not exist'); }, logger: silent });
  assert.strictEqual(await lim.isLimited('k', 2, 60000), false); assert.strictEqual(await lim.isLimited('k', 2, 60000), false);
  assert.strictEqual(await lim.isLimited('k', 2, 60000), true);
});

// ---------- Headers / SEO / migrations / backend source checks ----------
test('CSP: netlify.toml matches the shared CSP and forbids inline/third-party scripts', () => {
  const toml = fs.readFileSync(path.join(root, 'netlify.toml'), 'utf8');
  assert(toml.includes(`Content-Security-Policy = "${CSP}"`), 'netlify.toml CSP drifted from backend/lib/security-headers.js');
  assert(/script-src 'self'(;|$)/.test(CSP) && !/unsafe-inline|unsafe-eval|\*(?!\.public)/.test(CSP.replace('https://*.public.blob.vercel-storage.com', '')));
  assert(/frame-ancestors 'self'/.test(CSP) && /object-src 'none'/.test(CSP));
});
test('CSP: no HTML page uses inline scripts, inline event handlers, style attributes or third-party scripts', () => {
  for (const f of fs.readdirSync(path.join(root, 'frontend')).filter(n => n.endsWith('.html'))) {
    const html = fs.readFileSync(path.join(root, 'frontend', f), 'utf8');
    assert(!/<script(?![^>]*\bsrc=)/i.test(html), f + ': inline script');
    assert(!/\son[a-z]+\s*=/i.test(html), f + ': inline handler');
    assert(!/\sstyle\s*=/i.test(html), f + ': style attribute');
    assert(!/<script[^>]+src="https?:/i.test(html), f + ': third-party script');
  }
});
test('SEO: private pages are noindex in HTML and via X-Robots-Tag', () => {
  const toml = fs.readFileSync(path.join(root, 'netlify.toml'), 'utf8');
  for (const page of PRIVATE_PAGES) {
    assert(/noindex/.test(fs.readFileSync(path.join(root, 'frontend', page), 'utf8')), page + ' lacks meta robots noindex');
    assert(toml.includes(`for = "${page}"`), page + ' lacks X-Robots-Tag header rule');
  }
});
test('migrations: 003 query indexes are idempotent and non-destructive', () => {
  const migration = fs.readFileSync(path.join(root, 'backend/database/migrations/003_query_performance_indexes.sql'), 'utf8');
  assert(/CREATE INDEX IF NOT EXISTS/.test(migration));
  assert(!/\b(DROP|TRUNCATE|DELETE|ALTER)\b/i.test(migration.replace(/--.*$/gm, '')));
  const schema = fs.readFileSync(path.join(root, 'backend/database/schema.sql'), 'utf8');
  for (const name of ['products_category_active_id', 'product_collections_collection_product', 'order_items_order_id_id', 'order_items_product_id', 'orders_status_created_at', 'orders_created_at_id', 'contact_messages_created_at_id', 'inventory_adjustments_product_created', 'cart_items_product_cart', 'wishlist_items_product_cart']) {
    assert(migration.includes(name), name + ' missing from migration');
    assert(schema.includes(name), name + ' missing from fresh schema');
  }
});
test('migrations: 002_rate_limits.sql is idempotent and non-destructive', () => {
  const sql = fs.readFileSync(path.join(root, 'backend/database/migrations/002_rate_limits.sql'), 'utf8');
  assert(/CREATE TABLE IF NOT EXISTS rate_limits/.test(sql) && /CREATE INDEX IF NOT EXISTS/.test(sql));
  assert(!/\b(DROP|TRUNCATE|DELETE|ALTER)\b/i.test(sql.replace(/--.*$/gm, '')));
  assert(/CREATE TABLE IF NOT EXISTS rate_limits/.test(fs.readFileSync(path.join(root, 'backend/database/schema.sql'), 'utf8')));
});
test('backend: all rate-limit call sites await the async limiter; SMTP test endpoint is limited', () => {
  const src = fs.readFileSync(path.join(root, 'backend/server-postgres.js'), 'utf8');
  assert(!/[^t] isAuthActionRateLimited\(/.test(src.replace(/async function isAuthActionRateLimited\(/, '').replace(/await isAuthActionRateLimited\(/g, '')));
  assert(/smtp-test:\$\{req\.user\.id\}/.test(src) && /contact:\$\{clientIp\(req\)\}/.test(src));
});
test('backend: admin overview is read-only, parameterised and excludes cancelled orders from revenue', () => {
  const src = fs.readFileSync(path.join(root, 'backend/server-postgres.js'), 'utf8').replace(/\r\n/g, '\n');
  const block = src.slice(src.indexOf("app.get('/api/admin/overview'"), src.indexOf("app.get('/api/admin/reviews'"));
  assert(!/\b(INSERT INTO|DELETE FROM|DROP |TRUNCATE|UPDATE \w+ SET)/.test(block), 'overview must be read-only');
  assert(/status <> 'cancelled'/.test(block) && /requireAdminAuth/.test(block));
  assert(!/\$\{\s*req\./.test(block), 'no request data interpolated into SQL');
  assert(/\[trendStart\]/.test(block), 'date filter must be parameterised');
  for (const key of ['pendingOrders', 'lowStock', 'recentOrders', 'topProducts', 'salesTrend', 'recentCustomers']) assert(block.includes(key), key);
});
test('backend: category/collection image replace/delete trigger guarded blob cleanup (before responding)', () => {
  const src = fs.readFileSync(path.join(root, 'backend/server-postgres.js'), 'utf8');
  assert((src.match(/await cleanupBlobImage\(/g) || []).length === 4);
  assert(/if \(!imageUrl \|\| !process\.env\.BLOB_READ_WRITE_TOKEN\) return/.test(src));
});
test('frontend: admin redirects use location.replace (no back-button trap) and never clear token on 5xx', () => {
  const js = fs.readFileSync(path.join(root, 'frontend/js/admin.js'), 'utf8');
  assert(!/location\.assign/.test(js));
  assert(/error\.status === 401/.test(js) && /still signed in/.test(js));
});


// ---------- Backend line-by-line review regressions (source-level; server cannot be booted offline) ----------
const serverSource = () => fs.readFileSync(path.join(root, 'backend/server-postgres.js'), 'utf8').replace(/\r\n/g, '\n');
test('checkout charges the SAME price the bag displays (discount_price, both COD and Safepay routes)', () => {
  const src = serverSource();
  assert(/price: row\.discount_price \|\| row\.price/.test(src), 'cart display rule changed');
  assert.strictEqual((src.match(/COALESCE\(p\.discount_price, p\.price\) AS price/g) || []).length, 2, 'both checkout queries must use the discounted price');
  assert(!/p\.name, p\.price, p\.image_path AS image/.test(src), 'a checkout query still charges the list price');
});
test('JWT: HS256 pinned for every verify and sign', () => {
  const src = serverSource();
  assert(!/jwt\.verify\(token, JWT_SECRET\)/.test(src));
  assert((src.match(/algorithms: \['HS256'\]/g) || []).length >= 3);
  const signCalls = (src.match(/jwt\.sign\(/g) || []).length;
  assert(signCalls >= 4 && signCalls === (src.match(/expiresIn: '7d', algorithm: 'HS256'/g) || []).length, 'every jwt.sign must pin HS256');
});
test('public product page tolerates a stale token (softAuth), checkout routes stay strict', () => {
  const src = serverSource();
  assert(/app\.get\('\/api\/products\/:slug', softAuth/.test(src));
  const soft = src.slice(src.indexOf('async function softAuth'), src.indexOf('function requireAdmin('));
  assert(!/res\.status\(401\)/.test(soft), 'softAuth must never reject');
  for (const route of ["'/api/orders'", "'/api/payments/safepay/checkout'", "'/api/coupons/validate'"]) assert(new RegExp(route.replace(/\//g, '\\/') + ', requireCart, optionalAuth').test(src), route);
});
test('login: timing equalised, per-IP limit, password length cap', () => {
  const src = serverSource();
  const login = src.slice(src.indexOf("app.post('/api/auth/login'"), src.indexOf("app.get('/api/auth/me'"));
  assert(/DUMMY_PASSWORD_HASH/.test(login) && /login-ip:/.test(login) && /length > 1024/.test(login));
  assert(/^\$2[aby]\$12\$[./A-Za-z0-9]{53}$/.test(src.match(/DUMMY_PASSWORD_HASH = '([^']+)'/)[1]), 'dummy hash must be a valid bcrypt hash');
});
test('admin settings: credential values are type/length/control-character checked before encryption', () => {
  const src = serverSource();
  const put = src.slice(src.indexOf("app.put('/api/admin/settings'"), src.indexOf("app.post('/api/admin/settings/test-email'"));
  assert(/typeof value === 'string'/.test(put) && /> 512/.test(put) && /\[\\r\\n\\0\]/.test(put) && /SMTP host name/.test(put));
  assert(put.indexOf('typeof value') < put.indexOf('setSetting('), 'validation must precede writes');
});
test('checkout customer fields have length limits on both order routes', () => {
  const src = serverSource();
  assert(/CHECKOUT_FIELD_LIMITS = \{/.test(src));
  assert.strictEqual((src.match(/customer\[field\]\.length > CHECKOUT_FIELD_LIMITS\[field\]/g) || []).length, 2);
});
test('account order history loads items with one query (no N+1) and stays scoped to the signed-in user', () => {
  const src = serverSource();
  const block = src.slice(src.indexOf("app.get('/api/account/orders'"), src.indexOf("app.get('/api/account/orders/:id'"));
  assert(/WHERE user_id = \$1/.test(block) && /order_id = ANY\(\$1::text\[\]\)/.test(block) && !/Promise\.all\(result\.rows\.map/.test(block));
});
test('every /api/account/* and /api/admin/* route is behind authentication', () => {
  const src = serverSource();
  const routes = [...src.matchAll(/app\.(get|post|put|patch|delete)\('(\/api\/(?:account|admin)\/[^']*)', ([^\n]*)/g)];
  assert(routes.length > 40);
  for (const [, , route, rest] of routes) assert(/requireAuth|requireAdminAuth/.test(rest), route + ' is not protected');
});


// ---------- Frontend regression guards for bugs found by the browser flow tests ----------
const fe = f => fs.readFileSync(path.join(root, 'frontend', f), 'utf8').replace(/\r\n/g, '\n');
test('frontend: one shared price format (no page builds its own Intl currency formatter)', () => {
  assert(/Rs\. /.test(fe('js/format.js')));
  for (const f of fs.readdirSync(path.join(root, 'frontend/js')).filter(n => n.endsWith('.js') && n !== 'format.js')) assert(!/Intl\.NumberFormat\('en-PK'/.test(fe('js/' + f)), f + ' has its own currency formatter');
  for (const f of ['cart.js', 'catalog.js', 'product.js', 'wishlist.js', 'account.js', 'main.js', 'checkout.js', 'admin.js']) assert(/from '\/js\/format\.js'/.test(fe('js/' + f)), f);
});
test('frontend: the hidden attribute always wins over component display rules', () => {
  assert(/\n\[hidden\] \{ display:none !important; \}/.test(fe('css/global.css')));
});
test('frontend: async handlers never read event.currentTarget after an await (it is null by then)', () => {
  for (const f of fs.readdirSync(path.join(root, 'frontend/js')).filter(n => n.endsWith('.js'))) {
    const src = fe('js/' + f).replace(/^\s*\/\/.*$/gm, '').replace(/\s\/\/ .*$/gm, '');   // ignore comments
    for (const m of src.matchAll(/async event => \{/g)) {
      let depth = 1, i = m.index + m[0].length;
      while (depth && i < src.length) { if (src[i] === '{') depth++; else if (src[i] === '}') depth--; i++; }
      const body = src.slice(m.index + m[0].length, i - 1), awaitAt = body.indexOf('await ');
      if (awaitAt >= 0) assert(!/event\.currentTarget/.test(body.slice(awaitAt)), f + ': event.currentTarget used after await');
    }
  }
});
test('frontend: account page offers change-password, sign-out and order details', () => {
  const html = fe('account.html'), js = fe('js/account.js');
  assert(/id="passwordForm"/.test(html) && /id="accountSignOut"/.test(html));
  assert(/\/api\/auth\/change-password/.test(js) && /account-order-totals/.test(js));
  assert(/await loadAddresses\(\);\n\s*\/\/ Set the confirmation AFTER/.test(js), 'address success message must be set after the reload that clears it');
});
test('backend: change-password requires the current password, rate-limits, bumps auth_version and returns a fresh token', () => {
  const src = serverSource();
  const block = src.slice(src.indexOf("app.post('/api/auth/change-password'"), src.indexOf("app.put('/api/auth/profile'"));
  assert(/requireAuth/.test(block) && /change-password:\$\{req\.user\.id\}/.test(block) && /bcrypt\.compare\(currentPassword/.test(block));
  assert(/auth_version = auth_version \+ 1/.test(block) && /jwt\.sign/.test(block) && /byteLength\(newPassword, 'utf8'\) > 72/.test(block));
});
test('overlays: closed mobile menu / drawer / search are inert; menu button exposes aria-expanded', () => {
  assert(/mobile-menu'\)\.inert = true/.test(fe('js/main.js')) && /aria-expanded', 'true'/.test(fe('js/main.js')));
  assert(/mobileMenu\.inert = true/.test(fe('js/store-nav.js')));
});
test('performance: every page loading Google Fonts also preconnects to fonts.gstatic.com and uses display=swap', () => {
  for (const f of fs.readdirSync(path.join(root, 'frontend')).filter(n => n.endsWith('.html'))) {
    const html = fe(f);
    if (!html.includes('fonts.googleapis.com/css2')) continue;
    assert(html.includes('rel="preconnect" href="https://fonts.gstatic.com"') && html.includes('display=swap'), f);
  }
  const img = fe('product.html').match(/<img id="productMainImage"[^>]*>/)[0];
  assert(/width="800"/.test(img) && /height="1000"/.test(img) && /fetchpriority="high"/.test(img) && !/loading="lazy"/.test(img));
});
test('admin: list filtering, image preview and rate-limited SMTP test are wired', () => {
  const html = fe('admin.html'), js = fe('js/admin.js');
  for (const id of ['productSearch', 'productStatusFilter', 'orderSearch', 'orderStatusFilter', 'customerSearch', 'productImagePreview']) assert(html.includes(`id="${id}"`), id);
  assert(/readAsDataURL/.test(js) && !/createObjectURL/.test(js), 'preview must use a data: URL (blob: is blocked by the CSP)');
});


// ---------- Coupon concurrency (SIMULATION of PostgreSQL READ COMMITTED + row locks; real SQL is BLOCKED offline) ----------
const coupon = (over = {}) => ({ id: 1, code: 'SAVE10', active: true, discount_type: 'percentage', discount_value: 10, min_subtotal: 0, max_uses: 3, max_uses_per_customer: null, starts_at: null, expires_at: null, ...over });
async function simulatedCheckout(db, i, { lock, email = `buyer${i}@example.test`, subtotal = 10000, failAfterRedeem = false }) {
  const client = await db.connect();
  await client.query('BEGIN');
  const result = await evaluateCoupon(client, { code: 'save10', subtotal, userId: null, email, lock });
  if (!result) { await client.query('ROLLBACK'); return 'refused'; }
  await new Promise(r => setTimeout(r, (i % 3) * 2));                     // other work inside the transaction (stock update, order insert)
  await redeemCoupon(client, { couponId: result.coupon.id, orderId: 'O' + i, userId: null, email, discount: result.discount, createdAt: 'now' });
  if (failAfterRedeem) { await client.query('ROLLBACK'); return 'failed'; }
  await client.query('COMMIT'); return 'ok';
}
test('coupon race (model of the OLD behaviour, no lock): concurrent orders exceed max_uses', async () => {
  const db = new FakePostgres({ coupons: [coupon()] });
  const out = await Promise.all(Array.from({ length: 10 }, (_, i) => simulatedCheckout(db, i, { lock: false })));
  assert(out.filter(r => r === 'ok').length > 3, 'the unlocked flow should oversubscribe; got ' + out.filter(r => r === 'ok').length);
});
test('coupon fix: 10 simultaneous orders on a coupon with max_uses=3 -> exactly 3 succeed, 7 refused', async () => {
  const db = new FakePostgres({ coupons: [coupon()] });
  const out = await Promise.all(Array.from({ length: 10 }, (_, i) => simulatedCheckout(db, i, { lock: true })));
  assert.strictEqual(out.filter(r => r === 'ok').length, 3, out.join(','));
  assert.strictEqual(out.filter(r => r === 'refused').length, 7);
  assert.strictEqual(db.redemptions.length, 3);
});
test('coupon fix: orders that fail after reserving do NOT consume a use (rollback releases it)', async () => {
  const db = new FakePostgres({ coupons: [coupon()] });
  const out = await Promise.all(Array.from({ length: 8 }, (_, i) => simulatedCheckout(db, i, { lock: true, failAfterRedeem: i < 2 })));
  assert.strictEqual(out.filter(r => r === 'failed').length, 2);
  assert.strictEqual(out.filter(r => r === 'ok').length, 3, out.join(','));
  assert.strictEqual(db.redemptions.length, 3, 'only committed orders count');
});
test('coupon fix: per-customer limit holds under concurrency (same email 5x -> 1 success; distinct emails unaffected)', async () => {
  const db = new FakePostgres({ coupons: [coupon({ max_uses: null, max_uses_per_customer: 1 })] });
  const same = await Promise.all(Array.from({ length: 5 }, (_, i) => simulatedCheckout(db, i, { lock: true, email: 'Same@Example.test' })));
  assert.strictEqual(same.filter(r => r === 'ok').length, 1, same.join(','));
  const other = await Promise.all(Array.from({ length: 3 }, (_, i) => simulatedCheckout(db, 10 + i, { lock: true })));
  assert.strictEqual(other.filter(r => r === 'ok').length, 3);
});
test('coupon rules preserved: expiry, start date, inactive, minimum subtotal, unknown code', async () => {
  const run = async (c, o = {}) => { const db = new FakePostgres({ coupons: [c] }); return evaluateCoupon(db, { code: o.code || 'SAVE10', subtotal: o.subtotal ?? 10000, email: 'a@b.test', at: '2026-06-01T00:00:00.000Z' }); };
  assert(await run(coupon({ max_uses: null })));
  assert.strictEqual(await run(coupon({ expires_at: '2026-01-01T00:00:00.000Z' })), null);
  assert.strictEqual(await run(coupon({ starts_at: '2026-12-01T00:00:00.000Z' })), null);
  assert.strictEqual(await run(coupon({ active: false })), null);
  assert.strictEqual(await run(coupon({ min_subtotal: 20000 })), null);
  assert.strictEqual(await run(coupon(), { code: 'NOPE' }), null);
  assert.strictEqual(await run(coupon(), { code: 'x'.repeat(41) }), null);
});
test('coupon discount arithmetic: whole rupees only, never above the subtotal', async () => {
  const d = async (c, subtotal) => (await evaluateCoupon(new FakePostgres({ coupons: [c] }), { code: 'SAVE10', subtotal, email: 'a@b.test' })).discount;
  assert.strictEqual(await d(coupon({ max_uses: null }), 7999), 799);                                   // floor(799.9)
  assert.strictEqual(await d(coupon({ max_uses: null, discount_value: 100 }), 5000), 5000);             // 100% = whole subtotal, no more
  assert.strictEqual(await d(coupon({ max_uses: null, discount_type: 'fixed', discount_value: 9000 }), 4000), 4000);   // fixed clamps
  assert.strictEqual(await d(coupon({ max_uses: null, discount_type: 'fixed', discount_value: 500 }), 4000), 500);
});
test('coupon wiring: both order routes lock + count + redeem on the TRANSACTION client; preview stays lock-free', () => {
  const src = serverSource().replace(/^\s*\/\/.*$/gm, '');   // code only, not comments
  assert.strictEqual((src.match(/\{ db: client, lock: true \}/g) || []).length, 2);
  assert.strictEqual((src.match(/couponLib\.redeemCoupon\(client,/g) || []).length, 2);
  assert(!/INSERT INTO coupon_redemptions/.test(src), 'redemptions must only be inserted through the shared helper');
  const lib = fs.readFileSync(path.join(root, 'backend/lib/coupons.js'), 'utf8');
  assert(/' FOR UPDATE'/.test(lib));
  const validate = src.slice(src.indexOf("app.post('/api/coupons/validate'"), src.indexOf("app.post('/api/coupons/validate'") + 900);
  assert(!/lock: true/.test(validate));
  const fakeSql = fs.readFileSync(path.join(__dirname, 'helpers/fake-postgres.js'), 'utf8');
  assert(/NOT PostgreSQL/.test(fakeSql), 'the simulation must stay clearly labelled');
});


// ---------- Settings encryption (module unchanged; these tests lock its format and failure behaviour) ----------
const testKey = sc.deriveKey('a-test-only-key-that-is-at-least-32-chars-long');
test('encryption: AES-256-GCM round trip, 12-byte random IV per value, stored as iv.tag.ciphertext', () => {
  const a = sc.encryptValue('smtp-app-password', testKey), b = sc.encryptValue('smtp-app-password', testKey);
  assert.notStrictEqual(a, b, 'IV must be random per encryption');
  const parts = a.split('.'); assert.strictEqual(parts.length, 3);
  assert.strictEqual(Buffer.from(parts[0], 'base64').length, 12); assert.strictEqual(Buffer.from(parts[1], 'base64').length, 16);
  assert.strictEqual(sc.decryptValue(a, testKey), 'smtp-app-password');
  assert(!a.includes('smtp-app-password'));
});
test('encryption: tampered ciphertext, wrong key and truncated tag are all rejected, with no secret in the error', () => {
  const stored = sc.encryptValue('top-secret-value', testKey), [iv, tag, ct] = stored.split('.');
  const flipped = Buffer.from(ct, 'base64'); flipped[0] ^= 1;
  assert.throws(() => sc.decryptValue([iv, tag, flipped.toString('base64')].join('.'), testKey), e => e.code === 'DECRYPT_FAILED' && !/top-secret/.test(e.message));
  assert.throws(() => sc.decryptValue(stored, sc.deriveKey('a-different-key-that-is-also-32-chars-or-more')), e => e.code === 'DECRYPT_FAILED');
  assert.throws(() => sc.decryptValue([iv, Buffer.from(tag, 'base64').subarray(0, 8).toString('base64'), ct].join('.'), testKey), e => e.code === 'STORED_FORMAT_INVALID');
  assert.throws(() => sc.decryptValue('not-a-valid-value', testKey), e => e.code === 'STORED_FORMAT_INVALID');
});
test('encryption: a missing or short APP_ENCRYPTION_KEY is refused (never silently replaced) and nothing is encrypted/decrypted', () => {
  assert.strictEqual(sc.deriveKey('too-short'), null); assert.strictEqual(sc.keyFromEnvironment({}), null);
  assert.throws(() => sc.encryptValue('x', null), e => e.code === 'ENCRYPTION_KEY_MISSING');
  assert.throws(() => sc.decryptValue(sc.encryptValue('x', testKey), null), e => e.code === 'ENCRYPTION_KEY_MISSING');
});
test('encryption safety: no code path generates, rotates or logs the key, and the diagnostic script is read-only', () => {
  const src = serverSource(), diag = fs.readFileSync(path.join(root, 'scripts/diagnose-production.js'), 'utf8');
  assert(!/randomBytes\(32\)[^;]*APP_ENCRYPTION_KEY|process\.env\.APP_ENCRYPTION_KEY\s*=/.test(src), 'server must never generate/assign the key');
  assert(!/console\.[a-z]+\([^)]*APP_ENCRYPTION_KEY/.test(src), 'key must never be logged');
  const statements = [...diag.matchAll(/\.query\(\s*(?:`([^`]*)`|'([^']*)'|"([^"]*)")/g)].map(m => (m[1] || m[2] || m[3]).trim());
  assert(statements.length > 0, 'expected to find the diagnostic queries');
  for (const sql of statements) assert(/^SELECT\b/i.test(sql), 'diagnostic must only run SELECT, found: ' + sql.slice(0, 40));
  assert(/READ-ONLY/.test(diag) && /SELECT/.test(diag));
});

(async () => {
  let passed = 0, failed = 0;
  for (const [name, fn] of queue) {
    try { await fn(); passed++; console.log('PASS', name); } catch (e) { failed++; console.log('FAIL', name, '-', e.message); }
  }
  console.log(`\n${passed} passed, ${failed} failed (async suite)`);
  process.exit(failed ? 1 : 0);
})();
