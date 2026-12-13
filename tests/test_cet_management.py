import json
import os
import struct
import subprocess
import sys
import tempfile
import unittest
from io import BytesIO
from pathlib import Path


def dbf(rows):
    fields = [('KS_ZKZ',18), ('KS_SFZ',20), ('KS_XM',16), ('KS_XH',12), ('KS_XY_DM',20),
              ('TL',6), ('YD',6), ('XZ',6), ('ZF',6)]
    width = 1 + sum(size for _, size in fields)
    buf = BytesIO()
    buf.write(struct.pack('<BBBBIHH20x', 3, 126, 1, 1, len(rows), 33+32*len(fields), width))
    for field, size in fields:
        buf.write(struct.pack('<11sc4xBB14x', field.encode(), b'C', size, 0))
    buf.write(b'\r')
    for values in rows:
        buf.write(b' ')
        for value, (_, size) in zip(values, fields):
            buf.write(str(value).encode('gbk').ljust(size))
    buf.write(b'\x1a')
    return buf.getvalue()


def student(card, score, code='2511', number='001'):
    return ['123456'+code+number,card,'张三','000'+number,'文学院',150,150,120,score]


class ScoreManagement(unittest.TestCase):
    def test_score_workflow(self):
        with tempfile.TemporaryDirectory() as tmp:
            subprocess.run([sys.executable, str(Path(__file__).resolve()), '--test-db', tmp],
                           cwd=Path(__file__).resolve().parents[1]/'app',
                           env={**os.environ, 'PYTHONPATH':'.', 'KAOWU_ADMIN_USERNAME':'test',
                                'KAOWU_ADMIN_PASSWORD':'demo', 'KAOWU_TOOLS_PIN':'demo',
                                'KAOWU_SECRET_KEY':'sample-session'}, check=True)


if __name__ == '__main__' and '--test-db' in sys.argv:
    os.environ['DB_DIR'] = sys.argv[-1]
    import main as m
    from fastapi.testclient import TestClient
    from openpyxl import load_workbook

    c = TestClient(m.app)
    url = '/api/tools/cet-scores/'
    assert c.post(url+'details', json={}).status_code == 401
    c.post('/api/admin/login', data={'username':'test','password':'demo'})
    assert c.post(url+'details', json={}).status_code == 403
    c.headers['X-CSRF-Token'] = c.cookies['kaowu_csrf']
    assert c.post('/api/tools/unlock', data={'pin':'demo'}).is_success

    def post(path, status=200, **kwargs):
        r = c.post(url+path, **kwargs)
        assert r.status_code == status, (path, r.status_code, r.text[:300])
        return r.json()

    def upload(parts, mode='add', status=200, commit=True, **manual):
        files = [('files',(f'{i}.dbf',dbf(part))) for i,part in enumerate(parts)]
        data = {'import_mode':mode, **manual}
        review = post('precheck', status, files=files, data=data)
        if status==200 and commit:
            data['token'] = review['token']
            post('import', files=files, data=data)
        return review

    def change(args):
        preview = post('change', json=args)
        return post('change',json={**args,'confirm_version':preview['confirm_version']})

    def restore():
        event=c.get(url+'history').json()[0]
        assert event['recoverable']
        change(dict(batch_id=event['batch_id'],event=event['id'],action='恢复'))

    def details(**kwargs):
        return post('details',json={'batch_id':1,**kwargs})

    def stats():
        with m.SessionLocal() as db:
            return (m.compute_single_cet_exam_stats(db,1),
                    m.compute_cet_pass_rate_stats(db,'2026届','all',['cet4','cet6'],[]))

    with m.SessionLocal() as db:
        db.add(m.GraduateBatch(id=1,grade_name='2026届',record_count=3))
        for card in 'ABC':
            db.add(m.GraduateRecord(batch_id=1,id_card=card,education_level='本科',major='英语'))
        db.commit()

    a,b,d = student('A',425),student('B',424,number='002'),student('C','',number='003')
    post('import',400,files={'files':('test.dbf',dbf([a]))})
    upload([[a],[a]],status=400)
    upload([[student('',412)]],status=400)
    upload([[student('D',711)]],status=400)
    upload([[student('X',432,'0000')]],status=400)
    upload([[a,b],[d,student('A',430,'2512')]])
    baseline = stats()
    assert baseline[0]['overall']['通过率(%)'] == 50
    assert baseline[1]['summary'][0]['pass_rate'] == 33.33
    overview=c.get('/api/tools/cet-data/overview').json()['score_batches']
    assert {b['exam_level']:b['pass_rate'] for b in overview} == {'cet4':33.33, 'cet6':100}
    assert c.post(url+'1/export').content.startswith(b'PK')
    assert details(term='A')['rows'][0]['id_card']=='******'
    assert details(term='000001',college='文学院',min=425,status='passed')['total']==1
    assert details(status='missing')['total']==1
    assert details(sort='high')['rows'][0]['total_score']==425
    book=load_workbook(BytesIO(c.post(url+'details',json={'batch_id':1,'export':True,'max':424}).content))
    assert book.active.max_row==2
    row=details()['rows'][0]
    args=dict(batch_id=1,action='更正信息',id=row['id'],version=row['version'])
    post('change',400,json=dict(args,fields={'total_score':600}))
    post('change',400,json=dict(args,fields={'id_card':'X'}))
    change(dict(args,fields={'name':'测试','college':'工学院'}))
    assert stats()[1]==baseline[1] and details(term='测试')['total']==1
    restore()
    assert stats()==baseline
    upload([[student('A','')]],'merge')
    assert stats()==baseline
    conflict=upload([[student('A',400)]])
    assert conflict['previews'][0]['conflicts']==1 and stats()==baseline
    stale=upload([[a]],'overwrite',commit=False)
    upload([[student('A',400)]],'merge')
    assert stats()[1]['summary'][0]['pass_count']==0
    post('import',400,files={'files':('0.dbf',dbf([a]))},data={'token':stale['token'],'import_mode':'overwrite'})
    restore()
    assert stats()==baseline
    upload([[b]],'overwrite')
    assert details()['total']==1
    restore()
    assert stats()==baseline
    change(dict(batch_id=1,action='编辑批次',name='测试批次',variant='extra'))
    assert stats()[0]['batch']['batch_name']=='测试批次'
    restore()
    assert stats()==baseline
    change(dict(batch_id=1,action='删除批次',confirm=baseline[0]['batch']['batch_name']))
    post('details',400,json={'batch_id':1})
    restore()
    assert stats()==baseline
    upload([[student('D',430,'0000')]],manual_year=2024,manual_term='fall',manual_level='cet6')
    restore()
    assert stats()==baseline
