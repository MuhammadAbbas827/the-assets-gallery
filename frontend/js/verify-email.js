const form = document.querySelector('#verificationForm');
const message = document.querySelector('#verificationMessage');
const token = new URLSearchParams(location.search).get('token') || '';

if (!/^[a-f0-9]{64}$/i.test(token)) {
  form.hidden = true;
  message.textContent = 'This verification link is missing or invalid. Sign in to request another email.';
  message.classList.add('error');
}

form.addEventListener('submit', async event => {
  event.preventDefault();
  const button = form.querySelector('button');
  button.disabled = true;
  message.textContent = 'Verifying your email…';
  message.className = 'account-message';
  try {
    const response = await fetch('/api/auth/email-verification/confirm', {
      method:'POST',
      headers:{ 'Content-Type':'application/json' },
      body:JSON.stringify({ token })
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || 'Could not verify this email.');
    message.textContent = 'Your email is verified. You can now sign in to your account.';
    message.classList.add('success');
    form.hidden = true;
  } catch (error) {
    message.textContent = error.message;
    message.classList.add('error');
    button.disabled = false;
  }
});
