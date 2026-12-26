"""Optional smoke test with an isolated Chrome profile and a local FastAPI TestClient."""
from pathlib import Path
import subprocess
import tempfile


def smoke(client):
    import socket
    import threading
    import uvicorn
    import main
    from playwright.sync_api import sync_playwright

    sock = socket.socket()
    sock.bind(('127.0.0.1', 0))
    origin = f'http://127.0.0.1:{sock.getsockname()[1]}'
    server = uvicorn.Server(uvicorn.Config(main.app, log_level="error"))
    threading.Thread(target=server.run, kwargs={"sockets":[sock]}, daemon=True).start()

    client.post('/api/recruit/1/manage', json={'archive': False})
    errors = []
    with sync_playwright() as pw, tempfile.TemporaryDirectory() as directory:
        sample = Path(directory) / 'sample.mp4'
        subprocess.run(['ffmpeg', '-loglevel', 'error', '-f', 'lavfi', '-i',
                        'color=c=blue:s=320x240:d=6', '-c:v', 'libx264', str(sample)], check=True)
        browser = pw.chromium.launch(channel='chrome', headless=True)
        page = browser.new_page(viewport={'width': 1430, 'height': 900})
        page.set_default_timeout(10000)
        page.on('pageerror', lambda e: errors.append(str(e)))
        page.on('dialog', lambda d: (print(d.message,flush=True), d.accept()))
        page.context.add_cookies([{'name':k,'value':v,'url':origin} for k,v in client.cookies.items()])
        check_first_paint(page, origin)
        page.goto(origin+'/admin',wait_until='domcontentloaded')

        def click(label):
            page.get_by_role('button', name=label, exact=True).first.click()

        assert not page.locator('.aur-ball,.aur-toggle,#aur-settings').count()
        assert not page.locator('#addRecruitForm').is_visible()
        panel = page.locator('#recruit-panel')
        assert panel.locator('.fold-trigger').count() == 1
        assert panel.locator('[data-fold=exams] #examSearch').is_visible()
        name = panel.locator('#recruitTable tbody td').first.inner_text()
        page.fill('#examSearch', '无此考试')
        assert panel.locator('#examEmpty').is_visible()
        assert not panel.locator('tbody tr').count()
        page.locator('#examReset').click()
        page.fill('#examSearch', name)
        page.select_option('#examStatus','已归档')
        assert not panel.locator('tbody tr').count()
        page.select_option('#examStatus','全部')
        with page.expect_response('**/api/recruit/admin-list'):
            page.locator('#examRefresh').click()
        assert page.input_value('#examSearch') == name
        assert page.input_value('#examStatus') == '全部'
        assert panel.locator('tbody tr').count() == 1
        page.locator('#examReset').click()
        publish = page.locator('#publishToggle')
        publish.click()
        page.fill('#publishBox [name=exam_name]', '折叠测试')
        publish.click()
        publish.click()
        assert page.input_value('#publishBox [name=exam_name]') == '折叠测试'
        publish.click()
        more = page.locator('#recruitTable .row-more').first
        more.click()
        menu = page.locator('#row-menu')
        assert menu.is_visible()
        assert '更多' not in menu.inner_text()
        assert menu.get_by_role('menuitem', name='操作记录').count() == 1
        page.keyboard.press('ArrowDown')
        assert page.evaluate('document.activeElement.textContent') == '编辑'
        page.keyboard.press('Escape')
        assert not menu.is_visible()
        assert more.evaluate('el => el === document.activeElement')
        more.click()
        menu.get_by_role('menuitem', name='操作记录').click()
        page.locator('#workspace[open]').wait_for()
        click('← 返回')
        click('名单')
        page.get_by_text('王五', exact=True).first.wait_for()
        click('换人')
        for name, value in dict(name='赵六',student_id='00000004',phone='13000000004',
                                qq='123456',bank_name='第二测试支行',bank_account='01234567891234',
                                repeat='01234567891234').items():
            page.locator('#entry [name='+name+']').fill(value)
        for name, value in [('gender','女'),('experience','有')]:
            page.locator('#entry [name='+name+']').select_option(value)
        assert page.locator('#entry form').evaluate('f=>f.checkValidity()')
        click('确认替换')
        page.locator('.ui-confirm .btn-outline-secondary').click()
        assert page.locator('#entry [name=name]').input_value() == '赵六'
        page.route('**/api/recruit/1/people', lambda r:r.fulfill(status=409,json={'detail':'名单已更新'}), times=1)
        click('确认替换')
        page.get_by_role('dialog', name='确认替换').get_by_role('button', name='确定').click()
        page.locator('#entry [role=alert]').wait_for()
        assert page.locator('#entry [role=alert]').inner_text() == '名单已更新'
        assert page.locator('#entry [name=name]').input_value() == '赵六'
        click('确认替换')
        page.get_by_role('dialog', name='确认替换').get_by_role('button', name='确定').click()
        page.get_by_text('赵六', exact=True).first.wait_for()
        with page.expect_download() as download:
            click('导出名单')
            page.locator('.ui-confirm .btn-primary').click()
        from openpyxl import load_workbook
        with download.value.path().open('rb') as exported:
            rows = list(load_workbook(exported).active.values)
        assert len(rows)==3 and '赵六' in str(rows) and '王五' not in str(rows)
        page.locator('#workspace #toast.show').wait_for()
        assert '人员名单已生成' in page.locator('#toastMessage').inner_text()
        click('← 返回')
        click('分组')
        page.locator('.kwgroup').first.wait_for()
        click('重排未锁定组')
        page.locator('.ui-confirm .btn-primary').click()
        groups = page.locator('[aria-controls="fold-plannerGroups"]')
        before = page.locator('.kwgroups').text_content()
        groups.click()
        groups.click()
        assert page.locator('.kwgroups').text_content() == before
        click('自动分教室')
        click('撤销')
        click('撤销')
        with page.expect_response('**/api/recruit/1/plan') as response:
            click('发布分组')
            page.locator('.ui-confirm .btn-primary').click()
        assert response.value.ok
        page.locator('#workspace header button:disabled').wait_for(state='detached')
        click('← 返回')
        page.locator('#recruitTable button[aria-label$=培训进度]').first.click()
        assert page.input_value('#trainingRecruitFilter') == '1'
        # The shared CSS pill must line up with the active tab without a WebGL overlay.
        page.wait_for_function('''() => {
            const nav = document.querySelector('#adminTabs.sliding');
            if (!nav) return false;
            const active = nav.querySelector('.nav-link.active');
            const pill = getComputedStyle(nav, '::before');
            const pos = new DOMMatrix(pill.transform);
            return pos.e === active.offsetLeft && pos.f === active.offsetTop &&
                   parseFloat(pill.width) === active.offsetWidth;
        }''')
        assert page.locator('#adminTabs canvas').count() == 0
        assert page.locator('#training-tab.active').is_visible()
        page.locator('#trainingTable tbody tr').first.wait_for()
        assert page.locator('#trainingTotal').inner_text() == '2'
        assert not page.locator('#trainingRecruitFilter option[value=""], .training-stats .ui-meter').count()
        assert page.locator('#trainingTable tbody tr').first.locator('td').count() == 8
        assert page.locator('.training-stats .card').evaluate_all(
            'cards=>cards.length===5 && new Set(cards.map(c=>c.offsetHeight)).size===1')
        assert page.locator('#trainingTable .ui-meter').first.evaluate('''line=>{
            const [bar,label]=[...line.children].map(el=>el.getBoundingClientRect());
            return bar.top > label.bottom && bar.left === label.left;
        }''')
        toggle = page.locator('#trainingTable tbody button').first
        toggle.click()
        assert '完成时间' in page.locator('.training-detail').inner_text()
        toggle.click()
        assert not page.locator('.training-detail').count()
        page.evaluate("""refreshTrainingRecruitFilter([
            {id:4,exam_name:'旧场次'},{id:9,exam_name:'无需培训',training_required:false},
            {id:7,exam_name:'最新场次'}])""")
        assert page.input_value('#trainingRecruitFilter') == '7'
        page.evaluate("refreshTrainingRecruitFilter([])")
        assert page.locator('#trainingRecruitFilter').is_disabled()
        assert not page.locator('#trainingTable tbody tr').count()
        page.evaluate("refreshTrainingRecruitFilter(window.latestRecruitList)")
        page.locator('#trainingTable tbody tr').first.wait_for()
        assert not page.locator('#videoAdmin video').count()
        assert page.locator('[aria-controls=fold-questions]').get_attribute('aria-expanded') == 'false'
        page.locator('[aria-controls=fold-progress]').click()
        assert page.locator('#trainingRate').is_visible()
        page.locator('#trainingTotal').click()
        page.fill('#trainingSearch','赵六')
        page.wait_for_function("document.querySelectorAll('#trainingTable tbody tr').length===1")
        assert '赵六' in page.locator('#trainingTable tbody').inner_text()
        page.locator('#trainingTotal').click()
        page.wait_for_function("document.querySelectorAll('#trainingTable tbody tr').length===2")
        page.evaluate("""Object.defineProperty(navigator,'clipboard',{configurable:true,
            value:{writeText:async value=>window.copiedTraining=value}})""")
        click('只看未完成')
        page.locator('#copyTrainingPhones').click()
        page.wait_for_function("window.copiedTraining?.includes('13000000004')")
        page.locator('#trainingSort').select_option('asc')
        page.set_viewport_size({'width':390, 'height':844})
        assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
        page.set_viewport_size({'width':1430, 'height':900})
        page.locator('[aria-controls=fold-videos]').click()
        click('上传 MP4')
        page.locator('#entry input[type=file]').set_input_files(sample)
        page.wait_for_function("document.querySelector('#entry [name=duration]').value === '6'")
        click('添加到视频库')
        player = page.locator('#videoAdmin video')
        player.wait_for()
        page.wait_for_function("document.querySelector('#videoAdmin video').readyState >= 1")
        page.locator('#videoAdmin select').last.select_option('1.5')
        player.evaluate('v=>{v.muted=true;v.currentTime=2;return v.play()}')
        page.wait_for_function("document.querySelector('#videoAdmin video').currentTime > 2.3")
        assert player.evaluate('v=>v.playbackRate') == 1.5
        videos = page.locator('[aria-controls="fold-videos"]')
        videos.click()
        assert player.evaluate('v=>v.paused')
        videos.click()
        click('用当前时间出题')
        questions = page.locator('[aria-controls="fold-questions"]')
        assert questions.get_attribute('aria-expanded') == 'true'
        assert page.locator('#trainingQuestionTrigger').input_value()
        page.fill('#trainingQuestionPrompt', '保留草稿')
        click('全部收起')
        assert page.locator('#trainingQuestionManager').evaluate('el=>!!el.closest("[inert]")')
        questions.click()
        assert page.input_value('#trainingQuestionPrompt') == '保留草稿'
        page.locator('#classroom-tab').click()
        room = page.locator('.room-tile').first
        room.wait_for()
        building = page.locator('#classroomList .fold-trigger').first
        building.click()
        assert building.get_attribute('aria-expanded') == 'false'
        building.click()
        assert room.locator('.room-state').inner_text() == '已启用'
        room.locator('.row-more').click()
        assert page.locator('#row-menu button').all_text_contents() == ['禁用','删除']
        page.get_by_role('menuitem',name='删除').click()
        page.locator('.ui-confirm').get_by_text('取消').click()
        room.locator('.classroom-edit').click()
        page.locator('#classroomModal.show').wait_for()
        assert page.locator('#formClassName').input_value() == room.locator('strong').inner_text()
        page.locator('#classroomModal .btn-close').click()
        page.locator('#classroomModal').wait_for(state='hidden')
        check_publish_from_history(page, origin)
        check_large_lists(page, origin)
        check_aurora(page, origin)
        check_progress_meters(page,origin)
        check_shared_surfaces(page,origin)
        check_tool_lists(page,origin)
        check_profile_fill(page,origin)
        assert not errors, errors
        browser.close()
        server.should_exit = True


