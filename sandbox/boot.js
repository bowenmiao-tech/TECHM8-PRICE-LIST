    async function initializeDemoSandbox() {
      const db = window.Techm8DemoSandbox.read();
      posStores.splice(0,posStores.length,{id:'demo',code:'DM',dbCode:'demo',name:'DEMO — LOCAL ONLY',isTest:true});
      POS_STAFF_STORE_ASSIGNMENTS.Bowen=['DM'];
      state.storeId='demo';state.selectedStaffName='Bowen';state.allowedStoreIds=['demo'];
      state.staffMembers=[{display_name:'Bowen',staff_name:'Bowen',email:'techm8contact@gmail.com',default_store_code:'demo',assigned_stores:[{store_code:'demo'}]}];
      state.products=normalizeProducts(db.products);
      state.customers=db.customers;state.repairTickets=db.tickets.map(normalizeRepairTicket);
      state.customerSearchFixture=null;
      state.repairQuotes=[{brand:'Apple',model:'DEMO iPhone',issue:'Inspection',price:'49',time:'Demo only'}];
      state.dashboardQuote.rows=state.repairQuotes;state.dashboardQuote.loaded=true;
      state.dashboardQuote.appleModelMap={iphone:{}};
      state.stocktakeAccessEnabled=true;state.stocktakeCategories=db.categories;
      state.arrangementAccessEnabled=true;state.arrangementCategories=db.categories;
      localStorage.setItem(POS_STORE_KEY,'demo');localStorage.setItem(POS_STAFF_KEY,'Bowen');
      localStorage.setItem(POS_CUSTOMERS_KEY,JSON.stringify(db.customers));
      localStorage.setItem(REPAIR_TICKETS_KEY,JSON.stringify(state.repairTickets));
      localStorage.setItem(POS_ORDERS_KEY,JSON.stringify(db.orders));
      const shift=ensureActiveShiftRecord();
      const openings=loadOpeningRecords();openings[shift.id]||={date:brisbaneDateIso(),staffName:'Bowen',shiftId:shift.id,storeId:'demo',total:0,counts:{},openedAt:new Date().toISOString(),sync_pending:false};
      localStorage.setItem(POS_OPENINGS_KEY,JSON.stringify(openings));state.openingConfirmed=true;
      document.querySelectorAll('[data-auth-protected]').forEach(e=>e.classList.add('tm-auth-ready'));
      renderStoreSelectOptions();updateStoreBadge();updateStocktakeUi();updateArrangementUi();renderAll();setActiveView('products');setSyncStatus('Local DEMO only','bi-shield-check');
      document.body.dataset.demoReady='true';
    }
