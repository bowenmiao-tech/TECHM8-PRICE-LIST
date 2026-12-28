const cable='.product-card[data-add="900002"]',plus='[data-dir="1"]',cash='[data-payment-method="Cash"]',card='[data-payment-method="Card"]';
const demo=run=>({mode:'demo',run});
const searchCable=k=>k.type('#searchInput','Cable');
const customer=async k=>{await k.type('#customerInput','0400000000');await k.click('[data-customer-id="CUS-DEMO-1"]')};
const receipt=async k=>{
  await k.$('#receiptCompleteModal.show').waitFor();
  await k.focus('#receiptCompleteTotal');
};
module.exports={
  sale:demo(async k=>{
    const {step}=k;
    await step('Search by product name, SKU or barcode. Try Cable.','在商品页按名称、SKU 或条码查找，示例输入 Cable。',()=>searchCable(k));
    await step('Check the model and price, then add the $15 USB-C cable.','核对商品和价格，点 15 元的 USB-C 线加入购物车。',cable);
    await step('Use plus to sell two. Confirm the total is $30.','点加号改为两件，核实合计 30 元。',plus,'~#payBtn');
    await step('Confirm the buyer and tap Checkout.','核实客户后点 Checkout。','#payBtn');
    await step('Choose Card. In store, wait for terminal approval before tapping Full Payment once.','选择 Card。实际操作要等终端批准，再按一次 Full Payment。',card,'#paymentFullBtn');
    await step('Check the paid amount. Print or email the receipt. If sync is pending, check the original order before retrying.','核对实收，可打印或发邮件。看到同步待处理时先查原单，避免重复收款。',()=>receipt(k),'~#printThermalReceiptBtn','~#emailThermalReceiptBtn');
  }),
  split:demo(async k=>{
    const {step,type}=k;
    await step('Add two cables and check out the $30 cart.','加入两条线，核对总额 30 元再结账。',()=>searchCable(k),cable,plus,'#payBtn');
    await step('Choose Cash. If given $50, check the $20 change before confirming.','选现金。收到 50 元时先核对找零 20 元，此处先不确认。',cash,()=>type('#paymentAmountInput','50'),'~#paymentChangePreview');
    await step('For a split payment, enter only the $10 actually received in cash. Confirm Amount.','混合收款时改为实际收到的 10 元现金，点 Confirm Amount。',()=>type('#paymentAmountInput','10'),'#paymentConfirmBtn');
    await step('The remaining $20 goes on Card. Confirm only after approval.','剩余 20 元选 Card，刷卡成功后再点 Full Payment。',card,'~#paymentRemainingLarge','#paymentFullBtn');
    await step('Check the $30 paid total. Use the original invoice to verify both payment entries.','在完成页核实合计 30 元。两笔付款明细可查原发票。',()=>receipt(k));
  }),
  hold:demo(async k=>{
    const {step,type}=k;
    await step('Use Special Products only for an agreed item outside the catalogue.','目录中没有的商品才用 Special Products。','#specialProductBtn',()=>type('#specialProductName','Blue adapter'),()=>type('#specialProductPrice','20'),'#specialProductForm [type=submit]');
    await step('Add a note and save it on the item.','点 Add note 补充规格并保存。','[data-open-cart-note]',()=>type('#itemNoteInput','USB-C, blue'),'#itemNoteForm [type=submit]');
    await step('Hold pauses the cart without taking a payment.','点 Hold 挂单，此时没有收款。','#holdBtn');
    await step('Enter a recognisable name and confirm Hold Order.','填写容易辨认的名字再确认挂单。',()=>type('#holdNameInput','Alex - adapter'),'#holdNameForm [type=submit]');
    await step('Finish any other cart before Resume. Select the saved name and recheck the total.','先处理其他购物车，再点 Resume，选择原单并核对金额。','#resumeBtn','[data-resume-hold]','~#payBtn');
  }),
  customer:demo(async k=>{
    const {step,type}=k;
    await step('Search for an existing customer by phone before creating a record.','先用电话查找客户，避免重复建档。',()=>type('#customerInput','0491570006'));
    await step('When no match is found, tap the person-plus icon.','确认没有匹配记录后，点右上角人像加号。','#customerAddBtn');
    await step('Confirm the name, phone and email before Save Customer.','录入并核实姓名、电话和邮箱，再点 Save Customer。',()=>type('#customerFirstName','Alex'),()=>type('#customerPhone','0491570006'),()=>type('#customerEmail','alex@example.invalid'),'#customerForm [type=submit]');
    await step('Use the person icon to check purchase history.','点人像查看客户购买记录。','#customerHistoryBtn');
    await step('Edit the email or use Add phone to keep the original number. Save the changes.','点 Edit 可更改邮箱，Add phone 能保留原号码。核对后保存。','#customerEditBtn','#customerEditAddPhone',()=>type('[data-extra-phone]','0491570007'),'#customerEditSave');
  }),
  deposit:{revision:3,...demo(async k=>{
    const {step,type}=k;
    await step('Select the customer, add a $35 charger and choose Checkout.','选客户，加入 35 元充电器，再结账。',()=>customer(k),()=>type('#searchInput','Charger'),'[data-add="900003"]','#payBtn');
    await step('Confirm the $10 cash received, then use Finish as Deposit to leave $25 owing.','确认现金 10 元，再点 Finish as Deposit 保留 25 元欠款。',cash,()=>type('#paymentAmountInput','10'),'#paymentConfirmBtn','#paymentDepositBtn');
    await step('Check the deposit and balance. DEMO shows Pending. In store, verify sync and keep the original invoice number.','核对订金及余额。练习页显示 Pending，营业时请确认同步成功并保留原发票号。',()=>receipt(k));
    await step('When the customer returns, find that invoice in Invoices and use its cash-and-coin button.','客人回来时在 Invoices 找到原单，点对应的现金硬币图标。','#receiptCompleteCloseBtn','#ordersNavBtn','[data-balance-invoice]');
    await step('Check the original invoice and $25 owing in the cart. Take only $25 after the customer pays.','核对购物车中的原单和 25 元余额，确认到账后只收尾款。','~#payBtn','#payBtn',card,'~#paymentRemainingLarge','~#paymentFullBtn');
  })},
  link:demo(async k=>{
    const {step,type}=k;
    await step('Select a customer with a verified phone and email. Add the item and check out.','选已核实电话及邮箱的客户，加入商品并结账。',()=>customer(k),()=>searchCable(k),cable,'#payBtn');
    await step('Select Online Payment. Verify the recipient on the screen.','点 Online Payment，核对收款链接的接收人。','[data-payment-method="Online Payment"]','~#paymentLinkEmail');
    await step('Type $5 to request a deposit. Check how much will remain owing.','输入 5 元订金，核对其余应付金额。',()=>type('#paymentAmountInput','5'),'~#paymentLinkSplit');
    await step('Check the Send link amount. This recording stops before sending.','核实 Send link 的金额。本次实录停在发送前。','~#paymentConfirmBtn');
    await step('A sent link still needs payment. Verify Paid and the balance on the saved invoice before release.','发链接不等于到账。实际发出后必须回原单核对已收与欠款再交货。','~#paymentRemainingLarge');
  }),
  stocktake:demo(async k=>{
    const {step,type}=k;
    await step('If enabled for your role, open Stocktake and check the mode notice.','有权限时点 Stocktake，核对盘点模式提示。','#stocktakeModeBtn','~#stocktakeModeNotice');
    await step('Search for the exact product. Check the store and both categories.','搜索商品，核实库存门店及两级分类。',()=>searchCable(k),cable,'~#stocktakeStoreName');
    await step('Enter the total counted on the shelf. If you counted twelve, enter 12 and Save & Sync.','填实点总数。实际有 12 件就输入 12，点 Save & Sync。',()=>type('#stocktakeQuantity','12'),'#stocktakeSave');
    await step('Exit Stocktake before starting the next sale. Arrange POS is a separate mode.','销售前退出盘点。Arrange POS 是单独的商品排序模式。','#stocktakeModeBtn','~#arrangementModeBtn');
  })
};
