const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');

(async () => {
  const html = fs.readFileSync(path.join(__dirname, '../pos.html'), 'utf8');
  const markup = html.match(/<button id="posNotificationBell"[\s\S]*?<\/button>/)[0] +
    html.match(/<dialog id="posNotificationDialog"[\s\S]*?<\/dialog>/)[0];
  const script = html.slice(html.indexOf('    const notificationBell ='),
    html.indexOf('    window.setInterval(() => {\n      if (!localDashboardTestMode', html.indexOf('    const notificationBell =')));
  assert.ok(script.includes('openPosNotification'));

  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  try {
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.setContent(markup);
    await page.addScriptTag({ content: `
      const state = { selectedStaffName: 'Employee', storeId: 'park-ridge' };
      const POS_STOCK_TRANSFERS_ENDPOINT = 'https://test.invalid/website';
      const POS_SALES_ORDERS_ENDPOINT = 'https://test.invalid/payments';
      const escapeHtml = value => String(value ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('"', '&quot;');
      const money = n => '$' + Number(n).toFixed(2);
      const formatDateTime = value => value;
      const invoiceNumberText = row => row.invoice_number;
      const paymentNoticeSummary = () => ({ title: 'Deposit paid', line: '$20 paid' });
      const repairTicketStoreCode = () => 'parkridge';
      const transferApiHeaders = () => ({});
      const posOrderApiHeaders = () => ({});
      const parsePosApiResponse = response => response.json();
      const showToast = message => { throw new Error(message); };
      const openInternalTool = (tool, query) => { window.trackerRoute = tool + query; };
      let staffToken = 'alice';
      let trackerDue = true;
      let bookingDue = true;
      const completedKeys = new Set();
      const readByStaff = { alice: new Set(), bob: new Set() };
      const now = '2026-11-28T10:00:00+10:00';
      window.Techm8StaffAuth = {
        getToken: () => staffToken,
        callRpc: async () => ({
          tracker: trackerDue ? { week_start: '2026-11-28', reset_id: 0 } : null,
          listings: [{ device_code: 'D-1', name: 'iPhone', blockers: ['No listing photo'], created_at: now }]
        })
      };
      const usedDeviceApiGet = async () => ({ transfers: [
        { transfer_code: 'T-1', to_store_code: 'parkridge', status: 'in_transit', device_code: 'D-2', sent_at: now },
        { transfer_code: 'T-2', to_store_code: 'toowong', status: 'in_transit', device_code: 'D-3', sent_at: now }
      ] });
      window.fetch = async (url, options) => {
        const token = options.headers['x-staff-session'];
        const data = options.body && JSON.parse(options.body);
        const response = (payload) => ({ json: async () => payload });
        if (url.pathname === '/payments') return response({ payment_links: [{
          link_code: 'PAY-1', order_id: 'ORDER-1', invoice_number: 42, customer_name: 'Rita', paid_at: now
        }] });
        if (data?.action === 'mark-read') readByStaff[token].add(data.key);
        if (data?.action === 'complete-task') completedKeys.add(data.key);
        if (data?.action === 'read-status') return response({ read_keys: [...readByStaff[token]], completed_keys: [...completedKeys] });
        if (data?.action === 'complete-booking') bookingDue = false;
        return response({
          orders: window.pickups || [],
          bookings: bookingDue ? [{ booking_code: 'B-1', device_model: 'Galaxy', customer_name: '<img src=x>',
            phone: '0400000000', issue_description: 'Broken screen', created_at: now }] : [],
          transfers: [
            { id: 1, transfer_number: 'S-1', destination_store_slug: 'park-ridge', dispatched_at: now, remaining_quantity: 8 },
            { id: 2, transfer_number: 'S-2', destination_store_slug: 'toowong', dispatched_at: now, remaining_quantity: 8 }
          ]
        });
      };
      ${script}
    ` });

    const rows = page.locator('.pos-notification-row');
    const badge = page.locator('#posNotificationBadge');
    await page.locator('#posNotificationBell').click();
    await page.waitForFunction(() => document.querySelectorAll('.pos-notification-row').length === 6);
    assert.equal(await badge.textContent(), '6');
    assert.equal(await rows.filter({ hasText: 'S-2' }).count(), 0);

    await rows.filter({ hasText: 'Website repair request' }).locator('[data-notification-open]').click();
    await page.getByText('Broken screen').waitFor();
    assert.equal(await page.locator('#posNotificationContent img').count(), 0);
    assert.equal(await badge.textContent(), '5');
    await page.getByText('Back to notifications').click();
    assert.equal(await rows.count(), 6);

    await page.evaluate(async () => { staffToken = 'bob'; resetPosNotifications(); await refreshPosNotifications(); });
    assert.equal(await badge.textContent(), '6');
    await page.locator('#posNotificationBell').click();
    await rows.filter({ hasText: 'Website repair request' }).locator('[data-notification-open]').click();
    await page.getByRole('button', { name: 'Mark handled', exact: true }).click();
    await page.waitForFunction(() => document.querySelectorAll('.pos-notification-row').length === 5);

    await rows.filter({ hasText: 'Incoming stock shipment' }).locator('[data-notification-complete]').click();
    await page.waitForFunction(() => document.querySelectorAll('.pos-notification-row').length === 4);
    await page.waitForFunction(() => !notificationSnapshot.loading);
    assert.equal(await page.evaluate(() => readByStaff.bob.has('stock-transfer:1')), false);

    await rows.filter({ hasText: 'Weekly Tracker ready' }).locator('[data-notification-open]').click();
    assert.equal(await page.evaluate(() => window.trackerRoute), 'daily-report&tracker_store=parkridge');
    await page.evaluate(async () => {
      staffToken = 'alice';
      trackerDue = false;
      await refreshPosNotifications();
    });
    assert.equal(await badge.textContent(), '3');
    assert.equal(await page.evaluate(() => notificationSnapshot.rows.some(row => row.key === 'stock-transfer:1')), false);
    await page.evaluate(async () => {
      const original = window.Techm8StaffAuth.callRpc;
      window.Techm8StaffAuth.callRpc = async (name, args) => {
        if (name === 'acknowledge_pos_device_sale') {
          window.ack = args;
          return {ok:true};
        }
        return {...await original(), cross_store_sales: window.ack ? [] : [{
          transfer_code:'DTR-1',name:'Test device',sold_by:'Sam',to_store_name:'Toowong',
          invoice_number:123, payment_status:'deposit',sent_at:now
        }]};
      };
      await refreshPosNotifications();
    });
    await page.locator('#posNotificationBell').click();
    await rows.filter({hasText:'Sold by Sam at Toowong'}).locator('[data-notification-open]').click();
    await page.getByText(/Deposit taken/).waitFor();
    assert.equal(await page.evaluate(()=>window.ack),undefined);
    await page.getByRole('button',{name:'Acknowledge',exact:true}).click();
    await page.waitForFunction(()=>window.ack && !notificationSnapshot.loading);
    assert.deepEqual(await page.evaluate(()=>window.ack),{session_token:'alice',target_store_code:'parkridge',target_transfer_code:'DTR-1'});
    assert.equal(await rows.filter({hasText:'Sold by Sam'}).count(),0);
    await page.evaluate(async () => {
      window.pickups = [{store_slug:'park-ridge', order_code:'TM8-1', customer_name:'Test', total_amount:32,
        payment_status:'unpaid', fulfillment_status:'new', created_at:now, order_items:[{product_name:'<img src=x> Case',quantity:2}]},
        {store_slug:'north-lakes',order_code:'TM8-2'}];
      await refreshPosNotifications();
    });
    assert.equal(await rows.filter({hasText:'Website order'}).count(),1);
    await page.locator('[data-notification-open="website-order:TM8-1"]').click();
    await page.getByText('Case × 2',{exact:false}).waitFor();
    assert.equal(await page.locator('#posNotificationContent img').count(),0);
    assert.equal(await page.evaluate(()=>readByStaff.alice.has('website-order:TM8-1')),true);
    assert.equal(await page.evaluate(()=>readByStaff.bob.has('website-order:TM8-1')),false);
    await page.locator('[data-notification-complete="website-order:TM8-1"]').click();
    await page.waitForFunction(()=>completedKeys.has('website-order:TM8-1') && !notificationSnapshot.loading);
    await page.evaluate(async()=>{staffToken='bob'; await refreshPosNotifications();});
    assert.equal(await page.evaluate(()=>notificationSnapshot.rows.some(row=>row.type==='website-order')),false);
    assert.deepEqual(errors, []);
    console.log('PASS: scoped notifications, personal read state, shared booking completion, and Tracker routing');
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
