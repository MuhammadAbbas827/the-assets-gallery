const path = require('path');
require('dotenv').config({ path: path.resolve(__dirname, '../.env') });
const express = require('express');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const fs = require('fs');
const database = require('./config/database');
const settingsCrypto = require('./lib/settings-crypto');
const nodemailer = require('nodemailer');
const multer = require('multer');
const { put, del } = require('@vercel/blob');
const { deleteBlobIfUnreferenced } = require('./lib/blob-cleanup');
const { createRateLimiter } = require('./lib/rate-limiter');
const couponLib = require('./lib/coupons');
const { CSP, PRIVATE_PAGES } = require('./lib/security-headers');
const Safepay = require('@sfpy/node-core');

const app = express();
const PORT = process.env.PORT || 3000;
const UPLOAD_DIR = path.resolve(process.env.UPLOAD_DIR || path.join(__dirname, '../frontend/uploads'));
// Netlify/AWS Lambda do not always set NODE_ENV=production, so treat any hosted
// runtime as production. Otherwise a missing JWT_SECRET would silently fall
// back to a publicly known development secret and allow forged admin tokens.
const HOSTED_RUNTIME = Boolean(
  process.env.AWS_LAMBDA_FUNCTION_NAME || process.env.NETLIFY === 'true' || process.env.VERCEL
);
const PRODUCTION_LIKE = process.env.NODE_ENV === 'production' || HOSTED_RUNTIME;
const JWT_SECRET = process.env.JWT_SECRET || 'development-only-secret';
if (PRODUCTION_LIKE && (!process.env.JWT_SECRET || JWT_SECRET.length < 32)) {
  throw new Error('Set a unique JWT_SECRET of at least 32 characters in the hosting environment variables.');
}
// bcrypt hash of a random string; used only to equalise login timing for unknown emails.
const DUMMY_PASSWORD_HASH = '$2a$12$CwTycUXWue0Thq9StjUM0uJ8.5G2k1y5mYQYQ4f8n0T4k6Wb0m4pO';
// Upper bounds for checkout text fields (the body limit alone would allow ~1 MB per field).
const CHECKOUT_FIELD_LIMITS = { name:120, email:254, phone:25, address:300, city:100, postalCode:20, country:100 };
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// Real client address. On Netlify the platform sets x-nf-client-connection-ip
// (and overwrites any client-supplied value); elsewhere use the socket address.
function clientIp(req) {
  const platformIp = HOSTED_RUNTIME ? String(req.get('x-nf-client-connection-ip') || '').trim() : '';
  return platformIp || req.ip || req.socket?.remoteAddress || 'unknown';
}

// Directory of the static storefront. Resolved defensively because bundled
// serverless functions do not always keep __dirname next to ../frontend.
function resolveFrontendDir() {
  const candidates = [
    path.join(__dirname, '../frontend'),
    path.join(process.cwd(), 'frontend'),
    process.env.LAMBDA_TASK_ROOT && path.join(process.env.LAMBDA_TASK_ROOT, 'frontend')
  ].filter(Boolean);
  return candidates.find(dir => fs.existsSync(path.join(dir, 'index.html'))) || candidates[0];
}
const FRONTEND_DIR = resolveFrontendDir();
function slugify(value) {
  return String(value).trim().toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 80);
}
app.disable('x-powered-by');
app.use((req, res, next) => {
  res.set({
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'SAMEORIGIN',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
    'Content-Security-Policy': CSP
  });
  if (PRIVATE_PAGES.includes(req.path)) res.set('X-Robots-Tag', 'noindex, nofollow');
  if (PRODUCTION_LIKE) res.set('Strict-Transport-Security', 'max-age=15552000');
  // Account, cart and admin responses must never be stored by shared caches.
  if (req.path.startsWith('/api/')) res.set('Cache-Control', 'no-store');
  next();
});
app.use(express.json({
  limit: '1mb',
  verify: (req, _res, buffer) => {
    if (req.path === '/api/webhooks/safepay') req.rawBody = Buffer.from(buffer);
  }
}));
app.use('/assets', express.static(path.join(FRONTEND_DIR, 'assets')));
app.use('/uploads', express.static(UPLOAD_DIR));
app.use(express.static(FRONTEND_DIR));

// AES-256-GCM logic lives in ./lib/settings-crypto.js (same key derivation and
// iv.tag.ciphertext storage format as before, so existing rows stay readable).
function settingsEncryptionKey() {
  return settingsCrypto.keyFromEnvironment();
}

function encryptSetting(value) {
  return settingsCrypto.encryptValue(value, settingsEncryptionKey());
}

async function getSetting(name, db = database) {
  const result = await db.query(
    'SELECT value_encrypted FROM app_settings WHERE name = $1',
    [name]
  );
  const row = result.rows[0];
  if (!row) return null;

  return settingsCrypto.decryptValue(row.value_encrypted, settingsEncryptionKey());
}

// Like getSetting, but a row that cannot be decrypted yields null instead of
// throwing, and its NAME (never its value) is recorded in `failures`. Used where
// an approved environment-variable fallback exists. The stored row is never
// modified or deleted here.
async function getSettingOrNull(name, failures, db = database) {
  try {
    return await getSetting(name, db);
  } catch (error) {
    if (error instanceof settingsCrypto.SettingsCryptoError) {
      if (failures) failures.push({ name, code: error.code });
      return null;
    }
    throw error;
  }
}

async function setSetting(name, value, db = database) {
  await db.query(
    `
      INSERT INTO app_settings (name, value_encrypted, updated_at)
      VALUES ($1, $2, $3)
      ON CONFLICT(name) DO UPDATE
      SET value_encrypted = EXCLUDED.value_encrypted,
          updated_at = EXCLUDED.updated_at
    `,
    [name, encryptSetting(value), new Date().toISOString()]
  );
}

async function shippingConfiguration(db = database, failures = null) {
  // With `failures` (admin summary only) an unreadable row falls back to the
  // default and is reported. Without it (order pricing) a bad row still throws,
  // so customers are never silently charged the wrong shipping amount.
  const read = name => failures ? getSettingOrNull(name, failures, db) : getSetting(name, db);
  const [feeValue, thresholdValue] = await Promise.all([
    read('shipping_fee'),
    read('free_shipping_threshold')
  ]);

  const readAmount = (name, value, fallback) => {
    if (value === null) return fallback;

    if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value))) {
      throw new Error(`Invalid stored shipping setting: ${name}`);
    }

    return Number(value);
  };

  return {
    fee: readAmount('shipping_fee', feeValue, 350),
    freeThreshold: readAmount('free_shipping_threshold', thresholdValue, 2500)
  };
}

async function calculateShipping(subtotal, db = database) {
  const { fee, freeThreshold } = await shippingConfiguration(db);
  return freeThreshold > 0 && subtotal >= freeThreshold ? 0 : fee;
}

// Thin wrapper over backend/lib/coupons.js. Order routes pass { db: client, lock: true } so usage limits are
// checked and reserved atomically inside the order transaction; previews use the pool without locks.
function evaluateCoupon(code, subtotal, userId, email, at = new Date().toISOString(), { db = database, lock = false } = {}) {
  return couponLib.evaluateCoupon(db, { code, subtotal, userId, email, at, lock });
}

function cartIdFrom(req) {
  const id = String(req.get('x-cart-id') || '');
  if (!/^[a-zA-Z0-9-]{8,80}$/.test(id)) return null;
  return id;
}

function requireCart(req, res, next) {
  const id = cartIdFrom(req);
  if (!id) return res.status(400).json({ error: 'A valid cart session is required.' });
  req.cartId = id;
  next();
}

function publicUser(row) {
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    phone: row.phone,
    address: row.address,
    city: row.city,
    postalCode: row.postal_code,
    country: row.country,
    role: row.role,
    emailVerified: Boolean(row.email_verified)
  };
}

async function requireAuth(req, res, next) {
  const token = String(req.get('authorization') || '').replace(/^Bearer\s+/i, '');
  if (!token) return res.status(401).json({ error: 'Authentication required.' });

  let payload;
  try {
    payload = jwt.verify(token, JWT_SECRET, { algorithms: ['HS256'] });
  } catch {
    return res.status(401).json({ error: 'Session expired. Please sign in again.' });
  }

  try {
    const result = await database.query(
      `
        SELECT id, name, email, phone, address, city, postal_code, country,
               role, email_verified, auth_version
        FROM users
        WHERE id = $1
      `,
      [payload.sub]
    );

    const user = result.rows[0];
    if (!user) return res.status(401).json({ error: 'Account not found.' });

    if (Number(payload.ver || 0) !== Number(user.auth_version)) {
      return res.status(401).json({ error:'Session expired. Please sign in again.' });
    }

    req.user = user;
    next();
  } catch (error) {
    console.error('Authentication database lookup failed:', error.message);
    return res.status(500).json({ error: 'Could not verify your session.' });
  }
}

async function optionalAuth(req, res, next) {
  const authorization = String(req.get('authorization') || '');
  if (!authorization) return next();

  const token = authorization.replace(/^Bearer\s+/i, '');

  let payload;
  try {
    payload = jwt.verify(token, JWT_SECRET, { algorithms: ['HS256'] });
  } catch {
    return res.status(401).json({ error: 'Session expired. Please sign in again.' });
  }

  try {
    const result = await database.query(
      `
        SELECT id, name, email, phone, address, city, postal_code, country,
               role, email_verified, auth_version
        FROM users
        WHERE id = $1
      `,
      [payload.sub]
    );

    const user = result.rows[0];
    if (!user) return res.status(401).json({ error: 'Account not found.' });

    if (Number(payload.ver || 0) !== Number(user.auth_version)) {
      return res.status(401).json({ error:'Session expired. Please sign in again.' });
    }

    req.user = user;
    next();
  } catch (error) {
    console.error('Optional authentication database lookup failed:', error.message);
    return res.status(500).json({ error: 'Could not verify your session.' });
  }
}

// Lenient variant for public pages (product detail): a stale or invalid token is treated as a
// signed-out visitor instead of failing the whole page. Checkout routes keep the strict optionalAuth.
async function softAuth(req, res, next) {
  const authorization = String(req.get('authorization') || '');
  if (!authorization) return next();
  let payload;
  try {
    payload = jwt.verify(authorization.replace(/^Bearer\s+/i, ''), JWT_SECRET, { algorithms: ['HS256'] });
  } catch {
    return next();
  }
  try {
    const result = await database.query(
      'SELECT id, name, email, phone, address, city, postal_code, country, role, email_verified, auth_version FROM users WHERE id = $1',
      [payload.sub]
    );
    const user = result.rows[0];
    if (user && Number(payload.ver || 0) === Number(user.auth_version)) req.user = user;
  } catch (error) {
    console.error('Soft authentication lookup failed:', error.message);
  }
  return next();
}

function requireAdmin(req, res, next) {
  if (req.user?.role !== 'admin') return res.status(403).json({ error: 'Administrator access is required.' });
  next();
}

function requireAdminAuth(req, res, next) {
  requireAuth(req, res, () => requireAdmin(req, res, next));
}

async function publicProducts(rows) {
  if (!rows.length) return [];
  const ids = rows.map(row => Number(row.id));
  const [collectionResult, imageResult] = await Promise.all([
    database.query(
      'SELECT product_id, collection_id FROM product_collections WHERE product_id = ANY($1::int[]) ORDER BY product_id, collection_id',
      [ids]
    ),
    database.query(
      'SELECT product_id, image_path FROM product_images WHERE product_id = ANY($1::int[]) ORDER BY product_id, display_order, id',
      [ids]
    )
  ]);
  const collectionsByProduct = new Map();
  const imagesByProduct = new Map();
  for (const item of collectionResult.rows) {
    if (!collectionsByProduct.has(item.product_id)) collectionsByProduct.set(item.product_id, []);
    collectionsByProduct.get(item.product_id).push(item.collection_id);
  }
  for (const item of imageResult.rows) {
    if (!imagesByProduct.has(item.product_id)) imagesByProduct.set(item.product_id, []);
    imagesByProduct.get(item.product_id).push(item.image_path);
  }
  return rows.map(row => ({
    id: row.id, name: row.name, slug: row.slug, category: row.category,
    categoryId: row.category_id, categorySlug: row.category_slug || '',
    description: row.description, shortDescription: row.short_description,
    sku: row.sku || '', price: row.price, discountPrice: row.discount_price,
    stock: row.stock, image: row.image_path, active: row.active,
    featured: Boolean(row.featured), bestSeller: Boolean(row.best_seller), newArrival: Boolean(row.new_arrival),
    createdAt: row.created_at, updatedAt: row.updated_at,
    collectionIds: collectionsByProduct.get(row.id) || [],
    images: imagesByProduct.get(row.id) || []
  }));
}

async function publicProduct(row) {
  const [categoryResult, collectionResult, imageResult] = await Promise.all([
    row.category_id
      ? database.query('SELECT slug FROM categories WHERE id = $1', [row.category_id])
      : Promise.resolve({ rows: [] }),
    database.query(
      'SELECT collection_id FROM product_collections WHERE product_id = $1 ORDER BY collection_id',
      [row.id]
    ),
    database.query(
      'SELECT image_path FROM product_images WHERE product_id = $1 ORDER BY display_order, id',
      [row.id]
    )
  ]);

  const category = categoryResult.rows[0];

  return {
    id: row.id, name: row.name, slug: row.slug, category: row.category,
    categoryId: row.category_id, categorySlug: category?.slug || '',
    description: row.description, shortDescription: row.short_description,
    sku: row.sku || '', price: row.price, discountPrice: row.discount_price,
    stock: row.stock, image: row.image_path, active: row.active,
    featured: Boolean(row.featured), bestSeller: Boolean(row.best_seller), newArrival: Boolean(row.new_arrival),
    createdAt: row.created_at, updatedAt: row.updated_at,
    collectionIds: collectionResult.rows.map(item => item.collection_id),
    images: imageResult.rows.map(image => image.image_path)
  };
}

async function getCart(cartId) {
  const result = await database.query(`
    SELECT p.*, ci.quantity
    FROM cart_items ci
    JOIN products p ON p.id = ci.product_id
    LEFT JOIN categories category ON category.id = p.category_id
    WHERE ci.cart_id = $1
      AND p.active = TRUE
      AND (p.category_id IS NULL OR category.active = TRUE)
    ORDER BY p.id
  `, [cartId]);

  return Promise.all(result.rows.map(async row => ({
    ...await publicProduct(row),
    price: row.discount_price || row.price,
    quantity: row.quantity
  })));
}

async function emailConfigurationPresent() {
  const config = await smtpConfiguration();
  return Boolean(config.host && config.user && config.password);
}

async function smtpConfiguration(failures = []) {
  const found = [];
  let [host, port, user, password, from] = await Promise.all([
    getSettingOrNull('smtp_host', found),
    getSettingOrNull('smtp_port', found),
    getSettingOrNull('smtp_user', found),
    getSettingOrNull('smtp_password', found),
    getSettingOrNull('smtp_from', found)
  ]);

  if (found.length) {
    // Never mix partially-readable database values with environment values.
    // Use the approved SMTP_* environment fallback as a complete set and report
    // which rows were unreadable. The stored rows are left untouched.
    failures.push(...found);
    host = port = user = password = from = null;
  }

  return {
    host: host || process.env.SMTP_HOST?.trim() || '',
    port: Number(port || process.env.SMTP_PORT || 587),
    user: user || process.env.SMTP_USER?.trim() || '',
    password: password || process.env.SMTP_PASSWORD || '',
    from: from || process.env.EMAIL_FROM?.trim() || ''
  };
}

function emailTransport(config) {
  if (!config.host || !config.user || !config.password) return null;

  const { host, user, port } = config;

  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('Invalid SMTP configuration');
  }

  const password = host.toLowerCase() === 'smtp.gmail.com'
    ? config.password.replace(/\s+/g, '')
    : config.password;

  return nodemailer.createTransport({
    host,
    port,
    secure: port === 465,
    requireTLS: port === 587,
    connectionTimeout: 7000,
    greetingTimeout: 7000,
    socketTimeout: 8000,
    auth: { user, pass: password }
  });
}

function emailFromAddress(config) {
  const user = config.user;
  const from = config.from;

  if (!from || config.host.toLowerCase() !== 'smtp.gmail.com') {
    return from || user;
  }

  const email = from.match(/<([^<>]+)>/)?.[1]?.trim() || from;
  return email.toLowerCase() === user.toLowerCase() ? from : user;
}

async function sendEmail({ to, subject, text, html }) {
  const config = await smtpConfiguration();
  const transport = emailTransport(config);

  if (!transport) return false;

  await transport.sendMail({
    from: emailFromAddress(config),
    to,
    subject,
    text,
    html
  });

  return true;
}

async function sendEmailWithStatus(message, type) {
  let configured;

  try {
    configured = await emailConfigurationPresent();
  } catch (error) {
    emailError(error, type);
    return 'failed';
  }

  if (!configured) return 'not_configured';

  const attempt = sendEmail(message)
    .then(sent => sent ? 'sent' : 'not_configured')
    .catch(error => {
      emailError(error, type);
      return 'failed';
    });

  return new Promise(resolve => {
    let completed = false;

    // On serverless hosts the runtime is frozen as soon as the response is sent,
    // so a background send may never finish: wait for it (inside the platform's
    // function time limit). Long-running servers can keep the short wait.
    const timer = setTimeout(() => {
      completed = true;
      resolve('pending');
    }, HOSTED_RUNTIME ? 8000 : 2500);

    attempt.then(status => {
      if (completed) return;
      completed = true;
      clearTimeout(timer);
      resolve(status);
    });
  });
}

function emailError(error, type) {
  const code = /^[A-Z0-9_]+$/.test(String(error.code || '')) ? error.code : 'SMTP_ERROR';
  console.error(`${type} email could not be sent (${code}).`);
}

