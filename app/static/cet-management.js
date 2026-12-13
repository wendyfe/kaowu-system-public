const cetManager = (() => {
    const $ = id => document.getElementById(id);
    const filters = $('cetDetailFilters'), upload = $('cetScoreUploadForm'), editor = $('cetEditor');
    const fields = filters.elements;
    const batchFilters = [...$('cetBatchFilters').querySelectorAll('select')];
    const variants = {normal:'正常', delayed:'延考', extra:'加考', other:'其他'};
    const profile = {name:'姓名', student_no:'学号', college:'学院', school_name:'学校名称'};
    const scores = {listening_score:'听力', reading_score:'阅读', writing_score:'写作和翻译', total_score:'总分'};
    let batches = [], editState, review, revision = 0, requestId = 0, saving = false;
    function node(tag, text, css) {
        const element = document.createElement(tag);
        if (text != null) element.textContent = text;
        if (css) element.className = css;
        return element;
    }
    function message(text='', style='danger') {
        const result = $('cetNotice');
        result.hidden = !text;
        result.className = 'alert alert-' + style;
        result.textContent = text;
        if (text) result.scrollIntoView({block:'nearest'});
    }
    function run(fn) {
        return async event => {
            event?.preventDefault();
            message();
            const button = event?.currentTarget;
            if (button?.tagName === 'BUTTON') button.disabled = true;
            try { await fn(button); }
            catch (err) { message(err.message); }
            finally { if (button?.tagName === 'BUTTON') button.disabled = false; }
        };
    }
    function button(text, fn, style='primary') {
        const b = node('button',text,'btn btn-sm btn-outline-'+style);
        b.type = 'button';
        b.onclick = run(fn);
        return b;
    }
    function table(headers, rows) {
        if (!rows.length) return node('p','暂无符合条件的记录','text-muted py-3');
        const wrap = node('div',null,'table-responsive');
        const t = node('table',null,'table table-hover align-middle small');
        const head = t.createTHead().insertRow();
        for (const h of headers) head.append(node('th',h,'text-nowrap'));
        const body = t.createTBody();
        for (const cells of rows) {
            const tr = body.insertRow();
            for (const value of cells) {
                const cell = tr.insertCell();
                if (Array.isArray(value)) {
                    const bar = node('div',null,'d-flex gap-1 text-nowrap');
                    bar.append(...value);
                    cell.append(bar);
                } else if (value instanceof Node) cell.append(value);
                else cell.textContent = value ?? '—';
            }
        }
        wrap.append(t);
        return wrap;
    }
    async function api(path, data, file=false) {
        const options = {cache:'no-store',headers:{}};
        if (data) {
            options.method = 'POST';
            options.headers['X-CSRF-Token'] = getCsrf();
            if (data instanceof FormData) options.body = data;
            else {
                options.headers['Content-Type'] = 'application/json';
                options.body = JSON.stringify(data);
            }
        }
        const res = await fetch('/api/tools/'+path,options);
        if (res.redirected || res.status===401) throw Error('管理员登录已失效，请重新登录');
        if (!res.ok) {
            if (res.status===403) showToolLock();
            const error = await res.json().catch(()=>({}));
            throw Error(typeof error.detail==='string' ? error.detail : '操作失败，请核对输入');
        }
        return file ? res.blob() : res.json();
    }
    function panel(id) {
        message();
        document.querySelectorAll('[data-cet-panel]').forEach(p=>p.hidden=p.id!==id);
        for (const b of $('cetTabs').children) b.classList.toggle('active',b.dataset.panel===id);
    }
    const rate = stats => stats.count ? stats.rate+'%' : '—';
    const impact = c => `${c.before.count} → ${c.after.count} 人，新增 ${c.added}、更新 ${c.updated}（分数变化 ${c.scores}）、移除 ${c.removed}。通过比例 ${rate(c.before)} → ${rate(c.after)}`;
    function setOptions(select, choices, title) {
        const previous = select.value;
        const options = choices.map(([v,label]) => new Option(label,v,false,String(v)===previous));
        if (title) options.unshift(new Option(title,''));
        select.replaceChildren(...options);
    }
    async function overview() {
        const result = await api('cet-data/overview');
        batches = result.score_batches;
        const count = level => batches.reduce((n,b)=>n+(!level || level===b.exam_level ? b.record_count : 0),0);
        const totals = [['考试批次',batches.length],['成绩总人次',count()],['四级人次',count('cet4')],['六级人次',count('cet6')]];
        $('cetTotals').replaceChildren(...totals.map(([label,n])=>{
            const item=node('div',null,'col');
            item.append(node('div',label,'small text-secondary'), node('strong',n.toLocaleString(),'fs-4'));
            return item;
        }));
        const titles=['全部年份','全部学期','全部级别','全部类型'];
        batchFilters.forEach((select,i)=>{
            const k=select.name;
            const choices = new Map(batches.map(b=>[b[k],b[k+'_label'] || b[k]]));
            setOptions(select,[...choices],titles[i]);
        });
        setOptions(fields.batch_id,batches.map(b=>[b.id,b.batch_name+' · '+b.exam_level_label+' · '+b.batch_variant_label]));
        renderBatches();
    }
    function renderBatches() {
        const list = batches.filter(b=>batchFilters.every(f=>!f.value || String(b[f.name])===f.value));
        $('cetScoreBatchList').replaceChildren(table(['批次','级别','类型','记录数','通过人数','通过比例','来源文件','更新时间','操作'],
            list.map(b=>[b.batch_name,b.exam_level_label,b.batch_variant_label,b.record_count,b.pass_count,b.pass_rate+'%',b.source_filenames,b.upload_time,[
                button('查看',()=>{resetFilters(b.id);return details();}),
                button('编辑',()=>edit(b)),
                button('导出成绩',btn=>downloadCetBatch(b.id,btn),'success'),
                button('删除',()=>{
                    const confirm=window.prompt(`将删除 ${b.batch_name} 的全部 ${b.record_count} 条成绩，可能影响累计通过率。请完整输入批次名称。`);
                    if (confirm!==null) return change({batch_id:b.id, action:'删除批次', confirm},b.batch_name);
                },'danger')
            ]])));
    }
    function resetFilters(bid) {
        filters.reset();
        fields.batch_id.value=bid;
        fields.college.value='';
    }
    function query() {
        const data=Object.fromEntries(new FormData(filters));
        if (!data.batch_id) throw Error('请先导入成绩');
        if (data.min && data.max && Number(data.min)>Number(data.max)) throw Error('最低分不能超过最高分');
        data.batch_id=Number(data.batch_id);
        return data;
    }
    async function details(page=1) {
        panel('cetDetails');
        const id=++requestId;
        $('cetRows').replaceChildren();
        $('cetPager').replaceChildren();
        $('cetCount').textContent='';
        const params=query();
        const data=await api('cet-scores/details',{...params,page});
        if (id!==requestId) return;
        setOptions(fields.college,data.colleges.map(v=>[v,v]),'全部学院');
        $('cetCount').textContent=`共 ${data.total} 人 · 分数仅可通过 DBF 更新`;
        const batch=batches.find(b=>b.id===params.batch_id);
        const rows=data.rows.map(r=>{
            const missing=r.total_score==null, passed=!missing && r.total_score>=data.threshold;
            const tag=node('span',missing?'无总分':passed?'通过':'未通过','badge text-bg-'+(missing?'secondary':passed?'success':'warning'));
            return [r.name,r.student_no,r.college,r.ticket_no,r.id_card,r.listening_score,r.reading_score,r.writing_score,r.total_score,tag,
                    [button('更正信息',()=>edit(batch,r))]];
        });
        $('cetRows').append(table(['姓名','学号','学院','准考证号','身份证号','听力','阅读','写作翻译','总分','状态','操作'],rows));
        const prev=button('上一页',()=>details(data.page-1)), next=button('下一页',()=>details(data.page+1));
        prev.disabled=data.page<=1;
        next.disabled=data.page*30>=data.total;
        $('cetPager').append(`第 ${data.page} 页`,prev,next);
    }
    function edit(batch,row) {
        editState={batch,row};
        $('cetEditTitle').textContent=row?'更正考生信息':'编辑批次';
        $('cetEditHint').textContent=row ? `${batch.batch_name} · ${row.ticket_no} · 分数、身份证号和准考证号只读` :
            '调整类型会改变后续导入的匹配批次。修改类型时请一并核对显示名。';
        const values=row || {name:batch.batch_name,variant:batch.batch_variant};
        const labels=row ? profile : {name:'批次显示名',variant:'批次类型'};
        $('cetInputs').replaceChildren(...Object.entries(labels).map(([k,label])=>{
            const field=node('label',label,'col-sm-6');
            const item=k==='variant'?node('select',null,'form-select'):node('input',null,'form-control');
            if (k==='variant') setOptions(item,Object.entries(variants));
            item.name=k;
            item.required=k==='name';
            item.value=values[k] || '';
            field.append(item);
            return field;
        }));
        editor.showModal();
    }
    async function refresh() {
        invalidate();
        for (const id of ['passRateResult','singleExamResult','studentScoreResult']) $(id)?.replaceChildren();
        await overview();
    }
    async function change(args,label) {
        const preview=await api('cet-scores/change',args);
        const hint=args.action==='更正信息'?'更正学号或学院会影响分组统计。':'请核对单次考试和累计通过率的统计范围。';
        if (!await showConfirm(args.action+' · '+label,impact(preview.counts)+'。'+hint)) return;
        await api('cet-scores/change',{...args,confirm_version:preview.confirm_version});
        await refresh();
        if (args.action==='更正信息') await details();
        else panel('cetBatches');
        message('已完成'+args.action+'。'+impact(preview.counts),'success');
    }
    async function log() {
        panel('cetHistory');
        const events=await api('cet-scores/history');
        $('cetLog').replaceChildren(table(['时间','批次','操作','来源','影响','恢复'],events.map(e=>[
            e.time,e.name,e.action,e.source,impact(e.counts),e.recoverable ? [
                button('恢复至操作前',()=>change({action:'恢复',batch_id:e.batch_id,event:e.id},e.name))
            ]:'—'
        ])));
    }
    function invalidate() {
        revision++;
        review=null;
        $('cetCommit').disabled=true;
        $('cetScorePrecheckResult').replaceChildren();
    }
    function payload() {
        const data=new FormData(upload);
        if (!data.get('manual_year')) data.delete('manual_year');
        return data;
    }
    async function precheck() {
        invalidate();
        if (!upload.reportValidity()) return;
        const id=revision;
        const data=await api('cet-scores/precheck',payload());
        if (revision!==id) return;
        review=data;
        const container=$('cetScorePrecheckResult');
        for (const p of data.previews) {
            const card=node('div',null,'border rounded p-3 mb-2');
            card.append(node('h5',p.name),node('div',p.source+' · '+p.incoming+' 条','small text-secondary'),
                        node('div',impact(p.counts),p.counts.removed?'text-danger fw-bold':'fw-bold'));
            const a=p.counts.after;
            card.append(node('div',`预计通过 ${a.passed} 人。上方比例按全部记录计算，按有效总分计算为 ${a.valid_rate}%。`,'small text-muted'));
            if (p.missing || p.manual) card.append(node('div',`无总分 ${p.missing} 条，手动指定批次 ${p.manual} 条`,'text-danger'));
            if (p.conflicts) {
                const box=node('details',null,'mt-2');
                box.append(node('summary',`新旧分数不同 ${p.conflicts} 人，查看前 10 人（仅新增模式保留原分）`));
                box.append(table(['准考证号','科目','库内','文件'],p.examples.flatMap(e=>Object.entries(e.changes).map(
                    ([key,[from,to]])=>[e.ticket,scores[key],from,to]))));
                card.append(box);
            }
            container.append(card);
        }
        $('cetCommit').disabled=!data.previews.some(p=>p.counts.added+p.counts.updated+p.counts.removed);
        if ($('cetCommit').disabled) container.append(node('p','没有需要写入的变更，请核对导入方式。'));
        container.scrollIntoView({block:'nearest'});
    }
    async function commit() {
        const result=review;
        if (!result || saving || $('cetCommit').disabled) return;
        const summary=result.previews.map(p=>p.name+' '+impact(p.counts)).join('。');
        if (!await showConfirm('确认导入成绩',summary+'。将按新成绩计算单次和累计通过率。') || review!==result) return;
        const data=payload();
        data.set('token',result.token);
        saving=true;
        $('cetCommit').disabled=true;
        try {
            await api('cet-scores/import',data);
            upload.reset();
            batchFilters.forEach(f=>f.value='');
            await refresh();
            panel('cetBatches');
            message('导入完成。'+summary,'success');
        } finally {
            saving=false;
            if (review===result) invalidate();
        }
    }
    const actions={cetBatches:()=>panel('cetBatches'),cetDetails:()=>details(),cetImport:()=>panel('cetImport'),cetHistory:log};
    for (const tab of $('cetTabs').children) tab.onclick=run(actions[tab.dataset.panel]);
    batchFilters.forEach(f=>f.onchange=renderBatches);
    $('cetStartImport').onclick=run(actions.cetImport);
    filters.onsubmit=run(()=>details());
    fields.batch_id.onchange=run(()=>{resetFilters(fields.batch_id.value);return details();});
    for (const name of ['college','sort','status']) fields[name].onchange=run(()=>details());
    $('cetClear').onclick=run(()=>{resetFilters(fields.batch_id.value);return details();});
    $('cetFilteredExport').onclick=run(async()=>{
        const data=query();
        if (!await showConfirm('导出筛选结果','导出文件包含完整身份证号，请妥善保管。')) return;
        downloadBlob(await api('cet-scores/details',{...data,export:true},true),'四六级成绩明细.xlsx');
    });
    $('cetCancel').onclick=()=>editor.close();
    $('cetEditForm').onsubmit=run(async()=>{
        const {batch,row}=editState;
        const values=Object.fromEntries(new FormData($('cetEditForm')));
        editor.close();
        const args=row ? {action:'更正信息',id:row.id,version:row.version,fields:values} : {action:'编辑批次',...values};
        await change({...args,batch_id:batch.id},row?row.name:batch.batch_name);
    });
    upload.oninput=invalidate;
    upload.onchange=invalidate;
    $('cetScorePrecheckBtn').onclick=run(precheck);
    upload.onsubmit=run(commit);
    return {open:run(async()=>{panel('cetBatches');await overview();})};
})();
