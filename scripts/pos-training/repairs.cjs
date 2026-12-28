module.exports=selected=>({
  intake:{revision:3,mode:'demo',run:async({step,type,pick})=>{
    await step('Find the owner by phone and confirm their details before opening Repairs.','用电话找到机主，核对资料再进维修。',()=>type('#customerInput','0400000000'),'[data-customer-id="CUS-DEMO-1"]','#repairNavBtn');
    await step('For unlisted work, use Special Order and enter the agreed description and price. Cancel to use New Repair for a listed job.','目录外的维修用 Special Order，填名称及约定价格。本例取消后用 New Repair 选择已有项目。','#specialRepairBtn',()=>type('#specialRepairName','Connector repair'),()=>type('#specialRepairPrice','89'),'#specialRepairCancel','#newRepairBtn');
    await step('Match the exact model and issue. Confirm the inspection price with the customer.','核对具体型号和问题，确认检测费。',()=>pick('#repairBrandSelect','Apple'),()=>pick('#repairModelSelect','DEMO iPhone'),()=>pick('#repairIssueSelect','Inspection'),'#confirmRepairBtn');
    await step('Confirm whether parts are needed, the device stays here and board work is involved.','确认是否需订货、是否留机以及是否主板维修。','~#ticketNeedOrder','~#ticketDeviceInStore','~#ticketMotherboardRepair','#ticketDetailsForm [type=submit]');
    await step('Scan the IMEI or record the serial. If neither can be read, choose Unavailable and explain why.','登记 IMEI 或序列号。两者都无法读取时，点 Unavailable 并写原因。','[data-repair-chip-group=deviceIdType] [data-value=none]',()=>type('#repairDeviceIdUnavailable','Label missing, no power'));
    await step('If no passcode is provided, record the reason. Continue with the inspection.','未提供密码时写明原因，接下来进行验机。','[data-repair-chip-group=passwordType] [data-value=none]',()=>type('#repairPasswordNoneReason','Device will not power on'));
  }},
  sign:{setup:async k=>{
    await selected(k);
    await k.page.evaluate(()=>{
      resetRepairState();
      Object.assign(state.repair,{started:true,intakeOpen:true,status:'repairing',deviceInStore:true,
        quote:{brand:'Apple',model:'iPhone 15',issue:'Inspection',price:'49.00'},brand:'Apple',model:'iPhone 15',issue:'Inspection',quotedPrice:'$49.00',
        customerId:'CUS-TEST',customerName:'Alex Demo',customerPhone:'0400000000',passwordType:'none',passwordNoneReason:'No power',deviceIdType:'none',deviceIdUnavailable:'Label missing'});
      setActiveView('repair');renderRepairWorkspace();
    });
  },run:async({step,type,page,$})=>{
    await step('Use Open camera to document the device and any existing damage. No camera is opened here.','用 Open camera 拍外观和原有损伤。演示不调用摄像头。','~#repairCameraBtn');
    await step('Test every available function. If the device will not start, choose No and explain why.','能开机逐项检测。不能开机则选 No 并注明原因。','[data-repair-chip-group=testable] [data-value=no]',()=>type('#repairCannotTestReason','No power'));
    await step('Review the repair card with the owner before creating a ticket.','打开维修卡，与机主核对资料、维修内容及金额。','#createRepairTicketBtn','~#repairCardCustomerName');
    await step('Hand the screen to the customer to read and accept the terms.','请客户本人阅读并勾选条款。','#repairCardAck');
    await step('Only the customer signs. This training mark shows the signing area.','由客户本人签名。这里只用测试笔画演示签字区域。','~#repairCardSignaturePad',async()=>{
      const b=await $('#repairCardSignaturePad').boundingBox();
      const move=(x,y)=>page.mouse.move(b.x+b.width*x,b.y+b.height*y,{steps:12});
      await move(.3,.52);await page.mouse.down();await move(.42,.72);await move(.65,.24);await page.mouse.up();
    });
    await step('Confirm once and check the ticket number after saving. This recording stops before submission.','确认一次，保存成功后核对工单号。本例停在提交前。','~#repairCardSubmit');
  }},
  board:{mode:'demo',run:async({step,type,pick,$,click})=>{
    await step('Open Repairs. Match the ticket number, device and customer.','进维修看板，按单号、设备和客户核对。','#repairNavBtn','[data-ticket-id="RPR-DEMO-1"]');
    await step('Save a short label that explains the next action.','输入清楚的跟进标签并保存。',()=>type('#ticketLabelInput','Check part ETA'),'#ticketLabelSave');
    await step('After placing the parts order, change the status to Waiting shipping.','已经下单订货后改为 Waiting shipping。',()=>pick('#ticketDetailStatus','waiting_shipping'));
    await step('Close the ticket view. Check the card in its new column.','退出详情，核对卡片移动后的栏目。',async()=>{if(await $('#ticketDetailClose').isVisible())await click('#ticketDetailClose')},'~[data-ticket-id="RPR-DEMO-1"]');
    await step('Add a memo in that column. Include the task and when to follow up.','在该栏新增备忘，说明要做什么和跟进时间。','[data-new-memo="waiting_shipping"]',()=>type('#memoTitle','Check ETA'),()=>type('#memoNotes','Call supplier at 10 am'),'~#memoSave');
  }},
  credit:{query:'dashboard-test&repair-test',run:async({step,type,pick})=>{
    await step('Check the original ticket and paid inspection before adding work.','打开原单核对检测费已收，再追加项目。','[data-job-add]');
    await step('Enter the agreed repair and its full price before credit.','填约定的维修内容和抵扣前全价。',()=>type('#repairJobName','Charging port'),()=>type('#repairJobPrice','159'));
    await step('Record how the customer approved the work. Leave unapproved work as proposed.','按实际授权方式登记。尚未同意的项目保留为提议。',()=>pick('#repairJobApproval','phone'),'~#repairJobStatus');
    await step('Apply the paid inspection fee only once. Check the $49 credit.','已付检测费只能抵扣一次，核实抵扣 49 元。','#repairJobUseInspectionCredit','~#repairJobInspectionCredit');
    await step('This job adds $110 after credit. Review the preview before Save repair.','本项 159 减 49 应补 110 元。确认预览后才保存。','~#repairJobCreditPreview','~#repairJobSave');
  }},
  pickup:{query:'dashboard-test&repair-test&finish-test',run:async({step,pick})=>{
    await step('After payment check the ticket, balance and any unfinished work.','付款后核对工单、余款和未完成的项目。','~#finishCardStatus');
    await step('If the customer has collected the device, choose the actual outcome.','如果客户已领取，按实际维修结果选择。',()=>pick('#finishCardResolution','repaired'));
    await step('Finish ticket removes it from the active board. Only use this after handover.','交付完成才点 Finish ticket，卡片将从进行中的看板移除。','~#finishCardDone');
    await step('If pickup is tomorrow, choose Waiting pickup and Continue repair to keep the ticket on the board.','若明天取机，改选 Waiting pickup，点 Continue repair 保留工单。',()=>pick('#finishCardStatus','waiting_pickup'),'#finishCardKeep');
  }}
});
