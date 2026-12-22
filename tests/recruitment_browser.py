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
        page.goto(origin+'/admin',wait_until='domcontentloaded')

        def click(label):
            page.get_by_role('button', name=label, exact=True).first.click()

        assert not page.locator('#addRecruitForm').is_visible()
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
        page.get_by_text('赵六', exact=True).first.wait_for()
        with page.expect_download() as download:
            click('导出名单')
        from openpyxl import load_workbook
        with download.value.path().open('rb') as exported:
            rows = list(load_workbook(exported).active.values)
        assert len(rows)==3 and '赵六' in str(rows) and '王五' not in str(rows)
        click('← 返回')
        click('分组')
        page.locator('.kwgroup').first.wait_for()
        click('重排未锁定组')
        click('自动分教室')
        click('撤销')
        click('撤销')
        with page.expect_response('**/api/recruit/1/plan') as response:
            click('发布分组')
        assert response.value.ok
        page.locator('#workspace header button:disabled').wait_for(state='detached')
        click('← 返回')
        page.locator('#training-tab').click()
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
        click('用当前时间出题')
        assert page.locator('#trainingQuestionTrigger').input_value()
        assert not errors, errors
        browser.close()
        server.should_exit = True
