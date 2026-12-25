// Visual preferences stay on this device.
(() => {
    'use strict';
    const tabs = document.getElementById('adminTabs');
    const workspace = document.getElementById('workspace');
    const reduced = matchMedia('(prefers-reduced-motion: reduce)');
    const modeKey = 'kaowu.motion';
    const mode = document.createElement('select');
    mode.className = 'aur-mode';
    mode.setAttribute('aria-label','动效模式');
    for (const [value,label] of [['balanced','均衡'],['light','流畅'],['full','极致']]) {
        mode.add(new Option(label,value));
    }
    try {
        const saved = localStorage.getItem(modeKey);
        if (['balanced','light','full'].includes(saved)) mode.value = saved;
    } catch {}
    document.documentElement.dataset.motion = mode.value;
    const label = document.createElement('label');
    label.append('动效 ',mode);
    document.querySelector('body > footer')?.append(label);
    mode.onchange = () => {
        clearLight();
        document.documentElement.dataset.motion = mode.value;
        try { localStorage.setItem(modeKey,mode.value); } catch {}
    };

    function setTab() {
        const selected = tabs?.querySelector('.active');
        if (!selected) return;
        const headings = {
            'recruit-tab': ['学生招募','管理报名名单与考场分组'],
            'training-tab': ['培训管理','查看培训进度，跟踪学员完成情况'],
            'classroom-tab': ['教室管理','维护教学楼与考场信息'],
            'tools-tab': ['考务工具箱','排考、成绩统计与数据处理']
        };
        const heading = headings[selected.id];
        if (heading) {
            const title = document.querySelector('.aur-hero h1');
            if (heading[0] !== title.textContent && !reduced.matches) {
                title.animate?.([{opacity:.2, transform:'translateY(7px)'},{opacity:1, transform:'none'}], {duration:300});
            }
            title.textContent = heading[0];
            document.querySelector('.aur-hero p').textContent = heading[1];
        }
    }

    // Toast messages must stay inside the modal dialog's top layer.
    if (workspace) new MutationObserver(() => {
        const toasts = document.querySelector('.toast-container');
        if (toasts) (workspace.open ? workspace : document.body).append(toasts);
    }).observe(workspace, {attributes:true, attributeFilter:['open']});
    if (tabs) {
        tabs.addEventListener('shown.bs.tab', setTab);
        setTab();
    }
    // Keep the glass behind the text. Tool scripts treat every child as a button.
    for (const nav of document.querySelectorAll('#adminTabs, #tools-panel .nav-pills')) {
        const buttons = nav.querySelectorAll('.nav-link');
        function alignPill() {
            const active = nav.querySelector('.nav-link.active');
            if (!active?.offsetWidth) return;
            nav.style.setProperty('--pill-x', active.offsetLeft + 'px');
            nav.style.setProperty('--pill-y', active.offsetTop + 'px');
            nav.style.setProperty('--pill-width', active.offsetWidth + 'px');
            nav.style.setProperty('--pill-height', active.offsetHeight + 'px');
            nav.classList.add('sliding');
        }
        const selection = new MutationObserver(alignPill);
        const layout = window.ResizeObserver && new ResizeObserver(alignPill);
        for (const button of buttons) {
            selection.observe(button, {attributes:true, attributeFilter:['class']});
            layout?.observe(button);
        }
        layout?.observe(nav);
        if (!layout) window.addEventListener('resize', alignPill);
        alignPill();
    }
    // Native controls keep their existing click handlers and DOM content.
    document.addEventListener('pointerdown', event => {
        if (reduced.matches || mode.value === 'light' || !event.isPrimary || event.button !== 0) return;
        const button = event.target.closest('.btn:not(:disabled),.aur-link,.tool-tile,.kwroom,#adminTabs .nav-link,.nav-pills .nav-link');
        if (!button) return;
        const bounds = button.getBoundingClientRect();
        button.style.setProperty('--wave-x', (event.clientX-bounds.left)+'px');
        button.style.setProperty('--wave-y', (event.clientY-bounds.top)+'px');
        button.classList.remove('aur-ripple');
        void button.offsetWidth;
        button.classList.add('aur-ripple');
    }, true);
    document.addEventListener('animationend', event => {
        if (event.animationName === 'aur-ripple') event.target.classList.remove('aur-ripple');
    });
    // Use a single delegated light for static panels and dynamically added cards.
    // Only entry tiles tilt. Tables, forms and their click targets stay still.
    const surfaces = '.card,.room-tile,.tool-tile,.tool-card,.aur-search,.modal-content,#entry,#workspace main';
    let lit, lightFrame;
    function clearLight() {
        cancelAnimationFrame(lightFrame);
        if (!lit) return;
        lit.style.removeProperty('--light-x');
        lit.style.removeProperty('--light-y');
        if (lit.matches('.page-index .card,.tool-tile')) lit.style.removeProperty('transform');
        lit = null;
    }
    document.addEventListener('pointermove', event => {
        if (event.pointerType !== 'mouse' || reduced.matches || mode.value === 'light') return;
        cancelAnimationFrame(lightFrame);
        lightFrame = requestAnimationFrame(() => {
            const card = event.target.closest(mode.value === 'full' ? surfaces : '.page-index .card,.tool-tile,.room-tile');
            if (lit !== card) clearLight();
            if (!card || !card.isConnected) return;
            const b = card.getBoundingClientRect();
            if (!b.width || !b.height) return;
            lit = card;
            const u = (event.clientX-b.x)/b.width, v = (event.clientY-b.y)/b.height;
            if (card.matches('.page-index .card,.tool-tile')) {
                card.style.transform = 'perspective(1000px) translateY(-4px) rotateX('+(0.5-v)*6+'deg) rotateY('+(u-.5)*7+'deg)';
            }
            card.style.setProperty('--light-x', u*100+'%');
            card.style.setProperty('--light-y', v*100+'%');
        });
    }, {passive:true});
    document.addEventListener('pointerleave', clearLight);
    document.addEventListener('scroll', clearLight, {capture:true, passive:true});
    reduced.addEventListener?.('change', clearLight);
    // Animate the real values without feeding intermediate counts to screen readers.
    for (const stat of document.querySelectorAll('#training-panel .fs-4[id], #examSummary')) {
        new MutationObserver(() => {
            if (mode.value === 'light' || reduced.matches || !stat.getClientRects().length) return;
            stat.animate?.([{opacity:.35, transform:'translateY(6px)'},{opacity:1, transform:'none'}],
                {duration:350, easing:'ease-out'});
        }).observe(stat, {childList:true});
    }
})();

// Delay short tasks to avoid a flash. Keep feedback in the same top layer as the action.
window.auroraBusy = function (message) {
    const host = document.querySelector('#entry[open]') || document.querySelector('#workspace[open]') || document.body;
    const status = document.createElement('div');
    status.className = 'aur-busy';
    status.setAttribute('role', 'status');
    status.textContent = message;
    const timer = setTimeout(() => {
        if (host === document.body || host.open) host.append(status);
    }, 280);
    return () => {
        clearTimeout(timer);
        status.remove();
    };
};
