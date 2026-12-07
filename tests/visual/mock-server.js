'use strict';
// Local-only static server + STATEFUL MOCK API for browser tests. No database or external service is contacted.
// It mirrors the real API contract (validation messages, status codes, response shapes) closely enough to exercise
// real frontend code paths: accounts, carts with stock limits, checkout, orders, admin CRUD.
// Control endpoints (test-only): POST /__mock/reset, GET /__mock/state, POST /__mock/config.
const http = require('http'), fs = require('fs'), path = require('path');
const { CATEGORIES, COLLECTION, PRODUCTS } = require('../../scripts/seed-sample-products');
const { STATIC_HEADERS } = require('../../backend/lib/security-headers');
const FRONT = path.join(__dirname, '../../frontend');
const MIME = { '.html':'text/html', '.css':'text/css', '.js':'text/javascript', '.svg':'image/svg+xml', '.jpeg':'image/jpeg', '.jpg':'image/jpeg', '.png':'image/png', '.json':'application/json', '.txt':'text/plain' };
const day = n => new Date(Date.now() - n * 86400000).toISOString();

let S;
function reset() {
  const cats = CATEGORIES.map((c, i) => ({ id: i + 1, name: c.name, slug: c.slug, description: c.description, image: c.image || '', active: true }));
  S = {
    cats, nextId: { product: 100, category: 50, address: 1, user: 10, order: 1, collection: 20 },
    collections: [{ id: 1, name: COLLECTION.name, slug: COLLECTION.slug, description: COLLECTION.description, image: COLLECTION.image, active: true }],
    products: PRODUCTS.map((p, i) => ({ id: i + 1, name: p.name, slug: p.slug, sku: 'TAG-' + (i + 1), categoryId: cats.findIndex(c => c.slug === p.category) + 1,
      description: p.desc, shortDescription: p.short, price: p.price, discountPrice: p.disc || null, stock: p.stock, image: p.image, active: true,
      featured: !!p.featured, bestSeller: !!p.bestSeller, newArrival: !!p.newArrival, collectionIds: [1] })),
    users: [{ id: 1, name: 'Test Admin', email: 'admin@example.test', role: 'admin', phone: '03000000000', password: 'AdminPass123', ver: 0, emailVerified: true, createdAt: day(60) },
            { id: 2, name: 'Test Customer', email: 'customer@example.test', role: 'customer', phone: '03001234567', password: 'CustomerPass123', ver: 0, emailVerified: true, createdAt: day(30), address: '', city: '', postalCode: '', country: 'Pakistan' },
            { id: 3, name: 'Other Customer', email: 'other@example.test', role: 'customer', phone: '03007654321', password: 'OtherPass12345', ver: 0, emailVerified: true, createdAt: day(20), address: '', city: '', postalCode: '', country: 'Pakistan' }],
    carts: {}, wishlists: {}, addresses: [{ id: 900, userId: 3, label: 'Other home', name: 'Other Customer', phone: '03007654321', address: 'Private St 1', city: 'Lahore', postalCode: '54000', country: 'Pakistan', isDefault: true }],
    orders: [], idempotency: {}, shipping: { fee: 350, freeThreshold: 2500 }, safepay: false, settings: { smtpHost: '', smtpPort: '', smtpUser: '', smtpFrom: '', environment: 'sandbox' },
    contact: [], coupons: { SAVE10: { code: 'SAVE10', pct: 10 } }
  };
}
reset();

const catOf = p => S.cats.find(c => c.id === p.categoryId);
const pub = p => ({ ...p, category: catOf(p)?.name || '', categorySlug: catOf(p)?.slug || '', images: [p.image], active: p.active, createdAt: day(1) });
const unitPrice = p => p.discountPrice || p.price;
const userFromToken = tok => {
  if (!tok) return null;
  if (tok === 'mock-admin' || tok === 'mock-admin-empty') return S.users[0];
  if (tok === 'mock-customer') return S.users[1].ver === 0 ? S.users[1] : null;
  const m = /^tok-(\d+)-(\d+)$/.exec(tok);
  if (!m) return null;
  const u = S.users.find(x => x.id === Number(m[1]));
  return u && u.ver === Number(m[2]) ? u : null;
};
const tokenFor = u => `tok-${u.id}-${u.ver}`;
const publicUser = u => ({ id: u.id, name: u.name, email: u.email, phone: u.phone, address: u.address || '', city: u.city || '', postalCode: u.postalCode || '', country: u.country || 'Pakistan', role: u.role, emailVerified: u.emailVerified });
const json = (res, code, body) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
const readBody = req => new Promise(resolve => { let d = ''; req.on('data', c => d += c); req.on('end', () => { try { resolve(d && !String(req.headers['content-type'] || '').startsWith('multipart') ? JSON.parse(d) : {}); } catch { resolve({}); } }); });
const cartItems = id => (S.carts[id] || []).map(l => { const p = S.products.find(x => x.id === l.id); return { ...pub(p), price: unitPrice(p), quantity: l.quantity }; });
const isEmail = v => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v);