app.get('/api/products', async (req, res) => {
  const conditions = ['p.active = TRUE', '(p.category_id IS NULL OR category.active = TRUE)'];
  const parameters = [];

  function addParameter(value) {
    parameters.push(value);
    return '$' + parameters.length;
  }

  const search = String(req.query.q || '').trim().toLowerCase();
  const categorySlug = String(req.query.category || '').trim().toLowerCase();
  const collectionSlug = String(req.query.collection || '').trim().toLowerCase();

  for (const [parameter, column] of [
    ['featured', 'p.featured'],
    ['bestSeller', 'p.best_seller'],
    ['newArrival', 'p.new_arrival']
  ]) {
    if (req.query[parameter] === 'true') conditions.push(`${column} = TRUE`);
  }

  const priceFilters = [];
  for (const key of ['minPrice', 'maxPrice']) {
    if (req.query[key] === undefined || req.query[key] === '') continue;
    const value = Number(req.query[key]);
    if (!Number.isSafeInteger(value) || value < 0) {
      return res.status(400).json({ error:'Enter a valid price filter.' });
    }
    priceFilters.push(value);
  }

  if (search) {
    const pattern = `%${search}%`;
    conditions.push(`(
      lower(p.name) LIKE ${addParameter(pattern)}
      OR lower(p.description) LIKE ${addParameter(pattern)}
      OR lower(p.category) LIKE ${addParameter(pattern)}
    )`);
  }

  if (categorySlug) {
    conditions.push(`category.slug = ${addParameter(categorySlug)} AND category.active = TRUE`);
  }

  if (collectionSlug) {
    conditions.push(`EXISTS (
      SELECT 1 FROM product_collections pc
      JOIN collections collection ON collection.id = pc.collection_id
      WHERE pc.product_id = p.id
        AND collection.slug = ${addParameter(collectionSlug)}
        AND collection.active = TRUE
    )`);
  }

  if (req.query.minPrice !== undefined && req.query.minPrice !== '') {
    conditions.push(`COALESCE(p.discount_price, p.price) >= ${addParameter(priceFilters[0])}`);
  }

  if (req.query.maxPrice !== undefined && req.query.maxPrice !== '') {
    const maxIndex = req.query.minPrice !== undefined && req.query.minPrice !== '' ? 1 : 0;
    conditions.push(`COALESCE(p.discount_price, p.price) <= ${addParameter(priceFilters[maxIndex])}`);
  }

  const sortOptions = {
    newest:'p.created_at DESC, p.id DESC',
    price_asc:'COALESCE(p.discount_price, p.price) ASC, p.id ASC',
    price_desc:'COALESCE(p.discount_price, p.price) DESC, p.id ASC',
    popular:'(SELECT COALESCE(SUM(oi.quantity), 0) FROM order_items oi WHERE oi.product_id = p.id) DESC, p.id ASC',
    featured:'p.featured DESC, p.id ASC'
  };

  const sort = String(req.query.sort || '');
  const orderBy = sortOptions[sort] || 'p.id ASC';
  const limit = req.query.limit === undefined ? 100 : Number(req.query.limit);
  const offset = req.query.offset === undefined ? 0 : Number(req.query.offset);

  if (!Number.isInteger(limit) || limit < 1 || limit > 100 ||
      !Number.isInteger(offset) || offset < 0 || offset > 100000) {
    return res.status(400).json({ error:'Enter valid catalog pagination values.' });
  }

  parameters.push(limit, offset);

  try {
    const result = await database.query(
      `
        SELECT p.*, category.slug AS category_slug
        FROM products p
        LEFT JOIN categories category ON category.id = p.category_id
        WHERE ${conditions.join(' AND ')}
        ORDER BY ${orderBy}
        LIMIT $${parameters.length - 1}
        OFFSET $${parameters.length}
      `,
      parameters
    );

    res.set('Cache-Control', 'public, max-age=15, stale-while-revalidate=45');
    return res.json(await publicProducts(result.rows));
  } catch (error) {
    console.error('Product catalog could not be loaded:', error.message);
    return res.status(500).json({ error:'Could not load products.' });
  }
});

app.get('/api/categories', async (_req, res) => {
  res.set('Cache-Control', 'public, max-age=30, stale-while-revalidate=60');
  try {
    const result = await database.query(`
      SELECT category.*, COUNT(product.id)::INTEGER AS product_count
      FROM categories category
      LEFT JOIN products product
        ON product.category_id = category.id AND product.active = TRUE
      WHERE category.active = TRUE
      GROUP BY category.id
      ORDER BY category.name
    `);

    return res.json(result.rows.map(category => ({
      id:category.id, name:category.name, slug:category.slug,
      description:category.description, image:category.image_path,
      productCount:category.product_count
    })));
  } catch (error) {
    console.error('Categories could not be loaded:', error.message);
    return res.status(500).json({ error:'Could not load categories.' });
  }
});

app.get('/api/categories/:slug', async (req, res) => {
  try {
    const categoryResult = await database.query(
      'SELECT * FROM categories WHERE slug = $1 AND active = TRUE',
      [req.params.slug]
    );

    const category = categoryResult.rows[0];
    if (!category) return res.status(404).json({ error:'Category not found.' });

    const productsResult = await database.query(
      'SELECT * FROM products WHERE category_id = $1 AND active = TRUE ORDER BY id',
      [category.id]
    );

    return res.json({
      id:category.id, name:category.name, slug:category.slug,
      description:category.description, image:category.image_path,
      products:await Promise.all(productsResult.rows.map(row => publicProduct(row)))
    });
  } catch (error) {
    console.error('Category products could not be loaded:', error.message);
    return res.status(500).json({ error:'Could not load category products.' });
  }
});

app.get('/api/collections', async (_req, res) => {
  res.set('Cache-Control', 'public, max-age=30, stale-while-revalidate=60');
  try {
    const result = await database.query(`
      SELECT collection.*, COUNT(CASE
        WHEN product.id IS NOT NULL
          AND (product.category_id IS NULL OR category.active = TRUE)
        THEN product.id
      END)::INTEGER AS product_count
      FROM collections collection
      LEFT JOIN product_collections pc ON pc.collection_id = collection.id
      LEFT JOIN products product
        ON product.id = pc.product_id AND product.active = TRUE
      LEFT JOIN categories category ON category.id = product.category_id
      WHERE collection.active = TRUE
      GROUP BY collection.id
      ORDER BY collection.name
    `);

    return res.json(result.rows.map(collection => ({
      id:collection.id, name:collection.name, slug:collection.slug,
      description:collection.description, image:collection.image_path,
      productCount:collection.product_count
    })));
  } catch (error) {
    console.error('Collections could not be loaded:', error.message);
    return res.status(500).json({ error:'Could not load collections.' });
  }
});

app.get('/api/collections/:slug', async (req, res) => {
  try {
    const collectionResult = await database.query(
      'SELECT * FROM collections WHERE slug = $1 AND active = TRUE',
      [req.params.slug]
    );

    const collection = collectionResult.rows[0];
    if (!collection) return res.status(404).json({ error:'Collection not found.' });

    const productsResult = await database.query(
      `
        SELECT product.*
        FROM products product
        JOIN product_collections pc ON pc.product_id = product.id
        LEFT JOIN categories category ON category.id = product.category_id
        WHERE pc.collection_id = $1
          AND product.active = TRUE
          AND (product.category_id IS NULL OR category.active = TRUE)
        ORDER BY product.id
      `,
      [collection.id]
    );

    return res.json({
      id:collection.id, name:collection.name, slug:collection.slug,
      description:collection.description, image:collection.image_path,
      products:await Promise.all(productsResult.rows.map(row => publicProduct(row)))
    });
  } catch (error) {
    console.error('Collection products could not be loaded:', error.message);
    return res.status(500).json({ error:'Could not load collection products.' });
  }
});

app.get('/api/payment-methods', async (_req, res) => {
  try {
    const config = await safepayConfiguration();
    return res.json({
      safepay: Boolean(config.apiSecret && config.merchantKey && config.webhookSecret)
    });
  } catch {
    return res.json({ safepay: false });
  }
});

app.get('/api/shipping-configuration', async (_req, res) => {
  try {
    res.json(await shippingConfiguration());
  } catch (error) {
    console.error('Could not read shipping configuration:', error.message);
    res.status(503).json({
      error: 'Shipping details are temporarily unavailable. Please try again later.'
    });
  }
});

async function reviewEligibility(userId, productId) {
  if (!userId) {
    return { canReview:false, reason:'Sign in and purchase this item to submit a verified review.' };
  }

  const existingResult = await database.query(
    'SELECT status FROM product_reviews WHERE user_id = $1 AND product_id = $2',
    [userId, productId]
  );
  const existing = existingResult.rows[0];

  if (existing && existing.status !== 'rejected') {
    return {
      canReview:false,
      reason:existing.status === 'pending'
        ? 'Your review is awaiting moderation.'
        : 'You have already reviewed this item.'
    };
  }

  const orderResult = await database.query(
    `
      SELECT orders.id
      FROM orders
      JOIN order_items ON order_items.order_id = orders.id
      WHERE orders.user_id = $1
        AND order_items.product_id = $2
        AND (
          orders.payment_status = 'paid'
          OR (orders.payment_method = 'cod' AND orders.status != 'cancelled')
        )
      ORDER BY orders.created_at DESC
      LIMIT 1
    `,
    [userId, productId]
  );

  const order = orderResult.rows[0];

  return order
    ? {
        canReview:true,
        reason:existing ? 'Update your rejected review and resubmit it.' : '',
        orderId:order.id
      }
    : {
        canReview:false,
        reason:'A completed purchase is required before reviewing this item.'
      };
}

app.get('/api/products/:slug', softAuth, async (req, res) => {
  try {
    const productResult = await database.query(
      `
        SELECT product.*
        FROM products product
        LEFT JOIN categories category ON category.id = product.category_id
        WHERE product.slug = $1
          AND product.active = TRUE
          AND (product.category_id IS NULL OR category.active = TRUE)
      `,
      [req.params.slug]
    );

    const row = productResult.rows[0];
    if (!row) return res.status(404).json({ error:'Product not found' });

    const [reviewsResult, summaryResult] = await Promise.all([
      database.query(
        `
          SELECT rating, title, body, created_at
          FROM product_reviews
          WHERE product_id = $1 AND status = 'approved'
          ORDER BY created_at DESC
          LIMIT 100
        `,
        [row.id]
      ),
      database.query(
        `
          SELECT COUNT(*) AS count, AVG(rating) AS average
          FROM product_reviews
          WHERE product_id = $1 AND status = 'approved'
        `,
        [row.id]
      )
    ]);

    const summary = summaryResult.rows[0];
    const reviewCount = Number(summary.count);

    const eligibility = await reviewEligibility(req.user?.id, row.id);

    res.json({
      ...await publicProduct(row),
      reviews:reviewsResult.rows,
      rating:reviewCount ? Number(Number(summary.average).toFixed(1)) : null,
      reviewCount,
      canReview:eligibility.canReview,
      reviewMessage:eligibility.reason
    });
  } catch (error) {
    console.error('Product details could not be loaded:', error.message);
    res.status(500).json({ error:'Could not load product details.' });
  }
});

app.post('/api/products/:id/reviews', requireAuth, async (req, res) => {
  const productId = Number(req.params.id);
  const rating = Number(req.body.rating);
  const title = String(req.body.title || '').trim();
  const body = String(req.body.body || '').trim();

  if (!Number.isInteger(productId) || productId < 1 ||
      !Number.isInteger(rating) || rating < 1 || rating > 5 ||
      title.length < 3 || title.length > 100 ||
      body.length < 10 || body.length > 2000) {
    return res.status(400).json({
      error:'Provide a rating from 1 to 5, a title, and a review of 10 to 2,000 characters.'
    });
  }

  try {
    const productResult = await database.query(
      'SELECT id FROM products WHERE id = $1 AND active = TRUE',
      [productId]
    );

    if (!productResult.rows[0]) {
      return res.status(404).json({ error:'Product not found.' });
    }

    const eligibility = await reviewEligibility(req.user.id, productId);
    if (!eligibility.canReview) {
      return res.status(403).json({ error:eligibility.reason });
    }

    const existingResult = await database.query(
      'SELECT id, status FROM product_reviews WHERE user_id = $1 AND product_id = $2',
      [req.user.id, productId]
    );

    const existing = existingResult.rows[0];
    if (existing && existing.status !== 'rejected') {
      return res.status(409).json({
        error:'A review for this product has already been submitted.'
      });
    }

    const now = new Date().toISOString();

    if (existing) {
      await database.query(
        `
          UPDATE product_reviews
          SET order_id = $1,
              rating = $2,
              title = $3,
              body = $4,
              status = 'pending',
              updated_at = $5
          WHERE id = $6 AND user_id = $7
        `,
        [eligibility.orderId, rating, title, body, now, existing.id, req.user.id]
      );

      return res.json({
        reviewId:existing.id,
        status:'pending',
        message:'Your updated review was sent for moderation.'
      });
    }

    const insertResult = await database.query(
      `
        INSERT INTO product_reviews
          (product_id, user_id, order_id, rating, title, body, status, created_at, updated_at)
        VALUES ($1, $2, $3, $4, $5, $6, 'pending', $7, $7)
        RETURNING id
      `,
      [productId, req.user.id, eligibility.orderId, rating, title, body, now]
    );

    return res.status(201).json({
      reviewId:insertResult.rows[0].id,
      status:'pending',
      message:'Thank you. Your verified review is awaiting moderation.'
    });
  } catch (error) {
    if (error.code === '23505') {
      return res.status(409).json({
        error:'A review for this product has already been submitted.'
      });
    }

    console.error('Review submission failed:', error.message);
    return res.status(500).json({ error:'Could not submit this review.' });
  }
});


app.post('/api/coupons/validate', requireCart, optionalAuth, async (req, res) => {
  if (await isAuthActionRateLimited(`coupon:${clientIp(req)}`, 20, 15 * 60 * 1000)) {
    return res.status(429).json({
      error: 'Too many discount attempts. Please try again later.'
    });
  }

  const code = String(req.body.code || '').trim();
  const email = String(req.body.email || req.user?.email || '')
    .trim()
    .toLowerCase();

  if (!code || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return res.status(400).json({
      error: 'Enter your email and a discount code.'
    });
  }

  const items = await getCart(req.cartId);

  if (!items.length) {
    return res.status(400).json({
      error: 'Add an item to your bag before applying a discount.'
    });
  }

  const subtotal = items.reduce(
    (sum, item) => sum + Number(item.price) * Number(item.quantity),
    0
  );

  const result = await evaluateCoupon(
    code,
    subtotal,
    req.user?.id || null,
    email
  );

  if (!result) {
    return res.status(400).json({
      error: 'This discount code is invalid, expired, used, or not applicable to this order.'
    });
  }

  res.json({
    code: result.coupon.code,
    discount: result.discount,
    subtotal,
    totalBeforeShipping: subtotal - result.discount
  });
});


app.get('/api/cart', requireCart, async (req, res) => {
  res.json(await getCart(req.cartId));
});

app.post('/api/cart', requireCart, async (req, res) => {
  const id = Number(req.body.id);
  const quantity = Number(req.body.quantity || 1);

  if (!Number.isInteger(id) || !Number.isInteger(quantity) || quantity < 1) {
    return res.status(400).json({ error: 'Choose a valid product quantity.' });
  }

  const productResult = await database.query(
    'SELECT id, stock FROM products WHERE id = $1 AND active = TRUE',
    [id]
  );
  const product = productResult.rows[0];

  if (!product) return res.status(404).json({ error: 'Product not found.' });

  const currentResult = await database.query(
    'SELECT quantity FROM cart_items WHERE cart_id = $1 AND product_id = $2',
    [req.cartId, id]
  );
  const current = currentResult.rows[0];

  const updatedQuantity = (current?.quantity || 0) + quantity;

  if (updatedQuantity > product.stock) {
    return res.status(409).json({ error: 'There is not enough stock for that quantity.' });
  }

  await database.query(`
    INSERT INTO cart_items (cart_id, product_id, quantity)
    VALUES ($1, $2, $3)
    ON CONFLICT (cart_id, product_id)
    DO UPDATE SET quantity = EXCLUDED.quantity
  `, [req.cartId, id, updatedQuantity]);

  res.status(201).json(await getCart(req.cartId));
});

app.patch('/api/cart/:id', requireCart, async (req, res) => {
  const productId = Number(req.params.id);
  const quantity = Number(req.body.quantity);

  if (!Number.isInteger(quantity) || quantity < 1) {
    return res.status(400).json({ error: 'Quantity must be a positive whole number.' });
  }

  const productResult = await database.query(
    'SELECT stock FROM products WHERE id = $1 AND active = TRUE',
    [productId]
  );
  const product = productResult.rows[0];

  if (!product) return res.status(404).json({ error: 'Product not found.' });

  if (quantity > product.stock) {
    return res.status(409).json({ error: 'There is not enough stock for that quantity.' });
  }

  const result = await database.query(
    'UPDATE cart_items SET quantity = $1 WHERE cart_id = $2 AND product_id = $3',
    [quantity, req.cartId, productId]
  );

  if (!result.rowCount) {
    return res.status(404).json({ error: 'Cart item not found.' });
  }

  res.json(await getCart(req.cartId));
});

app.delete('/api/cart/:id', requireCart, async (req, res) => {
  await database.query(
    'DELETE FROM cart_items WHERE cart_id = $1 AND product_id = $2',
    [req.cartId, Number(req.params.id)]
  );

  res.json(await getCart(req.cartId));
});

app.get('/api/wishlist', requireCart, async (req, res) => {
  const result = await database.query(
    'SELECT product_id FROM wishlist_items WHERE cart_id = $1 ORDER BY product_id',
    [req.cartId]
  );

  res.json(result.rows.map(row => row.product_id));
});

app.post('/api/wishlist/toggle', requireCart, async (req, res) => {
  const productId = Number(req.body.id);

  const productResult = await database.query(
    'SELECT id FROM products WHERE id = $1 AND active = TRUE',
    [productId]
  );

  if (!productResult.rows[0]) {
    return res.status(404).json({ error: 'Product not found.' });
  }

  const existingResult = await database.query(
    'SELECT product_id FROM wishlist_items WHERE cart_id = $1 AND product_id = $2',
    [req.cartId, productId]
  );

  if (existingResult.rows[0]) {
    await database.query(
      'DELETE FROM wishlist_items WHERE cart_id = $1 AND product_id = $2',
      [req.cartId, productId]
    );
  } else {
    await database.query(
      'INSERT INTO wishlist_items (cart_id, product_id) VALUES ($1, $2)',
      [req.cartId, productId]
    );
  }

  const result = await database.query(
    'SELECT product_id FROM wishlist_items WHERE cart_id = $1 ORDER BY product_id',
    [req.cartId]
  );

  res.json(result.rows.map(row => row.product_id));
});

app.post('/api/wishlist/move-to-cart', requireCart, async (req, res) => {
  const productId = Number(req.body.id);

  if (!Number.isInteger(productId) || productId < 1) {
    return res.status(400).json({ error: 'Choose a valid product.' });
  }

  const client = await database.connect();

  try {
    await client.query('BEGIN');

    const savedResult = await client.query(
      'SELECT product_id FROM wishlist_items WHERE cart_id = $1 AND product_id = $2 FOR UPDATE',
      [req.cartId, productId]
    );

    if (!savedResult.rows[0]) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'That product is no longer in your wishlist.' });
    }

    const productResult = await client.query(`
      SELECT product.id, product.stock
      FROM products product
      LEFT JOIN categories category ON category.id = product.category_id
      WHERE product.id = $1
        AND product.active = TRUE
        AND (product.category_id IS NULL OR category.active = TRUE)
      FOR UPDATE OF product
    `, [productId]);

    const product = productResult.rows[0];

    if (!product) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Product not found.' });
    }

    const currentResult = await client.query(
      'SELECT quantity FROM cart_items WHERE cart_id = $1 AND product_id = $2',
      [req.cartId, productId]
    );
    const current = currentResult.rows[0];

    const quantity = (current?.quantity || 0) + 1;

    if (quantity > product.stock) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'There is not enough stock for that quantity.' });
    }

    await client.query(`
      INSERT INTO cart_items (cart_id, product_id, quantity)
      VALUES ($1, $2, $3)
      ON CONFLICT (cart_id, product_id)
      DO UPDATE SET quantity = EXCLUDED.quantity
    `, [req.cartId, productId, quantity]);

    await client.query(
      'DELETE FROM wishlist_items WHERE cart_id = $1 AND product_id = $2',
      [req.cartId, productId]
    );

    await client.query('COMMIT');

    return res.json(await getCart(req.cartId));
  } catch (error) {
    try {
      await client.query('ROLLBACK');
    } catch {
      // Transaction may already have been rolled back.
    }

    console.error('Wishlist move failed:', error.message);
    return res.status(500).json({ error: 'Could not move that product to your bag.' });
  } finally {
    client.release();
  }
});

