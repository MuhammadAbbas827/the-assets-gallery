"""Accessibility audit (local, mocked API). Dependency-free: no axe-core download needed.
Checks per page: document language/title/main landmark/h1, image alt, form-control and button/link names, duplicate ids,
focusable elements hidden from assistive tech (aria-hidden / inert), visible focus indicator, WCAG AA text contrast
(where the background is a plain colour), tap-target size on mobile, and keyboard reachability of closed overlays.
Run: node tests/visual/mock-server.js &  then  python3 tests/visual/a11y_audit.py"""
import json, sys, urllib.request
from playwright.sync_api import sync_playwright
BASE = 'http://localhost:4173'
PAGES = ['/', '/catalog.html', '/products/bmw-m3-e46-3d-wall-art', '/category/framed-automotive-art', '/collections.html', '/cart.html', '/checkout.html',
         '/account.html', '/wishlist.html', '/contact.html', '/information.html', '/password-reset.html', '/verify-email.html', '/not-found.html']
JS = r"""() => {
  const out = []; const q = (s) => [...document.querySelectorAll(s)];
  const visible = el => { const r = el.getBoundingClientRect(), cs = getComputedStyle(el); return r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && cs.display !== 'none'; };
  const name = el => (el.getAttribute('aria-label') || el.getAttribute('aria-labelledby') && el.getAttribute('aria-labelledby').split(' ').map(i => document.getElementById(i)?.textContent || '').join(' ') || el.textContent || el.getAttribute('title') || el.getAttribute('alt') || '').trim();
  if (!document.documentElement.lang) out.push('html has no lang');
  if (!document.title.trim()) out.push('page has no title');
  if (!document.querySelector('main')) out.push('no <main> landmark');
  if (q('h1').filter(visible).length !== 1) out.push('expected exactly one visible h1, found ' + q('h1').filter(visible).length);
  q('img').forEach(i => { if (!i.hasAttribute('alt')) out.push('img without alt: ' + (i.getAttribute('src') || '').slice(-40)); });
  q('input:not([type=hidden]):not([type=submit]):not([type=button]), select, textarea').filter(visible).forEach(el => {
    const labelled = el.labels?.length || el.getAttribute('aria-label') || el.getAttribute('aria-labelledby') || el.getAttribute('title');
    if (!labelled) out.push('form control without label: ' + el.tagName.toLowerCase() + '[name=' + (el.name || '') + ']'); });
  q('button, a[href], [role=button]').filter(visible).forEach(el => { if (!name(el) && !el.querySelector('img[alt]:not([alt=""])')) out.push('unnamed ' + el.tagName.toLowerCase() + ': ' + el.outerHTML.slice(0, 70)); });
  const ids = {}; q('[id]').forEach(e => ids[e.id] = (ids[e.id] || 0) + 1); Object.entries(ids).filter(([, n]) => n > 1).forEach(([id]) => out.push('duplicate id: ' + id));
  // focusable inside aria-hidden or inert region
  q('a[href], button, input, select, textarea, [tabindex]').forEach(el => { if (el.tabIndex < 0) return;
    const hid = el.closest('[aria-hidden="true"]'); if (hid && !hid.inert && !hid.hidden && getComputedStyle(hid).display !== 'none') out.push('focusable inside aria-hidden region: ' + el.outerHTML.slice(0, 60)); });
  // contrast
  const lum = c => { const [r, g, b] = c.map(v => { v /= 255; return v <= .03928 ? v / 12.92 : Math.pow((v + .055) / 1.055, 2.4); }); return .2126 * r + .7152 * g + .0722 * b; };
  const parse = s => { const m = s.match(/rgba?\(([^)]+)\)/); if (!m) return null; const p = m[1].split(',').map(Number); return { c: p.slice(0, 3), a: p.length > 3 ? p[3] : 1 }; };
  const bgOf = el => { for (let e = el; e; e = e.parentElement) { const cs = getComputedStyle(e); if (cs.backgroundImage !== 'none') return null; const b = parse(cs.backgroundColor); if (b && b.a >= .95) return b.c; if (b && b.a > 0) return null; if (['fixed', 'absolute', 'sticky'].includes(cs.position) && (!b || b.a === 0)) return null; /* overlays text on unknown content: skip, do not guess */ } return [255, 255, 255]; };
  const seen = new Set();
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) { const n = walker.currentNode; if (!n.textContent.trim()) continue; const el = n.parentElement; if (!el || seen.has(el) || !visible(el)) continue; seen.add(el);
    if (el.closest('[aria-hidden="true"], [inert], [hidden]')) continue;
    const cs = getComputedStyle(el), fg = parse(cs.color), bg = bgOf(el); if (!fg || !bg || fg.a < .95) continue;
    if (parseFloat(cs.opacity) < 1) continue;
    const L1 = lum(fg.c), L2 = lum(bg), ratio = (Math.max(L1, L2) + .05) / (Math.min(L1, L2) + .05);
    const size = parseFloat(cs.fontSize), bold = parseInt(cs.fontWeight) >= 700, large = size >= 24 || (size >= 18.66 && bold);
    if (ratio < (large ? 3 : 4.5)) out.push('low contrast ' + ratio.toFixed(2) + ':1 (' + (large ? 'large' : 'normal') + ') "' + n.textContent.trim().slice(0, 28) + '" in <' + el.tagName.toLowerCase() + (el.className && typeof el.className === 'string' ? '.' + el.className.split(' ')[0] : '') + '>'); }
  return [...new Set(out)];
}"""
def post(path, body):
    req = urllib.request.Request(BASE + path, data=json.dumps(body).encode(), headers={'Content-Type': 'application/json'}, method='POST'); return json.load(urllib.request.urlopen(req))
