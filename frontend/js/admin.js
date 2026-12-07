import { formatPKR } from '/js/format.js';
const token = localStorage.getItem('tag-auth-token');
const message = document.querySelector('.admin-message');
const money = formatPKR;
let catalogCategories = [];
let catalogCollections = [];

async function api(url, options = {}) {
  const headers = { Authorization:`Bearer ${token}`, ...options.headers };
  if (options.body && !(options.body instanceof FormData)) headers['Content-Type'] = 'application/json';
  const response = await fetch(url, { ...options, headers });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(data.error || 'Request failed.');
    error.status = response.status;
    error.code = data.code;
    error.details = data;
    throw error;
  }
  return data;
}

let notifyTimer = 0;
function notify(text, isError = false) {
  message.textContent = text;
  message.classList.toggle('error', isError);
  message.classList.toggle('success', !isError);
  // Toast-style: clears itself so a stale message never lingers (errors stay a little longer).
  window.clearTimeout(notifyTimer);
  if (text) notifyTimer = window.setTimeout(() => { message.textContent = ''; }, isError ? 10000 : 5000);
}

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

const text = (id, value) => { const node = document.querySelector(id); if (node) node.textContent = value; };
const shortDate = value => { const d = new Date(value); return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString('en-PK', { day:'numeric', month:'short', year:'numeric' }); };
const statusLabel = value => String(value || '').replace(/_/g, ' ');

function fillMiniList(selector, rows, emptyText, render) {
  const list = document.querySelector(selector);
  if (!list) return;
  list.replaceChildren();
  if (!rows.length) { list.append(element('li', 'admin-empty', emptyText)); return; }
  for (const row of rows) {
    const [main, meta, aside] = render(row);
    const item = element('li', 'admin-mini-item');
    const left = element('div', 'admin-mini-main');
    left.append(element('strong', '', main), element('span', '', meta));
    item.append(left, element('b', '', aside));
    list.append(item);
  }
}

// Daily revenue bars drawn as inline SVG from real data only (days with no orders show as zero).
function renderTrend(points) {
  const holder = document.querySelector('#salesTrend');
  if (!holder) return;
  holder.replaceChildren();
  const byDay = new Map(points.map(point => [point.date, point]));
  const days = [];
  for (let offset = 29; offset >= 0; offset -= 1) {
    const date = new Date(Date.now() - offset * 86400000).toISOString().slice(0, 10);
    days.push({ date, revenue: byDay.get(date)?.revenue || 0, orders: byDay.get(date)?.orders || 0 });
  }
  const total = days.reduce((sum, day) => sum + day.revenue, 0);
  const orderCount = days.reduce((sum, day) => sum + day.orders, 0);
  text('#trendSummary', orderCount ? `${orderCount} ${orderCount === 1 ? 'order' : 'orders'} · ${money(total)}` : '');
  if (!orderCount) { holder.append(element('p', 'admin-empty', 'No orders in the last 30 days yet.')); return; }
  const max = Math.max(...days.map(day => day.revenue), 1);
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 600 160'); svg.setAttribute('preserveAspectRatio', 'none'); svg.setAttribute('aria-hidden', 'true');
  days.forEach((day, index) => {
    const height = Math.max(day.revenue ? 4 : 1, Math.round((day.revenue / max) * 140));
    const rect = document.createElementNS(ns, 'rect');
    rect.setAttribute('x', String(index * 20 + 3)); rect.setAttribute('y', String(150 - height));
    rect.setAttribute('width', '14'); rect.setAttribute('height', String(height)); rect.setAttribute('rx', '2');
    rect.setAttribute('class', day.revenue ? 'trend-bar' : 'trend-bar trend-bar-empty');
    const title = document.createElementNS(ns, 'title');
    title.textContent = `${shortDate(day.date)}: ${money(day.revenue)} (${day.orders} ${day.orders === 1 ? 'order' : 'orders'})`;
    rect.append(title); svg.append(rect);
  });
  holder.append(svg);
  holder.setAttribute('aria-label', `Daily revenue for the last 30 days: ${orderCount} orders, ${money(total)} in total.`);
}

async function loadOverview() {
  const stats = await api('/api/admin/overview');
  text('#statRevenue', money(stats.revenue));
  text('#statOrders', stats.orders);
  text('#statCustomers', stats.customers);
  text('#statProducts', stats.products);
  text('#statPending', stats.pendingOrders ?? '—');
  text('#statProcessing', stats.processingOrders ?? '—');
  text('#statCompleted', stats.completedOrders ?? '—');
  text('#statLowStock', Array.isArray(stats.lowStock) ? stats.lowStock.length : '—');
  fillMiniList('#recentOrdersList', stats.recentOrders || [], 'No orders yet.',
    order => [`#${String(order.id).slice(-8)} · ${order.customer || 'Customer'}`, `${shortDate(order.createdAt)} · ${statusLabel(order.status)} · ${order.paymentStatus || 'unpaid'}`, money(order.total)]);
  fillMiniList('#topProductsList', stats.topProducts || [], 'No sales recorded yet.',
    product => [product.name, `${product.quantity} sold`, money(product.revenue)]);
  fillMiniList('#lowStockList', stats.lowStock || [], 'All active products are well stocked.',
    product => [product.name, product.sku ? `SKU ${product.sku}` : 'No SKU', product.stock === 0 ? 'Sold out' : `${product.stock} left`]);
  fillMiniList('#recentCustomersList', stats.recentCustomers || [], 'No customers yet.',
    customer => [customer.name || 'Customer', customer.email, shortDate(customer.createdAt)]);
  renderTrend(stats.salesTrend || []);
}

