const requestForm = document.querySelector('#requestResetForm');
const confirmForm = document.querySelector('#confirmResetForm');
const message = document.querySelector('#resetMessage');
const token = new URLSearchParams(location.search).get('token') || '';

if (token) {
  requestForm.hidden = true;
  confirmForm.hidden = false;
}

requestForm.addEventListener('submit', async event => {
  event.preventDefault();
  const button = requestForm.querySelector('button');
  button.disabled = true;
  message.textContent = 'Requesting a reset link…';
  message.className = 'account-message';
  try {
    const response = await fetch('/api/auth/password-reset/request', {
      method:'POST',
      headers:{ 'Content-Type':'application/json' },
      body:JSON.stringify(Object.fromEntries(new FormData(requestForm).entries()))
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || 'Could not request a reset link.');
    message.textContent = data.message;
    message.classList.add('success');
    requestForm.reset();
  } catch (error) {
    message.textContent = error.message;
    message.classList.add('error');
  } finally { button.disabled = false; }
});

confirmForm.addEventListener('submit', async event => {
  event.preventDefault();
  const values = Object.fromEntries(new FormData(confirmForm).entries());
  if (values.password !== values.confirmPassword) {
    message.textContent = 'The passwords do not match.';
    message.className = 'account-message error';
    return;
  }
  const button = confirmForm.querySelector('button');
  button.disabled = true;
  message.textContent = 'Updating your password…';
  message.className = 'account-message';
  try {
    const response = await fetch('/api/auth/password-reset/confirm', {
      method:'POST',
      headers:{ 'Content-Type':'application/json' },
      body:JSON.stringify({ token, password:values.password })
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || 'Could not reset your password.');
    message.textContent = data.message;
    message.classList.add('success');
    confirmForm.hidden = true;
  } catch (error) {
    message.textContent = error.message;
    message.classList.add('error');
  } finally { button.disabled = false; }
});