def check_aurora(page, origin):
    page.set_viewport_size({'width': 390, 'height': 844})
    page.goto(origin + '/admin')
    page.locator('#recruitTable tbody tr').first.wait_for()
    assert page.locator('#recruitTable tbody tr').first.evaluate(
        "row => getComputedStyle(row).display === 'grid'")
    page.fill('#examSearch','测试')
    assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
    page.locator('#examReset').click()
    assert page.locator('#recruitTable tbody tr').first.locator('td').count() == 7
    page.locator('.aur-mode').select_option('light')
    page.route('**/api/training/status', lambda route: route.fulfill(json={
        'name':'测试', 'student_id':'00000001', 'video_available':False,
        'duration_seconds':100, 'max_watched_seconds':30, 'questions':[]
    }))
    for path in ['/', '/student', '/training', '/admin/login']:
        page.goto(origin + path)
        assert page.locator('.aur-mode').input_value() == 'light'
        assert not page.locator('.aur-ball,.aur-toggle,.aur-adjust,#aur-settings').count()
        assert page.evaluate("getComputedStyle(document.body, '::before').animationName") == 'none'
        if path == '/training':
            playback = page.locator('[aria-controls="fold-learning"]')
            playback.click()
            assert '30%' in playback.text_content()
            assert page.locator('#videoMissing').is_visible()
            playback.click()
        if path == '/student':
            for choice in ('studentFemale', 'studentMale', 'experienced', 'newStudent'):
                page.locator(f'label[for="{choice}"]').click()
                assert page.locator('#' + choice).is_checked()
            page.locator('a[href="#myRegForm"]').click()
            page.locator('#myStudentId').wait_for()
            assert page.evaluate("document.activeElement.id") == 'myStudentId'
        assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
    page.locator('.aur-mode').select_option('balanced')
    page.emulate_media(reduced_motion='reduce')
    assert page.evaluate("getComputedStyle(document.body, '::before').animationName") == 'none'