// Client-side list filtering (the lists are already fully loaded). Cards carry data-search / data-status.
function applyListFilter({ listSelector, searchSelector, statusSelector, countSelector, noun }) {
  const query = (document.querySelector(searchSelector)?.value || '').trim().toLowerCase();
  const status = statusSelector ? document.querySelector(statusSelector)?.value || '' : '';
  const cards = [...document.querySelectorAll(`${listSelector} > article`)];
  let shown = 0;
  for (const card of cards) {
    const matchesText = !query || (card.dataset.search || '').includes(query);
    const matchesStatus = !status || (card.dataset.status || '').split(' ').includes(status);
    card.hidden = !(matchesText && matchesStatus);
    if (!card.hidden) shown += 1;
  }
  const count = document.querySelector(countSelector);
  if (count) count.textContent = cards.length ? (shown === cards.length ? `${cards.length} ${noun}` : `Showing ${shown} of ${cards.length} ${noun}`) : '';
  const list = document.querySelector(listSelector);
  list.querySelector('.admin-no-match')?.remove();
  if (cards.length && !shown) list.append(element('p', 'admin-help admin-no-match', `No ${noun} match your search.`));
}
const productFilter = () => applyListFilter({ listSelector:'#productList', searchSelector:'#productSearch', statusSelector:'#productStatusFilter', countSelector:'#productCount', noun:'products' });
const orderFilter = () => applyListFilter({ listSelector:'#orderList', searchSelector:'#orderSearch', statusSelector:'#orderStatusFilter', countSelector:'#orderCount', noun:'orders' });
const customerFilter = () => applyListFilter({ listSelector:'#customerList', searchSelector:'#customerSearch', countSelector:'#customerCount', noun:'customers' });

async function uploadCatalogImage(file, kind) {
  const imageData = new FormData();
  imageData.append('image', file);
  const uploaded = await api(`/api/admin/${kind}/image`, { method:'POST', body:imageData });
  return uploaded.image;
}

function fillOptions(select, entries, selectedIds = [], placeholder = '') {
  select.replaceChildren();
  if (placeholder) {
    const option = element('option', '', placeholder);
    option.value = '';
    select.append(option);
  }
  for (const entry of entries) {
    const option = element('option', '', entry.name);
    option.value = entry.id;
    option.selected = selectedIds.includes(entry.id);
    select.append(option);
  }
}

async function loadCatalogOptions() {
  [catalogCategories, catalogCollections] = await Promise.all([
    api('/api/admin/categories'), api('/api/admin/collections')
  ]);
  const productForm = document.querySelector('#productForm');
  fillOptions(
    productForm.elements.categoryId,
    catalogCategories.filter(category => category.active),
    [],
    'Choose a category'
  );
  fillOptions(productForm.elements.collectionIds, catalogCollections.filter(collection => collection.active));
}

async function loadCategories() {
  await loadCatalogOptions();
  const list = document.querySelector('#categoryList');
  list.replaceChildren();
  for (const category of catalogCategories) {
    const card = element('article', 'admin-item admin-catalog-item');
    const image = element('img', 'admin-product-image');
    image.src = category.image;
    image.alt = category.name;
    const details = element('div', 'admin-item-main');
    details.append(
      element('h3', '', category.name),
      element('p', '', `/${category.slug} · ${category.productCount} product(s)`)
    );
    const form = element('form', 'admin-product-editor');
    form.innerHTML = `
      <label>Name<input name="name" required></label>
      <label>URL slug<input name="slug" required></label>
      <label class="admin-wide">Description<textarea name="description" rows="3" required></textarea></label>
      <label class="admin-wide">Replace image (optional)<input name="image" type="file" accept="image/jpeg,image/png,image/webp"></label>
      <div class="admin-product-actions admin-wide">
        <label class="admin-active"><input name="active" type="checkbox"> Active</label>
        <button class="admin-secondary" type="submit">Save changes</button>
        <button class="admin-danger" name="remove" type="button">Delete category</button>
      </div>
    `;
    form.elements.name.value = category.name;
    form.elements.slug.value = category.slug;
    form.elements.description.value = category.description;
    form.elements.active.checked = category.active !== 0;
    const deleteButton = form.elements.remove;
    deleteButton.disabled = category.productCount > 0;
    if (category.productCount > 0) deleteButton.title = 'Reassign or remove products before deleting this category.';
    form.addEventListener('submit', async event => {
      event.preventDefault();
      const button = form.querySelector('button[type="submit"]');
      button.disabled = true;
      try {
        const selectedImage = form.elements.image.files[0];
        const details = {
          name:form.elements.name.value.trim(),
          slug:form.elements.slug.value.trim(),
          description:form.elements.description.value.trim(),
          image:selectedImage ? await uploadCatalogImage(selectedImage, 'categories') : category.image,
          active:form.elements.active.checked
        };
        await api(`/api/admin/categories/${category.id}`, { method:'PUT', body:JSON.stringify(details) });
        notify(`${details.name} category updated.`);
        await Promise.all([loadCategories(), loadProducts()]);
      } catch (error) { notify(error.message, true); }
      finally { button.disabled = false; }
    });
    deleteButton.addEventListener('click', async () => {
      if (!window.confirm(`Delete "${category.name}"?`)) return;
      deleteButton.disabled = true;
      try {
        await api(`/api/admin/categories/${category.id}`, { method:'DELETE' });
        notify('Category deleted.');
        await loadCategories();
      } catch (error) {
        notify(error.message, true);
        deleteButton.disabled = false;
      }
    });
    card.append(image, details, form);
    list.append(card);
  }
  if (!catalogCategories.length) list.append(element('p', 'admin-help', 'No categories have been created yet.'));
}

