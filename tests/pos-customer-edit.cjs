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
    const posted = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.route('https://**/*', route => route.abort());
    await page.route('https://abkjbhmifswfexpjkval.supabase.co/functions/v1/pos-shared-state*', route => {
      const request = route.request();
      if (request.method() === 'POST') {
        const body = JSON.parse(request.postData());
        posted.push(body);
        const phones = body.payload.extra_phones;
        if (phones.includes('0400 111 222')) {
          return route.fulfill({status: 400, contentType: 'application/json', body: JSON.stringify({
            message: 'Phone number 0400111222 already belongs to customer Other Person'
          })});
        }
        return route.fulfill({status: 200, contentType: 'application/json', body: JSON.stringify({ok: true, customer: {
          id: 'CUS-EDIT', first_name: body.payload.first_name, last_name: body.payload.last_name,
          email: body.payload.email, phone: '400000000', extra_phones: phones
        }})});
      }
      return route.fulfill({status: 200, contentType: 'application/json', body: JSON.stringify({ok: true, customers: [], orders: [], buybacks: []})});
    });
    await page.goto(`http://127.0.0.1:${server.address().port}/pos.html?dashboard-test`);
    await page.evaluate(() => {
      state.storeId = 'park-ridge';
      state.selectedStaffName = 'Tester';
      state.selectedCustomerId = 'CUS-EDIT';
      state.customers = [{id: 'CUS-EDIT', first_name: 'Smarty', last_name: '', phone: '400000000', extra_phones: []}];
      els.customerHistoryModal.classList.add('show');
    });

    await page.locator('#customerEditBtn').click();
    await page.locator('#customerEditModal.show').waitFor();
    assert.equal(await page.locator('#customerEditFirstName').inputValue(), 'Smarty');
    const mainPhone = page.locator('#customerEditPhones input[readonly]');
    assert.equal(await mainPhone.inputValue(), '400000000');
    assert.equal(await page.locator('#customerEditPhones [data-remove-phone]').count(), 0, 'main phone has no remove button');

    // Duplicate of the main number is caught before saving.
    await page.locator('#customerEditAddPhone').click();
    await page.locator('[data-extra-phone]').last().fill('400 000 000');
    await page.locator('#customerEditSave').click();
    assert.match(await page.locator('#customerEditError').innerText(), /entered twice/);
    assert.equal(posted.length, 0);

    // A number that belongs to someone else is refused by the server.
    await page.locator('[data-extra-phone]').last().fill('0400 111 222');
    await page.locator('#customerEditSave').click();
    await page.locator('#customerEditError').getByText(/already belongs to customer Other Person/).waitFor();
    assert.ok(await page.locator('#customerEditModal.show').isVisible());

    // Valid save updates the name, email and extra number.
    await page.locator('[data-extra-phone]').last().fill('0411 222 333');
    await page.locator('#customerEditLastName').fill('Jones');
    await page.locator('#customerEditEmail').fill('smarty@example.com');
    await page.locator('#customerEditSave').click();
    await page.locator('#customerEditModal').waitFor({state: 'hidden'});
    const last = posted[posted.length - 1];
    assert.equal(last.resource, 'customer');
    assert.equal(last.action, 'update-profile');
    assert.deepEqual(last.payload.extra_phones, ['0411 222 333']);
    assert.equal(last.payload.email, 'smarty@example.com');
    assert.equal(await page.locator('#customerHistoryTitle').innerText(), 'Smarty Jones');
    assert.equal(await page.locator('#customerInput').inputValue(), 'Smarty Jones');

    // Reopening shows the saved extra number, which can be removed.
    await page.locator('#customerEditBtn').click();
    assert.equal(await page.locator('[data-extra-phone]').inputValue(), '0411 222 333');
    await page.locator('[data-remove-phone]').click();
    assert.equal(await page.locator('[data-extra-phone]').count(), 0);
    assert.equal(await mainPhone.count(), 1);
    await page.screenshot({path: path.join(root, 'outputs/customer-edit.png')});

    assert.deepEqual(errors, []);
    console.log('pos-customer-edit: ok');
  } finally {
    await browser.close();
    server.close();
  }
})().catch(error => {
  console.error(error);
  process.exit(1);
});
