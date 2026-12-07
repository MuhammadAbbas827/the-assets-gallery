# Browser tests (local, mocked)

Everything here runs against `mock-server.js`: a static server for `frontend/` plus a **stateful mock API**
(accounts, carts with stock limits, checkout, orders, admin CRUD). No database, Blob, SMTP or Safepay is contacted.
Passing these tests proves the **frontend** behaves correctly against the documented API contract. It does **not**
prove the real Express/Postgres backend does; that needs the live tests listed in the project report.

```bash
node tests/visual/mock-server.js &                 # serves http://localhost:4173
python3 tests/visual/responsive_audit.py           # 19 pages x 9 widths: horizontal overflow, console/CSP errors
python3 tests/visual/interaction_tests.py          # auth gating, admin shell, search, 404, reduced motion
python3 tests/visual/flow_tests.py                 # registration, login, profile, password, addresses, cart, checkout, Safepay (mocked), admin forms, mobile nav
```
Requires Python Playwright with Chromium (`pip install playwright && playwright install chromium`).
