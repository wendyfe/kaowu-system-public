const graduateManager = (() => {
    const el = id => document.getElementById(id);
    const fields = el('gradFilters').elements;
    const editor = el('gradEditor');
    const groupKeys = ['education_level', 'college', 'major'];
    let labels = {}, batches = [], editing, files = [], checked, revision = 0, listRequest = 0;
    const node = (tag, text, css) => {
        const result = document.createElement(tag);
        if (text != null) result.textContent = text;
        if (css) result.className = css;
        return result;
    };
    function notice(text, type = 'danger') {
        const box = el('gradMessage');
        box.hidden = !text;
        box.className = 'alert alert-' + type;
        box.textContent = text;
        if (text) box.scrollIntoView({block:'nearest'});
    }
    function run(fn) {
        return async event => {
            event?.preventDefault();
            const button = event?.currentTarget;
            if (button?.tagName === 'BUTTON') button.disabled = true;
            notice('');
            try { await fn(); }
            catch (err) { notice(err.message); }
            finally { if (button?.tagName === 'BUTTON') button.disabled = false; }
        };
    }
    function button(label, fn, style = 'primary') {
        const b = node('button', label, 'btn btn-sm btn-outline-' + style);
        b.type = 'button';
        b.onclick = run(fn);
        return b;
    }
    function table(headers, rows) {
        const wrap = node('div', null, 'table-responsive');
        if (!rows.length) return node('p', '暂无符合条件的记录', 'text-muted my-3');
        const t = node('table', null, 'table table-hover align-middle small');
        const head = t.createTHead().insertRow();
        headers.forEach(h => head.append(node('th', h, 'text-nowrap')));
        const body = t.createTBody();
        for (const row of rows) {
            const tr = body.insertRow();
            for (const value of row) {
                const td = tr.insertCell();
                if (Array.isArray(value)) {
                    const bar = node('div', null, 'd-flex gap-1 text-nowrap');
                    bar.append(...value);
                    td.append(bar);
                } else td.textContent = value ?? '—';
            }
        }
        wrap.append(t);
        return wrap;
    }
    async function api(path, body, binary = false) {
        const options = {cache: 'no-store', headers: {}};
        if (body) {
            options.method = 'POST';
            options.headers['X-CSRF-Token'] = getCsrf();
            if (body instanceof FormData) options.body = body;
            else {
                options.headers['Content-Type'] = 'application/json';
                options.body = JSON.stringify(body);
            }
        }
        const res = await fetch('/api/tools/graduates/' + path, options);
        if (res.redirected || res.status === 401) throw new Error('登录已失效，请重新登录后重试');
        if (!res.ok) {
            if (res.status === 403) showToolLock();
            const error = await res.json().catch(() => ({}));
            throw new Error(typeof error.detail === 'string' ? error.detail : '请求失败，请检查输入后重试');
        }
        return binary ? res.blob() : res.json();
    }
    function pane(id) {
        notice('');
        document.querySelectorAll('[data-grad-panel]').forEach(p => p.hidden = p.id !== id);
        for (const tab of el('gradTabs').children) tab.classList.toggle('active', tab.dataset.pane === id);
    }
    const values = row => Object.keys(labels).map(k => row[k] || '—');
    const counts = c => `${c.previous} → ${c.total} 人，新增 ${c.added}、更新 ${c.updated}、移除 ${c.removed}，已有学生中专业变化 ${c.majors}、层次变化 ${c.levels}`;
    function clearFilters() {
        fields.term.value = '';
        groupKeys.forEach(k => fields[k].value = '');
    }
    async function overview() {
        const data = await api('overview');
        labels = data.labels;
        batches = data.batches;
        const sum = key => batches.reduce((n,b) => n + b[key], 0);
        const totals = [['已有届别', batches.length], ['毕业生总人次', sum('total')], ['本科', sum('bachelor')], ['专科', sum('junior')]];
        el('gradTotals').replaceChildren(...totals.map(([title,n]) => {
            const col = node('div', null, 'col');
            col.append(node('div', title, 'small text-secondary'), node('strong', n.toLocaleString(), 'fs-4'));
            return col;
        }));
        const grade = fields.grade.value;
        fields.grade.replaceChildren(...batches.map(b => new Option(b.grade, b.grade)));
        if (batches.some(b => b.grade === grade)) fields.grade.value = grade;
        el('gradList').replaceChildren(table(['届别','人数','本科','专科','最近来源','更新时间','操作'], batches.map(b =>
            [b.grade,b.total,b.bachelor,b.junior,b.source,b.time,[
                button('查看', () => { fields.grade.value=b.grade; clearFilters(); return students(); }),
                button('导出', () => exportRows({grade:b.grade}), 'success'),
                button('更新', () => startImport(b.grade), 'secondary'),
                button('删除', () => {
                    const confirm = window.prompt(`将移除 ${b.grade} 的 ${b.total} 人，届别将从累计通过率选项中移除。请输入完整届别名称确认。`);
                    if (confirm !== null) return change({grade:b.grade, action:'删除届别', confirm});
                }, 'danger')
            ]])));
    }
    function filters() {
        return Object.fromEntries(new FormData(el('gradFilters')));
    }
    async function exportRows(query) {
        if (!query.grade) throw new Error('请先选择届别');
        if (!await showConfirm('导出毕业生名单','导出文件包含完整身份证号码，请妥善保管。')) return;
        downloadBlob(await api('students', {...query, export:true}, true), query.grade+'毕业生名单.xlsx');
    }
    async function students(page = 1) {
        pane('gradStudents');
        const request = ++listRequest;
        const grade = fields.grade.value;
        el('gradPaging').replaceChildren();
        el('gradRows').textContent = grade ? '正在加载…' : '暂无届别，请先导入名单。';
        if (!grade) return;
        const data = await api('students', {...filters(), page});
        if (request !== listRequest) return;
        for (const k of groupKeys) {
            const select = fields[k], selected = select.value;
            const options = data.groups[k].filter(([v]) => v).map(([v,n]) => new Option(`${v}（${n}）`,v,false,v===selected));
            select.replaceChildren(new Option('全部'+labels[k],''),...options);
        }
        el('gradRows').replaceChildren(table([...Object.values(labels),'操作'],data.rows.map(r => [...values(r),[
            button('编辑', () => edit(r.id)),
            button('删除', () => change({grade,action:'删除学生',id:r.id,version:r.version}, r.name+' '+r.student_no),'danger')
        ]])));
        const prev = button('上一页', () => students(page-1)), next = button('下一页', () => students(page+1));
        page = data.page;
        prev.disabled = page <= 1;
        next.disabled = page*30 >= data.total;
        el('gradPaging').append(`共 ${data.total} 人 · 第 ${page} 页`,prev,next);
    }
    async function edit(id) {
        const grade = fields.grade.value;
        if (!grade) throw new Error('请先选择届别');
        const {row={},version} = id ? await api('students',{grade,id}) : {};
        editing = {grade,id,version,action:id?'编辑':'新增'};
        el('gradTitle').textContent = grade+' · '+editing.action+'学生';
        el('gradInputs').replaceChildren(...Object.entries(labels).map(([key,title]) => {
            const label = node('label', title, 'col-sm-6');
            const input = node('input', null, 'form-control mt-1');
            input.name = key;
            input.required = ['id_card','name'].includes(key);
            input.value = row[key] || '';
            label.append(input);
            return label;
        }));
        editor.showModal();
    }
    async function change(args, name='') {
        const preview = await api('change',args);
        const message = counts(preview.counts)+'。更改证件号等同移除旧记录并新增。名单变更会影响累计统计，成绩记录不变。';
        if (!await showConfirm(args.grade+' · '+args.action+' '+name, message)) return;
        await api('change',{...args,confirm_version:preview.confirm_version});
        invalidate();
        await overview();
        if (['删除届别','恢复'].includes(args.action)) pane('gradBatches');
        else await students();
        notice('已完成'+args.action+'。'+counts(preview.counts),'success');
    }
    async function history() {
        pane('gradHistory');
        const log = await api('history');
        el('gradLog').replaceChildren(table(['时间','届别','操作','来源','人数变更','恢复'],log.map(h =>
            [h.time,h.grade,h.action,h.source,counts(h.counts),h.recoverable ? [
                button('恢复至操作前', () => change({grade:h.grade,action:'恢复',event:h.id}))
            ] : '—'])));
    }
    function invalidate() {
        revision++;
        checked = null;
        el('gradReview').hidden = true;
        el('gradReview').replaceChildren();
    }
    let target = '';
    function startImport(grade='') {
        pane('gradImport');
        target = grade;
        invalidate();
        files = [];
        el('gradFiles').value = '';
        el('gradMappings').replaceChildren();
        el('gradCheck').disabled = true;
        el('gradMode').value = 'add';
        if (target) notice('正在更新 '+target+'，请核对每个文件的届别。','info');
    }
    function fileData() {
        const form = new FormData();
        for (const file of el('gradFiles').files) form.append('files', file);
        return form;
    }
    async function selectFiles() {
        invalidate();
        const request = revision;
        el('gradMappings').replaceChildren();
        el('gradCheck').disabled = true;
        if (!el('gradFiles').files.length) return;
        const data = await api('columns', fileData());
        if (request !== revision) return;
        files = data.files;
        files.forEach(f => {
            const box = node('div', null, 'border rounded p-3 mb-3');
            box.append(node('strong',f.filename));
            const grid = node('div',null,'row g-2 mt-1');
            const grade = node('input',null,'form-control');
            grade.placeholder = '如 2026届';
            grade.value = f.grade = target || f.grade;
            grade.oninput = () => {f.grade = grade.value.trim(); invalidate();};
            const title = node('label','届别（可修改）','col-12');
            title.append(grade);
            grid.append(title);
            for (const [key,label] of Object.entries(labels)) {
                const column = node('label',label+(key==='id_card'?' *':''),'col-md-4 col-6 small');
                const select = node('select',null,'form-select');
                select.append(new Option('未匹配',''), ...f.columns.map(c => new Option(c,c)));
                select.value = f.mapping[key];
                select.onchange = () => {f.mapping[key]=select.value; invalidate();};
                column.append(select);
                grid.append(column);
            }
            box.append(grid);
            el('gradMappings').append(box);
        });
        el('gradCheck').disabled = false;
    }
    function payload() {
        const data = fileData();
        data.set('configs', JSON.stringify(files.map(({grade,mapping})=>({grade,mapping}))));
        data.set('import_mode', el('gradMode').value);
        return data;
    }
    async function review() {
        invalidate();
        const request = revision;
        const result = await api('precheck',payload());
        if (request !== revision) return;
        checked = result;
        const box = el('gradReview');
        box.hidden = false;
        for (const p of result.previews) {
            box.append(node('h5',p.grade+' · '+p.files+' 个文件，共 '+p.rows+' 行'),
                node('p',counts(p.counts),p.counts.removed?'text-danger fw-bold':'fw-bold'));
            if (p.warnings.length) box.append(node('div',p.warnings.join(' · '),'alert alert-warning'));
            box.append(node('div','入库效果示例（前 3 人）','small text-muted'),
                table(Object.values(labels),p.sample.map(values)));
        }
        const save = button('确认导入',commit);
        save.className = 'btn btn-primary';
        if (!result.previews.some(p => p.counts.added+p.counts.updated+p.counts.removed)) {
            save.disabled = true;
            box.append(node('p','没有需要写入的变化。若需更新已有学生，请切换导入方式后重新预检。'));
        }
        box.append(save);
        box.scrollIntoView({block:'nearest'});
    }
    async function commit() {
        const result = checked;
        if (!result) return;
        const summary = result.previews.map(p => p.grade+' '+counts(p.counts)).join('。');
        if (!await showConfirm('确认写入毕业生名单', summary+'。累计通过率将按新名单计算。') || checked !== result) return;
        const data = payload();
        data.set('token',result.token);
        await api('import',data);
        startImport();
        await overview();
        pane('gradBatches');
        notice('导入完成。'+summary,'success');
    }
    const actions = {gradBatches:()=>pane('gradBatches'),gradStudents:()=>students(),gradImport:()=>pane('gradImport'),gradHistory:history};
    for (const tab of el('gradTabs').children) tab.onclick = run(actions[tab.dataset.pane]);
    el('gradUpload').onclick = run(()=>startImport());
    el('gradCancel').onclick = () => editor.close();
    el('gradAdd').onclick = run(()=>edit());
    el('gradEditForm').onsubmit = run(async () => {
        const row = Object.fromEntries(new FormData(el('gradEditForm')));
        editor.close();
        await change({...editing,row},row.name);
    });
    editor.onclose = () => el('gradInputs').replaceChildren();
    el('gradFilters').onsubmit = run(()=>students());
    fields.grade.onchange = run(()=>{clearFilters(); return students();});
    groupKeys.forEach(k=>fields[k].onchange=run(()=>students()));
    el('gradReset').onclick = run(()=>{clearFilters(); return students();});
    el('gradExport').onclick = run(()=>exportRows(filters()));
    el('gradMode').onchange = invalidate;
    el('gradFiles').onchange = run(selectFiles);
    el('gradCheck').onclick = run(review);
    return {open:run(async () => {pane('gradBatches'); await overview();})};
})();
