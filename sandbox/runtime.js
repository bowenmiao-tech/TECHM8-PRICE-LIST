/* Runs ONLY inside demo.html's opaque-origin, network-disabled iframe. */
(() => {
  'use strict';
  const snapshot = window.__DEMO_SNAPSHOT__ || {};
  const values = new Map(Object.entries(snapshot));
  const session = new Map();
  function persist() { parent.postMessage({type:'techm8-demo-save', values:Object.fromEntries(values)}, '*'); }
  function storage(map, durable) {
    return Object.freeze({get length(){return map.size;}, key:i=>[...map.keys()][i] ?? null,
      getItem:key=>map.get(String(key)) ?? null,
      setItem(key,value){map.set(String(key),String(value));if(durable)persist();},
      removeItem(key){map.delete(String(key));if(durable)persist();},
      clear(){map.clear();if(durable)persist();}});
  }
  Object.defineProperty(window,'localStorage',{value:storage(values,true),configurable:false});
  Object.defineProperty(window,'sessionStorage',{value:storage(session,false),configurable:false});
  const now = () => new Date().toISOString();
  const id = prefix => `${prefix}-DEMO-${crypto.randomUUID()}`;
  const clone = x => JSON.parse(JSON.stringify(x));
  const seed = {
    customers:[{id:'CUS-DEMO-1',first_name:'Demo',last_name:'Customer',phone:'0400000000',email:'demo@example.invalid',extra_phones:[],group:'Regular Customer'}],
    products:[
      {id:900001,sku:'DEMO-CASE',name:'DEMO Phone Case',category:'Phone Cases',subcategory:'Apple iPhone',cost_price:5,sale_price:25,store_stock:{demo:20},image_url:'',barcode:'990000000001'},
      {id:900002,sku:'DEMO-CABLE',name:'DEMO USB-C Cable',category:'Cables & Adapters',subcategory:'Charging & Data Cables',cost_price:3,sale_price:15,store_stock:{demo:20},image_url:'',barcode:'990000000002'},
      {id:900003,sku:'DEMO-CHARGER',name:'DEMO Charger',category:'Charging & Power',subcategory:'Wall Chargers',cost_price:8,sale_price:35,store_stock:{demo:20},image_url:'',barcode:'990000000003'}
    ],
    tickets:[{id:'RPR-DEMO-1',store_id:'demo',store_code:'demo',title:'DEMO iPhone',issue:'Inspection',baseJobName:'Inspection',price:'49',basePrice:49,status:'repairing',cardKind:'repair',active:true,customerName:'Demo Customer',customerPhone:'0400000000',createdBy:'Bowen',createdAt:now(),paymentStatus:'unpaid',jobs:[],intake:{passwordType:'text',password:'1234',deviceIdType:'none',deviceIdUnavailable:'Demo only',deviceNotes:'Synthetic test device'},activity:[]}],
    orders:[],holds:[],devices:[],updates:{},cards:{},nextInvoice:1,
    categories:[{id:1,category_name:'Phone Cases',subcategory_name:'Apple iPhone',category_sort:1,subcategory_sort:1},{id:2,category_name:'Cables & Adapters',subcategory_name:'Charging & Data Cables',category_sort:2,subcategory_sort:1},{id:3,category_name:'Charging & Power',subcategory_name:'Wall Chargers',category_sort:3,subcategory_sort:1}]
  };
  let db;
  try {db=JSON.parse(values.get('sandbox-db') || 'null');}catch{}
  if(!db || db.version!==1)db={version:1,...clone(seed)};
  db.receivings ||= {};
  const save=()=>{values.set('sandbox-db',JSON.stringify(db));persist();};
  const json=(data,status=200)=>new Response(JSON.stringify(data),{status,headers:{'Content-Type':'application/json'}});
  const digits=x=>String(x||'').replace(/\D/g,'');
  const fail=message=>{throw new Error(message);};
  const profile={ok:true,staff_id:1,staff_name:'Bowen',display_name:'Bowen',staff_email:'techm8contact@gmail.com',email:'techm8contact@gmail.com',default_store_code:'demo',default_store_name:'DEMO',job_role:'admin'};
  async function rpc(name,p={}) {
    if(name==='get_daily_report_setup')return {ok:true,staff:[{...profile,id:1,display_name:'Bowen',assigned_stores:[{store_code:'demo'}]}],stores:[{store_code:'demo',store_name:'DEMO'}]};
    if(['verify_staff_session','verify_staff_pin','verify_staff_store_access','pos_authorized_actor'].includes(name))return {...profile,allowed:true,store_code:'demo',store_name:'DEMO'};
    if(/terms/.test(name))return {ok:true,version:'DEMO-1',terms:'DEMO ONLY — no real transaction, warranty or service.',terms_version:'DEMO-1'};
    if(/today_progress|performance|shift_payment_totals/.test(name))return {ok:true,store_code:'demo',store_name:'DEMO',orders:clone(db.orders),payments:[],totals:{},metrics:{},score:{},target:{}};
    if(/notification/.test(name))return {ok:true,tasks:[],notifications:[],rows:[],read:[]};
    if(name==='get_staff_stocktake_access')return {...profile,enabled:true};
    if(/get_pos_customer.*credit/.test(name))return {ok:true,balance:0,available:0,entries:[]};
    fail(`This cloud operation is not simulated in DEMO: ${name}`);
  }
  window.TECHM8_SUPABASE=Object.freeze({url:'https://demo.invalid',anonKey:'DEMO-NOT-A-REAL-KEY'});
  window.Techm8StaffAuth=Object.freeze({getToken:()=> 'DEMO-LOCAL-ONLY',getProfile:()=>clone(profile),callRpc:rpc,
    async init(){document.querySelectorAll('[data-auth-protected]').forEach(e=>e.classList.add('tm-auth-ready'));return true;},
    verify:async()=>clone(profile),logout:async()=>parent.postMessage({type:'techm8-demo-exit'},'*')});
  function customer(action,p) {
    let row=db.customers.find(c=>c.id===p.id);
    if(action==='update-profile') {
      if(!row)fail('Demo customer not found');
      if(!String(p.first_name||'').trim())fail('First name is required.');
      if(p.email&&!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(p.email))fail('Email address is not valid.');
      for(const phone of p.extra_phones||[])if(db.customers.some(c=>c.id!==row.id&&[c.phone,...(c.extra_phones||[])].some(n=>digits(n)===digits(phone))))fail('Phone number already belongs to another demo customer.');
      Object.assign(row,{first_name:p.first_name,last_name:p.last_name,email:p.email,extra_phones:p.extra_phones||[]});
    } else {if(!row){row={id:p.id||id('CUS')};db.customers.push(row);}Object.assign(row,p);}
    row.store_id='demo';row.updated_at=now();save();return {ok:true,customer:clone(row)};
  }
  function ticket(action,p,method) {
    let t=db.tickets.find(t=>t.id===(p.ticket_code||p.id));
    if(method==='PUT'||action==='create-memo') {
      if(!t){t={id:p.ticket_code||p.id||id('RPR'),active:true,jobs:[],activity:[],createdAt:now()};db.tickets.push(t);}
      if(method==='PUT')Object.assign(t,p,{customerName:p.customer_name||p.customerName,customerPhone:p.customer_phone||p.customerPhone,createdBy:p.created_by||'Bowen',createdAt:p.created_at||t.createdAt});
      else Object.assign(t,{cardKind:'memo',price:'0',status:p.status,displayLabel:p.display_label,customerName:p.customer_name,customerPhone:p.customer_phone,intake:{memoNotes:p.notes}});
    }else {
      if(!t)fail('Demo repair not found');
      if(method==='DELETE')t.active=false;
      else if(action==='device-id'){t.intake||={};if(p.device_imei)t.intake.deviceImei=p.device_imei;if(p.device_serial)t.intake.deviceSerial=p.device_serial;t.intake.deviceIdType=t.intake.deviceImei?'imei':'sn';}
      else if(action==='mainboard')t.motherboardRepair=p.motherboard_repair;
      else if(action==='label')t.displayLabel=p.display_label;
      else if(['move','move-memo'].includes(action))t.status=p.status;
      else if(action==='save-memo')Object.assign(t,{displayLabel:p.display_label,customerName:p.customer_name,customerPhone:p.customer_phone,intake:{...t.intake,memoNotes:p.notes}});
      else if(['finish-memo','finalize'].includes(action))t.closedAt=now();
      else if(action==='reopen'){t.closedAt=null;t.status=p.status||'repairing';}
      else if(action==='add')(t.jobs||=[]).push({id:id('RJB'),name:p.name||p.job_name,price:p.price,status:p.status||'approved',note:p.note,approvalMethod:p.approval_method});
      else if(['update','delete','complete-job'].includes(action)){
        const job=(t.jobs||[]).find(j=>j.id===p.job_code);if(!job)fail('Demo repair job not found');
        if(action==='delete')t.jobs=t.jobs.filter(j=>j!==job);else Object.assign(job,action==='complete-job'?{status:'completed'}:p);
      }else fail(`Repair action not simulated: ${action}`);
    }
    t.store_id='demo';t.updatedAt=now();(t.activity||=[]).unshift({id:id('ACT'),type:'demo',text:'saved in local DEMO only',staffName:'Bowen',at:now()});save();return {ok:true,ticket:clone(t)};
  }
  async function api(input,init={}) {
    const url=new URL(typeof input==='string'?input:input.url||String(input),'https://demo.invalid/');
    const method=(init.method||input.method||'GET').toUpperCase();
    let p={};if(init.body&&typeof init.body==='string')p=JSON.parse(init.body);
    const path=url.pathname;const mode=url.searchParams.get('mode')||'';
    if(path.includes('/rpc/'))return json(await rpc(path.split('/').pop(),p));
    if(path.endsWith('/pos-products')) {
      if(method==='GET')return json(mode.endsWith('context')?{ok:true,enabled:true,categories:db.categories,staff_name:'Bowen',staff_email:profile.email}:{ok:true,products:clone(db.products),pos_categories:db.categories,has_more:false});
      if(mode==='sync-order-inventory')return json({ok:true});
      if(p.mode==='arrangement'){db.arrangement=clone(p);save();return json({ok:true,changed:p.rows?.length||0});}
      const product=db.products.find(x=>String(x.id)===String(p.product_id));if(!product)fail('Demo product not found');
      product.store_stock={demo:Number(p.quantity||0)};const category=db.categories.find(c=>c.id===p.pos_category_id);if(category)Object.assign(product,{category:category.category_name,subcategory:category.subcategory_name,pos_category_id:category.id});save();return json({ok:true,quantity:p.quantity,product_id:product.id});
    }
    if(path.endsWith('/pos-shared-state')) {
      const resource=p.resource||url.searchParams.get('resource');const action=p.action;const data=p.payload||{};
      if(method==='GET'){
        if(resource==='customers'){const q=(url.searchParams.get('q')||'').toLowerCase();return json({ok:true,customers:clone(db.customers.filter(c=>!q||JSON.stringify(c).toLowerCase().includes(q)||[c.phone,...(c.extra_phones||[])].some(n=>digits(n).includes(digits(q))&&digits(q))))});}
        if(resource==='holds')return json({ok:true,holds:clone(db.holds)});
        if(resource==='customer-buybacks')return json({ok:true,buybacks:[]});
        if(resource==='shift')return json({ok:true,shift:db.shift||null});
        return json({ok:true,totals:{},payments:[],rows:[]});
      }
      if(resource==='customer')return json(customer(action,data));
      if(resource==='hold'){let hold=db.holds.find(h=>h.id===data.id);if(action==='restore'){db.holds=db.holds.filter(h=>h!==hold);save();return json({ok:true,hold});}if(!hold){hold={id:data.id||id('HOLD')};db.holds.push(hold);}Object.assign(hold,data);save();return json({ok:true,hold});}
      if(resource==='shift'){db.shift={...db.shift,...data,store_id:'demo',store_code:'demo',status:action==='close'?'closed':'open',id:data.shift_id||data.id||db.shift?.id||id('SHIFT'),opening_confirmed_at:action==='opening'?now():db.shift?.opening_confirmed_at,opening_cash_total:action==='opening'?data.total:db.shift?.opening_cash_total,opened_at:db.shift?.opened_at||now(),opened_by:'Bowen'};save();return json({ok:true,shift:db.shift,opening:{...data,sync_pending:false}});}
    }
    if(path.endsWith('/pos-repair-tickets')) {
      if(method==='GET'){const code=url.searchParams.get('ticket_code');const q=(url.searchParams.get('q')||'').toLowerCase();return json(code?{ok:true,ticket:clone(db.tickets.find(t=>t.id===code))}:{ok:true,tickets:clone(db.tickets.filter(t=>t.active!==false&&(!q||JSON.stringify(t).toLowerCase().includes(q))))});}
      return json(ticket(p.action||'add',p,method));
    }
    if(path.endsWith('/pos-repair-receiving')) {
      const code=p.ticket_code||url.searchParams.get('ticket_code');
      const t=db.tickets.find(t=>t.id===code);if(!t)fail('Demo repair not found');
      const records=db.receivings[code]||=[];
      if(method==='GET')return json({ok:true,receivings:clone(records),writable:t.active!==false&&!t.closedAt});
      const previous=records.find(r=>r.id===p.id);
      if(previous){if(JSON.stringify(previous.snapshot)!==JSON.stringify(p.snapshot)||JSON.stringify(previous.photo_ids)!==JSON.stringify(p.photo_ids))fail('Receiving ID already used with different details');return json({ok:true,id:previous.id,ticket:clone(t)});}
      if(t.active===false||t.closedAt)fail('Reopen this repair before receiving its device');
      if(t.cardKind==='memo'||t.specialOrder)fail('Only a device repair can receive a device');
      const photos=(p.photo_ids||[]).map(id=>{const photo=(db.updates[code]||[]).find(u=>u.id===id&&u.kind==='photo');if(!photo)fail('Receiving photo not found');return {id,file_name:photo.file_name,image_url:photo.image_url};});
      records.unshift({id:p.id,snapshot:clone(p.snapshot),photo_ids:p.photo_ids,photos,previous_device_in_store:!!t.deviceInStore,start_repair:p.start_repair,received_by:'Bowen',received_at:now()});
      t.deviceInStore=true;if(p.start_repair)t.status='repairing';
      (t.activity||=[]).unshift({id:p.id,type:'device-received',text:'received the device and saved a new inspection in local DEMO',staffName:'Bowen',at:now()});
      save();return json({ok:true,id:p.id,ticket:clone(t)});
    }
    if(path.endsWith('/pos-repair-updates')) {
      const code=p.ticket_code||url.searchParams.get('ticket_code');const rows=db.updates[code]||=[];
      if(method==='POST'){
        if(!rows.some(row=>row.id===p.id))rows.push(p.kind==='photo'
          ?{id:p.id,kind:'photo',file_name:p.file_name,image_url:p.data_url,author:'Bowen',created_at:now()}
          :{id:p.id||id('UPD'),kind:'comment',body:p.body||p.text||p.comment,author:'Bowen',created_at:now()});
        save();return json({ok:true,id:p.id});
      }
      return json({ok:true,writable:true,updates:clone(rows)});
    }
    if(path.endsWith('/pos-repair-cards')) {
      if(method==='GET')return json({ok:true,terms:'DEMO ONLY — no real service or warranty.',version:'DEMO-1',cards:[],signatures:db.cards[url.searchParams.get('ticket_code')]?[db.cards[url.searchParams.get('ticket_code')]]:[]});
      if(p.ticket_payload||p.ticket||p.repair_ticket){const result=ticket('add',p.ticket_payload||p.ticket||p.repair_ticket,'PUT');return json({...result,card:{id:id('CARD'),...p}});}
      const card={id:id('CARD'),...p,signature_url:p.signature_image,created_at:now()};db.cards[p.ticket_code]=card;save();return json({ok:true,card,signature:card});
    }
    if(path.endsWith('/pos-sales-orders')) {
      if(method==='GET'){
        const code=url.searchParams.get('order_id');if(code)return json({ok:true,order:clone(db.orders.find(o=>o.id===code))});
        const customerPhone=url.searchParams.get('customer_phone');let orders=db.orders;if(customerPhone)orders=orders.filter(o=>digits(o.customer_phone)===digits(customerPhone));
        return json({ok:true,orders:clone(orders),rows:clone(orders),totals:{},payments:[],summary:{},has_more:false});
      }
      if(mode==='payment-link')return json({ok:false,message:'DEMO: real payment links, SMS and email are disabled.'},403);
      if(mode==='refund'){const order=db.orders.find(o=>o.id===p.order_id);if(!order)fail('Demo invoice not found');order.refund_status='refunded';save();return json({ok:true,order,refund_id:id('REFUND')});}
      let order=db.orders.find(o=>o.id===p.id);if(!order){order={id:p.id||id('POS'),invoice_number:`DEMO-${db.nextInvoice++}`};db.orders.push(order);}
      const first=!order.items;const invoice=order.invoice_number;Object.assign(order,p,{invoice_number:invoice,store_id:'demo',store_code:'demo',sync_pending:false,database_saved_at:now()});
      if(first)for(const item of order.items||[]){const product=db.products.find(x=>String(x.id)===String(item.product_id||item.id));if(product)product.store_stock.demo=Math.max(0,product.store_stock.demo-Number(item.qty||item.quantity||1));}
      save();return json({ok:true,order:clone(order),inventory_sync_pending:false});
    }
    if(path.endsWith('/pos-used-devices')) {
      if(method==='GET')return json({ok:true,devices:clone(db.devices),acquisitions:[],rows:[],has_more:false});
      const device={id:id('USED'),...p,store_id:'demo'};db.devices.push(device);save();return json({ok:true,device});
    }
    if(/receipt-email|payment-link|device-publish|stock-transfers|storage\/v1/.test(path))return json({ok:false,message:'DEMO: real delivery, transfers, uploads and website publishing are disabled.'},403);
    if(path.endsWith('/data.json'))return json([{brand:'Apple',model:'DEMO iPhone',issue:'Inspection',price:'49',time:'Demo only'}]);
    if(path.endsWith('/apple_a_model_map.json'))return json({iphone:{}});
    return json({ok:false,message:`Not simulated in local DEMO: ${path}`},501);
  }
  // No native fetch is retained: unsupported calls always fail closed.
  Object.defineProperty(window,'fetch',{value:async(...args)=>{try{return await api(...args);}catch(error){return json({ok:false,message:error.message},400);}},writable:false,configurable:false});
  const blocked=()=>{throw new Error('DEMO: network access is disabled.');};
  for(const name of ['XMLHttpRequest','WebSocket','EventSource','WebTransport','RTCPeerConnection','Worker','SharedWorker'])Object.defineProperty(window,name,{value:class{constructor(){blocked();}},writable:false,configurable:false});
  Object.defineProperty(navigator,'sendBeacon',{value:()=>false});
  window.open=()=>null;
  document.addEventListener('submit',event=>event.preventDefault(),true);
  document.addEventListener('click',event=>{if(event.target.closest('a[href]')){event.preventDefault();event.stopImmediatePropagation();}},true);
  Object.defineProperty(window,'Techm8DemoSandbox',{value:Object.freeze({version:1,read:()=>clone(db),rpc,save}),writable:false});
  save();
})();
