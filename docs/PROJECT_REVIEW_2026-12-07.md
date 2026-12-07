# Project review and fixes — 7 December 2026

This review was performed against the supplied `The-Assets-Gallery-final-local.zip` archive. No live Neon database, SMTP account, Safepay merchant account, production deployment, or real customer records were accessed.

## Fixes applied

1. **COD checkout SQL:** replaced the invalid `ORDER BY ci.id` reference with `ORDER BY ci.product_id`. The `cart_items` table has a composite primary key `(cart_id, product_id)` and no `id` column. The Safepay checkout query already used `ci.product_id`.
2. **Regression coverage:** added tests that assert the `cart_items` schema has the expected composite key and that both checkout flows order by the real column. This prevents the reported PostgreSQL error from returning unnoticed.
3. **Node compatibility:** widened the package engine range from `24.x` to `>=24 <27`, allowing both Node 24 and the user's Node 26 runtime without the avoidable `EBADENGINE` warning. The lockfile root metadata was updated to match. `.nvmrc` remains `24` as the stable default.
4. **Database read indexes:** added idempotent, non-destructive indexes for category filtering, collection lookups, order-item retrieval/popularity, order/admin lists, contact inbox ordering, inventory history, and reverse cart/wishlist product cleanup. These are included in the fresh schema and in migration `003_query_performance_indexes.sql` for existing databases.
5. **Migration regression coverage:** added checks that migration 003 is idempotent, contains no destructive statements, and matches the indexes in the fresh-install schema.

## Verification performed

- `npm test`: **78 tests passed, 0 failed** (26 standard + 52 asynchronous).
- `npm run check:hygiene`: passed; no broken local asset references or unused dependencies were reported.
- `node --check` on backend, scripts, tests, and frontend JavaScript: passed.
- Static search: no remaining `ci.id` references in backend, frontend, scripts, or tests.

## Verification not completed

- Real PostgreSQL/Neon integration and transaction testing: not run because no database credentials were supplied or accessed.
- Live SMTP delivery, Safepay sandbox/webhook, production deployment, and object-storage operations: not run because those require the owner's external accounts and configuration.
- Browser-based responsive/accessibility/interaction suites: not completed in this environment. Playwright was present, but Chromium navigation to the local mock server was blocked by the execution environment. Existing visual tests remain in `tests/visual/` for local execution.
- No claim is made that every possible browser/device issue or production integration issue has been eliminated.

## Applying the update to an existing Neon database

Back up the database first. Then apply `backend/database/migrations/003_query_performance_indexes.sql` in the Neon SQL Editor, or run `npm run db:setup` from the project root with the correct `DATABASE_URL` configured. The migration only creates indexes; it does not delete or rewrite application data.