// Shared (database-backed) limiter with an in-memory fallback; see backend/lib/rate-limiter.js.
const rateLimiter = createRateLimiter({ query: (sql, params) => database.query(sql, params) });
async function isAuthActionRateLimited(key, maxAttempts, windowMs) {
  return rateLimiter.isLimited(key, maxAttempts, windowMs);
}

async function issueAccountActionToken(user, purpose) {
  const token = crypto.randomBytes(32).toString('hex');
  const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
  const createdAt = new Date();
  const expiresAt = new Date(
    createdAt.getTime() + (purpose === 'password_reset' ? 30 : 60) * 60 * 1000
  ).toISOString();

  const client = await database.connect();

  try {
    await client.query('BEGIN');

    await client.query(
      'DELETE FROM account_action_tokens WHERE expires_at <= $1',
      [createdAt.toISOString()]
    );

    await client.query(
      'DELETE FROM account_action_tokens WHERE user_id = $1 AND purpose = $2',
      [user.id, purpose]
    );

    await client.query(`
      INSERT INTO account_action_tokens
        (token_hash, user_id, purpose, expires_at, created_at)
      VALUES ($1, $2, $3, $4, $5)
    `, [tokenHash, user.id, purpose, expiresAt, createdAt.toISOString()]);

    await client.query('COMMIT');
  } catch (error) {
    try { await client.query('ROLLBACK'); } catch {}
    console.error('Could not store account action token:', error.message);
    return 'failed';
  } finally {
    client.release();
  }

  const page = purpose === 'email_verification' ? 'verify-email.html' : 'password-reset.html';
  let actionUrl;

  try {
    actionUrl = `${publicSiteOrigin()}/${page}?token=${encodeURIComponent(token)}`;
  } catch (error) {
    console.error('Could not create account action link:', error.message);
    return 'failed';
  }

  const verification = purpose === 'email_verification';

  return sendEmailWithStatus({
    to: user.email,
    subject: verification ? 'Verify your gallery account' : 'Reset your gallery password',
    text: verification
      ? `Hello ${user.name}, verify your email address using this link: ${actionUrl}\n\nThis link expires in one hour.`
      : `Hello ${user.name}, reset your password using this link: ${actionUrl}\n\nThis link expires in 30 minutes. If you did not request this, you can ignore this email.`,
    html: verification
      ? `<p>Hello ${escapeHtml(user.name)},</p><p><a href="${escapeHtml(actionUrl)}">Verify your email address</a></p><p>This link expires in one hour.</p>`
      : `<p>Hello ${escapeHtml(user.name)},</p><p><a href="${escapeHtml(actionUrl)}">Reset your password</a></p><p>This link expires in 30 minutes. If you did not request this, you can ignore this email.</p>`
  }, verification ? 'Email verification' : 'Password reset');
}

app.post('/api/auth/email-verification/request', requireAuth, async (req, res) => {
  if (req.user.email_verified) return res.json({ emailStatus: 'already_verified' });

  if (await isAuthActionRateLimited(`verify:${req.user.id}`, 3, 60 * 60 * 1000)) {
    return res.status(429).json({ error: 'Please wait before requesting another verification email.' });
  }

  const emailStatus = await issueAccountActionToken(req.user, 'email_verification');
  res.json({ emailStatus });
});

app.post('/api/auth/email-verification/confirm', async (req, res) => {
  const token = String(req.body.token || '');

  if (!/^[a-f0-9]{64}$/i.test(token)) {
    return res.status(400).json({ error: 'This verification link is invalid or expired.' });
  }

  if (await isAuthActionRateLimited(`verify-confirm:${clientIp(req)}`, 10, 15 * 60 * 1000)) {
    return res.status(429).json({ error: 'Too many attempts. Please try again later.' });
  }

  const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
  const client = await database.connect();

  try {
    await client.query('BEGIN');

    const consumed = await client.query(`
      DELETE FROM account_action_tokens
      WHERE token_hash = $1
        AND purpose = 'email_verification'
        AND expires_at > $2
      RETURNING user_id
    `, [tokenHash, new Date().toISOString()]);

    if (!consumed.rowCount) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'This verification link is invalid or expired.' });
    }

    await client.query(
      'UPDATE users SET email_verified = TRUE WHERE id = $1',
      [consumed.rows[0].user_id]
    );

    await client.query('COMMIT');
    return res.json({ verified: true });
  } catch (error) {
    try { await client.query('ROLLBACK'); } catch {}
    console.error('Email verification failed:', error.message);
    return res.status(500).json({ error: 'Could not verify this email. Please request a new link.' });
  } finally {
    client.release();
  }
});

app.post('/api/auth/password-reset/request', async (req, res) => {
  const email = String(req.body.email || '').trim().toLowerCase();

  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return res.status(400).json({ error: 'Enter a valid email address.' });
  }

  if (await isAuthActionRateLimited(`reset:${clientIp(req)}`, 5, 15 * 60 * 1000)) {
    return res.status(202).json({
      message: 'If an account exists for that email, reset instructions will be sent.'
    });
  }

  const result = await database.query(
    'SELECT id, name, email FROM users WHERE email = $1',
    [email]
  );

  const user = result.rows[0];
  if (user) await issueAccountActionToken(user, 'password_reset');

  res.status(202).json({
    message: 'If an account exists for that email, reset instructions will be sent.'
  });
});

app.post('/api/auth/password-reset/confirm', async (req, res) => {
  const token = String(req.body.token || '');
  const password = String(req.body.password || '');

  if (!/^[a-f0-9]{64}$/i.test(token) || password.length < 8 || password.length > 200) {
    return res.status(400).json({
      error: 'Use a valid reset link and a password of at least 8 characters.'
    });
  }

  if (await isAuthActionRateLimited(`reset-confirm:${clientIp(req)}`, 10, 15 * 60 * 1000)) {
    return res.status(429).json({ error: 'Too many attempts. Please try again later.' });
  }

  const tokenHash = crypto.createHash('sha256').update(token).digest('hex');

  const actionResult = await database.query(`
    SELECT token.user_id, user.name, user.email
    FROM account_action_tokens token
    JOIN users user ON user.id = token.user_id
    WHERE token.token_hash = $1
      AND token.purpose = 'password_reset'
      AND token.expires_at > $2
  `, [tokenHash, new Date().toISOString()]);

  const action = actionResult.rows[0];

  if (!action) {
    return res.status(400).json({ error: 'This reset link is invalid or expired.' });
  }

  const passwordHash = await bcrypt.hash(password, 12);
  const client = await database.connect();

  try {
    await client.query('BEGIN');

    const consumed = await client.query(`
      DELETE FROM account_action_tokens
      WHERE token_hash = $1
        AND purpose = 'password_reset'
        AND expires_at > $2
      RETURNING user_id
    `, [tokenHash, new Date().toISOString()]);

    if (!consumed.rowCount) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'This reset link is invalid or expired.' });
    }

    const result = await client.query(`
      UPDATE users
      SET password_hash = $1, auth_version = auth_version + 1
      WHERE id = $2
    `, [passwordHash, action.user_id]);

    if (!result.rowCount) {
      throw new Error('Reset account no longer exists.');
    }

    await client.query(
      'DELETE FROM account_action_tokens WHERE user_id = $1',
      [action.user_id]
    );

    await client.query('COMMIT');
  } catch (error) {
    try { await client.query('ROLLBACK'); } catch {}
    console.error('Password reset failed:', error.message);
    return res.status(500).json({
      error: 'Could not reset the password. Request a new link and try again.'
    });
  } finally {
    client.release();
  }

  await sendEmailWithStatus({
    to: action.email,
    subject: 'Your gallery password was changed',
    text: `Hello ${action.name}, the password for your gallery account was changed. If you did not make this change, contact the gallery.`,
    html: `<p>Hello ${escapeHtml(action.name)},</p><p>The password for your gallery account was changed. If you did not make this change, contact the gallery.</p>`
  }, 'Password-change notice');

  res.json({ message: 'Your password has been reset. Sign in with your new password.' });
});

app.post('/api/auth/register', async (req, res) => {
  const name = String(req.body.name || '').trim();
  const email = String(req.body.email || '').trim().toLowerCase();
  const password = String(req.body.password || '');
  const phone = String(req.body.phone || '').trim();

  if (await isAuthActionRateLimited(`register:${clientIp(req)}`, 10, 60 * 60 * 1000)) {
    return res.status(429).json({ error: 'Too many sign-up attempts. Please try again later.' });
  }

  if (!name || name.length > 100) {
    return res.status(400).json({ error: 'Enter your name (up to 100 characters).' });
  }
  if (email.length > 254 || !EMAIL_PATTERN.test(email)) {
    return res.status(400).json({ error: 'Enter a valid email address.' });
  }
  if (!/^[+()\d\s.-]{7,25}$/.test(phone) || phone.replace(/\D/g, '').length < 7) {
    return res.status(400).json({ error: 'Enter a valid phone number.' });
  }
  if (password.length < 8 || Buffer.byteLength(password, 'utf8') > 72) {
    return res.status(400).json({ error: 'Choose a password of 8 to 72 characters.' });
  }

  const passwordHash = await bcrypt.hash(password, 12);

  try {
    const result = await database.query(`
      INSERT INTO users
        (name, email, password_hash, phone, email_verified, created_at)
      VALUES ($1, $2, $3, $4, FALSE, $5)
      RETURNING id, name, email, phone, address, city, postal_code, country,
        role, email_verified, auth_version
    `, [name, email, passwordHash, phone, new Date().toISOString()]);

    const userRow = result.rows[0];
    const user = publicUser(userRow);
    const token = jwt.sign(
      { sub: user.id, email, ver: userRow.auth_version },
      JWT_SECRET,
      { expiresIn: '7d', algorithm: 'HS256' }
    );

    const emailStatus = await issueAccountActionToken(userRow, 'email_verification');
    const emailSent = emailStatus === 'sent';

    return res.status(201).json({ token, user, emailSent, emailStatus });
  } catch (error) {
    if (error.code === '23505') {
      return res.status(409).json({ error: 'An account with this email already exists.' });
    }

    console.error('Registration failed:', error.message);
    return res.status(500).json({ error: 'Could not create the account.' });
  }
});

app.post('/api/auth/login', async (req, res) => {
  const email = String(req.body.email || '').trim().toLowerCase();

  // Two limits: per address+email (stops guessing one account) and per address alone (stops
  // credential stuffing that rotates through many emails from one source).
  if (await isAuthActionRateLimited(`login:${clientIp(req)}:${email.slice(0, 254)}`, 10, 15 * 60 * 1000) ||
      await isAuthActionRateLimited(`login-ip:${clientIp(req)}`, 60, 15 * 60 * 1000)) {
    return res.status(429).json({ error: 'Too many sign-in attempts. Please try again in a few minutes.' });
  }

  const submittedPassword = String(req.body.password || '');
  if (submittedPassword.length > 1024) return res.status(401).json({ error: 'Invalid email or password.' });

  const result = await database.query(
    'SELECT * FROM users WHERE email = $1',
    [email]
  );
  const user = result.rows[0];

  // Always run one bcrypt comparison (against a dummy hash for unknown emails) so response time
  // does not reveal whether an account exists.
  const passwordMatches = await bcrypt.compare(submittedPassword, user ? user.password_hash : DUMMY_PASSWORD_HASH);
  if (!user || !passwordMatches) {
    return res.status(401).json({ error: 'Invalid email or password.' });
  }

  const token = jwt.sign(
    { sub: user.id, email: user.email, ver: user.auth_version },
    JWT_SECRET,
    { expiresIn: '7d', algorithm: 'HS256' }
  );

  res.json({ token, user: publicUser(user) });
});

app.get('/api/auth/me', requireAuth, (req, res) => {
  res.json({ user: publicUser(req.user) });
});

app.get('/api/account/orders', requireAuth, async (req, res) => {
  const result = await database.query(`
    SELECT id, subtotal, shipping, discount, coupon_code, total, status,
      payment_status, payment_method, tracking_number, created_at
    FROM orders
    WHERE user_id = $1
    ORDER BY created_at DESC
    LIMIT 100
  `, [req.user.id]);

  // One query for every order's items (was one query per order).
  const itemsByOrder = new Map();
  if (result.rows.length) {
    const itemsResult = await database.query(`
      SELECT order_id, product_name AS name, image_path AS image, quantity,
        unit_price AS price
      FROM order_items
      WHERE order_id = ANY($1::text[])
      ORDER BY id
    `, [result.rows.map(order => order.id)]);
    for (const { order_id: orderId, ...item } of itemsResult.rows) {
      if (!itemsByOrder.has(orderId)) itemsByOrder.set(orderId, []);
      itemsByOrder.get(orderId).push(item);
    }
  }
  const orders = result.rows.map(order => ({ ...order, items: itemsByOrder.get(order.id) || [] }));

  res.json({ orders });
});

app.get('/api/account/orders/:id', requireAuth, async (req, res) => {
  const result = await database.query(`
    SELECT id, total, subtotal, shipping, discount, coupon_code, status,
      payment_status, payment_method, tracking_number, customer_json, created_at
    FROM orders
    WHERE id = $1 AND user_id = $2
  `, [req.params.id, req.user.id]);

  const order = result.rows[0];

  if (!order) return res.status(404).json({ error: 'Order not found.' });

  const itemsResult = await database.query(`
    SELECT product_name AS name, image_path AS image, quantity,
      unit_price AS price
    FROM order_items
    WHERE order_id = $1
    ORDER BY id
  `, [order.id]);

  const customer = typeof order.customer_json === 'string'
    ? JSON.parse(order.customer_json)
    : order.customer_json;

  res.json({
    order: {
      ...order,
      customer,
      items: itemsResult.rows
    }
  });
});

// Signed-in password change. Requires the current password, invalidates every other session
// (auth_version + 1) and returns a fresh token for this device.
app.post('/api/auth/change-password', requireAuth, async (req, res) => {
  if (await isAuthActionRateLimited(`change-password:${req.user.id}`, 5, 15 * 60 * 1000)) {
    return res.status(429).json({ error: 'Too many attempts. Please try again in a few minutes.' });
  }

  const currentPassword = String(req.body.currentPassword || '');
  const newPassword = String(req.body.newPassword || '');

  if (newPassword.length < 8 || Buffer.byteLength(newPassword, 'utf8') > 72) {
    return res.status(400).json({ error: 'Choose a new password of 8 to 72 characters.' });
  }
  if (newPassword === currentPassword) {
    return res.status(400).json({ error: 'Choose a new password that is different from the current one.' });
  }

  const stored = (await database.query('SELECT password_hash FROM users WHERE id = $1', [req.user.id])).rows[0];
  if (!stored || !currentPassword || currentPassword.length > 1024 ||
      !(await bcrypt.compare(currentPassword, stored.password_hash))) {
    return res.status(400).json({ error: 'Your current password is incorrect.' });
  }

  const newHash = await bcrypt.hash(newPassword, 12);
  const updated = await database.query(
    'UPDATE users SET password_hash = $1, auth_version = auth_version + 1 WHERE id = $2 RETURNING id, email, auth_version',
    [newHash, req.user.id]
  );
  const row = updated.rows[0];
  const token = jwt.sign({ sub: row.id, email: row.email, ver: row.auth_version }, JWT_SECRET, { expiresIn: '7d', algorithm: 'HS256' });
  return res.json({ message: 'Your password has been changed. Other devices have been signed out.', token });
});

app.put('/api/auth/profile', requireAuth, async (req, res) => {
  const name = String(req.body.name || '').trim();
  const email = String(req.body.email || '').trim().toLowerCase();
  const phone = String(req.body.phone || '').trim();
  const address = String(req.body.address || '').trim();
  const city = String(req.body.city || '').trim();
  const postalCode = String(req.body.postalCode || '').trim();
  const country = String(req.body.country || '').trim();

  if (!name || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !phone) {
    return res.status(400).json({
      error: 'Name, a valid email, and phone number are required.'
    });
  }
  if (name.length > 100 || email.length > 254 || !/^[+()\d\s.-]{7,25}$/.test(phone) ||
      address.length > 300 || city.length > 100 || postalCode.length > 30 || country.length > 100) {
    return res.status(400).json({ error: 'One of the details is too long or not in a valid format.' });
  }

  const emailChanged = email !== req.user.email;
  const currentPassword = String(req.body.currentPassword || '');

  if (emailChanged) {
    // The password check below is a guessing oracle for anyone holding a stolen token, so limit it.
    if (await isAuthActionRateLimited(`profile-password:${req.user.id}`, 10, 15 * 60 * 1000)) {
      return res.status(429).json({ error: 'Too many attempts. Please try again in a few minutes.' });
    }
    const storedResult = await database.query(
      'SELECT password_hash FROM users WHERE id = $1',
      [req.user.id]
    );
    const stored = storedResult.rows[0];

    if (!stored || !currentPassword ||
        !(await bcrypt.compare(currentPassword, stored.password_hash))) {
      return res.status(400).json({
        error: 'Enter your current password to change your email address.'
      });
    }
  }

  try {
    await database.query(`
      UPDATE users
      SET name = $1,
          email = $2,
          phone = $3,
          address = $4,
          city = $5,
          postal_code = $6,
          country = $7,
          email_verified = CASE WHEN $8 THEN FALSE ELSE email_verified END,
          auth_version = auth_version + CASE WHEN $8 THEN 1 ELSE 0 END
      WHERE id = $9
    `, [
      name, email, phone, address, city, postalCode,
      country || 'Pakistan', emailChanged, req.user.id
    ]);

    const userResult = await database.query(`
      SELECT id, name, email, phone, address, city, postal_code, country,
        role, email_verified, auth_version
      FROM users
      WHERE id = $1
    `, [req.user.id]);

    const userRow = userResult.rows[0];

    if (!userRow) {
      return res.status(404).json({ error: 'Account not found.' });
    }

    const user = publicUser(userRow);
    const response = { user };

    if (emailChanged) {
      response.token = jwt.sign(
        { sub: user.id, email: user.email, ver: userRow.auth_version },
        JWT_SECRET,
        { expiresIn: '7d', algorithm: 'HS256' }
      );

      response.emailStatus = await issueAccountActionToken(
        userRow,
        'email_verification'
      );
    }

    res.json(response);
  } catch (error) {
    if (error.code === '23505') {
      return res.status(409).json({ error: 'An account with this email already exists.' });
    }

    console.error('Profile update failed:', error.message);
    return res.status(500).json({ error: 'Could not update your account details.' });
  }
});

