import { formatPKR } from '/js/format.js';

const PAYMENT_LABELS = { cod:'Cash on delivery', bank_transfer:'Bank transfer', safepay:'Card (Safepay)' };
const sentenceCase = value => { const text = String(value).replace(/_/g, ' '); return text.charAt(0).toUpperCase() + text.slice(1); };
const message = document.querySelector('.account-message');
const profileMessage = document.querySelector('#profileMessage');
const ordersMessage = document.querySelector('#ordersMessage');
const ordersList = document.querySelector('#ordersList');
const addressesMessage = document.querySelector('#addressesMessage');
const addressesList = document.querySelector('#addressesList');
const forms = ['loginForm', 'registerForm'].map(id => document.querySelector(`#${id}`));
const profileForm = document.querySelector('#profileForm');

function showAccountDetails(user) {
  document.querySelector('.account-card').classList.add('expanded');
  document.querySelector('.account-tabs').hidden = true;
  forms.forEach(form => { form.hidden = true; });
  document.querySelector('#accountDetails').hidden = false;
  for (const [field, value] of Object.entries({
    name:user.name, email:user.email, phone:user.phone, address:user.address,
    city:user.city, postalCode:user.postalCode, country:user.country
  })) profileForm.elements[field].value = value || '';
  profileForm.elements.currentPassword.value = '';
  const verification = document.querySelector('#emailVerification');
  verification.hidden = user.emailVerified;
  document.querySelector('#emailVerificationStatus').textContent = user.emailVerified
    ? 'Your email address is verified.'
    : `Verify ${user.email} to confirm it belongs to you.`;
  document.querySelector('.account-admin-link').hidden = user.role !== 'admin';
  loadAccountOrders();
  loadAddresses();
}

