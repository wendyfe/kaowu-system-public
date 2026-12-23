// Aurora enhancements are optional. Forms and navigation work without WebGL or storage.
(() => {
    'use strict';
    const art = document.querySelector('.aur-art');
    const wave = new Image();
    const tabs = document.getElementById('adminTabs');
    const workspace = document.getElementById('workspace');
    const key = 'kaowu.aurora.v1';
    const clamp = (v, min, max) => Math.min(max, Math.max(min, v));
    const reduced = matchMedia('(prefers-reduced-motion: reduce)');

    const defaults = {blur: 0, refraction: 95};
    function loadSettings() {
        try {
            const value = JSON.parse(localStorage.getItem(key));
            const {x, y} = value || {};
            return {
                blur: Number.isFinite(value?.blur) ? clamp(value.blur, 0, 100) : defaults.blur,
                refraction: Number.isFinite(value?.refraction) ? clamp(value.refraction, 0, 150) : defaults.refraction,
                hidden: value?.hidden === true,
                position: [x, y].every(n => Number.isFinite(n) && n >= 0 && n <= 1) ? {x, y} : null
            };
        } catch {
            return {...defaults, hidden: false, position: null};
        }
    }
    const settings = loadSettings();
    function save() {
        try {
            localStorage.setItem(key, JSON.stringify({hidden: settings.hidden, blur: settings.blur, refraction: settings.refraction, ...settings.position}));
        } catch { /* Storage disabled. Keep settings for this visit. */ }
    }

    const ball = document.createElement('button');
    ball.type = 'button';
    ball.className = 'aur-ball';
    ball.title = '拖动玻璃球，双击隐藏。也可用方向键移动，Esc 隐藏';
    ball.setAttribute('aria-label', ball.title);
    const toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.className = 'aur-toggle';
    const adjust = document.createElement('button');
    adjust.type = 'button';
    adjust.className = 'aur-adjust';
    adjust.textContent = '调节';
    adjust.setAttribute('aria-label', '调节玻璃球');
    adjust.setAttribute('aria-controls', 'aur-settings');
    const panel = document.createElement('section');
    panel.id = 'aur-settings';
    panel.setAttribute('aria-label', '玻璃球设置');
    const sliders = {};
    for (const [name, caption, max] of [['blur', '模糊度', 100], ['refraction', '折射强度', 150]]) {
        const label = document.createElement('label');
        const value = document.createElement('span');
        const input = document.createElement('input');
        input.type = 'range';
        input.max = max;
        input.value = settings[name];
        input.setAttribute('aria-label', caption);
        input.oninput = () => {
            settings[name] = input.valueAsNumber;
            if (name === 'refraction') liveLens?.update();
            value.textContent = input.value + '%';
            input.setAttribute('aria-valuetext', value.textContent);
            if (name === 'blur') ball.style.setProperty('--aur-blur', settings.blur / 10 + 'px');
            repaint();
        };
        input.onchange = save;
        sliders[name] = input;
        label.append(caption, value, input);
        panel.append(label);
    }
    const reset = document.createElement('button');
    reset.type = 'button';
    reset.textContent = '恢复默认';
    reset.onclick = () => {
        for (const [name, input] of Object.entries(sliders)) {
            input.value = defaults[name];
            input.oninput();
        }
        save();
    };
    panel.append(reset);
    function showPanel(open) {
        panel.hidden = !open;
        adjust.setAttribute('aria-expanded', String(open));
        if (open) sliders.blur.focus({preventScroll:true});
    }
    adjust.onclick = () => showPanel(panel.hidden);
    document.addEventListener('pointerdown', e => {
        if (!panel.hidden && !panel.contains(e.target) && e.target !== adjust) showPanel(false);
    });
    document.addEventListener('keydown', e => {
        if (e.key === 'Escape' && !panel.hidden) {
            e.preventDefault();
            e.stopPropagation();
            showPanel(false);
            adjust.focus();
        }
    }, true);
    const indicator = document.createElement('div');
    indicator.className = 'aur-indicator';
    indicator.setAttribute('aria-hidden', 'true');
    const doc = document.documentElement;
    let cx, cy, radius, drag, frame, glPaint;
    let navUntil = 0;
    let slowFrames = 0;
    let pointer = {x: 0, y: 0};

    // Chromium can filter the browser's own backdrop. Feed it a displacement
    // field calculated once by WebGL, never a copy of the pixels behind the ball.
    // Other engines keep the existing local WebGL scene renderer.
    let liveLens;
    function installLens(map) {
        function svg(tag, attributes) {
            const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
            for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
            return node;
        }
        const root = svg('svg', {width:0, height:0, 'aria-hidden':'true'});
        root.style.position = 'absolute';
        const filter = svg('filter', {id:'aur-refraction', x:0, y:0, width:1, height:1,
            'color-interpolation-filters':'sRGB'});
        const source = svg('feImage', {href:map, width:'100%', height:'100%',
            preserveAspectRatio:'none', result:'rays'});
        const displacement = svg('feDisplacementMap', {in:'SourceGraphic', in2:'rays',
            xChannelSelector:'R', yChannelSelector:'G'});
        filter.append(source, displacement);
        root.append(filter);
        document.body.append(root);
        ball.classList.add('aur-live');
        return {
            update() {
                source.setAttribute('width', radius * 2);
                source.setAttribute('height', radius * 2);
                displacement.setAttribute('scale', radius * .64 * settings.refraction / 100);
            },
            remove() {
                root.remove();
                ball.classList.remove('aur-live');
            }
        };
    }

    // One shared context, bounded by the lens dimensions. There is no page-sized
    // screenshot, readback from video, or sampling of user-entered form values.
    function renderer() {
        const surface = document.createElement('canvas');
        const gl = surface.getContext('webgl2', {
            alpha: true, antialias: false, premultipliedAlpha: false, powerPreference: 'low-power'
        });
        if (!gl || !CanvasRenderingContext2D.prototype.roundRect) return null;
        surface.addEventListener('webglcontextlost', fallback);
        const program = gl.createProgram();
        function compile(type, source) {
            const shader = gl.createShader(type);
            gl.shaderSource(shader, source);
            gl.compileShader(shader);
            if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw Error(gl.getShaderInfoLog(shader));
            gl.attachShader(program, shader);
            gl.deleteShader(shader);
        }
        compile(gl.VERTEX_SHADER, `#version 300 es
        uniform vec2 size;
        uniform vec4 box;
        out vec2 local;
        void main(){
         vec2 p=vec2((gl_VertexID<<1)&2,gl_VertexID&2);
         local=(p*2.-1.)*(box.zw+2.);
         gl_Position=vec4(((local+box.xy)/size*2.-1.)*vec2(1,-1),0,1);
        }`);
        compile(gl.FRAGMENT_SHADER, `#version 300 es
        precision highp float;
        in vec2 local;
        out vec4 color;
        uniform sampler2D scene;
        uniform vec2 size,mouse;
        uniform vec4 box;
        uniform float amount,mode,blurLevel;
        vec3 readAt(vec2 p){return textureLod(scene,clamp(p/size,vec2(.001),vec2(.999)),blurLevel).rgb;}
        void main(){
         vec2 h=box.zw;
         float r=min(h.x,h.y);
         vec2 v=local-clamp(local,-h+r,h-r);
         float d=r-length(v);
         if(d<-.9 && mode!=3.)discard;
         vec2 N=v/max(length(v),.0001);
         float u=clamp(d/r,0.,1.);
         float edge=pow(1.-u,3.);
         // Keep the reading area uniformly magnified. Confine curvature
         // to the rim and use the full red/green range for finer offsets.
         vec2 offset = local * (.235 + .032 * smoothstep(.74, 1., 1.-u));
         if(mode == 3.) {
             color = vec4(.5-offset/(.64*r), .5, 1.);
             return;
         }
         vec2 ray = mode == 2. ? offset : local*.06 + N*r*.1*edge;
         vec2 at=box.xy+local-ray*amount;
         vec2 rgb=N*smoothstep(.9,1.,1.-u)*amount*.45;
         vec3 col=vec3(readAt(at-rgb).r,readAt(at).g,readAt(at+rgb).b);
         vec2 L=normalize(mouse-box.xy+vec2(.1));
         float nd=dot(N,L);
         float gleam=pow(abs(nd),8.)*.75+pow(abs(dot(N,vec2(.6,.8))),5.)*.47;
         float rim=exp(-pow(abs(d-1.25)/.95,2.));
         if(mode == 4.) {
             float sheen = rim*(.36+gleam)+edge*gleam*.58;
             color = vec4(.96,.98,1.,clamp(.035+sheen,0.,1.));
             return;
         }
         col*=1.-.24*edge;
         col+=vec3(.19,.22,.3)*edge*(.45+nd*.4);
         col=mix(col,vec3(1.),(mode == 2. ? .10 : .06)*(1.-edge));
         col+=vec3(1.,.98,1.)*(rim*(.36+gleam)+edge*gleam*.53+.18*exp(-pow(abs(d-4.)/2.,2.))*max(-nd,0.));

         color=vec4(col,smoothstep(-.6,.6,d));
        }`);
        gl.linkProgram(program);
        if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw Error(gl.getProgramInfoLog(program));
        gl.useProgram(program);
        const uniforms = {};
        for (const name of ['box', 'mouse', 'size', 'amount', 'mode', 'blurLevel']) {
            uniforms[name] = gl.getUniformLocation(program, name);
        }
        gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
        for (const axis of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) {
            gl.texParameteri(gl.TEXTURE_2D, axis, gl.CLAMP_TO_EDGE);
        }
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
        const texture = document.createElement('canvas');
        const ctx = texture.getContext('2d');
        const scale = clamp(devicePixelRatio, 2, 3);
        // Fixed backing buffers avoid reallocating the GPU on every tab change.
        surface.width = texture.width = Math.ceil(220 * scale);
        surface.height = texture.height = Math.ceil(160 * scale);
        if (/Chrome\//.test(navigator.userAgent) && CSS.supports('backdrop-filter','url(#aur-refraction)')) {
            const side = Math.ceil(128 * scale);
            gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
            gl.viewport(0, 0, surface.width, surface.height);
            gl.uniform2f(uniforms.size, surface.width, surface.height);
            gl.uniform4f(uniforms.box, side/2, side/2, side/2, side/2);
            gl.uniform1f(uniforms.mode, 3);
            gl.drawArrays(gl.TRIANGLES, 0, 3);
            const field = document.createElement('canvas');
            field.width = field.height = side;
            field.getContext('2d').drawImage(surface, 0, 0);
            liveLens = installLens(field.toDataURL());
            liveLens.update();
        }
        return (target, x, y, width, height) => {
            const live = target === ball && liveLens;
            const w = Math.round(width * scale);
            const h = Math.round(height * scale);
            if (!w || !h || w > surface.width || h > surface.height) return;
            ctx.setTransform(scale, 0, 0, scale, -x * scale, -y * scale);
            if (!live) backdrop(ctx, x, y, width, height, target === ball);
            gl.viewport(0, 0, surface.width, surface.height);
            gl.clear(gl.COLOR_BUFFER_BIT);
            gl.uniform2f(uniforms.size, surface.width / scale, surface.height / scale);
            gl.uniform4f(uniforms.box, width / 2, height / 2, width / 2, height / 2);
            gl.uniform2f(uniforms.mouse, pointer.x - x, pointer.y - y);
            gl.uniform1f(uniforms.mode, live ? 4 : target === ball ? 2 : 0);
            gl.uniform1f(uniforms.amount, target === ball ? settings.refraction / 100 : .95);
            // Filter the sampled scene before lighting so the rim stays sharp.
            const blur = !live && target === ball ? settings.blur / 100 : 0;
            gl.uniform1f(uniforms.blurLevel, Math.log2(1 + 16 * scale * blur * blur));
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, blur ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR);
            if (!live) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, texture);
            if (blur) gl.generateMipmap(gl.TEXTURE_2D);
            gl.drawArrays(gl.TRIANGLES, 0, 3);
            let output = target.firstElementChild;
            if (!output) {
                output = document.createElement('canvas');
                target.append(output);
            }
            if (output.width !== w) output.width = w;
            if (output.height !== h) output.height = h;
            const result = output.getContext('2d');
            result.clearRect(0, 0, w, h);
            result.drawImage(surface, 0, 0, w, h, 0, 0, w, h);
            target.classList.add('rendered');
        };
    }

    function fallback() {
        glPaint = null;
        liveLens?.remove();
        liveLens = null;
        sliders.refraction.parentElement.hidden = true;
        for (const el of [indicator, ball]) {
            el.classList.remove('rendered');
            el.replaceChildren();
        }
    }

    // CSS angles run clockwise from the top. Project the box onto that axis
    // to match the endpoints of the theme's linear gradients.
    function gradientFor(ctx, image, box) {
        const angle = /^linear-gradient\(([\d.]+)deg,/.exec(image);
        if (!angle) return null;
        const stops = [...image.matchAll(/(rgba?\([^)]+\))(?:\s+([\d.]+)%)?/g)];
        if (stops.length < 2) return null;
        const radians = Number(angle[1]) * Math.PI / 180;
        const dx = Math.sin(radians), dy = -Math.cos(radians);
        const length = (Math.abs(dx)*box.width + Math.abs(dy)*box.height) / 2;
        const x = box.x + box.width/2, y = box.y + box.height/2;
        const paint = ctx.createLinearGradient(x-dx*length, y-dy*length, x+dx*length, y+dy*length);
        stops.forEach(([, color, percent], index) => {
            const at = percent === undefined ? index/(stops.length-1) : Number(percent)/100;
            paint.addColorStop(clamp(at, 0, 1), color);
        });
        return paint;
    }

    function paintSurface(ctx, el, style) {
        const gradient = style.backgroundImage.startsWith('linear-gradient(');
        if (gradient || style.backgroundColor !== 'rgba(0, 0, 0, 0)') {
            const b = el.getBoundingClientRect();
            ctx.fillStyle = gradientFor(ctx, style.backgroundImage, b) || style.backgroundColor;
            ctx.beginPath();
            ctx.roundRect(b.x, b.y, b.width, b.height, parseFloat(style.borderRadius) || 0);
            ctx.fill();
        }
        // The homepage artwork is a generated box, absent from elementsFromPoint.
        if (!el.matches('.page-index .card h3') || !art.naturalWidth) return;
        const icon = getComputedStyle(el, '::before');
        if (icon.display === 'none') return;
        const b = el.getBoundingClientRect(), size = parseFloat(icon.width);
        const x = b.x + (b.width-size)/2;
        const width = (size - 2*parseFloat(icon.borderLeftWidth)) * parseFloat(icon.backgroundSize)/100;
        const height = width * art.naturalHeight/art.naturalWidth;
        ctx.save();
        ctx.beginPath();
        ctx.roundRect(x, b.y, size, size, parseFloat(icon.borderRadius));
        ctx.clip();
        ctx.fillStyle = icon.backgroundColor;
        ctx.fill();
        ctx.drawImage(art, x+(size-width)/2, b.y+(size-height)/2, width, height);
        ctx.restore();
    }

    // Reconstruct a small patch from the same artwork and visible text. Hit
    // testing bounds the work even when the underlying table has thousands of rows.
    function backdrop(ctx, x, y, w, h, includeText) {
        const W = doc.clientWidth, H = innerHeight;
        const gradient = ctx.createLinearGradient(0, 0, W, H);
        gradient.addColorStop(0, '#f7f6ff');
        gradient.addColorStop(.58, '#a7a4ff');
        gradient.addColorStop(1, '#ffd5e7');
        ctx.fillStyle = gradient;
        ctx.fillRect(x, y, w, h);
        for (const [u, v, color] of [[.92, .04, '#ffafd7'], [.07, .9, '#74eaff']]) {
            const light = ctx.createRadialGradient(W*u, H*v, 0, W*u, H*v, W*.57);
            light.addColorStop(0, color);
            light.addColorStop(1, color+'00');
            ctx.fillStyle = light;
            ctx.fillRect(x, y, w, h);
        }
        if (wave.naturalWidth) ctx.drawImage(wave, 0, 0, W, H);
        if (!workspace?.open && art.naturalWidth) {
            const b = art.getBoundingClientRect();
            const s = Math.min(b.width / 600, b.height / 320);
            ctx.drawImage(art, b.x+b.width/2-300*s, b.y+b.height/2-160*s, 600*s, 320*s);
        }
        if (!includeText) {
            ctx.fillStyle = '#ffffff70';
            ctx.fillRect(x, y, w, h);
            // Refract the labels under the moving pill. The DOM buttons remain
            // the interactive targets, even when the canvas crosses a tab.
            for (const link of tabs.querySelectorAll('.nav-link')) {
                const b = link.getBoundingClientRect();
                if (b.right < x || b.left > x+w) continue;
                const style = getComputedStyle(link);
                ctx.font = '650 '+style.fontSize+' '+style.fontFamily;
                ctx.fillStyle = '#251650';
                ctx.textBaseline = 'middle';
                ctx.textAlign = 'center';
                ctx.fillText(link.textContent, b.left+b.width/2, b.top+b.height/2+1);
            }
            ctx.textAlign = 'left';
            return;
        }
        const nodes = new Set();
        for (let i = 8; i < w; i += 24) {
            for (let j = 8; j < h; j += 18) {
                const stack = document.elementsFromPoint(x+i, y+j);
                for (const el of stack.reverse()) {
                    if (el.closest('.aur-ball,.aur-toggle,.aur-adjust,#aur-settings,.aur-indicator,svg') ||
                        el.matches('html,body,dialog,canvas,img,video')) continue;
                    nodes.add(el);
                }
            }
        }
        const range = document.createRange();
        for (const el of nodes) {
            const style = getComputedStyle(el);
            paintSurface(ctx, el, style);
            if (el.matches('input,select,textarea,option,[contenteditable]')) continue;
            for (const child of el.childNodes) {
                if (child.nodeType !== Node.TEXT_NODE || !child.data.trim()) continue;
                range.selectNodeContents(child);
                const b = range.getBoundingClientRect();
                if (!b.width || b.height > parseFloat(style.fontSize)*1.9) continue;
                ctx.font = style.fontWeight+' '+style.fontSize+' '+style.fontFamily;
                ctx.fillStyle = style.color;
                ctx.textBaseline = 'middle';
                ctx.fillText(child.data.trim(), b.x, b.y + b.height/2 + 1);
            }
        }
    }

    function repaint() {
        if (!frame) frame = requestAnimationFrame(draw);
    }
    function draw(now) {
        frame = 0;
        if (!glPaint || document.hidden) return;
        try {
            const start = performance.now();
            if (!ball.hidden && ball.getClientRects().length && (!navUntil || drag || !ball.firstChild)) {
                glPaint(ball, cx-radius, cy-radius, radius*2, radius*2);
            }
            if (navUntil) {
                if (now < navUntil && !workspace?.open && !reduced.matches) {
                    const b = indicator.getBoundingClientRect();
                    glPaint(indicator, b.x, b.y, b.width, b.height);
                    repaint();
                } else {
                    settleTab();
                    repaint();
                }
            }
            // A sustained cost above 32 ms would leave too little time for input.
            if (performance.now() - start > 32) slowFrames++;
            else slowFrames = Math.max(0, slowFrames - 1);
            if (slowFrames >= 8) fallback();
        } catch { fallback(); }
    }
    function settleTab() {
        // Restore the CSS pill behind the original DOM label once motion ends.
        navUntil = 0;
        indicator.classList.remove('rendered');
    }
    function setTab(event) {
        const selected = tabs?.querySelector('.active');
        if (!selected) return;
        const headings = {
            'recruit-tab': ['学生招募','管理报名名单与考场分组'],
            'training-tab': ['培训管理','管理视频、随堂题目与学习进度'],
            'classroom-tab': ['教室管理','维护教学楼与考场信息'],
            'tools-tab': ['考务工具箱','排考、成绩统计与数据处理']
        };
        const heading = headings[selected.id];
        if (heading) {
            const title = document.querySelector('.aur-hero h1');
            if (heading[0] !== title.textContent && !reduced.matches) {
                title.animate?.([{opacity:.2, transform:'translateY(7px)'},{opacity:1, transform:'none'}], {duration:300});
                indicator.animate?.([{scale:'1'},{scale:'1.19 .84'},{scale:'.96 1.04'},{scale:'1'}], {duration:490});
            }
            title.textContent = heading[0];
            document.querySelector('.aur-hero p').textContent = heading[1];
        }
        Object.assign(indicator.style, {
            transform: 'translateX('+selected.offsetLeft+'px)',
            width: selected.offsetWidth+'px', height: selected.offsetHeight+'px'
        });
        if (event?.type === 'shown.bs.tab' && !workspace?.open && !reduced.matches && glPaint) {
            navUntil = performance.now() + 430;
        } else settleTab();
        repaint();
    }

    function place(x, y) {
        cx = clamp(x, radius+2, doc.clientWidth-radius-2);
        cy = clamp(y, radius+2, innerHeight-radius-2);
        ball.style.transform = 'translate3d('+(cx-radius)+'px,'+(cy-radius)+'px,0)';
        repaint();
    }
    function resize() {
        radius = doc.clientWidth < 768 ? 35 : 61;
        liveLens?.update();
        ball.style.width = ball.style.height = radius*2+'px';
        const b = art.getBoundingClientRect();
        const pos = settings.position;
        place(pos ? pos.x*doc.clientWidth : b.x+b.width*.6,
            pos ? pos.y*innerHeight : b.y+b.height*.51+scrollY);
        setTab();
    }
    function remember() {
        settings.position = {x: cx/doc.clientWidth, y: cy/innerHeight};
        save();
    }
    function visibility(hidden) {
        ball.hidden = adjust.hidden = hidden;
        showPanel(false);
        toggle.setAttribute('aria-pressed', String(!hidden));
        toggle.title = hidden ? '显示玻璃球' : '隐藏玻璃球';
        toggle.setAttribute('aria-label', toggle.title);
        repaint();
    }
    function dockDistance() {
        const rect = toggle.getBoundingClientRect();
        return {x:rect.x+rect.width/2-cx, y:rect.y+rect.height/2-cy};
    }
    function dockMotion(hide) {
        if (reduced.matches || !ball.animate) return;
        const {x,y} = dockDistance();
        // A separate drop can finish shrinking after the real control is hidden.
        const drop = hide ? document.createElement('div') : ball;
        if (hide) {
            drop.className = 'aur-ball aur-drop';
            drop.setAttribute('aria-hidden','true');
            drop.style.cssText = ball.style.cssText;
            toggle.before(drop);
        }
        const frames = [
            {translate:'0 0', scale:'1'},
            {translate:(x*.8)+'px '+(y*.8)+'px', scale:'.55 .42', offset:.62},
            {translate:x+'px '+y+'px', scale:'.16'}
        ];
        const motion = drop.animate(frames, {duration:390, easing:'cubic-bezier(.25,.8,.28,1)',
            direction:hide?'normal':'reverse'});
        if (hide) motion.onfinish = motion.oncancel = () => drop.remove();
        toggle.animate([{scale:1},{scale:1.28},{scale:.92},{scale:1}], {duration:370,delay:hide?200:0});
    }
    toggle.onclick = () => {
        const hide = !ball.hidden;
        visibility(hide);
        dockMotion(hide);
        if (!workspace?.open) {
            settings.hidden = ball.hidden;
            save();
        }
    };
    ball.ondblclick = () => toggle.click();
    ball.onclick = event => { if (event.detail === 0) toggle.click(); };
    ball.onpointerdown = event => {
        if (!event.isPrimary || event.button !== 0) return;
        event.preventDefault();
        drag = {id:event.pointerId, dx:event.clientX-cx, dy:event.clientY-cy};
        ball.setPointerCapture(event.pointerId);
    };
    ball.onpointermove = event => {
        pointer = {x:event.clientX, y:event.clientY};
        if (drag?.id === event.pointerId) {
            place(pointer.x-drag.dx, pointer.y-drag.dy);
            const delta = dockDistance();
            toggle.classList.toggle('aur-near', Math.hypot(delta.x, delta.y) < radius);
        }
        else repaint();
    };
    ball.onlostpointercapture = () => {
        if (!drag) return;
        drag = null;
        if (toggle.classList.contains('aur-near')) {
            toggle.classList.remove('aur-near');
            toggle.click();
            resize();
        } else remember();
    };
    ball.onpointercancel = () => {
        drag = null;
        toggle.classList.remove('aur-near');
        resize();
    };
    ball.onkeydown = event => {
        const delta = {ArrowLeft:[-1,0], ArrowRight:[1,0], ArrowUp:[0,-1], ArrowDown:[0,1]}[event.key];
        if (event.key === 'Escape') {
            event.preventDefault();
            toggle.click();
            toggle.focus();
        }
        if (!delta) return;
        event.preventDefault();
        place(cx+delta[0]*16, cy+delta[1]*16);
        remember();
    };

    function mount() {
        // A modal dialog is in the browser's top layer. Move the controls with
        // the workspace, leaving smaller dialogs above them for uninterrupted input.
        const host = workspace?.open ? workspace : document.body;
        host.append(ball, toggle, adjust, panel);
        const toasts = document.querySelector('.toast-container');
        if (toasts && workspace) host.append(toasts);
        if (workspace?.open) settleTab();
        else setTab();
        visibility(Boolean(workspace?.open || settings.hidden));
        repaint();
    }
    if (workspace) new MutationObserver(mount).observe(workspace, {attributes:true, attributeFilter:['open']});
    if (tabs) {
        const firstItem = tabs.firstElementChild;
        firstItem.prepend(indicator);
        tabs.classList.add('enhanced');
        tabs.addEventListener('shown.bs.tab', setTab);
        if (window.ResizeObserver) new ResizeObserver(setTab).observe(tabs);
    }
    // Keep the glass behind the text. Tool scripts treat every child as a button.
    for (const nav of document.querySelectorAll('#tools-panel .nav-pills')) {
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
    mount();
    resize();
    try { glPaint = renderer(); } catch { fallback(); }
    if (!glPaint) fallback();
    for (const input of Object.values(sliders)) input.oninput();
    wave.onload = repaint;
    wave.src = '/static/aurora-wave.svg';
    window.addEventListener('resize', resize);
    window.addEventListener('pageshow', resize);
    document.addEventListener('scroll', () => {
        if (!liveLens) repaint();
    }, {capture:true, passive:true});
    document.addEventListener('visibilitychange', repaint);
    document.addEventListener('click', repaint);
    document.addEventListener('transitionend', repaint);
    // Native controls keep their existing click handlers and DOM content.
    document.addEventListener('pointerdown', event => {
        if (reduced.matches || !event.isPrimary || event.button !== 0) return;
        const button = event.target.closest('.btn:not(:disabled),.aur-link,.tool-tile,.kwroom,.nav-pills .nav-link');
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
        if (!lit) return;
        lit.style.removeProperty('--light-x');
        lit.style.removeProperty('--light-y');
        if (lit.matches('.page-index .card,.tool-tile')) lit.style.removeProperty('transform');
        lit = null;
    }
    document.addEventListener('pointermove', event => {
        if (event.pointerType !== 'mouse' || reduced.matches || drag) return;
        cancelAnimationFrame(lightFrame);
        lightFrame = requestAnimationFrame(() => {
            const card = event.target.closest(surfaces);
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
            if (reduced.matches || !stat.getClientRects().length) return;
            stat.animate?.([{opacity:.35, transform:'translateY(6px)'},{opacity:1, transform:'none'}],
                {duration:350, easing:'ease-out'});
        }).observe(stat, {childList:true});
    }
    const changes = new MutationObserver(() => { if (!liveLens) repaint(); });
    for (const el of document.querySelectorAll('#adminTabContent,#workspace main,.content-wrapper,#learningCard')) {
        changes.observe(el, {subtree:true, childList:true, characterData:true});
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