function addressFromRow(row) {
  return {
    id:row.id, label:row.label, name:row.name, phone:row.phone, address:row.address,
    city:row.city, postalCode:row.postal_code, country:row.country, isDefault:Boolean(row.is_default)
  };
}

function validateAddressInput(body) {
  const address = {
    label:String(body.label || '').trim(),
    name:String(body.name || '').trim(),
    phone:String(body.phone || '').trim(),
    address:String(body.address || '').trim(),
    city:String(body.city || '').trim(),
    postalCode:String(body.postalCode || '').trim(),
    country:String(body.country || '').trim()
  };
  if (!address.label || address.label.length > 50 || !address.name || address.name.length > 120 ||
      !address.phone || address.phone.length > 40 || !address.address || address.address.length > 300 ||
      !address.city || address.city.length > 100 || !address.postalCode || address.postalCode.length > 30 ||
      !address.country || address.country.length > 100) return null;
  return address;
}

app.get('/api/account/addresses', requireAuth, async (req, res) => {
  const result = await database.query(`
    SELECT * FROM customer_addresses
    WHERE user_id = $1
    ORDER BY is_default DESC, id
  `, [req.user.id]);

  res.json({ addresses: result.rows.map(addressFromRow) });
});

app.post('/api/account/addresses', requireAuth, async (req, res) => {
  const address = validateAddressInput(req.body);

  if (!address) {
    return res.status(400).json({
      error: 'Enter a label and complete valid delivery-address details.'
    });
  }

  const isRequestedDefault =
    req.body.isDefault === true || req.body.isDefault === 'true';

  const now = new Date().toISOString();
  const client = await database.connect();

  try {
    await client.query('BEGIN');

    // Serialize address creation for this account.
    await client.query(
      'SELECT id FROM users WHERE id = $1 FOR UPDATE',
      [req.user.id]
    );

    const countResult = await client.query(
      'SELECT COUNT(*) AS count FROM customer_addresses WHERE user_id = $1',
      [req.user.id]
    );

    const count = Number(countResult.rows[0].count);

    if (count >= 10) {
      await client.query('ROLLBACK');
      return res.status(409).json({
        error: 'You can save up to 10 delivery addresses.'
      });
    }

    const isDefault = isRequestedDefault || count === 0;

    if (isDefault) {
      await client.query(
        'UPDATE customer_addresses SET is_default = FALSE WHERE user_id = $1',
        [req.user.id]
      );
    }

    const result = await client.query(`
      INSERT INTO customer_addresses
        (user_id, label, name, phone, address, city, postal_code,
         country, is_default, created_at, updated_at)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
      RETURNING *
    `, [
      req.user.id, address.label, address.name, address.phone,
      address.address, address.city, address.postalCode,
      address.country, isDefault, now, now
    ]);

    await client.query('COMMIT');

    return res.status(201).json({
      address: addressFromRow(result.rows[0])
    });
  } catch (error) {
    try { await client.query('ROLLBACK'); } catch {}
    console.error('Address creation failed:', error.message);
    return res.status(500).json({
      error: 'Could not save this delivery address.'
    });
  } finally {
    client.release();
  }
});

app.put('/api/account/addresses/:id', requireAuth, async (req, res) => {
  const id = Number(req.params.id);
  const address = validateAddressInput(req.body);

  if (!Number.isInteger(id) || id < 1 || !address) {
    return res.status(400).json({
      error: 'Enter a valid address ID and complete delivery-address details.'
    });
  }

  const isDefault =
    req.body.isDefault === true || req.body.isDefault === 'true';

  const now = new Date().toISOString();
  const client = await database.connect();

  try {
    await client.query('BEGIN');

    await client.query(
      'SELECT id FROM users WHERE id = $1 FOR UPDATE',
      [req.user.id]
    );

    const existing = await client.query(
      'SELECT id FROM customer_addresses WHERE id = $1 AND user_id = $2 FOR UPDATE',
      [id, req.user.id]
    );

    if (!existing.rows[0]) {
      await client.query('ROLLBACK');
      return res.status(404).json({
        error: 'Delivery address not found.'
      });
    }

    if (isDefault) {
      await client.query(
        'UPDATE customer_addresses SET is_default = FALSE WHERE user_id = $1',
        [req.user.id]
      );
    }

    const result = await client.query(`
      UPDATE customer_addresses
      SET label = $1, name = $2, phone = $3, address = $4,
          city = $5, postal_code = $6, country = $7,
          is_default = $8, updated_at = $9
      WHERE id = $10 AND user_id = $11
      RETURNING *
    `, [
      address.label, address.name, address.phone, address.address,
      address.city, address.postalCode, address.country,
      isDefault, now, id, req.user.id
    ]);

    await client.query('COMMIT');

    return res.json({
      address: addressFromRow(result.rows[0])
    });
  } catch (error) {
    try { await client.query('ROLLBACK'); } catch {}
    console.error('Address update failed:', error.message);
    return res.status(500).json({
      error: 'Could not update this delivery address.'
    });
  } finally {
    client.release();
  }
});

app.delete('/api/account/addresses/:id', requireAuth, async (req, res) => {
  const id = Number(req.params.id);

  if (!Number.isInteger(id) || id < 1) {
    return res.status(400).json({ error: 'Invalid address ID.' });
  }

  const client = await database.connect();

  try {
    await client.query('BEGIN');

    await client.query(
      'SELECT id FROM users WHERE id = $1 FOR UPDATE',
      [req.user.id]
    );

    const existingResult = await client.query(
      'SELECT id, is_default FROM customer_addresses WHERE id = $1 AND user_id = $2 FOR UPDATE',
      [id, req.user.id]
    );

    const existing = existingResult.rows[0];

    if (!existing) {
      await client.query('ROLLBACK');
      return res.status(404).json({
        error: 'Delivery address not found.'
      });
    }

    await client.query(
      'DELETE FROM customer_addresses WHERE id = $1 AND user_id = $2',
      [id, req.user.id]
    );

    if (existing.is_default) {
      const next = await client.query(`
        SELECT id FROM customer_addresses
        WHERE user_id = $1
        ORDER BY id
        LIMIT 1
        FOR UPDATE
      `, [req.user.id]);

      if (next.rows[0]) {
        await client.query(
          'UPDATE customer_addresses SET is_default = TRUE WHERE id = $1',
          [next.rows[0].id]
        );
      }
    }

    await client.query('COMMIT');
    return res.json({ deleted: true });
  } catch (error) {
    try { await client.query('ROLLBACK'); } catch {}
    console.error('Address deletion failed:', error.message);
    return res.status(500).json({
      error: 'Could not delete this delivery address.'
    });
  } finally {
    client.release();
  }
});

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, character => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[character]));
}

async function safepayConfiguration() {
  const [apiSecret, merchantKey, webhookSecret, environment] = await Promise.all([
    getSetting('safepay_api_secret'),
    getSetting('safepay_merchant_key'),
    getSetting('safepay_webhook_secret'),
    getSetting('safepay_environment')
  ]);

  return {
    apiSecret: apiSecret || '',
    merchantKey: merchantKey || '',
    webhookSecret: webhookSecret || '',
    environment: environment || 'sandbox'
  };
}

function safepayClient(configuration) {
  const host = configuration.environment === 'sandbox'
    ? 'https://sandbox.api.getsafepay.com'
    : 'https://api.getsafepay.com';
  return Safepay(configuration.apiSecret, { authType:'secret', host, timeout:20000 });
}

async function releasePendingOrder(orderId, finalStatus) {
  const client = await database.connect();

  try {
    await client.query('BEGIN');

    const currentResult = await client.query(`
      SELECT payment_status, inventory_reserved
      FROM orders
      WHERE id = $1
      FOR UPDATE
    `, [orderId]);

    const current = currentResult.rows[0];

    if (!current || current.payment_status !== 'pending') {
      await client.query('COMMIT');
      return false;
    }

    const inventoryWasReserved = current.inventory_reserved === true;

    const update = await client.query(
      `
        UPDATE orders
        SET status = $1,
            payment_status = 'failed',
            inventory_reserved = FALSE,
            idempotency_key = $2
        WHERE id = $3
          AND payment_status = 'pending'
        RETURNING id
      `,
      [finalStatus, `closed-${orderId}`, orderId]
    );

    if (update.rowCount > 0) {
      if (inventoryWasReserved) {
        const items = await client.query(
          'SELECT product_id, quantity FROM order_items WHERE order_id = $1',
          [orderId]
        );

        for (const item of items.rows) {
          await client.query(
            'UPDATE products SET stock = stock + $1 WHERE id = $2',
            [item.quantity, item.product_id]
          );
        }
      }

      await client.query(
        'DELETE FROM coupon_redemptions WHERE order_id = $1',
        [orderId]
      );
    }

    await client.query('COMMIT');
    return update.rowCount > 0;
  } catch (error) {
    try {
      await client.query('ROLLBACK');
    } catch {
      // Transaction may already have been rolled back.
    }
    throw error;
  } finally {
    client.release();
  }
}

async function expirePendingCardOrders() {
  const cutoff = new Date(Date.now() - 30 * 60 * 1000).toISOString();

  const expired = await database.query(
    `
      SELECT id
      FROM orders
      WHERE payment_method = 'safepay'
        AND payment_status = 'pending'
        AND created_at < $1
    `,
    [cutoff]
  );

  for (const order of expired.rows) {
    await releasePendingOrder(order.id, 'payment_expired');
  }
}

app.post('/api/payments/safepay/checkout', requireCart, optionalAuth, async (req, res) => {
  try {
    await expirePendingCardOrders();
  } catch (error) {
    console.error('Could not expire pending Safepay orders:', error.message);
    return res.status(500).json({ error:'Could not prepare your order.' });
  }

  const required = ['name', 'email', 'phone', 'address', 'city', 'postalCode', 'country'];
  const customer = Object.fromEntries(
    required.map(field => [field, String(req.body[field] || '').trim()])
  );

  if (required.some(field => !customer[field] || customer[field].length > CHECKOUT_FIELD_LIMITS[field]) ||
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(customer.email)) {
    return res.status(400).json({
      error:'Enter valid details in all required checkout fields.'
    });
  }

  const idempotencyKey = String(req.get('idempotency-key') || '');

  if (!/^[a-zA-Z0-9-]{12,100}$/.test(idempotencyKey)) {
    return res.status(400).json({
      error:'Checkout session expired. Please reload checkout and try again.'
    });
  }

  let configuration;

  try {
    configuration = await safepayConfiguration();
  } catch (error) {
    console.error('Safepay configuration could not be decrypted.');
    return res.status(503).json({
      error:'Payment settings are unavailable. Contact the store administrator.'
    });
  }

  if (!configuration.apiSecret || !configuration.merchantKey || !configuration.webhookSecret) {
    return res.status(503).json({
      error:'Card payments are not configured yet. Choose cash on delivery or contact the store.'
    });
  }

  const duplicate = await database.query(
    'SELECT id, payment_status FROM orders WHERE idempotency_key = $1',
    [idempotencyKey]
  );

  if (duplicate.rows[0]) {
    return res.status(409).json({
      error:'This checkout was already started. Reload checkout and try again.'
    });
  }

  const orderId = 'TAG-' + crypto.randomUUID();
  const createdAt = new Date().toISOString();

  let order;
  let client;

  try {
    client = await database.connect();
    await client.query('BEGIN');

    const cartItemsResult = await client.query(`
      SELECT ci.product_id AS id, ci.quantity,
             p.name, COALESCE(p.discount_price, p.price) AS price, p.image_path AS image
      FROM cart_items ci
      JOIN products p ON p.id = ci.product_id
      WHERE ci.cart_id = $1
      ORDER BY ci.product_id
      FOR UPDATE OF ci, p
    `, [req.cartId]);

    const items = cartItemsResult.rows;

    if (!items.length) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error:'Your bag is empty.' });
    }

    for (const item of items) {
      const current = await client.query(
        'SELECT stock, active FROM products WHERE id = $1',
        [item.id]
      );

      const product = current.rows[0];

      if (!product || !product.active || item.quantity > product.stock) {
        await client.query('ROLLBACK');
        return res.status(409).json({
          error: item.name + ' is no longer available in that quantity.'
        });
      }
    }

    const subtotal = items.reduce(
      (sum, item) => sum + Number(item.price) * Number(item.quantity),
      0
    );

    const couponCode = String(req.body.couponCode || '').trim();

    const couponResult = couponCode
      ? await evaluateCoupon(
          couponCode,
          subtotal,
          req.user?.id || null,
          customer.email,
          undefined,
          { db: client, lock: true }
        )
      : null;

    if (couponCode && !couponResult) {
      await client.query('ROLLBACK');
      return res.status(409).json({
        error:'This discount code is no longer valid for this order. Remove it and try again.'
      });
    }

    const discount = couponResult?.discount || 0;
    let shipping;

    try {
      shipping = await calculateShipping(subtotal);
    } catch (error) {
      await client.query('ROLLBACK');
      console.error('Could not calculate card order shipping:', error.message);
      return res.status(503).json({
        error:'Shipping details are temporarily unavailable. Please try again later.'
      });
    }

    const total = subtotal - discount + shipping;

    await client.query(`
      INSERT INTO orders (
        id, idempotency_key, cart_id, user_id, customer_json,
        subtotal, shipping, discount, coupon_id, coupon_code,
        total, payment_method, status, payment_status, inventory_reserved, created_at
      )
      VALUES (
        $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11,
        'safepay', 'pending_payment', 'pending', TRUE, $12
      )
    `, [
      orderId,
      idempotencyKey,
      req.cartId,
      req.user?.id || null,
      JSON.stringify(customer),
      subtotal,
      shipping,
      discount,
      couponResult?.coupon.id || null,
      couponResult?.coupon.code || null,
      total,
      createdAt
    ]);

    if (couponResult) {
      await couponLib.redeemCoupon(client, {
        couponId: couponResult.coupon.id, orderId: orderId, userId: req.user?.id || null,
        email: customer.email, discount, createdAt: createdAt
      });
    }

    for (const item of items) {
      await client.query(`
        INSERT INTO order_items (
          order_id, product_id, product_name, image_path, quantity, unit_price
        )
        VALUES ($1, $2, $3, $4, $5, $6)
      `, [
        orderId,
        item.id,
        item.name,
        item.image,
        item.quantity,
        item.price
      ]);

      const stockUpdate = await client.query(`
        UPDATE products
        SET stock = stock - $1
        WHERE id = $2 AND active = TRUE AND stock >= $1
      `, [item.quantity, item.id]);

      if (stockUpdate.rowCount !== 1) {
        throw new Error('Insufficient stock for product ' + item.id);
      }
    }

    await client.query(
      'DELETE FROM cart_items WHERE cart_id = $1',
      [req.cartId]
    );

    await client.query('COMMIT');

    order = {
      id: orderId,
      items,
      subtotal,
      shipping,
      discount,
      couponCode: couponResult?.coupon.code || null,
      total
    };
  } catch (error) {
    if (client) {
      try { await client.query('ROLLBACK'); } catch {}
    }

    if (error.code === '23505') {
      return res.status(409).json({
        error:'This checkout was already started. Reload checkout and try again.'
      });
    }

    console.error('Card order reservation failed:', error.message);
    return res.status(500).json({
      error:'Could not prepare your order.'
    });
  } finally {
    if (client) client.release();
  }

  try {
    const safepay = safepayClient(configuration);

    const session = await safepay.payments.session.setup({
      merchant_api_key:configuration.merchantKey,
      intent:'CYBERSOURCE',
      mode:'payment',
      currency:'PKR',
      amount:order.total * 100
    });

    const tracker = session?.data?.tracker?.token;

    if (!tracker) {
      throw new Error('Safepay response did not include a tracker.');
    }

    const passport = await safepay.client.passport.create();
    const tbt = passport?.data?.token;

    if (!tbt) {
      throw new Error('Safepay response did not include checkout authorization.');
    }

    const baseUrl = String(
      process.env.PUBLIC_BASE_URL || 'http://localhost:3000'
    ).replace(/\/+$/, '');

    const checkoutUrl = safepay.checkout.createCheckoutUrl({
      env:configuration.environment,
      tracker,
      tbt,
      source:'hosted',
      order_id:order.id,
      redirect_url:baseUrl + '/checkout.html?payment=return&order=' + encodeURIComponent(order.id),
      cancel_url:baseUrl + '/checkout.html?payment=cancel&order=' + encodeURIComponent(order.id)
    });

    await database.query(
      'UPDATE orders SET safepay_tracker = $1 WHERE id = $2',
      [tracker, order.id]
    );

    return res.status(201).json({
      orderId:order.id,
      checkoutUrl
    });
  } catch (error) {
    try {
      await releasePendingOrder(order.id, 'payment_failed');
    } catch (releaseError) {
      console.error(
        'Could not release reserved inventory after payment setup failure:',
        releaseError.message
      );
    }

    const code = error?.statusCode || error?.status || error?.code || 'SAFEPAY_ERROR';

    console.error(
      'Safepay checkout could not be created (' +
      String(code).replace(/[^A-Z0-9_-]/gi, '').slice(0, 40) + ').'
    );

    return res.status(502).json({
      error:'Safepay could not start the card payment. Please try again or choose cash on delivery.'
    });
  }
});

app.get('/api/payments/orders/:id', async (req, res) => {
  try {
    await expirePendingCardOrders();
  } catch (error) {
    console.error('Could not expire pending Safepay orders:', error.message);
    return res.status(500).json({
      error:'Could not read payment status.'
    });
  }

  const result = await database.query(`
    SELECT id, status, payment_status
    FROM orders
    WHERE id = $1 AND payment_method = $2
  `, [req.params.id, 'safepay']);

  const order = result.rows[0];

  if (!order) {
    return res.status(404).json({ error:'Payment order not found.' });
  }

  return res.json({
    id:order.id,
    status:order.status,
    paymentStatus:order.payment_status
  });
});

app.post('/api/payments/orders/:id/cancel', async (req, res) => {
  const result = await database.query(`
    SELECT payment_method, payment_status
    FROM orders
    WHERE id = $1
  `, [req.params.id]);

  const order = result.rows[0];

  if (!order || order.payment_method !== 'safepay') {
    return res.status(404).json({ error:'Payment order not found.' });
  }

  if (order.payment_status === 'pending') {
    try {
      await releasePendingOrder(req.params.id, 'payment_cancelled');
    } catch (error) {
      console.error('Could not release inventory for cancelled payment:', error.message);
      return res.status(500).json({
        error:'Could not cancel this payment attempt.'
      });
    }
  }

  const updated = await database.query(
    'SELECT payment_status FROM orders WHERE id = $1',
    [req.params.id]
  );

  return res.json({
    ok:true,
    paymentStatus:updated.rows[0]?.payment_status
  });
});

