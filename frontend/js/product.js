import { currency, saveTag } from '/js/format.js';
const message = document.querySelector('#productMessage');
const detail = document.querySelector('#productDetail');
const imageElement = document.querySelector('#productMainImage');
const zoomButton = document.querySelector('#productZoom');
const thumbnailContainer = document.querySelector('#productThumbnails');
const addButton = document.querySelector('#productAdd');
const wishlistButton = document.querySelector('#productWishlist');
const reviewForm = document.querySelector('#reviewForm');
const reviewMessage = document.querySelector('#reviewMessage');
let product;


function getCartId() {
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
    headers: {
      'Content-Type':'application/json',
      'x-cart-id':getCartId(),
      ...(localStorage.getItem('tag-auth-token') ? { Authorization:`Bearer ${localStorage.getItem('tag-auth-token')}` } : {}),
      ...options.headers
    }
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || 'The request could not be completed.');
  return result;
}

function renderRelatedCard(item) {
  const card = document.createElement('article');
  card.className = 'product-card';
  const imageArea = document.createElement('div');
  imageArea.className = 'product-image';
  const link = document.createElement('a');
  link.href = `/products/${encodeURIComponent(item.slug)}`;
  link.setAttribute('aria-label', `View ${item.name}`);
  const image = document.createElement('img');
  image.src = item.image;
  image.alt = item.name;
  image.loading = 'lazy';
  link.append(image);
  imageArea.append(link);
  const details = document.createElement('div');
  details.className = 'product-details';
  const title = document.createElement('h3');
  title.textContent = item.name;
  const price = document.createElement('strong');
  price.textContent = currency.format(item.discountPrice || item.price);
  details.append(title, price);
  card.append(imageArea, details);
  return card;
}

function setMainImage(src, alt) {
  imageElement.src = src;
  imageElement.alt = alt;
  zoomButton.classList.remove('zoomed');
  zoomButton.setAttribute('aria-pressed', 'false');
  for (const thumbnail of thumbnailContainer.querySelectorAll('button')) {
    thumbnail.setAttribute('aria-pressed', String(thumbnail.dataset.image === src));
  }
}

function renderProduct(data) {
  product = data;
  const images = [...new Set([data.image, ...(data.images || [])].filter(Boolean))];
  document.title = `${data.name} — The Assets Gallery`;
  document.querySelector('meta[name="description"]').content = data.shortDescription || data.description;
  document.querySelector('link[rel="canonical"]').href = `${location.origin}/products/${encodeURIComponent(data.slug)}`;
  document.querySelector('#productBreadcrumb').textContent = data.name;
  document.querySelector('#productCategory').textContent = data.category;
  document.querySelector('#productName').textContent = data.name;
  document.querySelector('#productSku').textContent = data.sku ? `SKU: ${data.sku}` : '';
  document.querySelector('#productDescription').textContent = data.description;
  document.querySelector('#productStock').textContent = data.stock > 0 ? `${data.stock} available` : 'Currently out of stock';
  const price = document.querySelector('#productPrice');
  price.textContent = currency.format(data.discountPrice || data.price);
  if (data.discountPrice) {
    const previous = document.createElement('del');
    previous.textContent = currency.format(data.price);
    price.append(previous);
    const saving = saveTag(data.price, data.discountPrice);
    if (saving) price.append(saving);
  }
  const quantity = document.querySelector('#productQuantity');
  quantity.max = String(Math.max(1, data.stock));
  addButton.disabled = data.stock < 1;
  if (!images.length) {
    imageElement.alt = data.name;
    imageElement.hidden = true;
  } else {
    setMainImage(images[0], data.name);
    thumbnailContainer.replaceChildren(...images.map((src, index) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.dataset.image = src;
      button.setAttribute('aria-label', `Show product image ${index + 1}`);
      button.setAttribute('aria-pressed', String(index === 0));
      const image = document.createElement('img');
      image.src = src;
      image.alt = '';
      image.loading = 'lazy';
      button.append(image);
      return button;
    }));
  }
  detail.hidden = false;
  message.textContent = '';
  document.querySelector('#reviewSummary').textContent = data.reviewCount
    ? `${data.rating} / 5 from ${data.reviewCount} approved verified purchase(s).`
    : 'No approved reviews yet.';
  document.querySelector('#reviewAccess').textContent = data.reviewMessage || '';
  reviewMessage.textContent = '';
  reviewForm.hidden = !data.canReview;
  const reviewList = document.querySelector('#reviewList');
  reviewList.replaceChildren();
  for (const review of data.reviews || []) {
    const card = document.createElement('article');
    card.className = 'product-review-card';
    const heading = document.createElement('h3');
    heading.textContent = `${review.title} · ${review.rating}/5`;
    const body = document.createElement('p');
    body.textContent = review.body;
    const date = document.createElement('span');
    date.textContent = `Verified purchase · ${new Date(review.created_at).toLocaleDateString()}`;
    card.append(heading, body, date);
    reviewList.append(card);
  }
  const jsonLd = document.createElement('script');
  jsonLd.type = 'application/ld+json';
  jsonLd.textContent = JSON.stringify({
    '@context': 'https://schema.org',
    '@type': 'Product',
    name: data.name,
    description: data.description,
    image: images,
    sku: data.sku || undefined,
    offers: {
      '@type': 'Offer',
      priceCurrency: 'PKR',
      price: data.discountPrice || data.price,
      availability: data.stock > 0 ? 'https://schema.org/InStock' : 'https://schema.org/OutOfStock',
      url: location.href
    },
    ...(data.reviewCount ? {
      aggregateRating:{
        '@type':'AggregateRating',
        ratingValue:data.rating,
        reviewCount:data.reviewCount
      }
    } : {})
  });
  document.head.append(jsonLd);
}

