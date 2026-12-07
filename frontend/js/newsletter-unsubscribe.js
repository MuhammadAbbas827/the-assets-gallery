const form = document.querySelector('#unsubscribeForm');
const message = document.querySelector('#unsubscribeMessage');
const token = new URLSearchParams(location.search).get('token') || '';
const button = form.querySelector('button');

if (!/^[a-f0-9]{64}$/i.test(token)) {
  button.disabled = true;
  message.textContent = 'This unsubscribe link is missing or invalid.';
}

form.addEventListener('submit', async event => {
  event.preventDefault();
  button.disabled = true;
  message.textContent = 'Updating your email preferences…';
  try {
    const response = await fetch('/api/newsletter/unsubscribe', {
      method:'POST',
      headers:{ 'Content-Type':'application/json' },
      body:JSON.stringify({ token })
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || 'Could not update your preferences.');
    message.textContent = data.message;
    form.hidden = true;
  } catch (error) {
    message.textContent = error.message;
    button.disabled = false;
  }
});