async function loadCollections() {
  await loadCatalogOptions();
  const list = document.querySelector('#collectionList');
  list.replaceChildren();
  for (const collection of catalogCollections) {
    const card = element('article', 'admin-item admin-catalog-item');
    const image = element('img', 'admin-product-image');
    image.src = collection.image;
    image.alt = collection.name;
    const details = element('div', 'admin-item-main');
    details.append(
      element('h3', '', collection.name),
      element('p', '', `/${collection.slug} · ${collection.productCount} product(s)`)
    );
    const form = element('form', 'admin-product-editor');
    form.innerHTML = `
      <label>Name<input name="name" required></label>
      <label>URL slug<input name="slug" required></label>
      <label class="admin-wide">Description<textarea name="description" rows="3" required></textarea></label>
      <label class="admin-wide">Replace image (optional)<input name="image" type="file" accept="image/jpeg,image/png,image/webp"></label>
      <div class="admin-product-actions admin-wide">
        <label class="admin-active"><input name="active" type="checkbox"> Active</label>
        <button class="admin-secondary" type="submit">Save changes</button>
        <button class="admin-danger" name="remove" type="button">Delete collection</button>
      </div>
    `;
    form.elements.name.value = collection.name;
    form.elements.slug.value = collection.slug;
    form.elements.description.value = collection.description;
    form.elements.active.checked = collection.active !== 0;
    const deleteButton = form.elements.remove;
    form.addEventListener('submit', async event => {
      event.preventDefault();
      const button = form.querySelector('button[type="submit"]');
      button.disabled = true;
      try {
        const selectedImage = form.elements.image.files[0];
        const details = {
          name:form.elements.name.value.trim(),
          slug:form.elements.slug.value.trim(),
          description:form.elements.description.value.trim(),
          image:selectedImage ? await uploadCatalogImage(selectedImage, 'collections') : collection.image,
          active:form.elements.active.checked
        };
        await api(`/api/admin/collections/${collection.id}`, { method:'PUT', body:JSON.stringify(details) });
        notify(`${details.name} collection updated.`);
        await Promise.all([loadCollections(), loadProducts()]);
      } catch (error) { notify(error.message, true); }
      finally { button.disabled = false; }
    });
    deleteButton.addEventListener('click', async () => {
      if (!window.confirm(`Delete "${collection.name}" and remove its product assignments?`)) return;
      deleteButton.disabled = true;
      try {
        await api(`/api/admin/collections/${collection.id}`, { method:'DELETE' });
        notify('Collection deleted.');
        await loadCollections();
      } catch (error) {
        notify(error.message, true);
        deleteButton.disabled = false;
      }
    });
    card.append(image, details, form);
    list.append(card);
  }
  if (!catalogCollections.length) list.append(element('p', 'admin-help', 'No collections have been created yet.'));
}