def check_first_paint(page, origin):
    # Hold each response independently so a warm cache cannot mask the raw form.
    for path, panel, form, keys in [
        ('/admin', '#recruit-panel', '#addRecruitForm', ['exams']),
        ('/student', '.content-wrapper', '#myRegForm', ['register', 'lookup']),
    ]:
        probe = page.context.browser.new_page(storage_state=page.context.storage_state())
        probe.set_default_timeout(15000)
        probe.add_init_script(f'''
            for (const key of {keys!r}) localStorage.setItem('kaowu.fold.v1.' + key, 'false');
        ''')
        pending = {}
        def release(name):
            for _ in range(200):
                if name in pending:
                    pending[name].continue_()
                    return
                probe.wait_for_timeout(25)
            raise AssertionError(f'{name} was never requested')

        probe.route('**/folds.js*', lambda route: pending.update(folds=route))
        probe.route('**/bootstrap.bundle.min.js', lambda route: pending.update(bootstrap=route))
        try:
            probe.goto(origin + path, wait_until='commit')
            probe.locator(form).wait_for(state='attached')
            assert probe.locator(form).is_hidden()
            probe.wait_for_function("document.querySelector('script[src*=\"folds.js\"]') !== null")
            release('folds')
            buttons = probe.locator(panel + ' .fold-trigger')
            buttons.first.wait_for()
            assert buttons.count() == len(keys)
            assert probe.locator(form).is_hidden()
            assert probe.locator(panel + ' .fold-trigger[aria-expanded=true]').count() == 0
            height = buttons.first.evaluate('b=>b.closest("[data-fold]").offsetHeight')
            release('bootstrap')
            probe.wait_for_load_state('domcontentloaded')
            assert probe.locator(form).is_hidden()
            assert buttons.first.evaluate('b=>b.closest("[data-fold]").offsetHeight') == height
        finally:
            probe.close()


