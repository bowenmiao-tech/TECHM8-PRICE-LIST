module.exports=selected=>{
  const setup=async k=>{
    await selected(k);
    await k.page.evaluate(()=>{
      state.customerSearchFixture=[{id:'CUS-TEST',first_name:'Alex',last_name:'Demo',phone:'0400000000'}];
      const o={id:'POS-TEST',store_db_code:'toowong',store_id:'toowong',invoice_number:1001,customer_name:'Alex Demo',customer_phone:'0400000000',created_at:new Date().toISOString(),
        items:[{line_id:123,line_type:'product',product_id:99,name:'USB-C Cable',qty:2,sale_price:15,unit_price:15,line_total:30,refundable_quantity:2,refundable_amount:30,warranty:{eligible:true,duration:"Demo warranty",can_claim:true,one_time:true,remaining:1,claims:[]}}],
        payments:[{payment_number:1,method:'Card',amount:30,taken_at:new Date().toISOString()}],total:30,amount_paid:30,balance_due:0,refundable_total:30,payment_status:'paid'};
      loadInvoiceHistory=async()=>{state.invoiceOrders=[o];renderInvoiceHistory()};
      invoiceOrderById=async()=>o;
      loadPerformanceReport=async()=>{
        state.performance={ok:true,totals:{received:30,net:30,order_count:1},categories:[{type:'retail',units:2,order_count:1,net:30,received:30}],payment_totals:[{method:'Card',net:30,received:30}],daily_trend:[],hourly_trend:[]};
        renderPerformanceReport();
      };
    });
  };
  const devices=async k=>{
    await selected(k);
    await k.page.evaluate(()=>{
      const store=repairTicketStoreCode();
      const device={id:'DEMO-013',device_code:'DEMO-013',brand:'Apple',model:'iPhone 13',storage:'128GB',serial_number:'TEST-SERIAL',status:'ready_for_sale',store_code:store,sale_price:349,category:'Phone',store_name:'Toowong',clean_check_status:'Clean'};
      usedDeviceApiGet=async()=>({ok:true,devices:[device],device,stores:[{store_code:store,store_name:'Toowong',ready_count:1},{store_code:'park-ridge',store_name:'Park Ridge'}],transfers:[],summary:{},checklists:{}});
    });
  };
  const find=['#ordersNavBtn','[data-refund-invoice]','[data-refund-check]'];
  return {
    invoice:{revision:3,setup,run:async({step,type})=>{
      await step('Open Invoices. Search the full invoice number or choose a date.','进入发票页，按日期或完整发票号查询。','#ordersNavBtn',()=>type('#invoiceNumberInput','1001'),'#invoiceNumberForm [type=submit]');
      await step('Match the customer and amount. Open the eye icon to check payment history.','核实客户和金额，点眼睛查看付款记录。','[data-view-invoice]','~#receiptInvoiceDetails');
      await step('Reprint here or verify the email address before sending a copy.','在原单补打，或核实邮箱后发送副本。','~#printThermalReceiptBtn','~#emailThermalReceiptBtn');
      await step('For an incorrect tender use Edit method if authorised. Verify the actual tender first. Do not charge again.','付款方式记错先查实，获授权后用 Edit method 更正，不要重复收款。','~[data-correct-payment]');
      await step('Read warranty eligibility and previous claims on the item. Claim warranty records a claim immediately. Stop here during training.','查看商品保修资格和历史。Claim warranty 会直接登记一次保修，培训时停在这里。','~[data-warranty-line]');
    }},
    refund:{setup,run:async({step,type,pick})=>{
      await step('Open Refund on the original invoice. Tick only the returned line.','在原单点退款，只勾退回的商品。',...find);
      await step('Check the stock quantity and refund amount. One of two cables is worth $15. Enter the reason.','核对退库件数与退款金额。两条线退一条为 15 元，填原因。','~[data-refund-quantity]','~[data-refund-amount]',()=>type('#refundReason','Cable returned'));
      await step('Add Refund to Cart stages the return. Check the negative total and open Checkout.','加入购物车后还未退款，核对负数金额再结账。','#refundSubmitBtn','#payBtn');
      await step('Select the agreed payout method. For Card, verify the terminal refund before confirming once in POS. Stop here in training.','选核准退款方式，退卡先核实终端已退款，再在 POS 确认一次。演示停在确认前。',()=>pick('#refundPayoutMethod','Card'),'~#refundPayoutSubmitBtn');
    }},
    exchange:{setup,run:async({step,type})=>{
      await step('Return one $15 cable on the original invoice. Verify the customer account, enter a reason and add the refund.','在原单退一条 15 元线，核对客户账户，写原因并加入购物车。',...find,'~#refundCreditSearch',()=>type('#refundReason','Exchange'),'#refundSubmitBtn');
      await step('Add the replacement to the same cart. A $35 charger less $15 leaves $20 due.','同一购物车加入替换商品。35 元充电器减去 15 元，应收 20 元。','#productNavBtn','#specialProductBtn',()=>type('#specialProductName','Charger'),()=>type('#specialProductPrice','35'),'#specialProductForm [type=submit]','~#payBtn');
      await step('Confirm only the difference. For Store Credit check the customer and available credit before use.','结账只收差额。使用店铺余额前核对账户和可用金额。','#payBtn','~#paymentRemainingLarge');
    }},
    performance:{revision:3,setup,run:async({step})=>{
      await step('Open Invoices and choose This Month. Verify the store and date range.','进入 Invoices，选本月，核对门店和起止日期。','#ordersNavBtn','[data-invoice-date-preset=month]');
      await step('Read payments received. A $50 deposit contributes $50 even on a $149 sale.','查看实收。149 元单只收 50 元订金时，实收计 50 元。','~#perfSummary');
      await step('Compare each payment method with terminal slips and the cash count. Check refunds.','按付款方式与终端结算和现金清点核对，检查退款。','~#perfPayments','~#perfPrintBtn');
      await step('Investigate discrepancies using the original invoice before changing anything.','发现差异先按原发票追查。','~#invoiceNumberInput');
    }},
    buyback:{setup:devices,run:async({step,type,pick})=>{
      await step('Open Used devices and select Buy Device. Search the model first.','打开二手机，点回收，先搜索具体型号。','#usedDeviceNavBtn','[data-used-tab=buy]','~#usedDeviceModelSearch');
      await step('If unlisted, type the brand, model and storage manually.','目录中找不到再手填品牌、型号和容量。','#usedDeviceModelManual',()=>type('#usedDeviceBrandInput','Example'),()=>type('#usedDeviceModelInput','Tablet'),()=>type('#usedDeviceBuyForm [name=storage]','128GB'));
      await step('Match the IMEI or serial number to the device in hand.','对照实物核实 IMEI 或序列号。','[data-used-id-type=serial]',()=>type('#usedDeviceBuyForm [name=serial_number]','TEST-001'));
      await step('Check seller details against their ID and attach the required evidence. Only fictional details are used here.','核对卖方资料和证件，按要求上传凭证。这里只填虚构资料。',()=>type('[name=seller_name]','Alex Demo'),()=>pick('[name=seller_id_type]','Passport'),()=>type('[name=seller_id_reference]','DEMO-ONLY'),'~#usedDeviceIntakeEvidence');
      await step('Record the actual check result. Stop for Blocked. For a verified clean device review cost, checks and signatures before purchase.','按实际结果登记。Blocked 停止回收。确认 Clean 后核对成本、检测及签字。本例不提交。',()=>pick('#usedDeviceBuyForm [name=clean_check_status]','Clean'),()=>type('#usedDeviceBuyForm [name=purchase_cost]','120'),'~#usedDeviceBuySubmit');
    }},
    resale:{setup:devices,run:async({step})=>{
      await step('Select the buyer. Open Used devices and match the serial number and storage.','选好买家，打开二手机，核对序列号和容量。','#usedDeviceNavBtn','~[data-used-device-details]');
      await step('Open the record to check condition, sale price and testing history.','打开设备详情，确认成色、售价和检测记录。','[data-used-device-details]','~#usedDeviceDetailClose');
      await step('If a test fails, resolve it and retest before marking ready. Sell only a ready device.','检测未通过先处理和复检。仅出售可售状态设备。','#usedDeviceDetailClose','~[data-used-sell]');
      await step('Add to checkout and verify the device and locked price before payment.','加入购物车，付款前核对设备及锁定售价。','[data-used-sell]','~#payBtn');
    }},
    'device-transfer':{setup:devices,run:async({step,pick})=>{
      await step('Open All Stores and locate the exact device and holding store.','在 All Stores 核对设备及所属门店。','#usedDeviceNavBtn','[data-used-tab=network]');
      await step('Check existing transfers before starting a manual move.','手动调拨前查现有调拨记录。','[data-used-tab=transfers]');
      await step('Select the serial number and receiving store. Confirm both before sending.','核实序列号，选收货门店，发出前复核。',()=>pick('#usedTransferSendForm [name=device_code]','DEMO-013'),()=>pick('#usedTransferSendForm [name=to_store_code]','park-ridge'));
      await step('Avoid a duplicate transfer if already in transit. The receiving shop must photograph and confirm receipt.','在途设备不要重复调拨，收货店拍照确认。本例停在发送前。','~#usedTransferSendForm [type=submit]');
    }}
  };
};