async function loadProducts() {
  await loadCatalogOptions();
  const products = await api('/api/admin/products');
  const list = document.querySelector('#productList');
  list.replaceChildren();
  for (const product of products) {
    const card = element('article', 'admin-item admin-product');
    card.dataset.search = `${product.name} ${product.sku || ''} ${product.category} ${product.slug}`.toLowerCase();
    card.dataset.status = `${product.active ? 'visible' : 'removed'}${product.active && product.stock <= 5 ? ' low' : ''}`;
    const image = element('img', 'admin-product-image');
    image.src = product.image;
    image.alt = product.name;
    const details = element('div', 'admin-item-main');
    details.append(
      element('h3', '', product.name),
      element('p', '', `${product.category} · ${product.slug}`),
      element('p', 'admin-product-status', product.active ? 'Visible in store' : 'Removed from store')
    );
    const form = element('form', 'admin-product-editor');
    form.innerHTML = `
      <label>Name<input name="name" maxlength="160" required></label>
      <label>URL slug<input name="slug" required></label>
      <label>SKU<input name="sku"></label>
      <label>Category<select name="categoryId" required></select></label>
      <label>Collection(s)<select name="collectionIds" multiple size="3"></select></label>
      <label>Price (PKR)<input name="price" type="number" min="1" step="1" required></label>
      <label>Discount price<input name="discountPrice" type="number" min="1" step="1"></label>
      <label>Quantity in stock<input name="stock" type="number" min="0" step="1" required></label>
      <label class="admin-wide">Stock adjustment reason (required when quantity changes)<input name="stockReason" maxlength="160"></label>
      <label class="admin-wide">Description<textarea name="description" rows="3" required></textarea></label>
      <label class="admin-wide">Replace image (optional)<input name="image" type="file" accept="image/jpeg,image/png,image/webp"></label>
      <div class="admin-product-actions admin-wide">
        <label class="admin-active"><input name="active" type="checkbox"> Active in store</label>
        <label class="admin-active"><input name="featured" type="checkbox"> Featured</label>
        <label class="admin-active"><input name="bestSeller" type="checkbox"> Best seller</label>
        <label class="admin-active"><input name="newArrival" type="checkbox"> New arrival</label>
        <button class="admin-secondary" type="submit">Save changes</button>
        <button class="admin-danger" name="remove" type="button">Remove from store</button>
      </div>
    `;
    form.elements.name.value = product.name;
    form.elements.slug.value = product.slug;
    form.elements.sku.value = product.sku;
    form.elements.description.value = product.description;
    form.elements.price.value = product.price;
    form.elements.discountPrice.value = product.discountPrice || '';
    form.elements.stock.value = product.stock;
    fillOptions(
      form.elements.categoryId,
      catalogCategories.filter(category => category.active || category.id === product.categoryId),
      [product.categoryId]
    );
    fillOptions(form.elements.collectionIds, catalogCollections, product.collectionIds);
    form.elements.active.checked = product.active !== 0;
    form.elements.featured.checked = product.featured;
    form.elements.bestSeller.checked = product.bestSeller;
    form.elements.newArrival.checked = product.newArrival;
    const removeButton = form.elements.remove;
    removeButton.disabled = product.active === 0;
    if (!product.active) removeButton.textContent = 'Removed from store';

    form.addEventListener('submit', async event => {
      event.preventDefault();
      const button = form.querySelector('button[type="submit"]');
      button.disabled = true;
      try {
        const selectedImage = form.elements.image.files[0];
        const imagePath = selectedImage ? await uploadCatalogImage(selectedImage, 'products') : product.image;
        await api(`/api/admin/products/${product.id}`, {
          method:'PUT',
          body:JSON.stringify({
            name:form.elements.name.value.trim(),
            slug:form.elements.slug.value.trim(),
            sku:form.elements.sku.value.trim(),
            categoryId:Number(form.elements.categoryId.value),
            collectionIds:[...form.elements.collectionIds.selectedOptions].map(option => Number(option.value)),
            description:form.elements.description.value.trim(),
            image:imagePath,
            price:Number(form.elements.price.value),
            discountPrice:form.elements.discountPrice.value ? Number(form.elements.discountPrice.value) : null,
            stock:Number(form.elements.stock.value),
            stockReason:form.elements.stockReason.value.trim(),
            active:form.elements.active.checked,
            featured:form.elements.featured.checked,
            bestSeller:form.elements.bestSeller.checked,
            newArrival:form.elements.newArrival.checked
          })
        });
        notify(`${form.elements.name.value.trim()} updated.`);
        await Promise.all([loadProducts(), loadOverview()]);
      } catch (error) { notify(error.message, true); }
      finally { button.disabled = false; }
    });

    removeButton.addEventListener('click', async () => {
      if (!window.confirm(`Remove "${product.name}" from the store? Past order records will be kept.`)) return;
      removeButton.disabled = true;
      try {
        await api(`/api/admin/products/${product.id}`, { method:'DELETE' });
        notify(`${product.name} removed from the store. Past orders are unchanged.`);
        await Promise.all([loadProducts(), loadOverview()]);
      } catch (error) {
        notify(error.message, true);
        removeButton.disabled = false;
      }
    });

    card.append(image, details, form);
    list.append(card);
  }
  if (!products.length) list.append(element('p', 'admin-help', 'No products found.'));
  productFilter();
}

async function loadOrders() {
  const orders = await api('/api/admin/orders');
  const list = document.querySelector('#orderList');
  list.replaceChildren();
  for (const order of orders) {
    const card = element('article', 'admin-item admin-order');
    card.dataset.search = `${order.id} ${order.customer.name} ${order.customer.email} ${order.customer.phone}`.toLowerCase();
    card.dataset.status = order.status;
    const details = element('div', 'admin-item-main');
    details.append(
      element('h3', '', `${order.id} · ${money(order.total)}`),
      element('p', '', `${order.customer.name} · ${order.customer.email} · ${order.customer.phone}`),
      element('p', '', [order.customer.address, order.customer.city, order.customer.postalCode, order.customer.country].filter(Boolean).join(', ')),
      element('p', 'admin-order-meta', `Placed ${new Date(order.created_at).toLocaleString()} · ${order.payment_method} · ${order.payment_status || 'unpaid'} · Email ${order.emailSent ? 'sent' : 'not sent'}`),
      ...(order.discount ? [element('p', 'admin-order-meta', `Discount ${order.coupon_code}: −${money(order.discount)}`)] : []),
      element('p', '', order.items.map(item => `${item.name} × ${item.quantity}`).join(' / '))
    );
    const actions = element('div', 'admin-order-actions');
    const status = document.createElement('select');
    for (const value of ['pending_payment', 'payment_review', 'confirmed', 'processing', 'shipped', 'out_for_delivery', 'delivered', 'cancelled']) {
      const option = element('option', '', value.replace(/_/g, ' '));
      option.disabled =
        (value === 'payment_review' && order.status !== 'payment_review') ||
        (order.status === 'payment_review' && value !== 'payment_review');
      option.value = value;
      status.append(option);
    }
    status.value = order.status;
    const tracking = document.createElement('input');
    tracking.type = 'text';
    tracking.maxLength = 100;
    tracking.placeholder = 'Tracking number (optional)';
    tracking.setAttribute('aria-label', `Tracking number for order ${order.id}`);
    tracking.value = order.tracking_number || '';
    const save = element('button', 'admin-secondary', 'Update status');
    save.type = 'button';
    save.addEventListener('click', async () => {
      save.disabled = true;
      try {
        const result = await api(`/api/admin/orders/${encodeURIComponent(order.id)}`, {
          method:'PATCH',
          body:JSON.stringify({ status:status.value, trackingNumber:tracking.value })
        });
        const emailMessage = result.emailStatus === 'sent'
          ? ' Customer notification email sent.'
          : result.emailStatus === 'not_configured'
            ? ' SMTP is not configured; no email was sent.'
            : result.emailStatus === 'failed'
              ? ' The status was saved, but the notification email failed.'
              : '';
        notify(`Order ${order.id} updated.${emailMessage}`);
        await loadOrders();
      } catch (error) { notify(error.message, true); }
      finally { save.disabled = false; }
    });
    actions.append(status, tracking, save);
    card.append(details, actions);
    list.append(card);
  }
  if (!orders.length) list.append(element('p', 'admin-help', 'No orders have been placed yet.'));
  orderFilter();
}

