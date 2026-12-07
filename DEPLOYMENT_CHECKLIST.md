# Deployment checklist — The Assets Gallery

Follow these steps in order. Do not put secrets in source code or frontend files.

## A. Create the database

1. Create a Neon PostgreSQL project.
2. Copy its pooled connection string.
3. Locally, copy `.env.example` to `.env` and set `DATABASE_URL`.
4. Generate two separate secrets:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

5. Set `JWT_SECRET` and `APP_ENCRYPTION_KEY` in `.env`.
6. Run:

```bash
npm ci
npm run db:setup
```

If importing existing SQLite records, follow the migration instructions in the root README. Do not commit the SQLite file.

## B. Create persistent image storage

1. Create a Vercel Blob store.
2. Copy its read/write token.
3. Add it to Netlify as `BLOB_READ_WRITE_TOKEN`.

This project uses Vercel Blob only as an object-storage service; the website itself is hosted on Netlify.

## C. Configure Gmail

1. Enable 2-Step Verification on the sending Google account.
2. Create a Google App Password.
3. Add these environment variables to Netlify:

```text
SMTP_HOST=smtp.gmail.com
SMTP_PORT=465
SMTP_USER=youraddress@gmail.com
SMTP_PASSWORD=your-16-character-app-password
EMAIL_FROM=youraddress@gmail.com
```

Use the Gmail App Password, never your normal Google password. If port 465 fails in your environment, test port 587 (STARTTLS).

## D. Deploy to Netlify

1. Push the project to a private GitHub repository.
2. Import it into Netlify.
3. Set base directory to the repository root.
4. `netlify.toml` already configures publish directory, functions directory, Node 24, and redirects.
5. Add the required variables with Functions scope:

```text
NODE_ENV=production
DATABASE_URL=your-neon-pooled-connection-string
JWT_SECRET=your-unique-secret
APP_ENCRYPTION_KEY=your-different-unique-secret
PUBLIC_BASE_URL=https://your-site.netlify.app
BLOB_READ_WRITE_TOKEN=your-vercel-blob-token
```

6. Add the Gmail variables above.
7. Deploy and wait for the deploy to finish.
8. Open the deployed homepage and test `/api/products`.

Netlify functions receive environment variables at runtime. Redeploy after changing variables.

## E. Create the first administrator

1. Register your account at `/account.html`.
2. Run this in Neon SQL Editor, replacing the email:

```sql
UPDATE users
SET role = 'admin', email_verified = TRUE
WHERE email = LOWER('your-account-email@example.com');
```

3. Sign out and sign back in.
4. Open `/admin.html`.

## F. Live test checklist

- [ ] Homepage and navigation load.
- [ ] Product list, categories, collections, and product detail pages load.
- [ ] Register and log in with a test customer.
- [ ] Receive the email verification message.
- [ ] Request and receive a password reset message.
- [ ] Add to cart, change quantity, remove item, and use wishlist.
- [ ] Place a Cash on Delivery test order.
- [ ] Confirm order appears in Neon and admin orders.
- [ ] Confirm order email arrives.
- [ ] Upload a product image and verify it remains available after a new deploy.
- [ ] Test contact and newsletter forms.
- [ ] Test admin order status and customer order history.
- [ ] Test Safepay sandbox checkout and signed webhook before enabling card payments.
- [ ] Check Netlify function logs for errors.
- [ ] Test mobile and desktop pages.

Do not accept real payments until the Safepay sandbox/webhook tests, shipping settings, returns/cancellation policies, and production database backup plan are complete.