async function markSafepayPaymentReceived(order) {
  const client = await database.connect();

  try {
    await client.query('BEGIN');

    const currentResult = await client.query(`
      SELECT payment_status, status, inventory_reserved
      FROM orders
      WHERE id = $1
      FOR UPDATE
    `, [order.id]);

    const current = currentResult.rows[0];

    if (!current || !['pending', 'failed'].includes(current.payment_status)) {
      await client.query('COMMIT');
      return null;
    }

    let orderStatus = 'confirmed';
    let inventoryReserved = current.inventory_reserved === true;

    if (current.status === 'cancelled') {
      orderStatus = 'payment_review';
      inventoryReserved = false;
    } else if (current.payment_status === 'pending') {
      if (!inventoryReserved) {
        orderStatus = 'payment_review';
      }
    } else {
      const itemsResult = await client.query(`
        SELECT product_id, quantity
        FROM order_items
        WHERE order_id = $1
        ORDER BY product_id
      `, [order.id]);

      const items = itemsResult.rows;
      let enoughStock = true;

      for (const item of items) {
        const productResult = await client.query(`
          SELECT stock
          FROM products
          WHERE id = $1
          FOR UPDATE
        `, [item.product_id]);

        const product = productResult.rows[0];

        if (!product || Number(product.stock) < Number(item.quantity)) {
          enoughStock = false;
          break;
        }
      }

      if (!enoughStock) {
        orderStatus = 'payment_review';
        inventoryReserved = false;
      } else {
        for (const item of items) {
          const stockUpdate = await client.query(`
            UPDATE products
            SET stock = stock - $1
            WHERE id = $2 AND stock >= $1
          `, [item.quantity, item.product_id]);

          if (stockUpdate.rowCount !== 1) {
            throw new Error('Stock changed while confirming payment.');
          }
        }

        inventoryReserved = true;
      }
    }

    const update = await client.query(`
      UPDATE orders
      SET payment_status = 'paid',
          status = $1,
          inventory_reserved = $2
      WHERE id = $3
        AND payment_status IN ('pending', 'failed')
    `, [orderStatus, inventoryReserved, order.id]);

    await client.query('COMMIT');

    return update.rowCount > 0 ? orderStatus : null;
  } catch (error) {
    try { await client.query('ROLLBACK'); } catch {}
    throw error;
  } finally {
    client.release();
  }
}

app.post('/api/webhooks/safepay', async (req, res) => {
  let configuration;

  try {
    configuration = await safepayConfiguration();
  } catch {
    return res.status(503).send('Webhook configuration unavailable.');
  }

  if (!configuration.webhookSecret || !Buffer.isBuffer(req.rawBody)) {
    return res.status(503).send('Webhook is not configured.');
  }

  const signature = String(req.get('x-sfpy-signature') || '');

  const expected = crypto
    .createHmac('sha512', configuration.webhookSecret)
    .update(req.rawBody)
    .digest();

    if (!/^[0-9a-fA-F]{128}$/.test(signature)) {
    return res.status(400).send('Invalid signature.');
  }

  const supplied = Buffer.from(signature, 'hex');

  if (supplied.length !== expected.length ||
      !crypto.timingSafeEqual(supplied, expected)) {
    return res.status(400).send('Invalid signature.');
  }

  let event;

  try {
    event = JSON.parse(req.rawBody.toString('utf8'));
  } catch {
    return res.status(400).send('Invalid event.');
  }

  const data = event?.data || {};
  const trackerValue = data.tracker?.token || data.tracker || data.tracker_id;
  const tracker = typeof trackerValue === 'string' ? trackerValue : '';

  if (!tracker || !['payment.succeeded', 'payment.failed'].includes(event.type)) {
    return res.sendStatus(200);
  }

  const orderResult = await database.query(
    'SELECT * FROM orders WHERE safepay_tracker = $1',
    [tracker]
  );

  const order = orderResult.rows[0];

  if (!order) {
    return res.sendStatus(200);
  }

    if (event.type === 'payment.succeeded') {
    if (
      data.amount === undefined ||
      !Number.isFinite(Number(data.amount)) ||
      Number(data.amount) !== Number(order.total) * 100
    ) {
      return res.status(400).send('Amount mismatch.');
    }

    if (String(data.currency || '').toUpperCase() !== 'PKR') {
      return res.status(400).send('Currency mismatch.');
    }
  } else if (
    data.amount !== undefined &&
    Number(data.amount) !== Number(order.total) * 100
  ) {
    return res.status(400).send('Amount mismatch.');
  }

  if (event.type === 'payment.failed') {
    if (order.payment_status !== 'pending') {
      return res.sendStatus(200);
    }

    try {
      await releasePendingOrder(order.id, 'payment_failed');
    } catch (error) {
      console.error('Could not release inventory for failed card payment:', error.message);
      return res.sendStatus(500);
    }

    return res.sendStatus(200);
  }

  let orderStatus;

  try {
    orderStatus = await markSafepayPaymentReceived(order);
  } catch (error) {
    console.error('Could not confirm Safepay payment:', error.message);
    return res.sendStatus(500);
  }

  if (!orderStatus) {
    return res.sendStatus(200);
  }

  const customer = typeof order.customer_json === 'string'
    ? JSON.parse(order.customer_json)
    : order.customer_json;

  const itemsResult = await database.query(`
    SELECT product_name AS name, quantity, unit_price AS price
    FROM order_items
    WHERE order_id = $1
  `, [order.id]);

  const items = itemsResult.rows;

  const itemLines = items.map(item =>
    item.name + ' × ' + item.quantity + ' — Rs. ' +
    (Number(item.price) * Number(item.quantity)).toLocaleString('en-PK')
  ).join('\n');

  const emailStatus = await sendEmailWithStatus({
    to:customer.email,
    subject: orderStatus === 'payment_review'
      ? 'Payment received - order requires review - The Assets Gallery'
      : 'Order ' + order.id + ' confirmed - The Assets Gallery',
    text:
      'Thank you for your order, ' + customer.name + '.\n\n' +
      itemLines +
      (order.discount
        ? '\nDiscount (' + order.coupon_code + '): -Rs. ' +
          Number(order.discount).toLocaleString('en-PK')
        : '') +
      '\nShipping: Rs. ' + Number(order.shipping).toLocaleString('en-PK') +
      '\n\nTotal: Rs. ' + Number(order.total).toLocaleString('en-PK') +
      '\nPayment: Card via Safepay' +
      (orderStatus === 'payment_review'
        ? '\nYour payment was received and our team will contact you shortly to confirm availability.'
        : ''),
    html:
      '<p>Thank you for your order, ' + escapeHtml(customer.name) + '.</p>' +
      '<p>Order <strong>' + escapeHtml(order.id) + '</strong></p>' +
      '<pre>' + escapeHtml(itemLines) + '</pre>' +
      (order.discount
        ? '<p>Discount (' + escapeHtml(order.coupon_code) + '): -Rs. ' +
          Number(order.discount).toLocaleString('en-PK') + '</p>'
        : '') +
      '<p>Shipping: Rs. ' + Number(order.shipping).toLocaleString('en-PK') + '</p>' +
      '<p>Total: Rs. ' + Number(order.total).toLocaleString('en-PK') + '</p>' +
      (orderStatus === 'payment_review'
        ? '<p>Your payment was received. Our team will contact you shortly to confirm availability.</p>'
        : '')
  }, 'Safepay order confirmation');

  await database.query(
    'UPDATE orders SET email_sent = $1 WHERE id = $2',
    [emailStatus === 'sent', order.id]
  );

  return res.sendStatus(200);
});

app.post('/api/orders', requireCart, optionalAuth, async (req, res) => {
  const required = ['name', 'email', 'phone', 'address', 'city', 'postalCode', 'country'];
  const customer = Object.fromEntries(
    required.map(field => [field, String(req.body[field] || '').trim()])
  );

  if (required.some(field => !customer[field] || customer[field].length > CHECKOUT_FIELD_LIMITS[field]) ||
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(customer.email)) {
    return res.status(400).json({
      error: 'Enter valid details in all required checkout fields.'
    });
  }

  if (!['cod', 'bank_transfer'].includes(req.body.paymentMethod)) {
    return res.status(400).json({
      error: 'Choose a supported payment method.'
    });
  }

  const idempotencyKey = String(req.get('idempotency-key') || '');

  if (!/^[a-zA-Z0-9-]{12,100}$/.test(idempotencyKey)) {
    return res.status(400).json({
      error: 'Checkout session expired. Please reload checkout and try again.'
    });
  }

  const existing = await database.query(`
    SELECT id, total, status, email_sent
    FROM orders
    WHERE idempotency_key = $1
  `, [idempotencyKey]);

  if (existing.rows[0]) {
    const duplicate = existing.rows[0];
    return res.json({
      ...duplicate,
      emailSent: Boolean(duplicate.email_sent),
      duplicate: true
    });
  }

  const orderId = `TAG-${crypto.randomUUID()}`;
  const createdAt = new Date().toISOString();
  const client = await database.connect();
  let order;

  try {
    await client.query('BEGIN');



    const cartItemsResult = await client.query(`
      SELECT ci.product_id AS id, ci.quantity,
             p.name, COALESCE(p.discount_price, p.price) AS price, p.image_path AS image
      FROM cart_items ci
      JOIN products p ON p.id = ci.product_id
      WHERE ci.cart_id = $1
      ORDER BY ci.product_id
      FOR UPDATE OF ci, p
    `, [req.cartId]);

    const items = cartItemsResult.rows;

    if (!items.length) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'Your bag is empty.' });
    }

    for (const item of items) {
      const current = await client.query(`
        SELECT stock, active
        FROM products
        WHERE id = $1
      `, [item.id]);

      const product = current.rows[0];

      if (!product || !product.active || item.quantity > product.stock) {
        await client.query('ROLLBACK');
        return res.status(409).json({
          error: `${item.name} is no longer available in that quantity.`
        });
      }
    }

    const subtotal = items.reduce(
      (sum, item) => sum + Number(item.price) * Number(item.quantity),
      0
    );

    const couponCode = String(req.body.couponCode || '').trim();
    const couponResult = couponCode
      ? await evaluateCoupon(
          couponCode,
          subtotal,
          req.user?.id || null,
          customer.email,
          undefined,
          { db: client, lock: true }
        )
      : null;

    if (couponCode && !couponResult) {
      await client.query('ROLLBACK');
      return res.status(409).json({
        error: 'This discount code is no longer valid for this order. Remove it and try again.'
      });
    }

    const discount = couponResult?.discount || 0;
    let shipping;

    try {
      shipping = await calculateShipping(subtotal);
    } catch (error) {
      await client.query('ROLLBACK');
      console.error('Could not calculate order shipping:', error.message);
      return res.status(503).json({
        error: 'Shipping details are temporarily unavailable. Please try again later.'
      });
    }

    const total = subtotal - discount + shipping;

    await client.query(`
      INSERT INTO orders (
        id, idempotency_key, cart_id, user_id, customer_json,
        subtotal, shipping, discount, coupon_id, coupon_code,
        total, payment_method, status, inventory_reserved, created_at
      )
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, 'confirmed', TRUE, $13)
    `, [
      orderId,
      idempotencyKey,
      req.cartId,
      req.user?.id || null,
      JSON.stringify(customer),
      subtotal,
      shipping,
      discount,
      couponResult?.coupon.id || null,
      couponResult?.coupon.code || null,
      total,
      req.body.paymentMethod,
      createdAt
    ]);

    if (couponResult) {
      await couponLib.redeemCoupon(client, {
        couponId: couponResult.coupon.id, orderId: orderId, userId: req.user?.id || null,
        email: customer.email, discount, createdAt: createdAt
      });
    }

    for (const item of items) {
      await client.query(`
        INSERT INTO order_items (
          order_id, product_id, product_name, image_path, quantity, unit_price
        )
        VALUES ($1, $2, $3, $4, $5, $6)
      `, [
        orderId,
        item.id,
        item.name,
        item.image,
        item.quantity,
        item.price
      ]);

      const stockUpdate = await client.query(`
        UPDATE products
        SET stock = stock - $1
        WHERE id = $2 AND active = TRUE AND stock >= $1
      `, [item.quantity, item.id]);

      if (stockUpdate.rowCount !== 1) {
        throw new Error(`Insufficient stock for product ${item.id}.`);
      }
    }

    await client.query(
      'DELETE FROM cart_items WHERE cart_id = $1',
      [req.cartId]
    );

    await client.query('COMMIT');

    order = {
      id: orderId,
      customer,
      items,
      subtotal,
      shipping,
      discount,
      couponCode: couponResult?.coupon.code || null,
      total,
      status: 'confirmed',
      createdAt
    };
  } catch (error) {
    try { await client.query('ROLLBACK'); } catch {}

    if (error.code === '23505') {
      try {
        const duplicate = await database.query(`
          SELECT id, total, status, email_sent
          FROM orders
          WHERE idempotency_key = $1
        `, [idempotencyKey]);

        if (duplicate.rows[0]) {
          const row = duplicate.rows[0];
          return res.json({
            ...row,
            emailSent: Boolean(row.email_sent),
            duplicate: true
          });
        }
      } catch (lookupError) {
        console.error('Could not check duplicate order:', lookupError.message);
      }

      return res.status(409).json({
        error: 'This checkout was already started. Reload checkout to begin again.'
      });
    }

    console.error('Order creation failed:', error.message);
    return res.status(500).json({
      error: 'Could not place your order. Please try again.'
    });
  } finally {
    client.release();
  }

  const itemLines = order.items.map(
    item => `${item.name} × ${item.quantity} — Rs. ${(Number(item.price) * Number(item.quantity)).toLocaleString('en-PK')}`
  ).join('\n');

  const emailStatus = await sendEmailWithStatus({
    to: customer.email,
    subject: `Order ${order.id} confirmed - The Assets Gallery`,
    text: `Thank you for your order, ${customer.name}.\n\n${itemLines}\n${order.discount ? `\nDiscount (${order.couponCode}): -Rs. ${order.discount.toLocaleString('en-PK')}` : ''}\nShipping: Rs. ${order.shipping.toLocaleString('en-PK')}\n\nTotal: Rs. ${order.total.toLocaleString('en-PK')}\nPayment: ${req.body.paymentMethod === 'cod' ? 'Cash on delivery' : 'Bank transfer'}`,
    html: `<p>Thank you for your order, ${escapeHtml(customer.name)}.</p><p>Order <strong>${order.id}</strong></p><pre>${escapeHtml(itemLines)}</pre>${order.discount ? `<p>Discount (${escapeHtml(order.couponCode)}): -Rs. ${order.discount.toLocaleString('en-PK')}</p>` : ''}<p>Shipping: Rs. ${order.shipping.toLocaleString('en-PK')}</p><p>Total: Rs. ${order.total.toLocaleString('en-PK')}</p>`
  }, 'Order confirmation');

  const emailSent = emailStatus === 'sent';

  await database.query(
    'UPDATE orders SET email_sent = $1 WHERE id = $2',
    [emailSent, order.id]
  );

  return res.status(201).json({ ...order, emailSent, emailStatus });
});

app.post('/api/newsletter', async (req, res) => {
  const email = String(req.body.email || '').trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return res.status(400).json({ error: 'Enter a valid email address.' });
  }

  const now = new Date().toISOString();
  const unsubscribeToken = crypto.randomBytes(32).toString('hex');
  const unsubscribeTokenHash = crypto.createHash('sha256').update(unsubscribeToken).digest('hex');

  let saved;
  try {
    saved = await database.query(
      'INSERT INTO newsletter_subscribers (email, active, consent_at, unsubscribe_token_hash, created_at) ' +
      'VALUES ($1, TRUE, $2, $3, $2) ' +
      'ON CONFLICT (email) DO UPDATE SET active = TRUE, consent_at = EXCLUDED.consent_at, ' +
      'unsubscribe_token_hash = EXCLUDED.unsubscribe_token_hash, unsubscribed_at = NULL ' +
      'WHERE newsletter_subscribers.active = FALSE ' +
      'RETURNING id',
      [email, now, unsubscribeTokenHash]
    );
  } catch (error) {
    console.error('Newsletter subscription failed:', error.message);
    return res.status(500).json({ error: 'Could not save subscription.' });
  }

  if (!saved.rowCount) {
    return res.status(200).json({ message:'This email is already subscribed.' });
  }

  let emailStatus = 'not_configured';
  try {
    const unsubscribeUrl = publicSiteOrigin() + '/newsletter-unsubscribe.html?token=' + unsubscribeToken;
    emailStatus = await sendEmailWithStatus({
      to: email,
      subject: 'The Assets Gallery newsletter subscription',
      text: 'You are subscribed to gallery updates. To unsubscribe, visit: ' + unsubscribeUrl,
      html: '<p>You are subscribed to gallery updates.</p><p><a href="' +
        escapeHtml(unsubscribeUrl) + '">Unsubscribe from future newsletter messages</a></p>'
    }, 'Newsletter subscription');
  } catch (error) {
    console.error('Could not prepare newsletter confirmation:', error.message);
    emailStatus = 'failed';
  }

  const message = emailStatus === 'sent'
    ? 'You are subscribed. Check your email for the unsubscribe link.'
    : emailStatus === 'not_configured'
      ? 'Subscription saved. Email is not configured, so a confirmation link could not be sent.'
      : 'Subscription saved, but the confirmation email could not be sent.';

  res.status(201).json({ message, emailStatus });
});

app.post('/api/newsletter/unsubscribe', async (req, res) => {
  const token = String(req.body.token || '');
  if (!/^[a-f0-9]{64}$/i.test(token)) {
    return res.status(400).json({ error:'Use the unsubscribe link from your newsletter email.' });
  }

  const tokenHash = crypto.createHash('sha256').update(token).digest('hex');

  try {
    const result = await database.query(
      'UPDATE newsletter_subscribers SET active = FALSE, unsubscribed_at = $1 ' +
      'WHERE unsubscribe_token_hash = $2 AND active = TRUE RETURNING id',
      [new Date().toISOString(), tokenHash]
    );

    if (!result.rowCount) {
      return res.status(404).json({ error:'This unsubscribe link is invalid or has already been used.' });
    }

    res.json({ message:'You have been unsubscribed from gallery updates.' });
  } catch (error) {
    console.error('Newsletter unsubscribe failed:', error.message);
    res.status(500).json({ error:'Could not process unsubscribe request.' });
  }
});

app.post('/api/contact', async (req, res) => {
  const name = String(req.body.name || '').trim();
  const email = String(req.body.email || '').trim().toLowerCase();
  const subject = String(req.body.subject || '').replace(/[\r\n]+/g, ' ').trim();
  const message = String(req.body.message || '').trim();

  if (!name || name.length > 120 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
      subject.length < 3 || subject.length > 160 || message.length < 10 || message.length > 5000 ||
      String(req.body.website || '').trim()) {
    return res.status(400).json({ error:'Enter a valid name, email, subject, and message.' });
  }

  const now = Date.now();
  if (await isAuthActionRateLimited(`contact:${clientIp(req)}`, 5, 15 * 60 * 1000)) {
    return res.status(429).json({ error:'Too many messages were submitted. Please try again later.' });
  }

  const createdAt = new Date(now).toISOString();
  let result;

  try {
    result = await database.query(
      'INSERT INTO contact_messages (name, email, subject, message, created_at) ' +
      'VALUES ($1, $2, $3, $4, $5) RETURNING id',
      [name, email, subject, message, createdAt]
    );
  } catch (error) {
    console.error('Contact message could not be saved:', error.message);
    return res.status(500).json({ error:'Your message could not be saved. Please try again later.' });
  }

  let emailStatus = 'not_configured';
  try {
    const config = await smtpConfiguration();
    if (config.host && config.user && config.password) {
      emailStatus = await sendEmailWithStatus({
        to: config.user,
        subject: 'Website contact: ' + subject,
        text: 'From: ' + name + '\nEmail: ' + email + '\n\n' + message
      }, 'Contact notification');
    }
  } catch (error) {
    emailError(error, 'Contact notification');
    emailStatus = 'failed';
  }

  return res.status(201).json({
    message:'Your message has been received.',
    messageId:Number(result.rows[0].id),
    emailStatus
  });
});