function resetCouponForm() {
  const form = document.querySelector('#couponForm');
  form.reset();
  form.elements.couponId.value = '';
  form.elements.minSubtotal.value = '0';
  form.elements.active.checked = true;
  document.querySelector('#couponFormTitle').textContent = 'Create coupon';
  form.querySelector('button[type="submit"]').textContent = 'Save coupon';
  document.querySelector('#cancelCouponEdit').hidden = true;
}

async function loadCoupons() {
  const coupons = await api('/api/admin/coupons');
  const list = document.querySelector('#couponList');
  list.replaceChildren();
  for (const coupon of coupons) {
    const card = element('article', 'admin-item admin-customer');
    const details = element('div', 'admin-item-main');
    const discount = coupon.discount_type === 'percentage' ? `${coupon.discount_value}%` : money(coupon.discount_value);
    details.append(
      element('h3', '', coupon.code),
      element('p', '', `${discount} off · Minimum ${money(coupon.min_subtotal)} · ${coupon.active ? 'Active' : 'Inactive'}`),
      element('p', 'admin-order-meta', `${coupon.redemption_count} redemption(s) · Starts ${coupon.starts_at || 'immediately'} · Expires ${coupon.expires_at || 'never'}`)
    );
    const edit = element('button', 'admin-secondary', 'Edit');
    edit.type = 'button';
    edit.addEventListener('click', () => {
      const form = document.querySelector('#couponForm');
      form.elements.couponId.value = coupon.id;
      form.elements.code.value = coupon.code;
      form.elements.discountType.value = coupon.discount_type;
      form.elements.discountValue.value = coupon.discount_value;
      form.elements.minSubtotal.value = coupon.min_subtotal;
      form.elements.maxUses.value = coupon.max_uses ?? '';
      form.elements.maxUsesPerCustomer.value = coupon.max_uses_per_customer ?? '';
      form.elements.startsAt.value = coupon.starts_at ? coupon.starts_at.slice(0, 10) : '';
      form.elements.expiresAt.value = coupon.expires_at ? coupon.expires_at.slice(0, 10) : '';
      form.elements.active.checked = coupon.active === 1;
      document.querySelector('#couponFormTitle').textContent = `Edit ${coupon.code}`;
      form.querySelector('button[type="submit"]').textContent = 'Update coupon';
      document.querySelector('#cancelCouponEdit').hidden = false;
      form.scrollIntoView({ behavior:'smooth', block:'start' });
    });
    const remove = element('button', 'admin-danger', 'Delete');
    remove.type = 'button';
    remove.addEventListener('click', async () => {
      if (!window.confirm(`Delete coupon ${coupon.code}? Used coupons must be deactivated instead.`)) return;
      remove.disabled = true;
      try {
        await api(`/api/admin/coupons/${coupon.id}`, { method:'DELETE' });
        notify(`Coupon ${coupon.code} deleted.`);
        await loadCoupons();
      } catch (error) {
        notify(error.message, true);
        remove.disabled = false;
      }
    });
    card.append(details, edit, remove);
    list.append(card);
  }
  if (!coupons.length) list.append(element('p', 'admin-help', 'No coupons have been created.'));
}

async function loadReviews() {
  const reviews = await api('/api/admin/reviews');
  const list = document.querySelector('#reviewList');
  list.replaceChildren();
  for (const review of reviews) {
    const card = element('article', 'admin-item admin-customer');
    const details = element('div', 'admin-item-main');
    details.append(
      element('h3', '', `${review.product_name} · ${review.rating}/5 · ${review.status}`),
      element('p', '', `${review.title} · ${review.customer_email}`),
      element('p', '', review.body),
      element('p', 'admin-order-meta', `Verified order ${review.order_id} · ${new Date(review.created_at).toLocaleString()}`)
    );
    const approve = element('button', 'admin-secondary', 'Approve');
    approve.type = 'button';
    approve.disabled = review.status === 'approved';
    approve.addEventListener('click', () => moderateReview(review, 'approved', approve));
    const reject = element('button', 'admin-danger', 'Reject');
    reject.type = 'button';
    reject.disabled = review.status === 'rejected';
    reject.addEventListener('click', () => moderateReview(review, 'rejected', reject));
    card.append(details, approve, reject);
    list.append(card);
  }
  if (!reviews.length) list.append(element('p', 'admin-help', 'No reviews have been submitted.'));
}

