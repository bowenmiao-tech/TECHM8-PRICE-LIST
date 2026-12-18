const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const {chromium} = require('playwright');

(async () => {
  const root = path.resolve(__dirname, '..');
  const server = http.createServer((request, response) => {
    try {
      const pathname = new URL(request.url, 'http://localhost').pathname;
      response.setHeader('Content-Type', pathname.endsWith('.js') ? 'application/javascript' : 'text/html');
      response.end(fs.readFileSync(path.join(root, pathname)));
    } catch (_) {
      response.writeHead(404).end();
    }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const browser = await chromium.launch({channel: 'chrome', headless: true});
  try {
    const page = await browser.newPage({viewport: {width: 1440, height: 900}});
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    // Only the Vue and Element UI CDN files load; no request reaches the real backend.
    await page.route('https://**/*', route => /^https:\/\/(unpkg\.com|cdn\.jsdelivr\.net)\//.test(route.request().url()) ? route.continue() : route.abort());
    const uploads = [];
    await page.route('**/storage/v1/object/inventory-transfer-receipts/**', route => {
      uploads.push(new URL(route.request().url()).pathname);
      return route.fulfill({status: 200, contentType: 'application/json', body: '{}'});
    });
    await page.route('**/staff-auth.js*', route => {
      if (!route.request().frame().url().includes('daily-report.html')) return route.continue();
      return route.fulfill({contentType: 'application/javascript', body: `
        const backend = window.parent.receiving || (window.receiving = {calls: [], names: ['Bowen', 'Sam'], transfers: {}});
        window.Techm8StaffAuth = {
          init: () => Promise.resolve(), getToken: () => 'test', getProfile: () => ({staff_name: 'Bowen', default_store_code: 'toowong'}),
          callRpc: async (name, args) => {
            backend.calls.push([name, JSON.parse(JSON.stringify(args))]);
            const store = args.target_store_code;
            if (name === 'get_daily_report_setup') return {
              stores: [{store_code: 'toowong', store_name: 'Toowong'}, {store_code: 'fairfield', store_name: 'Fairfield'}],
              staff: backend.names.map(display_name => ({display_name})), lcd_items: []};
            if (name === 'list_pending_inventory_transfers') {
              if (backend.fail) throw new Error('Offline');
              return {transfers: backend.transfers[store] || []};
            }
            if (name === 'confirm_inventory_transfer_received') {
              backend.transfers[store] = backend.transfers[store].filter(row => row.id !== args.target_transfer_id);
              return {ok: true};
            }
            if (name === 'get_lcd_inventory_count_form') return {week_start: '2026-12-12', current_week_submission: null,
              items: [{inventory_item_id: 1, model_name: 'iPhone 14', variant_name: 'Black', category_key: 'iphone', current_qty: 3}]};
            if (name === 'submit_lcd_inventory_count') return {ok: true, discrepancy_count: 0};
            throw new Error('Unexpected RPC ' + name);
          }
        };`});
    });
    const base = `http://127.0.0.1:${server.address().port}`;
    await page.goto(`${base}/pos.html?dashboard-test`);
    await page.waitForFunction(() => document.body.dataset.dashboardTestReady === 'true');
    await page.evaluate(() => {
      const transfer = (id, code, qty) => ({id, transfer_code: code, from_store_name: 'Brassall', created_at: '2026-12-18T00:00:00Z',
        lines: [{id, model_name: 'iPhone 14', variant_name: 'Black', quantity: qty}]});
      window.makeTransfer = transfer;
      window.receiving = {calls: [], names: ['Bowen', 'Sam'], transfers: {toowong: [transfer(1, 'TR-TW-1', 4)], fairfield: [transfer(2, 'TR-FF-1', 2)]}};
    });
    const shot = async name => process.env.SHOTS && page.screenshot({path: path.join(process.env.SHOTS, name)});
    const frame = page.frameLocator('#internalToolFrame');
    const app = fn => page.evaluate(`(() => { const app = els.internalToolFrame.contentDocument.querySelector('#app').__vue__; return (${fn})(app); })()`);
    const until = fn => page.waitForFunction(`(() => { const app = els.internalToolFrame.contentDocument?.querySelector('#app')?.__vue__; return app && (${fn})(app); })()`);
    const calls = name => page.evaluate(name => receiving.calls.filter(call => call[0] === name).map(call => call[1]), name);
    const photo = {name: 'box.png', mimeType: 'image/png', buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')};

    // Opening the page shows this store's transfers at once, with no store picker and no old report.
    await page.click('#dailyReportToolBtn');
    await frame.getByText('TR-TW-1').waitFor();
    await until(app => app.selectedStaffName === 'Bowen');
    assert.equal(await page.locator('#internalToolTitle').innerText(), 'Receive Stock');
    assert.equal(await frame.locator('.receive-store').innerText(), 'Toowong');
    assert.equal(await frame.locator('.el-select').count(), 1, 'only the name can be chosen');
    assert.equal(await frame.getByText(/Start Report|Submit Daily Report|TR-FF-1/).count(), 0);
    const confirm = frame.locator('.transfer-confirm-button');
    assert.ok(await confirm.isDisabled(), 'a photo is required');

    // A new transfer appears when the list refreshes, and an attached photo survives.
    await frame.locator('input[type=file]').setInputFiles(photo);
    await page.evaluate(() => { receiving.transfers.toowong.push(makeTransfer(3, 'TR-TW-2', 1)); });
    await page.click('#productNavBtn');
    await page.click('#dailyReportToolBtn');
    await frame.getByText('TR-TW-2').waitFor();
    assert.equal(await frame.locator('.transfer-photo-picker.is-set').count(), 1);
    await shot('recv-1.png');

    // A failed background refresh keeps the visible list.
    await page.evaluate(() => { receiving.fail = true; });
    await app(app => app.loadPendingTransfers({silent: true}));
    assert.equal(await frame.locator('.line-card').count(), 2);
    await page.evaluate(() => { receiving.fail = false; });

    // Another name can be picked, and refreshing does not undo it.
    await frame.locator('.el-select').click();
    await frame.locator('.el-select-dropdown__item', {hasText: 'Sam'}).click();
    await app(app => { app.syncWithPos(); });
    assert.equal(await app(app => app.selectedStaffName), 'Sam');

    // Receiving adds stock for the till's store under the chosen name.
    await confirm.first().click();
    await frame.getByRole('button', {name: 'Yes, received'}).click();
    await until(app => app.pendingTransfers.length === 1 && !app.transferConfirmingId);
    const [received] = await calls('confirm_inventory_transfer_received');
    assert.equal(received.target_transfer_id, 1);
    assert.equal(received.target_store_code, 'toowong');
    assert.equal(received.staff_name, 'Sam');
    assert.equal(uploads.length, 1);
    assert.match(uploads[0], /\/toowong\/TR-TW-1\//);

    // Switching the till's store switches the page, even if a receipt was about to be confirmed.
    await frame.locator('input[type=file]').setInputFiles(photo);
    await confirm.click();
    await frame.getByRole('button', {name: 'Yes, received'}).waitFor();
    await page.evaluate(() => { state.allowedStoreIds = ['toowong', 'fairfield']; setCurrentStore('fairfield', false, {skipShift: true}); });
    await frame.getByText('TR-FF-1').waitFor();
    await frame.getByRole('button', {name: 'Yes, received'}).click();
    await frame.getByText('The store or staff member changed').waitFor();
    assert.equal((await calls('confirm_inventory_transfer_received')).length, 1);
    assert.equal(await frame.getByText('TR-TW-2').count(), 0);

    // A different person on the till becomes the default name.
    await page.evaluate(() => { state.selectedStaffName = 'Sam'; openInternalTool('daily-report'); });
    await until(app => app.posStaffName === 'Sam' && app.selectedStaffName === 'Sam');

    // The stock count is still one click away and returns here.
    await frame.getByRole('button', {name: 'Screen & Battery Count'}).click();
    await frame.getByText('Weekly Screen & Battery Inventory Count').waitFor();
    await shot('recv-2.png');
    await frame.getByRole('button', {name: 'Submit Weekly Count'}).click();
    await frame.getByText('Weekly screen and battery count submitted').waitFor();
    const [{payload}] = await calls('submit_lcd_inventory_count');
    assert.deepEqual([payload.store_code, payload.staff_name, payload.lines.length], ['fairfield', 'Sam', 1]);
    await frame.getByRole('button', {name: 'OK', exact: true}).click();
    await frame.getByRole('button', {name: 'Back to receiving'}).click();
    await frame.getByText('TR-FF-1').waitFor();

    // The weekly Tracker notification link still opens the count directly.
    await page.evaluate(() => openInternalTool('daily-report', '&tracker_store=fairfield'));
    await frame.getByText('Weekly Screen & Battery Inventory Count').waitFor();

    // Opened on its own, outside POS, the page still needs a store and starts with the account's own.
    await page.goto(`${base}/daily-report.html`);
    await page.locator('.empty-note').waitFor();
    assert.equal(await page.evaluate(() => document.querySelector('#app').__vue__.selectedStoreCode), 'toowong');
    assert.equal(await page.locator('.el-select').count(), 2);
    await page.setViewportSize({width: 390, height: 800});
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'no sideways scrolling on a phone');
    assert.deepEqual(errors, []);
    console.log('Receive Stock inside POS passed');
  } finally {
    await browser.close();
    server.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
