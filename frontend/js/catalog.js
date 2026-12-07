import { currency, saveTag } from '/js/format.js';
const form = document.querySelector('#catalogFilters');
const productsElement = document.querySelector('#catalogProducts');
const emptyElement = document.querySelector('#catalogEmpty');
const messageElement = document.querySelector('#catalogMessage');
const loadMoreButton = document.querySelector('#catalogLoadMore');
const pageSize = 12;
const state = { products: [], offset: 0, loading: false, loadId: 0, categories: [], collections: [], flags: {} };

function cartId() {
  let id = localStorage.getItem('tag-cart-id');
  if (!id) {
    id = crypto.randomUUID();
    localStorage.setItem('tag-cart-id', id);
  }
  return id;
}

async function request(url, options = {}) {
  const response = await fetch(url, {
    ...options,
    headers: { 'Content-Type': 'application/json', 'x-cart-id': cartId(), ...options.headers }
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || 'The request could not be completed.');
  return result;
}

function makeProductCard(product) {
  const card = document.createElement('article');
  card.className = 'product-card';
  const imageArea = document.createElement('div');
  imageArea.className = 'product-image';
  const badge = document.createElement('span');
  badge.className = 'product-label';
  badge.textContent = product.bestSeller ? 'Best seller' : product.newArrival ? 'New arrival' : product.featured ? 'Featured' : 'Available now';
  const imageLink = document.createElement('a');
  imageLink.className = 'product-open';
  imageLink.href = `/products/${encodeURIComponent(product.slug)}`;
  imageLink.setAttribute('aria-label', `View ${product.name}`);
  const image = document.createElement('img');
  image.src = product.image;
  image.alt = product.name;
  image.loading = 'lazy';
  image.decoding = 'async';
  imageLink.append(image);

  const wishButton = document.createElement('button');
  wishButton.className = 'product-wish';
  wishButton.type = 'button';
  wishButton.dataset.wishlist = product.id;
  wishButton.setAttribute('aria-label', `Add ${product.name} to wishlist`);
  wishButton.innerHTML = '<i data-lucide="heart"></i>';

  const addButton = document.createElement('button');
  addButton.className = 'quick-add';
  addButton.type = 'button';
  addButton.dataset.add = product.id;
  addButton.textContent = 'Quick add';
  imageArea.append(badge, wishButton, imageLink, addButton);

  const details = document.createElement('div');
  details.className = 'product-details';
  const text = document.createElement('div');
  const category = document.createElement('p');
  category.textContent = product.category;
  const title = document.createElement('h3');
  title.textContent = product.name;
  const price = document.createElement('strong');
  price.textContent = currency.format(product.discountPrice || product.price);
  if (product.discountPrice) {
    const previous = document.createElement('del');
    previous.textContent = currency.format(product.price);
    price.append(previous);
    const saving = saveTag(product.price, product.discountPrice);
    if (saving) price.append(saving);
  }
  text.append(category, title);
  details.append(text, price);
  card.append(imageArea, details);
  return card;
}

function addSelectOptions(select, entries, selectedSlug) {
  const defaultOption = select.options[0];
  select.replaceChildren(defaultOption);
  for (const entry of entries) {
    const option = document.createElement('option');
    option.value = entry.slug;
    option.textContent = entry.name;
    option.selected = entry.slug === selectedSlug;
    select.append(option);
  }
}

function pathFilter() {
  const matchCategory = location.pathname.match(/^\/category\/([^/]+)\/?$/);
  const matchCollection = location.pathname.match(/^\/collections\/([^/]+)\/?$/);
  return {
    category: matchCategory ? decodeURIComponent(matchCategory[1]) : '',
    collection: matchCollection ? decodeURIComponent(matchCollection[1]) : ''
  };
}

function currentFilters() {
  return new FormData(form);
}

async function loadProducts(append = false) {
  if (append && state.loading) return;
  const loadId = ++state.loadId;
  state.loading = true;
  loadMoreButton.disabled = true;
  messageElement.textContent = '';
  if (!append) {
    state.offset = 0;
    state.products = [];
  }

  const data = currentFilters();
  const params = new URLSearchParams();
  for (const key of ['q', 'category', 'collection', 'minPrice', 'maxPrice', 'sort']) {
    const value = String(data.get(key) || '').trim();
    if (value) params.set(key, value);
  }
  for (const [key, active] of Object.entries(state.flags)) {
    if (active) params.set(key, 'true');
  }
  params.set('limit', String(pageSize));
  params.set('offset', String(state.offset));

  try {
    const items = await request(`/api/products?${params}`);
    if (loadId !== state.loadId) return;
    state.products = append ? [...state.products, ...items] : items;
    state.offset += items.length;
    productsElement.replaceChildren(...state.products.map(makeProductCard));
    document.querySelector('#catalogResults').textContent = `${state.products.length} product${state.products.length === 1 ? '' : 's'} shown`;
    emptyElement.hidden = state.products.length !== 0;
    loadMoreButton.hidden = items.length < pageSize;
    if (window.lucide) window.lucide.createIcons();
  } catch (error) {
    if (loadId === state.loadId) {
      messageElement.textContent = error.message;
      loadMoreButton.hidden = true;
    }
  } finally {
    if (loadId === state.loadId) {
      state.loading = false;
      loadMoreButton.disabled = false;
    }
  }
}

function renderCategoryChips(categories, selectedSlug) {
  const section = document.querySelector('#categories');
  const container = document.querySelector('#categoryChips');
  const visible = categories.filter(category => category.productCount > 0);
  section.hidden = visible.length === 0;
  container.replaceChildren(...visible.map(category => {
    const link = document.createElement('a');
    link.className = 'category-chip';
    link.href = `/category/${encodeURIComponent(category.slug)}`;
    if (category.slug === selectedSlug) link.setAttribute('aria-current', 'page');
    const image = document.createElement('img');
    image.alt = '';
    image.loading = 'lazy';
    if (category.image) image.src = category.image;
    else { image.hidden = true; link.classList.add('category-chip--no-image'); }
    const details = document.createElement('span');
    details.className = 'category-chip-copy';
    const name = document.createElement('strong');
    name.textContent = category.name;
    const count = document.createElement('small');
    count.textContent = `${category.productCount} ${category.productCount === 1 ? 'piece' : 'pieces'}`;
    details.append(name, count);
    const arrow = document.createElement('span');
    arrow.className = 'category-chip-arrow';
    arrow.setAttribute('aria-hidden', 'true');
    arrow.textContent = '↗';
    link.append(image, details, arrow);
    return link;
  }));
}

async function loadFilters() {
  const [categories, collections] = await Promise.all([
    request('/api/categories'),
    request('/api/collections')
  ]);
  state.categories = categories;
  state.collections = collections;
  const route = pathFilter();
  const query = new URLSearchParams(location.search);
  state.flags = {
    featured: query.get('featured') === 'true',
    bestSeller: query.get('bestSeller') === 'true',
    newArrival: query.get('newArrival') === 'true'
  };
  const category = route.category || query.get('category') || '';
  const collection = route.collection || query.get('collection') || '';
  addSelectOptions(form.elements.category, categories, category);
  addSelectOptions(form.elements.collection, collections, collection);
  renderCategoryChips(categories, category);
  for (const key of ['q', 'minPrice', 'maxPrice', 'sort']) {
    if (query.has(key)) form.elements[key].value = query.get(key);
  }

  const selectedCategory = categories.find(item => item.slug === category);
  const selectedCollection = collections.find(item => item.slug === collection);
  if (selectedCategory) {
    document.querySelector('#catalogEyebrow').textContent = `Category · ${selectedCategory.productCount} ${selectedCategory.productCount === 1 ? 'piece' : 'pieces'}`;
    document.querySelector('#catalogTitle').textContent = selectedCategory.name;
    document.querySelector('#catalogDescription').textContent = `Explore ${selectedCategory.name.toLowerCase()} from the gallery.`;
    document.title = `${selectedCategory.name} — The Assets Gallery`;
  } else if (selectedCollection) {
    document.querySelector('#catalogEyebrow').textContent = `Collection · ${selectedCollection.productCount} ${selectedCollection.productCount === 1 ? 'piece' : 'pieces'}`;
    document.querySelector('#catalogTitle').textContent = selectedCollection.name;
    document.querySelector('#catalogDescription').textContent = selectedCollection.description || `Explore the ${selectedCollection.name.toLowerCase()} collection.`;
    document.title = `${selectedCollection.name} — The Assets Gallery`;
  } else if (state.flags.bestSeller) {
    document.querySelector('#catalogEyebrow').textContent = 'Customer favorites';
    document.querySelector('#catalogTitle').textContent = 'Best sellers';
    document.querySelector('#catalogDescription').textContent = 'Popular pieces selected by gallery customers.';
  } else if (state.flags.newArrival) {
    document.querySelector('#catalogEyebrow').textContent = 'Just added';
    document.querySelector('#catalogTitle').textContent = 'New arrivals';
    document.querySelector('#catalogDescription').textContent = 'The latest pieces added to the gallery.';
  } else if (state.flags.featured) {
    document.querySelector('#catalogEyebrow').textContent = 'Selected by the gallery';
    document.querySelector('#catalogTitle').textContent = 'Featured products';
    document.querySelector('#catalogDescription').textContent = 'Highlights selected by the gallery.';
  } else {
    document.querySelector('#catalogEyebrow').textContent = 'The gallery edit';
  }
  const featureImage = document.querySelector('#catalogFeatureImage');
  const feature = selectedCategory || selectedCollection;
  featureImage.hidden = !feature?.image;
  if (feature?.image) {
    featureImage.src = feature.image;
    featureImage.alt = '';
    document.querySelector('.catalog-masthead').classList.add('has-feature-image');
  } else document.querySelector('.catalog-masthead').classList.remove('has-feature-image');
  document.querySelector('.catalog-masthead-caption').textContent = feature?.name || 'Objects of distinction';
  await loadProducts();
  if (location.hash === '#categories') {
    const categoryBrowser = document.querySelector('#categories');
    if (!categoryBrowser.hidden) requestAnimationFrame(() => categoryBrowser.scrollIntoView());
  }
}

form.addEventListener('change', () => loadProducts());
form.elements.q.addEventListener('input', () => {
  window.clearTimeout(form.searchTimer);
  form.searchTimer = window.setTimeout(() => loadProducts(), 250);
});
form.addEventListener('reset', event => {
  event.preventDefault();
  const route = pathFilter();
  form.elements.q.value = '';
  form.elements.category.value = route.category;
  form.elements.collection.value = route.collection;
  form.elements.minPrice.value = '';
  form.elements.maxPrice.value = '';
  form.elements.sort.value = '';
  window.clearTimeout(form.searchTimer);
  state.flags = { featured:false, bestSeller:false, newArrival:false };
  history.replaceState(null, '', route.category || route.collection ? location.pathname : '/catalog.html');
  const selectedCategory = state.categories.find(item => item.slug === route.category);
  const selectedCollection = state.collections.find(item => item.slug === route.collection);
  const feature = selectedCategory || selectedCollection;
  document.querySelector('#catalogEyebrow').textContent = selectedCategory
    ? `Category · ${selectedCategory.productCount} ${selectedCategory.productCount === 1 ? 'piece' : 'pieces'}`
    : selectedCollection
      ? `Collection · ${selectedCollection.productCount} ${selectedCollection.productCount === 1 ? 'piece' : 'pieces'}`
      : 'The gallery edit';
  document.querySelector('#catalogTitle').textContent = feature?.name || 'Shop the gallery';
  document.querySelector('#catalogDescription').textContent = selectedCategory
    ? `Explore ${selectedCategory.name.toLowerCase()} from the gallery.`
    : selectedCollection
      ? selectedCollection.description || `Explore the ${selectedCollection.name.toLowerCase()} collection.`
      : 'Considered pieces, available to collect.';
  document.title = feature ? `${feature.name} — The Assets Gallery` : 'Shop the Gallery — The Assets Gallery';
  const featureImage = document.querySelector('#catalogFeatureImage');
  featureImage.hidden = !feature?.image;
  if (feature?.image) featureImage.src = feature.image;
  document.querySelector('.catalog-masthead').classList.toggle('has-feature-image', Boolean(feature?.image));
  document.querySelector('.catalog-masthead-caption').textContent = feature?.name || 'Objects of distinction';
  renderCategoryChips(state.categories, route.category);
  loadProducts();
});
loadMoreButton.addEventListener('click', () => loadProducts(true));

document.addEventListener('click', async event => {
  const addButton = event.target.closest('[data-add]');
  const wishButton = event.target.closest('[data-wishlist]');
  if (!addButton && !wishButton) return;
  const button = addButton || wishButton;
  const productId = Number(button.dataset.add || button.dataset.wishlist);
  const product = state.products.find(item => item.id === productId);
  if (!product) return;
  button.disabled = true;
  try {
    if (addButton) {
      await request('/api/cart', { method: 'POST', body: JSON.stringify({ id: product.id, quantity: 1 }) });
      window.dispatchEvent(new Event('store:counts-changed'));
      messageElement.textContent = `${product.name} was added to your bag.`;
    } else {
      const current = await request('/api/wishlist');
      const exists = current.includes(product.id);
      await request('/api/wishlist/toggle', { method: 'POST', body: JSON.stringify({ id: product.id }) });
      window.dispatchEvent(new Event('store:counts-changed'));
      button.classList.toggle('active', !exists);
      messageElement.textContent = exists ? `${product.name} was removed from your wishlist.` : `${product.name} was added to your wishlist.`;
    }
  } catch (error) {
    messageElement.textContent = error.message;
  } finally {
    button.disabled = false;
  }
});

loadFilters().catch(error => {
  messageElement.textContent = error.message;
});
