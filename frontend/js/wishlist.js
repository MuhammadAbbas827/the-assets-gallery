import { currency } from '/js/format.js';
const container = document.querySelector('#wishlistProducts');
const empty = document.querySelector('#wishlistEmpty');
const message = document.querySelector('#wishlistMessage');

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

async function loadWishlist() {
  const ids = await request('/api/wishlist');
  const allProducts = ids.length ? await request('/api/products?limit=100') : [];
  const products = allProducts.filter(product => ids.includes(product.id));
  empty.hidden = products.length > 0;
  container.replaceChildren(...products.map(product => {
    const card = document.createElement('article');
    card.className = 'product-card';
    const imageArea = document.createElement('div');
    imageArea.className = 'product-image';
    const link = document.createElement('a');
    link.className = 'product-open';
    link.href = `/products/${encodeURIComponent(product.slug)}`;
    link.setAttribute('aria-label', `View ${product.name}`);
    const image = document.createElement('img');
    image.src = product.image;
    image.alt = product.name;
    image.loading = 'lazy';
    link.append(image);
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'product-wish active';
    remove.textContent = '×';
    remove.setAttribute('aria-label', `Remove ${product.name} from wishlist`);
    remove.addEventListener('click', async () => {
      remove.disabled = true;
      try {
        await request('/api/wishlist/toggle', { method:'POST', body:JSON.stringify({ id:product.id }) });
        window.dispatchEvent(new Event('store:counts-changed'));
        message.textContent = `${product.name} was removed from your wishlist.`;
        await loadWishlist();
      } catch (error) {
        message.textContent = error.message;
        remove.disabled = false;
      }
    });
    const add = document.createElement('button');
    add.type = 'button';
    add.className = 'quick-add';
    add.textContent = 'Move to bag';
    add.addEventListener('click', async () => {
      add.disabled = true;
      try {
        await request('/api/wishlist/move-to-cart', { method:'POST', body:JSON.stringify({ id:product.id }) });
        window.dispatchEvent(new Event('store:counts-changed'));
        message.textContent = `${product.name} was moved to your bag.`;
        await loadWishlist();
      } catch (error) {
        message.textContent = error.message;
        add.disabled = false;
      }
    });
    imageArea.append(link, remove, add);
    const details = document.createElement('div');
    details.className = 'product-details';
    const title = document.createElement('h3');
    title.textContent = product.name;
    const price = document.createElement('strong');
    price.textContent = currency.format(product.discountPrice || product.price);
    details.append(title, price);
    card.append(imageArea, details);
    return card;
  }));
}

loadWishlist().catch(error => {
  message.textContent = error.message;
});
