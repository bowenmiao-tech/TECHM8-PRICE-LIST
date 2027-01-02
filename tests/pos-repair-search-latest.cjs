const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { chromium } = require('playwright');

// Overlapping Repair Board loads: the newest request wins, older ones are
// cancelled, and their callers still wait for the fresh rows.
(async () => {
  const root = path.resolve(__dirname, '..');
  const server = http.createServer((request, response) => {
    try {
      const pathname = new URL(request.url, 'http://localhost').pathname;
      response.setHeader('Content-Type', pathname.endsWith('.js') ? 'application/javascript' : 'text/html');
      // The dashboard test mode skips repair loading, which is what is tested here.
      let body = fs.readFileSync(path.join(root, pathname));
      if (pathname === '/pos.html') {
        body = body.toString().replace(
          "const url = new URL(POS_REPAIR_TICKETS_ENDPOINT);\n      url.searchParams.set('store_code', repairTicketStoreCode());\n      url.searchParams.set('q'",
          match => `/* repair load */ ${match}`
        ).replace(
          /(async function loadRepairTickets\(\) \{\s*loadRepairCardTerms\(\);\s*)if \(typeof localDashboardTestMode !== 'undefined' && localDashboardTestMode\)/,
          '$1if (!window.__allowRepairLoads)'
        );
      }
      response.end(body);
    } catch { response.writeHead(404).end(); }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.route('https://**/*', route => route.abort());
    await page.goto(`http://127.0.0.1:${server.address().port}/pos.html?dashboard-test`);
    await page.evaluate(() => {
      window.Techm8StaffAuth.getToken = () => 'test';
      loadRepairCardTerms = () => {};
      window.__allowRepairLoads = true;
      window.toasts = [];
      showToast = message => window.toasts.push(message);
      window.calls = [];
      window.fetch = (url, options = {}) => new Promise((resolve, reject) => {
        window.calls.push({ q: new URL(url).searchParams.get('q'), resolve, reject, signal: options.signal });
      });
      window.answer = (index, id) => window.calls[index].resolve(Response.json({
        ok: true, tickets: [{ id, title: id, issue: 'Screen', status: 'repairing', active: true }]
      }));
      window.ids = () => state.repairTickets.map(ticket => ticket.id).join();
      window.search = text => { state.repairSearch = text; return loadRepairTickets(); };
    });

    // A late answer to an older search is ignored, even if cancelling did nothing.
    await page.evaluate(() => {
      window.olderDone = false;
      window.older = search('sam').then(() => { window.olderDone = ids(); });
      window.newer = search('samsung');
      answer(0, 'OLD');
    });
    await page.waitForTimeout(50);
    assert.equal(await page.evaluate(() => calls[0].signal.aborted), true);
    assert.equal(await page.evaluate(() => olderDone), false, 'Older caller must wait for the newest rows');
    assert.equal(await page.evaluate(() => state.repairSearchLoading), true);
    await page.evaluate(() => { answer(1, 'NEW'); return Promise.all([older, newer]); });
    assert.equal(await page.evaluate(() => olderDone), 'NEW');
    assert.equal(await page.evaluate(() => state.repairSearchLoading), false);

    // A cancelled load shows no error and does not replace rows from the newest.
    await page.evaluate(async () => {
      const first = search('a');
      const second = search('');
      answer(3, 'BOARD');
      await second;
      calls[2].reject(new DOMException('Aborted', 'AbortError'));
      await first;
    });
    assert.equal(await page.evaluate(() => ids()), 'BOARD');
    assert.deepEqual(await page.evaluate(() => toasts), []);

    // A real failure still falls back with the usual message, and the next load recovers.
    await page.evaluate(() => { const load = search(''); calls[4].reject(new TypeError('offline')); return load; });
    assert.deepEqual(await page.evaluate(() => toasts), ['Repair Board using local cache. Database sync unavailable.']);
    assert.equal(await page.evaluate(() => state.repairSearchLoading), false);
    await page.evaluate(() => { const load = search(''); answer(5, 'AGAIN'); return load; });
    assert.equal(await page.evaluate(() => ids()), 'AGAIN');

    assert.deepEqual(errors, []);
    console.log('PASS: newest repair search wins; older searches are cancelled quietly and their callers get the fresh rows; failures still fall back.');
  } finally {
    await browser.close();
    await new Promise(resolve => server.close(resolve));
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
