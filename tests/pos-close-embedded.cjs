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
    const alerts = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('dialog', dialog => { alerts.push(dialog.message()); return dialog.accept(); });
    await page.route('https://**/*', route => route.abort());
    await page.goto(`http://127.0.0.1:${server.address().port}/pos.html?dashboard-test`);
    await page.waitForFunction(() => document.body.dataset.dashboardTestReady === 'true');
    await page.evaluate(() => {
      window.calls = [];
      window.staffModals = 0;
      window.open = () => null;
      syncCurrentShiftWithDatabase = async () => ({id: 'SHIFT-1', openingConfirmedAt: '2026-12-18T00:00:00Z'});
      loadPosStaffSetup = async () => {};
      openStaffModal = () => { window.staffModals += 1; };
      window.Techm8Takings = {render: () => '', print: () => true};
      window.Techm8StaffAuth = {...window.Techm8StaffAuth, getToken: () => 't', callRpc: async (name, {payload}) => {
        window.calls.push(payload.action);
        if (payload.action === 'submit') {
          window.submitted = payload;
          await new Promise((resolve, reject) => { window.finishSubmit = resolve; window.failSubmit = () => reject(new Error('Network down')); });
          return {ok: true, report_code: 'DR-1'};
        }
        if (window.holdPrepare) await new Promise(resolve => { window.finishPrepare = resolve; });
        return {ok: true, date: '2026-12-18', staff: state.selectedStaffName, store: 'TechM8 Park Ridge', opening: 250,
          system: {cash: 0, card: 0}, slip: {}, version: 'v1', repairs: [], sales: [], buybacks: [], existing: null,
          staff_names: [state.selectedStaffName], prior_expense: 0, inventory: [
            {id:11,model:'iPhone 11',variant:'Screen',qty:3},
            {id:12,model:'iPhone 11',variant:'Battery',qty:2},
            {id:13,model:'iPhone 12 Pro',variant:'Back glass',qty:1}
          ], draft: null};
      }};
    });
    const shot = async name => process.env.SHOTS && page.screenshot({path: path.join(process.env.SHOTS, name)});
    const open = () => page.evaluate(() => openDailyClose());
    const frame = page.frameLocator('.close-shift-host iframe');
    const isOpen = () => page.evaluate(() => Boolean(window.techm8Close) && document.querySelectorAll('.close-shift-host').length === 1);
    const gone = () => page.evaluate(() => !window.techm8Close && !document.querySelector('.close-shift-host'));

    // Opens inside the POS, with the rail still visible and the button highlighted.
    await page.click('#productNavBtn');
    await open();
    await frame.locator('h1', {hasText: 'Daily report'}).waitFor();
    const box = await page.locator('.close-shift-host iframe').boundingBox();
    const rail = await page.locator('.rail').boundingBox();
    assert.ok(box.x >= rail.x + rail.width && box.y > 60, 'close page must sit right of the rail and under the toolbar');
    assert.equal(await page.locator('#internalToolTitle').innerText(), 'Close Shift');
    assert.ok(await page.locator('#endShiftBtn.active').count());
    assert.equal(await page.locator('#dailyReportToolBtn.active').count(), 0);
    assert.equal(await frame.locator('body > header').isVisible(), false);
    assert.equal(await page.locator('dialog[open]').count(), 0);
    await shot('close-1.png');

    // Leaving keeps the draft; reopening fetches fresh figures.
    await frame.locator('[data-add=parts]').click();
    const model=frame.locator('[data-picker=Model]');
    const part=frame.locator('[data-name=parts] select').first();
    await model.fill('11');
    await frame.getByRole('option',{name:'iPhone 11',exact:true}).click();
    assert.equal(await part.locator('option').count(),3);
    await part.selectOption({index:2});
    await model.fill('12pro');
    await model.press('Enter');
    assert.equal(await part.inputValue(),'');
    assert.match(await part.innerText(),/Back glass/);
    assert.doesNotMatch(await part.innerText(),/Battery/);
    await part.selectOption({index:1});
    await frame.locator('[data-name=parts] select').last().selectOption('Sold');
    await frame.locator('[data-picker=Start]').click();
    await frame.locator('[data-option="09:00"]').click();
    await frame.locator('[data-picker=End]').fill('1730');
    await frame.locator('[data-picker=End]').press('Tab');
    await page.click('#repairNavBtn');
    assert.ok(await gone());
    assert.equal(await page.evaluate(() => state.activeView), 'repair');
    assert.equal(await page.locator('#endShiftBtn.active').count(), 0);
    await open();
    await frame.locator('h1').waitFor();
    assert.equal(await frame.locator('[data-name=times] input[data-picker]').nth(0).inputValue(), '09:00');
    assert.equal(await page.evaluate(() => calls.filter(c => c === 'prepare').length), 2);
    await page.click('#internalToolBackBtn');
    assert.ok(await gone());
    assert.equal(await page.evaluate(() => state.activeView), 'repair');

    // Switching to another staff tool also ends it and shows that tool.
    await open();
    await page.evaluate(() => openInternalTool('staff-documents'));
    assert.ok(await gone());
    assert.equal(await page.locator('#internalToolTitle').innerText(), 'Staff Documents');

    // Leaving while figures load must not bring the page back.
    await page.evaluate(() => { window.holdPrepare = true; openDailyClose(); });
    await page.waitForFunction(() => window.finishPrepare);
    await page.click('#productNavBtn');
    await page.evaluate(async () => { window.holdPrepare = false; window.finishPrepare(); await new Promise(r => setTimeout(r)); });
    assert.ok(await gone());
    assert.equal(await page.evaluate(() => state.activeView), 'products');

    // Refresh reloads the figures and keeps the draft.
    await open();
    await frame.locator('h1').waitFor();
    await page.click('#internalToolRefreshBtn');
    await page.waitForFunction(() => window.techm8Close);
    await frame.locator('h1').waitFor();
    assert.equal(await frame.locator('[data-name=times] input[data-picker]').nth(1).inputValue(), '17:30');

    // Count, submit. Navigation is locked until the server answers.
    await frame.locator('footer .primary').click();
    await frame.locator('h1', {hasText: 'Close shift'}).waitFor();
    await shot('close-2.png');
    await frame.locator('[data-value="5000"]').fill('5');
    await frame.locator('footer .primary').click();
    await page.waitForFunction(() => window.failSubmit);
    const locked = () => page.evaluate(() => {
      setActiveView('products');
      openInternalTool('daily-report');
      return document.querySelector('.rail').inert && els.internalToolBackBtn.disabled && els.internalToolRefreshBtn.disabled
        && state.activeView === 'internal-tool' && state.activeInternalTool === 'close-shift' && Boolean(window.techm8Close);
    });
    assert.ok(await locked());
    await page.evaluate(() => { window.failSubmit(); window.failSubmit = null; });
    await page.waitForFunction(() => !document.querySelector('.rail').inert);
    assert.ok(alerts.includes('Network down'));
    assert.ok(await isOpen());

    await frame.locator('footer .primary').click();
    await page.waitForFunction(() => window.failSubmit);
    assert.ok(await locked());
    await page.evaluate(() => window.finishSubmit());
    await frame.locator('h1', {hasText: 'Shift closed'}).waitFor();
    assert.equal(await page.evaluate(() => submitted.report.lcd_lines[0].inventory_item_id),13);
    assert.equal(await page.evaluate(() => submitted.report.timesheet_lines[0].end_time),17.5);
    assert.equal(await page.evaluate(() => submitted.cash_counts['50']), 5);
    assert.equal(await page.locator('#internalToolRefreshBtn').isVisible(), false);
    assert.equal(await page.evaluate(() => staffModals), 0);
    await shot('close-3.png');

    // Done returns to the POS and asks who is working next.
    await frame.locator('[data-done]').click();
    await page.waitForFunction(() => staffModals === 1);
    assert.ok(await gone());
    assert.equal(await page.evaluate(() => document.querySelector('.rail').inert || els.internalToolRefreshBtn.hidden), false);
    assert.deepEqual(errors, []);
    console.log('Close shift inside POS passed');
  } finally {
    await browser.close();
    server.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