async function moderateReview(review, status, button) {
  button.disabled = true;
  try {
    await api(`/api/admin/reviews/${review.id}`, { method:'PATCH', body:JSON.stringify({ status }) });
    notify(`Review ${status}.`);
    await loadReviews();
  } catch (error) {
    notify(error.message, true);
    button.disabled = false;
  }
}

async function loadInventoryHistory() {
  const adjustments = await api('/api/admin/inventory-adjustments');
  const list = document.querySelector('#inventoryList');
  list.replaceChildren();
  for (const adjustment of adjustments) {
    const direction = adjustment.delta > 0 ? '+' : '';
    list.append(element('article', 'admin-item admin-customer',
      `${adjustment.product_name}${adjustment.sku ? ` · ${adjustment.sku}` : ''} · ${adjustment.previous_stock} → ${adjustment.new_stock} (${direction}${adjustment.delta}) · ${adjustment.reason} · ${adjustment.admin_email} · ${new Date(adjustment.created_at).toLocaleString()}`));
  }
  if (!adjustments.length) list.append(element('p', 'admin-help', 'No inventory adjustments recorded yet.'));
}

async function loadCustomers() {
  const customers = await api('/api/admin/customers');
  const list = document.querySelector('#customerList');
  list.replaceChildren();
  for (const customer of customers) {
    const card = element('article', 'admin-item admin-customer');
    card.dataset.search = `${customer.name} ${customer.email} ${customer.phone || ''}`.toLowerCase();
    card.append(
      element('h3', '', customer.name),
      element('p', '', customer.email),
      element('p', '', customer.phone || 'No phone on file'),
      element('p', '', [customer.address, customer.city, customer.postalCode, customer.country].filter(Boolean).join(', ') || 'No delivery address saved'),
      element('p', 'admin-order-meta', `Joined ${new Date(customer.created_at).toLocaleDateString()}`)
    );
    list.append(card);
  }
  if (!customers.length) list.append(element('p', 'admin-help', 'No customer accounts yet.'));
  customerFilter();
}

async function loadContactMessages() {
  const messages = await api('/api/admin/contact-messages');
  const list = document.querySelector('#contactList');
  list.replaceChildren();
  for (const item of messages) {
    const card = element('article', 'admin-item admin-contact-message');
    const details = element('div', 'admin-item-main');
    details.append(
      element('h3', '', item.subject),
      element('p', '', `${item.name} · ${item.email}`),
      element('p', 'admin-order-meta', `Received ${new Date(item.created_at).toLocaleString()} · ${item.status}`),
      element('p', 'admin-contact-body', item.message)
    );
    const update = element('button', 'admin-secondary', item.status === 'new' ? 'Mark resolved' : 'Reopen');
    update.type = 'button';
    update.addEventListener('click', async () => {
      update.disabled = true;
      try {
        await api(`/api/admin/contact-messages/${item.id}`, {
          method:'PATCH',
          body:JSON.stringify({ status:item.status === 'new' ? 'resolved' : 'new' })
        });
        notify('Contact message status updated.');
        await loadContactMessages();
      } catch (error) {
        notify(error.message, true);
        update.disabled = false;
      }
    });
    card.append(details, update);
    list.append(card);
  }
  if (!messages.length) list.append(element('p', 'admin-help', 'No contact messages have been received.'));
}

async function loadNewsletterSubscribers() {
  const subscribers = await api('/api/admin/newsletter');
  const list = document.querySelector('#newsletterList');
  list.replaceChildren();
  for (const subscriber of subscribers) {
    const card = element('article', 'admin-item admin-customer');
    const details = element('div', 'admin-item-main');
    const status = subscriber.active ? 'Subscribed' : 'Unsubscribed';
    const date = subscriber.active ? subscriber.consent_at : subscriber.unsubscribed_at;
    details.append(
      element('h3', '', subscriber.email),
      element('p', 'admin-order-meta', `${status} · Updated ${date ? new Date(date).toLocaleString() : 'date unavailable'}`)
    );
    if (subscriber.active) {
      const unsubscribe = element('button', 'admin-secondary', 'Unsubscribe');
      unsubscribe.type = 'button';
      unsubscribe.addEventListener('click', async () => {
        unsubscribe.disabled = true;
        try {
          await api(`/api/admin/newsletter/${subscriber.id}`, { method:'DELETE' });
          notify('Subscriber has been unsubscribed.');
          await loadNewsletterSubscribers();
        } catch (error) {
          notify(error.message, true);
          unsubscribe.disabled = false;
        }
      });
      card.append(details, unsubscribe);
    } else card.append(details);
    list.append(card);
  }
  if (!subscribers.length) list.append(element('p', 'admin-help', 'There are no newsletter subscribers.'));
}

async function loadAdmins() {
  const admins = await api('/api/admin/admins');
  const list = document.querySelector('#adminList');
  list.replaceChildren();
  for (const admin of admins) {
    list.append(element('article', 'admin-item admin-customer',
      `${admin.name} · ${admin.email} · Added ${new Date(admin.created_at).toLocaleDateString()}`));
  }
}

