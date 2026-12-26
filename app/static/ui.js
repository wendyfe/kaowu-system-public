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

    function createActionMenu() {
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
        paths['删除'] = paths['删除空项目'];
        paths['更新'] = 'M12 16V3M7 8l5-5 5 5M4 14v6h16v-6';
        paths['禁用'] = paths['关闭'];
        paths['启用'] = paths['开启'];
        const popup = node('div', '', 'row-menu');
        popup.id = 'row-menu';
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
        function open(trigger, label, actions, last = false) {
            if (anchor === trigger) return close(true);
            close();
            anchor = trigger;
            trigger.setAttribute('aria-expanded','true');
            trigger.setAttribute('aria-controls',popup.id);
            popup.setAttribute('aria-label',label+'的操作');
            for (const button of actions) {
                const action = button.textContent;
                if (button.classList.contains('btn-outline-danger') && popup.childElementCount) popup.append(node('hr'));
                const item = node('button', action);
                item.disabled = button.disabled;
                item.type = 'button';
                item.tabIndex = -1;
                item.setAttribute('role','menuitem');
                if (button.classList.contains('btn-outline-danger') || action === '关闭' || action === '禁用') item.className = 'caution';
                const icon = document.createElementNS('http://www.w3.org/2000/svg','svg');
                const path = document.createElementNS(icon.namespaceURI,'path');
                path.setAttribute('d',paths[action] || '');
                icon.setAttribute('viewBox','0 0 24 24');
                icon.setAttribute('aria-hidden','true');
                icon.append(path);
                if (paths[action]) item.prepend(icon);
                item.onclick = () => {
                    const valid = trigger.isConnected && trigger.getClientRects().length;
                    close(true);
                    if (valid) button.click();
                };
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
        document.addEventListener('focusin', e => {
            if (anchor && !popup.contains(e.target) && e.target !== anchor) close();
        });
        return {open, close};
    }


    let actionMenu;
    function rowActions(primary, secondary, more = [], label = '') {
        const bar = node('div', null, 'row-actions');
        primary.classList.remove('btn-outline-primary','btn-light');
        primary.classList.add('btn-primary');
        bar.append(primary);
        if (secondary) bar.append(secondary);
        if (more.length) {
            actionMenu ??= createActionMenu();
            const menu = node('button','更多','btn btn-sm btn-light row-more');
            menu.type = 'button';
            menu.setAttribute('aria-haspopup','menu');
            menu.setAttribute('aria-expanded','false');
            menu.onclick = () => actionMenu.open(menu,label,more);
            menu.onkeydown = event => {
                if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                    event.preventDefault();
                    actionMenu.open(menu,label,more,event.key === 'ArrowUp');
                }
            };
            bar.append(menu);
        }
        return bar;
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
    return {node, progress, trainingBadge, totals, pager, table, toolActions, rowActions, closeActions:()=>actionMenu?.close()};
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
