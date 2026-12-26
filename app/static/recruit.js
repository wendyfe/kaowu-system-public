const kw = (() => {
    const by = id => document.getElementById(id);
    const panel = by('workspace'), entry = by('entry');
    const [header, filters, main] = panel.children;
    entry.addEventListener('close', () => { if (!entry.open) entry.replaceChildren(); });
    panel.addEventListener('close', () => {
        if (!panel.open) {
            header.replaceChildren();
            filters.replaceChildren();
            main.replaceChildren();
            panel.oncancel = null;
        }
    });
    const el = KaowuUI.node;
    function btn(label, fn, style = 'outline-primary') {
        const b = el('button', label, 'btn btn-sm btn-' + style);
        b.type = 'button';
        b.onclick = async () => {
            b.disabled = true;
            try { await fn(); } catch (err) { showToast(err.message,'danger'); }
            finally { b.disabled = false; }
        };
        return b;
    }
    function select(items, fn, value) {
        const node = el('select', '', 'form-select form-select-sm');
        for (const opt of items) node.add(Array.isArray(opt) ? new Option(opt[1], opt[0]) : new Option(opt, opt));
        if (value !== undefined) node.value = value;
        node.onchange = () => fn(node.value);
        return node;
    }
    function input(hint, fn) {
        const n = el('input', '', 'form-control form-control-sm');
        n.placeholder = hint;
        n.oninput = () => fn(n.value);
        return n;
    }
    async function api(url, body, method = 'POST') {
        const opts = body ? {method, headers:{'X-CSRF-Token':getCsrf()}, body} : {};
        if (body && !(body instanceof FormData)) {
            opts.headers['Content-Type'] = 'application/json';
            opts.body = JSON.stringify(body);
        }
        const res = await fetch(url, {...opts, cache:'no-store'});
        const data = await res.json().catch(() => null);
        if (!res.ok || !data) throw Error(data?.detail || '操作失败，请检查登录状态或文件大小');
        return data;
    }
    function open(title, allowClose = () => true) {
        panel.oncancel = e => { e.preventDefault(); close(); };
        const close = async () => { if (await allowClose()) panel.close(); };
        header.replaceChildren(btn('← 返回', close, 'light'), el('strong', title));
        filters.replaceChildren();
        main.className = '';
        main.replaceChildren();
        if (!panel.open) panel.showModal();
        panel.scrollTop = 0;
    }
    function form(title, submit, caption = '保存') {
        const f = el('form'), footer = el('footer');
        f.autocomplete = 'off';
        const save = el('button', caption, 'btn btn-primary');
        footer.append(btn('取消', () => entry.close(), 'light'), save);
        const error = el('div', '', 'alert alert-danger wide mb-0');
        error.setAttribute('role', 'alert');
        error.hidden = true;
        const heading = el('h4', title);
        heading.id = 'entryTitle';
        entry.setAttribute('aria-labelledby', heading.id);
        f.append(heading, footer);
        f.onsubmit = async e => {
            e.preventDefault();
            save.disabled = true;
            error.hidden = true;
            try {
                if (await submit(Object.fromEntries(new FormData(f)), f) === false) return;
                entry.close();
            } catch (err) {
                error.textContent = err.message;
                error.hidden = false;
                footer.before(error);
                error.scrollIntoView({block:'nearest'});
            } finally { save.disabled = false; }
        };
        entry.replaceChildren(f);
        entry.showModal();
        return (name, title, value = '', type = 'text', required = true) => {
            const label = el('label', title);
            const node = Array.isArray(type) ? select(type, () => {}) : el(type === 'textarea' ? 'textarea' : 'input', '', 'form-control');
            if (node.tagName === 'INPUT') node.type = type;
            if (type === 'textarea') { node.rows = 7; label.className = 'wide'; }
            node.name = name;
            node.required = required;
            node.value = value;
            label.append(node);
            footer.before(label);
            return node;
        };
    }
    const path = id => '/api/recruit/' + id;
    async function person(exam, action, old, plan, refresh) {
        const replace = action === 'replace', edit = action === 'edit';
        const source = edit ? old : {};
        const next = form(replace ? '替换 ' + old.name + ' · 保留组别与职务' : edit ? '编辑 ' + old.name : '补录人员', async data => {
            const successor = Number(data.successor);
            if (edit && (data.name!==old.name || data.student_id!==old.student_id) &&
                !await showConfirm('更正人员信息','仅限纠正本人信息，原有银行卡和培训记录将保留。若人员变更请取消并使用换人。确认纠正？')) return false;
            if (replace && !await showConfirm('确认替换',successor ? '原成员退出，已有人员接替，正式名单减少一人。确认交接所有职务？' :
                '原成员退出，新成员接替其分组及职务，人数不变。确认替换？', true)) return false;
            data.has_experience = data.experience === '有';
            await api(path(exam.id) + '/people', {action, id:old?.id, rows:[data], successor, base:plan});
            await refresh();
            loadRecruitList();
        }, replace ? '确认替换' : '保存');
        if (replace) {
            const occupied = new Set([old.id, plan.general_supervisor_id, ...plan.groups.flatMap(g => g.member_ids), ...plan.supervisors.map(s => s.registration_id)]);
            const choices = plan.registrations.filter(r => !occupied.has(r.id)).map(r => [r.id, r.name + ' ' + r.student_id]);
            const mode = next('successor', '接替人员', '', [['','录入新人'], ...choices],false);
            mode.parentNode.className = 'wide';
            mode.onchange = () => {
                for (const field of mode.form.querySelectorAll('label:not(.wide)')) {
                    field.hidden = field.lastChild.disabled = !!mode.value;
                }
            };
        }
        next('name','姓名',source.name);
        next('student_id','学号',source.student_id).pattern = '[0-9]{8}';
        next('gender','性别',source.gender,['男','女']);
        next('experience','考务经验',edit ? source.has_experience ? '有' : '无' : '', ['有','无']);
        next('phone','手机号',source.phone).pattern = '[0-9]{11}';
        next('qq','QQ号',source.qq).pattern = '[0-9]+';
        next('bank_account',edit ? '新卡号（留空保留原卡）' : '银行卡号','', 'text', !edit);
        next('repeat','再次输入卡号','','text',!edit);
        next('bank_name','开户网点全称','','text',!edit);
        next('note','备注',source.note,'text',false);
        if (edit && source.masked) entry.querySelector('footer').before(el('p',source.bank_name + ' ' + source.masked));
    }
    async function roster(exam) {
        const url = path(exam.id);
        const [rows, plan] = await Promise.all([api(url+'/registrations'), api(url+'/manual-grouping-data')]);
        const grouped = new Set(plan.groups.flatMap(g => g.member_ids));
        open(exam.exam_name + ' · 人员名单');
        const refresh = () => roster(exam);
        const chosen = new Set(), stats = el('p'), bar = el('div','','kwbar');
        let page = 1;
        const size = 50;
        function filter() { page = 1; render(); }
        const search = input('姓名、学号、手机号', filter);
        const options = [
            ['性别','男','女'], ['经验','有经验','无经验'], ['培训','已完成','未完成'],
            ['安排','已分组','未分组'], ['收款','已填写','待补填']
        ].map(items => select(items, filter));
        const matches = r => [r.gender,r.has_experience?'有经验':'无经验',r.is_completed?'已完成':'未完成',
            grouped.has(r.id)?'已分组':'未分组',r.payment_completed?'已填写':'待补填'];
        let visible;
        const selected = () => rows.filter(r => chosen.has(r.id));
        const count = el('span');
        function update() { count.textContent = '跨页共选 ' + chosen.size + ' 人'; }
        function render() {
            visible = rows.filter(r => [r.name,r.student_id,r.phone].some(v => v.includes(search.value.trim())) &&
                matches(r).every((v,i) => !options[i].selectedIndex || options[i].value === v));
            const total = fn => visible.filter(fn).length;
            stats.textContent = `显示 ${visible.length} / ${rows.length} 人　男 ${total(r=>r.gender==='男')}　女 ${total(r=>r.gender==='女')}　有经验 ${total(r=>r.has_experience)}　未完成培训 ${total(r=>!r.is_completed)}　收款待补填 ${total(r=>!r.payment_completed)}`;
            const table = el('table','','table table-hover align-middle');
            const head = table.createTHead().insertRow(), body = table.createTBody();
            const all = el('input');
            all.type = 'checkbox';
            all.setAttribute('aria-label','选择本页全部人员');
            const current = visible.slice((page-1)*size,page*size);
            all.checked = current.length > 0 && current.every(r => chosen.has(r.id));
            all.onchange = () => { current.forEach(r => all.checked ? chosen.add(r.id) : chosen.delete(r.id)); render(); };
            head.insertCell().append(all);
            for (const h of ['姓名','学号','性别','手机号','QQ','经验','培训','收款','备注','操作']) head.append(el('th',h));
            for (const r of current) {
                const row = body.insertRow(), check = el('input');
                check.type='checkbox';
                check.setAttribute('aria-label','选择 '+r.name);
                check.checked=chosen.has(r.id);
                check.onchange=()=>{check.checked ? chosen.add(r.id) : chosen.delete(r.id); update(); all.checked=current.every(x=>chosen.has(x.id));};
                row.insertCell().append(check);
                for (const v of [r.name,r.student_id,r.gender,r.phone,r.qq,r.has_experience?'有':'无']) row.insertCell().textContent=v;
                row.insertCell().append(KaowuUI.trainingBadge(r));
                row.insertCell().textContent = r.masked || '待补填';
                row.insertCell().textContent = r.note || '';
                row.insertCell().append(btn('编辑',()=>person(exam,'edit',r,plan,refresh),'light'),btn('换人',()=>person(exam,'replace',r,plan,refresh)));
            }
            main.replaceChildren(table);
            pages.replaceChildren(KaowuUI.pager(page,size,visible.length,value=>{
                page=value;
                render();
                main.scrollTop=0;
            }));
            update();
        }
        function copy(key) {
            if (!chosen.size) throw Error('请先勾选人员');
            return navigator.clipboard.writeText(selected().map(r=>r[key]).join('\n'));
        }
        function batch() {
            const add = form('从 Excel 粘贴人员', async data => {
                const people = data.lines.trim().split(/\r?\n/).map((line,i) => {
                    const [name,student_id,gender,phone,qq,exp,bank_account,bank_name,repeat] = line.split('\t').map(v=>v.trim());
                    if (!['有','无'].includes(exp)) throw Error('第 '+(i+1)+' 行经验应为有或无');
                    return {name,student_id,gender,phone,qq,has_experience:exp==='有',bank_account,bank_name,repeat};
                });
                await api(url+'/people',{action:'add',rows:people});
                await refresh(); loadRecruitList();
            });
            add('lines','每行依次为姓名、学号、性别、手机号、QQ、经验（有/无）、卡号、开户网点、再次输入卡号。不要表头，数字列用文本格式。','','textarea');
        }
        header.append(btn('补录',()=>person(exam,'add',null,plan,refresh)),btn('批量导入',batch),
            btn('导出名单',async ()=>{
                if (!await showConfirm('导出名单',(chosen.size?'仅导出勾选的 '+chosen.size+' 人':'导出完整人员名单（不受筛选影响）')+'，含完整银行卡号，请妥善保管。')) return;
                const ids = chosen.size ? '?ids='+[...chosen].join(',') : '';
                const finish = window.auroraBusy?.('正在生成名单');
                try {
                    const response = await fetch('/api/export/'+exam.id+ids);
                    if (!response.ok || !response.headers.get('content-type')?.includes('spreadsheet')) {
                        const error=await response.json().catch(()=>({}));
                        throw Error(error.detail||'导出失败，请检查名单或登录状态');
                    }
                    const warnings = decodeURIComponent(response.headers.get('X-Roster-Warning')||'');
                    if (response.headers.get('X-Roster-Issues')==='1' && !await showConfirm('核对收款资料',warnings+'。建议核对后造工作费，仍要下载？')) return;
                    const link=el('a');
                    link.href=URL.createObjectURL(await response.blob());
                    link.download=exam.exam_name+'-人员信息.xlsx';
                    link.click(); setTimeout(()=>URL.revokeObjectURL(link.href),30000);
                    showToast('人员名单已生成，请妥善保管','success');
                } finally { finish?.(); }
            },'primary'));
        bar.append(search,...options,count,btn('全选筛选结果',()=>{visible.forEach(r=>chosen.add(r.id));render();}),
            btn('清空勾选',()=>{chosen.clear();render();}),btn('复制手机号',()=>copy('phone')),btn('复制QQ',()=>copy('qq')),btn('移除',async()=>{
            if (!chosen.size || !await showConfirm('移除人员','移除已选 '+chosen.size+' 人及其培训和收款资料？',true)) return;
            await api(url+'/people',{action:'remove',ids:[...chosen],base:plan});
            await refresh(); loadRecruitList();
        },'outline-danger'));
        const controls = el('section');
        Object.assign(controls.dataset,{fold:'rosterFilters',title:'名单筛选与批量操作',icon:'quiz'});
        controls.append(bar);
        const pages = el('div');
        filters.append(controls,stats,pages);
        window.kaowuFolds?.mount(filters);
        render();
    }
    return {by,el,btn,select,input,api,open,form,header,filters,main,person,roster,path};
})();

