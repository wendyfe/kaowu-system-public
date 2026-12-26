function createProfileFill(form) {
    const phone = form.elements.phone;
    const hint = document.getElementById('profileHint');
    const fields = ['student_id','name','qq','gender'].map(key =>
        form.querySelector('[name="' + key + '"]').closest('.mb-3'));
    const experience = form.querySelectorAll('[name=has_experience]');
    let timer, pending, filled;
    try { localStorage.removeItem('kaowu.registration.v1'); } catch {}

    function message(text) {
        hint.textContent = text;
        hint.hidden = !text;
    }
    function reset() {
        clearTimeout(timer);
        pending?.abort();
        pending = null;
        message('');
        if (filled) {
            for (const field of ['student_id','name','qq']) {
                const input = form.elements.namedItem(field);
                input.value = '';
            }
            form.elements.gender.value = '男';
            filled = false;
        }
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
            if (profile) {
                filled = true;
                for (const key of ['student_id','name','qq','gender']) {
                    form.elements.namedItem(key).value = profile[key];
                }
                message('已填入上次报名资料，可直接修改。');
            } else message('未找到可沿用的资料，请手动填写。');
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
    return {reset};
}
