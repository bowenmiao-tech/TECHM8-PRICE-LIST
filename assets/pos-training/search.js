// Positional aliases use the same one-based step numbers as the review questions.
// Index only the published lessons. No customer queries leave the page.
window.createTrainingSearch = function createTrainingSearch(lessons) {
  const aliases = {
    opening: {1:'开店|开班|开工|open till|start shift',2:'数钱|点钞|备用金|float',5:'交班|换人|切换员工|换班|登录|pin|login|switch staff|switch user'},
    customer: {1:'查客户|查客人|客户资料|查客户资料|顾客|customer lookup',2:'建档|新建客户|添加客户|新客|add customer|new customer',4:'购买历史|客户历史|客户购买记录|消费记录|customer history|purchase history',5:'改电话|改号码|修改客户|修改客户资料|改客户资料|修改手机号|改邮箱|edit customer|change phone'},
    quote: {1:'报价|询价|查价|价格表|quote|quotation|pricing',4:'换屏价格|screen price',5:'转维修单|convert quote'},
    inbox: {1:'目标|业绩目标|target',2:'评价|好评|谷歌评论|google review',3:'通知|预约|预订|booking|appointment|alerts',4:'标记已处理|mark handled'},
    sale: {1:'卖配件|配件销售|扫码|条码|barcode|scan|sku|sell accessory',3:'改数量|quantity',4:'收银|结账|收款|checkout',5:'刷卡|信用卡|eftpos|card payment',6:'小票|打印小票|print receipt|receipt'},
    hold: {1:'临时商品|自定义商品|special product',2:'商品备注|add note',3:'挂单|暂存|hold|park sale',5:'取单|恢复挂单|恢复订单|resume|retrieve order'},
    split: {2:'现金|收现金|现金付款|现金支付|用现金付款|收现金找零|找零|找钱|cash|change',3:'分开付|分开付款|分单付款|混合收款|混合支付|现金加刷卡|现金和刷卡|现金和卡|一半现金一半刷卡|cash and card|cash card|cash + card|split|split payment|split tender|part cash part card'},
    deposit: {2:'订金|定金|收订金|收定金|押金|预付款|部分付款|deposit|part payment|down payment',4:'补尾款|付尾款|支付尾款|收取尾款|收余额|付余款|收余款|补尾数|补差额|collect balance|尾款|收尾款|补款|余款|欠款|补差额|balance|balance due|pay balance|outstanding'},
    link: {2:'发链接|发付款链接|发支付链接|发送付款链接|发送支付链接|付款链接|支付链接|收款链接|在线支付|payment link|pay link|online payment|send link',5:'到账|查到账|verify payment'},
    intake: {1:'开维修单|维修单|开单|新建维修单|创建维修单|维修开单|接机|收机|新建维修|repair ticket|new repair|intake',2:'特殊维修|特殊订单|special order',4:'留机|订配件|主板|motherboard',5:'序列号|imei|serial number',6:'密码|解锁码|passcode|password'},
    sign: {1:'拍照|外观|camera|photo',2:'验机|检测|测试|function test|inspection',5:'签名|签字|签单|维修单签字|维修单签名|signature|sign'},
    board: {1:'看板|维修看板|查工单|repair board',2:'标签|label',3:'维修状态|更新进度|改状态|repair status',5:'备忘|维修备注|交接备注|memo|handover'},
    credit: {1:'追加维修|添加维修|add repair',3:'授权|approval',4:'检测费抵扣|抵扣检测费|检测费|检查费|inspection credit|inspection fee|diagnostic fee'},
    pickup: {2:'取机|取件|交机|交付|collection|pickup|pick up',3:'结单|关闭维修单|finish ticket',4:'待取机|等待取件|waiting pickup'},
    invoice: {1:'发票|查单|查发票|查小票|订单查询|invoice|find receipt',2:'付款记录|payment history',3:'补打|重打|重打小票|重开小票|复印小票|重新打印小票|补打收据|重打发票|重新打印|重印|补打小票|补打发票|打印发票|邮件小票|reprint|reprint receipt|email receipt',4:'改付款方式|更改付款方式|修改付款方式|改收款方式|修改支付方式|改支付方式|付款方式更正|收款方式|更改支付方式|edit method|wrong payment|change payment method',5:'保修|质保|售后|warranty|claim warranty'},
    refund: {1:'退钱|退款|办理退款|申请退款|给客人退款|给客户退款|退货|退单|退费|退换货|部分退款|refund|return|partial refund|tuikuan',2:'退库|restock',4:'退回银行卡|退卡|refund method'},
    exchange: {1:'换货|换商品|换产品|exchange|swap',2:'补差价|差价|price difference',3:'店铺余额|客户余额|store credit'},
    buyback: {1:'回收|收二手机|收旧机|以旧换新|buyback|buy back|trade in',4:'卖家证件|seller id',5:'失窃检查|blocked'},
    resale: {1:'卖手机|卖二手机|二手机销售|used phone|used device|second hand|resale',3:'售前检测|pre sale test'},
    'device-transfer': {1:'跨店查机|all stores',2:'二手机调拨|调手机|device transfer|phone transfer'},
    dispatch: {1:'调拨|调货|转货|转店|转库存|转仓|发货|配件调拨|新建调拨单|跨店调拨|transfer|stock transfer|dispatch|send stock'},
    receive: {1:'收货|收调拨|调拨收货|收配件|receive transfer|receive goods',3:'损坏|缺货|damaged|missing',4:'分批收货|partial receipt'},
    parts: {1:'入库|收屏幕|屏幕收货|电池收货|receive stock',4:'周盘点|屏幕盘点|电池盘点|weekly count'},
    stocktake: {1:'盘点|盘库存|库存盘点|stocktake|stock take|inventory count',3:'更改库存|调整库存|adjust stock',4:'商品排序|arrange pos'},
    performance: {1:'业绩|销售额|营业额|报表|performance|sales report',2:'实收|payment received|net takings',3:'对账|reconcile'},
    report: {1:'日报|每日总结|daily report',2:'扣库存|耗材|parts used',4:'工时|上下班时间|timesheet',5:'支出|费用|expense'},
    close: {1:'关班|打烊|关店|日结|收班|结班|close shift|end shift|closing',2:'钱箱|现金净额|cash net',3:'终端对账|结算单|settlement',4:'差异|variance'},
    tools: {1:'表格|员工文件|staff documents|forms',2:'帮助|提示|help',4:'练习|培训|demo|practice'}
  };
  const clean = text => text.normalize('NFKC').toLowerCase()
    .replace(/[^a-z0-9\u3400-\u9fff]+/g,' ').trim();
  const terms = text => clean(text).match(/[a-z0-9]+|[\u3400-\u9fff]+/g) || [];
  const vocabulary = new Set();
  function field(text) {
    const value = clean(text);
    for (const word of terms(value)) if (/^[a-z]{4,}$/.test(word)) vocabulary.add(word);
    return value;
  }
  const index = lessons.map(lesson => ({
    lesson,
    title:field([lesson.title,lesson.zh,lesson.keywords ? lesson.id : ''].join(' ')),
    category:field(lesson.group.join(' ')),
    rows:lesson.steps.map((step,i)=>({
      body:field([step.en,step.cn,...(i===0 && lesson.first ? [...lesson.first,...lesson.stop] : [])].join(' ')),
      names:((i===0 && lesson.keywords) || aliases[lesson.id]?.[i+1] || '').split('|').filter(Boolean).map(field)
    }))
  }));

  // Bounded edit distance including transposed adjacent letters.
  function distance(a,b,limit) {
    if (Math.abs(a.length-b.length)>limit) return limit+1;
    let prior, prev=Array.from({length:b.length+1},(_,i)=>i);
    for(let i=1;i<=a.length;i++){
      const row=[i];
      for(let j=1;j<=b.length;j++){
        row[j]=Math.min(row[j-1]+1,prev[j]+1,prev[j-1]+Number(a[i-1]!==b[j-1]));
        if(i>1 && j>1 && a[i-1]===b[j-2] && a[i-2]===b[j-1])
          row[j]=Math.min(row[j],prior[j-2]+1);
      }
      if(Math.min(...row)>limit) return limit+1;
      prior=prev; prev=row;
    }
    return prev[b.length];
  }
  function variants(term) {
    const exact=[term];
    if(!/^[a-z]{4,25}$/.test(term) || vocabulary.has(term)) return exact;
    let best=term.length>=8?2:1;
    const near=[];
    for(const word of vocabulary){
      const d=distance(term,word,best);
      if(d>best)continue;
      if(d<best){near.length=0;best=d}
      near.push(word);
    }
    return exact.concat(near);
  }
  function rowScore(row,term) {
    if(row.names.includes(term))return 15;
    if(row.names.some(name=>name.includes(term)))return 10;
    return row.body.includes(term)?5:0;
  }
  const chineseNames = [...new Set(index.flatMap(item=>item.rows.flatMap(row=>row.names)))]
    .filter(name=>/^[\u3400-\u9fff]{2,}$/.test(name)).sort((a,b)=>b.length-a.length);
  function keywords(word){
    if(!/^[\u3400-\u9fff]{4,}$/.test(word))return [word];
    // Preserve complete phrases. Split adjacent actions such as 维修单签字.
    if(chineseNames.includes(word))return [word];
    const pieces=word.split(/怎么|如何|怎样|在哪里|在哪|然后|可以/).filter(Boolean);
    if(pieces.length>1)return pieces;
    const prefix=chineseNames.find(name=>word.startsWith(name) && word.length-name.length>=2);
    return prefix?[prefix,word.slice(prefix.length)]:[word];
  }
  return (raw,group='')=>{
    const phrase=clean(raw).replace(/^(请问|怎么操作|怎么|如何|我想|我要|怎样|在哪儿|哪里|怎么才能|如何才能)+/,'')
      .replace(/(怎么办|怎么弄|怎么做|在哪里|在哪|怎么操作|怎么用|怎么收|怎么付|怎么查)$/,'');
    const tokens=terms(phrase).flatMap(keywords).filter(t=>!['how','do','i','to','a','an','the','can','my','for','in','on','pos','and','with','of','is','where','please'].includes(t));
    if(raw.trim() && !tokens.length && !phrase)return [];
    const query=[...new Set(tokens)].slice(0,12).map(variants);
    const results=[];
    for(const item of index){
      if(group && group!==item.lesson.group[0])continue;
      const scores=item.rows.map(()=>0);
      let total=0;
      const matched=query.every(options=>{
        let best=0;
        options.forEach((word,k)=>{
          const weight=k===0?1:0.6;
          const heading=item.title.includes(word)?8:item.category.includes(word)?2:0;
          best=Math.max(best,heading*weight);
          item.rows.forEach((row,i)=>{
            const score=rowScore(row,word)*weight;
            scores[i]=Math.max(scores[i],score);
            best=Math.max(best,score);
          });
        });
        total+=best;
        return best>0;
      });
      if(!matched)continue;
      if(query.length) item.rows.forEach((row,i)=>{
        const exact=phrase && row.names.includes(phrase);
        scores[i]+=exact?60:0;
        if(phrase && row.body.includes(phrase))scores[i]+=3;
        if(query.length>1) for(const options of query)
          scores[i]+=Math.max(...options.map((w,k)=>rowScore(row,w)*(k?0.6:1)));
      });
      const best=Math.max(...scores);
      results.push({lesson:item.lesson,step:scores.indexOf(best),score:total+best});
    }
    return results.sort((a,b)=>b.score-a.score);
  };
};
