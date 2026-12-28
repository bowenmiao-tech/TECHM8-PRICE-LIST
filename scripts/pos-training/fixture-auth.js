// Served only inside Playwright's isolated recording context.
window.Techm8StaffAuth={
  init:async()=>{document.querySelectorAll('[data-auth-protected]').forEach(el=>el.classList.add('tm-auth-ready'));return true},
  getProfile:()=>({staff_name:'Bowen',staff_email:'staff@example.invalid',default_store_code:'toowong'}),
  getToken:()=> 'training-session',
  callRpc:async name=>{
    if(name==='get_daily_report_setup')return {stores:[{store_code:'toowong',store_name:'Toowong'}],staff:[{display_name:'Bowen'}],lcd_items:[]};
    if(name==='list_pending_inventory_transfers')return {transfers:[{id:1,transfer_code:'TR-TRAIN-1',from_store_name:'Brassall',created_at:new Date().toISOString(),lines:[{id:1,model_name:'iPhone 14',variant_name:'Black',quantity:4}]}]};
    if(name==='get_lcd_inventory_count_form')return {week_start:new Date().toISOString().slice(0,10),current_week_submission:null,items:[{inventory_item_id:1,model_name:'iPhone 14',variant_name:'Black',category_key:'iphone',current_qty:3}]};
    return {ok:true,tasks:[]};
  }
};
