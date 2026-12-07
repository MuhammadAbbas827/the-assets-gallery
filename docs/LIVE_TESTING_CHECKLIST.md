# Live integration testing checklist (do these in order, on a Neon BRANCH and a Netlify DEPLOY PREVIEW first)

Everything in the local suites uses mocks. **Nothing below has been verified yet.** Do not treat the site as production-ready
until every box is ticked. Never paste secrets into chat, commit them, or put them in frontend files.

## 0. Prepare (safe, nothing changes)
- [ ] Commit the project to a **new Git branch** (`git checkout -b final-local-review`), do not push to `main` yet.
- [ ] In Neon, create a **branch** of your production database (Branches > New branch). Copy ITS connection string; use it for steps 1-6.
- [ ] Set local `.env` from `.env.example` using the branch `DATABASE_URL`. Run `npm install` (needs internet), then `npm test` (expect 23 + 51 passing).
- [ ] Run `node scripts/check-project-hygiene.js` (expect: no broken references / unused dependencies).

## 1. Settings-encryption diagnosis (READ-ONLY. Do this BEFORE saving any admin settings)
Goal: find out whether the saved SMTP/Safepay settings can be decrypted by the key you are about to deploy. Never rotate or regenerate the key.
- [ ] `DATABASE_URL=<branch> APP_ENCRYPTION_KEY=<key you plan to deploy> node scripts/diagnose-production.js`
- [ ] If it reports rows it cannot decrypt, list older keys you may have used (local `.env`, previous Netlify value):
      `DIAG_CANDIDATE_KEYS="old-key-1,old-key-2" node scripts/diagnose-production.js` (candidates are reported as #1, #2 only; values are never printed).
- [ ] Decision: if one candidate decrypts them, set THAT value as `APP_ENCRYPTION_KEY` in Netlify. If none does, the old ciphertext is unrecoverable:
      leave the rows alone, deploy the new key, and re-enter SMTP/Safepay secrets in Admin > Settings (back up first).
- [ ] The app never auto-overwrites unreadable settings; confirm Admin > Settings shows a clear "cannot be decrypted" warning instead of blank values.

## 2. Migration `002_rate_limits.sql` (Neon BRANCH only)
- [ ] Review the file (create table + index only; `IF NOT EXISTS`; touches no existing rows).
- [ ] Run it on the **branch**: `psql "<branch DATABASE_URL>" -f backend/database/migrations/002_rate_limits.sql`
- [ ] Run it a **second time** (must succeed with no errors = idempotent).
- [ ] Confirm existing row counts are unchanged (`SELECT count(*) FROM products, orders, users` style spot checks vs. production).
- [ ] Start the app against the branch; hit login 12 times quickly with a wrong password: expect HTTP 429 after the 10th, and a row in `rate_limits`
      (keys are SHA-256 hashes, never raw emails/IPs). Check the log has no "Shared rate limiter unavailable" warning.
- [ ] Only after everything below passes: apply the same file to production Neon, once.

## 3. Real login, registration, sessions
- [ ] Register a new customer; confirm the verification email arrives (needs SMTP, step 5) and the link works.
- [ ] Wrong password and unknown email both show the same message. Log in, refresh, navigate: still signed in. Sign out works.
- [ ] Admin login: stays signed in across refresh and tab changes (the original "logged out immediately" bug). Customer token gets 403 on `/api/admin/*`.
- [ ] Change password (Account > Change password): wrong current password rejected; success signs out a second browser/device.
- [ ] With a deliberately expired token in localStorage, open a product page: it must load (public page), and Account shows the sign-in forms.
- [ ] Customer A cannot read customer B's addresses/orders (try other IDs while signed in as A).

## 4. Discounted checkout (Cash on Delivery) — the pricing bug fix
- [ ] Add a discounted product (e.g. Nissan GT-R: list 8,900, sale 7,900). Bag shows 7,900.
- [ ] Place a COD order. Confirmation panel shows 7,900 (+ shipping per your setting). In the database: `order_items.unit_price = 7900`, `orders.total` matches.
- [ ] Repeat with coupon `SAVE10`-style code: discount = floor(subtotal x %). Order total equals what was shown.
- [ ] **Coupon limit under concurrency:** create a coupon with `max_uses = 1`. In two browsers, place orders with it at the same moment (or run
      two scripted requests in parallel). Exactly one must succeed; the other gets "no longer valid". Check `coupon_redemptions` has one row.
- [ ] Cancel/fail an order that used a limited coupon: the redemption row must not remain.
- [ ] Double-click Place order: only one order exists.

## 5. SMTP (Gmail)
- [ ] Use a Google **App Password** (never the normal password). Enter host `smtp.gmail.com`, port `465` (SSL) or `587`, user, password in Admin > Settings; save.
- [ ] Click **Send test email**: success message, mail arrives. Click it again (button must re-enable). Make the password wrong: clear error, button re-enables.
- [ ] Place an order: the confirmation email arrives with proper "x" and "—" characters (an old bug printed "?").
- [ ] Submit the Contact form: admin receives it; 6th submission within 15 minutes returns 429.

## 6. Vercel Blob
- [ ] Set `BLOB_READ_WRITE_TOKEN`. Add a product with an image: upload succeeds, URL on `*.public.blob.vercel-storage.com`, image shows on the storefront.
- [ ] Replace a category image: old blob is deleted ONLY if no product/gallery/category/collection/order line still uses it. Delete an unused category image's category: blob removed.
- [ ] Confirm a blob used by an old order line is NOT deleted.
- [ ] Reject: a `.txt` file, a >5 MB image, a renamed `.exe` (server must refuse).

## 7. Safepay (sandbox only)
- [ ] Enter sandbox credentials in Admin > Settings. Card option becomes enabled at checkout.
- [ ] Complete a sandbox payment: webhook arrives, order becomes paid/confirmed, amount equals the discounted total.
- [ ] Cancel at the Safepay page: stock returned, clear message. Send the same webhook twice: order is updated once.
- [ ] Send a webhook with a wrong signature or wrong amount: rejected, order unchanged.

## 8. Netlify deploy preview + headers
- [ ] Env vars set in Netlify (names only in `.env.example`): `NODE_ENV=production`, `PUBLIC_BASE_URL`, `DATABASE_URL`, `JWT_SECRET`, `APP_ENCRYPTION_KEY`, `SMTP_*`/`EMAIL_FROM` (optional), `BLOB_READ_WRITE_TOKEN`.
- [ ] `curl -sI https://<preview>/` shows `Content-Security-Policy`, `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`, `Strict-Transport-Security`.
- [ ] `curl -sI https://<preview>/admin.html` and `/account.html`, `/cart.html`, `/checkout.html`, `/wishlist.html` show `X-Robots-Tag: noindex, nofollow`.
- [ ] Open every page with DevTools > Console open: **no CSP violations**, no failed requests other than Google Fonts.
- [ ] `/robots.txt`, `/sitemap.xml`, `/shipping.html`, `/returns.html`, `/privacy.html`, a direct `/products/<slug>` refresh, and a bad URL (404 page) all work.
- [ ] An API route such as `/api/products` returns JSON (not an HTML page).
- [ ] Run the sample seed on the branch/preview DB first: `npm run db:seed:samples` (dry run), then `node scripts/seed-sample-products.js --apply`.

## 9. Go / no-go
Ship only when sections 1-8 are fully ticked. Then merge the branch, apply `002_rate_limits.sql` to production once, and redeploy.
