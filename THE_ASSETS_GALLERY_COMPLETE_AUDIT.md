# The Assets Gallery — Complete Audit & Repair Report

Scope: the uploaded `The-Assets-Gallery-Netlify-Ready.zip` (56 files). The live site, Neon, Netlify, Gmail and Vercel Blob were **not** reachable from the audit environment, so production behaviour is inferred from code.

## 1. Test status — read this first

| Check | Result |
|---|---|
| `node --check` on every backend, script and frontend JS file | PASS |
| `npm test` (19 dependency-free tests: crypto, regexes, schema, migration safety, route coverage, secret scan) | PASS 19/19 |
| Frontend ID/selector cross-check across 16 pages | PASS (only false positives: `store-nav.js` creates its own counters) |
| `npm install` / `npm audit` | **NOT RUN** — no network in the audit sandbox |
| Express app boot, API, registration, login, admin, settings endpoints | **NOT RUN** — dependencies could not be installed |
| Neon connectivity, migration SQL execution | **NOT RUN** — no PostgreSQL available. Migration is untested. |
| Gmail SMTP send, Vercel Blob upload, deployed Netlify routing | **NOT RUN** — need production credentials / deployment |

## 2. Findings

| # | Severity | Problem | Root cause | Status |
|---|---|---|---|---|
| 1 | Critical | `POST /api/auth/register` → 400 for valid input | 6 regexes had doubled backslashes (`\\s`, `\\d`): email pattern required a literal backslash | Fixed |
| 2 | Critical | Authenticated requests would 401; sessions fail | `/^Bearer\\s+/` never matched, so the `Bearer ` prefix was never stripped before `jwt.verify` | Fixed |
| 3 | Critical | Catalog/registration/address queries fail on a DB built from `schema.sql` | Flags were `INTEGER`; code uses `= TRUE` and passes booleans | Fixed in schema + migration 001 |
| 4 | Critical | Admin "add product" fails | `products.id` had no identity; INSERT omits id | Fixed in schema + migration 001 |
| 5 | High | `GET /api/admin/settings` 503; SMTP test 502 | One undecryptable row threw and aborted the whole read; env fallback never reached | Fixed (tolerant reads, env fallback) |
| 6 | High | `Unsupported state or unable to authenticate data` | AES-GCM code is correct. Netlify's `APP_ENCRYPTION_KEY` differs from the key the rows were saved with. | **Needs you**: identify original key (see §6) |
| 7 | High | Verification/reset emails reported "pending" may never send | Background SMTP after response; Lambda freezes after responding | Fixed (await on hosted runtimes) |
| 8 | High | Forgeable tokens if `JWT_SECRET` unset on Netlify | Dev-secret fallback unless `NODE_ENV=production` | Fixed (fail closed on hosted runtimes) |
| 9 | Medium | Customers/admins logged out by transient errors | `account.js`/`admin.js` cleared token on any failure (also on dashboard query errors) | Fixed (401 only) |
| 10 | Medium | Rate limits ineffective behind Netlify; none on login/register | Keyed on `req.ip`; no limiter on those routes | Fixed (`clientIp()`, new limits). Still per-instance memory. |
| 11 | Medium | Missing security headers | None set | Fixed (nosniff, frame, referrer, permissions, HSTS, `no-store` on `/api`) |
| 12 | Medium | Possible broken static-file paths in bundled function | `__dirname`-relative paths under esbuild bundling (unverified) | Mitigated (path resolver + CDN rewrites) |
| 13 | Medium | Silent re-encryption could destroy recoverability | PUT settings overwrote rows regardless of key | Fixed (409 guard + admin confirm) |
| 14 | Low | Confusing DB failure when `DATABASE_URL` missing; SSL only if `NODE_ENV=production` | Pool defaults | Fixed |
| 15 | Low | Null-element risk in `store-nav.js` | Unguarded `querySelector` | Fixed |

## 3. Files changed / added

Changed: `backend/server-postgres.js`, `backend/config/database.js`, `backend/database/schema.sql`, `frontend/js/account.js`, `frontend/js/admin.js`, `frontend/js/store-nav.js`, `netlify.toml`, `scripts/setup-database.js`, `package.json` (added `test`, `db:diagnose` scripts).
Added: `backend/lib/settings-crypto.js`, `backend/database/migrations/001_align_schema_with_code.sql`, `scripts/diagnose-production.js`, `tests/run-tests.js`, this report.

## 4. Database changes

