const selected=({page})=>page.evaluate(()=>{
  state.customers=[{id:'CUS-TEST',name:'Alex Demo',phone:'0400000000',email:'alex@example.invalid'}];
  state.selectedCustomerId='CUS-TEST';
  els.customerInput.value='Alex Demo';
  state.repairQuotes=state.dashboardQuote.rows;
});
module.exports={
  opening:{revision:3,query:'dashboard-test&shift-test=fresh',run:async({step,type})=>{
    await step('Verify the store and your own name before starting.','开班前核对门店和当班人。','~#openingCashSubtitle');
    await step('Count the notes. Enter four $50 notes and two $20 notes as quantities.','按张数输入 50 元四张，20 元两张。',()=>type('[data-cash-value="50"]','4'),()=>type('[data-cash-value="20"]','2'));
    await step('Count the coins. Five $2 coins bring the opening float to $250. Recount any difference.','2 元硬币五枚，备用金合计 250 元。金额有差异先重数。',()=>type('[data-cash-value="2"]','5'),'~#openingCashTotal');
    await step('Start Shift once. Use the staff button at handover so sales go to the right person.','点一次 Start Shift，交班时用左下员工按钮换人。','#openingCashForm [type=submit]' ,'#switchUserBtn');
    await step('Check the shop and staff name. The next operator uses their own PIN and Continue. Cancel to stay signed in.','核对门店和员工。接班人用自己的 PIN 并点 Continue。演示点取消返回。','~#posStoreSearch','~#posStaffSearch','~#posStaffPin','~#posStaffModal [type=submit]','#posStaffCancel');
  }},
  quote:{setup:selected,run:async({step,pick})=>{
    await step('Open the target dashboard. Reset any previous quote.','打开目标面板，先重置上一次报价。','#targetNavBtn','[data-quote-reset]');
    await step('Choose the brand on the device.','核对机器品牌并选择。',()=>pick('[data-quote-brand]','Apple'));
    await step('Match the exact model, including Pro or Max.','确认具体型号，分清 Pro 和 Max。',()=>pick('[data-quote-model]','iPhone 15 Pro'));
    await step('Select Screen Replacement and review the price and estimated time together.','选换屏，和客户一起确认价格和预计时间。',()=>pick('[data-quote-issue]',{label:'Screen Replacement'}));
    await step('After approval, use Next: Create Repair Job to bring this quote into intake.','客户同意后点 Next: Create Repair Job 带入报价。','[data-quote-continue]');
  }},
  inbox:{revision:3,setup:({page})=>page.evaluate(()=>{loadTodayProgress=async()=>state.todayProgress}),run:async({step,type})=>{
    await step('Tap the eye to check the monthly target and daily amount needed. Hide these figures from customers.','点眼睛核对月目标及剩余每日目标，注意避免向客户展示业绩。','#targetNavBtn','[data-target-visibility]','~.target-score-number');
    await step('Use the review button only for a real review. Check the customer name before saving. Cancel this example.','收到真实评价后再登记，保存前核对客户名字。本次示范取消。','[data-target-visibility]','[data-google-review-add]',()=>type('#googleReviewCustomer','Alex'),'~#googleReviewForm [type=submit]','#googleReviewClose');
    await step('Open the bell and select the booking. Check the device, issue and contact details.','点铃铛打开预约，查看型号、问题及联系方式。','#posNotificationBell','[data-notification-open]');
    await step('Contact the customer first. Mark handled only once the team has dealt with the booking.','先联系客户，团队处理好预约后再点 Mark handled。','~[data-notification-complete]');
  }},
  dispatch:{query:'transfer-test&transfer-role=source',setup:({page})=>page.evaluate(()=>{
    loadTransferContext=async()=>{
      state.prTransferReserves=Object.fromEntries(state.products.map(p=>[p.id,8]));
      return state.transferStores;
    };
  }),run:async({step,type,pick})=>{
    await step('Open New Transfer. Verify the source and choose the receiving store.','新建调拨，核对发货门店，选择收货门店。','#newTransferBtn',()=>pick('#transferDestinationStore','fairfield'));
    await step('Enter package details. Scan the barcode or search the exact SKU.','填包裹说明，扫条码或输入完整 SKU。',()=>type('#transferDispatchNote','Box 1 of 1'),()=>type('#transferProductSearch','CASE-IP15-CLR'));
    await step('Choose the matching model. Enter the number physically packed.','核对型号，填写实际装箱数量。','[data-transfer-add-product]',()=>type('[data-transfer-quantity]','2'));
    await step('Check both stores and quantities before dispatch. Stock arrives in the destination inventory after receipt.','发出前再核对两店和件数，收货确认后才计入目的店。本例停在发货前。','~#dispatchTransferSubmit');
  }},
  receive:{query:'transfer-test',run:async({step,type})=>{
    await step('Open the transfer. Five were sent, two already received. Count only the three outstanding.','打开调拨单，发五件、已收两件，只清点剩下三件。','[data-transfer-id]','[data-transfer-receive]');
    await step('Attach a clear photo of the delivery before saving.','保存前用相机或相册附上清晰收货照片。','~label:has(#transferPhotoInput)');
    await step('Good starts at the full quantity. Change it to two if only two arrived. Record damaged and missing items separately.','Good 默认全部收到。本次只到两件就改成 2，损坏和遗失分栏填。',()=>type('[data-transfer-receive-good]','2'),'~[data-transfer-receive-damaged]','~[data-transfer-receive-missing]');
    await step('Another item is coming tomorrow. Save a partial receipt to keep it open.','还有一件明天送到，选分批收货，保留未收数量。','~[data-transfer-save-partial]');
    await step('Complete only after reconciling every unit. Uncounted units go back to the source.','核清全部数量再完成，未清点部分会退回来源店。','~[data-transfer-complete-receipt]');
  }},
  ...require('./repairs.cjs')(selected),
  ...require('./orders.cjs')(selected),
  ...require('./end-shift.cjs')
};
