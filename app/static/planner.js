// 所有编辑先放在本地草稿，发布时一次提交完整安排。
async function openPlanner(exam) {
    const {el,btn,select,input,open,header,filters,main,api,path}=kw;
    const url=path(exam.id);
    let base=await api(url+'/manual-grouping-data');
    let draft, history=[], active=0, swap=null;
    const group=()=>({member_ids:[],classroom_rc_ids:[],locked:false});
    let people, roomIndex, leaderKey, poolKey;
    const person=id=>people.get(id);
    const rooms=g=>g.classroom_rc_ids.map(id=>roomIndex.get(id)).filter(Boolean)
        .sort((a,b)=>a.order-b.order).map(item=>item.room);
    const weight=g=>rooms(g).reduce((n,r)=>n+r.exam_count,0);
    const zones=[...new Set(base.classrooms.map(r=>r.zone))];
    const floor=r=>r.name.match(/(\d+)\d{2}(?!\d)/)?.[1]||'其他';
    const leaders=()=>new Set([draft.general,...Object.values(draft.heads)]);
    function reset() {
        people=new Map(base.registrations.map(r=>[r.id,r]));
        roomIndex=new Map(base.classrooms.map((room,order)=>[room.rc_id,{room,order}]));
        leaderKey=poolKey=null;
        draft={groups:structuredClone(base.groups),general:base.general_supervisor_id,
            heads:Object.fromEntries(base.supervisors.map(s=>[s.zone_name,s.registration_id]))};
        history=[]; swap=null;
    }
    function free() {
        const assigned=new Set([...leaders(),...draft.groups.flatMap(g=>g.member_ids)]);
        return base.registrations.filter(r=>!assigned.has(r.id));
    }
    function edit(fn) {
        history.push(structuredClone(draft));
        if(history.length>30) history.shift();
        fn(); swap=null; render();
    }
    async function autoPeople(redo) {
        if (redo && !await showConfirm('重排未锁定组','重排会清除未锁定组的人员及教室安排，保存前可撤销。')) return;
        edit(()=>{
            if(redo) draft.groups=draft.groups.filter(g=>g.locked);
            const pool=free();
            const limit=Number(size.value);
            function fill(g) {
                while(pool.length && g.member_ids.length<limit) {
                    const others=g.member_ids.map(person);
                    const score=r=>others.reduce((n,p)=>n+Number(experience.checked&&p.has_experience!==r.has_experience)*5+Number(gender.checked&&p.gender!==r.gender),0);
                    if (others.length) pool.sort((a,b)=>score(b)-score(a));
                    g.member_ids.push(pool.shift().id);
                }
            }
            draft.groups.filter(g=>!g.locked).forEach(fill);
            pool.sort((a,b)=>Number(b.has_experience)-Number(a.has_experience));
            while(pool.length) {
                const g=group(); fill(g); draft.groups.push(g);
            }
            active=0;
        });
    }
    function autoRooms() {
        const groups=draft.groups.filter(g=>!g.locked&&g.member_ids.length);
        if(!groups.length) throw Error('请先安排未锁定的人员组');
        edit(()=>{
            groups.forEach(g=>g.classroom_rc_ids=[]);
            const assigned=new Set(draft.groups.flatMap(g=>g.classroom_rc_ids));
            const queue=base.classrooms.filter(r=>!assigned.has(r.rc_id));
            const key=r=>r.zone+'-'+floor(r)+'-'+r.name;
            queue.sort((a,b)=>key(a).localeCompare(key(b),'zh',{numeric:true}));
            let left=queue.reduce((n,r)=>n+r.exam_count,0);
            groups.forEach((g,i)=>{
                const remaining=groups.length-i, target=left/remaining;
                while(queue.length && (!g.classroom_rc_ids.length || queue.length>=remaining)) {
                    const last=rooms(g).at(-1), next=queue[0];
                    if(last && remaining>1 && (weight(g)>=target ||
                       (weight(g)>=target-1 && (last.zone!==next.zone||floor(last)!==floor(next))))) break;
                    g.classroom_rc_ids.push(queue.shift().rc_id);
                    left-=next.exam_count;
                }
            });
        });
    }
    function assign(key,id,to) {
        const from=draft.groups.find(g=>g[key].includes(id));
        if(from?.locked || to?.locked) throw Error('请先解锁该组');
        if(from===to) return;
        edit(()=>{
            if(from) from[key]=from[key].filter(n=>n!==id);
            if(to) to[key].push(id);
        });
    }
    function attendee(r,g) {
        const line=el('div','','kwperson');
        const name=el('span',r.name+' · '+r.gender+(r.has_experience?' · 有经验':'')+' '+r.student_id);
        name.draggable=!g?.locked;
        name.ondragstart=e=>e.dataTransfer.setData('text/plain',String(r.id));
        line.append(name);
        if(!g?.locked) {
            line.append(btn(g?'调组':'加入',()=>{
                if(!draft.groups[active]) throw Error('请新增或点选目标小组');
                if(g===draft.groups[active]) throw Error('先点击另一个小组的组号作为目标');
                assign('member_ids',r.id,draft.groups[active]);
            },'light'));
            if(g) line.append(btn('移出',()=>assign('member_ids',r.id),'light'),btn(swap?.id===r.id?'取消':'互换',()=>{
                if(!swap||swap.id===r.id){swap=swap?null:r;render();return;}
                edit(()=>draft.groups.forEach(x=>x.member_ids=x.member_ids.map(id=>id===r.id?swap.id:id===swap.id?r.id:id)));
            },'light'));
        }
        line.append(btn('换人',async()=>{
            if(history.length) throw Error('请先保存当前安排再换人');
            await kw.person(exam,'replace',r,base,()=>openPlanner(exam));
        }));
        return line;
    }
    function drop(target,g) {
        target.ondragover=e=>e.preventDefault();
        target.ondrop=e=>{
            e.preventDefault();
            const id=Number(e.dataTransfer.getData('text/plain'));
            if(person(id)) try { assign('member_ids',id,g); } catch(err){showToast(err.message,'danger');}
        };
    }
    function leader(title,zone) {
        const box=el('label',title);
        const opts=[['','未指定'],...base.registrations.map(r=>[r.id,r.name+' '+r.student_id])];
        box.append(select(opts,v=>edit(()=>{
            if(!zone) draft.general=Number(v)||null;
            else if(v) draft.heads[zone]=Number(v);
            else delete draft.heads[zone];
        }), (zone?draft.heads[zone]:draft.general)||''));
        return box;
    }
    async function save(publish) {
        if(!await showConfirm(publish?'发布分组':'保存草稿',publish?'立即向学生发布当前安排？':base.is_finalized?'保存草稿会撤下已发布安排，确定继续？':'保存草稿？')) return;
        const finish=window.auroraBusy?.(publish?'正在发布分组':'正在保存草稿');
        try {
            base=await api(url+'/plan',{base,...draft,publish},'PUT');
            reset(); render();
            showToast(publish?'已发布分组':'草稿已保存','success');
        } finally { finish?.(); }
    }
    reset();
    open(exam.exam_name+' · 分组管理',()=>!history.length||showConfirm('退出分组','放弃未保存的分组调整？',true));
    const state=el('span'), summary=el('p'), heads=el('div','','kwbar'), bar=el('div','','kwbar');
    const search=input('姓名、学号、组号或教室',render);
    const size=select([['2','2 人一组'],['3','3 人一组'],['4','4 人一组']],render);
    const zone=select([['','所有楼栋'],...zones],render);
    const level=select([['','所有楼层'],...[...new Set(base.classrooms.map(floor))].map(v=>[v,v+' 层'])],render);
    function flag(text,on) {
        const label=el('label'), box=el('input');
        box.type='checkbox'; box.checked=on; box.onchange=render;
        label.append(box,' '+text); bar.append(label); return box;
    }
    const experience=flag('新老搭配',true), gender=flag('男女搭配',true), issues=flag('仅异常',false);
    header.append(state,btn('撤销',()=>{if(history.length){draft=history.pop();swap=null;render();}}),
        btn('保存草稿',()=>save(false)),btn('发布分组',()=>save(true),'primary'),
        btn('导出考务安排',async()=>{
            if(history.length) throw Error('请先保存修改');
            if(base.is_finalized||await showConfirm('导出考务安排','当前为未发布草稿，仍然导出？')) location.href=url+'/grouping-result/export';
        }));
    bar.append(size,btn('分配剩余人员',()=>autoPeople(false)),btn('重排未锁定组',()=>autoPeople(true)),
        btn('自动分教室',autoRooms),btn('＋ 新增小组',()=>edit(()=>{active=draft.groups.push(group())-1;})),
        search,zone,level);
    const rules=el('section');
    Object.assign(rules.dataset,{fold:'plannerRules',title:'负责人、分组规则与筛选',icon:'quiz'});
    rules.append(heads,bar);
    filters.append(rules,summary);
    window.kaowuFolds?.mount(filters);
    main.className='board';
    const pool=el('aside'), grid=el('div','','kwgroups'), cards=new WeakMap();
    const pending=el('section'), assignedGroups=el('section');
    Object.assign(pending.dataset,{fold:'plannerPool',title:'待安排',icon:'folder'});
    Object.assign(assignedGroups.dataset,{fold:'plannerGroups',title:'分组结果',icon:'desk'});
    pending.append(pool);
    assignedGroups.append(grid);
    main.replaceChildren(pending,assignedGroups);
    window.kaowuFolds?.mount(main);
    drop(pool);
    function render() {
        const groups=draft.groups;
        active=Math.max(0,Math.min(active,groups.length-1));
        const available=free(), assigned=new Set(groups.flatMap(g=>g.classroom_rc_ids));
        const unassigned=base.classrooms.filter(r=>!assigned.has(r.rc_id));
        state.textContent=history.length?'预览 · 未保存':base.is_finalized?'已发布':'草稿';
        summary.textContent=`共 ${base.registrations.length} 人 · 已分组 ${new Set(groups.flatMap(g=>g.member_ids)).size} 人 · 待安排 ${available.length} 人 · ${groups.length} 组 · 待分配教室 ${unassigned.length} / ${base.classrooms.length}　`+
            (swap?'请点击另一人的互换按钮，与 '+swap.name+' 互换':groups.length?'点击组号选定目标，再点加入或调组。当前目标为第 '+(active+1)+' 组':'请先分配人员或新增小组');
        const nextLeaders=JSON.stringify([draft.general,draft.heads]);
        if (nextLeaders!==leaderKey) {
            heads.replaceChildren(leader('总负责人'),...zones.map(z=>leader(z+'负责人',z)));
            leaderKey=nextLeaders;
        }

        const q=search.value.trim();
        const match=r=>r&&(r.name.includes(q)||r.student_id.includes(q));
        const region=r=>(!zone.value||zone.value===r.zone)&&(!level.value||level.value===floor(r));
        const nextPool=JSON.stringify([available.map(r=>r.id),unassigned.map(r=>r.rc_id),q,zone.value,level.value]);
        if (nextPool!==poolKey) {
            poolKey=nextPool;
            pool.replaceChildren();
            pool.append(el('h6','待安排人员'));
            available.filter(match).forEach(r=>pool.append(attendee(r)));
            pool.append(el('h6','待分配教室 · 点击加入目标组','mt-4'));
            const addRoom=r=>{
                if(!draft.groups[active]) throw Error('请先创建小组');
                assign('classroom_rc_ids',r.rc_id,draft.groups[active]);
            };
            const candidates=unassigned.filter(r=>region(r)&&r.name.includes(q));
            if(candidates.length) pool.append(btn('分配以上筛选范围内全部教室',()=>{
                if(!draft.groups[active]||draft.groups[active].locked) throw Error('请选择未锁定组');
                edit(()=>draft.groups[active].classroom_rc_ids.push(...candidates.map(r=>r.rc_id)));
            }));
            candidates.forEach(r=>pool.append(btn(r.name+(r.exam_count===2?' ×2':''),()=>addRoom(r),'light')));
        }
        let shown=0;
        groups.forEach((g,i)=>{
            const list=rooms(g), warning=!g.member_ids.length||list.length===0&&base.classrooms.length>0||g.member_ids.length!==Number(size.value);
            const title='第'+(i+1)+'组';
            if(issues.checked&&!warning || (zone.value||level.value)&&!list.some(region) ||
                q&&!title.includes(q)&&!list.some(r=>r.name.includes(q))&&!g.member_ids.some(id=>match(person(id)))) return;
            const key=JSON.stringify([i,g.member_ids,g.classroom_rc_ids,g.locked,warning,g.member_ids.includes(swap?.id)?swap.id:null]);
            const cached=cards.get(g);
            let card=cached?.card;
            if (cached?.key!==key) {
                card=el('article','','kwgroup'+(warning?' warn':'')+(i===active?' active':''));
                drop(card,g);
                card.append(btn(title,()=>{active=i;render();},active===i?'primary':'light'),
                    btn(g.locked?'解锁':'锁定',()=>edit(()=>g.locked=!g.locked),'light'),
                    btn('删除',async()=>{if(!g.locked&&await showConfirm('解散小组','解散该组并释放成员和教室？',true))edit(()=>draft.groups.splice(i,1));},'outline-danger'),
                    ' '+g.member_ids.length+' 人 · '+weight(g)+' 考场');
                g.member_ids.forEach(id=>{
                    const r=person(id);
                    if(r) card.append(attendee(r,g));
                    else card.append(btn('移除失效成员',()=>edit(()=>g.member_ids=g.member_ids.filter(k=>k!==id))));
                });
                list.forEach(r=>{
                    const b=btn(r.name+(r.exam_count===2?' ×2':'')+' ×',()=>assign('classroom_rc_ids',r.rc_id));
                    b.className='btn btn-sm btn-outline-primary kwroom';b.title='移回待分配区';card.append(b);
                });
                cards.set(g,{card,key});
            }
            card.classList.toggle('active',i===active);
            card.firstElementChild.classList.toggle('btn-primary',i===active);
            card.firstElementChild.classList.toggle('btn-light',i!==active);
            if (grid.children[shown]!==card) grid.insertBefore(card,grid.children[shown]||null);
            shown++;
        });
        while (grid.childElementCount>shown) grid.lastElementChild.remove();
        pending.querySelector('.fold-summary').textContent=available.length+' 人 · '+unassigned.length+' 间';
        assignedGroups.querySelector('.fold-summary').textContent=groups.length+' 组';
    }
    render();
}
