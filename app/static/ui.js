// Shared rendering only. Pages own requests, business rules and data.
const KaowuUI = (() => {
    function node(tag, text, css) {
        const element = document.createElement(tag);
        if (text != null) element.textContent = text;
        if (css) element.className = css;
        return element;
    }

    // Supplying a total displays counts. A video may reach 100% before the quiz is passed.
    function progress(host, {label, value, total, completed}) {
        const counts = total != null;
        const max = counts ? Number(total) : 100;
        const amount = Number(value) || 0;
        const ratio = max > 0 ? Math.min(1, Math.max(0, amount / max)) : 0;
        const percent = Math.round(ratio * 1000) / 10;
        const text = counts ? amount + ' / ' + max : percent + '%';
        let meter = host.firstElementChild;
        if (!meter?.classList.contains('ui-meter')) {
            meter = node('div', null, 'ui-meter');
            meter.setAttribute('role', 'progressbar');
            const track = node('span', null, 'ui-meter-track');
            track.append(node('span'));
            meter.append(track, node('strong'));
            host.replaceChildren(meter);
        }
        meter.classList.toggle('is-complete', completed ?? ratio === 1);
        meter.setAttribute('aria-label', label);
        meter.setAttribute('aria-valuenow', percent);
        meter.setAttribute('aria-valuetext', text);
        meter.firstElementChild.firstElementChild.style.width = ratio * 100 + '%';
        if (meter.lastElementChild.textContent !== text) meter.lastElementChild.textContent = text;
    }

    function trainingBadge(row) {
        const exempt = row.training_required === false;
        const state = exempt ? 'secondary' : row.is_completed ? 'success' :
            row.max_watched_seconds > 0 ? 'primary' : 'danger';
        const text = exempt ? '无需培训' : row.training_status || '未开始';
        return node('span', text, 'badge bg-' + state);
    }

    function totals(host, entries) {
        host.replaceChildren(...entries.map(([label, value]) => {
            const item = node('div', null, 'col');
            item.append(node('div', label, 'small text-muted'), node('strong', value.toLocaleString(), 'fs-4'));
            return item;
        }));
    }

    function pager(page, size, total, go) {
        if (total <= size) return document.createDocumentFragment();
        const pages = Math.ceil(total / size);
        const nav = node('nav', null, 'ui-pager');
        nav.setAttribute('aria-label', '分页');
        function turn(label, target) {
            const button = node('button', label, 'btn btn-sm btn-outline-primary');
            button.type = 'button';
            button.disabled = target < 1 || target > pages;
            button.onclick = async () => {
                button.disabled = true;
                try { await go(target); }
                catch (error) { showToast(error.message, 'danger'); }
                finally { button.disabled = false; }
            };
            return button;
        }
        nav.append(turn('上一页',page-1), node('span',page+' / '+pages+' 页 · 共 '+total+' 人'), turn('下一页',page+1));
        return nav;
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

    function toolActions(noticeId) {
        function notice(text='', type='danger') {
            const box = document.getElementById(noticeId);
            box.hidden = !text;
            box.className = 'alert alert-' + type;
            box.textContent = text;
            if (text) box.scrollIntoView({block:'nearest'});
        }
        function run(fn) {
            return async event => {
                event?.preventDefault();
                notice();
                const button = event?.currentTarget;
                if (button?.tagName === 'BUTTON') button.disabled = true;
                try { await fn(button); }
                catch (error) { notice(error.message); }
                finally { if (button?.tagName === 'BUTTON') button.disabled = false; }
            };
        }
        function button(label, fn, style='primary') {
            const b = node('button', label, 'btn btn-sm btn-outline-' + style);
            b.type = 'button';
            b.onclick = run(fn);
            return b;
        }
        function pageControls(data, go) {
            return pager(data.page, data.page_size || 30, data.total, next => run(() => go(next))());
        }
        return {button, run, notice, pageControls};
    }
    return {node, progress, trainingBadge, totals, pager, table, toolActions};
})();

function showToast(message, type='info') {
    let toast = document.getElementById('toast');
    if (!toast) {
        const {node} = KaowuUI;
        const box = node('div', null, 'toast-container position-fixed');
        toast = node('div');
        toast.id = 'toast';
        toast.setAttribute('role','alert');
        toast.setAttribute('aria-atomic','true');
        const row = node('div',null,'d-flex');
        const text = node('div',null,'toast-body');
        text.id = 'toastMessage';
        const close = node('button',null,'btn-close me-2 m-auto');
        close.type = 'button';
        close.dataset.bsDismiss = 'toast';
        close.setAttribute('aria-label','关闭');
        row.append(text, close);
        toast.append(row);
        box.append(toast);
        (document.querySelector('#workspace[open]') || document.body).append(box);
    }
    document.getElementById('toastMessage').textContent = message;
    toast.className = 'toast align-items-center border-0 text-bg-' + type;
    bootstrap.Toast.getOrCreateInstance(toast).show();
}

// Use the browser top layer, including when launched over another dialog.
function showConfirm(title, message, destructive=false, {accept='确定', inputLabel=''}={}) {
    const {node} = KaowuUI;
    const dialog = node('dialog', null, 'ui-confirm rounded border-0 p-4');
    const heading = node('h4', title);
    heading.id = 'confirmTitle';
    dialog.setAttribute('aria-labelledby',heading.id);
    const description = node('p',message);
    description.id = 'confirmMessage';
    dialog.setAttribute('aria-describedby',description.id);
    dialog.append(heading,description);
    let field;
    if (inputLabel) {
        const label = node('label',inputLabel,'form-label w-100');
        field = node('input',null,'form-control mt-2');
        field.autocomplete = 'off';
        label.append(field);
        dialog.append(label);
    }
    const actions = node('div',null,'dialog-actions');
    const cancel = node('button','取消','btn btn-outline-secondary');
    const ok = node('button',accept,'btn '+(destructive ? 'btn-danger' : 'btn-primary'));
    cancel.type = ok.type = 'button';
    actions.append(cancel,ok);
    dialog.append(actions);
    (document.querySelector('.modal.show,.offcanvas.show') || document.body).append(dialog);
    return new Promise(resolve => {
        function finish(accepted) {
            dialog.close();
            dialog.remove();
            resolve(field ? (accepted ? field.value : null) : accepted);
        }
        cancel.onclick = () => finish(false);
        ok.onclick = () => finish(true);
        dialog.oncancel = event => { event.preventDefault(); finish(false); };
        dialog.showModal();
    });
}