def check_large_lists(page, origin):
    page.goto(origin+'/admin')
    page.locator('#recruitTable tbody tr').first.wait_for()
    rows = [dict(id=i,name=f'测试{i}',student_id=str(i),phone='13000000000',gender='女',qq='10000')
            for i in range(1,66)]
    page.route('**/api/recruit/1/registrations', lambda r:r.fulfill(json=rows))
    page.route('**/api/export/1*', lambda r:r.fulfill(body=b'test',
               content_type='application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'))
    page.evaluate("kw.roster({id:1,exam_name:'跨页测试'})")
    panel = page.locator('#workspace')
    assert panel.locator('tbody tr').count() == 50
    panel.get_by_label('选择 测试1',exact=True).check()
    panel.get_by_text('下一页',exact=True).click()
    assert panel.locator('tbody tr').count() == 15
    panel.get_by_label('选择 测试51',exact=True).check()
    panel.get_by_text('上一页',exact=True).click()
    assert panel.get_by_label('选择 测试1',exact=True).is_checked()
    for suffix in ['?ids=1,51','']:
        with page.expect_request('**/api/export/1*') as request, page.expect_download():
            panel.get_by_text('导出名单',exact=True).click()
            page.locator('.ui-confirm .btn-primary').click()
        assert request.value.url == origin+'/api/export/1'+suffix
        panel.get_by_text('清空勾选',exact=True).click()
    panel.get_by_text('← 返回',exact=True).click()
    page.unroute('**/api/recruit/1/registrations')
    page.unroute('**/api/export/1*')
    # Simulate the DOM move Sortable performs before the drop callback.
    assert page.evaluate("""() => {
        const teacher=(id,gender)=>({id,gender,name:'监考'+id,college:'学院'+id});
        invigilatorPlan={rows:[0,1,2].map(i=>({'考场号':i,'考场名称':'A'+i,'实体教室':'A'+i,
            jia:teacher(i*2+1,'男'),yi:teacher(i*2+2,'女')}))};
        renderInvigilatorEditor();
        const slots=[...document.querySelectorAll('#invigilatorEditor .invigilator-slot')];
        function move(from,to) {
            to.append(from.firstElementChild);
            Sortable.get(from).option('onEnd')({from,to});
        }
        move(slots[0],slots[2]);
        move(slots[0],slots[1]);
        return slots.every(s=>s.isConnected && s.childElementCount===1) &&
          slots.map(s=>s.firstElementChild.dataset.teacherId).join(',')==='3,2,1,4,5,6' &&
          invigilatorPlan.rows[0].jia.id===3 && invigilatorPlan.rows[0].yi.id===2;
    }""")

