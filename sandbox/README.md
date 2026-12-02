# Local DEMO sandbox

Open `demo.html`, or select DEMO in the real POS with the admin account.
The sandbox uses fictional customers, three test products, and a test repair.
Data persists only in this browser under `techm8_demo_sandbox_v1`. Reset DEMO
clears only that key. Clearing browser storage also removes the test data.
No new Supabase project or other paid resource is required.

## Isolation boundary

- The POS runs in an opaque-origin `srcdoc` iframe. `allow-same-origin`, popups,
  top navigation and downloads are absent from its sandbox permissions.
- The frame cannot access the real site's local/session storage, cookies,
  login tokens, service workers or IndexedDB. Its storage API is an in-memory
  implementation persisted through a narrowly scoped parent message handler.
- The parent accepts save messages only from its own iframe with origin `null`
  and writes only the one DEMO storage key. It never reads real POS keys.
- CSP blocks all connections, external scripts, images, frames, workers, object
  resources and form actions. All assets/scripts are bundled into the page.
- `fetch` is a local simulator with no native-network fallback. Unsupported
  operations return a clear error. XHR, WebSocket, beacon, workers, external
  links and window.open are blocked too.
- No production config/auth scripts or production credentials are loaded.
- The legacy cloud DEMO rows are disabled by the two retirement migrations.

The local adapter supports customer editing/search, basic repair/memo changes,
stocktakes, product loading, shifts, ordinary cash/card-labelled test sales and
invoice retrieval. Cash/card labels only record simulated payments. Real email,
SMS, payment links, uploads, device transfers, website publishing and printing
are blocked; other unimplemented cloud operations fail closed. This is a UI
sandbox, not a replacement for backend integration tests. The direct URL has no
real data and is not a private vault for customer information.

## Rebuild and verify

After changing the real POS or its bundled modules, run:

```
node scripts/build-demo-sandbox.mjs
node tests/demo-sandbox.cjs
```

Commit `demo.html` with its sources. The test edits a customer and repair,
changes inventory, records a test sale through checkout, reloads and resets,
and checks that production storage sentinels stay unchanged and no external
requests leave the sandbox. It also checks the opaque-origin parent boundary.

Deploy `demo.html` and the small `pos.html` redirect hooks before applying
`20261202154748_retire_cloud_demo_store.sql` to the staff project and
`20261202154838_retire_cloud_demo_product_store.sql` to the product project.
Real shops and their historical data are not changed by those migrations.