def main():
    post('/__mock/reset', {}); bad = 0
    with sync_playwright() as p:
        b = p.chromium.launch()
        for width in (390, 1280):
            pg = b.new_context(viewport={'width': width, 'height': 900}).new_page()
            for path in PAGES:
                pg.goto(BASE + path, wait_until='networkidle'); pg.wait_for_timeout(500)
                issues = pg.evaluate(JS)
                if width == 390:   # tap targets (WCAG 2.5.8 minimum 24px, we require 32px for primary controls)
                    small = pg.evaluate("() => [...document.querySelectorAll('button, a[href], input:not([type=hidden]), select')].filter(e => { const r = e.getBoundingClientRect(), cs = getComputedStyle(e); return r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && !e.closest('[inert],[aria-hidden=true],[hidden]') && !(e.tagName === 'A' && e.closest('p, li, dd, .footer-links, footer') ) && !(e.tagName === 'INPUT' && ['radio','checkbox'].includes(e.type) && e.closest('label')) && (r.height < 32 && r.width < 32); }).map(e => e.outerHTML.slice(0, 60))")
                    issues += ['tap target under 32px: ' + s for s in small[:3]]
                print(('FAIL ' if issues else 'PASS ') + f'{path} @ {width}px' + ('' if not issues else '\n    - ' + '\n    - '.join(issues[:8]))); bad += bool(issues)
            # keyboard: closed overlays must be unreachable; first Tab goes to the skip link
            pg.goto(BASE + '/', wait_until='networkidle'); pg.keyboard.press('Tab')
            first = pg.evaluate("document.activeElement?.className || ''")
            ok = 'skip-link' in first; print(('PASS ' if ok else 'FAIL ') + f'first Tab stop is the skip link @ {width}px'); bad += not ok
            reach = pg.evaluate("() => { const m = document.querySelector('.mobile-menu'); return m ? [...m.querySelectorAll('a,button')].filter(e => e.tabIndex >= 0 && !m.inert).length : 0; }")
            ok = reach == 0; print(('PASS ' if ok else 'FAIL ') + f'closed mobile menu has no keyboard-reachable controls @ {width}px'); bad += not ok
            # visible focus indicator on first few interactive elements
            ind = pg.evaluate("() => { const out = []; for (const el of [...document.querySelectorAll('a[href], button')].filter(e => e.offsetWidth && !e.closest('[inert],[aria-hidden=true]')).slice(0, 8)) { el.focus({ focusVisible: true }); const cs = getComputedStyle(el); const has = cs.outlineStyle !== 'none' && parseFloat(cs.outlineWidth) > 0 || cs.boxShadow !== 'none'; if (!has) out.push(el.outerHTML.slice(0, 60)); } return out; }")
            ok = not ind; print(('PASS ' if ok else 'FAIL ') + f'focused controls show a visible focus indicator @ {width}px' + ('' if ok else ' ' + str(ind[:2]))); bad += not ok
        b.close()
    print('\n%d page/check groups with issues' % bad); return 1 if bad else 0
sys.exit(main())