async function loadSettings() {
  const settings = await api('/api/admin/settings');
  const form = document.querySelector('#settingsForm');
  const unreadable = settings.undecryptableSettings || [];
  document.querySelector('#encryptionStatus').textContent = !settings.encryptionReady
    ? 'APP_ENCRYPTION_KEY is missing or too short. Set it in the hosting environment variables and redeploy before saving credentials.'
    : unreadable.length
      ? `Warning: ${unreadable.length} saved setting(s) (${unreadable.join(', ')}) cannot be decrypted with this site's APP_ENCRYPTION_KEY. Restore the original key before saving new credentials.`
      : 'Credential encryption is ready.';
  form.elements.smtpHost.value = settings.smtp.host || '';
  form.elements.smtpPort.value = settings.smtp.port || '';
  form.elements.smtpUser.value = settings.smtp.user || '';
  form.elements.smtpFrom.value = settings.smtp.from || '';
  form.elements.safepayEnvironment.value = settings.safepay.environment;
  form.elements.shippingFee.value = settings.shipping.fee;
  form.elements.freeShippingThreshold.value = settings.shipping.freeThreshold;
  document.querySelector('#settingsSummary').textContent =
    `SMTP: ${settings.smtp.configured ? 'configured' : 'not configured'} · Safepay: ${settings.safepay.configured ? 'configured' : `missing ${[
      !settings.safepay.hasApiSecret && 'API secret',
      !settings.safepay.hasMerchantKey && 'merchant key',
      !settings.safepay.hasWebhookSecret && 'webhook secret'
    ].filter(Boolean).join(', ')}`} · Shipping: Rs. ${settings.shipping.fee} · Free above Rs. ${settings.shipping.freeThreshold || 'disabled'}.`;
}

document.querySelectorAll('.admin-tabs button').forEach(button => button.addEventListener('click', async () => {
  document.querySelectorAll('.admin-tabs button').forEach(item => {
    item.classList.toggle('selected', item === button);
    if (item === button) item.setAttribute('aria-current', 'page'); else item.removeAttribute('aria-current');
  });
  document.querySelectorAll('.admin-panel').forEach(panel => { panel.hidden = panel.id !== button.dataset.panel; });
  try {
    const loads = {
      dashboardPanel:loadOverview,
      productsPanel:loadProducts,
      categoriesPanel:loadCategories,
      collectionsPanel:loadCollections,
      ordersPanel:loadOrders,
      couponsPanel:loadCoupons,
      reviewsPanel:loadReviews,
      customersPanel:loadCustomers,
      inventoryPanel:loadInventoryHistory,
      contactPanel:loadContactMessages,
      newsletterPanel:loadNewsletterSubscribers,
      adminsPanel:loadAdmins,
      settingsPanel:loadSettings
    };
    await loads[button.dataset.panel]();
  } catch (error) { notify(error.message, true); }
}));

document.querySelector('#productForm').addEventListener('submit', async event => {
  event.preventDefault();
  const form = event.currentTarget;
  const button = form.querySelector('button[type="submit"]');
  button.disabled = true;
  try {
    const details = Object.fromEntries(new FormData(form).entries());
    details.image = await uploadCatalogImage(form.elements.image.files[0], 'products');
    details.categoryId = Number(form.elements.categoryId.value);
    details.collectionIds = [...form.elements.collectionIds.selectedOptions].map(option => Number(option.value));
    details.price = Number(details.price);
    details.discountPrice = details.discountPrice ? Number(details.discountPrice) : null;
    details.stock = Number(details.stock);
    details.featured = form.elements.featured.checked;
    details.bestSeller = form.elements.bestSeller.checked;
    details.newArrival = form.elements.newArrival.checked;
    await api('/api/admin/products', { method:'POST', body:JSON.stringify(details) });
    form.reset();
    notify('Product added to the live catalogue.');
    await Promise.all([loadProducts(), loadOverview()]);
  } catch (error) { notify(error.message, true); }
  finally { button.disabled = false; }
});

document.querySelector('#couponForm').addEventListener('submit', async event => {
  event.preventDefault();
  const form = event.currentTarget;
  const button = form.querySelector('button[type="submit"]');
  const details = Object.fromEntries(new FormData(form).entries());
  const id = details.couponId;
  delete details.couponId;
  details.discountValue = Number(details.discountValue);
  details.minSubtotal = Number(details.minSubtotal);
  details.maxUses = details.maxUses ? Number(details.maxUses) : null;
  details.maxUsesPerCustomer = details.maxUsesPerCustomer ? Number(details.maxUsesPerCustomer) : null;
  details.active = form.elements.active.checked;
  button.disabled = true;
  try {
    await api(id ? `/api/admin/coupons/${id}` : '/api/admin/coupons', {
      method:id ? 'PUT' : 'POST',
      body:JSON.stringify(details)
    });
    resetCouponForm();
    notify(`Coupon ${details.code.toUpperCase()} saved.`);
    await loadCoupons();
  } catch (error) { notify(error.message, true); }
  finally { button.disabled = false; }
});

document.querySelector('#cancelCouponEdit').addEventListener('click', resetCouponForm);

for (const [formId, kind, noun, route, refresh] of [
  ['categoryForm', 'categories', 'category', '/api/admin/categories', loadCategories],
  ['collectionForm', 'collections', 'collection', '/api/admin/collections', loadCollections]
]) {
  document.querySelector(`#${formId}`).addEventListener('submit', async event => {
    event.preventDefault();
    const form = event.currentTarget;
    const button = form.querySelector('button[type="submit"]');
    button.disabled = true;
    try {
      const details = Object.fromEntries(new FormData(form).entries());
      details.image = await uploadCatalogImage(form.elements.image.files[0], kind);
      details.active = form.elements.active.checked;
      await api(route, { method:'POST', body:JSON.stringify(details) });
      form.reset();
      form.elements.active.checked = true;
      notify(`${details.name} ${noun} created.`);
      await refresh();
    } catch (error) { notify(error.message, true); }
    finally { button.disabled = false; }
  });
}

