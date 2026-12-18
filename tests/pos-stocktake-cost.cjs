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
    const page = await browser.newPage({viewport: {width: 1000, height: 800}});
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.route('https://**/*', route => route.abort());
    await page.goto(`http://127.0.0.1:${server.address().port}/pos.html?dashboard-test`);
    const open = (profile, cost) => page.evaluate(async ({profile, cost}) => {
      window.Techm8StaffAuth = {...window.Techm8StaffAuth, getProfile: () => profile};
      state.storeId = 'park-ridge';
      state.stocktakeMode = true;
      state.stocktakeAccessEnabled = true;
      state.stocktakeCategories = [{id: 1, category_name: 'Tablet Cases', subcategory_name: 'Samsung Galaxy Tab'}];
      state.products = [{id: '1', name: 'Hard Case', sku: 'T1', category: 'Tablet Cases', subcategory: 'Samsung Galaxy Tab', pos_category_id: 1, cost_price: cost, sale_price: 50, store_inventory: []}];
      await openStocktakeEditor('1', {skipAccessCheck: true});
      return {visible: els.stocktakeCostRow.getClientRects().length > 0, text: els.stocktakeCost.textContent};
    }, {profile, cost});

    assert.deepEqual(await open({staff_id: 0, staff_name: 'Bowen'}, 15), {visible: true, text: '$15.00'});
    if (process.env.SHOT) await page.screenshot({path: process.env.SHOT});
    assert.deepEqual(await open({staff_id: 6, staff_name: 'Joanna Chen'}, 0), {visible: true, text: 'Not set'});
    for (const profile of [{staff_id: 150, staff_name: 'Jessica'}, {staff_name: 'Bowen'}, {staff_id: null}, null]) {
      assert.deepEqual(await open(profile, 15), {visible: false, text: ''});
    }
    assert.deepEqual(errors, []);
    console.log('Stocktake cost visibility passed');
  } finally {
    await browser.close();
    server.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
