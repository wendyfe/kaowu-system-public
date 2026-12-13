"""Run against a disposable database, never the project's local SQLite file."""
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path


class GraduateRegression(unittest.TestCase):
    def test_graduates(self):
        with tempfile.TemporaryDirectory() as directory:
            subprocess.run([sys.executable, str(Path(__file__).resolve()), '--isolated'],
                           cwd=Path(__file__).resolve().parents[1] / 'app',
                           env={**os.environ, 'DB_DIR': directory, 'PYTHONPATH': '.'}, check=True)


if __name__ == '__main__' and '--isolated' in sys.argv:
    import main as m
    from openpyxl import load_workbook

    db = m.SessionLocal()
    batch = m.GraduateBatch(grade_name='2026届', record_count=3)
    db.add(batch)
    db.flush()
    for card, major, level in [('A', '数学', '本科'), ('B', '艺术', '本科'), ('C', '数学', '专科')]:
        db.add(m.GraduateRecord(batch_id=batch.id, id_card=card, student_no='00'+card,
                                name=card, major=major, education_level=level, college='学院'))
    for year, level, scores in [(2024, 'cet4', [424, 425, 310]), (2025, 'cet4', [425, 500, 324]),
                                (2025, 'cet6', [444, 400, 420])]:
        exam = m.CetExamBatch(exam_year=year, exam_term='spring', exam_level=level, batch_name=level)
        db.add(exam)
        db.flush()
        for card, score in zip('ABC', scores):
            db.add(m.CetScore(batch_id=exam.id, ticket_no=card, id_card=card, total_score=score))
    db.commit()

    def snapshot():
        db.expire_all()
        data = [m.compute_cet_pass_rate_stats(db, '2026届', level, ['cet4','cet6'], ['艺术'])
                for level in ['all', '本科', '专科']]
        workbook = load_workbook(m._stats_to_workbook(data[0]))
        exported = {ws.title: list(ws.values) for ws in workbook}
        return data, exported, [m.compute_single_cet_exam_stats(db, i) for i in (1, 2, 3)]

    baseline = snapshot()
    summary = baseline[0][0]['summary']
    assert [(x['pass_rate'], x['valid_pass_rate']) for x in summary] == [(66.67, 50), (33.33, 50)]
    assert [x['pass_count'] for x in baseline[0][1]['summary']] == [2, 1]
    assert [x['pass_count'] for x in baseline[0][2]['summary']] == [0, 0]
    assert snapshot() == baseline

    import json
    from unittest.mock import patch
    from fastapi.testclient import TestClient

    client = TestClient(m.app)
    prefix = '/api/tools/graduates/'
    assert client.post(prefix+'students', json={}).status_code == 401
    with patch.object(m, 'ADMIN_USERNAME', 'test'), patch.object(m, 'ADMIN_PASSWORD', 'test-password'), patch.object(m, 'TOOLS_PIN', 'test-pin'):
        client.post('/api/admin/login', data=dict(username='test', password='test-password'))
        client.headers['X-CSRF-Token'] = client.cookies.get('kaowu_csrf')
        assert client.post(prefix+'students', json={}).status_code == 403
        assert client.post('/api/tools/unlock', data={'pin':'test-pin'}).status_code == 200

        def post(path, expected=200, **kw):
            res = client.post(prefix+path, **kw)
            assert res.status_code == expected, (res.status_code, res.text[:500])
            return res.json()

        def file(name, values):
            buf = m.BytesIO()
            m.pd.DataFrame(values).to_excel(buf, index=False)
            return ('files', (name+'.xlsx', buf.getvalue()))

        def upload(files, mode='add', expected=200, commit=True):
            configs = post('columns', files=files)['files']
            opts = dict(import_mode=mode, configs=json.dumps(configs))
            review = post('precheck', expected, files=files, data=opts)
            if commit and 'token' in review:
                post('import', files=files, data=dict(opts, token=review['token']))
            return opts, review

        def change(**data):
            args = dict(grade='2026届', **data)
            preview = post('change', json=args)
            post('change', json=dict(args, confirm_version=preview['confirm_version']))

        def restore():
            event = client.get(prefix+'history').json()[0]
            assert event['recoverable']
            change(action='恢复', event=event['id'])
            assert snapshot() == baseline

        assert client.get(prefix+'overview').json()['batches'][0]['total'] == 3
        assert client.get(prefix+'template').status_code == 200
        before = post('students', json=dict(grade='2026届', term='00A'))['rows'][0]
        exported = client.post(prefix+'students', json=dict(grade='2026届', export=True))
        upload([('files', ('2026届.xlsx', exported.content))], 'overwrite')
        assert snapshot() == baseline
        upload([file('2026届', {'姓名':['测试']})], expected=400)
        upload([file('2026届', {'身份证':['A','A']})], expected=400)
        upload([file('2026届', {'身份证':[123456789012345678]})], expected=400)
        assert snapshot() == baseline
        change(action='删除学生', id=before['id'], version=before['version'])
        restore()
        change(action='新增', row={'name':'测试','id_card':'extra','education_level':'本科'})
        restore()
        change(action='编辑', id=before['id'], version=before['version'],
               row=dict(student_no='00A', name='A', id_card='A', college='学院', major='艺术', education_level='本科'))
        assert snapshot()[0][0]['summary'][0]['valid_total_count'] == 1
        restore()
        partial = [file('2026届', {'身份证号':['A'], '姓名':['修订']})]
        upload(partial)
        assert snapshot() == baseline
        opts, review = upload(partial, 'merge')
        assert snapshot()[0][0]['summary'] == summary
        assert post('students', json=dict(grade='2026届', term='修订'))['rows'][0]['major'] == '数学'
        post('import', 400, files=partial, data=dict(opts, token=review['token']))
        restore()
        files = [file('2026届本科', {'身份证':['D','E'], '专业名称':['数学','艺术']}),
                 file('2026届专科', {'身份证':['F']})]
        _, review = upload(files, 'overwrite')
        assert review['previews'][0]['counts']['removed'] == 3
        assert post('students', json=dict(grade='2026届'))['total'] == 3
        assert [m.compute_single_cet_exam_stats(db, i) for i in (1, 2, 3)] == baseline[2]
        restore()
        change(action='删除届别', confirm='2026届')
        assert not client.get(prefix+'overview').json()['batches']
        restore()
