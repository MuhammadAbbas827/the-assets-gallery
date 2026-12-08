'use strict';
// Single source of truth for the Content-Security-Policy. netlify.toml repeats this exact string for
// static files served from the CDN; tests/run-tests.js fails if the two ever drift apart.
const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' https://fonts.googleapis.com",
  "font-src 'self' https://fonts.gstatic.com",
  "img-src 'self' data: https://*.public.blob.vercel-storage.com",
  "connect-src 'self' https://*.loca.lt",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'self'"
].join('; ');

const STATIC_HEADERS = {
  'Content-Security-Policy': CSP,
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'SAMEORIGIN',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()'
};

// Pages that must never be indexed (private or transactional).
const PRIVATE_PAGES = ['/admin.html', '/account.html', '/cart.html', '/checkout.html', '/wishlist.html', '/password-reset.html', '/verify-email.html'];

module.exports = { CSP, STATIC_HEADERS, PRIVATE_PAGES };
