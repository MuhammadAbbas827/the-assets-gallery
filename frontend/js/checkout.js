import { formatPKR } from '/js/format.js';
function getCartId() {
  let id = localStorage.getItem('tag-cart-id');
  if (!id) {
    id = crypto.randomUUID ? crypto.randomUUID() : `cart-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    localStorage.setItem('tag-cart-id', id);
  }
  return id;
}

const itemsNode = document.querySelector('.checkout-items');
const form = document.querySelector('#checkoutForm');
const message = document.querySelector('.checkout-message');
let cart = [];
let shippingConfig = null;
let appliedCoupon = null;
const submitButton = form.querySelector('button[type="submit"]');
submitButton.disabled = true;

async function api(url, options = {}) {
  const response = await fetch(url, {
    ...options,
    headers: { 'Content-Type': 'application/json', 'x-cart-id': getCartId(), ...options.headers }
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || 'Request failed');
  return data;
}

function renderSummary() {
  if (!cart.length) {
    itemsNode.innerHTML = '<p>Your bag is empty. <a href="/#shop">Return to the gallery</a></p>';
    document.querySelector('.checkout-subtotal').textContent = formatPKR(0);
    document.querySelector('.checkout-shipping').textContent = shippingConfig ? '—' : 'Unavailable';
    document.querySelector('.checkout-total').textContent = formatPKR(0);
    submitButton.disabled = true;
    return;
  }
  itemsNode.replaceChildren(...cart.map(item => {
    const row = document.createElement('div');
    row.className = 'checkout-item';
    row.innerHTML = '<img alt=""><div><p></p><span></span></div><strong></strong>';
    row.querySelector('img').src = item.image;
    row.querySelector('img').alt = item.name;
    row.querySelector('p').textContent = item.name;
    row.querySelector('span').textContent = `Qty ${item.quantity}`;
    row.querySelector('strong').textContent = formatPKR(item.price * item.quantity);
    return row;
  }));
  const subtotal = cart.reduce((sum, item) => sum + item.price * item.quantity, 0);
  if (!shippingConfig) {
    document.querySelector('.checkout-shipping').textContent = 'Unavailable';
    submitButton.disabled = true;
    return;
  }
  const shipping = shippingConfig.freeThreshold > 0 && subtotal >= shippingConfig.freeThreshold ? 0 : shippingConfig.fee;
  const discountRow = document.querySelector('.checkout-discount');
  document.querySelector('.checkout-subtotal').textContent = formatPKR(subtotal);
  document.querySelector('.checkout-shipping').textContent = shipping ? formatPKR(shipping) : 'No charge';
  discountRow.hidden = !appliedCoupon;
  discountRow.querySelector('strong').textContent = appliedCoupon ? `−${formatPKR(appliedCoupon.discount)}` : '';
  document.querySelector('.checkout-total').textContent = formatPKR(subtotal - (appliedCoupon?.discount || 0) + shipping);
  submitButton.disabled = false;
}

async function loadShippingConfiguration() {
  const response = await fetch('/api/shipping-configuration');
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || 'Could not load shipping details.');
  shippingConfig = data;
  renderSummary();
}

function checkoutAuthHeaders() {
  const token = localStorage.getItem('tag-auth-token');
  return token ? { Authorization:`Bearer ${token}` } : {};
}

document.querySelector('#applyCoupon').addEventListener('click', async event => {
  const button = event.currentTarget;
  const couponInput = form.elements.couponCode;
  const couponMessage = document.querySelector('#couponMessage');
  const code = couponInput.value.trim();
  if (!code) {
    appliedCoupon = null;
    couponMessage.textContent = 'Enter a discount code.';
    couponMessage.className = 'account-message error';
    renderSummary();
    return;
  }
  button.disabled = true;
  couponMessage.textContent = 'Checking code…';
  couponMessage.className = 'account-message';
  try {
    const result = await api('/api/coupons/validate', {
      method:'POST',
      headers:checkoutAuthHeaders(),
      body:JSON.stringify({ code, email:form.elements.email.value.trim() })
    });
    appliedCoupon = result;
    couponInput.value = result.code;
    couponMessage.textContent = `Code applied: ${formatPKR(result.discount)} off.`;
    couponMessage.classList.add('success');
    document.querySelector('#removeCoupon').hidden = false;
    renderSummary();
  } catch (error) {
    appliedCoupon = null;
    document.querySelector('#removeCoupon').hidden = true;
    couponMessage.textContent = error.message;
    couponMessage.classList.add('error');
    renderSummary();
  } finally { button.disabled = false; }
});

document.querySelector('#removeCoupon').addEventListener('click', () => {
  appliedCoupon = null;
  form.elements.couponCode.value = '';
  const couponMessage = document.querySelector('#couponMessage');
  couponMessage.textContent = 'Discount code removed.';
  couponMessage.className = 'account-message';
  document.querySelector('#removeCoupon').hidden = true;
  renderSummary();
});

for (const field of [form.elements.couponCode, form.elements.email]) {
  field.addEventListener('input', () => {
    if (!appliedCoupon) return;
    appliedCoupon = null;
    document.querySelector('#removeCoupon').hidden = true;
    const couponMessage = document.querySelector('#couponMessage');
    couponMessage.textContent = 'Details changed. Apply the discount code again.';
    couponMessage.className = 'account-message';
    renderSummary();
  });
}

async function loadCart() {
  try {
    cart = await api('/api/cart');
    renderSummary();
  } catch (error) {
    message.textContent = error.message;
    message.classList.add('error');
  }
}

async function loadPaymentMethods() {
  try {
    const response = await fetch('/api/payment-methods');
    const methods = await response.json();
    const cardOption = form.querySelector('input[value="safepay"]');
    const note = form.querySelector('.payment-unavailable');
    cardOption.disabled = !methods.safepay;
    note.textContent = methods.safepay ? 'Secure hosted checkout' : 'Not configured by the store yet';
  } catch {
    form.querySelector('input[value="safepay"]').disabled = true;
  }
}

async function loadAccountDetails() {
  const token = localStorage.getItem('tag-auth-token');
  if (!token) return;
  try {
    const response = await fetch('/api/auth/me', { headers:{ Authorization:`Bearer ${token}` } });
    if (!response.ok) return;
    const { user } = await response.json();
    for (const [field, value] of Object.entries(user)) {
      if (field === 'email' && value) {
        form.elements.email.value = value;
        continue;
      }
      if (form.elements[field] && value && !form.elements[field].value) form.elements[field].value = value;
    }
    if (user.postalCode && !form.elements.postalCode.value) form.elements.postalCode.value = user.postalCode;
  } catch { /* Checkout remains available for guest customers. */ }
}

async function loadAccountAddresses() {
  const token = localStorage.getItem('tag-auth-token');
  if (!token) return;
  const response = await fetch('/api/account/addresses', { headers:{ Authorization:`Bearer ${token}` } });
  if (!response.ok) return;
  const { addresses } = await response.json();
  if (!addresses.length) return;
  const picker = document.querySelector('#savedAddressPicker');
  const select = document.querySelector('#savedAddressSelect');
  picker.hidden = false;
  select.replaceChildren(new Option('Enter a new address', ''));
  for (const address of addresses) {
    select.add(new Option(`${address.label}${address.isDefault ? ' · Default' : ''}`, String(address.id)));
  }
  const selected = addresses.find(address => address.isDefault) || addresses[0];
  select.value = String(selected.id);
  applySavedAddress(selected);
  select.addEventListener('change', () => {
    const address = addresses.find(item => String(item.id) === select.value);
    if (address) applySavedAddress(address);
  });
}

function applySavedAddress(address) {
  for (const field of ['name','phone','address','city','postalCode','country']) {
    form.elements[field].value = address[field] || '';
  }
}

async function handlePaymentReturn() {
  const params = new URLSearchParams(location.search);
  const result = params.get('payment');
  const orderId = params.get('order');
  if (!result || !orderId) return false;
  form.hidden = true;
  document.querySelector('.checkout-summary').hidden = true;
  if (result === 'cancel') {
    const response = await fetch(`/api/payments/orders/${encodeURIComponent(orderId)}/cancel`, { method:'POST' });
    const cancelled = await response.json().catch(() => ({}));
    sessionStorage.removeItem('tag-checkout-key');
    if (!response.ok) {
      message.textContent = cancelled.error || 'Could not refresh payment status. Check your email before retrying.';
      message.classList.add('error');
    } else if (cancelled.paymentStatus === 'paid') {
      message.textContent = `Order ${orderId} is confirmed. Your payment completed before the cancellation page loaded.`;
      message.classList.add('success');
    } else {
      message.textContent = 'The card payment was cancelled. Any reserved items have been returned to stock; you can place another order.';
      message.classList.add('error');
    }
    return true;
  }
  message.textContent = 'Safepay returned you to the gallery. We are checking the verified payment notification…';
  for (let attempt = 0; attempt < 12; attempt++) {
    try {
      const response = await fetch(`/api/payments/orders/${encodeURIComponent(orderId)}`);
      const data = await response.json();
      if (response.ok && data.paymentStatus === 'paid') {
        sessionStorage.removeItem('tag-checkout-key');
        message.textContent = data.status === 'payment_review'
          ? `Payment for ${data.id} was received. Our team is checking item availability and will email you shortly.`
          : `Order ${data.id} is confirmed. A confirmation email will be sent to the address used at checkout.`;
        message.classList.add('success');
        return true;
      }
      if (response.ok && ['failed', 'payment_expired'].includes(data.paymentStatus)) {
        sessionStorage.removeItem('tag-checkout-key');
        message.textContent = 'The card payment was not completed. Your reserved stock has been released. Please return to checkout and try again.';
        message.classList.add('error');
        return true;
      }
    } catch { /* Retry while Safepay's signed webhook is delivered. */ }
    await new Promise(resolve => setTimeout(resolve, 2000));
  }
  message.textContent = `Order ${orderId} is still awaiting Safepay’s verified payment notification. Please wait for the confirmation email before trying again.`;
  return true;
}

form.querySelectorAll('input[name="paymentMethod"]').forEach(input => input.addEventListener('change', () => {
  submitButton.firstChild.textContent = input.value === 'safepay' ? 'Continue to secure payment ' : 'Place order ';
}));

form.addEventListener('submit', async event => {
  event.preventDefault();
  if (!form.reportValidity() || !cart.length) return;
  const button = submitButton;
  const method = new FormData(form).get('paymentMethod');
  button.disabled = true;
  message.textContent = method === 'safepay' ? 'Preparing secure card checkout…' : 'Placing your order…';
  message.classList.remove('error','success');
  try {
    let idempotencyKey = sessionStorage.getItem('tag-checkout-key');
    if (!idempotencyKey) {
      idempotencyKey = crypto.randomUUID ? crypto.randomUUID() : `order-${Date.now()}-${Math.random().toString(36).slice(2)}`;
      sessionStorage.setItem('tag-checkout-key', idempotencyKey);
    }
    const details = Object.fromEntries(new FormData(form).entries());
    details.couponCode = appliedCoupon?.code || '';
    if (method === 'safepay') {
      const payment = await api('/api/payments/safepay/checkout', {
        method:'POST',
        headers:{ 'idempotency-key': idempotencyKey, ...checkoutAuthHeaders() },
        body:JSON.stringify(details)
      });
      const url = new URL(payment.checkoutUrl);
      if (!['getsafepay.com', 'sandbox.api.getsafepay.com'].includes(url.hostname) || url.protocol !== 'https:') {
        throw new Error('The payment provider returned an invalid checkout address.');
      }
      window.location.assign(url.href);
      return;
    }
    const order = await api('/api/orders', {
      method:'POST',
      headers:{ 'idempotency-key': idempotencyKey, ...checkoutAuthHeaders() },
      body:JSON.stringify(details)
    });
    sessionStorage.removeItem('tag-checkout-key');
    form.hidden = true;
    document.querySelector('.checkout-summary').hidden = true;
    message.classList.add('success');
    if (order.emailStatus === 'sent') {
      message.textContent = `Order ${order.id} is confirmed. A confirmation email has been sent to ${details.email}.`;
    } else if (order.emailStatus === 'pending') {
      message.textContent = `Order ${order.id} is confirmed. The confirmation email is still being delivered.`;
    } else if (order.emailStatus === 'failed') {
      message.textContent = `Order ${order.id} is confirmed, but the email could not be sent. Check the Gmail App Password and SMTP settings.`;
    } else {
      message.textContent = `Order ${order.id} is confirmed. Add SMTP settings in the administrator panel to enable confirmation emails.`;
    }
    renderConfirmation(order, details);
    cart = [];
    renderSummary();
    window.dispatchEvent(new Event('store:counts-changed'));   // refresh the bag count in the header
  } catch (error) {
    message.classList.add('error');
    message.textContent = error.message;
    button.disabled = false;
  }
});

// Shows the amounts the SERVER saved (never the browser's own calculation). A duplicate-submission reply only
// carries id/total/status, so every breakdown row is optional.
function renderConfirmation(order, details) {
  document.querySelector('#orderConfirmation')?.remove();
  const panel = document.createElement('section');
  panel.id = 'orderConfirmation';
  panel.className = 'order-confirmation';
  panel.setAttribute('aria-labelledby', 'orderConfirmationTitle');
  const title = document.createElement('h2');
  title.id = 'orderConfirmationTitle';
  title.textContent = `Thank you, ${String(order.customer?.name || details.name || '').split(' ')[0] || 'collector'}`;
  panel.append(title);
  if (Array.isArray(order.items) && order.items.length) {
    const list = document.createElement('ul');
    list.className = 'order-confirmation-items';
    for (const item of order.items) {
      const row = document.createElement('li');
      const label = document.createElement('span');
      label.textContent = `${item.name} × ${item.quantity}`;
      const amount = document.createElement('b');
      amount.textContent = formatPKR(Number(item.price) * Number(item.quantity));
      row.append(label, amount);
      list.append(row);
    }
    panel.append(list);
  }
  const totals = document.createElement('dl');
  totals.className = 'account-order-totals';
  const rows = [];
  if (order.subtotal !== undefined) rows.push(['Subtotal', formatPKR(order.subtotal)]);
  if (order.shipping !== undefined) rows.push(['Shipping', Number(order.shipping) ? formatPKR(order.shipping) : 'No charge']);
  if (Number(order.discount)) rows.push([`Discount${order.couponCode ? ` (${order.couponCode})` : ''}`, `−${formatPKR(order.discount)}`]);
  rows.push(['Total', formatPKR(order.total)]);
  rows.push(['Order number', order.id]);
  rows.push(['Payment', details.paymentMethod === 'cod' ? 'Cash on delivery' : 'Bank transfer']);
  rows.push(['Delivering to', [details.address, details.city, details.postalCode].filter(Boolean).join(', ')]);
  for (const [labelText, value] of rows) {
    const term = document.createElement('dt'); term.textContent = labelText;
    const detail = document.createElement('dd'); detail.textContent = value;
    totals.append(term, detail);
  }
  panel.append(totals);
  const actions = document.createElement('p');
  actions.className = 'order-confirmation-actions';
  for (const [href, text] of [['/catalog.html', 'Continue shopping'], ['/account.html', 'View my orders']]) {
    const link = document.createElement('a'); link.href = href; link.textContent = text; actions.append(link);
  }
  panel.append(actions);
  message.after(panel);
  panel.scrollIntoView({ block: 'nearest' });
}

window.addEventListener('load', () => { if (window.lucide) lucide.createIcons(); });

async function initializeCheckout() {
  if (await handlePaymentReturn()) return;
  const results = await Promise.allSettled([
    loadCart(), loadPaymentMethods(), loadAccountDetails(), loadShippingConfiguration(), loadAccountAddresses()
  ]);
  const shippingResult = results[3];
  if (shippingResult.status === 'rejected') {
    message.textContent = shippingResult.reason.message;
    message.classList.add('error');
  }
}
initializeCheckout();
