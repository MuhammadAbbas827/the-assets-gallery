# The Assets Gallery

A responsive e-commerce storefront for fine decor and collectible art.

This cleaned package is configured for **Netlify + Express Functions + Neon PostgreSQL**. It keeps the existing storefront and business logic, removes the duplicate frontend tree and local-only deployment clutter, and keeps credentials out of the source package.

## Stack

| Area | Technology |
|---|---|
| Storefront | HTML, CSS, browser JavaScript (`frontend/`) |
| API | Node.js 24/26 + Express 5 |
| Hosting | Netlify static publishing + Netlify Function |
| Relational database | Neon PostgreSQL (`pg`) |
| Product image storage | Vercel Blob (external persistent object storage) |
| Transactional email | Nodemailer + Gmail SMTP |
| Online payments | Safepay hosted checkout + signed webhook |
| Authentication | bcrypt password hashes + JWT |

## Project layout

```text
.
├── backend/
│   ├── config/
│   │   └── database.js
│   ├── database/
│   │   └── schema.sql
│   └── server-postgres.js
├── frontend/
│   ├── css/
│   ├── js/
│   ├── assets/
│   └── *.html
├── netlify/
│   └── functions/
│       └── api.js
├── scripts/
│   ├── setup-database.js
│   └── migrate-sqlite-to-neon.js
├── docs/
│   ├── FEATURE_AUDIT.md
│   └── TEST_REPORT.md
├── .env.example
├── netlify.toml
├── package.json
└── package-lock.json
```

`frontend/` is the only source of storefront files. The old duplicate `public/` folder, Vercel deployment configuration, Git metadata, SQLite runtime server, local SQLite database, and local secret files are not part of this Netlify package.

## Requirements

- Node.js 24.x or 26.x
- npm
- A PostgreSQL database (Neon is recommended)
- A Netlify account
- A Gmail account with 2-Step Verification and an App Password
- A Vercel Blob read/write token if administrators need to upload product/category/collection images
- Safepay merchant credentials only if card payments are to be enabled

## Run locally

1. Install Node.js 24.x (recommended) or 26.x.
2. Copy `.env.example` to `.env`.
3. Fill in `DATABASE_URL`, `JWT_SECRET`, and `APP_ENCRYPTION_KEY`.
4. Install packages and create the database schema:

```bash
npm ci
npm run db:setup
```

5. Start the app:

```bash
npm start
```

6. Open `http://localhost:3000`.

For local development, use a separate development database. Do not point a local test run at a live store database.

## Database recommendation: Neon PostgreSQL

Neon is the lowest-friction option for this codebase because the backend already uses PostgreSQL, parameterized `pg` queries, and `backend/database/schema.sql`. It avoids a rewrite to a document database or a different query layer.

Create a Neon project and database. Copy the **pooled** connection string from Neon for serverless hosting and set it as `DATABASE_URL`. Apply the schema once:

```bash
npm run db:setup
```

The schema setup is idempotent (`CREATE TABLE IF NOT EXISTS` / guarded constraints). Back up the database before applying future schema changes.

### Existing local SQLite data

The original ZIP contained a local SQLite database with application records. It is intentionally not included in this cleaned source ZIP because it may contain account, order, newsletter, and encrypted settings data.

If you want to migrate those records:
1. Keep the original ZIP as a private backup.
2. Extract `AICT/backend/database/assets-gallery.db` from the original ZIP.
3. Place it locally at `backend/database/assets-gallery.db` in this project. Do not commit it.
4. Set `DATABASE_URL` in `.env` to an empty/new Neon database.
5. Run `npm run db:setup`.
6. Run `npm run db:migrate:sqlite`.
7. Verify record counts and key catalog/order data in Neon before deploying.

The migration script refuses to copy into non-empty target tables. Do not run it against a database that already contains live records.

## Netlify deployment

1. Push this cleaned project to a **private GitHub repository**.
2. In Netlify, choose **Add new site → Import an existing project** and connect the repository.
3. Use the repository root as the base directory. `netlify.toml` already sets:
   - Publish directory: `frontend`
   - Functions directory: `netlify/functions`
   - Node.js: `24`
   - Function bundling and included runtime files
4. Create the Neon database and apply `backend/database/schema.sql` once with `npm run db:setup` locally, or run the SQL in Neon SQL Editor.
5. Add the environment variables listed below in Netlify **Site configuration → Environment variables**. Give them the Functions runtime scope and redeploy after changing them.
6. Deploy. The catch-all rewrite sends API, dynamic product/category routes, SEO endpoints, and HTML requests to the Express function. Express serves the storefront from `frontend/`.

### Netlify environment variables

Required:

