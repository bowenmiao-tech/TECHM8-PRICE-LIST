window.initPosTraining = function initPosTraining() {
  const byId = id => document.getElementById(id);
  const video = byId('trainingVideo');
  const status = byId('trainingStatus');
  const list = byId('lessonList');
  const steps = byId('lessonSteps');
  const filter = byId('lessonFilter');
  const search = byId('lessonSearch');
  const previous = byId('previousLesson');
  const next = byId('nextLesson');
  const language = byId('trainingLanguage');
  const help = byId('practiceNote').textContent;
  const base = './assets/pos-training/';
  let lessons, matches, current, find, stepIndex = -1, loading = false;
  let zh = language.value === 'zh';
  const title = l => zh ? l.zh : l.title;
  const groupTitle = l => l.group[zh ? 1 : 0];
  const instruction = step => zh ? step.cn : step.en;
  const number = lesson => String(lessons.indexOf(lesson)+1).padStart(2,'0');
  const time = secs => Math.floor(secs/60) + ':' + String(Math.floor(secs%60)).padStart(2,'0');
  function node(tag, text, className) {
    const el = document.createElement(tag);
    el.textContent = text;
    if (className) el.className = className;
    return el;
  }

  const back = byId('backToIssue');
  function chooseCategory(training, trouble = false) {
    byId('repairGuides').hidden = training || trouble;
    byId('troubleshooting').hidden = !trouble;
    byId('troubleBtn').setAttribute('aria-pressed', String(trouble));
    byId('training').hidden = !training;
    byId('trainingBtn').setAttribute('aria-pressed', String(training));
    byId('repairGuidesBtn').setAttribute('aria-pressed', String(!training && !trouble));
    if (!training) {
      video.pause();
      back.hidden = true;
      if (!trouble) return;
    }
    if (lessons && training && !current) select(matches[0] || lessons[0]);
    if (lessons || loading) return;
    loading = true;
    if (trouble) issues.updateClips();
    status.hidden = false;
    status.textContent = 'Loading lessons…';
    const script = document.createElement('script');
    script.src = base + 'courses.js';
    script.onload = () => {
      const captures = (window.posCourses || []).filter(l => l.source === 'pos-screencast');
      loading = false;
      if (!captures.length) {
        status.textContent = 'No screen recordings are available yet. You can practise with fictional data in DEMO.';
        issues.updateClips();
        script.remove();
        return;
      }
      lessons = captures;
      find = window.createTrainingSearch(lessons);
      status.hidden = true;
      byId('trainingLayout').hidden = false;
      localise();
      issues.updateClips();
      if (!byId('training').hidden) select(matches[0] || lessons[0]);
    };
    script.onerror = () => {
      loading = false;
      status.replaceChildren('The lesson list could not load. ', node('button','Try again'));
      status.lastChild.onclick = () => chooseCategory(true);
      issues.updateClips();
      script.remove();
    };
    document.head.append(script);
  }

  function localise() {
    const selected = filter.value;
    const minutes = Math.max(1, Math.round(lessons.reduce((sum,l) => sum+l.seconds,0)/60));
    byId('trainingSummary').textContent = zh
      ? lessons.length + ' 节 · 约 ' + minutes + ' 分钟。POS 操作实录，使用测试数据。点下方中文步骤可跳转。'
      : lessons.length + ' lessons · ' + minutes + ' min. POS screen recordings with test data. Select a step to jump to it.';
    byId('practiceNote').textContent = zh
      ? '点击 Practice in DEMO，用虚构资料练习卖数据线、编辑客户或更新维修备注。收款是模拟的，线上服务、上传、调拨和打印不可用。'
      : help;
    search.placeholder = zh ? '搜索功能，如补尾款、换货' : 'Search, e.g. refund or reprint';
    const groups = new Map(lessons.map(l => [l.group[0], groupTitle(l)]));
    filter.replaceChildren(new Option(zh ? '所有分类' : 'All topics',''));
    for (const [key,name] of groups) filter.append(new Option(name,key));
    filter.value = selected || '';
    renderList();
    if (current) renderSteps();
  }

  function renderList() {
    if (!lessons) return;
    const searching = Boolean(search.value.trim());
    const results = find(search.value, filter.value);
    matches = results.map(r=>r.lesson);
    const summary = byId('searchSummary');
    summary.hidden = !searching;
    summary.textContent = !searching ? '' : zh
      ? '找到 ' + matches.length + ' 节课，点击可从相关步骤播放'
      : matches.length + (matches.length===1?' lesson':' lessons') + ' · Select to play from the matching step';
    issues.suggest(filter.value ? '' : search.value);
    list.replaceChildren();
    let group;
    for (const {lesson,step} of results) {
      if (!searching && group !== lesson.group[0]) {
        group = lesson.group[0];
        list.append(node('h4', groupTitle(lesson)));
      }
      const button = node('button','');
      button.type = 'button';
      button.dataset.lesson = lesson.id;
      const at = lesson.steps[step].at;
      button.append(node('span',number(lesson),'lesson-number'),node('span',title(lesson)),node('time',searching ? '▶ '+time(at) : time(lesson.seconds)));
      if (searching) {
        button.dataset.step = String(step+1);
        button.append(node('span',(zh?'第 '+(step+1)+' 步':'Step '+(step+1))+' · '+instruction(lesson.steps[step]),'result-step'));
      }
      button.onclick = () => {
        select(lesson,true);
        if(searching) steps.children[step].click();
      };
      list.append(button);
    }
    if (!matches.length) {
      const reset = node('button',zh ? '无匹配结果，清空筛选' : 'No lessons found. Clear filters');
      reset.onclick = () => { filter.value=''; search.value=''; renderList(); };
      list.append(reset);
    }
    list.scrollTop = 0;
    updateNavigation();
  }

  function updateNavigation() {
    const index = matches.indexOf(current);
    previous.disabled = index <= 0;
    next.disabled = index >= matches.length-1;
    for (const button of list.querySelectorAll('[data-lesson]')) {
      button.setAttribute('aria-current',String(button.dataset.lesson === current?.id));
    }
  }

  function select(lesson, focus = false) {
    if (lesson !== current) {
      video.pause();
      current = lesson;
      byId('videoError').hidden = true;
      video.poster = base + lesson.id + '.jpg';
      video.src = base + lesson.id + '.webm';
      renderSteps();
      updateNavigation();
    }
    if (focus) {
      const active = list.querySelector('[aria-current="true"]');
      if (active) {
        const row = active.getBoundingClientRect(), pane = list.getBoundingClientRect();
        if (row.top < pane.top || row.bottom > pane.bottom) list.scrollTop += row.top-pane.top-6;
      }
      byId('lessonTitle').focus({preventScroll:true});
      (back.hidden ? byId('lessonTitle') : back).scrollIntoView({block:'start'});
    }
  }

  // Inline instructions remain visible below the player. Native captions
  // keep the same guidance available when the video goes full screen.
  const captions = window.VTTCue && video.addTextTrack?.('captions','POS Training');
  function loadCaptions() {
    if (!captions) return;
    const enabled = captions.mode === 'showing';
    captions.mode = 'hidden';
    for (const cue of Array.from(captions.cues || [])) captions.removeCue(cue);
    current.steps.forEach((step,index) => {
      const end = current.steps[index+1]?.at ?? current.seconds;
      captions.addCue(new window.VTTCue(step.at,end,instruction(step)));
    });
    captions.mode = enabled ? 'showing' : 'hidden';
  }
  if (captions) {
    let beforeFullscreen;
    const fullscreen = active => {
      if (active && !beforeFullscreen) {
        beforeFullscreen = captions.mode;
        captions.mode = 'showing';
      } else if (!active && beforeFullscreen) {
        captions.mode = beforeFullscreen;
        beforeFullscreen = null;
      }
    };
    document.addEventListener('fullscreenchange',()=>fullscreen(document.fullscreenElement === video));
    video.addEventListener('webkitbeginfullscreen',()=>fullscreen(true));
    video.addEventListener('webkitendfullscreen',()=>fullscreen(false));
  }
  function renderSteps() {
    loadCaptions();
    byId('lessonTitle').textContent = number(current)+'  '+title(current);
    const check = byId('lessonCheck');
    const prompt = window.posChecks?.[current.id];
    const question = prompt && current.steps[prompt[0]-1] ? prompt : null;
    check.open = false;
    check.hidden = !question;
    if (question) {
      const target = question[0]-1;
      check.querySelector('summary').textContent = zh ? '自测 · '+question[2] : 'Quick check · '+question[1];
      check.querySelector('p').textContent = instruction(current.steps[target]);
      const replay = check.querySelector('button');
      replay.textContent = (zh ? '回看 ' : 'Replay at ')+time(current.steps[target].at);
      replay.onclick = () => steps.children[target].click();
    }
    steps.replaceChildren();
    current.steps.forEach((step,index) => {
      const button = node('button','');
      button.type = 'button';
      button.append(node('time',time(step.at)),node('span',instruction(step)));
      button.onclick = () => {
        highlight(index);
        if (video.error) return;
        video.currentTime = step.at;
        video.play().catch(() => {}); // Native controls remain available if autoplay is blocked.
        video.scrollIntoView({block:'nearest'});
      };
      steps.append(button);
    });
    stepIndex = -1;
    syncStep();
  }

  function highlight(index) {
    if (index === stepIndex) return;
    if (stepIndex >= 0) steps.children[stepIndex].removeAttribute('aria-current');
    stepIndex = index;
    steps.children[index].setAttribute('aria-current','step');
    byId('currentInstruction').textContent = (index+1)+' / '+current.steps.length+'   ·   '+instruction(current.steps[index]);
  }
  function syncStep() {
    if (!current) return;
    let i = 0;
    while (i+1 < current.steps.length && current.steps[i+1].at <= video.currentTime) i++;
    highlight(i);
  }
  const guidesReady = Boolean(window.initTroubleshooting && window.posIncidents);
  byId('troubleBtn').hidden = !guidesReady;
  const issues = guidesReady ? window.initTroubleshooting({
    byId, node, time, instruction, getLessons: () => lessons, isLoading: () => loading,
    open: () => chooseCategory(false,true),
    watch(lesson,step) {
      search.value = filter.value = '';
      renderList();
      chooseCategory(true);
      back.hidden = false;
      select(lesson,true);
      steps.children[step].click();
    }
  }) : {updateClips(){}, suggest(){}, localise(){}};
  function changeLanguage() {
    language.value = byId('issueLanguage').value = this.value;
    zh = language.value==='zh';
    issues.localise(zh);
    if (lessons) localise();
  }
  language.onchange = byId('issueLanguage').onchange = changeLanguage;
  search.oninput = filter.onchange = renderList;
  search.onkeydown = event => {
    if (event.key==='Enter' && !event.isComposing && search.value.trim()) {
      event.preventDefault();
      const result = list.querySelector('[data-lesson]');
      if (result) result.click();
      else if (!byId('relatedIssues').hidden) byId('relatedIssues').click();
    }
  };
  previous.onclick = () => select(matches[matches.indexOf(current)-1],true);
  next.onclick = () => select(matches[matches.indexOf(current)+1],true);
  byId('trainingBtn').onclick = () => { back.hidden = true; chooseCategory(true); };
  byId('troubleBtn').onclick = () => chooseCategory(false,true);
  byId('repairGuidesBtn').onclick = () => chooseCategory(false);
  video.ontimeupdate = video.onseeked = syncStep;
  video.onerror = () => {
    const error = byId('videoError');
    error.hidden = false;
    error.textContent = zh ? '无法播放视频。请查看下方完整步骤，或使用支持 WebM 的浏览器。'
      : 'Video unavailable. Read the complete steps below or use a browser with WebM support.';
  };
  document.addEventListener('visibilitychange', () => { if (document.hidden) video.pause(); });
  // The POS hides the tool iframe when returning to a sale without unloading it.
  if (window.location?.hash === '#training') chooseCategory(true);
  if (guidesReady && window.location?.hash === '#troubleshooting') chooseCategory(false,true);
  if (window.frameElement && window.IntersectionObserver) {
    new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) video.pause();
    }).observe(document.documentElement);
  }
};