function filterExams(list) {
    examMenu.close();
    const status=kw.by('examStatus').value, q=kw.by('examSearch').value.trim().toLowerCase();
    kw.by('examReset').hidden = !status && !q;
    const rows=list.filter(x=>x.exam_name.toLowerCase().includes(q) && (status ? status==='全部'||x.status===status : !x.archived));
    const sum=fn=>rows.reduce((s,r)=>s+fn(r),0);
    const scope = (status || '当前考试') + (q ? ' · 搜索结果' : '');
    kw.by('examSummary').textContent=scope+' '+rows.length+' 场 · 已报名 '+sum(r=>r.registered)+' 人 · 在招剩余 '+
        sum(r=>r.status==='进行中'?Math.max(0,r.need_num-r.registered):0)+' 个名额';
    return rows;
}
function applyExamFilters() {
    if (window.latestRecruitList) renderRecruitList(window.latestRecruitList);
}
function resetExamFilters() {
    kw.by('examSearch').value='';
    kw.by('examStatus').value='';
    applyExamFilters();
}
kw.by('examSearch').oninput=applyExamFilters;
kw.by('examStatus').onchange=applyExamFilters;
kw.by('examReset').onclick=()=>{
    resetExamFilters();
    kw.by('examSearch').focus();
};
kw.by('examRefresh').onclick=loadRecruitList;