function couponDate(value, endOfDay = false) {
  const date = String(value || '').trim();
  if (!date) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
  const parsed = new Date(`${date}T${endOfDay ? '23:59:59.999' : '00:00:00.000'}Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date) return false;
  return parsed.toISOString();
}

function couponInput(body) {
  const code = String(body.code || '').trim().toUpperCase();
  const discountType = String(body.discountType || '');
  const discountValue = Number(body.discountValue);
  const minSubtotal = Number(body.minSubtotal || 0);
  const maxUses = body.maxUses === undefined || body.maxUses === null || body.maxUses === '' ? null : Number(body.maxUses);
  const maxUsesPerCustomer = body.maxUsesPerCustomer === undefined || body.maxUsesPerCustomer === null || body.maxUsesPerCustomer === '' ? null : Number(body.maxUsesPerCustomer);
  const startsAt = couponDate(body.startsAt);
  const expiresAt = couponDate(body.expiresAt, true);
  if (!/^[A-Z0-9][A-Z0-9_-]{1,39}$/.test(code) ||
      !['percentage','fixed'].includes(discountType) ||
      !Number.isSafeInteger(discountValue) || discountValue < 1 ||
      (discountType === 'percentage' && discountValue > 100) ||
      (discountType === 'fixed' && discountValue > 10000000) ||
      !Number.isSafeInteger(minSubtotal) || minSubtotal < 0 || minSubtotal > 10000000 ||
      (maxUses !== null && (!Number.isSafeInteger(maxUses) || maxUses < 1 || maxUses > 1000000)) ||
      (maxUsesPerCustomer !== null && (!Number.isSafeInteger(maxUsesPerCustomer) || maxUsesPerCustomer < 1 || maxUsesPerCustomer > 1000000)) ||
      startsAt === false || expiresAt === false || (startsAt && expiresAt && startsAt > expiresAt)) return null;
  return {
    code, discountType, discountValue, minSubtotal, maxUses, maxUsesPerCustomer,
    startsAt, expiresAt, active:body.active === false || body.active === 0 || body.active === 'false' ? false : true
  };
}

app.get('/api/admin/coupons', requireAdminAuth, async (_req, res) => {
  try {
    const result = await database.query(
      'SELECT coupon.*, COUNT(redemption.id) AS redemption_count ' +
      'FROM coupons coupon ' +
      'LEFT JOIN coupon_redemptions redemption ON redemption.coupon_id = coupon.id ' +
      'GROUP BY coupon.id ORDER BY coupon.created_at DESC'
    );
    res.json(result.rows);
  } catch (error) {
    console.error('Coupon listing failed:', error.message);
    res.status(500).json({ error:'Could not load coupons.' });
  }
});

app.post('/api/admin/coupons', requireAdminAuth, async (req, res) => {
  const coupon = couponInput(req.body);
  if (!coupon) return res.status(400).json({ error:'Enter a valid code, discount, limits, and date range.' });

  const now = new Date().toISOString();

  try {
    const result = await database.query(
      'INSERT INTO coupons (code, discount_type, discount_value, min_subtotal, max_uses, ' +
      'max_uses_per_customer, starts_at, expires_at, active, created_at, updated_at) ' +
      'VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $10) RETURNING *',
      [coupon.code, coupon.discountType, coupon.discountValue, coupon.minSubtotal,
        coupon.maxUses, coupon.maxUsesPerCustomer, coupon.startsAt, coupon.expiresAt,
        Boolean(coupon.active), now]
    );
    return res.status(201).json(result.rows[0]);
  } catch (error) {
    if (error.code === '23505') return res.status(409).json({ error:'A coupon with that code already exists.' });
    console.error('Coupon creation failed:', error.message);
    return res.status(500).json({ error:'Could not create this coupon.' });
  }
});

app.put('/api/admin/coupons/:id', requireAdminAuth, async (req, res) => {
  const id = Number(req.params.id);
  const coupon = couponInput(req.body);

  if (!Number.isInteger(id) || id < 1 || !coupon) {
    return res.status(400).json({ error:'Enter valid coupon details.' });
  }

  try {
    const result = await database.query(
      'UPDATE coupons SET code = $1, discount_type = $2, discount_value = $3, min_subtotal = $4, ' +
      'max_uses = $5, max_uses_per_customer = $6, starts_at = $7, expires_at = $8, ' +
      'active = $9, updated_at = $10 WHERE id = $11 RETURNING *',
      [coupon.code, coupon.discountType, coupon.discountValue, coupon.minSubtotal,
        coupon.maxUses, coupon.maxUsesPerCustomer, coupon.startsAt, coupon.expiresAt,
        Boolean(coupon.active), new Date().toISOString(), id]
    );

    if (!result.rowCount) return res.status(404).json({ error:'Coupon not found.' });
    return res.json(result.rows[0]);
  } catch (error) {
    if (error.code === '23505') return res.status(409).json({ error:'A coupon with that code already exists.' });
    console.error('Coupon update failed:', error.message);
    return res.status(500).json({ error:'Could not update this coupon.' });
  }
});

app.delete('/api/admin/coupons/:id', requireAdminAuth, async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id < 1) return res.status(400).json({ error:'Invalid coupon ID.' });

  try {
    const result = await database.query('DELETE FROM coupons WHERE id = $1 RETURNING id', [id]);
    if (!result.rowCount) return res.status(404).json({ error:'Coupon not found.' });
    return res.json({ deleted:true });
  } catch (error) {
    if (error.code === '23503') {
      return res.status(409).json({ error:'This coupon has redemptions and cannot be deleted. Deactivate it instead.' });
    }
    console.error('Coupon deletion failed:', error.message);
    return res.status(500).json({ error:'Could not delete this coupon.' });
  }
});

app.get('/api/admin/overview', requireAdminAuth, async (_req, res) => {
  try {
    const trendStart = new Date(Date.now() - 29 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    const [totals, customers, products, statusCounts, lowStock, recentOrders, recentCustomers, topProducts, trend] = await Promise.all([
      // Revenue and order counts exclude cancelled orders so the dashboard does not overstate sales.
      database.query("SELECT COUNT(*) AS count, COALESCE(SUM(total), 0) AS revenue FROM orders WHERE status <> 'cancelled'"),
      database.query("SELECT COUNT(*) AS count FROM users WHERE role = 'customer'"),
      database.query('SELECT COUNT(*) AS count FROM products WHERE active = TRUE'),
      database.query('SELECT status, COUNT(*) AS count FROM orders GROUP BY status'),
      database.query('SELECT id, name, sku, stock FROM products WHERE active = TRUE AND stock <= 5 ORDER BY stock ASC, name ASC LIMIT 8'),
      database.query('SELECT id, customer_json, total, status, payment_status, created_at FROM orders ORDER BY created_at DESC LIMIT 6'),
      database.query("SELECT id, name, email, created_at FROM users WHERE role = 'customer' ORDER BY id DESC LIMIT 5"),
      database.query(
        "SELECT oi.product_id, oi.product_name, SUM(oi.quantity)::int AS quantity, SUM(oi.quantity * oi.unit_price)::bigint AS revenue " +
        "FROM order_items oi JOIN orders o ON o.id = oi.order_id WHERE o.status <> 'cancelled' " +
        "GROUP BY oi.product_id, oi.product_name ORDER BY quantity DESC, revenue DESC LIMIT 5"
      ),
      database.query(
        "SELECT substr(created_at, 1, 10) AS day, COUNT(*)::int AS orders, COALESCE(SUM(total), 0)::bigint AS revenue " +
        "FROM orders WHERE status <> 'cancelled' AND substr(created_at, 1, 10) >= $1 GROUP BY day ORDER BY day",
        [trendStart]
      )
    ]);

    const byStatus = Object.fromEntries(statusCounts.rows.map(row => [row.status, Number(row.count)]));
    const sum = (...names) => names.reduce((total, name) => total + (byStatus[name] || 0), 0);
    const customerName = json => {
      try { return String(JSON.parse(json).name || '').slice(0, 80); } catch { return ''; }
    };

    res.json({
      revenue: Number(totals.rows[0].revenue),
      orders: Number(totals.rows[0].count),
      customers: Number(customers.rows[0].count),
      products: Number(products.rows[0].count),
      pendingOrders: sum('pending', 'pending_payment', 'payment_review'),
      processingOrders: sum('confirmed', 'processing', 'shipped', 'out_for_delivery'),
      completedOrders: sum('delivered'),
      cancelledOrders: sum('cancelled'),
      lowStock: lowStock.rows.map(row => ({ id: row.id, name: row.name, sku: row.sku || '', stock: row.stock })),
      recentOrders: recentOrders.rows.map(row => ({
        id: row.id, customer: customerName(row.customer_json), total: Number(row.total),
        status: row.status, paymentStatus: row.payment_status, createdAt: row.created_at
      })),
      recentCustomers: recentCustomers.rows.map(row => ({ id: row.id, name: row.name, email: row.email, createdAt: row.created_at })),
      topProducts: topProducts.rows.map(row => ({
        id: row.product_id, name: row.product_name, quantity: Number(row.quantity), revenue: Number(row.revenue)
      })),
      salesTrend: trend.rows.map(row => ({ date: row.day, orders: Number(row.orders), revenue: Number(row.revenue) }))
    });
  } catch (error) {
    console.error('Admin overview failed:', error.message);
    res.status(500).json({ error:'Could not load dashboard overview.' });
  }
});

app.get('/api/admin/reviews', requireAdminAuth, async (_req, res) => {
  try {
    const result = await database.query(
      "SELECT review.id, review.product_id, product.name AS product_name, review.user_id, " +
      "customer.email AS customer_email, review.order_id, review.rating, review.title, review.body, " +
      "review.status, review.created_at, review.updated_at " +
      "FROM product_reviews review " +
      "JOIN products product ON product.id = review.product_id " +
      "JOIN users customer ON customer.id = review.user_id " +
      "ORDER BY CASE review.status WHEN 'pending' THEN 0 ELSE 1 END, review.created_at DESC " +
      "LIMIT 500"
    );
    res.json(result.rows);
  } catch (error) {
    console.error('Admin reviews failed:', error.message);
    res.status(500).json({ error:'Could not load reviews.' });
  }
});

app.patch('/api/admin/reviews/:id', requireAdminAuth, async (req, res) => {
  const id = Number(req.params.id);
  const status = String(req.body.status || '');

  if (!Number.isInteger(id) || id < 1 || !['approved','rejected'].includes(status)) {
    return res.status(400).json({ error:'Choose approve or reject for a valid review.' });
  }

  try {
    const result = await database.query(
      'UPDATE product_reviews SET status = $1, updated_at = $2 WHERE id = $3 RETURNING id',
      [status, new Date().toISOString(), id]
    );

    if (!result.rowCount) return res.status(404).json({ error:'Review not found.' });
    res.json({ id, status });
  } catch (error) {
    console.error('Review update failed:', error.message);
    res.status(500).json({ error:'Could not update review.' });
  }
});

app.get('/api/admin/inventory-adjustments', requireAdminAuth, async (_req, res) => {
  try {
    const result = await database.query(
      'SELECT adjustment.id, adjustment.product_id, product.name AS product_name, product.sku, ' +
      'adjustment.admin_id, admin_user.email AS admin_email, adjustment.previous_stock, adjustment.new_stock, ' +
      'adjustment.delta, adjustment.reason, adjustment.created_at ' +
      'FROM inventory_adjustments adjustment ' +
      'JOIN products product ON product.id = adjustment.product_id ' +
      'JOIN users admin_user ON admin_user.id = adjustment.admin_id ' +
      'ORDER BY adjustment.created_at DESC, adjustment.id DESC LIMIT 500'
    );
    res.json(result.rows);
  } catch (error) {
    console.error('Inventory adjustments failed:', error.message);
    res.status(500).json({ error:'Could not load inventory adjustments.' });
  }
});

app.get('/api/admin/products', requireAdminAuth, async (_req, res) => {
  try {
    const result = await database.query('SELECT * FROM products ORDER BY id DESC');
    const products = await Promise.all(result.rows.map(row => publicProduct(row)));
    res.json(products);
  } catch (error) {
    console.error('Admin products failed:', error.message);
    res.status(500).json({ error:'Could not load products.' });
  }
});


const catalogImageUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 4 * 1024 * 1024, files: 1 },
  fileFilter: (_req, file, callback) => {
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.mimetype)) {
      return callback(new Error('Upload a JPG, PNG, or WebP image.'));
    }
    callback(null, true);
  }
});

function parseCatalogImage(req, res, next) {
  catalogImageUpload.single('image')(req, res, error => {
    if (error) return res.status(400).json({ error: error.message });
    next();
  });
}

function saveCatalogImage(kind) {
  const directories = { products:'products', categories:'categories', collections:'collections' };
  const directoryName = directories[kind];
  if (!directoryName) throw new Error('Unsupported catalog image type.');

  return async (req, res) => {
    try {
      if (!req.file) return res.status(400).json({ error: 'Choose an image to upload.' });

      const file = req.file.buffer;
      const validSignature =
        (req.file.mimetype === 'image/jpeg' && file[0] === 0xff && file[1] === 0xd8 && file[2] === 0xff) ||
        (req.file.mimetype === 'image/png' && file.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) ||
        (req.file.mimetype === 'image/webp' && file.toString('ascii', 0, 4) === 'RIFF' && file.toString('ascii', 8, 12) === 'WEBP');

      if (!validSignature) {
        return res.status(400).json({ error: 'The uploaded file is not a valid image.' });
      }

      const extension = {
        'image/jpeg':'.jpg',
        'image/png':'.png',
        'image/webp':'.webp'
      }[req.file.mimetype];

      const filename = `${crypto.randomUUID()}${extension}`;

      if (process.env.VERCEL === '1' || process.env.NETLIFY === 'true' || process.env.BLOB_READ_WRITE_TOKEN) {
        const blob = await put(`${directoryName}/${filename}`, file, {
          access: 'public',
          contentType: req.file.mimetype
        });
        return res.status(201).json({ image: blob.url });
      }

      const directory = path.join(UPLOAD_DIR, directoryName);
      await fs.promises.mkdir(directory, { recursive:true });
      await fs.promises.writeFile(path.join(directory, filename), file, { flag:'wx' });

      return res.status(201).json({
        image: `/uploads/${directoryName}/${filename}`
      });
    } catch (error) {
      console.error('Catalog image upload failed:', error.message);
      return res.status(500).json({ error: 'Could not save the image.' });
    }
  };
}

// Removes a replaced/orphaned Blob image after the database change has committed. Never throws.
function cleanupBlobImage(imageUrl) {
  if (!imageUrl || !process.env.BLOB_READ_WRITE_TOKEN) return Promise.resolve();
  return deleteBlobIfUnreferenced({ query: (sql, params) => database.query(sql, params), del, url: imageUrl });
}

app.post('/api/admin/products/image', requireAdminAuth, parseCatalogImage, saveCatalogImage('products'));
app.post('/api/admin/categories/image', requireAdminAuth, parseCatalogImage, saveCatalogImage('categories'));
app.post('/api/admin/collections/image', requireAdminAuth, parseCatalogImage, saveCatalogImage('collections'));

function validImagePath(value) {
  if (typeof value !== 'string') return false;

  if (/^\/(?:uploads\/(?:products|categories|collections)|assets\/images\/(?:products|categories|collections))\/[a-zA-Z0-9._-]+$/.test(value)) {
    return true;
  }

  try {
    const url = new URL(value);
    return url.protocol === 'https:' &&
      url.hostname.endsWith('.public.blob.vercel-storage.com') &&
      !url.username && !url.password && !url.port &&
      /^\/(?:products|categories|collections)\/[a-zA-Z0-9._-]+$/.test(url.pathname);
  } catch {
    return false;
  }
}


app.get('/api/admin/categories', requireAdminAuth, async (_req, res) => {
  try {
    const result = await database.query(`
      SELECT category.*, COUNT(product.id)::int AS product_count
      FROM categories category
      LEFT JOIN products product ON product.category_id = category.id
      GROUP BY category.id ORDER BY category.name
    `);
    res.json(result.rows.map(category => ({
      id:category.id, name:category.name, slug:category.slug,
      description:category.description, image:category.image_path,
      active:category.active, productCount:category.product_count
    })));
  } catch (error) {
    console.error('Categories failed:', error.message);
    res.status(500).json({ error:'Could not load categories.' });
  }
});

app.post('/api/admin/categories', requireAdminAuth, async (req, res) => {
  const name = String(req.body.name || '').trim();
  const slug = slugify(req.body.slug || name);
  const description = String(req.body.description || '').trim();
  const image = String(req.body.image || '').trim();
  if (!name || !slug || !description || !validImagePath(image)) {
    return res.status(400).json({ error:'Enter a category name, URL slug, description, and valid image.' });
  }
  const now = new Date().toISOString();
  try {
    const result = await database.query(`
      INSERT INTO categories (name, slug, description, image_path, active, created_at, updated_at)
      VALUES ($1, $2, $3, $4, $5, $6, $6)
      RETURNING *
    `, [name, slug, description, image, req.body.active === false ? false : true, now]);
    res.status(201).json(result.rows[0]);
  } catch (error) {
    if (error.code === '23505') return res.status(409).json({ error:'A category with that name or URL already exists.' });
    console.error('Category creation failed:', error.message);
    return res.status(500).json({ error:'Could not save the category.' });
  }
});

app.put('/api/admin/categories/:id', requireAdminAuth, async (req, res) => {
  const id = Number(req.params.id);
  const name = String(req.body.name || '').trim();
  const slug = slugify(req.body.slug || name);
  const description = String(req.body.description || '').trim();
  const image = String(req.body.image || '').trim();
  if (!Number.isInteger(id) || id < 1 || !name || !slug || !description || !validImagePath(image)) {
    return res.status(400).json({ error:'Enter valid category details and image.' });
  }
  const client = await database.connect();
  try {
    await client.query('BEGIN');
    const now = new Date().toISOString();
    const active = req.body.active === false || req.body.active === 0 ? false : true;
    const previousImage = (await client.query('SELECT image_path FROM categories WHERE id = $1', [id])).rows[0]?.image_path;
    const result = await client.query(`
      UPDATE categories
      SET name = $1, slug = $2, description = $3, image_path = $4, active = $5, updated_at = $6
      WHERE id = $7
      RETURNING *
    `, [name, slug, description, image, active, now, id]);
    if (!result.rowCount) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error:'Category not found.' });
    }
    await client.query(
      'UPDATE products SET category = $1, updated_at = $2 WHERE category_id = $3',
      [name, now, id]
    );
    await client.query('COMMIT');
    // Serverless functions may be frozen once the response is sent, so finish cleanup first.
    if (previousImage && previousImage !== image) await cleanupBlobImage(previousImage);
    return res.json(result.rows[0]);
  } catch (error) {
    await client.query('ROLLBACK');
    if (error.code === '23505') return res.status(409).json({ error:'A category with that name or URL already exists.' });
    console.error('Category update failed:', error.message);
    return res.status(500).json({ error:'Could not update the category.' });
  } finally {
    client.release();
  }
});

app.delete('/api/admin/categories/:id', requireAdminAuth, async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id < 1) return res.status(400).json({ error:'Invalid category ID.' });
  try {
    const category = await database.query('SELECT id, image_path FROM categories WHERE id = $1', [id]);
    if (!category.rowCount) return res.status(404).json({ error:'Category not found.' });
    const assigned = await database.query('SELECT COUNT(*)::int AS count FROM products WHERE category_id = $1', [id]);
    if (assigned.rows[0].count) return res.status(409).json({ error:'Move or remove the category’s products before deleting it.' });
    await database.query('DELETE FROM categories WHERE id = $1', [id]);
    await cleanupBlobImage(category.rows[0].image_path);
    res.json({ deleted:true });
  } catch (error) {
    console.error('Category deletion failed:', error.message);
    res.status(500).json({ error:'Could not delete the category.' });
  }
});

app.get('/api/admin/collections', requireAdminAuth, async (_req, res) => {
  try {
    const result = await database.query(`
      SELECT collection.*, COUNT(pc.product_id)::int AS product_count
      FROM collections collection
      LEFT JOIN product_collections pc ON pc.collection_id = collection.id
      GROUP BY collection.id ORDER BY collection.name
    `);
    res.json(result.rows.map(collection => ({
      id:collection.id, name:collection.name, slug:collection.slug,
      description:collection.description, image:collection.image_path,
      active:collection.active, productCount:collection.product_count
    })));
  } catch (error) {
    console.error('Collections failed:', error.message);
    res.status(500).json({ error:'Could not load collections.' });
  }
});

app.post('/api/admin/collections', requireAdminAuth, async (req, res) => {
  const name = String(req.body.name || '').trim();
  const slug = slugify(req.body.slug || name);
  const description = String(req.body.description || '').trim();
  const image = String(req.body.image || '').trim();
  if (!name || !slug || !description || !validImagePath(image)) {
    return res.status(400).json({ error:'Enter a collection name, URL slug, description, and valid image.' });
  }
  const now = new Date().toISOString();
  try {
    const result = await database.query(`
      INSERT INTO collections (name, slug, description, image_path, active, created_at, updated_at)
      VALUES ($1, $2, $3, $4, $5, $6, $6)
      RETURNING *
    `, [name, slug, description, image, req.body.active === false ? false : true, now]);
    res.status(201).json(result.rows[0]);
  } catch (error) {
    if (error.code === '23505') return res.status(409).json({ error:'A collection with that name or URL already exists.' });
    console.error('Collection creation failed:', error.message);
    return res.status(500).json({ error:'Could not save the collection.' });
  }
});

app.put('/api/admin/collections/:id', requireAdminAuth, async (req, res) => {
  const id = Number(req.params.id);
  const name = String(req.body.name || '').trim();
  const slug = slugify(req.body.slug || name);
  const description = String(req.body.description || '').trim();
  const image = String(req.body.image || '').trim();
  if (!Number.isInteger(id) || id < 1 || !name || !slug || !description || !validImagePath(image)) {
    return res.status(400).json({ error:'Enter valid collection details and image.' });
  }
  try {
    const active = req.body.active === false || req.body.active === 0 ? false : true;
    const now = new Date().toISOString();
    const previousImage = (await database.query('SELECT image_path FROM collections WHERE id = $1', [id])).rows[0]?.image_path;
    const result = await database.query(`
      UPDATE collections
      SET name = $1, slug = $2, description = $3, image_path = $4, active = $5, updated_at = $6
      WHERE id = $7
      RETURNING *
    `, [name, slug, description, image, active, now, id]);
    if (!result.rowCount) return res.status(404).json({ error:'Collection not found.' });
    // Serverless functions may be frozen once the response is sent, so finish cleanup first.
    if (previousImage && previousImage !== image) await cleanupBlobImage(previousImage);
    return res.json(result.rows[0]);
  } catch (error) {
    if (error.code === '23505') return res.status(409).json({ error:'A collection with that name or URL already exists.' });
    console.error('Collection update failed:', error.message);
    return res.status(500).json({ error:'Could not update the collection.' });
  }
});

app.delete('/api/admin/collections/:id', requireAdminAuth, async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id < 1) return res.status(400).json({ error:'Invalid collection ID.' });
  try {
    const result = await database.query('DELETE FROM collections WHERE id = $1 RETURNING id, image_path', [id]);
    if (!result.rowCount) return res.status(404).json({ error:'Collection not found.' });
    await cleanupBlobImage(result.rows[0].image_path);
    res.json({ deleted:true });
  } catch (error) {
    console.error('Collection deletion failed:', error.message);
    res.status(500).json({ error:'Could not delete the collection.' });
  }
});

async function selectedCategory(reqBody, fallbackId) {
  if (reqBody.categoryId !== undefined) {
    const rawId = Number(reqBody.categoryId);
    if (!Number.isInteger(rawId) || rawId < 1) return null;
    const result = await database.query('SELECT * FROM categories WHERE id = $1', [rawId]);
    return result.rows[0] || null;
  }
  const name = String(reqBody.category || '').trim();
  if (name) {
    const result = await database.query('SELECT * FROM categories WHERE name = $1', [name]);
    return result.rows[0] || null;
  }
  if (fallbackId) {
    const result = await database.query('SELECT * FROM categories WHERE id = $1', [fallbackId]);
    return result.rows[0] || null;
  }
  return null;
}

async function parseCollectionIds(value) {
  if (value === undefined) return null;
  if (!Array.isArray(value)) return false;
  const ids = [...new Set(value.map(Number))];
  if (ids.some(id => !Number.isInteger(id) || id < 1)) return false;
  if (!ids.length) return ids;
  const result = await database.query(
    'SELECT id FROM collections WHERE id = ANY($1::int[])',
    [ids]
  );
  return result.rowCount === ids.length ? ids : false;
}

async function replaceProductCollections(client, productId, collectionIds) {
  await client.query('DELETE FROM product_collections WHERE product_id = $1', [productId]);
  for (const collectionId of collectionIds) {
    await client.query(
      'INSERT INTO product_collections (product_id, collection_id) VALUES ($1, $2)',
      [productId, collectionId]
    );
  }
}

app.post('/api/admin/products', requireAdminAuth, async (req, res) => {
  const name = String(req.body.name || '').trim();
  const category = await selectedCategory(req.body);
  const description = String(req.body.description || '').trim();
  const shortDescription = String(req.body.shortDescription || description).trim();
  const image = String(req.body.image || '').trim();
  const sku = String(req.body.sku || '').trim() || null;
  const price = Number(req.body.price);
  const discountPrice = req.body.discountPrice === undefined || req.body.discountPrice === '' ? null : Number(req.body.discountPrice);
  const stock = Number(req.body.stock);
  const slug = slugify(req.body.slug || name);
  const collectionIds = await parseCollectionIds(req.body.collectionIds);
  const featured = req.body.featured === true;
  const bestSeller = req.body.bestSeller === true;
  const newArrival = req.body.newArrival === true;

  if (!name || !category || !category.active || !description || !shortDescription || !slug || !validImagePath(image) ||
      !Number.isSafeInteger(price) || price < 1 ||
      (discountPrice !== null && (!Number.isSafeInteger(discountPrice) || discountPrice < 1 || discountPrice >= price)) ||
      !Number.isSafeInteger(stock) || stock < 0 || collectionIds === false) {
    return res.status(400).json({ error: 'Enter valid product details, price, quantity, and upload a product image.' });
  }

  const client = await database.connect();
  let productId;

  try {
    const now = new Date().toISOString();
    await client.query('BEGIN');

    const result = await client.query(
      'INSERT INTO products (name, slug, category, category_id, description, short_description, sku, price, discount_price, stock, image_path, active, featured, best_seller, new_arrival, created_at, updated_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, TRUE, $12, $13, $14, $15, $15) RETURNING id',
      [name, slug, category.name, category.id, description, shortDescription, sku, price, discountPrice, stock, image, featured, bestSeller, newArrival, now]
    );
    productId = result.rows[0].id;

    await client.query(
      'INSERT INTO product_images (product_id, image_path, display_order) VALUES ($1, $2, 0)',
      [productId, image]
    );

    if (stock > 0) {
      await client.query(
        "INSERT INTO inventory_adjustments (product_id, admin_id, previous_stock, new_stock, delta, reason, created_at) VALUES ($1, $2, 0, $3, $3, 'Initial stock', $4)",
        [productId, req.user.id, stock, now]
      );
    }

    if (collectionIds && collectionIds.length) {
      await replaceProductCollections(client, productId, collectionIds);
    }

    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    if (error.code === '23505') return res.status(409).json({ error: 'A product with that URL slug already exists.' });
    console.error('Product creation failed:', error.message);
    return res.status(500).json({ error: 'Could not save the product.' });
  } finally {
    client.release();
  }

  try {
    const product = await database.query('SELECT * FROM products WHERE id = $1', [productId]);
    return res.status(201).json(await publicProduct(product.rows[0]));
  } catch (error) {
    console.error('Created product response failed:', error.message);
    return res.status(500).json({ error: 'Product was created, but its details could not be loaded.' });
  }
});

app.put('/api/admin/products/:id', requireAdminAuth, async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id < 1) return res.status(404).json({ error: 'Product not found.' });

  const existingResult = await database.query('SELECT * FROM products WHERE id = $1', [id]);
  const existing = existingResult.rows[0];
  if (!existing) return res.status(404).json({ error: 'Product not found.' });

  const name = String(req.body.name || '').trim();
  const category = await selectedCategory(req.body, existing.category_id);
  const description = String(req.body.description || '').trim();
  const shortDescription = String(
    req.body.shortDescription === undefined
      ? existing.short_description || existing.description
      : req.body.shortDescription
  ).trim();
  const image = String(req.body.image || '').trim();
  const sku = String(req.body.sku === undefined ? existing.sku || '' : req.body.sku).trim() || null;
  const price = Number(req.body.price);
  const discountPrice = req.body.discountPrice === undefined
    ? existing.discount_price
    : (req.body.discountPrice === '' || req.body.discountPrice === null ? null : Number(req.body.discountPrice));
  const stock = Number(req.body.stock);
  const stockReason = String(req.body.stockReason || '').trim();
  const active = req.body.active === false || req.body.active === 0 ? false : true;
  const slug = req.body.slug === undefined ? existing.slug : slugify(req.body.slug || name);
  const featured = req.body.featured === undefined ? existing.featured : req.body.featured === true;
  const bestSeller = req.body.bestSeller === undefined ? existing.best_seller : req.body.bestSeller === true;
  const newArrival = req.body.newArrival === undefined ? existing.new_arrival : req.body.newArrival === true;
  const collectionIds = await parseCollectionIds(req.body.collectionIds);

  if (!name || !category || !description || !shortDescription || !slug || !validImagePath(image) ||
      !Number.isSafeInteger(price) || price < 1 ||
      (discountPrice !== null && (!Number.isSafeInteger(discountPrice) || discountPrice < 1 || discountPrice >= price)) ||
      !Number.isSafeInteger(stock) || stock < 0 || collectionIds === false) {
    return res.status(400).json({ error: 'Enter valid product details, price, quantity, and image path.' });
  }

  if (stock !== existing.stock && (!stockReason || stockReason.length > 160)) {
    return res.status(400).json({ error:'Provide a reason of 1 to 160 characters for this stock adjustment.' });
  }

  if (!category.active) {
    return res.status(400).json({ error:'Choose an existing active category.' });
  }

  const client = await database.connect();

  try {
    const now = new Date().toISOString();
    await client.query('BEGIN');

    await client.query(
      'UPDATE products SET name = $1, slug = $2, category = $3, category_id = $4, description = $5, short_description = $6, sku = $7, price = $8, discount_price = $9, stock = $10, image_path = $11, active = $12, featured = $13, best_seller = $14, new_arrival = $15, updated_at = $16 WHERE id = $17',
      [name, slug, category.name, category.id, description, shortDescription, sku, price, discountPrice, stock, image, active, featured, bestSeller, newArrival, now, id]
    );

    await client.query(
      'INSERT INTO product_images (product_id, image_path, display_order) VALUES ($1, $2, 0) ON CONFLICT (product_id, image_path) DO NOTHING',
      [id, image]
    );
    await client.query(
      'UPDATE product_images SET display_order = 1 WHERE product_id = $1 AND image_path != $2',
      [id, image]
    );
    await client.query(
      'UPDATE product_images SET display_order = 0 WHERE product_id = $1 AND image_path = $2',
      [id, image]
    );

    if (collectionIds !== null) {
      await replaceProductCollections(client, id, collectionIds);
    }

    if (stock !== existing.stock) {
      await client.query(
        'INSERT INTO inventory_adjustments (product_id, admin_id, previous_stock, new_stock, delta, reason, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7)',
        [id, req.user.id, existing.stock, stock, stock - existing.stock, stockReason, now]
      );
    }

    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    if (error.code === '23505') return res.status(409).json({ error:'That product slug or SKU is already in use.' });
    console.error('Product update failed:', error.message);
    return res.status(500).json({ error:'Could not update the product.' });
  } finally {
    client.release();
  }

  try {
    const product = await database.query('SELECT * FROM products WHERE id = $1', [id]);
    return res.json(await publicProduct(product.rows[0]));
  } catch (error) {
    console.error('Updated product response failed:', error.message);
    return res.status(500).json({ error:'Product was updated, but its details could not be loaded.' });
  }
});

app.delete('/api/admin/products/:id', requireAdminAuth, async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id < 1) return res.status(400).json({ error:'Invalid product ID.' });

  const client = await database.connect();
  try {
    await client.query('BEGIN');

    const product = await client.query(
      'SELECT id FROM products WHERE id = $1 FOR UPDATE',
      [id]
    );

    if (!product.rows.length) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error:'Product not found.' });
    }

    await client.query('UPDATE products SET active = FALSE WHERE id = $1', [id]);
    await client.query('DELETE FROM cart_items WHERE product_id = $1', [id]);
    await client.query('DELETE FROM wishlist_items WHERE product_id = $1', [id]);

    await client.query('COMMIT');
    return res.json({ removed:true });
  } catch (error) {
    await client.query('ROLLBACK');
    console.error('Product removal failed:', error.message);
    return res.status(500).json({ error:'Could not remove the product from the store.' });
  } finally {
    client.release();
  }
});

app.get('/api/admin/contact-messages', requireAdminAuth, async (_req, res) => {
  try {
    const result = await database.query(`
      SELECT id, name, email, subject, message, status, created_at
      FROM contact_messages ORDER BY created_at DESC, id DESC
    `);
    res.json(result.rows);
  } catch (error) {
    console.error('Could not load contact messages:', error.message);
    res.status(500).json({ error:'Could not load contact messages.' });
  }
});

app.patch('/api/admin/contact-messages/:id', requireAdminAuth, async (req, res) => {
  const id = Number(req.params.id);
  const status = String(req.body.status || '');

  if (!Number.isInteger(id) || id < 1 || !['new', 'resolved'].includes(status)) {
    return res.status(400).json({ error:'Choose a valid contact message status.' });
  }

  try {
    const result = await database.query(
      'UPDATE contact_messages SET status = $1 WHERE id = $2 RETURNING id',
      [status, id]
    );

    if (!result.rowCount) return res.status(404).json({ error:'Contact message not found.' });
    res.json({ id, status });
  } catch (error) {
    console.error('Could not update contact message:', error.message);
    res.status(500).json({ error:'Could not update contact message.' });
  }
});

app.get('/api/admin/newsletter', requireAdminAuth, async (_req, res) => {
  try {
    const result = await database.query(`
      SELECT id, email, active, consent_at, unsubscribed_at, created_at
      FROM newsletter_subscribers ORDER BY created_at DESC, id DESC
    `);
    res.json(result.rows);
  } catch (error) {
    console.error('Could not load newsletter subscribers:', error.message);
    res.status(500).json({ error:'Could not load newsletter subscribers.' });
  }
});

app.delete('/api/admin/newsletter/:id', requireAdminAuth, async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id < 1) {
    return res.status(400).json({ error:'Choose a valid subscriber.' });
  }

  try {
    const result = await database.query(
      'UPDATE newsletter_subscribers SET active = FALSE, unsubscribed_at = $1 WHERE id = $2 RETURNING id',
      [new Date().toISOString(), id]
    );

    if (!result.rowCount) return res.status(404).json({ error:'Subscriber not found.' });
    res.json({ id, active:false });
  } catch (error) {
    console.error('Could not unsubscribe subscriber:', error.message);
    res.status(500).json({ error:'Could not unsubscribe subscriber.' });
  }
});

app.get('/api/admin/customers', requireAdminAuth, async (_req, res) => {
  try {
    const result = await database.query(`
      SELECT id, name, email, phone, address, city, postal_code, country, created_at
      FROM users
      WHERE role = 'customer'
      ORDER BY created_at DESC
    `);

    const customers = result.rows.map(({ postal_code, ...customer }) => ({
      ...customer,
      postalCode: postal_code
    }));

    res.json(customers);
  } catch (error) {
    console.error('Could not load customers:', error.message);
    res.status(500).json({ error: 'Could not load customers.' });
  }
});

app.get('/api/admin/orders', requireAdminAuth, async (_req, res) => {
  try {
    const result = await database.query(
      'SELECT * FROM orders ORDER BY created_at DESC'
    );

    const orders = await Promise.all(result.rows.map(async order => {
      const itemsResult = await database.query(
        `
          SELECT product_name AS name, image_path AS image,
                 quantity, unit_price AS price
          FROM order_items
          WHERE order_id = $1
        `,
        [order.id]
      );

      return {
        ...order,
        customer: JSON.parse(order.customer_json),
        items: itemsResult.rows,
        emailSent: Boolean(order.email_sent)
      };
    }));

    res.json(orders);
  } catch (error) {
    console.error('Could not load orders:', error.message);
    res.status(500).json({ error: 'Could not load orders.' });
  }
});

app.patch('/api/admin/orders/:id', requireAdminAuth, async (req, res) => {
  const status = String(req.body.status || '');
  if (!['pending_payment', 'payment_review', 'confirmed', 'processing', 'shipped', 'out_for_delivery', 'delivered', 'cancelled'].includes(status)) {
    return res.status(400).json({ error: 'Choose a valid order status.' });
  }

  const hasTrackingNumber = Object.prototype.hasOwnProperty.call(req.body, 'trackingNumber');
  const trackingNumber = hasTrackingNumber ? String(req.body.trackingNumber || '').trim() : null;

  if (trackingNumber !== null && (trackingNumber.length > 100 || /[\u0000-\u001f\u007f]/.test(trackingNumber))) {
    return res.status(400).json({ error:'Enter a valid tracking number of 100 characters or fewer.' });
  }

  const orderResult = await database.query(
    'SELECT payment_method, payment_status, status, tracking_number, customer_json FROM orders WHERE id = $1',
    [req.params.id]
  );
  const order = orderResult.rows[0];

  if (!order) return res.status(404).json({ error: 'Order not found.' });

  if (order.status === 'payment_review' && status !== 'payment_review') {
    return res.status(409).json({
      error: 'This payment requires manual review before its order status can change.'
    });
  }

  if (status === 'payment_review' && order.status !== 'payment_review') {
    return res.status(409).json({
      error: 'Payment review status can only be assigned by the payment verification process.'
    });
  }

  if (status === 'cancelled' && order.payment_method === 'safepay' && order.payment_status === 'paid') {
    return res.status(409).json({ error: 'A paid card order must be refunded through Safepay before it can be cancelled.' });
  }

  if (status === 'cancelled' && ['shipped', 'out_for_delivery', 'delivered'].includes(order.status)) {
    return res.status(409).json({ error: 'Shipped or delivered orders must be handled through the returns process.' });
  }

  if (order.status === 'cancelled' && status !== 'cancelled') {
    return res.status(409).json({ error: 'Cancelled orders cannot be reopened.' });
  }

  if (status === 'cancelled' && order.status !== 'cancelled') {
    const client = await database.connect();

    try {
      await client.query('BEGIN');

      const lockedResult = await client.query(`
        SELECT payment_method, payment_status, status, inventory_reserved
        FROM orders
        WHERE id = $1
        FOR UPDATE
      `, [req.params.id]);

      const current = lockedResult.rows[0];

      if (!current) {
        await client.query('ROLLBACK');
        return res.status(404).json({ error: 'Order not found.' });
      }

      if (current.status === 'cancelled') {
        await client.query('COMMIT');
      } else if (
        (current.payment_method === 'safepay' && current.payment_status === 'paid') ||
        ['shipped', 'out_for_delivery', 'delivered'].includes(current.status)
      ) {
        await client.query('ROLLBACK');
        return res.status(409).json({
          error: 'This order cannot be cancelled in its current payment or delivery status.'
        });
      } else {
        const pendingSafepay =
          current.payment_method === 'safepay' &&
          current.payment_status === 'pending';

        const cancelled = await client.query(`
          UPDATE orders
          SET status = 'cancelled',
              payment_status = CASE WHEN $1 THEN 'failed' ELSE payment_status END,
              idempotency_key = CASE WHEN $1 THEN $2 ELSE idempotency_key END,
              inventory_reserved = FALSE
          WHERE id = $3 AND status <> 'cancelled'
          RETURNING id
        `, [pendingSafepay, `closed-${req.params.id}`, req.params.id]);

        if (cancelled.rowCount > 0) {
          if (current.inventory_reserved === true) {
            const items = await client.query(
              'SELECT product_id, quantity FROM order_items WHERE order_id = $1',
              [req.params.id]
            );

            for (const item of items.rows) {
              await client.query(
                'UPDATE products SET stock = stock + $1 WHERE id = $2',
                [item.quantity, item.product_id]
              );
            }
          }

          if (pendingSafepay) {
            await client.query(
              'DELETE FROM coupon_redemptions WHERE order_id = $1',
              [req.params.id]
            );
          }
        }

        await client.query('COMMIT');
      }
    } catch (error) {
      try { await client.query('ROLLBACK'); } catch {}
      console.error('Could not cancel order:', error.message);
      return res.status(500).json({ error: 'Could not cancel this order.' });
    } finally {
      client.release();
    }
  } else {
    await database.query(
      'UPDATE orders SET status = $1 WHERE id = $2',
      [status, req.params.id]
    );
  }

  const trackingChanged = hasTrackingNumber && trackingNumber !== order.tracking_number;

  if (trackingChanged) {
    await database.query(
      'UPDATE orders SET tracking_number = $1 WHERE id = $2',
      [trackingNumber || null, req.params.id]
    );
  }

  let emailStatus = 'unchanged';

  if (status !== order.status || trackingChanged) {
    const customer = JSON.parse(order.customer_json);
    const trackingNotice = trackingNumber ? '\nTracking number: ' + trackingNumber : '';

    emailStatus = await sendEmailWithStatus({
      to: customer.email,
      subject: 'Order ' + req.params.id + ' update ? The Assets Gallery',
      text: 'Hello ' + customer.name + ',\n\nThe status of order ' + req.params.id + ' is now ' + status.replace(/_/g, ' ') + '.' + trackingNotice + '\nSign in to your account to review your order details.',
      html: '<p>Hello ' + escapeHtml(customer.name) + ',</p><p>The status of order <strong>' + escapeHtml(req.params.id) + '</strong> is now <strong>' + escapeHtml(status.replace(/_/g, ' ')) + '</strong>.</p>' +
        (trackingNumber ? '<p>Tracking number: <strong>' + escapeHtml(trackingNumber) + '</strong></p>' : '') +
        '<p>Sign in to your account to review your order details.</p>'
    }, 'Order status update');
  }

  res.json({
    ok: true,
    emailStatus,
    trackingNumber: trackingNumber ?? order.tracking_number
  });
});
app.get('/api/admin/admins', requireAdminAuth, async (_req, res) => {
  try {
    const result = await database.query(
      "SELECT id, name, email, created_at FROM users WHERE role = 'admin' ORDER BY created_at"
    );
    res.json(result.rows);
  } catch (error) {
    console.error('Could not load administrators:', error.message);
    res.status(500).json({ error:'Could not load administrators.' });
  }
});

app.post('/api/admin/admins', requireAdminAuth, async (req, res) => {
  const name = String(req.body.name || '').trim();
  const email = String(req.body.email || '').trim().toLowerCase();
  const password = String(req.body.password || '');

  if (!name || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || password.length < 12) {
    return res.status(400).json({ error: 'Enter a name, valid email, and a password of at least 12 characters.' });
  }

  try {
    const passwordHash = await bcrypt.hash(password, 12);

    const existing = await database.query(
      'SELECT id FROM users WHERE email = $1',
      [email]
    );

    if (existing.rows.length) {
      await database.query(
        "UPDATE users SET name = $1, password_hash = $2, role = 'admin' WHERE id = $3",
        [name, passwordHash, existing.rows[0].id]
      );
    } else {
      await database.query(
        "INSERT INTO users (name, email, password_hash, role, created_at) VALUES ($1, $2, $3, 'admin', $4)",
        [name, email, passwordHash, new Date().toISOString()]
      );
    }

    res.status(201).json({ message: 'Administrator account saved.' });
  } catch (error) {
    console.error('Could not save administrator:', error.message);
    res.status(500).json({ error:'Could not save administrator account.' });
  }
});

async function settingsSummary() {
  const failures = [];
  const [
    smtp,
    safepaySecret,
    merchantKey,
    webhookSecret,
    environment,
    shipping
  ] = await Promise.all([
    smtpConfiguration(failures),
    getSettingOrNull('safepay_api_secret', failures),
    getSettingOrNull('safepay_merchant_key', failures),
    getSettingOrNull('safepay_webhook_secret', failures),
    getSettingOrNull('safepay_environment', failures),
    shippingConfiguration(database, failures)
  ]);

  const undecryptable = [...new Set(failures.map(item => item.name))].sort();

  return {
    encryptionReady: Boolean(settingsEncryptionKey()),
    // Names only; values are never included. Non-empty means APP_ENCRYPTION_KEY
    // in this environment is not the key those rows were saved with.
    undecryptableSettings: undecryptable,
    smtp: {
      configured: Boolean(smtp.host && smtp.user && smtp.password),
      host: smtp.host,
      port: smtp.port,
      user: smtp.user,
      from: smtp.from
    },
    safepay: {
      configured: Boolean(safepaySecret && merchantKey && webhookSecret),
      environment: environment || 'sandbox',
      hasApiSecret: Boolean(safepaySecret),
      hasMerchantKey: Boolean(merchantKey),
      hasWebhookSecret: Boolean(webhookSecret)
    },
    shipping
  };
}

app.get('/api/admin/settings', requireAdminAuth, async (_req, res) => {
  try {
    res.json(await settingsSummary());
  } catch (error) {
    console.error('Could not read settings:', error.code || error.name, error.message);
    res.status(503).json({
      error: 'Settings are temporarily unavailable. Check the database connection and server logs.'
    });
  }
});

app.put('/api/admin/settings', requireAdminAuth, async (req, res) => {
  if (!settingsEncryptionKey()) {
    return res.status(503).json({
      error: 'APP_ENCRYPTION_KEY is missing or shorter than 32 characters. Set it in the hosting environment variables and redeploy before saving credentials.'
    });
  }

  const values = {
    smtp_host: req.body.smtpHost,
    smtp_port: req.body.smtpPort,
    smtp_user: req.body.smtpUser,
    smtp_password: req.body.smtpPassword,
    smtp_from: req.body.smtpFrom,
    safepay_api_secret: req.body.safepayApiSecret,
    safepay_merchant_key: req.body.safepayMerchantKey,
    safepay_webhook_secret: req.body.safepayWebhookSecret
  };

  // Reject malformed credential values before anything is encrypted or stored. Without this, a JSON
  // object or null would be saved as the literal text "[object Object]" / "null", and an embedded
  // line break in the sender address could inject mail headers.
  for (const name of Object.keys(values)) {
    if (values[name] === null) values[name] = undefined;
    const value = values[name];
    if (value === undefined || value === '') continue;
    const acceptable = typeof value === 'string' || (name === 'smtp_port' && typeof value === 'number');
    if (!acceptable || String(value).length > 512 || /[\r\n\0]/.test(String(value))) {
      return res.status(400).json({ error: 'One of the credential fields is invalid or too long.' });
    }
  }
  if (values.smtp_host !== undefined && values.smtp_host !== '' && !/^[A-Za-z0-9.-]{1,253}$/.test(String(values.smtp_host).trim())) {
    return res.status(400).json({ error: 'Enter a valid SMTP host name.' });
  }

  const shippingFee = req.body.shippingFee;
  const freeShippingThreshold = req.body.freeShippingThreshold;

  for (const [label, value] of [
    ['Shipping fee', shippingFee],
    ['Free-shipping threshold', freeShippingThreshold]
  ]) {
    if (
      value !== undefined &&
      (!/^\d+$/.test(String(value)) ||
       !Number.isSafeInteger(Number(value)) ||
       Number(value) > 10000000)
    ) {
      return res.status(400).json({
        error: `${label} must be a whole number between 0 and 10,000,000.`
      });
    }
  }

  const environment = String(req.body.safepayEnvironment || '');

  if (environment && !['sandbox', 'production'].includes(environment)) {
    return res.status(400).json({
      error: 'Safepay environment must be sandbox or production.'
    });
  }

  if (
    req.body.smtpPort &&
    (!Number.isInteger(Number(req.body.smtpPort)) ||
     Number(req.body.smtpPort) < 1 ||
     Number(req.body.smtpPort) > 65535)
  ) {
    return res.status(400).json({
      error: 'Enter a valid SMTP port.'
    });
  }

  // Guard: do not silently re-encrypt a row that this environment's key cannot
  // read. That would hide a key mismatch and could make the row unrecoverable
  // with the original key. The admin must confirm explicitly.
  const pendingNames = Object.entries(values)
    .filter(([, value]) => value !== undefined && String(value).trim())
    .map(([name]) => name);
  if (shippingFee !== undefined) pendingNames.push('shipping_fee');
  if (freeShippingThreshold !== undefined) pendingNames.push('free_shipping_threshold');
  if (environment) pendingNames.push('safepay_environment');

  try {
    const unreadable = [];
    for (const name of pendingNames) await getSettingOrNull(name, unreadable);
    if (unreadable.length && req.body.confirmReplaceUndecryptable !== true) {
      return res.status(409).json({
        code: 'SETTINGS_KEY_MISMATCH',
        settings: unreadable.map(item => item.name),
        error: 'Some saved settings cannot be decrypted with this environment\'s APP_ENCRYPTION_KEY. ' +
          'Restore the original key if you still have it. Only replace them if the old values are not needed.'
      });
    }
  } catch (error) {
    console.error('Could not check existing settings:', error.code || error.name, error.message);
    return res.status(500).json({ error: 'Could not save settings.' });
  }

  let client;

  try {
    client = await database.connect();
    await client.query('BEGIN');

    for (const [name, value] of Object.entries(values)) {
      if (value !== undefined && String(value).trim()) {
        await setSetting(name, String(value).trim(), client);
      }
    }

    if (shippingFee !== undefined) {
      await setSetting('shipping_fee', String(shippingFee), client);
    }

    if (freeShippingThreshold !== undefined) {
      await setSetting('free_shipping_threshold', String(freeShippingThreshold), client);
    }

    if (environment) {
      await setSetting('safepay_environment', environment, client);
    }

    await client.query('COMMIT');
  } catch (error) {
    if (client) {
      try {
        await client.query('ROLLBACK');
      } catch {
        // Transaction may already have been rolled back.
      }
    }

    console.error('Could not save encrypted settings:', error.message);
    return res.status(500).json({
      error: 'Could not save settings.'
    });
  } finally {
    if (client) client.release();
  }

  try {
    res.json(await settingsSummary());
  } catch (error) {
    console.error('Could not save settings:', error.message);
    res.status(500).json({
      error: 'Could not save settings.'
    });
  }
});

app.post('/api/admin/settings/test-email', requireAdminAuth, async (req, res) => {
  if (await isAuthActionRateLimited(`smtp-test:${req.user.id}`, 5, 10 * 60 * 1000)) {
    return res.status(429).json({ error:'Too many test emails. Please wait a few minutes and try again.' });
  }
  try {
    const config = await smtpConfiguration();

    if (!config.host || !config.user || !config.password) {
      return res.status(400).json({
        error: 'Configure SMTP host, account, and password first.'
      });
    }

    const sent = await sendEmail({
      to: config.user,
      subject: 'The Assets Gallery SMTP test',
      text: 'Your admin-panel SMTP configuration is working.'
    });

    if (!sent) {
      return res.status(400).json({
        error: 'Configure SMTP settings first.'
      });
    }

    res.json({
      message: 'Test email sent to the configured SMTP account.'
    });
  } catch (error) {
    emailError(error, 'SMTP test');
    res.status(502).json({
      error: 'SMTP test failed. Check the host, port, account, and app password.'
    });
  }
});

app.get('/category/:slug', (_req, res) => {
  res.sendFile(path.join(FRONTEND_DIR, 'catalog.html'));
});

app.get('/collections/:slug', (_req, res) => {
  res.sendFile(path.join(FRONTEND_DIR, 'catalog.html'));
});

app.get('/products/:slug', (_req, res) => {
  res.sendFile(path.join(FRONTEND_DIR, 'product.html'));
});

app.get(['/about.html', '/faq.html', '/privacy.html', '/shipping.html', '/returns.html', '/cancellation.html', '/terms.html'], (_req, res) => {
  res.sendFile(path.join(FRONTEND_DIR, 'information.html'));
});

function publicSiteOrigin() {
  const configured = String(process.env.PUBLIC_BASE_URL || `http://localhost:${PORT}`).trim();
  const url = new URL(configured);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new Error('PUBLIC_BASE_URL must be an http or https URL without credentials.');
  }
  return url.origin;
}

