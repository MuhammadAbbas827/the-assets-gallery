const navigation = document.querySelector('.catalog-nav');

if (navigation) {
  const header = navigation.closest('.checkout-header');
  const path = location.pathname;
  const query = new URLSearchParams(location.search);
  let activeSection = '';

  if (/^\/category\/[^/]+\/?$/.test(path) || query.has('category') || (path === '/catalog.html' && location.hash === '#categories')) activeSection = 'categories';
  else if (query.has('collection')) activeSection = 'collections';
  else if (/^\/collections(?:\/|\.html)/.test(path)) activeSection = 'collections';
  else if (path === '/cart.html' || path === '/checkout.html') activeSection = 'bag';
  else if (path === '/wishlist.html') activeSection = 'wishlist';
  else if (path === '/account.html' || path === '/verify-email.html' || path === '/password-reset.html') activeSection = 'account';
  else if (path === '/contact.html') activeSection = 'contact';
  else if (/^\/products\/|^\/product\.html$/.test(path)) activeSection = 'shop';
  else if (path === '/catalog.html') activeSection = 'shop';

  const links = [...navigation.querySelectorAll('[data-nav]')];
  for (const link of links) {
    if (link.dataset.nav === activeSection) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
  navigation.setAttribute('aria-label', 'Primary navigation');

  const mobileMenu = document.createElement('aside');
  mobileMenu.className = 'mobile-menu';
  mobileMenu.setAttribute('aria-hidden', 'true');
  mobileMenu.inert = true;   // closed menu must not be reachable by keyboard
  const mobileLinks = document.createElement('nav');
  mobileLinks.className = 'mobile-links';
  mobileLinks.setAttribute('aria-label', 'Mobile navigation');
  for (const link of links) {
    const mobileLink = document.createElement('a');
    mobileLink.href = link.getAttribute('href');
    mobileLink.textContent = link.textContent.trim();
    if (link.dataset.nav === activeSection) mobileLink.setAttribute('aria-current', 'page');
    mobileLinks.append(mobileLink);
  }
  mobileMenu.append(mobileLinks);

  const actions = document.createElement('div');
  actions.className = 'catalog-actions';
  const searchLink = document.createElement('a');
  searchLink.className = 'catalog-action';
  searchLink.href = '/catalog.html#catalogFilters';
  searchLink.setAttribute('aria-label', 'Search products');
  searchLink.title = 'Search products';
  searchLink.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-4-4"/></svg>';
  actions.append(searchLink);

  const actionIcons = {
    wishlist: ['Wishlist', '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.7l-1.1-1.1a5.5 5.5 0 0 0-7.8 7.8l1.1 1.1L12 21l7.8-7.5 1.1-1.1a5.5 5.5 0 0 0-.1-7.8Z"/></svg>'],
    bag: ['Shopping bag', '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 8h14l1 13H4L5 8Z"/><path d="M9 8V6a3 3 0 0 1 6 0v2"/></svg>'],
    account: ['Account', '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="8" r="4"/><path d="M5 21a7 7 0 0 1 14 0"/></svg>']
  };
  for (const [key, [label, icon]] of Object.entries(actionIcons)) {
    const link = navigation.querySelector(`[data-nav="${key}"]`);
    if (!link) continue;
    link.classList.add('catalog-action');
    link.setAttribute('aria-label', label);
    link.title = label;
    link.replaceChildren();
    link.insertAdjacentHTML('beforeend', icon);
    if (key === 'wishlist' || key === 'bag') {
      const count = document.createElement('span');
      count.className = 'action-count';
      count.id = key === 'wishlist' ? 'wishCount' : 'bagCount';
      count.textContent = '0';
      link.append(count);
    }
    actions.append(link);
  }

  const menuButton = document.createElement('button');
  menuButton.className = 'menu-btn';
  menuButton.type = 'button';
  menuButton.setAttribute('aria-label', 'Open menu');
  menuButton.setAttribute('aria-expanded', 'false');
  menuButton.innerHTML = '<span></span><span></span>';
  actions.append(menuButton);
  header.append(actions, mobileMenu);

  function updateHeaderScrollState() {
    header.classList.toggle('scrolled', window.scrollY > 120);
  }
  let headerScrollFrame = 0;
  window.addEventListener('scroll', () => {
    if (headerScrollFrame) return;
    headerScrollFrame = requestAnimationFrame(() => {
      headerScrollFrame = 0;
      updateHeaderScrollState();
    });
  }, { passive: true });
  updateHeaderScrollState();

  let actionCountRequestId = 0;
  async function updateActionCounts() {
    const requestId = ++actionCountRequestId;
    let cartId = localStorage.getItem('tag-cart-id');
    if (!cartId) {
      cartId = crypto.randomUUID
        ? crypto.randomUUID()
        : `cart-${Date.now()}-${Math.random().toString(36).slice(2)}`;
      localStorage.setItem('tag-cart-id', cartId);
    }
    const headers = { 'x-cart-id': cartId };
    try {
      const [cartResponse, wishlistResponse] = await Promise.all([
        fetch('/api/cart', { headers }),
        fetch('/api/wishlist', { headers })
      ]);
      if (!cartResponse.ok || !wishlistResponse.ok) {
        throw new Error('Unable to load shopping bag and wishlist counts.');
      }
      const [cart, wishlist] = await Promise.all([cartResponse.json(), wishlistResponse.json()]);
      if (requestId !== actionCountRequestId) return;
      const bagCount = document.querySelector('#bagCount');
      const wishCount = document.querySelector('#wishCount');
      if (bagCount) bagCount.textContent = cart.reduce((total, item) => total + item.quantity, 0);
      if (wishCount) wishCount.textContent = wishlist.length;
    } catch (error) {
      console.error(error);
    }
  }
  window.addEventListener('store:counts-changed', updateActionCounts);
  updateActionCounts();

  function closeMenu(restoreFocus = false) {
    if (!mobileMenu.classList.contains('open')) return;
    mobileMenu.classList.remove('open');
    mobileMenu.setAttribute('aria-hidden', 'true');
    mobileMenu.inert = true;
    menuButton.setAttribute('aria-expanded', 'false');
    menuButton.setAttribute('aria-label', 'Open menu');
    document.body.classList.remove('no-scroll');
    if (restoreFocus) menuButton.focus();
  }

  menuButton.addEventListener('click', () => {
    if (mobileMenu.classList.contains('open')) {
      closeMenu(true);
      return;
    }
    mobileMenu.inert = false;
    mobileMenu.classList.add('open');
    mobileMenu.setAttribute('aria-hidden', 'false');
    menuButton.setAttribute('aria-expanded', 'true');
    menuButton.setAttribute('aria-label', 'Close menu');
    document.body.classList.add('no-scroll');
    mobileLinks.querySelector('a')?.focus();
  });
  mobileMenu.addEventListener('click', event => {
    if (event.target === mobileMenu) closeMenu(true);
  });
  mobileLinks.addEventListener('click', event => {
    if (event.target.closest('a')) closeMenu();
  });
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape') closeMenu(true);
  });
}