`001_align_schema_with_code.sql` converts these columns INTEGER→BOOLEAN **only if currently integer** (0→FALSE, other→TRUE): `users.email_verified`, `newsletter_subscribers.active`, `categories.active`, `collections.active`, `products.active/featured/best_seller/new_arrival`, `orders.email_sent`, `coupons.active`, `customer_addresses.is_default`; and adds an identity to `products.id` (sequence set to MAX(id)+1). Idempotent, single transaction, no deletes. **Run on a Neon branch first; back up before production.**

## 5. Environment variables (descriptions only)

| Variable | Purpose |
|---|---|
| `DATABASE_URL` | Neon connection string (use the pooled host). |
| `JWT_SECRET` | ≥32 chars. App now refuses to start on Netlify without it. |
| `APP_ENCRYPTION_KEY` | ≥32 chars. **Must equal the key the stored settings were encrypted with.** |
| `PUBLIC_BASE_URL` | Public site origin for links, robots.txt, sitemap. |
| `BLOB_READ_WRITE_TOKEN` | Vercel Blob read/write token for image uploads. |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD`, `EMAIL_FROM` | Approved fallback when DB settings are absent/unreadable (Gmail: smtp.gmail.com, 465 or 587, App Password). |
| `NODE_ENV` | Optional; hosted runtimes are now treated as production regardless. |

No new application variables were introduced. `DIAG_CANDIDATE_KEYS` is read only by `scripts/diagnose-production.js`.

## 6. Recovering the encryption key (do this before saving any credentials)

1. `DATABASE_URL=… APP_ENCRYPTION_KEY=<netlify value> DIAG_CANDIDATE_KEYS="<old key from local .env>" node scripts/diagnose-production.js`
2. The script is read-only. For each setting it prints OK / UNREADABLE / "DECRYPTS with candidate #n". Keys and values are never printed.
3. Set Netlify's `APP_ENCRYPTION_KEY` to the matching key, redeploy, re-run. Do **not** generate a new key.
4. If no key matches, the old values are unrecoverable by design (AES-GCM). Re-enter credentials in the admin panel; the 409 confirmation prompt will appear.

## 7. Security notes

Resolved: auth regex defects, fail-open JWT secret, missing headers, ineffective/absent rate limits, silent re-encryption, password >72 bytes accepted (bcrypt truncation), SMTP/ settings error text no longer references local `.env`.
Existing strengths kept: parameterised SQL, bcrypt cost 12, upload MIME + magic-byte checks, 4 MB limit, Blob URL allow-listing, token-hash storage, idempotent checkout.
Remaining (not fixed): no CSP header (inline/CDN scripts need review); CDN scripts (unpkg, jsdelivr) lack SRI hashes; JWT in `localStorage` is exposed to any XSS; login timing differs for unknown emails; rate limiter is per-instance memory; `scripts/migrate-sqlite-to-neon.js` uses `rejectUnauthorized:false` (one-off script — remove or fix); uploaded Blob files are not deleted when products are removed; `npm audit` not run.

## 8. Unused / cleanup candidates (not removed)

`scripts/migrate-sqlite-to-neon.js` and its `db:migrate:sqlite` script (one-time SQLite import, needs `node:sqlite`); `docs/` is excluded from deploys by `.netlifyignore`. Existing `docs/TEST_REPORT.md` and `FEATURE_AUDIT.md` claim passing tests that were not reproducible here. Confirm before deleting anything.

## 9. Remaining manual production tests

Register → verification email arrives; login/logout/refresh; admin login; `/api/admin/settings` returns 200 and no `undecryptableSettings`; SMTP test email; create product with image upload (Blob); checkout (COD and Safepay sandbox + webhook); password reset; `/products/<slug>`, `/category/<slug>`, `/robots.txt`, `/sitemap.xml`; a 404 page.

## 10. Deployment instructions

1. Back up Neon (branch/snapshot). Apply `schema.sql` + migration via `npm run db:setup` against a **branch** first, then production.
2. Run the diagnostic (§6). Fix `APP_ENCRYPTION_KEY` if needed.
3. In Netlify → Site configuration → Environment variables, set all variables in §5.
4. Push to GitHub (ensure `.env` is not committed; `.gitignore` already excludes it). Netlify build: publish `frontend`, functions `netlify/functions` (already in `netlify.toml`).
5. Clear cache and deploy; run the §9 checks. If the function fails to start, check the log for the `JWT_SECRET` or `DATABASE_URL` message.
