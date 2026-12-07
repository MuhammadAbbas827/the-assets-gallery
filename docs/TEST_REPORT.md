# Test report

Updated 2026-12-04. This report follows the 50 functional checks in the supplied acceptance checklist.

**Status meanings:** PASS/FIXED are backed by the checks described below; BLOCKED requires an external service or credential; MISSING means the feature is not implemented; INCOMPLETE means the feature is partial or the listed end-to-end coverage has not been completed.

## Environment and safeguards

- Started the Express app against a new disposable SQLite database on a test-only port.
- Used synthetic administrator/customer identities only.
- Explicitly blanked SMTP environment variables before the server started. No email was sent.
- Did not make a payment, contact a live payment provider, use the configured application database, inspect `.env` values, or access real customer data.
- No project test runner is configured; validation used Node syntax checks, isolated API calls, and the integrated browser.

## Acceptance checklist

| # | Check | Status | Evidence / limitation |
|---:|---|---|---|
| 1 | Homepage loads | PASS | Opened the live local homepage in the browser; dynamic products and category rendered. |
| 2 | Navigation works | PASS | Verified account/profile navigation and login redirect; prior browser check confirmed active navigation underline. |
| 3 | Categories display | PASS | Homepage rendered the database category and product count. |
| 4 | Category filtering works | PASS | Previously exercised category filtering against the isolated catalog API. |
| 5 | Collections display | PASS | Database-backed collection routes and homepage behavior were previously validated. |
| 6 | Product listings work | PASS | Catalog and homepage product cards rendered in browser checks. |
| 7 | Product details work | PASS | Product detail routes and actions were previously browser-tested. |
| 8 | Product search works | PASS | Search/filter API behavior was previously exercised against the disposable catalog. |
| 9 | Product sorting works | PASS | Catalog sort options were previously exercised against the disposable API. |
| 10 | Product filtering works | PASS | Price, category, collection, and latest-request handling were previously checked. |
| 11 | Add to cart works | PASS | Quick-add and isolated guest cart API were previously tested. |
| 12 | Quantity updates work | PASS | Updated quantity through the isolated cart API and verified the stored cart contents. |
| 13 | Remove from cart works | PASS | Removed the item through the isolated cart API and verified the cart became empty. |
| 14 | Wishlist works | PASS | Verified add/toggle removal, move-to-cart, wishlist removal after a successful move, and that stock conflicts preserve the wishlist item. |
| 15 | Registration works | PASS | Created isolated customer accounts through the API; SMTP remained disabled and its status was reported. |
| 16 | Login works | PASS | API login and browser login succeeded; browser redirected to the home page with the profile menu. |
| 17 | Logout works | PASS | Browser sign-out cleared the local auth token and restored the sign-in link. |
| 18 | Email verification works | INCOMPLETE | Hashed one-time verification tokens, expiry, resend, and confirmation flow were exercised in isolated API tests. Actual email delivery requires SMTP and was not tested. |
| 19 | Password reset works | INCOMPLETE | Generic reset responses, one-time token handling, expiry, and session invalidation were exercised in isolated API tests. Actual email delivery requires SMTP and was not tested. |
| 20 | Checkout validation works | PASS | Missing country was rejected with HTTP 400; valid customer/order details were accepted. |
| 21 | Cash on Delivery order works | PASS | Created a COD order in the disposable database. |
| 22 | Online payment sandbox works | BLOCKED | No Safepay transaction was attempted; merchant credentials and provider setup are required. |
| 23 | Order is saved in database | PASS | Authenticated order detail and customer history returned the created disposable order. |
| 24 | Inventory updates correctly | PASS | Confirmed stock decreased by one after the isolated checkout. |
| 25 | Duplicate order prevention works | PASS | Replayed the same idempotency key and received the existing order rather than creating another. |
| 26 | Customer order history works | PASS | Account page displayed the signed-in customer’s order and status; another user received no order data and a 404 for its detail. |
| 27 | Order tracking works | PASS | Admin saved a synthetic tracking number and `out_for_delivery` status; customer account displayed both. No courier API is connected. |
| 28 | Admin login works | PASS | Synthetic admin login succeeded; protected newsletter/order APIs rejected unauthenticated requests. |
| 29 | Admin dashboard shows real information | PASS | Authenticated overview and customer APIs returned records from the disposable database. |
| 30 | Admin product management works | FIXED | Prior isolated admin test covered product creation/edit, image metadata, category/collection assignment, and merchandising flags. |
| 31 | Admin category management works | FIXED | Prior isolated category CRUD and product assignment/rename checks passed. |
| 32 | Admin collection management works | FIXED | Prior isolated collection CRUD and product assignment checks passed. |
| 33 | Admin order management works | PASS | Updated an isolated order status and verified the customer account saw the change. |
| 34 | Admin customer management works | PASS | Authenticated customer listing returned synthetic account records. |
| 35 | Inventory management works | FIXED | Updated a product's stock through the admin editor with a required reason and verified the resulting before/after adjustment in the admin history. Checkout-side stock enforcement was previously tested. |
| 36 | Coupon validation works | INCOMPLETE | Admin create/edit/delete worked in the browser and isolated API test, including optional empty usage limits. Coupon redemption during orders and expiry/usage-limit edge cases still need regression coverage. |
| 37 | Review submission and moderation work | INCOMPLETE | Verified-purchaser submission, moderation routes, and approved-review display/ratings are implemented. The full lifecycle was not exercised in this test run. |
| 38 | Contact form works | PASS | Submitted an isolated contact message and verified it appeared in the authenticated admin inbox. |
| 39 | Newsletter subscription works | PASS | Verified subscription, admin listing/unsubscribe, hashed one-time public unsubscribe token, and confirmation UI. |
| 40 | Email notifications work | BLOCKED | SMTP was intentionally disabled; order/newsletter/status endpoints truthfully reported `not_configured`. Live delivery was not attempted. |
| 41 | Policy pages open | PASS | About, FAQ, privacy, shipping, returns, cancellation, and terms routes returned HTTP 200; shipping page rendered its pending-policy notice in browser. |
| 42 | Mobile layout works | INCOMPLETE | No horizontal overflow on the account and shipping pages at a 390px viewport; remaining key pages need mobile checks. |
| 43 | Tablet layout works | INCOMPLETE | Tablet-specific layout testing was not completed. |
| 44 | Desktop layout works | INCOMPLETE | Homepage, account, and information pages rendered at desktop width; this is not a full-site desktop regression. |
| 45 | Animations work | INCOMPLETE | Animation implementation exists, but timing/performance and the complete scroll sequence were not re-tested. |
| 46 | Reduced-motion behavior works | INCOMPLETE | Reduced-motion CSS/JS handling exists; no motion-emulation browser run was completed. |
| 47 | No important broken links remain | INCOMPLETE | Key routes and footer information links were checked; no full-site link crawl was run. |
| 48 | No important browser console errors remain | INCOMPLETE | A coupon-form regex error was found and fixed; the coupon UI passed a focused browser regression afterward. No full-page console pass was run. |
| 49 | No critical backend errors remain | INCOMPLETE | The exercised flows passed; malformed JSON now returns HTTP 400. A full endpoint/error-path audit remains. |
| 50 | No unauthorized admin/customer access is possible | PASS | Admin API returned 401 without auth; cross-customer order-detail access returned 404; account histories were user-scoped. |