document.querySelector('#adminForm').addEventListener('submit', async event => {
  event.preventDefault();
  const form = event.currentTarget;
  const button = form.querySelector('button');
  button.disabled = true;
  try {
    await api('/api/admin/admins', { method:'POST', body:JSON.stringify(Object.fromEntries(new FormData(form).entries())) });
    form.reset();
    notify('Administrator account saved. They can sign in through the standard account page.');
    await loadAdmins();
  } catch (error) { notify(error.message, true); }
  finally { button.disabled = false; }
});

document.querySelector('#settingsForm').addEventListener('submit', async event => {
  event.preventDefault();
  const form = event.currentTarget;
  const button = form.querySelector('button[type="submit"]');
  button.disabled = true;
  try {
    const payload = Object.fromEntries(new FormData(form).entries());
    try {
      await api('/api/admin/settings', { method:'PUT', body:JSON.stringify(payload) });
    } catch (error) {
      if (error.code !== 'SETTINGS_KEY_MISMATCH') throw error;
      const names = (error.details.settings || []).join(', ');
      if (!window.confirm(`These saved settings cannot be decrypted with the current encryption key: ${names}.\n\nReplace them with the values you just entered? Only do this if the old values are not needed.`)) {
        throw new Error('Nothing was saved. Restore the original APP_ENCRYPTION_KEY to keep the existing values.');
      }
      await api('/api/admin/settings', { method:'PUT', body:JSON.stringify({ ...payload, confirmReplaceUndecryptable:true }) });
    }
    for (const name of ['smtpPassword', 'safepayApiSecret', 'safepayMerchantKey', 'safepayWebhookSecret']) form.elements[name].value = '';
    notify('Credentials saved encrypted. Secrets are not displayed again.');
    await loadSettings();
  } catch (error) { notify(error.message, true); }
  finally { button.disabled = false; }
});

document.querySelector('#testEmail').addEventListener('click', async event => {
  // event.currentTarget is null after an await, so keep a reference (it used to leave the button disabled forever).
  const button = event.currentTarget;
  button.disabled = true;
  try {
    const result = await api('/api/admin/settings/test-email', { method:'POST' });
    notify(result.message);
  } catch (error) { notify(error.message, true); }
  finally { button.disabled = false; }
});

document.querySelector('#adminSignout').addEventListener('click', () => {
  localStorage.removeItem('tag-auth-token');
  localStorage.removeItem('tag-account');
  location.replace('/account.html');
});

async function initialize() {
  if (!token) return location.replace('/account.html');
  let user;
  try {
    ({ user } = await api('/api/auth/me'));
  } catch (error) {
    if (error.status === 401) {
      // Only an invalid/expired session signs the administrator out.
      localStorage.removeItem('tag-auth-token');
      localStorage.removeItem('tag-account');
      return location.replace('/account.html');
    }
    document.body.classList.add('admin-ready');
    return notify('The server is temporarily unavailable. Refresh to try again; you are still signed in.', true);
  }
  if (user.role !== 'admin') return location.replace('/');
  document.body.classList.add('admin-ready');
  try {
    await loadOverview();
  } catch (error) {
    // A failing dashboard query must not log the administrator out.
    notify(error.message || 'Could not load the dashboard.', true);
  }
}

document.querySelector('#refreshOverview')?.addEventListener('click', async event => {
  const button = event.currentTarget;
  button.disabled = true;
  try { await loadOverview(); notify('Overview refreshed.'); }
  catch (error) { notify(error.message || 'Could not refresh the overview.', true); }
  finally { button.disabled = false; }
});

document.querySelectorAll('[data-goto]').forEach(link => link.addEventListener('click', () => {
  document.querySelector(`.admin-tabs button[data-panel="${link.dataset.goto}"]`)?.click();
}));

initialize();

for (const [selector, handler] of [['#productSearch', productFilter], ['#productStatusFilter', productFilter], ['#orderSearch', orderFilter], ['#orderStatusFilter', orderFilter], ['#customerSearch', customerFilter]]) {
  const control = document.querySelector(selector);
  control.addEventListener(control.tagName === 'SELECT' ? 'change' : 'input', handler);
}

// Preview the chosen product image (data: URL, which the Content-Security-Policy allows).
document.querySelector('#productForm').elements.image.addEventListener('change', event => {
  const preview = document.querySelector('#productImagePreview');
  const file = event.currentTarget.files[0];
  if (!file || !/^image\/(jpeg|png|webp)$/.test(file.type) || file.size > 5 * 1024 * 1024) {
    preview.hidden = true;
    if (file) { notify('Choose a JPG, PNG or WebP image under 5 MB.', true); event.currentTarget.value = ''; }
    return;
  }
  const reader = new FileReader();
  reader.addEventListener('load', () => { preview.src = String(reader.result); preview.hidden = false; });
  reader.readAsDataURL(file);
});
document.querySelector('#productForm').addEventListener('reset', () => { document.querySelector('#productImagePreview').hidden = true; });
