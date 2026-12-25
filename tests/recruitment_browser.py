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

        # The floating lens should never obscure the workspace by default.
        page.locator('.aur-ball').wait_for()
        assert not page.locator('#addRecruitForm').is_visible()
        publish = page.locator('[aria-controls="fold-publish"]')
        publish.click()
        page.fill('#publishBox [name=exam_name]', '折叠测试')
        publish.click()
        publish.click()
        assert page.input_value('#publishBox [name=exam_name]') == '折叠测试'
        publish.click()
        more = page.locator('.exam-more').first
        more.click()
        menu = page.locator('#exam-actions')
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
        assert page.locator('#workspace .aur-ball').is_hidden()
        click('换人')
        for name, value in dict(name='赵六',student_id='00000004',phone='13000000004',
                                qq='123456',bank_name='第二测试支行',bank_account='01234567891234',
                                repeat='01234567891234').items():
            page.locator('#entry [name='+name+']').fill(value)
        for name, value in [('gender','女'),('experience','有')]:
            page.locator('#entry [name='+name+']').select_option(value)
        assert page.locator('#entry form').evaluate('f=>f.checkValidity()')
        click('确认替换')
        page.get_by_text('赵六', exact=True).first.wait_for()
        with page.expect_download() as download:
            click('导出名单')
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
        assert response.value.ok
        page.locator('#workspace header button:disabled').wait_for(state='detached')
        click('← 返回')
        page.locator('#training-tab').click()
        # Once the pill settles, only the real, unscaled tab label should be visible.
        page.locator('#adminTabs .aur-indicator canvas').wait_for(state='hidden')
        assert page.locator('#training-tab.active').is_visible()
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
        room.locator('.classroom-edit').click()
        page.locator('#classroomModal.show').wait_for()
        assert page.locator('#formClassName').input_value() == room.locator('strong').inner_text()
        page.locator('#classroomModal .btn-close').click()
        page.locator('#classroomModal').wait_for(state='hidden')
        check_aurora(page, origin)
        assert not errors, errors
        browser.close()
        server.should_exit = True


def check_aurora(page, origin):
    page.set_viewport_size({'width': 390, 'height': 844})
    page.goto(origin + '/admin')
    page.locator('#recruitTable tbody tr').first.wait_for()
    assert page.locator('#recruitTable tbody tr').first.evaluate(
        "row => getComputedStyle(row).display === 'grid'")
    ball = page.locator('button.aur-ball')
    page.locator('.aur-adjust').click()
    blur = page.get_by_label('模糊度', exact=True)
    blur.press('End')
    assert blur.input_value() == '100'
    page.keyboard.press('Escape')
    assert page.locator('#aur-settings').is_hidden()
    area = ball.bounding_box()
    page.mouse.move(area['x'] + area['width']/2, area['y'] + area['height']/2)
    page.mouse.down()
    page.mouse.move(86, 310, steps=5)
    page.mouse.up()
    page.wait_for_function("JSON.parse(localStorage.getItem('kaowu.aurora.v1'))?.x > 0")
    page.locator('.aur-toggle').click()
    page.route('**/api/training/status', lambda route: route.fulfill(json={
        'name':'测试', 'student_id':'00000001', 'video_available':False,
        'duration_seconds':100, 'max_watched_seconds':30, 'questions':[]
    }))
    for path in ['/', '/student', '/training', '/admin/login']:
        page.goto(origin + path)
        page.locator('.aur-toggle').wait_for()
        assert ball.is_hidden()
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
    page.locator('.aur-toggle').click()
    page.wait_for_timeout(400)
    assert blur.input_value() == '100'
    page.locator('.aur-adjust').click()
    page.locator('#aur-settings button').click()
    assert blur.input_value() == '0'
    box = ball.bounding_box()
    assert abs(box['x'] + box['width']/2 - 86) < 2
    assert abs(box['y'] + box['height']/2 - 310) < 2
    page.keyboard.press('Escape')
    page.goto(origin + '/')
    ball.wait_for()
    ball.drag_to(page.locator('.aur-toggle'))
    ball.wait_for(state='hidden')
    assert page.evaluate("JSON.parse(localStorage.getItem('kaowu.aurora.v1')).hidden")
    page.locator('.aur-toggle').click()
    ball.wait_for()
    page.emulate_media(reduced_motion='reduce')
    assert page.evaluate("getComputedStyle(document.body, '::before').animationName") == 'none'
    page.emulate_media(reduced_motion='no-preference')
    # Simulate a device without WebGL. Native Bootstrap navigation must still work.
    page.add_init_script('''const get = HTMLCanvasElement.prototype.getContext;
        HTMLCanvasElement.prototype.getContext = function(kind, ...args) {
            return kind === "webgl2" ? null : get.call(this, kind, ...args);
        };''')
    page.goto(origin + '/admin')
    page.locator('#classroom-tab').click()
    page.locator('#classroom-panel.active').wait_for()
    assert ball.is_visible()
    assert not page.locator('.aur-ball canvas').count()
    page.locator('.aur-adjust').click()
    assert page.get_by_label('折射强度', exact=True).is_hidden()
    blur.press('End')
    assert ball.evaluate("el => getComputedStyle(el).backdropFilter.includes('10px')")


def check_first_paint(page, origin):
    # Hold each response independently so a warm cache cannot mask the raw form.
    for path, panel, form, keys in [
        ('/admin', '#recruit-panel', '#addRecruitForm', ['filters', 'publish', 'exams']),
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
