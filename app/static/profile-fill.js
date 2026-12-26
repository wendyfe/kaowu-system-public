// Only an explicitly remembered, successful registration can fill a student ID locally.
function createProfileFill(form, exam) {
    const {phone,student_id:id,gender,has_experience:experience,qq} = form.elements;
    const name = form.elements.namedItem('name');
    const hint = document.getElementById('profileHint');
    const remember = document.getElementById('rememberProfile');
    const forget = document.getElementById('forgetProfile');
    const key = 'kaowu.registration.v1';
    const defaultQQ = qq.placeholder;
    const touched = new Set();
    let timer, request, matched, fromDevice = false;

    function message(text) {
        hint.textContent = text;
        hint.hidden = !text;
    }
    function read() {
        try {
            const item = JSON.parse(localStorage.getItem(key));
            if (item && item.expires > Date.now() && /^[0-9]{8}$/.test(item.student_id)) return item;
            if (item) localStorage.removeItem(key);
        } catch {}
        return null;
    }
    function canReuse() {
        return matched?.phone === phone.value && matched.student_id === id.value &&
            matched.can_reuse_qq && exam.selectedOptions[0]?.dataset.reuse === 'true';
    }
    function syncQQ() {
        const reuse = canReuse();
        qq.required = !reuse;
        qq.placeholder = reuse ? '沿用上次 QQ 号，输入可更换' : defaultQQ;
        qq.title = qq.placeholder;
    }
    function cancel() {
        clearTimeout(timer);
        request?.abort();
        request = null;
    }
    function clearMatch(changed) {
        cancel();
        if (matched) {
            if (fromDevice && changed !== id) id.value = '';
            name.value = qq.value = '';
            gender.value = '男';
            experience.value = 'false';
            remember.checked = false;
            touched.clear();
        }
        matched = null;
        fromDevice = false;
        message('');
        syncQQ();
    }
    function fill(profile, local) {
        if (local) id.value = profile.student_id;
        matched = {phone:phone.value,student_id:id.value,can_reuse_qq:profile.can_reuse_qq};
        fromDevice = local;
        if (!touched.has('name') && !name.value) name.value = profile.name;
        if (!touched.has('gender')) gender.value = profile.gender;
        if (!touched.has('has_experience')) experience.value = String(profile.has_experience);
        if (local) remember.checked = true;
        syncQQ();
        message((local ? '已从本机' : '已从上次报名记录') + '填入资料，请核对姓名、性别和考务经验。');
    }
    async function lookup(number, student) {
        const pending = request = new AbortController();
        try {
            const res = await fetch('/api/reg/profile',{
                method:'POST',body:new URLSearchParams({phone:number,student_id:student}),
                cache:'no-store',signal:pending.signal
            });
            if (!res.ok) throw Error();
            const {profile} = await res.json();
            if (pending.signal.aborted || phone.value !== number || id.value !== student) return;
            if (profile) fill(profile,false);
            else message('未匹配到历史资料，请手动填写。');
        } catch {
            if (!pending.signal.aborted) message('暂时无法回填，请手动填写，不影响报名。');
        }
    }
    function identify(event) {
        if (matched && matched.phone === phone.value && matched.student_id === id.value) return;
        clearMatch(event.target);
        const number = phone.value;
        if (!/^[0-9]{11}$/.test(number)) return;
        const saved = read();
        if (event.target === phone && saved?.phone === number && (!id.value || id.value === saved.student_id)) {
            fill(saved,true);
            return;
        }
        const student = id.value;
        if (/^[0-9]{8}$/.test(student)) timer = setTimeout(()=>lookup(number,student),300);
    }
    phone.addEventListener('input',identify);
    id.addEventListener('input',identify);
    exam.addEventListener('change',syncQQ);
    form.addEventListener('input',event=>touched.add(event.target.name));
    forget.hidden = !read();
    forget.onclick = () => {
        try { localStorage.removeItem(key); }
        catch { message('无法清除，请在浏览器中清除此网站的数据。'); return; }
        if (fromDevice) clearMatch();
        remember.checked = false;
        forget.hidden = true;
        message('已清除本机保存的资料。');
    };
    function success(data, save) {
        cancel();
        matched = null;
        fromDevice = false;
        touched.clear();
        syncQQ();
        message('');
        try {
            if (save) {
                const record = {
                    phone:data.get('phone'),student_id:data.get('student_id'),name:data.get('name'),
                    gender:data.get('gender'),has_experience:data.get('has_experience') === 'true',
                    can_reuse_qq:true,expires:Date.now()+90*86400000
                };
                localStorage.setItem(key,JSON.stringify(record));
            } else if (read()?.phone === data.get('phone')) localStorage.removeItem(key);
            forget.hidden = !read();
        } catch {
            if (save) message('报名已成功，浏览器未能保存本机资料。');
        }
    }
    return {syncQQ,canReuse,success};
}
