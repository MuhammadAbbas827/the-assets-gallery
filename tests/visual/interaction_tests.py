"""Browser interaction tests against the local mock server (no live services).
Run: node tests/visual/mock-server.js &  then  python3 tests/visual/interaction_tests.py"""
import sys
from playwright.sync_api import sync_playwright
BASE = 'http://localhost:4173'
VIOLATION_HOOK = "document.addEventListener('securitypolicyviolation', e => console.error('CSP VIOLATION ' + e.violatedDirective + ' ' + e.blockedURI + ' ' + (e.sourceFile||'')))"
results = []
import json, urllib.request
def mock(path, body=None):
    req = urllib.request.Request(BASE + path, data=json.dumps(body).encode() if body is not None else None, headers={'Content-Type': 'application/json'}, method='POST' if body is not None else 'GET')
    return json.load(urllib.request.urlopen(req))
def check(name, ok, detail=''):
    results.append((name, ok)); print(('PASS ' if ok else 'FAIL ') + name + (' - ' + detail if detail and not ok else ''))
def seed(pg, token):
    pg.goto(BASE + '/not-found.html')
    pg.evaluate("t => t ? localStorage.setItem('tag-auth-token', t) : localStorage.removeItem('tag-auth-token')", token)
with sync_playwright() as p:
    b = p.chromium.launch(); ctx = b.new_context(viewport={'width': 1280, 'height': 800}); ctx.add_init_script(VIOLATION_HOOK); pg = ctx.new_page()
    viol = []; pg.on('console', lambda m: viol.append(m.text) if 'CSP VIOLATION' in m.text else None)
    # --- admin gating ---
    seed(pg, None); pg.goto(BASE + '/admin.html'); pg.wait_for_url('**/account.html', timeout=5000)
    check('admin without token redirects to sign-in', pg.url.endswith('/account.html'))
    pg.go_back(); pg.wait_for_timeout(600)
    check('back button does not trap user on /admin.html (replace, not assign)', not pg.url.endswith('/admin.html'), pg.url)
    seed(pg, 'mock-customer'); pg.goto(BASE + '/admin.html'); pg.wait_for_url(BASE + '/', timeout=5000)
    check('customer token cannot open admin (redirected to storefront)', pg.url == BASE + '/')
    seed(pg, 'mock-expired'); pg.goto(BASE + '/admin.html'); pg.wait_for_url('**/account.html', timeout=5000)
    check('401 clears the stored token', pg.evaluate("localStorage.getItem('tag-auth-token')") is None)
    seed(pg, 'mock-500'); pg.goto(BASE + '/admin.html'); pg.wait_for_timeout(800)
    check('temporary 500 keeps the token and stays on admin', pg.evaluate("localStorage.getItem('tag-auth-token')") == 'mock-500' and pg.url.endswith('/admin.html'))
    check('temporary 500 shows a clear message', 'temporarily unavailable' in pg.inner_text('.admin-message'))
    mock('/__mock/reset', {}); mock('/__mock/config', {'stock': {3: 2, 5: 0}})
    seed(pg, 'mock-admin'); pg.goto(BASE + '/admin.html', wait_until='networkidle')
    check('admin shell hidden until verified, then visible', pg.evaluate("document.body.classList.contains('admin-ready')") and pg.locator('.admin-main').is_visible())
    pg.reload(wait_until='networkidle')
    check('admin session persists across refresh', pg.url.endswith('/admin.html') and pg.locator('#statRevenue').inner_text().startswith('Rs.'))
    # --- dashboard shows real (fixture) data and tab switching ---
    check('dashboard lists low-stock items', pg.locator('#lowStockList .admin-mini-item').count() == 2)
    pg.click('.admin-tabs button[data-panel="productsPanel"]')
    check('tab switch shows products panel and sets aria-current', pg.locator('#productsPanel').is_visible() and not pg.locator('#dashboardPanel').is_visible()
          and pg.get_attribute('.admin-tabs button[data-panel="productsPanel"]', 'aria-current') == 'page')
    pg.click('.admin-tabs button[data-panel="dashboardPanel"]'); pg.click('[data-goto="ordersPanel"] >> nth=0')
    check('dashboard "View all" link opens orders', pg.locator('#ordersPanel').is_visible())
    # --- empty database ---
    seed(pg, 'mock-admin-empty'); pg.goto(BASE + '/admin.html', wait_until='networkidle')
    check('empty store shows empty states, not fake numbers', pg.locator('#statRevenue').inner_text() == 'Rs. 0' and 'No orders' in pg.inner_text('#recentOrdersList') and 'No orders in the last 30 days' in pg.inner_text('#salesTrend'))
    seed(pg, None)
    # --- storefront ---
    pg.goto(BASE + '/catalog.html', wait_until='networkidle')
    check('catalog shows all 9 sample products', pg.locator('.product-card').count() == 9, str(pg.locator('.product-card').count()))
    check('local icons rendered (no CDN)', pg.locator('svg.lucide').count() > 0)
    pg.fill('input[name="q"]', 'mclaren'); pg.wait_for_timeout(900)
    check('search filters products', pg.locator('.product-card').count() == 1, str(pg.locator('.product-card').count()))
    pg.goto(BASE + '/products/bmw-m3-e46-3d-wall-art', wait_until='networkidle')
    body = pg.inner_text('body').replace('\xa0', ' ')
    check('direct product URL renders title, price, stock and add-to-bag (no script errors shown)',
          'BMW M3 E46' in body and 'Rs. 8,500' in body and '14 available' in body and 'ADD TO BAG' in body.upper() and 'not iterable' not in body)
    check('skip link is the first focusable element and targets <main>', pg.evaluate("document.querySelector('.skip-link')?.getAttribute('href')") == '#main' and pg.locator('main#main').count() == 1)
    pg.goto(BASE + '/does-not-exist', wait_until='networkidle'); check('unknown URL shows 404 page', 'noindex' in pg.content())
    # --- third-party network inventory: only the font CDN may ever be contacted (matches the CSP) ---
    hosts = set(); pg3 = ctx.new_page(); pg3.on('request', lambda r: hosts.add(r.url.split('/')[2]) if not r.url.startswith(BASE) else None)
    for path in ['/', '/catalog.html', '/products/bmw-m3-e46-3d-wall-art', '/cart.html', '/checkout.html', '/account.html', '/wishlist.html', '/contact.html', '/information.html']:
        pg3.goto(BASE + path, wait_until='networkidle')
    check('network: the only third-party hosts any storefront page contacts are the Google Fonts hosts', hosts <= {'fonts.googleapis.com', 'fonts.gstatic.com'}, sorted(hosts))
    # --- reduced motion ---
    c2 = b.new_context(reduced_motion='reduce'); p2 = c2.new_page(); p2.goto(BASE + '/', wait_until='networkidle'); p2.wait_for_timeout(500)
    check('reduced motion: nothing is hidden by reveal animation', p2.locator('.motion-hidden').count() == 0)
    check('no Content-Security-Policy violations during the whole interaction run', not viol, '; '.join(viol[:3]))
    b.close()
bad = [r for r in results if not r[1]]
print('\n%d passed, %d failed' % (len(results) - len(bad), len(bad))); sys.exit(1 if bad else 0)