async function loadProduct() {
  const slug = decodeURIComponent(location.pathname.replace(/^\/products\//, '').replace(/\/$/, ''));
  if (!slug || slug === location.pathname) throw new Error('This product page is not available.');
  let previouslyViewed = [];
  try {
    const stored = JSON.parse(localStorage.getItem('tag-recently-viewed') || '[]');
    if (Array.isArray(stored)) previouslyViewed = stored.filter(item => typeof item === 'string' && item !== slug).slice(0, 9);
  } catch { previouslyViewed = []; }
  localStorage.setItem('tag-recently-viewed', JSON.stringify([slug, ...previouslyViewed]));
  const data = await request(`/api/products/${encodeURIComponent(slug)}`);
  renderProduct(data);
  const [allProducts, wishlist] = await Promise.all([
    request('/api/products?limit=100'),
    request('/api/wishlist')
  ]);
  const relatedProducts = allProducts.filter(item => item.categoryId === data.categoryId && item.id !== data.id).slice(0, 4);
  document.querySelector('#relatedProducts').replaceChildren(...relatedProducts.map(renderRelatedCard));
  const recentProducts = previouslyViewed
    .map(viewedSlug => allProducts.find(item => item.slug === viewedSlug))
    .filter(Boolean);
  const recentSection = document.querySelector('#recentlyViewedSection');
  recentSection.hidden = recentProducts.length === 0;
  document.querySelector('#recentlyViewedProducts').replaceChildren(...recentProducts.map(renderRelatedCard));
  wishlistButton.textContent = wishlist.includes(data.id) ? 'Remove from wishlist' : 'Add to wishlist';
  wishlistButton.dataset.active = String(wishlist.includes(data.id));
}

thumbnailContainer.addEventListener('click', event => {
  const button = event.target.closest('button[data-image]');
  if (button && product) setMainImage(button.dataset.image, product.name);
});

zoomButton.addEventListener('click', () => {
  const zoomed = zoomButton.classList.toggle('zoomed');
  zoomButton.setAttribute('aria-pressed', String(zoomed));
});

addButton.addEventListener('click', async () => {
  if (!product) return;
  const quantity = Number(document.querySelector('#productQuantity').value);
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > product.stock) {
    message.textContent = 'Choose a quantity that is currently in stock.';
    return;
  }
  addButton.disabled = true;
  try {
    await request('/api/cart', { method: 'POST', body: JSON.stringify({ id: product.id, quantity }) });
    window.dispatchEvent(new Event('store:counts-changed'));
    message.textContent = `${product.name} was added to your bag.`;
  } catch (error) {
    message.textContent = error.message;
  } finally {
    addButton.disabled = product.stock < 1;
  }
});

wishlistButton.addEventListener('click', async () => {
  if (!product) return;
  wishlistButton.disabled = true;
  try {
    const ids = await request('/api/wishlist/toggle', { method: 'POST', body: JSON.stringify({ id: product.id }) });
    window.dispatchEvent(new Event('store:counts-changed'));
    const active = ids.includes(product.id);
    wishlistButton.textContent = active ? 'Remove from wishlist' : 'Add to wishlist';
    wishlistButton.dataset.active = String(active);
    message.textContent = active ? 'Added to your wishlist.' : 'Removed from your wishlist.';
  } catch (error) {
    message.textContent = error.message;
  } finally {
    wishlistButton.disabled = false;
  }
});

reviewForm.addEventListener('submit', async event => {
  event.preventDefault();
  if (!product) return;
  const button = reviewForm.querySelector('button[type="submit"]');
  button.disabled = true;
  reviewMessage.textContent = 'Submitting your review…';
  reviewMessage.className = 'catalog-message';
  try {
    const result = await request(`/api/products/${product.id}/reviews`, {
      method:'POST',
      body:JSON.stringify(Object.fromEntries(new FormData(reviewForm).entries()))
    });
    reviewForm.reset();
    reviewMessage.textContent = result.message;
    await loadProduct();
  } catch (error) {
    reviewMessage.textContent = error.message;
  } finally { button.disabled = false; }
});

loadProduct().catch(error => {
  message.textContent = error.message;
  detail.hidden = true;
});
