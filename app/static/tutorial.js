async function loadTutorial(previewId, questionRequest) {
    const {by,api,btn,el,select,form}=kw;
    const box=by('videoAdmin'), url='/api/admin/tutorials';
    try {
        const [data,questions]=await Promise.all([api(url),questionRequest || api('/api/admin/training/questions')]);
        const bar=el('div','','kwbar'), tools=el('div','','kwbar'), info=el('p'), player=el('video');
        player.controls=true;
        player.preload='metadata';
        player.style='width:100%;max-height:430px;background:#111;border-radius:10px;margin-bottom:12px';
        const target=select([[0,'新招募默认视频'],...(window.latestRecruitList||[]).map(x=>[x.id,x.exam_name])],()=>{
            source.value=current(); preview();
        },trainingFilter.value || '0');
        const current=()=>target.value==='0'?data.default:data.bindings[target.value];
        const source=select(data.videos.map(v=>[v.id,v.id+' · '+v.name]),preview,previewId??current());
        const download=el('a','下载视频','btn btn-sm btn-outline-secondary');
        download.target='_blank';download.rel='noopener noreferrer';
        const mock=el('input'), label=el('label');
        mock.type='checkbox'; label.append(mock,' 模拟节点题');
        const asked=new Set();
        player.ontimeupdate=async()=>{
            if(!mock.checked||player.paused)return;
            const q=questions.find(q=>q.is_active&&!asked.has(q.id)&&player.currentTime>=q.trigger_seconds);
            if(!q)return;
            asked.add(q.id);player.pause();
            const answer=await showConfirm('模拟节点题',q.prompt+'\n'+q.options.map((v,i)=>(i+1)+'. '+v).join('\n'),false,{inputLabel:'选项序号',accept:'提交答案'});
            if(answer!==null) {
                const correct = Number(answer) === q.correct_option_index + 1;
                showToast(correct ? '回答正确' : '正确答案为 '+q.options[q.correct_option_index], correct ? 'success' : 'warning');
            }
        };
        function preview() {
            asked.clear();
            const v=data.videos.find(v=>v.id===Number(source.value));
            const src=v.url||url+'/'+v.id;
            player.pause();player.removeAttribute('src');
            if(v.available)player.src=src;
            player.load();
            download.hidden=player.hidden=!v.available;
            download.href=src;
            download.download=v.name+'.mp4';
            info.textContent=(v.id===current()?'当前使用':'仅预览，尚未应用')+' · '+
                (!v.available?'未配置视频':v.url?'外部链接':(v.size/1048576).toFixed(1)+' MB')+
                ' · '+formatTrainingSeconds(v.duration)+' · 管理员观看不计学习进度，题库由所有考试共用';
        }
        function create(local) {
            const add=form(local?'上传 MP4':'添加 HTTPS 视频直链',async (values,f)=>{
                const finish=window.auroraBusy?.(local?'正在上传培训视频':'正在添加视频链接');
                try {
                    const out=await api(url,new FormData(f));
                    await loadTutorial(out.id);
                    showToast('视频已添加到视频库','success');
                } finally { finish?.(); }
            },'添加到视频库');
            const file=add(local?'file':'url',local?'视频文件':'视频地址','',local?'file':'url');
            file.parentElement.className='wide';
            const seconds=add('duration','时长（秒）','','number');
            seconds.min=1;
            file.onchange=()=>{
                const video=el('video');
                const src=local?URL.createObjectURL(file.files[0]):file.value;
                video.preload='metadata';
                video.onloadedmetadata=()=>{
                    seconds.value=Math.ceil(video.duration);
                    if(local)URL.revokeObjectURL(src);
                };
                video.src=src;
            };
            if(local)file.accept='video/mp4';
        }
        bar.append(target,source,btn('应用视频',async()=>{
            if(!await showConfirm('应用视频','确认应用到「'+target.selectedOptions[0].text+'」？请先核对视频时长及节点题。'))return;
            await api(url+'/'+source.value,{recruit_id:Number(target.value)},'PUT');
            if(target.value==='0')data.default=Number(source.value);
            else data.bindings[target.value]=Number(source.value);
            preview();
            loadTrainingOverview();
        },'primary'),btn('上传 MP4',()=>create(true)),btn('添加外链',()=>create(false)),download);
        tools.append(select([0.5,1,1.25,1.5,2].map(v=>[v,v+' 倍速']),v=>player.playbackRate=Number(v),1),label,
            btn('用当前时间出题',()=>{
                player.pause();resetTrainingQuestionForm();
                by('trainingQuestionTrigger').value=formatTrainingSeconds(Math.floor(player.currentTime));
                by('trainingQuestionPrompt').focus();
            }));
        box.replaceChildren(bar,info,player,tools);
        preview();
    } catch(e){box.textContent=e.message;}
}
document.getElementById('training-tab').addEventListener('hide.bs.tab',()=>document.querySelector('#videoAdmin video')?.pause());
