window.initTroubleshooting = function initTroubleshooting(ui) {
  const {byId, node, time, instruction, getLessons, isLoading, open, watch} = ui;
  const cases = window.posIncidents;
  const find = window.createTrainingSearch(cases);
  const search = byId('issueSearch'), list = byId('issueList'), detail = byId('issueDetail');
  const back = byId('backToIssue'), suggestion = byId('relatedIssues');
  const levels = {
    check:['Check in POS','可先自行核查'],
    review:['Check with a manager','需负责人确认'],
    stop:['Pause and escalate','暂停操作并联系负责人']
  };
  let lang = 0, group = '', current;
  const title = item => lang ? item.zh : item.title;
  const filters = [['','All','全部'],['P','Payments','收款'],['R','Repairs','维修']];
  const controls = filters.map(([key]) => {
    const button = node('button','');
    button.type = 'button';
    button.onclick = () => { group = key; render(); };
    byId('issueFilters').append(button);
    return button;
  });
  function focusDetail() {
    byId('issueTitle').focus({preventScroll:true});
    detail.scrollIntoView({block:'start'});
  }
  function updateClips() {
    const holder = byId('issueClips');
    holder.replaceChildren();
    if (!current) return;
    const lessons = getLessons();
    if (!lessons) {
      if (isLoading()) holder.textContent = lang ? '正在加载实录…' : 'Loading recordings…';
      else {
        const retry = node('button',lang ? '重新加载实录' : 'Retry loading recordings');
        retry.onclick = () => { open(); updateClips(); };
        holder.append(retry);
      }
      return;
    }
    for (const clip of current.clips) {
      const [id,n] = clip.split(':');
      const lesson = lessons.find(item=>item.id===id);
      const step = lesson?.steps[n-1];
      if (!step) continue;
      const button = node('button','');
      button.type = 'button';
      button.dataset.clip = clip;
      const label = node('span',title(lesson));
      label.append(node('small',instruction(step)));
      button.append(node('time','▶ '+time(step.at)),label);
      button.onclick = () => watch(lesson,n-1);
      holder.append(button);
    }
  }
  function show(item) {
    current = item;
    detail.hidden = !item;
    if (!item) return;
    for (const row of list.querySelectorAll('[data-case]'))
      row.setAttribute('aria-current',String(row.dataset.case===item.id));
    detail.dataset.level = item.level;
    byId('issueLevel').textContent = levels[item.level][lang];
    byId('issueTitle').textContent = item.id+' · '+title(item);
    byId('issueFirst').textContent = item.first[lang];
    byId('issueSteps').replaceChildren(...item.steps.map(step=>node('li',instruction(step))));
    byId('issueStop').textContent = item.stop[lang];
    back.textContent = (lang?'← 返回异常指南 ':'← Back to guide ')+item.id;
    updateClips();
  }
  function render(keepSelection=false) {
    const hits = find(search.value).map(entry=>entry.lesson);
    filters.forEach(([key,en,cn],i)=>{
      controls[i].textContent = (lang?cn:en)+' '+hits.filter(item=>item.id.startsWith(key)).length;
      controls[i].setAttribute('aria-pressed',String(key===group));
    });
    const rows = hits.filter(item=>item.id.startsWith(group));
    byId('issueCount').textContent = lang ? '找到 '+rows.length+' 条指南' : rows.length+(rows.length===1?' guide':' guides');
    list.replaceChildren();
    for (const item of rows) {
      const row = node('button','');
      row.type = 'button';
      row.dataset.case = item.id;
      row.append(node('span',item.id,'lesson-number'),node('span',title(item)));
      row.onclick = () => { show(item); focusDetail(); };
      list.append(row);
    }
    if (!rows.length) {
      const reset = node('button',lang?'没有匹配项，清空筛选':'No matches. Clear filters');
      reset.onclick = () => { group=''; search.value=''; render(); search.focus(); };
      list.append(reset);
    }
    if (!keepSelection) list.scrollTop = 0;
    show(keepSelection && rows.includes(current) ? current : rows[0]);
  }
  function localise(zh) {
    lang = zh ? 1 : 0;
    byId('issueHeading').textContent = zh ? 'POS 异常处理' : 'POS Troubleshooting';
    byId('issueIntro').textContent = zh ? '输入遇到的问题，查看核查步骤、何时找负责人及相关实录。' : 'Search by symptom to see what to check, when to ask for help and related recordings.';
    byId('issueWhen').textContent = zh ? '什么时候需要协助' : 'When to get help';
    byId('clipHeading').textContent = zh ? '相关 POS 操作实录' : 'Related POS recordings';
    search.placeholder = zh ? '搜索，如重复扣款、误关单' : 'Search, e.g. paid twice or no power';
    search.setAttribute('aria-label',zh?'搜索异常':'Search issues');
    render(true);
  }
  function suggest(query) {
    const hits = query.trim() ? find(query) : [];
    suggestion.hidden = !hits.length;
    if (!hits.length) return;
    suggestion.textContent = (lang?'异常指南':'Troubleshooting')+' ('+hits.length+') · '+title(hits[0].lesson)+' →';
    suggestion.onclick = () => {
      group = '';
      search.value = query;
      open();
      render();
      focusDetail();
    };
  }
  search.oninput = () => render();
  search.onkeydown = event => {
    if (event.key==='Enter' && !event.isComposing && current) {
      event.preventDefault();
      focusDetail();
    }
  };
  back.onclick = () => { open(); focusDetail(); };
  localise(byId('trainingLanguage').value==='zh');
  return {localise, updateClips, suggest};
};