def check_publish_from_history(page, origin):
    page.goto(origin+'/admin')
    page.locator('#recruitTable tbody tr').first.wait_for()
    page.fill('#examSearch','历史')
    page.select_option('#examStatus','已归档')
    page.locator('#publishToggle').click()
    page.fill('#publishBox [name=exam_name]', '新增考试')
    page.fill('#publishBox [name=need_num]', '20')
    page.fill('#publishBox [name=qq_group]', 'https://qm.qq.com/q/test')
    page.locator('#publishClassroomTree .classroom-checkbox-publish').first.wait_for(state='attached')
    page.route('**/api/recruit/add', lambda r:r.fulfill(json={'msg':'发布成功'}))
    page.route('**/api/recruit/admin-list', lambda r:r.fulfill(json=[
        {'id':2,'exam_name':'新增考试','status':'进行中','need_num':20,'registered':0}
    ]))
    page.locator('#addRecruitForm button[type=submit]').click()
    page.locator('#recruitTable').get_by_text('新增考试',exact=True).wait_for()
    assert page.input_value('#examStatus') == page.input_value('#examSearch') == ''
    assert page.locator('#publishBox').is_hidden()
    page.unroute('**/api/recruit/add')
    page.unroute('**/api/recruit/admin-list')

def check_profile_fill(page, origin):
    page.route('**/api/recruit/list',lambda r:r.fulfill(json=[
        dict(id=90,exam_name='回填测试',remaining=10,need_num=20,can_reuse_qq=True,end_time='不限时')]))
    page.route('**/api/reg',lambda r:r.fulfill(json=dict(reg_id=90,training_required=False,msg='测试成功')))
    page.goto(origin+'/')
    page.set_viewport_size({'width':390,'height':700})
    page.get_by_role('link',name='我的报名',exact=True).click()
    page.locator('#myStudentId').wait_for()
    assert page.locator('[aria-controls="fold-lookup"]').get_attribute('aria-label') == '我的报名'
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
    page.route('**/api/my-registrations', lambda r:r.fulfill(json=dict(code=0,data=[
        dict(reg_id=i,exam_name='测试项目',max_watched_seconds=i,is_completed=i==2,
             payment_required=True,payment_completed=i==2) for i in range(3)])))
    page.fill('#myStudentId','00000002')
    page.fill('#myPhone','13000000002')
    page.get_by_role('button',name='查询报名记录').click()
    for name in ['开始培训','继续学习','复习培训视频','查看或修改收款信息']:
        page.get_by_role('button',name=name,exact=True).wait_for()
    assert page.get_by_role('button',name='填写收款信息').count() == 2
    page.unroute('**/api/my-registrations')
    page.get_by_role('button',name='全部收起').click()
    page.goto(origin+'/')
    page.get_by_role('link',name='我要报名',exact=True).click()
    page.locator('#examSelect').wait_for()
    assert page.locator('[aria-controls="fold-register"]').get_attribute('aria-label') == '我要报名'
    assert page.locator('[data-fold="register"] .fold-summary').inner_text() == ''
    page.set_viewport_size({'width':1430,'height':900})
    page.locator('#examSelect option[value="90"]').wait_for(state='attached')
    submit_button = page.locator('#regForm [type=submit]')
    submit_button.click()
    assert page.locator('#examError').is_visible()
    assert page.evaluate("document.activeElement.id") == 'examSelect'
    page.select_option('#examSelect','90')
    assert not page.locator('#examError').is_visible()
    page.fill('#regPhone','13000000002')
    page.get_by_text('已填入上次报名资料',exact=False).wait_for()
    assert page.locator('#regStudentId').is_editable()
    assert page.input_value('#regName') == '李四'
    assert page.input_value('#regStudentId') == '00000002'
    assert page.input_value('#regQQ') == '01234567'
    assert '01234567' not in page.locator('#profileHint').inner_text()
    assert not page.locator('#regForm [name=has_experience]:checked').count()
    assert page.locator('#experienceError').is_hidden()
    submit_button.click()
    assert page.locator('#experienceError').is_visible()
    assert page.evaluate('document.activeElement.id') == 'experienced'
    assert not page.locator('#regForm').evaluate('f=>f.checkValidity()')
    # Radios in an unanswered group all match :indeterminate. Only a checked radio is purple.
    def highlighted():
        return page.evaluate('''() => {
            const color = el => getComputedStyle(el).backgroundColor;
            const selected = color(document.querySelector('#regForm [name=gender]:checked'));
            return [...document.querySelectorAll('#regForm [name=has_experience]')]
                .filter(el => color(el) === selected).map(el => el.id);
        }''')
    assert highlighted() == []
    page.check('#experienced')
    page.wait_for_timeout(300)
    assert highlighted() == ['experienced']
    assert page.locator('#experienceError').is_hidden()
    page.check('#newStudent')
    page.wait_for_timeout(300)
    assert highlighted() == ['newStudent']
    page.evaluate('loadExamList()')
    assert page.locator('#regForm').evaluate('f=>f.checkValidity()')
    page.set_viewport_size({'width':390,'height':700})
    page.select_option('#examSelect','')
    submit_button.click()
    assert page.locator('#examError').inner_text() == '请先选择考试项目'
    assert page.locator('#examSelect').get_attribute('aria-invalid') == 'true'
    assert page.evaluate("document.activeElement.id") == 'examSelect'
    assert page.locator('#examError').evaluate('el=>el.getBoundingClientRect().bottom <= innerHeight')
    page.select_option('#examSelect','90')
    assert not page.locator('#examError').is_visible()
    assert page.input_value('#regPhone') == '13000000002'
    assert page.is_checked('#newStudent')
    page.set_viewport_size({'width':1430,'height':900})
    with page.expect_request('**/api/reg') as submit:
        page.locator('#regForm [type=submit]').click()
    assert b'00000002' in submit.value.post_data_buffer and b'01234567' in submit.value.post_data_buffer
    page.wait_for_function("document.querySelector('#regPhone').value === ''")
    page.fill('#regPhone','13000000002')
    page.get_by_text('已填入上次报名资料',exact=False).wait_for()
    assert page.locator('#regName').is_visible()
    page.check('#experienced')
    page.fill('#regPhone','13911112222')
    page.get_by_text('未找到可沿用',exact=False).wait_for()
    assert all(not page.input_value(selector) for selector in ['#regName','#regStudentId','#regQQ'])
    assert not page.locator('#regForm [name=has_experience]:checked').count()
    page.route('**/api/reg/profile',lambda r:r.fulfill(status=429,json={}))
    page.fill('#regPhone','13911113333')
    page.get_by_text('暂时无法回填',exact=False).wait_for()
    assert page.locator('#regQQ').evaluate('el=>el.required')
    page.route('**/api/reg/profile',lambda r:r.fulfill(json=dict(profile=dict(
        name='示例',student_id='88001234',gender='女',qq='09871234'))))
    page.fill('#regPhone','13750000088')
    page.get_by_text('已填入上次报名资料',exact=False).wait_for()
    assert page.input_value('#regQQ') == '09871234'
    assert page.input_value('#regStudentId') == '88001234'
    assert not page.locator('#regForm [name=has_experience]:checked').count()
    actions = []
    def mock_payment(route):
        fields = route.request.post_data_json
        actions.append(fields['action'])
        route.fulfill(json=dict(saved=True,confirmed=True,masked='尾号 3456',sent=True))
    page.route('**/api/payment/123',mock_payment)
    page.evaluate("openPayment(123,'88001234','13750000088','09871234')")
    page.click('#paymentSend')
    page.get_by_text('验证码已发送至原 QQ 邮箱。').wait_for()
    page.fill('#paymentForm [name=code]','123456')
    page.fill('#paymentForm [name=bank_name]','第二测试支行')
    page.fill('#paymentForm [name=bank_account]','1234567890123488')
    page.click('#paymentForm [type=submit]')
    page.locator('#paymentDialog').wait_for(state='hidden')
    assert actions == ['lookup','send_change_code','change']


