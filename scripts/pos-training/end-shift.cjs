async function daily(k){
  await k.page.evaluate(async()=>{
    syncCurrentShiftWithDatabase=async()=>({id:'TRAIN-1',openingConfirmedAt:new Date().toISOString()});
    window.Techm8Takings={render:()=>'',print:()=>true};
    Techm8StaffAuth.callRpc=async (name,{payload})=>payload?.action==='submit'?{ok:true,report_code:'DR-1'}:{
      ok:true,date:brisbaneDateIso(),staff:state.selectedStaffName,store:'Toowong',opening:250,system:{cash:120,card:300},slip:{},version:'v1',
      repairs:[],sales:[],buybacks:[],existing:null,staff_names:[state.selectedStaffName],prior_expense:0,
      inventory:[{id:11,model:'iPhone 11',variant:'Screen',qty:3}],draft:null};
    await openDailyClose();
  });
  k.within('.close-shift-host iframe');
  await k.$('h1').waitFor();
}
module.exports={
  report:{setup:daily,run:async({step,type,pick,scope,$})=>{
    await step('From Close Shift review the daily report. Confirm every imported record against the shift.','从关班进入日报，逐笔核对当班记录。','~h1');
    await step('Under parts add a row for the screen used. Search by model.','在配件扣减中新增一行，按型号找屏幕。','[data-add=parts]',()=>type('[data-picker=Model]','11'),'[data-option="iPhone 11"]');
    await step('Choose the part and reason. Record a sold screen only once.','选配件类型和实际原因，已售屏幕只扣一次。',()=>pick('[data-name=parts] select',{index:1}),()=>pick(scope().locator('[data-name=parts] select').last(),'Sold'));
    await step('Enter actual start and finish times. Check the formatted times before saving.','填写实际上下班时间，核对格式化后的时间。','[data-picker=Start]','[data-option="09:00"]',()=>type('[data-picker=End]','1730'),()=>$('[data-picker=End]').press('Tab'));
    await step('Only enter additional cash expenses. POS refunds and buybacks are already included. Check before confirming.','现金支出只录额外支出，已记的退款和回收不要重复填。核对后再确认。','[data-group=expenses] summary','~footer .primary');
  }},
  close:{setup:async k=>{await daily(k);await k.$('body').evaluate(()=>navigate(2))},run:async({step,type})=>{
    await step('After checking the daily report, count every note and coin including the float.','日报确认后，连备用金一起按面额清点现金。',()=>type('[data-value="5000"]','7'),()=>type('[data-value="2000"]','1'));
    await step('Check cash net. $370 in the drawer less $250 opening leaves $120.','钱箱 370 元减开班 250 元，现金净额 120 元。','~#net');
    await step('Copy the actual card terminal net from the slip. Reconcile each other tender separately.','按终端结算单填写刷卡净额，其余方式分别核对。',()=>type('#card','300'),'~#cardDiff');
    await step('Investigate differences before submitting. Confirm once and wait for the summary. This example stops before submission.','有差异先查清，再提交一次，等汇总出现。演示停在提交前。','~#cashDiff','~footer .primary');
  }},
  parts:{run:async({step,within})=>{
    await step('Open Receive Stock from the POS rail.','在左侧打开 Receive Stock。','#dailyReportToolBtn',()=>within('#internalToolFrame'));
    await step('Confirm the receiving store, staff name, transfer number, model and quantity.','核实收货店、经手人、调拨号、型号和实收件数。','~.receive-store','~.el-select');
    await step('Attach a clear delivery photo before confirming. This example leaves the transfer open.','附上清晰收货照片才能确认。本例不提交。','~.transfer-photo-picker','~.transfer-confirm-button');
    await step('For the weekly count, open Screen & Battery Count. Check every physical quantity before submission.','周盘点时进 Screen & Battery Count，逐项按实物核对，再提交。','button:has-text("Screen & Battery Count")','~button:has-text("Submit Weekly Count")');
  }},
  tools:{revision:3,run:async({step,within,type})=>{
    await step('Open Staff Documents to find the appropriate form. Check its title before printing.','打开员工文件，打印前核实表格名称。','#staffDocumentsToolBtn',()=>within('#internalToolFrame'),'~.document-card');
    await step('Return to POS. Open the lightbulb for Problem Solving, then select POS Training.','返回前台，点灯泡进 Problem Solving，选 POS Training。',()=>within(null),'#internalToolBackBtn','#problemSolvingToolBtn',()=>within('#internalToolFrame'),'#trainingBtn');
    await step('Search by task, open the lesson and replay any step from its timestamp.','按任务搜索，选中课程，点步骤时间可从该步回放。',()=>type('#lessonSearch','cable'),'[data-lesson=sale]','#lessonSteps button');
    await step('Choose Practice in DEMO. Use fictional details only. Close the practice tab to return.','点 Practice in DEMO 进入练习，只用虚构资料。关掉练习页可返回。','~a[href*="practice=1"]');
  }}
};
