import { formatPKR, saveTag } from '/js/format.js';
const state = { cart: [], wishlist: [], products: [], categories: [], collections: [] };
const qs = (selector, parent = document) => parent.querySelector(selector);
const qsa = (selector, parent = document) => [...parent.querySelectorAll(selector)];

function getCartId() {
  let id = localStorage.getItem('tag-cart-id');
  if (!id) {
    id = crypto.randomUUID ? crypto.randomUUID() : `cart-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    localStorage.setItem('tag-cart-id', id);
  }
  return id;
}

async function api(path, options = {}) {
  const headers = { 'Content-Type': 'application/json', 'x-cart-id': getCartId(), ...options.headers };
  const response = await fetch(path, { ...options, headers });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || 'Request failed');
  return data;
}

function showToast(message) {
  const toast = qs('.toast');
  toast.textContent = message;
  toast.classList.add('show');
  window.clearTimeout(showToast.timer);
  showToast.timer = window.setTimeout(() => toast.classList.remove('show'), 2600);
}

function updateProfileUI(user) {
  const accountLink = qs('.account-link');
  const name = qs('.account-name');
  const popover = qs('#profilePopover');
  accountLink.href = user ? '#profile' : '/account.html';
  accountLink.setAttribute('aria-label', user ? `Collector profile for ${user.name}` : 'Sign in or create an account');
  accountLink.classList.toggle('has-account', Boolean(user));
  name.hidden = !user;
  name.textContent = user ? user.name.split(/\s+/)[0] : '';
  if (user) {
    qs('.profile-name').textContent = user.name;
    qs('.profile-email').textContent = user.email;
  } else {
    popover.hidden = true;
    accountLink.setAttribute('aria-expanded', 'false');
  }
}

async function initializeProfile() {
  let user;
  try { user = JSON.parse(localStorage.getItem('tag-account') || 'null'); } catch { user = null; }
  updateProfileUI(user);
  const token = localStorage.getItem('tag-auth-token');
  if (token) {
    try {
      const response = await fetch('/api/auth/me', { headers:{ Authorization:`Bearer ${token}` } });
      if (response.ok) {
        const data = await response.json();
        user = data.user;
        localStorage.setItem('tag-account', JSON.stringify(user));
        updateProfileUI(user);
      } else if (response.status === 401) {
        localStorage.removeItem('tag-auth-token');
        localStorage.removeItem('tag-account');
        user = null;
        updateProfileUI(null);
      }
    } catch { /* Keep the cached profile visible when temporarily offline. */ }
  }
  const notice = localStorage.getItem('tag-account-notice');
  if (notice) {
    showToast(notice);
    localStorage.removeItem('tag-account-notice');
  }
  if (location.hash === '#profile' && user) {
    qs('#profilePopover').hidden = false;
    qs('#profilePopover').classList.add('open');
    qs('.account-link').setAttribute('aria-expanded', 'true');
  }
}

qs('.account-link').addEventListener('click', event => {
  if (!localStorage.getItem('tag-auth-token')) return;
  event.preventDefault();
  const popover = qs('#profilePopover');
  popover.hidden = !popover.hidden;
  popover.classList.toggle('open', !popover.hidden);
  qs('.account-link').setAttribute('aria-expanded', String(!popover.hidden));
});

qs('.profile-signout').addEventListener('click', () => {
  localStorage.removeItem('tag-auth-token');
  localStorage.removeItem('tag-account');
  updateProfileUI(null);
  qs('#profilePopover').classList.remove('open');
  showToast('You have signed out');
});

document.addEventListener('click', event => {
  if (event.target.closest('.account-link,.profile-popover')) return;
  const popover = qs('#profilePopover');
  popover.hidden = true;
  popover.classList.remove('open');
  qs('.account-link').setAttribute('aria-expanded', 'false');
});

async function refreshCart() {
  try { state.cart = await api('/api/cart'); } catch { state.cart = []; }
  qs('#bagCount').textContent = state.cart.reduce((sum, item) => sum + item.quantity, 0);
  renderCart();
}

function renderCart() {
  const container = qs('.bag-items');
  if (!state.cart.length) {
    container.innerHTML = '<p class="eyebrow empty-bag">Your bag is currently empty.</p>';
    qs('.bag-subtotal').textContent = 'Rs. 0';
    return;
  }
  container.replaceChildren(...state.cart.map(item => {
    const row = document.createElement('div');
    row.className = 'bag-item';
    row.dataset.id = item.id;
    row.innerHTML = `<img alt=""><div><h3></h3><p></p><div class="qty"><button data-qty="-1" aria-label="Decrease quantity">−</button><span></span><button data-qty="1" aria-label="Increase quantity">+</button></div></div><button class="bag-remove" aria-label="Remove item">×</button>`;
    row.querySelector('img').src = item.image;
    row.querySelector('img').alt = item.name;
    row.querySelector('h3').textContent = item.name;
    row.querySelector('p').textContent = formatPKR(item.price);
    row.querySelector('.qty span').textContent = item.quantity;
    return row;
  }));
  qs('.bag-subtotal').textContent = formatPKR(state.cart.reduce((sum, item) => sum + item.price * item.quantity, 0));
}

async function refreshWishlist() {
  try {
    state.wishlist = await api('/api/wishlist');
    qs('#wishCount').textContent = state.wishlist.length;
  } catch { state.wishlist = []; }
}

function renderProducts(products, grid = qs('#productGrid')) {
  const section = grid.closest('section');
  section.hidden = products.length === 0;
  if (!products.length) {
    grid.replaceChildren();
    return;
  }
  grid.replaceChildren(...products.map(product => {
    const card = document.createElement('article');
    card.className = 'product-card reveal';
    card.innerHTML = '<div class="product-image"><span class="product-label"></span><button class="product-wish wishlist-toggle" aria-label="Add to wishlist"><i data-lucide="heart"></i></button><a class="product-open" aria-label="View product details"><img alt=""></a><button class="quick-add add-to-bag">Quick add</button></div><div class="product-details"><div><p></p><h3></h3></div><strong></strong></div>';
    const image = card.querySelector('.product-image img');
    const productLink = card.querySelector('.product-open');
    productLink.href = `/products/${encodeURIComponent(product.slug)}`;
    image.src = product.image;
    image.alt = product.name;
    image.loading = 'lazy';
    image.decoding = 'async';
    card.querySelector('.product-label').textContent = product.bestSeller ? 'Best seller' : product.newArrival ? 'New arrival' : product.featured ? 'Featured' : 'Available now';
    const wishlistButton = card.querySelector('.product-wish');
    wishlistButton.dataset.productId = product.id;
    wishlistButton.setAttribute('aria-label', `Add ${product.name} to wishlist`);
    card.querySelector('.quick-add').dataset.productId = product.id;
    card.querySelector('.product-details p').textContent = product.category;
    card.querySelector('.product-details h3').textContent = product.name;
    const price = card.querySelector('.product-details strong');
    price.textContent = formatPKR(product.discountPrice || product.price);
    if (product.discountPrice) {
      const oldPrice = document.createElement('del');
      oldPrice.textContent = formatPKR(product.price);
      price.append(oldPrice);
      const saving = saveTag(product.price, product.discountPrice);
      if (saving) price.append(saving);
    }
    wishlistButton.classList.toggle('active', state.wishlist.includes(product.id));
    if (window.tagMotion) window.tagMotion.reveal(card);
    return card;
  }));
  if (window.lucide) lucide.createIcons();
}

async function loadProducts() {
  try {
    state.products = await api('/api/products?limit=24');
    renderProducts(state.products);
    renderProducts(state.products.filter(product => product.bestSeller), qs('#bestSellerGrid'));
    renderProducts(state.products.filter(product => product.newArrival), qs('#newArrivalGrid'));
    const featuredProduct = state.products.find(product => product.featured);
    qs('#featuredProduct').hidden = !featuredProduct;
    const spotlight = featuredProduct || state.products[0];
    if (spotlight) {
      qs('.featured-gallery img').src = spotlight.image;
      qs('.featured-gallery img').alt = spotlight.name;
      qs('.featured-info h2').textContent = spotlight.name;
      qs('.featured-price').textContent = formatPKR(spotlight.discountPrice || spotlight.price);
      qs('.featured-category').textContent = spotlight.category;
      qs('.featured-description').textContent = spotlight.shortDescription || spotlight.description;
      qs('.featured-info .add-to-bag').dataset.productId = spotlight.id;
      qs('.featured-info .wishlist-toggle').dataset.productId = spotlight.id;
      qs('.hero-product').src = spotlight.image;
      qs('.hero-product').alt = spotlight.name;
      qs('.hero-product').fetchPriority = 'high';
      qs('.hero-product').decoding = 'async';
    }
  } catch (error) { showToast(error.message); }
}

function renderTaxonomyCards(container, entries, type) {
  container.replaceChildren(...entries.map((entry, index) => {
    const card = document.createElement('a');
    card.className = `collection-card reveal${index === 0 ? ' tall' : ''}`;
    card.href = type === 'category'
      ? `/category/${encodeURIComponent(entry.slug)}`
      : `/collections/${encodeURIComponent(entry.slug)}`;
    const image = document.createElement('img');
    image.src = entry.image;
    image.alt = entry.name;
    image.loading = 'lazy';
    image.decoding = 'async';
    const overlay = document.createElement('div');
    overlay.className = 'collection-overlay';
    const count = document.createElement('p');
    count.textContent = `${entry.productCount} ${entry.productCount === 1 ? 'piece' : 'pieces'}`;
    const title = document.createElement('h3');
    title.textContent = entry.name;
    overlay.append(count, title);
    card.append(image, overlay);
    return card;
  }));
  if (window.lucide) lucide.createIcons();
  if (window.tagMotion && container.children.length) window.tagMotion.reveal(container.children, { stagger: 100 });
}

async function loadCategories() {
  try {
    state.categories = await api('/api/categories');
    const visibleCategories = state.categories.filter(category => category.productCount > 0);
    const section = qs('#categories');
    section.hidden = visibleCategories.length === 0;
    renderTaxonomyCards(qs('#categoryGrid'), visibleCategories, 'category');
    updateActiveNavigation();
  } catch (error) { showToast(error.message); }
}

async function loadCollections() {
  try {
    state.collections = await api('/api/collections');
    const visible = state.collections.filter(collection => collection.productCount > 0);
    const section = qs('#collections');
    section.hidden = visible.length === 0;
    const collectionHref = section.hidden ? '/collections.html' : '#collections';
    qsa('a[href="#collections"]').forEach(link => {
      link.href = collectionHref;
    });
    renderTaxonomyCards(qs('#collectionGrid'), visible, 'collection');
    updateActiveNavigation();
  } catch (error) { showToast(error.message); }
}

async function addToBag(id) {
  try {
    await api('/api/cart', { method:'POST', body:JSON.stringify({ id: Number(id), quantity:1 }) });
    await refreshCart();
    showToast('Added to your bag');
    openBag();
  } catch (error) { showToast(error.message); }
}

function openBag() {
  qs('.bag-drawer').inert = false;
  qs('.bag-drawer').classList.add('open');
  qs('.bag-drawer').setAttribute('aria-hidden', 'false');
  qs('.overlay').classList.add('open');
  document.body.classList.add('no-scroll');
}

function closeOverlays() {
  qs('.bag-drawer').classList.remove('open');
  qs('.bag-drawer').setAttribute('aria-hidden', 'true');
  qs('.overlay').classList.remove('open');
  qs('.search-modal').classList.remove('open');
  qs('.search-modal').setAttribute('aria-hidden', 'true');
  qs('.mobile-menu').classList.remove('open');
  qs('.mobile-menu').setAttribute('aria-hidden', 'true');
  // inert removes closed overlays from the keyboard/screen-reader tab order (aria-hidden alone does not).
  qs('.mobile-menu').inert = true; qs('.bag-drawer').inert = true; qs('.search-modal').inert = true;
  qs('.menu-btn').setAttribute('aria-expanded', 'false');
  qs('.menu-btn').setAttribute('aria-label', 'Open menu');
  document.body.classList.remove('no-scroll');
}
document.addEventListener('keydown', event => {
  if (event.key !== 'Escape') return;
  const menuWasOpen = qs('.mobile-menu').classList.contains('open');
  closeOverlays();
  if (menuWasOpen) qs('.menu-btn').focus();
});

document.addEventListener('click', async event => {
  const addButton = event.target.closest('.add-to-bag');
  if (addButton) {
    event.preventDefault();
    await addToBag(addButton.dataset.productId || 1);
    return;
  }
  const wishlistButton = event.target.closest('.wishlist-toggle,.product-wish');
  if (wishlistButton) {
    try {
      state.wishlist = await api('/api/wishlist/toggle', { method:'POST', body:JSON.stringify({ id:Number(wishlistButton.dataset.productId || 1) }) });
      qs('#wishCount').textContent = state.wishlist.length;
      qsa('.wishlist-toggle,.product-wish').forEach(button => button.classList.toggle('active', state.wishlist.includes(Number(button.dataset.productId || 1))));
      showToast(state.wishlist.includes(Number(wishlistButton.dataset.productId || 1)) ? 'Saved to wishlist' : 'Removed from wishlist');
    } catch (error) { showToast(error.message); }
  }
});

qsa('[data-action="bag"]').forEach(button => button.addEventListener('click', openBag));
qsa('.drawer-close,.overlay').forEach(button => button.addEventListener('click', closeOverlays));

qs('.bag-items').addEventListener('click', async event => {
  const item = event.target.closest('.bag-item');
  if (!item) return;
  const id = Number(item.dataset.id);
  try {
    if (event.target.matches('.bag-remove')) await api(`/api/cart/${id}`, { method:'DELETE' });
    else if (event.target.matches('[data-qty]')) {
      const current = state.cart.find(entry => entry.id === id);
      await api(`/api/cart/${id}`, { method:'PATCH', body:JSON.stringify({ quantity:current.quantity + Number(event.target.dataset.qty) }) });
    } else return;
    await refreshCart();
  } catch (error) { showToast(error.message); }
});

const menuButton = qs('.menu-btn');
const mobileMenu = qs('.mobile-menu');
menuButton.type = 'button';
menuButton.setAttribute('aria-expanded', 'false');
menuButton.addEventListener('click', () => {
  const isOpen = mobileMenu.classList.contains('open');
  if (isOpen) {
    closeOverlays();
    menuButton.focus();
    return;
  }
  mobileMenu.inert = false;
  mobileMenu.classList.add('open');
  mobileMenu.setAttribute('aria-hidden', 'false');
  menuButton.setAttribute('aria-expanded', 'true');
  menuButton.setAttribute('aria-label', 'Close menu');
  document.body.classList.add('no-scroll');
  mobileMenu.querySelector('.mobile-links a')?.focus();
});
mobileMenu.addEventListener('click', event => {
  if (event.target === mobileMenu) closeOverlays();
});
qsa('.mobile-links a').forEach(link => link.addEventListener('click', closeOverlays));

qsa('[data-action="search"]').forEach(button => button.addEventListener('click', () => {
  qs('.search-modal').inert = false;
  qs('.search-modal').classList.add('open');
  qs('.search-modal').setAttribute('aria-hidden', 'false');
  qs('.search-field input').focus();
}));
qs('.search-close').addEventListener('click', closeOverlays);
qs('.search-field input').addEventListener('input', event => {
  const query = event.target.value.trim().toLowerCase();
  const results = qs('.search-results');
  const matches = state.products.filter(product => `${product.name} ${product.category}`.toLowerCase().includes(query));
  results.replaceChildren(...(query ? matches.map(product => {
    const row = document.createElement('div');
    row.className = 'search-result';
    row.innerHTML = '<img alt=""><span></span><button class="add-to-bag" aria-label="Add to bag"><i data-lucide="plus"></i></button>';
    row.querySelector('img').src = product.image;
    row.querySelector('img').alt = product.name;
    row.querySelector('span').textContent = product.name;
    row.querySelector('button').dataset.productId = product.id;
    return row;
  }) : []));
  if (window.lucide) lucide.createIcons();
});

qs('.newsletter-form').addEventListener('submit', async event => {
  event.preventDefault();
  try {
    const data = await api('/api/newsletter', { method:'POST', body:JSON.stringify({ email:qs('#newsletterEmail').value }) });
    showToast(data.message);
    event.target.reset();
  } catch (error) { showToast(error.message); }
});

let scrollFrame = 0;
function updateScrollUI() {
  scrollFrame = 0;
  qs('#nav').classList.toggle('scrolled', window.scrollY > 120);
  const max = document.documentElement.scrollHeight - window.innerHeight;
  qs('.scroll-progress').style.transform = `scaleX(${max > 0 ? Math.min(1, window.scrollY / max) : 0})`;
}
window.addEventListener('scroll', () => {
  if (!scrollFrame) scrollFrame = requestAnimationFrame(updateScrollUI);
}, { passive:true });
window.addEventListener('resize', updateScrollUI, { passive:true });
updateScrollUI();

const navigationSections = qsa('.nav-links a').filter(link => link.getAttribute('href').startsWith('#')).map(link => ({
  link,
  section: document.querySelector(link.getAttribute('href'))
})).filter(entry => entry.section);
navigationSections.sort((a, b) => a.section.offsetTop - b.section.offsetTop);
function updateActiveNavigation() {
  const activationLine = window.innerHeight * .36;
  const visibleSections = navigationSections.filter(({ section }) => !section.closest('[hidden]'));
  let activeSection = visibleSections[0]?.section;
  for (const { section } of visibleSections) {
    if (section.getBoundingClientRect().top <= activationLine) activeSection = section;
  }
  navigationSections.forEach(({ link, section }) => {
    const active = section === activeSection;
    link.classList.toggle('active', active);
    if (active) link.setAttribute('aria-current', 'location');
    else link.removeAttribute('aria-current');
  });
}
let activeNavigationFrame = 0;
function scheduleActiveNavigation() {
  if (activeNavigationFrame) return;
  activeNavigationFrame = requestAnimationFrame(() => {
    activeNavigationFrame = 0;
    updateActiveNavigation();
  });
}
window.addEventListener('scroll', scheduleActiveNavigation, { passive:true });
window.addEventListener('resize', scheduleActiveNavigation, { passive:true });
window.addEventListener('hashchange', updateActiveNavigation);
updateActiveNavigation();

if (window.matchMedia('(pointer:fine)').matches) {
  const cursor = qs('.cursor');
  window.addEventListener('mousemove', event => {
    cursor.style.left = `${event.clientX}px`;
    cursor.style.top = `${event.clientY}px`;
  });
  document.addEventListener('mouseover', event => {
    if (event.target.closest('a,button,.collection-card')) cursor.classList.add('active');
  });
  document.addEventListener('mouseout', event => {
    if (event.target.closest('a,button,.collection-card')) cursor.classList.remove('active');
  });
}

window.addEventListener('load', () => {
  if (window.lucide) lucide.createIcons();
});

refreshCart();
refreshWishlist();
initializeProfile();
const homepageContentReady = Promise.all([loadProducts(), loadCategories(), loadCollections()]);
homepageContentReady.then(() => {
  const hashTarget = location.hash ? document.getElementById(location.hash.slice(1)) : null;
  if (hashTarget?.closest('[hidden]') && location.hash === '#collections') {
    location.replace('/collections.html');
    return;
  }
  if (hashTarget && !hashTarget.closest('[hidden]')) hashTarget.scrollIntoView();
  updateActiveNavigation();
});

if (window.tagMotion) {
  window.tagMotion.reveal([...document.querySelectorAll('.reveal')]);
  if (!window.tagMotion.reduced && !location.hash) document.body.classList.add('hero-enter');
}

// Closed overlays start inert so keyboard users do not tab into invisible links.
qs('.mobile-menu').inert = true; qs('.bag-drawer').inert = true; qs('.search-modal').inert = true;

// --- The Assets Gallery AI Sales & Support Chatbot ---
(function () {
  const WEBHOOK_URL = "https://icy-onions-sink.loca.lt/webhook/assets-gallery-chat";
  const sessionId = "tag-" + Math.random().toString(36).substring(2, 10);

  const style = document.createElement("style");
  style.textContent = `
    #tag-chat-btn {
      position: fixed; bottom: 22px; right: 22px; z-index: 99999;
      width: 58px; height: 58px; border-radius: 50%;
      background: #0d0d0d; border: 2px solid #f5b942; color: #f5b942;
      font-size: 24px; cursor: pointer; box-shadow: 0 6px 20px rgba(0,0,0,0.45);
      display: flex; align-items: center; justify-content: center;
    }
    #tag-chat-box {
      position: fixed; bottom: 90px; right: 22px; z-index: 99999;
      width: 340px; max-width: calc(100vw - 32px); height: 460px;
      background: #111111; border: 1px solid #2a2a2a; border-radius: 14px;
      box-shadow: 0 12px 32px rgba(0,0,0,0.65); display: none;
      flex-direction: column; overflow: hidden; font-family: sans-serif; color: #f3f4f6;
    }
    #tag-chat-header {
      background: #181818; padding: 12px 14px; border-bottom: 1px solid #2a2a2a;
      display: flex; justify-content: space-between; align-items: center;
    }
    #tag-chat-msgs {
      flex: 1; padding: 12px; overflow-y: auto; display: flex; flex-direction: column; gap: 10px;
    }
    .tag-msg-bot {
      align-self: flex-start; background: #1e1e1e; border: 1px solid #2e2e2e;
      padding: 9px 12px; border-radius: 10px; max-width: 82%; font-size: 13.5px; line-height: 1.45;
    }
    .tag-msg-user {
      align-self: flex-end; background: #f5b942; color: #111; font-weight: 500;
      padding: 9px 12px; border-radius: 10px; max-width: 82%; font-size: 13.5px; line-height: 1.45;
    }
    #tag-quick-btns {
      display: flex; gap: 6px; padding: 6px 10px; overflow-x: auto; border-top: 1px solid #222;
    }
    .tag-qbtn {
      background: #1c1c1c; color: #e5e7eb; border: 1px solid #333; border-radius: 14px;
      padding: 4px 10px; font-size: 11.5px; cursor: pointer; white-space: nowrap;
    }
    #tag-chat-form {
      display: flex; gap: 6px; padding: 10px; border-top: 1px solid #262626; background: #141414;
    }
    #tag-chat-input {
      flex: 1; background: #1c1c1c; border: 1px solid #333; border-radius: 8px;
      padding: 8px 10px; color: #fff; font-size: 13px; outline: none;
    }
    #tag-chat-send {
      background: #f5b942; color: #111; border: none; border-radius: 8px;
      padding: 0 14px; font-weight: bold; cursor: pointer; font-size: 13px;
    }
  `;
  document.head.appendChild(style);

  const wrapper = document.createElement("div");
  wrapper.innerHTML = `
    <div id="tag-chat-box">
      <div id="tag-chat-header">
        <div style="display:flex;align-items:center;gap:8px;">
          <span style="background:#f5b942;color:#111;font-weight:bold;padding:3px 6px;border-radius:6px;font-size:12px;">TAG</span>
          <div>
            <div style="font-size:13.5px;font-weight:bold;">The Assets Gallery</div>
            <div style="font-size:11px;color:#22c55e;">● AI Sales & Support Online</div>
          </div>
        </div>
        <button id="tag-chat-close" style="background:none;border:none;color:#aaa;font-size:16px;cursor:pointer;">✕</button>
      </div>
      <div id="tag-chat-msgs">
        <div class="tag-msg-bot">Assalam-o-Alaikum! Welcome to The Assets Gallery. Aap mujhse 3D car wall frames ki prices, stock, delivery charges, ya order tracking ke baray mein kuch bhi pooch sakte hain!</div>
      </div>
      <div id="tag-quick-btns">
        <button type="button" class="tag-qbtn" data-q="Frames aur prices bata dein">Frames & Prices</button>
        <button type="button" class="tag-qbtn" data-q="Mera order track karna hai">Track Order</button>
        <button type="button" class="tag-qbtn" data-q="Delivery charges kitne hain?">Delivery Charges</button>
      </div>
      <form id="tag-chat-form">
        <input id="tag-chat-input" type="text" placeholder="Ask about frames, rates, or orders..." autocomplete="off" />
        <button id="tag-chat-send" type="submit">Send</button>
      </form>
    </div>
    <button id="tag-chat-btn" title="Chat with AI Assistant">💬</button>
  `;
  document.body.appendChild(wrapper);

  const box = document.getElementById("tag-chat-box");
  const btn = document.getElementById("tag-chat-btn");
  const closeBtn = document.getElementById("tag-chat-close");
  const msgs = document.getElementById("tag-chat-msgs");
  const form = document.getElementById("tag-chat-form");
  const input = document.getElementById("tag-chat-input");

  btn.onclick = () => { box.style.display = box.style.display === "flex" ? "none" : "flex"; };
  closeBtn.onclick = () => { box.style.display = "none"; };

  function addMsg(text, cls) {
    const div = document.createElement("div");
    div.className = cls;
    div.textContent = text;
    msgs.appendChild(div);
    msgs.scrollTop = msgs.scrollHeight;
    return div;
  }

  async function sendQuery(text) {
    if (!text.trim()) return;
    addMsg(text, "tag-msg-user");
    input.value = "";
    const typing = addMsg("Typing...", "tag-msg-bot");

    try {
      const res = await fetch(WEBHOOK_URL, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Bypass-Tunnel-Reminder": "true"
        },
        body: JSON.stringify({
          chatInput: text,
          message: text,
          sessionId: sessionId
        })
      });
      const data = await res.json();
      typing.textContent = data.output || data.reply || data.text || JSON.stringify(data);
    } catch (e) {
      typing.textContent = "Server se rabta nahi ho saka. Check karein ke n8n aur tunnel active hain.";
    }
  }

  form.onsubmit = (e) => {
    e.preventDefault();
    sendQuery(input.value);
  };

  document.querySelectorAll(".tag-qbtn").forEach((b) => {
    b.onclick = () => sendQuery(b.getAttribute("data-q"));
  });
})();
