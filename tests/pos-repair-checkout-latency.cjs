const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { chromium } = require('playwright');

// A repair checkout must not reload the whole Repair Board, and must complete
// the paid jobs in one request before the finish-card choice and receipt.
(async () => {
  const root = path.resolve(__dirname, '..');
  const server = http.createServer((request, response) => {
    try {
      const pathname = new URL(request.url, 'http://localhost').pathname;
      response.setHeader('Content-Type', pathname.endsWith('.js') ? 'application/javascript' : 'text/html');
      response.end(fs.readFileSync(path.join(root, pathname)));
    } catch { response.writeHead(404).end(); }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const ticket = {
      id: 'RPR-FAST', title: 'iPhone 13', issue: 'Screen', baseJobName: 'Screen', basePrice: 0, price: '$0.00',
      store_id: 'toowong', status: 'repairing', active: true, canClose: true,
      customerName: 'Test Customer', customerPhone: '0400000000',
      baseInvoiced: true, invoiceNumber: 4100, paymentStatus: 'paid',
      invoiceHistory: [{ invoiceNumber: 4100, paymentStatus: 'paid', balanceDue: 0, total: 0, amountPaid: 0 }],
      jobs: [{ id: 'RJB-FAST', jobCode: 'RJB-FAST', name: 'Battery', price: 120, inspectionCredit: 0,
        status: 'approved', approvalMethod: 'phone', note: '', invoiced: false }],
      intake: {}, activity: []
    };
    const repairRequests = [];
    const saleRequests = [];
    await page.route('https://**/*', async route => {
      const url = route.request().url();
      const method = route.request().method();
      if (url.includes('/pos-repair-tickets') && method === 'POST') {
        const body = route.request().postDataJSON();
        repairRequests.push(body);
        const jobs = [{ ...ticket.jobs[0], invoiced: true,
          status: body.action === 'complete-paid-jobs' ? 'completed' : 'completed' }];
        return route.fulfill({ json: { ok: true, ticket: { ...ticket, jobs,
          active: body.action !== 'finalize', status: body.next_status || ticket.status } } });
      }
      if (url.includes('/pos-sales-orders') && method === 'POST') {
        const body = route.request().postDataJSON();
        saleRequests.push(body);
        return route.fulfill({ json: {
          ok: true,
          order: { ...body, invoice_number: 4101, payment_status: 'paid', balance_due: 0, amount_paid: body.total },
          inventory_sync_pending: false,
          inventory_sync_background: saleRequests.length === 1 ? true : undefined
        } });
      }
      return route.abort();
    });
    await page.clock.install();
    await page.goto(`http://127.0.0.1:${server.address().port}/pos.html?dashboard-test`);
    await page.evaluate(record => {
      window.Techm8StaffAuth.getToken = () => 'test';
      state.storeId = 'toowong';
      state.selectedStaffName = 'Test Staff';
      state.openingConfirmed = true;
      resolveCheckoutShift = async () => ({ id: 'SHIFT-TEST', status: 'open', date: brisbaneDateIso() });
      window.__boardReloads = 0;
      loadRepairTickets = async () => { window.__boardReloads += 1; };
      loadTodayProgress = async () => {};
      state.repairTickets = [normalizeRepairTicket(record)];
      addRepairTicketToCart('RPR-FAST', 'RJB-FAST');
      window.__checkout = checkout([{ method: 'Card', amount: cartTotal() }]);
    }, ticket);

    await page.waitForFunction(() => document.querySelector('#finishCardModal').classList.contains('show'));
    assert.deepEqual(repairRequests.map(body => body.action), ['complete-paid-jobs'],
      'Paid jobs are completed in a single request before the finish-card choice');
    assert.deepEqual(repairRequests[0].job_codes, ['RJB-FAST']);
    await page.locator('#finishCardKeep').click();
    await page.waitForFunction(() => document.querySelector('#receiptCompleteModal').getAttribute('aria-hidden') === 'false');
    assert.equal(await page.evaluate(() => window.__checkout), true);
    assert.deepEqual(repairRequests.map(body => body.action), ['complete-paid-jobs', 'finalize']);
    assert.equal(await page.evaluate(() => window.__boardReloads), 0, 'Checkout must not reload the whole Repair Board');
    assert.equal(await page.evaluate(() => readLocalArray(POS_ORDERS_KEY).find(order => order.id === state.lastCompletedOrder.id).inventory_sync_unconfirmed), true);

    // The background stock sync is confirmed quietly after the receipt.
    assert.equal(saleRequests.length, 1);
    await page.clock.runFor(11000);
    await page.waitForFunction(() => !readLocalArray(POS_ORDERS_KEY).find(order => order.id === state.lastCompletedOrder.id).inventory_sync_unconfirmed);
    assert.equal(saleRequests.length, 2);
    assert.equal(saleRequests[1].id, saleRequests[0].id, 'The confirmation re-posts the same sale');
    assert.deepEqual(errors, []);
    console.log('PASS: repair checkout completes paid jobs in one request, skips the board reload, and confirms the background stock sync.');
  } finally {
    await browser.close();
    await new Promise(resolve => server.close(resolve));
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