## Additional checks

- `node --check` passed for `backend/server.js` and every first-party file in `frontend/js/`.
- Fresh database startup and migrations completed successfully; an older disposable users/orders/newsletter schema also migrated to add country, tracking, order ownership, and unsubscribe fields.
- `robots.txt` and `sitemap.xml` returned expected content, including product URLs and the configured public test origin.
- Unknown browser routes returned the custom 404 with HTTP 404; unknown API routes returned JSON 404.
- Malformed JSON returned HTTP 400 without echoing request contents.
- Browser verified the signed-in account page rendered an order card, tracking number, and country field without mobile horizontal overflow.
- Browser verified the admin could save a manual tracking number and the customer-facing account page could display it.
- Browser verified the newsletter unsubscribe confirmation UI completed successfully.
- Verified that an admin can save shipping fee and free-shipping threshold settings, the public checkout configuration reflects them, and server-calculated order totals correctly include or waive shipping in an isolated database.
- The latest isolated admin regression verified coupon list/create/update/delete endpoints, empty review/inventory lists, and browser coupon creation, edit-mode/cancel, and deletion.
- The same browser regression changed a product's stock from 8 to 9 with a reason and confirmed the inventory ledger recorded the administrator, reason, and before/after quantities.
- The coupon regression exposed two defects that were fixed: the HTML pattern was invalid under modern browser regex rules, and blank optional usage limits were being converted into invalid zero limits. The coupon form then created and deleted a coupon successfully.
- Re-ran `node --check` for `backend/server.js` and every first-party JavaScript file after the fixes; all passed.

## Not verified

No Safepay sandbox/live payment, public webhook, SMTP delivery, cross-browser suite, full accessibility/performance audit, complete mobile/tablet regression, or production deployment was performed. These require external configuration or additional test coverage; they are not reported as passing.
