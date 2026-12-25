(() => {
    const by = id => document.getElementById(id);
    const icons = {
        play: 'M5 4h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Zm5 5 5 3-5 3Z',
        quiz: 'M9 5H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-3M9 3h6v4H9zM8 14l3 3 5-6',
        desk: 'M3 4h18v12H3zM12 4v12M3 10h18M8 20h8m-4-4v4',
        chart: 'M4 4v16h17M9 15v-4m5 4V5m5 10V8',
        folder: 'M3 7a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Zm0 4h18',
        print:'M6 9V3h12v6M6 17H3V9h18v8h-3M6 14h12v7H6z'
    };
    const make = (tag, cls, label='') => {
        const el = document.createElement(tag);
        el.className = cls;
        el.textContent = label;
        return el;
    };
    const seat = by('toolSeatLabelsForm')?.elements;
    const roster = () => seat.content_mode.value === 'roster';
    const summaries = {
        filters: () => by('examStatus').selectedOptions[0].text + (by('examSearch').value.trim() ? ' · 已搜索' : ''),
        publish: () => by('addRecruitForm').elements.exam_name.value.trim() ? '填写中' : '',
        exams: () => by('examSummary').textContent,
        register: () => by('examSelect').selectedOptions[0]?.textContent || '',
        learning: () => '学习进度 ' + by('progressBar').textContent,
        classroomImport: () => by('importFile').files[0]?.name || 'Excel',

        videos: () => {
            const source = by('videoAdmin').querySelectorAll('select')[1];
            const video = by('videoAdmin').querySelector('video');
            return !source ? '' : video.hidden ? '未配置视频' : source.selectedOptions[0]?.text.replace(/^\d+ · /,'') || '未选择视频';
        },
        questions: () => by('trainingQuestionTable').tBodies[0].rows.length + ' 道题' +
            (by('trainingQuestionPrompt').value || by('trainingQuestionTrigger').value ? ' · 编辑中' : ''),
        progress: () => by('trainingCompleted').textContent + ' / ' + by('trainingTotal').textContent + ' 人完成',
        layout: () => (roster() ? '带考生信息' : '仅座位编号') + (seat.layout_mode.value==='stack_cut' ? ' · 裁切成叠' : ' · 独立分页'),
        rooms: () => (roster() ? (by('seatRosterFile').files[0]?.name || '待上传名单') :
            (seat.num_rooms.value ? seat.num_rooms.value+' 个考场' : '待填考场数')) + ' · 每场 ' + (seat.num_seats.value || '—') + ' 人',
        print: () => by('seatEstimate').textContent.match(/^预计打印 \d+ 页/)?.[0] || '等待参数',
        upload: () => '已选 ' + [...by('toolInvigilatorForm').querySelectorAll('[type=file]')].filter(f=>f.files.length).length + ' / 2 份文件',
        rules: () => document.querySelectorAll('.invigilator-rule').length + ' 项规则',
        results: () => by('invigilatorResult').classList.contains('d-none') ? '待生成' : '已生成'
    };
    const observe = (node, callback, options={childList:true,subtree:true,characterData:true}) =>
        new MutationObserver(callback).observe(node, options);

    function mount(stack) {
        const sections = stack.querySelectorAll(':scope > [data-fold]');
        if (!sections.length || sections[0].querySelector(':scope > .fold-heading')) return;
        const bar = make('div','fold-bar');
        const actions = make('div','fold-actions');
        const expand = make('button','fold-bulk','全部展开');
        const collapse = make('button','fold-bulk','全部收起');
        expand.type = collapse.type = 'button';
        actions.append(expand,collapse);
        bar.append(make('span','',stack.dataset.stack), actions);
        if (sections.length > 1 && stack.dataset.stack) stack.prepend(bar);
        const units = [];
        const update = () => {
            expand.disabled = units.every(u => u.open());
            collapse.disabled = units.every(u => !u.open());
        };
        for (const section of sections) {
            const {fold, title, icon} = section.dataset;
            const key = 'kaowu.fold.v1.' + fold;
            const heading = make('h3','fold-heading');
            const button = make('button','fold-trigger');
            const summary = make('span','fold-summary');
            const body = make('div','fold-body');
            const inner = make('div','fold-inner');
            const content = make('div','fold-content');
            button.type = 'button';
            body.id = 'fold-' + fold;
            button.setAttribute('aria-controls', body.id);
            button.setAttribute('aria-label',title);
            const badge = make('span','fold-icon');
            // All paths are local constants.
            badge.innerHTML = '<svg viewBox="0 0 24 24" width="21" height="21" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true"><path d="'+icons[icon]+'"/></svg>';
            button.append(badge, make('span','fold-name',title), summary, make('span','fold-arrow'));
            heading.append(button);
            content.append(...section.childNodes);
            inner.append(content);
            body.append(inner);
            section.append(heading,body);
            const open = () => section.classList.contains('is-open');
            function set(value, save=true) {
                const changed = open() !== value;
                section.classList.toggle('is-open',value);
                button.setAttribute('aria-expanded',String(value));
                body.inert = !value;
                if (!value) body.querySelector('video')?.pause();
                if (save) {
                    try { localStorage.setItem(key, String(value)); } catch {}
                    update();
                    if (changed) section.dispatchEvent(new CustomEvent('foldchange',{detail:value}));
                }
            }
            let initial = !section.hasAttribute('data-closed');
            try { initial = (localStorage.getItem(key) ?? String(initial)) === 'true'; } catch {}
            set(initial,false);
            units.push({open,set});
            button.onclick = () => set(!open());
            section.addEventListener('foldopen', () => {
                set(true);
                queueMicrotask(refresh);
            });
            section.addEventListener('foldclose', () => set(false));
            section.addEventListener('invalid', () => set(true), true);
            const refresh = () => {
                const next = summaries[fold]?.() ?? section.dataset.summary ??
                    (stack.id === 'toolHome' ? content.querySelectorAll('.tool-tile').length + ' 个工具' : '');
                if (summary.textContent !== next) summary.textContent = next;
            };
            refresh();
            if (summaries[fold]) {
                const source = stack.id === 'toolSeatLabelsForm' ? stack : section;
                source.addEventListener('input',refresh);
                source.addEventListener('change',refresh);
                source.addEventListener('reset',() => queueMicrotask(refresh));
                observe(content,refresh);
                if (fold === 'results') observe(by('invigilatorResult'),refresh,{attributes:true,attributeFilter:['class']});
            }
        }
        expand.onclick = () => units.forEach(unit => unit.set(true));
        collapse.onclick = () => units.forEach(unit => unit.set(false));
        update();
    }

    // Dynamic lists can mount after the page has loaded.
    window.kaowuFolds = {mount};
    document.querySelectorAll('[data-stack]').forEach(mount);

    function reveal(id) {
        by(id).dispatchEvent(new Event('foldopen',{bubbles:true}));
    }
    const query = by('myRegForm');
    if (query) {
        const jump = () => {
            if (location.hash !== '#myRegForm') return;
            reveal('myRegForm');
            query.closest('[data-fold]').scrollIntoView({block:'start'});
            by('myStudentId').focus({preventScroll:true});
        };
        window.addEventListener('hashchange',jump);
        document.querySelector('a[href="#myRegForm"]').addEventListener('click',jump);
        observe(by('myList'), () => reveal('myRegForm'));
        // The stack is still hidden until the parser passes this script.
        document.addEventListener('DOMContentLoaded',jump,{once:true});
    }
    if (!seat) return;
    for (const id of ['passRateResult','singleExamResult','studentScoreResult']) {
        observe(by(id), () => {
            if (by(id).textContent.trim() && !by(id).hidden) reveal(id);
        }, {childList:true,subtree:true,attributes:true,attributeFilter:['hidden']});
    }
    observe(by('invigilatorResult'), () => {
        if (!by('invigilatorResult').classList.contains('d-none')) reveal('invigilatorResult');
    }, {attributes:true,attributeFilter:['class']});
    observe(by('seatPrecheckResult'), () => {
        if (!by('seatPrecheckResult').classList.contains('d-none')) reveal('seatPrecheckResult');
    }, {attributes:true,attributeFilter:['class']});
    observe(by('seatEstimate'), () => {
        if (by('seatEstimate').textContent.startsWith('预计打印')) reveal('seatEstimate');
    });
    by('seatContentRoster').addEventListener('change', () => reveal('seatRosterFields'));
    function openTab() {
        if (['#training','#tools','#classroom','#recruit'].includes(location.hash)) by(location.hash.slice(1)+'-tab').click();
    }
    window.addEventListener('hashchange',openTab);
    // Bootstrap and the tab-specific handlers load after the cards.
    document.addEventListener('DOMContentLoaded',openTab,{once:true});
})();