// A single action menu lives outside the scrollable results table. It is
// removed on dismissal so a refresh cannot act on a stale recruitment row.
const examMenu = (() => {
    const paths = {
        '扩招 / 延期': 'M12 7v10M7 12h10 M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0',
        '编辑': 'M14 6l4 4M4 20l5-1L21 7l-4-4L5 15z',
        '复制招募': 'M8 8h12v13H8zM4 16V3h11',
        '操作记录': 'M3 5v5h5M3 10a9 9 0 1 1 1 7M12 7v5l3 2',
        '关闭': 'M9 9v6m6-6v6M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0',
        '开启': 'M10 8l6 4-6 4zM21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0',
        '归档': 'M3 4h18v5H3zM5 9v11h14V9M10 13h4',
        '取消归档': 'M4 13v7h16v-7M12 15V3M7 8l5-5 5 5',
        '删除空项目': 'M3 6h18M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7m4-7v7'
    };
    const popup = kw.el('div', '', 'exam-menu');
    popup.id = 'exam-actions';
    popup.setAttribute('role','menu');
    if (popup.showPopover) popup.popover = 'manual';
    let anchor;
    function close(restore = false) {
        if (!anchor) return;
        const previous = anchor;
        anchor = null;
        previous.setAttribute('aria-expanded','false');
        previous.removeAttribute('aria-controls');
        popup.remove();
        popup.replaceChildren();
        if (restore) previous.focus({preventScroll:true});
    }
    function position() {
        if (!anchor) return;
        if (!anchor.isConnected) return close();
        const rect = anchor.getBoundingClientRect();
        if (rect.bottom <= 0 || rect.top >= innerHeight || rect.width === 0) return close();
        const below = innerHeight - rect.bottom - 16;
        const above = rect.top - 16;
        const flip = below < popup.scrollHeight+2 && above > below;
        popup.style.maxHeight = Math.max(60, flip ? above : below)+'px';
        popup.style.left = Math.max(8, Math.min(rect.right-popup.offsetWidth,
            document.documentElement.clientWidth-popup.offsetWidth-8))+'px';
        popup.style.top = (flip ? rect.top-8-popup.offsetHeight : rect.bottom+8)+'px';
        popup.classList.toggle('above',flip);
    }
    function open(trigger, exam, run, last = false) {
        if (anchor === trigger) return close(true);
        close();
        anchor = trigger;
        trigger.setAttribute('aria-expanded','true');
        trigger.setAttribute('aria-controls',popup.id);
        popup.setAttribute('aria-label',exam.exam_name+'的操作');
        const common = ['复制招募','操作记录'];
        const state = exam.archived ? ['取消归档'] : [exam.active?'关闭':'开启','归档'];
        if (!exam.archived) common.unshift('扩招 / 延期','编辑');
        if (!exam.registered) state.push('删除空项目');
        for (const action of [...common,...state]) {
            if (action === state[0]) popup.append(kw.el('hr'));
            const item = kw.el('button', action);
            item.type = 'button';
            item.tabIndex = -1;
            item.setAttribute('role','menuitem');
            if (action === '删除空项目' || action === '关闭') item.className = 'caution';
            const icon = document.createElementNS('http://www.w3.org/2000/svg','svg');
            const path = document.createElementNS(icon.namespaceURI,'path');
            path.setAttribute('d',paths[action]);
            icon.setAttribute('viewBox','0 0 24 24');
            icon.setAttribute('aria-hidden','true');
            icon.append(path);
            item.prepend(icon);
            item.onclick = () => { close(true); run(action); };
            popup.append(item);
        }
        document.body.append(popup);
        popup.showPopover?.();
        position();
        const items = popup.querySelectorAll('button');
        items[last ? items.length-1 : 0].focus({preventScroll:true});
        popup.scrollTop = last ? popup.scrollHeight : 0;
    }
    popup.onkeydown = event => {
        const items = [...popup.querySelectorAll('button')];
        const index = items.indexOf(document.activeElement);
        if (event.key === 'Tab') return close(true);
        if (event.key === 'Escape') { event.preventDefault(); return close(true); }
        const next = {ArrowDown:index+1,ArrowUp:index-1,Home:0,End:items.length-1}[event.key];
        if (next === undefined) return;
        event.preventDefault();
        items[(next+items.length)%items.length].focus();
    };
    document.addEventListener('pointerdown', e => {
        if (anchor && !popup.contains(e.target) && !anchor.contains(e.target)) close();
    },true);
    document.addEventListener('scroll', e => {
        if (anchor && !popup.contains(e.target)) position();
    },true);
    window.addEventListener('resize',position);
    return {open, close};
})();

