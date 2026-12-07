"""Responsive + console-error audit against the local mock server (tests/visual/mock-server.js).
Usage: node tests/visual/mock-server.js &  then  python3 tests/visual/responsive_audit.py
No live service is contacted; /api/* is served from local fixtures."""
import json, sys, urllib.request
from playwright.sync_api import sync_playwright
BASE = 'http://localhost:4173'
VIOLATION_HOOK = "document.addEventListener('securitypolicyviolation', e => console.error('CSP VIOLATION ' + e.violatedDirective + ' ' + e.blockedURI + ' ' + (e.sourceFile||'')))"
PAGES = ['/', '/catalog.html', '/products/bmw-m3-e46-3d-wall-art', '/category/framed-automotive-art', '/collections.html', '/cart.html', '/checkout.html',
         '/account.html', '/admin.html', '/wishlist.html', '/contact.html', '/information.html', '/password-reset.html', '/verify-email.html', '/not-found.html']
WIDTHS = [320, 360, 375, 390, 414, 430, 768, 1024, 1280, 1440, 1920]
JS = """() => { document.documentElement.style.setProperty('overflow-x', 'visible', 'important'); document.body.style.setProperty('overflow-x', 'visible', 'important'); /* the stylesheet sets body{overflow-x:hidden}; measure WITHOUT it so it cannot hide real overflow */ const vw = document.documentElement.clientWidth; const out = [];
 document.querySelectorAll('body *').forEach(el => { const r = el.getBoundingClientRect(); const cs = getComputedStyle(el);
   if (r.width > 0 && cs.position !== 'fixed' && (r.right > vw + 1 || r.left < -1)) {
     let p = el.parentElement, clipped = false; while (p && p !== document.body) { const o = getComputedStyle(p); if (/(auto|scroll|hidden|clip)/.test(o.overflowX)) { clipped = true; break; } p = p.parentElement; }
     if (!clipped) out.push(el.tagName.toLowerCase() + (el.id ? '#' + el.id : '') + (el.className && typeof el.className === 'string' ? '.' + el.className.trim().split(/\\s+/)[0] : '')); } });
 return { scrollW: document.documentElement.scrollWidth, vw, offenders: [...new Set(out)].slice(0, 6) }; }"""

STATEFUL = ['/cart.html', '/checkout.html', '/account.html', '/products/nissan-gtr-r35-3d-wall-art']
def post(path, body):
    req = urllib.request.Request(BASE + path, data=json.dumps(body).encode(), headers={'Content-Type': 'application/json'}, method='POST'); return json.load(urllib.request.urlopen(req))
def stateful_pass(b, results, errors):
    """Pages with real content: filled bag, signed-in account with an address and an order, long text."""
    post('/__mock/reset', {})
    for w in WIDTHS:
        ctx = b.new_context(viewport={'width': w, 'height': 900}); ctx.add_init_script(VIOLATION_HOOK); pg = ctx.new_page()
        cur = {'page': None}
        pg.on('console', lambda m: errors.setdefault('stateful ' + str(cur['page']), set()).add(m.text[:140]) if m.type == 'error' and 'Failed to load resource' not in m.text else None)
        pg.on('pageerror', lambda e: errors.setdefault('stateful ' + str(cur['page']), set()).add('PAGEERROR ' + str(e)[:140]))
        pg.goto(BASE + '/not-found.html')
        pg.evaluate("localStorage.setItem('tag-auth-token','mock-customer'); localStorage.setItem('tag-cart-id','audit-cart-' + Math.random().toString(36).slice(2))")
        pg.evaluate("""async () => { const h = { 'Content-Type': 'application/json', 'x-cart-id': localStorage.getItem('tag-cart-id') };
          await fetch('/api/cart', { method: 'POST', headers: h, body: JSON.stringify({ id: 2, quantity: 2 }) });
          await fetch('/api/cart', { method: 'POST', headers: h, body: JSON.stringify({ id: 7, quantity: 1 }) });
          await fetch('/api/account/addresses', { method: 'POST', headers: { ...h, Authorization: 'Bearer mock-customer' }, body: JSON.stringify({ label: 'Home with a deliberately long label', name: 'A Very Long Recipient Name Muhammad Abdullah Rahman', phone: '03001234567', address: 'House 123, Street 45, Block 6, Gulshan-e-Iqbal, Near The Very Long Landmark Name', city: 'Karachi', postalCode: '75300', country: 'Pakistan', isDefault: true }) }); }""")
        for path in STATEFUL:
            cur['page'] = path
            pg.goto(BASE + path, wait_until='networkidle'); pg.wait_for_timeout(300)
            if path == '/account.html': pg.wait_for_timeout(300)
            r = pg.evaluate(JS)
            if r['scrollW'] > r['vw'] + 1: results.append((w, 'stateful ' + path, r['scrollW'], r['offenders']))
        ctx.close()

def main():
    results = []; errors = {}
    with sync_playwright() as p:
        b = p.chromium.launch()
        for w in WIDTHS:
            ctx = b.new_context(viewport={'width': w, 'height': 900}); ctx.add_init_script(VIOLATION_HOOK); pg = ctx.new_page()
            cur = {'page': None}
            pg.on('console', lambda m: errors.setdefault(cur['page'], set()).add(m.text[:140]) if m.type == 'error' and 'Failed to load resource' not in m.text else None)
            pg.on('pageerror', lambda e: errors.setdefault(cur['page'], set()).add('PAGEERROR ' + str(e)[:140]))
            for path in PAGES:
                cur['page'] = path
                if path == '/admin.html':
                    pg.goto(BASE + '/not-found.html'); pg.evaluate("localStorage.setItem('tag-auth-token','mock-admin')")
                pg.goto(BASE + path, wait_until='networkidle'); pg.wait_for_timeout(250)
                r = pg.evaluate(JS)
                if r['scrollW'] > r['vw'] + 1:  # offenders (off-canvas drawer, honeypot) are informational only
                    results.append((w, path, r['scrollW'], r['offenders']))
                if path == '/admin.html':
                    # Interaction check: open every admin section and make sure none overflows the viewport.
                    for i in range(pg.locator('.admin-tabs button').count()):
                        pg.locator('.admin-tabs button').nth(i).click(); pg.wait_for_timeout(200)
                        rr = pg.evaluate(JS)
                        if rr['scrollW'] > rr['vw'] + 1:
                            results.append((w, '/admin.html tab #%d' % i, rr['scrollW'], rr['offenders']))
                    pg.evaluate("localStorage.removeItem('tag-auth-token')")
            ctx.close()
        stateful_pass(b, results, errors)
        b.close()
    print('OVERFLOW FINDINGS:', len(results))
    for r in results: print('  ', r)
    print('CONSOLE/PAGE ERRORS:')
    for k, v in errors.items(): print('  ', k, sorted(v))
    return 1 if results or errors else 0
sys.exit(main())
