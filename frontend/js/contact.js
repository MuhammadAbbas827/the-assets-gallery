const form = document.querySelector('#contactForm');
const message = document.querySelector('#contactMessage');

form.addEventListener('submit', async event => {
  event.preventDefault();
  const button = form.querySelector('button[type="submit"]');
  button.disabled = true;
  message.textContent = 'Sending your message…';
  try {
    const response = await fetch('/api/contact', {
      method:'POST',
      headers:{ 'Content-Type':'application/json' },
      body:JSON.stringify(Object.fromEntries(new FormData(form).entries()))
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error || 'Your message could not be sent.');
    message.textContent = result.emailStatus === 'sent'
      ? 'Your message has been received.'
      : result.emailStatus === 'pending'
        ? 'Your message was saved. Its email notification is still processing.'
        : result.emailStatus === 'not_configured'
          ? 'Your message was saved. Store email notification is not configured; the team can review it in the administrator panel.'
          : 'Your message was saved, but the store email notification could not be sent. The team can review it in the administrator panel.';
    form.reset();
  } catch (error) {
    message.textContent = error.message;
  } finally {
    button.disabled = false;
  }
});