app.get('/robots.txt', (_req, res) => {
  try {
    const origin = publicSiteOrigin();
    res.type('text/plain').send(`User-agent: *\nAllow: /\nDisallow: /admin.html\nDisallow: /api/\nDisallow: /account.html\nDisallow: /checkout.html\nDisallow: /cart.html\nDisallow: /wishlist.html\nDisallow: /newsletter-unsubscribe.html\nSitemap: ${origin}/sitemap.xml\n`);
  } catch (error) {
    console.error('Could not generate robots.txt:', error.message);
    res.status(503).type('text/plain').send('Search metadata is temporarily unavailable.');
  }
});

app.get('/sitemap.xml', async (_req, res) => {
  try {
    const origin = publicSiteOrigin();
    const pages = [
      '/', '/catalog.html', '/collections.html', '/contact.html', '/about.html', '/faq.html',
      '/privacy.html', '/shipping.html', '/returns.html', '/cancellation.html', '/terms.html'
    ];

    const [categories, collections, products] = await Promise.all([
      database.query('SELECT slug FROM categories WHERE active = TRUE'),
      database.query('SELECT slug FROM collections WHERE active = TRUE'),
      database.query('SELECT slug FROM products WHERE active = TRUE')
    ]);

    const links = [
      ...pages,
      ...categories.rows.map(row => `/category/${row.slug}`),
      ...collections.rows.map(row => `/collections/${row.slug}`),
      ...products.rows.map(row => `/products/${row.slug}`)
    ];

    const escapeXml = value => String(value).replace(/[<>&"']/g, character => ({
      '<':'&lt;', '>':'&gt;', '&':'&amp;', '"':'&quot;', "'":'&apos;'
    })[character]);

    const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${links.map(link => `  <url><loc>${escapeXml(`${origin}${link}`)}</loc></url>`).join('\n')}\n</urlset>`;

    res.type('application/xml').send(xml);
  } catch (error) {
    console.error('Could not generate sitemap.xml:', error.message);
    res.status(503).type('text/plain').send('Sitemap is temporarily unavailable.');
  }
});

app.post('/api/chat', async (req, res) => {
  try {
    const n8nRes = await fetch('https://twenty-experts-raise.loca.lt/webhook/assets-gallery-chat', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Bypass-Tunnel-Reminder': 'true'
      },
      body: JSON.stringify(req.body || {})
    });
    const text = await n8nRes.text();
    try {
      res.status(n8nRes.status).json(JSON.parse(text));
    } catch {
      res.status(n8nRes.status).json({ output: text });
    }
  } catch (err) {
    res.status(502).json({ output: 'n8n server se rabta nahi ho saka.' });
  }
});

app.use((req, res) => {
  if (req.path.startsWith('/api/')) return res.status(404).json({ error: 'Endpoint not found' });
  res.status(404).sendFile(path.join(FRONTEND_DIR, 'not-found.html'));
});

app.use((error, req, res, _next) => {
  const status = Number.isInteger(error.status) && error.status >= 400 && error.status < 500 ? error.status : 500;
  const code = String(error.type || error.code || 'UNEXPECTED_ERROR').replace(/[^A-Z0-9_.-]/gi, '').slice(0, 40);
  console.error(`Request error (${status}): ${code}`);
  if (res.headersSent) return;
  const message = status === 400 ? 'The request body is invalid.' : status === 413 ? 'The request is too large.' : 'The request could not be completed.';
  if (req.path.startsWith('/api/')) return res.status(status).json({ error: message });
  res.status(status === 404 ? 404 : 500).sendFile(path.join(FRONTEND_DIR, 'server-error.html'));
});

if (require.main === module) {
  app.listen(PORT, () => console.log(`THE ASSETS GALLERY running at http://localhost:${PORT}`));
}

module.exports = app;