def check_shared_surfaces(page, origin):
    # Compare rendered controls across routes, including dynamically mounted panels.
    page.set_viewport_size({'width':1330, 'height':890})
    def auth_metrics():
        panel = page.locator('.auth-panel:visible')
        panel.wait_for()
        return panel.evaluate("""panel => {
            const title = getComputedStyle(panel.querySelector('h3'));
            const button = getComputedStyle(panel.querySelector('[type=submit]'));
            return [panel.offsetWidth, getComputedStyle(panel).padding, title.fontSize,
                    title.textAlign, button.height, button.borderRadius, button.backgroundImage];
        }""")
    page.goto(origin+'/admin/login')
    expected = auth_metrics()
    page.unroute('**/api/training/status')
    page.goto(origin+'/training')
    assert auth_metrics() == expected
    page.route('**/api/tools/status', lambda r:r.fulfill(json=dict(configured=True, unlocked=False)))
    page.goto(origin+'/admin')
    heights = []
    for tab in ['recruit', 'training', 'classroom', 'tools']:
        page.click('#'+tab+'-tab')
        page.locator('#'+tab+'-panel.show').wait_for()
        heights.append(page.locator('.aur-hero').evaluate('hero=>hero.offsetHeight'))
    assert len(set(heights)) == 1
    assert auth_metrics() == expected
    page.unroute('**/api/tools/status')
    page.goto(origin+'/student')
    page.set_viewport_size({'width':390, 'height':844})
    page.evaluate("""() => {
        document.getElementById('paymentAfterReg').hidden = false;
        showQQGroupModal('https://qm.qq.com/q/'+'a'.repeat(100),true);
    }""")
    page.locator('#qqGroupModal.show').wait_for()
    assert page.locator('#qqGroupModal .modal-body').evaluate('el=>el.scrollWidth<=el.clientWidth')
    assert page.locator('.signup-actions > :visible').count() == 3
    page.click('#qqGroupDismissBtn')
    page.locator('#qqGroupModal').wait_for(state='hidden')