| Variable | Value |
|---|---|
| `NODE_ENV` | `production` |
| `DATABASE_URL` | Neon pooled PostgreSQL connection string |
| `JWT_SECRET` | Unique random secret, at least 32 characters |
| `APP_ENCRYPTION_KEY` | A different unique random secret, at least 32 characters |
| `PUBLIC_BASE_URL` | Your final HTTPS site origin, e.g. `https://your-site.netlify.app` |

For persistent catalog image uploads:

| Variable | Value |
|---|---|
| `BLOB_READ_WRITE_TOKEN` | Vercel Blob read/write token |

The code uses Vercel Blob for durable product/category/collection images. Netlify's function filesystem is not persistent storage, so do not rely on local `frontend/uploads` for production uploads.

Optional Gmail SMTP variables (or configure them in the admin settings screen):

| Variable | Value |
|---|---|
| `SMTP_HOST` | `smtp.gmail.com` |
| `SMTP_PORT` | `465` (SSL) or `587` (STARTTLS) |
| `SMTP_USER` | Your Gmail address |
| `SMTP_PASSWORD` | Google App Password, not your normal Gmail password |
| `EMAIL_FROM` | The same Gmail address |

Generate secrets locally (do not use the example values):

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

Generate two different values: one for `JWT_SECRET` and another for `APP_ENCRYPTION_KEY`. Save `APP_ENCRYPTION_KEY` securely; the admin panel uses it to encrypt saved SMTP and Safepay settings. Losing it means saved encrypted settings cannot be decrypted.

## Gmail SMTP setup

1. Sign in to the Gmail account that will send store emails.
2. Enable Google 2-Step Verification.
3. Create an App Password in your Google Account security settings (if Google makes the option available for that account).
4. Put the 16-character App Password in `SMTP_PASSWORD`. Remove spaces if present.
5. Set `SMTP_HOST=smtp.gmail.com`, `SMTP_PORT=465`, and `SMTP_USER` to that Gmail address. `EMAIL_FROM` should be the same Gmail address.
6. Add the variables to Netlify with Functions scope and redeploy.
7. Sign in to `/admin.html`, open settings, and use the test-email action. Then test registration verification, password reset, order confirmation, and order-status emails using a test account.

The code has the SMTP transport and email workflows, but successful delivery is not certified until a real message is received. Check Netlify function logs and the recipient's spam folder if the test fails. Gmail has account and sending limits; for a high-volume store, use a transactional email provider rather than a personal Gmail mailbox.

## First administrator account

1. Deploy and open `/account.html`.
2. Register your own customer account.
3. In the Neon SQL Editor, promote only that account:

```sql
UPDATE users
SET role = 'admin', email_verified = TRUE
WHERE email = LOWER('your-account-email@example.com');
```

4. Sign out and sign in again, then open `/admin.html`.

Do not expose database credentials or an admin bootstrap endpoint in browser JavaScript.

## Image uploads

The admin image endpoints validate JPG, PNG, and WebP content and upload to Vercel Blob when the app runs on Netlify. Configure `BLOB_READ_WRITE_TOKEN` before testing admin image uploads. Existing images inside `frontend/assets/` are deployed with the site; newly uploaded images must use persistent object storage.

## Payments

Cash on Delivery does not need a payment provider. Safepay hosted checkout is already present in the backend. Before enabling card payments:
- Complete Safepay merchant onboarding.
- Configure the API secret, merchant API key, and webhook signing secret in the admin settings.
- Use Safepay sandbox credentials first.
- Set the webhook URL to `https://YOUR_DOMAIN/api/webhooks/safepay`.
- Confirm that the signed webhook is received and the order payment status changes correctly before enabling production credentials.

No live payment was made during the source review.

## Important security notes

- Never commit `.env`, `.env.local`, database backups, customer exports, or provider tokens.
- The source ZIP supplied for review contained local environment files. They are excluded from this cleaned package. If any values were real and the ZIP was shared or committed elsewhere, rotate the database password, JWT secret, encryption key, SMTP App Password, and provider tokens.
- Use a private GitHub repository until you have confirmed no credentials or customer data are present.
- Keep the database password, JWT secret, encryption key, SMTP password, and Safepay secrets in Netlify environment variables or the encrypted admin settings only.
- Use HTTPS in production.
- Back up Neon before migrations or bulk catalog edits.
- Review the legal pages and replace pending policy text only after approving real shipping, return, cancellation, and sales policies.

## Test status and limitations

See `docs/FEATURE_AUDIT.md` and `docs/TEST_REPORT.md`. The supplied audit records previous isolated local tests for core catalog, cart, account, checkout, admin, and newsletter flows. It explicitly marks SMTP delivery, Safepay transactions, production deployment, and parts of responsive/security QA as not verified.

This cleaned package has not been deployed to your Netlify account because that requires your account access and environment secrets. Configure the external services and complete the live checklist before taking real orders.
