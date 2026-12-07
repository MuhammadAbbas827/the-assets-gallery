import { currency } from '/js/format.js';
const container = document.querySelector('#cartItems');
const subtotal = document.querySelector('#cartSubtotal');
const message = document.querySelector('#cartMessage');
const checkoutLink = document.querySelector('#cartCheckout');
checkoutLink.addEventListener('click', event => {
  if (checkoutLink.getAttribute('aria-disabled') === 'true') event.preventDefault();
});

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

function renderCart(items) {
  if (!items.length) {
    container.innerHTML = '<p class="cart-empty">Your bag is empty.</p>';
    subtotal.textContent = currency.format(0);
    checkoutLink.setAttribute('aria-disabled', 'true');
    return;
  }
  checkoutLink.removeAttribute('aria-disabled');
  container.replaceChildren(...items.map(item => {
    const row = document.createElement('article');
    row.className = 'cart-page-item';
    const link = document.createElement('a');
    link.href = `/products/${encodeURIComponent(item.slug)}`;
    const image = document.createElement('img');
    image.src = item.image;
    image.alt = item.name;
    link.append(image);
    const details = document.createElement('div');
    details.className = 'cart-page-item-details';
    const title = document.createElement('a');
    title.href = link.href;
    title.textContent = item.name;
    const price = document.createElement('p');
    price.textContent = currency.format(item.discountPrice || item.price);
    const stock = document.createElement('small');
    stock.textContent = `${item.stock} available`;
    const controls = document.createElement('div');
    controls.className = 'cart-page-controls';
    const quantity = document.createElement('input');
    quantity.type = 'number';
    quantity.min = '1';
    quantity.max = String(item.stock);
    quantity.value = String(item.quantity);
    quantity.setAttribute('aria-label', `Quantity for ${item.name}`);
    quantity.addEventListener('change', async () => {
      quantity.disabled = true;
      try {
        const updated = await request(`/api/cart/${item.id}`, {
          method: 'PATCH',
          body: JSON.stringify({ quantity: Number(quantity.value) })
        });
        window.dispatchEvent(new Event('store:counts-changed'));
        message.textContent = '';
        renderCart(updated);
      } catch (error) {
        message.textContent = error.message;
        quantity.value = String(item.quantity);
      } finally {
        quantity.disabled = false;
      }
    });
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'cart-remove';
    remove.textContent = 'Remove';
    remove.addEventListener('click', async () => {
      remove.disabled = true;
      try {
        const updated = await request(`/api/cart/${item.id}`, { method: 'DELETE' });
        window.dispatchEvent(new Event('store:counts-changed'));
        message.textContent = `${item.name} was removed from your bag.`;
        renderCart(updated);
      } catch (error) {
        message.textContent = error.message;
        remove.disabled = false;
      }
    });
    controls.append(quantity, remove);
    details.append(title, price, stock, controls);
    row.append(link, details);
    return row;
  }));
  subtotal.textContent = currency.format(items.reduce((sum, item) => sum + (item.discountPrice || item.price) * item.quantity, 0));
}

request('/api/cart').then(renderCart).catch(error => {
  message.textContent = error.message;
});