def check_progress_meters(page, origin):
    def metrics(selector, expected, percentage):
        meter = page.locator(selector+' [role=progressbar]').first
        meter.wait_for()
        assert meter.inner_text() == expected
        assert meter.get_attribute('aria-valuenow') == str(percentage)
        return meter.evaluate("""meter => {
            const [track, number] = meter.children;
            const fill = track.firstElementChild;
            const t = track.getBoundingClientRect(), n = number.getBoundingClientRect();
            const pct = Number(meter.getAttribute('aria-valuenow'));
            const compact = !!meter.closest('.meter-cell');
            const aligned = compact
                ? t.width === 88 && t.height === 4 && t.left === n.left && t.top > n.bottom &&
                  n.right <= meter.parentElement.getBoundingClientRect().right
                : t.width >= 20 && t.height === 8 && t.right <= n.left &&
                  Math.abs(t.top+t.height/2 - n.top-n.height/2) <= 1;
            if (!aligned ||
                Math.abs(fill.getBoundingClientRect().width - t.width*pct/100) > 1)
                throw Error('进度条宽高、数值或对齐异常 '+JSON.stringify({pct,t,n,fill:fill.getBoundingClientRect(),width:innerWidth}));
            return [getComputedStyle(track).borderRadius, getComputedStyle(track).backgroundColor,
                    getComputedStyle(fill).background, getComputedStyle(number).color,
                    getComputedStyle(number).fontSize, getComputedStyle(number).fontWeight];
        }""")

    for width in [1330, 390]:
        page.set_viewport_size({'width':width,'height':890})
        page.goto(origin+'/admin')
        page.locator('#recruitTable tbody tr').first.wait_for()
        expected = {}
        for n in [0, 6, 15, 16]:
            page.evaluate("""n => renderRecruitList([{...window.latestRecruitList[0],
                registered:n, need_num:15}])""", n)
            pct = min(100, n*100//15)
            style = metrics('#recruitTable', f'{n} / 15',pct)
            if n == 16:
                assert style == expected[100]
            expected[pct] = style
        assert expected[0] == expected[40] == expected[100]
        page.evaluate("""renderRecruitList([{...window.latestRecruitList[0],
            registered:1234, need_num:2000}])""")
        assert metrics('#recruitTable', '1234 / 2000', 61.7) == expected[0]
        page.evaluate("""renderRecruitList([{...window.latestRecruitList[0],
            registered:0, need_num:0}])""")
        assert metrics('#recruitTable', '0 / 0', 0) == expected[0]
        page.click('#training-tab')
        page.locator('#trainingTable tbody tr').first.wait_for()
        for pct in [0,40,100]:
            page.evaluate("""pct => {
                trainingOverviewRows = [{...trainingOverviewRows[0],is_completed:pct===100,
                    max_watched_seconds:pct,progress_pct:pct}];
                renderTrainingOverviewRows();
            }""",pct)
            assert metrics('#trainingTable', f'{pct}%',pct) == expected[pct]
        page.evaluate("""() => {
            trainingOverviewRows[0].is_completed = false;
            trainingOverviewRows[0].training_status = '学习中';
            renderTrainingOverviewRows();
        }""")
        assert metrics('#trainingTable', '100%', 100) == expected[40]
        assert page.locator('#trainingTable tbody .badge').first.inner_text() == '学习中'
        page.goto(origin+'/training')
        toggle = page.locator('[aria-controls="fold-learning"]')
        toggle.wait_for()
        if toggle.get_attribute('aria-expanded') != 'true':
            toggle.click()
        for pct in [40,100]:
            page.evaluate("""pct => setProgress({duration_seconds:100, max_watched_seconds:pct,
                is_completed:pct===100})""", pct)
            metrics('#learningProgress', f'{pct}%',pct)
            assert page.locator('#learningProgress .ui-meter').evaluate("el => el.classList.contains('is-complete')") == (pct == 100)
            assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")


def check_tool_lists(page, origin):
    # Both data tools must render the same state and respect their own request parameters.
    tab = page.context.browser.new_page()
    tab.context.add_cookies(page.context.cookies())
    tab.set_viewport_size(dict(width=390,height=844))
    tab.set_default_timeout(6000)
    def respond(route):
        path = route.request.url.split('/api/tools/')[-1]
        params = route.request.post_data_json if route.request.post_data else {}
        if path == 'status':
            data = dict(configured=True, unlocked=True)
        elif path == 'cet-data/overview':
            data = dict(score_batches=[dict(id=1,batch_name='2025年下半年六级',batch_variant_label='正常',record_count=31,exam_level='cet4')])
        elif path == 'graduates/overview':
            data = dict(labels={'name':'姓名'},batches=[dict(grade='测试届别',total=31,bachelor=31,junior=0)])
        elif path in ('graduates/students','cet-scores/details'):
            data = dict(total=31,page=params['page'],rows=[dict(name='测试学生'+str(params['page']))],
                        colleges=[],groups=dict(college=[],major=[],education_level=[]))
        else:
            return route.abort()
        route.fulfill(json=data)
    def styles(bar):
        values = bar.evaluate("""el => {
            const buttons = [...el.children].map(button => {
                const s = getComputedStyle(button);
                return [button.offsetHeight, s.padding, s.fontSize, s.fontWeight,
                        s.borderRadius, s.backgroundImage, s.backgroundColor, s.color, s.borderColor];
            });
            return [getComputedStyle(el).gap, ...buttons];
        }""")
        assert len(values) == 4 and len({button[0] for button in values[1:]}) == 1
        return values

    tab.emulate_media(reduced_motion='reduce')
    tab.route('**/api/tools/**', respond)
    try:
        tab.goto(origin+'/admin')
        reference = {}
        for width in (1330,390):
            tab.set_viewport_size(dict(width=width,height=844))
            bar = tab.locator('#recruitTable .row-actions').first
            bar.wait_for()
            reference[width] = styles(bar)
        tab.click('#tools-tab')
        for tool, batch, rows, pager in [('toolCetScoresPage','cetScoreBatchList','cetRows','cetPager'),
                                         ('toolGraduatesPage','gradList','gradRows','gradPaging')]:
            tab.click('[data-tool-target='+tool+']')
            table = tab.locator('#'+batch)
            bar = table.locator('.row-actions').first
            bar.wait_for()
            for width in (1330,390):
                tab.set_viewport_size(dict(width=width,height=844))
                assert styles(bar) == reference[width], (batch, width, styles(bar), reference[width])
            assert bar.locator('button').all_text_contents() == ['查看','导出','更多']
            assert bar.locator('.btn-primary').inner_text() == '查看'
            assert bar.locator('.btn-outline-primary').inner_text() == '导出'
            bar.locator('.row-more').click()
            menu = tab.locator('#row-menu')
            assert menu.locator('button').all_text_contents() == ['编辑' if batch == 'cetScoreBatchList' else '更新','删除']
            assert menu.evaluate('el=>el.getBoundingClientRect().right <= innerWidth')
            menu.locator('.caution').click()
            tab.locator('.ui-confirm input').wait_for()
            tab.keyboard.press('Escape')
            tab.locator('.ui-confirm').wait_for(state='detached')
            table.get_by_role('button', name='查看').click()
            nav = tab.locator('#'+pager+' .ui-pager')
            nav.wait_for()
            assert nav.get_by_text('上一页').is_disabled()
            nav.get_by_text('下一页').click()
            tab.locator('#'+rows).get_by_text('测试学生2').wait_for()
            assert nav.get_by_text('下一页').is_disabled()
            assert '2 / 2 页 · 共 31 人' in nav.inner_text()
            assert tab.evaluate("document.documentElement.scrollWidth <= innerWidth")
            tab.locator('.tool-back:visible').click()
        tab.click('[data-tool-target=toolCetSingleExamPage]')
        tab.select_option('#singleExamBatch', '1')
        for width in (1330, 768, 390, 320):
            tab.set_viewport_size(dict(width=width,height=844))
            assert tab.locator('#cetSingleExamForm').evaluate("""form => {
                const [select, note, run, save] = Array.from(form.querySelectorAll('select,.form-text,button'),
                    el => el.getBoundingClientRect());
                const {left,right} = form.getBoundingClientRect();
                const near = (a,b) => Math.abs(a-b) < 1;
                return near(left,select.left) && near(right,save.right) && near(run.top,save.top)
                    && run.right < save.left && note.top > select.bottom && right <= innerWidth
                    && (innerWidth >= 768
                        ? near(select.top,run.top) && near(select.bottom,save.bottom) && select.right < run.left
                        : near(left,run.left) && run.top > note.bottom && near(select.right,right));
            }"""), width
    finally:
        tab.close()