function recruitActions(td,x) {
    const {by,btn,el,form,api,path}=kw;
    async function manage(data) {
        await api(path(x.id)+'/manage',data);
        await loadRecruitList();
    }
    const menu=el('button','更多','btn btn-sm btn-light exam-more');
    menu.type='button';
    menu.setAttribute('aria-haspopup','menu');
    menu.setAttribute('aria-expanded','false');
    menu.onclick=()=>examMenu.open(menu,x,run);
    menu.onkeydown=e=>{
        if (e.key==='ArrowDown' || e.key==='ArrowUp') {
            e.preventDefault();
            examMenu.open(menu,x,run,e.key==='ArrowUp');
        }
    };
    async function run(action) {
        try {
            if (action==='操作记录') {
                const events=await api(path(x.id)+'/events');
                kw.open(x.exam_name+' · 最近 200 条操作');
                const labels={add:'补录',edit:'编辑',replace:'换人',original:'原报名编号',person:'报名编号',payment:'填写收款信息',groups:'组数',count:'人数',ids:'报名编号',capacity:'名额',archived:'归档',video:'视频编号'};
                for(const e of events) {
                    const detail=Object.entries(e.detail).filter(([,v])=>v!==null).map(([k,v])=>(labels[k]||k)+' '+(typeof v==='boolean'?v?'是':'否':v)).join('　');
                    kw.main.append(kw.el('p',[e.time,e.actor,labels[e.action]||e.action,detail].join('　')));
                }
                if (!events.length) kw.main.textContent='暂无操作记录';
            }
            if (action==='编辑') openEditPanel(x.id,x.exam_name,x.need_num,x.end_time,x.qq_group,x.has_floor_supervisors,x.training_required);
            if (action==='开启'||action==='关闭') await toggleRecruit(x.id,x.exam_name,action);
            if (action==='删除空项目') await deleteRecruit(x.id,x.exam_name,x.registered);
            if (action.includes('归档') && await showConfirm(action,action+'后报名保持关闭，确定继续？')) await manage({archive:!x.archived});
            if (action==='扩招 / 延期') {
                const add=form('扩招或延期 · 有余量时重新开放报名',d=>manage({extra:Number(d.extra),end:d.end}));
                add('extra','追加名额','0','number').min=0;
                add('end','新截止时间',x.end_time?.replace(' ','T')||'','datetime-local',false);
            }
            if (action==='复制招募') {
                if (hasPublishDraft() && !await showConfirm('复制招募','复制招募会覆盖当前未发布的内容，确定继续？',true)) return;
                const f=by('addRecruitForm');
                f.elements.exam_name.value=x.exam_name+'（副本）';
                f.elements.need_num.value=x.need_num;
                f.elements.qq_group.value=x.qq_group||'';
                by('publishHasFloorSupervisors').checked=x.has_floor_supervisors;
                by('publishTrainingRequired').checked=x.training_required;
                publishPicker.clear();
                publishSelections=Object.fromEntries(x.classrooms.map(c=>[c.classroom_id,c.exam_mode]));
                updatePublishCount();
                publishTreeReady=false;
                setPublishOpen(true);
            }
        } catch(err) { showToast(err.message,'danger'); }
    }
    td.append(btn('名单',()=>kw.roster(x),'primary'),btn('分组',()=>openPlanner(x)),menu);
}

// Filters and row actions must exist before a cached response can render.
loadRecruitList();
