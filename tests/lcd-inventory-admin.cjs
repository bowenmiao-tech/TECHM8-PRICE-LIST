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
    const page = await browser.newPage({viewport: {width: 1440, height: 1000}});
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const calls = [];
    const fail = {};
    let nextId = 100;
    const items = ['toowong', 'fairfield'].flatMap((store, s) => ['iPhone 14', 'iPhone 9', 'Pixel 7'].map((model, m) => ({
      id: s * 10 + m + 1, store_id: s + 1, store_code: store, store_name: store, model_name: model, variant_name: 'Black',
      category_key: m === 2 ? 'pixel' : 'iphone', current_qty: 3, active: true, updated_at: '2027-01-01T00:00:00Z'})));
    // Only the Vue and Element UI CDN files load; no request reaches the real backend.
    await page.route('https://**/*', route => {
      const url = route.request().url();
      if (/^https:\/\/(unpkg\.com|cdn\.jsdelivr\.net)\//.test(url)) return route.continue();
      if (!url.includes('/rest/v1/rpc/')) return route.abort();
      const name = url.split('/').pop();
      const args = route.request().postDataJSON();
      calls.push([name, args]);
      if (fail[name] && fail[name].length) return route.fulfill({status: 500, json: {message: fail[name].shift()}});
      const result = {ok: true};
      if (name === 'get_lcd_inventory') result.items = items;
      if (name === 'get_lcd_inventory_count_submissions') result.submissions = [];
      if (name === 'get_inventory_transfers') result.transfers = [];
      if (name === 'upsert_lcd_inventory_item') {
        const row = args.row_payload;
        result.item = {...row, id: row.id || nextId++, store_name: row.store_code, updated_at: '2027-01-02T00:00:00Z'};
      }
      return route.fulfill({json: result});
    });
    const count = name => calls.filter(call => call[0] === name).length;
    await page.addInitScript(() => {
      localStorage.setItem('techm8_admin_session_token', 'test');
      sessionStorage.setItem('techm8_admin_session_token', 'test');
    });

    // A busy database is retried quietly; the rows still arrive and no warning stays.
    const timeout = 'canceling statement due to statement timeout';
    fail.get_lcd_inventory = [timeout, timeout];
    await page.goto(`http://127.0.0.1:${server.address().port}/lcd-inventory-admin.html`);
    const stores = page.locator('.el-collapse-item');
    await stores.nth(1).waitFor({timeout: 15000});
    assert.equal(count('get_lcd_inventory'), 3);
    assert.equal(await page.getByText(timeout).count(), 0);

    // Every store and its row count show, but collapsed stores draw no rows.
    assert.equal(await stores.count(), 2);
    assert.match(await stores.nth(1).innerText(), /3 row\(s\)/);
    assert.equal(await page.locator('.el-collapse .el-table').count(), 0);

    const toowong = stores.filter({hasText: 'toowong'});
    const qty = toowong.locator('.el-table__body-wrapper .qty-cell input');
    await toowong.locator('.el-collapse-item__header').click();
    await qty.first().waitFor();
    assert.equal(await qty.count(), 3);
    assert.deepEqual(await toowong.locator('.family-title').allInnerTexts(), ['iPhone', 'Google Pixel']);
    const models = toowong.locator('.el-table__body-wrapper input[placeholder="Model name"]');
    assert.equal(await models.first().inputValue(), 'iPhone 9', 'numbers sort naturally');

    // An unsaved edit survives closing and reopening the store, and saves while closed.
    await qty.first().fill('7');
    await qty.first().press('Tab');
    await toowong.locator('.el-collapse-item__header').click();
    await qty.first().waitFor({state: 'detached'});
    await toowong.locator('.el-collapse-item__header').click();
    await qty.first().waitFor();
    assert.equal(await qty.first().inputValue(), '7');
    await toowong.locator('.el-collapse-item__header').click();
    await qty.first().waitFor({state: 'detached'});
    await page.getByRole('button', {name: 'Save Modified Rows'}).click();
    await page.waitForFunction(() => document.querySelector('.el-message'));
    const saves = calls.filter(call => call[0] === 'upsert_lcd_inventory_item');
    assert.equal(saves.length, 1, 'only the edited row is saved');
    assert.equal(saves[0][1].row_payload.model_name, 'iPhone 9');
    assert.equal(saves[0][1].row_payload.current_qty, 7);

    // Search still narrows the stores; other errors are shown at once without a retry.
    await page.getByPlaceholder('Search store, model, or variant').fill('fairfield');
    await page.waitForFunction(() => document.querySelectorAll('.el-collapse-item').length === 1);
    await page.getByPlaceholder('Search store, model, or variant').fill('');
    const before = count('get_lcd_inventory');
    fail.get_lcd_inventory = ['Invalid admin session'];
    await page.getByRole('button', {name: 'Load Inventory'}).click();
    await page.getByText('Invalid admin session').first().waitFor();
    assert.equal(count('get_lcd_inventory'), before + 1);

    // Writes are never repeated, even on a timeout.
    fail.upsert_lcd_inventory_item = [timeout];
    await toowong.locator('.el-collapse-item__header').click();
    await qty.first().waitFor();
    const savesBefore = count('upsert_lcd_inventory_item');
    await toowong.getByRole('button', {name: 'Save'}).filter({visible: true}).first().click();
    await page.waitForTimeout(1200);
    assert.equal(count('upsert_lcd_inventory_item'), savesBefore + 1);

    assert.deepEqual(errors, []);
    console.log('LCD inventory admin checks passed');
  } finally {
    await browser.close();
    server.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