async function accountApi(url, options = {}) {
  const response = await fetch(url, {
    ...options,
    headers:{
      'Content-Type':'application/json',
      Authorization:`Bearer ${localStorage.getItem('tag-auth-token') || ''}`,
      ...options.headers
    }
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || 'Could not complete the request.');
  return data;
}

async function loadAddresses() {
  addressesMessage.textContent = 'Loading saved addresses…';
  addressesList.replaceChildren();
  try {
    const data = await accountApi('/api/account/addresses');
    addressesList.replaceChildren();
    if (!data.addresses.length) {
      addressesMessage.textContent = 'No saved delivery addresses yet.';
      return;
    }
    addressesMessage.textContent = '';
    addressesMessage.className = 'account-message';
    for (const address of data.addresses) {
      const card = document.createElement('article');
      card.className = 'account-address-card';
      const title = document.createElement('strong');
      title.textContent = `${address.label}${address.isDefault ? ' · Default' : ''}`;
      const details = document.createElement('p');
      details.textContent = `${address.name} · ${address.phone} · ${address.address}, ${address.city}, ${address.postalCode}, ${address.country}`;
      const edit = document.createElement('button');
      edit.type = 'button';
      edit.className = 'admin-secondary';
      edit.textContent = 'Edit';
      edit.addEventListener('click', () => {
        const form = document.querySelector('#addressForm');
        for (const field of ['label','name','phone','address','city','postalCode','country']) {
          form.elements[field].value = address[field] || '';
        }
        form.elements.addressId.value = address.id;
        form.elements.isDefault.checked = address.isDefault;
        document.querySelector('#addressFormTitle').textContent = 'Edit address';
        form.querySelector('button[type="submit"]').textContent = 'Update address';
        document.querySelector('#cancelAddressEdit').hidden = false;
        form.scrollIntoView({ behavior:'smooth', block:'start' });
      });
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'admin-secondary';
      remove.textContent = 'Remove';
      remove.addEventListener('click', async () => {
        remove.disabled = true;
        try {
          await accountApi(`/api/account/addresses/${address.id}`, { method:'DELETE' });
          await loadAddresses();
        } catch (error) {
          addressesMessage.textContent = error.message;
          addressesMessage.className = 'account-message error';
          remove.disabled = false;
        }
      });
      card.append(title, details, edit, remove);
      addressesList.append(card);
    }
  } catch (error) {
    addressesMessage.textContent = error.message;
    addressesMessage.className = 'account-message error';
  }
}

async function loadAccountOrders() {
  ordersMessage.textContent = 'Loading your orders…';
  ordersList.replaceChildren();
  try {
    const response = await fetch('/api/account/orders', {
      headers:{ Authorization:`Bearer ${localStorage.getItem('tag-auth-token') || ''}` }
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || 'Could not load your orders.');
    if (!data.orders.length) {
      ordersMessage.textContent = 'No orders placed while signed in yet. Guest orders are not linked to this account.';
      return;
    }
    ordersMessage.textContent = '';
    for (const order of data.orders) {
      const card = document.createElement('details');
      card.className = 'account-order';
      const summary = document.createElement('summary');
      const total = formatPKR(order.total);
      summary.textContent = `${order.id} · ${order.status.replace(/_/g, ' ')} · ${total}`;
      const date = document.createElement('p');
      date.className = 'account-order-date';
      date.textContent = new Date(order.created_at).toLocaleString();
      const tracking = order.tracking_number ? document.createElement('p') : null;
      if (tracking) {
        tracking.className = 'account-order-date';
        tracking.textContent = `Tracking number: ${order.tracking_number}`;
      }
      const items = document.createElement('ul');
      for (const item of order.items) {
        const row = document.createElement('li');
        row.textContent = `${item.name} × ${item.quantity} · ${formatPKR(item.price)}`;
        items.append(row);
      }
      const money = formatPKR;
      const totals = document.createElement('dl');
      totals.className = 'account-order-totals';
      const rows = [
        ['Subtotal', money(order.subtotal)],
        ['Shipping', money(order.shipping)],
        ...(Number(order.discount) ? [[`Discount${order.coupon_code ? ` (${order.coupon_code})` : ''}`, `−${money(order.discount)}`]] : []),
        ['Total', money(order.total)],
        ['Payment', `${PAYMENT_LABELS[order.payment_method] || String(order.payment_method || '').replace(/_/g, ' ')} · ${sentenceCase(order.payment_status || 'unpaid')}`]
      ];
      for (const [label, value] of rows) {
        const term = document.createElement('dt'); term.textContent = label;
        const detail = document.createElement('dd'); detail.textContent = value;
        totals.append(term, detail);
      }
      card.append(summary, date);
      if (tracking) card.append(tracking);
      card.append(items, totals);
      ordersList.append(card);
    }
  } catch (error) {
    ordersMessage.textContent = error.message;
    ordersMessage.classList.add('error');
  }
}

async function submitAccount(form, route) {
  const button = form.querySelector('button[type="submit"]');
  button.disabled = true;
  message.textContent = 'Please wait…';
  message.className = 'account-message';
  try {
    const response = await fetch(route, {
      method:'POST',
      headers:{ 'Content-Type':'application/json' },
      body:JSON.stringify(Object.fromEntries(new FormData(form).entries()))
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || 'Could not complete the request.');
    localStorage.setItem('tag-auth-token', data.token);
    localStorage.setItem('tag-account', JSON.stringify(data.user));
    if (route.endsWith('/register')) {
      if (data.emailStatus === 'sent') {
        localStorage.setItem('tag-account-notice', 'Your account is ready. Check your email for a verification link.');
      } else if (data.emailStatus === 'not_configured') {
        localStorage.setItem('tag-account-notice', 'Account created, but no verification email was sent. Ask the store administrator to configure SMTP, then resend from your account.');
      } else if (data.emailStatus === 'pending') {
        localStorage.setItem('tag-account-notice', 'Account created. Your verification email is still being delivered; check your inbox shortly.');
      } else {
        localStorage.setItem('tag-account-notice', 'Account created, but the verification email could not be sent. Check SMTP settings or ask the store administrator for help.');
      }
    } else {
      localStorage.setItem('tag-account-notice', `Welcome back, ${data.user.name}.`);
    }
    message.classList.add('success');
    form.reset();
    window.setTimeout(() => window.location.assign(data.user.role === 'admin' ? '/admin.html' : '/#profile'), 350);
  } catch (error) {
    message.textContent = error.message;
    message.classList.add('error');
  } finally { button.disabled = false; }
}

document.querySelectorAll('.account-tab').forEach(tab => tab.addEventListener('click', () => {
  document.querySelectorAll('.account-tab').forEach(item => item.classList.toggle('selected', item === tab));
  forms.forEach(form => { form.hidden = form.id !== tab.dataset.form; });
  message.textContent = '';
  message.className = 'account-message';
}));

profileForm.addEventListener('submit', async event => {
  event.preventDefault();
  const button = profileForm.querySelector('button[type="submit"]');
  button.disabled = true;
  profileMessage.textContent = 'Saving your details…';
  profileMessage.className = 'account-message';
  try {
    const response = await fetch('/api/auth/profile', {
      method:'PUT',
      headers:{
        'Content-Type':'application/json',
        Authorization:`Bearer ${localStorage.getItem('tag-auth-token') || ''}`
      },
      body:JSON.stringify(Object.fromEntries(new FormData(profileForm).entries()))
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || 'Could not update your account.');
    if (data.token) localStorage.setItem('tag-auth-token', data.token);
    localStorage.setItem('tag-account', JSON.stringify(data.user));
    showAccountDetails(data.user);
    profileMessage.textContent = data.emailStatus
      ? `Account updated. Email verification status: ${data.emailStatus.replace(/_/g, ' ')}.`
      : 'Your account details have been updated.';
    profileMessage.classList.add('success');
  } catch (error) {
    profileMessage.textContent = error.message;
    profileMessage.classList.add('error');
  } finally { button.disabled = false; }
});

document.querySelector('#loginForm').addEventListener('submit', event => {
  event.preventDefault();
  submitAccount(event.currentTarget, '/api/auth/login');
});
document.querySelector('#registerForm').addEventListener('submit', event => {
  event.preventDefault();
  submitAccount(event.currentTarget, '/api/auth/register');
});

document.querySelector('#resendVerification').addEventListener('click', async event => {
  const button = event.currentTarget;
  button.disabled = true;
  const status = document.querySelector('#emailVerificationStatus');
  try {
    const data = await accountApi('/api/auth/email-verification/request', { method:'POST' });
    const messages = {
      sent:'A verification link was sent to your email address.',
      pending:'Your verification email is still being delivered.',
      not_configured:'Email is not configured. Ask the store administrator to set up SMTP.',
      failed:'The verification email could not be sent. Ask the store administrator to check SMTP.',
      already_verified:'Your email address is already verified.'
    };
    status.textContent = messages[data.emailStatus] || 'Verification request completed.';
    status.classList.toggle('error', ['failed','not_configured'].includes(data.emailStatus));
  } catch (error) {
    status.textContent = error.message;
    status.classList.add('error');
  } finally { button.disabled = false; }
});

document.querySelector('#addressForm').addEventListener('submit', async event => {
  event.preventDefault();
  const form = event.currentTarget;
  const button = form.querySelector('button[type="submit"]');
  const details = Object.fromEntries(new FormData(form).entries());
  details.isDefault = form.elements.isDefault.checked;
  const id = form.elements.addressId.value;
  button.disabled = true;
  try {
    await accountApi(id ? `/api/account/addresses/${id}` : '/api/account/addresses', {
      method:id ? 'PUT' : 'POST',
      body:JSON.stringify(details)
    });
    resetAddressForm();
    await loadAddresses();
    // Set the confirmation AFTER reloading: loadAddresses() clears the message line.
    addressesMessage.textContent = id ? 'Delivery address updated.' : 'Delivery address saved.';
    addressesMessage.className = 'account-message success';
  } catch (error) {
    addressesMessage.textContent = error.message;
    addressesMessage.className = 'account-message error';
  } finally { button.disabled = false; }
});

function resetAddressForm() {
  const form = document.querySelector('#addressForm');
  form.reset();
  form.elements.addressId.value = '';
  form.elements.country.value = 'Pakistan';
  document.querySelector('#addressFormTitle').textContent = 'Add an address';
  form.querySelector('button[type="submit"]').textContent = 'Save address';
  document.querySelector('#cancelAddressEdit').hidden = true;
}

document.querySelector('#cancelAddressEdit').addEventListener('click', resetAddressForm);

document.querySelector('#accountSignOut').addEventListener('click', () => {
  localStorage.removeItem('tag-auth-token');
  localStorage.removeItem('tag-account');
  window.location.assign('/account.html');
});

document.querySelector('#passwordForm').addEventListener('submit', async event => {
  event.preventDefault();
  const form = event.currentTarget;
  const status = document.querySelector('#passwordMessage');
  const button = form.querySelector('button[type="submit"]');
  const { currentPassword, newPassword, confirmPassword } = Object.fromEntries(new FormData(form).entries());
  status.className = 'account-message';
  if (newPassword !== confirmPassword) { status.textContent = 'The new passwords do not match.'; status.classList.add('error'); return; }
  if (newPassword.length < 8) { status.textContent = 'Choose a new password of at least 8 characters.'; status.classList.add('error'); return; }
  button.disabled = true;
  status.textContent = 'Changing your password…';
  try {
    const data = await accountApi('/api/auth/change-password', { method:'POST', body:JSON.stringify({ currentPassword, newPassword }) });
    if (data.token) localStorage.setItem('tag-auth-token', data.token);
    form.reset();
    status.textContent = data.message || 'Your password has been changed.';
    status.classList.add('success');
  } catch (error) {
    status.textContent = error.message;
    status.classList.add('error');
  } finally { button.disabled = false; }
});

async function loadExistingAccount() {
  const token = localStorage.getItem('tag-auth-token');
  if (!token) return;
  try {
    const response = await fetch('/api/auth/me', { headers:{ Authorization:`Bearer ${token}` } });
    if (response.status === 401) {
      // The token is genuinely invalid or expired.
      localStorage.removeItem('tag-auth-token');
      localStorage.removeItem('tag-account');
      return;
    }
    if (!response.ok) {
      // Temporary server problem: keep the session so a refresh does not sign the customer out.
      throw new Error('Profile temporarily unavailable.');
    }
    const data = await response.json();
    localStorage.setItem('tag-account', JSON.stringify(data.user));
    showAccountDetails(data.user);
  } catch {
    profileMessage.textContent = 'Could not load your profile. Check your connection and try again.';
    profileMessage.classList.add('error');
  }
}

window.addEventListener('load', () => {
  if (window.lucide) lucide.createIcons();
  loadExistingAccount();
});