async function api(req, res, url) {
  const p = url.pathname, m = req.method, body = await readBody(req);
  const auth = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  const user = userFromToken(auth);
  const cartId = String(req.headers['x-cart-id'] || '');
  let r;
  // ----- public catalogue -----
  if (m === 'GET' && p === '/api/products') {
    let list = S.products.filter(x => x.active); const q = (url.searchParams.get('q') || '').toLowerCase(), c = url.searchParams.get('category');
    if (q) list = list.filter(x => (x.name + x.description).toLowerCase().includes(q));
    if (c) list = list.filter(x => catOf(x)?.slug === c);
    if (url.searchParams.get('featured') === 'true') list = list.filter(x => x.featured);
    const min = Number(url.searchParams.get('minPrice')), max = Number(url.searchParams.get('maxPrice'));
    if (min) list = list.filter(x => unitPrice(x) >= min); if (max) list = list.filter(x => unitPrice(x) <= max);
    const sort = url.searchParams.get('sort');
    if (sort === 'price_asc') list.sort((a, b) => unitPrice(a) - unitPrice(b)); if (sort === 'price_desc') list.sort((a, b) => unitPrice(b) - unitPrice(a));
    return json(res, 200, list.map(pub));
  }
  if (m === 'GET' && (r = p.match(/^\/api\/products\/([^/]+)$/))) { const x = S.products.find(y => y.active && (y.slug === r[1] || String(y.id) === r[1])); return x ? json(res, 200, { ...pub(x), reviews: [], rating: null, reviewCount: 0, canReview: false, reviewMessage: 'Sign in to review.' }) : json(res, 404, { error: 'Product not found.' }); }
  if (m === 'GET' && p === '/api/categories') return json(res, 200, S.cats.filter(c => c.active).map(c => ({ ...c, productCount: S.products.filter(x => x.active && x.categoryId === c.id).length })));
  if (m === 'GET' && (r = p.match(/^\/api\/categories\/([^/]+)$/))) { const c = S.cats.find(x => x.slug === r[1]); return c ? json(res, 200, { ...c, products: S.products.filter(x => x.categoryId === c.id).map(pub) }) : json(res, 404, { error: 'Category not found.' }); }
  if (m === 'GET' && p === '/api/collections') return json(res, 200, S.collections.map(c => ({ ...c, productCount: S.products.length })));
  if (m === 'GET' && p.startsWith('/api/collections/')) return json(res, 200, { ...S.collections[0], products: S.products.map(pub) });
  if (p === '/api/payment-methods') return json(res, 200, { safepay: S.safepay });
  if (p === '/api/shipping-configuration') return json(res, 200, S.shipping);
  // ----- cart -----
  if (p === '/api/cart' && m === 'GET') return json(res, 200, cartItems(cartId));
  if (p === '/api/cart' && m === 'POST') {
    const id = Number(body.id), qty = Number(body.quantity || 1); const prod = S.products.find(x => x.id === id && x.active);
    if (!Number.isInteger(id) || !Number.isInteger(qty) || qty < 1) return json(res, 400, { error: 'Choose a valid product quantity.' });
    if (!prod) return json(res, 404, { error: 'Product not found.' });
    const cart = S.carts[cartId] = S.carts[cartId] || []; const line = cart.find(l => l.id === id); const next = (line?.quantity || 0) + qty;
    if (next > prod.stock) return json(res, 409, { error: 'There is not enough stock for that quantity.' });
    if (line) line.quantity = next; else cart.push({ id, quantity: next });
    return json(res, 201, cartItems(cartId));
  }
  if ((r = p.match(/^\/api\/cart\/(\d+)$/))) {
    const id = Number(r[1]), cart = S.carts[cartId] || [], line = cart.find(l => l.id === id), prod = S.products.find(x => x.id === id);
    if (m === 'PATCH') { const qty = Number(body.quantity);
      if (!Number.isInteger(qty) || qty < 1) return json(res, 400, { error: 'Quantity must be a positive whole number.' });
      if (qty > prod.stock) return json(res, 409, { error: 'There is not enough stock for that quantity.' });
      if (!line) return json(res, 404, { error: 'Cart item not found.' }); line.quantity = qty; return json(res, 200, cartItems(cartId)); }
    if (m === 'DELETE') { S.carts[cartId] = cart.filter(l => l.id !== id); return json(res, 200, cartItems(cartId)); }
  }
  S.wishlists = S.wishlists || {};
  if (p === '/api/wishlist' && m === 'GET') return json(res, 200, S.wishlists[cartId] || []);
  if (p === '/api/wishlist/toggle' && m === 'POST') {
    const id = Number(body.id); if (!S.products.some(x => x.id === id && x.active)) return json(res, 404, { error: 'Product not found.' });
    const list = S.wishlists[cartId] = S.wishlists[cartId] || []; const at = list.indexOf(id); if (at >= 0) list.splice(at, 1); else list.push(id); return json(res, 200, list);
  }
  if (p === '/api/wishlist/move-to-cart' && m === 'POST') {
    const id = Number(body.id), list = S.wishlists[cartId] || [], at = list.indexOf(id), prod = S.products.find(x => x.id === id);
    if (at < 0) return json(res, 404, { error: 'That product is no longer in your wishlist.' });
    const cart = S.carts[cartId] = S.carts[cartId] || [], line = cart.find(l => l.id === id);
    if ((line?.quantity || 0) + 1 > prod.stock) return json(res, 409, { error: 'There is not enough stock for that quantity.' });
    if (line) line.quantity++; else cart.push({ id, quantity: 1 }); list.splice(at, 1); return json(res, 200, { wishlist: list, cart: cartItems(cartId) });
  }
  if (p === '/api/coupons/validate' && m === 'POST') {
    const c = S.coupons[String(body.code || '').toUpperCase()]; if (!c) return json(res, 409, { error: 'That discount code is not valid.' });
    const sub = cartItems(cartId).reduce((s, i) => s + i.price * i.quantity, 0); return json(res, 200, { code: c.code, discount: Math.floor(sub * c.pct / 100) });
  }
  // ----- auth & account -----
  if (p === '/api/auth/register' && m === 'POST') {
    const name = String(body.name || '').trim(), email = String(body.email || '').trim().toLowerCase(), phone = String(body.phone || '').trim(), pw = String(body.password || '');
    if (!name || name.length > 100) return json(res, 400, { error: 'Enter your name (up to 100 characters).' });
    if (!isEmail(email)) return json(res, 400, { error: 'Enter a valid email address.' });
    if (!/^[+()\d\s.-]{7,25}$/.test(phone)) return json(res, 400, { error: 'Enter a valid phone number.' });
    if (pw.length < 8) return json(res, 400, { error: 'Choose a password of 8 to 72 characters.' });
    if (S.users.some(u => u.email === email)) return json(res, 409, { error: 'An account with this email already exists.' });
    const u = { id: S.nextId.user++, name, email, phone, password: pw, role: 'customer', ver: 0, emailVerified: false, createdAt: new Date().toISOString(), country: 'Pakistan' }; S.users.push(u);
    return json(res, 201, { token: tokenFor(u), user: publicUser(u), emailSent: true, emailStatus: 'sent' });
  }
  if (p === '/api/auth/login' && m === 'POST') {
    const u = S.users.find(x => x.email === String(body.email || '').trim().toLowerCase());
    if (!u || u.password !== String(body.password || '')) return json(res, 401, { error: 'Invalid email or password.' });
    const t = u.role === 'admin' ? 'mock-admin' : (u.id === 2 ? 'mock-customer' : tokenFor(u)); return json(res, 200, { token: t, user: publicUser(u) });
  }
  if (p === '/api/auth/me') {
    if (auth === 'mock-500') return json(res, 500, { error: 'Temporary failure' });
    return user ? json(res, 200, { user: publicUser(user) }) : json(res, 401, { error: 'Authentication required.' });
  }
  if (p.startsWith('/api/auth/') || p.startsWith('/api/account/')) {
    if (!user) return json(res, 401, { error: 'Authentication required.' });
    if (p === '/api/auth/profile' && m === 'PUT') {
      const email = String(body.email || '').trim().toLowerCase(), name = String(body.name || '').trim(), phone = String(body.phone || '').trim();
      if (!name || !isEmail(email) || !phone) return json(res, 400, { error: 'Name, a valid email, and phone number are required.' });
      if (!/^[+()\d\s.-]{7,25}$/.test(phone)) return json(res, 400, { error: 'One of the details is too long or not in a valid format.' });
      const changed = email !== user.email;
      if (changed && body.currentPassword !== user.password) return json(res, 400, { error: 'Enter your current password to change your email address.' });
      if (changed && S.users.some(u => u.email === email)) return json(res, 409, { error: 'An account with this email already exists.' });
      Object.assign(user, { name, email, phone, address: body.address || '', city: body.city || '', postalCode: body.postalCode || '', country: body.country || 'Pakistan' });
      const out = { user: publicUser(user) }; if (changed) { user.ver++; user.emailVerified = false; out.token = tokenFor(user); out.emailStatus = 'sent'; } return json(res, 200, out);
    }
    if (p === '/api/auth/change-password' && m === 'POST') {
      const cur = String(body.currentPassword || ''), nw = String(body.newPassword || '');
      if (nw.length < 8) return json(res, 400, { error: 'Choose a new password of 8 to 72 characters.' });
      if (nw === cur) return json(res, 400, { error: 'Choose a new password that is different from the current one.' });
      if (cur !== user.password) return json(res, 400, { error: 'Your current password is incorrect.' });
      user.password = nw; user.ver++; return json(res, 200, { message: 'Your password has been changed. Other devices have been signed out.', token: tokenFor(user) });
    }
    if (p === '/api/auth/email-verification/request') return json(res, 200, { emailStatus: 'sent' });
    if (p === '/api/account/orders' && m === 'GET') return json(res, 200, { orders: S.orders.filter(o => o.userId === user.id).map(o => ({ id: o.id, subtotal: o.subtotal, shipping: o.shipping, discount: o.discount, coupon_code: o.coupon, total: o.total, status: o.status, payment_status: o.paymentStatus, payment_method: o.paymentMethod, tracking_number: o.tracking, created_at: o.createdAt, items: o.items.map(i => ({ name: i.name, image: i.image, quantity: i.quantity, price: i.price })) })) });
    if (p === '/api/account/addresses' && m === 'GET') return json(res, 200, { addresses: S.addresses.filter(a => a.userId === user.id) });
    const need = ['label', 'name', 'phone', 'address', 'city', 'postalCode', 'country'];
    if (p === '/api/account/addresses' && m === 'POST') {
      if (need.some(k => !String(body[k] || '').trim())) return json(res, 400, { error: 'Enter every address field (label up to 50 characters).' });
      if (body.isDefault) S.addresses.filter(a => a.userId === user.id).forEach(a => a.isDefault = false);
      const a = { id: S.nextId.address++, userId: user.id, ...Object.fromEntries(need.map(k => [k, String(body[k]).trim()])), isDefault: !!body.isDefault || !S.addresses.some(x => x.userId === user.id) }; S.addresses.push(a); return json(res, 201, { address: a });
    }
    if ((r = p.match(/^\/api\/account\/addresses\/(\d+)$/))) {
      const a = S.addresses.find(x => x.id === Number(r[1]) && x.userId === user.id);   // ownership: other users' ids are 404
      if (!a) return json(res, 404, { error: 'Address not found.' });
      if (m === 'PUT') { if (need.some(k => !String(body[k] || '').trim())) return json(res, 400, { error: 'Enter every address field (label up to 50 characters).' });
        if (body.isDefault) S.addresses.filter(x => x.userId === user.id).forEach(x => x.isDefault = false);
        Object.assign(a, Object.fromEntries(need.map(k => [k, String(body[k]).trim()])), { isDefault: !!body.isDefault }); return json(res, 200, { address: a }); }
      if (m === 'DELETE') { S.addresses = S.addresses.filter(x => x !== a); return json(res, 200, { deleted: true }); }
    }
  }
  // ----- checkout -----
  if (p === '/api/orders' && m === 'POST' || p === '/api/payments/safepay/checkout' && m === 'POST') {
    const f = ['name', 'email', 'phone', 'address', 'city', 'postalCode', 'country'], c = Object.fromEntries(f.map(k => [k, String(body[k] || '').trim()]));
    if (f.some(k => !c[k]) || !isEmail(c.email)) return json(res, 400, { error: 'Enter valid details in all required checkout fields.' });
    const key = String(req.headers['idempotency-key'] || '');
    if (!/^[a-zA-Z0-9-]{12,100}$/.test(key)) return json(res, 400, { error: 'Checkout session expired. Please reload checkout and try again.' });
    if (S.idempotency[key]) return json(res, 200, { ...S.idempotency[key], duplicate: true });
    const items = cartItems(cartId); if (!items.length) return json(res, 400, { error: 'Your bag is empty.' });
    for (const i of items) { const prod = S.products.find(x => x.id === i.id); if (!prod.active || i.quantity > prod.stock) return json(res, 409, { error: `${i.name} is no longer available in that quantity.` }); }
    const subtotal = items.reduce((s, i) => s + i.price * i.quantity, 0);     // server-side price (discounted unit price)
    const cp = body.couponCode ? S.coupons[String(body.couponCode).toUpperCase()] : null;
    if (body.couponCode && !cp) return json(res, 409, { error: 'This discount code is no longer valid for this order. Remove it and try again.' });
    const discount = cp ? Math.floor(subtotal * cp.pct / 100) : 0, shipping = S.shipping.freeThreshold > 0 && subtotal >= S.shipping.freeThreshold ? 0 : S.shipping.fee;
    if (p === '/api/payments/safepay/checkout') { if (!S.safepay) return json(res, 503, { error: 'Card payments are not configured.' }); return json(res, 200, { checkoutUrl: 'https://sandbox.api.getsafepay.com/checkout/mock-session', orderId: 'TAG-PENDING' }); }
    if (!['cod', 'bank_transfer'].includes(body.paymentMethod)) return json(res, 400, { error: 'Choose a supported payment method.' });
    const order = { id: 'TAG-' + String(S.nextId.order++).padStart(6, '0') + '-mock', userId: user?.id || null, customer: c, items: items.map(i => ({ id: i.id, name: i.name, image: i.image, quantity: i.quantity, price: i.price })), subtotal, shipping, discount, coupon: cp?.code || null,
      total: subtotal - discount + shipping, status: 'confirmed', paymentStatus: 'unpaid', paymentMethod: body.paymentMethod, tracking: null, createdAt: new Date().toISOString() };
    items.forEach(i => { S.products.find(x => x.id === i.id).stock -= i.quantity; }); S.carts[cartId] = []; S.orders.unshift(order);
    const out = { id: order.id, customer: order.customer, items: order.items, subtotal: order.subtotal, shipping: order.shipping, discount: order.discount, couponCode: order.coupon, total: order.total, status: order.status, createdAt: order.createdAt, emailStatus: 'not_configured', emailSent: false }; S.idempotency[key] = { id: order.id, total: order.total, status: order.status }; return json(res, 201, out);
  }
  // ----- admin -----
  if (p.startsWith('/api/admin')) {
    if (!user) return json(res, 401, { error: 'Authentication required.' });
    if (user.role !== 'admin') return json(res, 403, { error: 'Administrator access is required.' });
    if (p === '/api/admin/overview') {
      if (auth === 'mock-admin-empty') return json(res, 200, { revenue: 0, orders: 0, customers: 0, products: 0, pendingOrders: 0, processingOrders: 0, completedOrders: 0, cancelledOrders: 0, lowStock: [], recentOrders: [], recentCustomers: [], topProducts: [], salesTrend: [] });
      const live = S.orders.filter(o => o.status !== 'cancelled'), sum = (...s) => S.orders.filter(o => s.includes(o.status)).length;
      return json(res, 200, { revenue: live.reduce((a, o) => a + o.total, 0) + 61400, orders: live.length + 7, customers: S.users.filter(u => u.role === 'customer').length, products: S.products.filter(x => x.active).length, pendingOrders: sum('pending_payment', 'payment_review') + 2, processingOrders: sum('confirmed', 'processing', 'shipped', 'out_for_delivery') + 2, completedOrders: sum('delivered') + 3, cancelledOrders: sum('cancelled') + 1,
        lowStock: S.products.filter(x => x.active && x.stock <= 5).map(x => ({ id: x.id, name: x.name, sku: x.sku, stock: x.stock })),
        recentOrders: [{ id: 'ord_20261201_a1b2c3d4', customer: 'Ayesha Khan', total: 9500, status: 'processing', paymentStatus: 'unpaid', createdAt: day(1) }, { id: 'ord_20261130_e5f6a7b8', customer: 'Bilal Ahmed', total: 8900, status: 'delivered', paymentStatus: 'paid', createdAt: day(5) }],
        recentCustomers: [{ id: 4, name: 'Ayesha Khan', email: 'ayesha@example.test', createdAt: day(2) }],
        topProducts: [{ id: 2, name: 'Nissan GT-R R35 3D Wall Art', quantity: 4, revenue: 31600 }, { id: 1, name: 'Lamborghini Huracán 3D Wall Art', quantity: 2, revenue: 19000 }],
        salesTrend: [{ date: day(1).slice(0, 10), orders: 2, revenue: 18400 }, { date: day(5).slice(0, 10), orders: 1, revenue: 8900 }, { date: day(12).slice(0, 10), orders: 4, revenue: 34100 }] });
    }
    if (/\/image$/.test(p) && m === 'POST') return String(req.headers['content-type']).startsWith('multipart/form-data') ? json(res, 201, { image: '/assets/images/products/ford-mustang-gt-3d-wall-art.svg' }) : json(res, 400, { error: 'Choose an image to upload.' });
    const adminProduct = x => ({ ...pub(x), active: x.active ? 1 : 0 });
    if (p === '/api/admin/products' && m === 'GET') return json(res, 200, S.products.map(adminProduct));
    const validProduct = b => {
      const price = Number(b.price), dp = b.discountPrice === null || b.discountPrice === undefined || b.discountPrice === '' ? null : Number(b.discountPrice), stock = Number(b.stock);
      if (!String(b.name || '').trim() || String(b.name).length > 160) return 'Enter a product name (up to 160 characters).';
      if (!Number.isSafeInteger(price) || price < 1) return 'Enter a valid price.';
      if (dp !== null && (!Number.isSafeInteger(dp) || dp < 1 || dp >= price)) return 'Discount price must be lower than the regular price.';
      if (!Number.isSafeInteger(stock) || stock < 0) return 'Enter a valid stock quantity.';
      if (!S.cats.some(c => c.id === Number(b.categoryId))) return 'Choose a valid category.';
      if (!String(b.description || '').trim()) return 'Enter a product description.'; return null;
    };
    if (p === '/api/admin/products' && m === 'POST') {
      const err = validProduct(body); if (err) return json(res, 400, { error: err });
      const slug = String(body.slug || body.name).toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
      if (S.products.some(x => x.slug === slug)) return json(res, 409, { error: 'A product with that URL already exists.' });
      const np = { id: S.nextId.product++, name: body.name.trim(), slug, sku: body.sku || '', categoryId: Number(body.categoryId), description: body.description, shortDescription: '', price: Number(body.price), discountPrice: body.discountPrice ? Number(body.discountPrice) : null, stock: Number(body.stock), image: body.image, active: true, featured: !!body.featured, bestSeller: !!body.bestSeller, newArrival: !!body.newArrival, collectionIds: body.collectionIds || [] };
      S.products.push(np); return json(res, 201, adminProduct(np));
    }
    if ((r = p.match(/^\/api\/admin\/products\/(\d+)$/))) {
      const x = S.products.find(y => y.id === Number(r[1])); if (!x) return json(res, 404, { error: 'Product not found.' });
      if (m === 'PUT') { const merged = { ...x, ...body }; const err = validProduct(merged); if (err) return json(res, 400, { error: err });
        if (Number(body.stock) !== x.stock && !String(body.stockReason || '').trim()) return json(res, 400, { error: 'Enter a reason for the stock adjustment.' });
        Object.assign(x, { name: merged.name.trim(), slug: merged.slug, sku: merged.sku, categoryId: Number(merged.categoryId), description: merged.description, price: Number(merged.price), discountPrice: merged.discountPrice ? Number(merged.discountPrice) : null, stock: Number(merged.stock), image: merged.image || x.image, active: !!merged.active, featured: !!merged.featured, bestSeller: !!merged.bestSeller, newArrival: !!merged.newArrival, collectionIds: merged.collectionIds || [] });
        return json(res, 200, adminProduct(x)); }
      if (m === 'DELETE') { x.active = false; return json(res, 200, { deleted: true }); }
    }
    if (p === '/api/admin/categories' && m === 'GET') return json(res, 200, S.cats.map(c => ({ ...c, active: c.active ? 1 : 0, productCount: S.products.filter(x => x.categoryId === c.id).length })));
    if (p === '/api/admin/categories' && m === 'POST') { if (!String(body.name || '').trim()) return json(res, 400, { error: 'Enter a category name.' }); const slug = body.slug || String(body.name).toLowerCase().replace(/[^a-z0-9]+/g, '-'); if (S.cats.some(c => c.slug === slug)) return json(res, 409, { error: 'A category with that name or URL already exists.' }); const c = { id: S.nextId.category++, name: body.name.trim(), slug, description: body.description || '', image: body.image || '', active: true }; S.cats.push(c); return json(res, 201, c); }
    if ((r = p.match(/^\/api\/admin\/categories\/(\d+)$/))) { const c = S.cats.find(x => x.id === Number(r[1])); if (!c) return json(res, 404, { error: 'Category not found.' });
      if (m === 'PUT') { Object.assign(c, { name: body.name, slug: body.slug, description: body.description, image: body.image, active: !!body.active }); return json(res, 200, c); }
      if (m === 'DELETE') { if (S.products.some(x => x.categoryId === c.id)) return json(res, 409, { error: 'Move or remove the products in this category before deleting it.' }); S.cats = S.cats.filter(x => x !== c); return json(res, 200, { deleted: true }); } }
    if (p === '/api/admin/collections' && m === 'GET') return json(res, 200, S.collections.map(c => ({ ...c, active: c.active ? 1 : 0, productCount: S.products.length })));
    if (p === '/api/admin/orders' && m === 'GET') return json(res, 200, S.orders.map(o => ({ id: o.id, total: o.total, status: o.status, payment_status: o.paymentStatus, payment_method: o.paymentMethod, discount: o.discount, coupon_code: o.coupon, tracking_number: o.tracking, created_at: o.createdAt, email_sent: 0, customer: o.customer, items: o.items })));
    if ((r = p.match(/^\/api\/admin\/orders\/([^/]+)$/)) && m === 'PATCH') { const o = S.orders.find(x => x.id === decodeURIComponent(r[1])); if (!o) return json(res, 404, { error: 'Order not found.' });
      const allowed = ['pending_payment', 'confirmed', 'processing', 'shipped', 'out_for_delivery', 'delivered', 'cancelled']; if (!allowed.includes(body.status)) return json(res, 400, { error: 'Choose a valid order status.' });
      if (o.status === 'cancelled' && body.status !== 'cancelled') return json(res, 409, { error: 'A cancelled order cannot be reopened.' });
      if (body.status === 'cancelled' && o.status !== 'cancelled') o.items.forEach(i => { const pr = S.products.find(x => x.id === i.id); if (pr) pr.stock += i.quantity; });   // stock returned
      o.status = body.status; o.tracking = String(body.trackingNumber || '').slice(0, 100) || null; return json(res, 200, { id: o.id, status: o.status, emailStatus: 'not_configured' }); }
    if (p === '/api/admin/customers' && m === 'GET') return json(res, 200, S.users.filter(u => u.role === 'customer').map(u => ({ id: u.id, name: u.name, email: u.email, phone: u.phone, address: u.address || '', city: u.city || '', postalCode: u.postalCode || '', country: u.country || '', created_at: u.createdAt })));
    if (p === '/api/admin/settings' && m === 'GET') return json(res, 200, { encryptionReady: true, undecryptableSettings: [], smtp: { host: S.settings.smtpHost, port: S.settings.smtpPort, user: S.settings.smtpUser, from: S.settings.smtpFrom, configured: !!S.settings.smtpHost && !!S.settings.smtpUser }, safepay: { environment: S.settings.environment, configured: false, hasApiSecret: false, hasMerchantKey: false, hasWebhookSecret: false }, shipping: { fee: S.shipping.fee, freeThreshold: S.shipping.freeThreshold } });
    if (p === '/api/admin/settings' && m === 'PUT') {
      for (const k of ['shippingFee', 'freeShippingThreshold']) if (body[k] !== undefined && (!/^\d+$/.test(String(body[k])) || Number(body[k]) > 10000000)) return json(res, 400, { error: `${k === 'shippingFee' ? 'Shipping fee' : 'Free-shipping threshold'} must be a whole number between 0 and 10,000,000.` });
      if (body.smtpPort && (!Number.isInteger(Number(body.smtpPort)) || Number(body.smtpPort) < 1 || Number(body.smtpPort) > 65535)) return json(res, 400, { error: 'Enter a valid SMTP port.' });
      if (body.smtpHost && !/^[A-Za-z0-9.-]{1,253}$/.test(body.smtpHost)) return json(res, 400, { error: 'Enter a valid SMTP host name.' });
      if (body.smtpFrom && /[\r\n]/.test(body.smtpFrom)) return json(res, 400, { error: 'One of the credential fields is invalid or too long.' });
      if (body.shippingFee !== undefined) S.shipping.fee = Number(body.shippingFee); if (body.freeShippingThreshold !== undefined) S.shipping.freeThreshold = Number(body.freeShippingThreshold);
      Object.assign(S.settings, { smtpHost: body.smtpHost || S.settings.smtpHost, smtpPort: body.smtpPort || S.settings.smtpPort, smtpUser: body.smtpUser || S.settings.smtpUser, smtpFrom: body.smtpFrom || S.settings.smtpFrom, environment: body.safepayEnvironment || S.settings.environment });
      return json(res, 200, { ok: true });
    }
    if (p === '/api/admin/settings/test-email' && m === 'POST') return S.settings.smtpHost ? json(res, 200, { message: 'Test email sent to the configured SMTP account.' }) : json(res, 400, { error: 'Configure SMTP host, account, and password first.' });
    if (p === '/api/admin/contact-messages') return json(res, 200, S.contact);
    return json(res, 200, []);
  }
  if (p === '/api/contact' && m === 'POST') { if (!body.name || !isEmail(String(body.email || '')) || String(body.subject || '').length < 3 || String(body.message || '').length < 10) return json(res, 400, { error: 'Enter a valid name, email, subject, and message.' }); S.contact.push({ id: S.contact.length + 1, ...body, status: 'new', created_at: new Date().toISOString() }); return json(res, 201, { message: 'Your message has been received.', emailStatus: 'not_configured' }); }
  return json(res, 404, { error: 'Mock: not implemented' });
}
function rewrite(p) { if (p.startsWith('/products/')) return '/product.html'; if (p.startsWith('/category/') || p.startsWith('/collections/')) return '/catalog.html'; return p; }
http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  if (url.pathname === '/__mock/reset') { reset(); return json(res, 200, { ok: true }); }
  if (url.pathname === '/__mock/state') return json(res, 200, { orders: S.orders, products: S.products, addresses: S.addresses, users: S.users.map(u => ({ id: u.id, email: u.email, name: u.name, ver: u.ver })), settings: S.settings, shipping: S.shipping });
  if (url.pathname === '/__mock/config' && req.method === 'POST') { const b = await readBody(req); if ('safepay' in b) S.safepay = !!b.safepay; if (b.stock) for (const [id, n] of Object.entries(b.stock)) S.products.find(x => x.id === Number(id)).stock = n; return json(res, 200, { ok: true }); }
  if (url.pathname.startsWith('/api/')) return api(req, res, url);
  let p = rewrite(decodeURIComponent(url.pathname)); if (p === '/') p = '/index.html';
  let f = path.join(FRONT, p); if (!f.startsWith(FRONT)) { res.writeHead(403); return res.end(); }
  if (!fs.existsSync(f) && fs.existsSync(f + '.html')) f += '.html';
  if (!fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404, { 'Content-Type': 'text/html', ...STATIC_HEADERS }); return res.end(fs.readFileSync(path.join(FRONT, 'not-found.html'))); }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream', ...STATIC_HEADERS }); fs.createReadStream(f).pipe(res);
}).listen(process.env.PORT || 4173, () => console.log('mock server on', process.env.PORT || 4173));
