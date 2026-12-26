// The server resolves the full registration details when the student submits.
function createProfileFill(form) {
    const phone = form.elements.phone;
    const hint = document.getElementById('profileHint');
    const fields = ['student_id','name','qq','gender'].map(key =>
        form.querySelector('[name="' + key + '"]').closest('.mb-3'));
    const experience = form.querySelectorAll('[name=has_experience]');
    let timer, pending, match, filled;
    try { localStorage.removeItem('kaowu.registration.v1'); } catch {}

    function message(text) {
        hint.textContent = text;
        hint.hidden = !text;
    }
    function reset() {
        clearTimeout(timer);
        pending?.abort();
        pending = match = null;
        message('');
        if (filled) {
            for (const field of ['student_id','name','qq']) {
                const input = form.elements.namedItem(field);
                input.disabled = false;
                input.value = '';
            }
            form.querySelectorAll('[name=gender]').forEach(input=>input.disabled=false);
            form.elements.gender.value = '男';
            filled = false;
        }
    }
    function showProfile(number, profile) {
        filled = true;
        match = {number,ticket:profile.ticket};
        for (const field of ['student_id','name','qq']) {
            const input = form.elements.namedItem(field);
            input.value = profile[field];
            input.disabled = !!profile.ticket;
        }
        form.elements.gender.value = profile.gender;
        form.querySelectorAll('[name=gender]').forEach(input=>input.disabled=!!profile.ticket);
        if (!profile.ticket) {
            message('已填入上次报名资料，可直接修改。');
            return;
        }
        message('沿用上次资料，部分数字已隐藏。');
        const edit = document.createElement('button');
        edit.type = 'button';
        edit.className = 'btn btn-light btn-sm ms-2';
        edit.textContent = '改为手填';
        edit.onclick = () => { reset(); form.elements.student_id.focus(); };
        hint.append(edit);
    }
    async function lookup(number) {
        const request = pending = new AbortController();
        try {
            const res = await fetch('/api/reg/profile',{
                method:'POST',body:new URLSearchParams({phone:number}),
                signal:request.signal,cache:'no-store'
            });
            if (!res.ok) throw Error();
            const {profile} = await res.json();
            if (request.signal.aborted || phone.value !== number) return;
            if (profile) showProfile(number,profile);
            else message('未找到可沿用的资料，请手动填写。');
        } catch {
            if (!request.signal.aborted) message('暂时无法回填，请手动填写。');
        }
    }
    phone.addEventListener('input',()=>{
        reset();
        experience.forEach(input=>input.checked=false);
        const number = phone.value;
        if (!/^[0-9]{11}$/.test(number)) return;
        if (form.elements.student_id.value || form.elements.namedItem('name').value || form.elements.qq.value) return;
        message('正在查找上次报名资料…');
        timer = setTimeout(()=>lookup(number),250);
    });
    // Manual edits win even when the lookup response arrives late.
    for (const group of fields) group.addEventListener('input',()=>{
        if (!filled) reset();
    });
    return {reset,ticket:()=>match?.number === phone.value ? match.ticket : null};
}
