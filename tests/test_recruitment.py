"""Regression tests use a disposable database and a temporary payment key."""
import os
import subprocess
import sys
import tempfile
import unittest
from io import BytesIO
from pathlib import Path


class RecruitmentTest(unittest.TestCase):
    def test_workflow(self):
        with tempfile.TemporaryDirectory() as db:
            subprocess.run([sys.executable, str(Path(__file__).resolve()), '--isolated'],
                           cwd=Path(__file__).resolve().parents[1] / 'app',
                           env={**os.environ, 'DB_DIR': db, 'KAOWU_NEW_WORKFLOW':'1',
                                'PYTHONPATH': '.' + os.pathsep + os.getenv('PYTHONPATH','')}, check=True)


if __name__ == '__main__' and '--isolated' in sys.argv:
    from cryptography.fernet import Fernet
    from fastapi.testclient import TestClient
    from openpyxl import load_workbook
    os.environ['KAOWU_PAYMENT_KEY'] = Fernet.generate_key().decode()
    import main as m

    c = TestClient(m.app, follow_redirects=False)
    path = '/api/recruit/1'
    assert c.get('/api/export/1').status_code == 307
    assert c.get(path+'/manual-grouping-data').status_code == 307
    c.cookies.set('kaowu_admin', m.serializer.dumps(m.ADMIN_USERNAME))
    assert c.post(path+'/people',json={}).status_code == 403
    c.cookies.set('kaowu_csrf','abc')
    c.headers['X-CSRF-Token']='abc'

    def ok(resp):
        assert resp.status_code == 200, (resp.status_code, resp.text[:250])
        return resp.json()

    with m.SessionLocal() as db:
        db.add(m.Classroom(name='A101', building_id=1))
        db.commit()
    exam = dict(exam_name='测试场次',need_num=2,classroom_ids='1',exam_modes='single')
    ok(c.post('/api/recruit/add',data=exam))
    card='0012345678901234567'

    def row(i, name):
        return dict(name=name, student_id=f'{i:08}', phone=f'130{i:08}', qq='01234567',
                    gender='男',has_experience=True,bank_account=card,repeat=card,bank_name='测试银行第一支行')

    a,b,d = row(1,'张三'),row(2,'李四'),row(3,'王五')
    ok(c.post(path+'/people', json=dict(action='add',rows=[a,b])))
    assert ok(c.get('/api/recruit/admin-list'))[0]['status']=='已满员'
    snapshot=lambda:ok(c.get(path+'/manual-grouping-data'))
    base=snapshot()
    zone=base['classrooms'][0]['zone']
    plan=dict(base=base,groups=[dict(member_ids=[1,2],classroom_rc_ids=[1])],general=1,heads={zone:1},publish=True)
    assert c.put(path+'/plan',json={**plan,'groups':plan['groups']*2}).status_code==400
    assert snapshot()==base
    saved=ok(c.put(path+'/plan',json=plan))
    assert saved['is_finalized']
    assert c.put(path+'/plan',json=plan).status_code==409
    assert c.post('/api/my-tasks').status_code==404
    assert c.post('/api/send-verify-code',data={'reg_id':1,'recruit_id':1}).status_code==409
    ok(c.put(path,data=exam))
    assert snapshot()==saved
    with m.SessionLocal() as db:
        assert not db.query(m.TaskProgress).count() and not db.query(m.AcceptanceRecord).count()
        db.add(m.TrainingProgress(registration_id=1,is_completed=True))
        db.commit()

    replace=lambda person:c.post(path+'/people',json={'action':'replace','id':1,'rows':[person]})
    assert replace(b).status_code==409
    assert replace({**d,'repeat':'bad'}).status_code==400
    assert snapshot()==saved
    ok(replace(d))
    changed=snapshot()
    assert changed['general_supervisor_id']==3 and changed['supervisors'][0]['registration_id']==3
    assert c.put(path+'/plan',json={**plan,'base':saved}).status_code==409
    assert not ok(c.get('/api/recruit/admin-list'))[0]['active']
    people=ok(c.get(path+'/registrations'))
    assert len(people)==2 and card not in str(people)
    assert not next(r for r in people if r['name']=='王五')['is_completed']
    result=ok(c.post('/api/my-registrations',data={'student_id':d['student_id'],'phone':d['phone']}))
    assert 'A101' in result['data'][0]['arrangement'] and not result['data'][0]['can_cancel']
    roster=load_workbook(BytesIO(c.get('/api/export/1').content)).active
    assert roster.max_column==9 and roster.max_row==3
    assert list(roster.values)[2]==(2,'王五','00000003','男','13000000003','01234567','有',card,d['bank_name'])
    assert roster['H3'].data_type=='s'
    grouping=load_workbook(BytesIO(c.get(path+'/grouping-result/export').content)).active
    assert grouping.max_column==8 and '王五' in grouping['C2'].value and grouping['H2'].value=='王五'
    assert card not in str(list(grouping.values)) and '张三' not in str(list(roster.values)+list(grouping.values))
    with m.SessionLocal() as db:
        assert card not in db.get(m.Registration,3).bank_account
        assert all(card not in event.detail for event in db.query(m.AdminEvent))
        assert not db.query(m.TrainingProgress).count()
    url='/api/admin/tutorials'
    raw=b'0000ftypisom'+bytes(256)
    key=ok(c.post(url,files={'file':('test.mp4',raw)},data={'duration':60}))['id']
    ok(c.put(url+'/'+str(key),json={'recruit_id':1}))
    preview=c.get(url+'/'+str(key),headers={'Range':'bytes=0-11'})
    assert preview.status_code==206 and preview.content==raw[:12]
    with m.SessionLocal() as db:
        assert not db.query(m.TrainingProgress).count()
    student=TestClient(m.app,follow_redirects=False)
    assert student.get(url+'/'+str(key)).status_code==307
    result=ok(student.post('/api/training/auth',data={'student_id':d['student_id'],'phone':d['phone'],'registration_id':3}))
    assert result['status']['video_available'] and result['status']['duration_seconds']==60
    assert student.get('/api/training/video').content==raw
    assert c.put(url+'/'+str(key),json={'recruit_id':1}).status_code==409
    assert c.get('/api/export/1').headers['X-Roster-Issues']=='1'
    assert c.get('/api/export/1?ids=2').headers['X-Roster-Issues']=='0'
    ok(c.post(path+'/manage',json={'extra':2}))
    assert c.post(path+'/people',json=dict(action='add',rows=[row(5,'新生'),b])).status_code==409
    assert len(ok(c.get(path+'/registrations')))==2
    assert c.post(path+'/people',json=dict(action='remove',ids=[3])).status_code==409
    assert c.post(path+'/people',json=dict(action='edit',base=base,id=3,rows=[d])).status_code==409
    assert c.post('/api/recruit/add',data={**exam,'classroom_ids':'999'}).status_code==400
    assert len(ok(c.get('/api/recruit/admin-list')))==1
    ok(c.post(path+'/manage',json={'archive':True}))
    assert not ok(c.get('/api/recruit/list'))
    assert ok(c.get('/api/recruit/admin-list'))[0]['archived']
    if os.environ.get('KW_BROWSER_TEST') == '1':
        from recruitment_browser import smoke
        smoke(c)
    else:
        # Simulate an older schema with a previously confirmed group, then restart twice.
        import sqlite3
        with sqlite3.connect(m.DB_PATH) as legacy:
            legacy.execute("INSERT INTO task_progress(recruitment_classroom_id,item_key,item_name) VALUES (1,'setup','legacy')")
            for table, col in [('recruitment','published'),('recruitment','archived'),('recruitment','tutorial_id'),
                               ('registration','note'),('recruitment_groups','locked')]:
                legacy.execute(f'ALTER TABLE {table} DROP COLUMN {col}')
        for _ in range(2):
            subprocess.run([sys.executable, '-c', """
import main as m
with m.SessionLocal() as db:
    assert db.get(m.Recruitment,1).published
    assert db.query(m.TaskProgress).count()==1
    assert db.query(m.Registration).count()==2
    assert '王五' in m.build_grouping_result_rows(1,db)[0]['布置分组']
"""],check=True)

    # Use a separate exam so pagination cannot change the grouping fixtures above.
    with m.SessionLocal() as db:
        db.add(m.Recruitment(id=2, exam_name='分页测试', need_num=65, training_required=True))
        db.add_all(m.Registration(id=100+i, recruitment_id=2, name=f'学员{i}', student_id=f'{i:08}',
                                  phone=f'1300000{i:04}' if i<64 else '13000000063', qq='10000', ip_address='127.0.0.1',
                                  quiz_result='passed' if i == 0 else None) for i in range(65))
        db.add(m.TrainingQuestion(id=100, prompt='测试', options_json='["A","B"]'))
        db.add_all(m.TrainingProgress(registration_id=i, max_watched_seconds=12, is_completed=True)
                   for i in (101,102))
        db.add(m.TrainingQuestionAttempt(registration_id=102, question_id=100,
                                         selected_option_index=0, is_correct=True))
        db.commit()
    overview = '/api/admin/training/overview?recruit_id=2'
    summary = ok(c.get(overview+'&page=0'))
    assert not summary['data'] and summary['matched'] == 65
    assert summary['summary'] == dict(total=65, completed=2, learning=1, not_started=62, completion_rate=3.1)
    pages = [ok(c.get(overview+f'&page={i}'))['data'] for i in (1,2,3)]
    assert list(map(len,pages)) == [30,30,5]
    assert sum(pages,[]) == ok(c.get(overview))['data']
    for state, ids in [('completed',{100,102}), ('learning',{101})]:
        filtered = ok(c.get(overview+'&page=1&status='+state))
        assert filtered['summary'] == summary['summary']
        assert {row['registration_id'] for row in filtered['data']} == ids
    assert c.get(overview+'&page=-1').status_code == 400
    assert c.get(overview+'&status=invalid').status_code == 400

    def search(term):
        return ok(c.post(overview+'&page=1',data={'q':term}))
    assert search('学员63')['matched'] == 1
    assert search('00000064')['matched'] == 1
    assert search('13000000063')['matched'] == 2
    assert search('%')['matched'] == 0
    assert search('13000000000')['unfinished'] == 0
    assert ok(c.get(overview+'&page=1&sort=desc'))['data'][0]['registration_id'] == 100
    assert ok(c.get(overview+'&page=1&sort=asc'))['data'][0]['progress_pct'] == 0
    assert ok(c.get(overview+'&page=1&status=incomplete'))['matched'] == 63
    contacts = overview+'&contacts=true&status='
    assert c.get(contacts+'completed').status_code == 400
    phones = ok(c.get(contacts+'incomplete'))['phones']
    assert len(phones) == 62 and '13000000000' not in phones and '13000000002' not in phones
    assert ok(c.get(contacts+'learning'))['phones'] == ['13000000001']
    assert ok(c.post(contacts+'not_started',data={'q':'学员64'}))['phones'] == ['13000000063']

    # Reuse the latest matching registration without returning QQ or payment fields.
    with m.SessionLocal() as db:
        db.add_all([m.Recruitment(id=3, exam_name='回填', need_num=90, new_workflow=True),
                    m.Recruitment(id=4, exam_name='旧流程', need_num=90, new_workflow=False)])
        db.commit()
    identity = dict(phone='13000000001',student_id='00000001')
    lookup = '/api/reg/profile'
    assert ok(c.post(lookup,data={'phone':'13000000063'}))['profile'] is None
    assert ok(c.post(lookup,data={'phone':'13800008888'}))['profile'] is None
    assert c.post(lookup,data={'phone':'888'}).status_code == 400
    assert c.post(lookup,data={**identity,'phone':'12'}).status_code == 400
    assert ok(c.post(lookup,data={**identity,'student_id':'11111111'})) == {'profile':None}
    response = c.post(lookup,data=identity)
    assert response.headers['cache-control']=='no-store'
    assert ok(response)['profile'] == dict(name='学员1',gender='男',can_reuse_qq=True)
    fields = dict(**identity,name='新姓名',gender='女',has_experience='true',reuse_qq='true')
    assert c.post('/api/reg',data=dict(**fields,recruitment_id=4)).status_code == 400
    assert c.post('/api/reg',data={**fields,'phone':'13000000888','recruitment_id':3}).status_code == 400
    result = ok(c.post('/api/reg',data=dict(**fields,recruitment_id=3)))
    assert 'qq' not in result
    with m.SessionLocal() as db:
        reg = db.get(m.Registration,result['reg_id'])
        assert reg.qq=='10000' and not reg.bank_account
    assert ok(c.post(lookup,data=identity))['profile']['name']=='新姓名'
    assert c.post('/api/reg',data=dict(**fields,recruitment_id=3)).status_code == 400
    for i in range(50):
        who = dict(student_id=f'9{i:07}',phone=f'139{i:08}')
        assert ok(c.post(lookup,data=who)) == {'profile':None}
        ok(c.post('/api/reg',data=dict(**who,name='校园网测试',qq='11111',gender='女',
                                       has_experience='false',recruitment_id=3)))
    assert c.post(lookup,data=who).is_success
    for _ in range(8):
        assert c.post(lookup,data=who).is_success
    assert c.post(lookup,data=who).status_code == 429

    phone = '13000000005'
    profile = ok(c.post(lookup,data={'phone':phone}))['profile']
    assert profile['name']=='学＊' and profile['student_id']=='******05' and profile['qq']=='****00'
    assert set(profile)=={'name','student_id','qq','gender','ticket'}
    fields = dict(recruitment_id=3,phone=phone,profile_ticket=profile['ticket'])
    assert c.post('/api/reg',data=fields).status_code == 422
    fields['has_experience']='true'
    assert c.post('/api/reg',data={**fields,'phone':'13000000004'}).status_code == 409
    assert c.post('/api/reg',data={**fields,'profile_ticket':'invalid'}).status_code == 409
    result=ok(c.post('/api/reg',data=fields))
    assert 'student_id' not in result and 'qq' not in result
    with m.SessionLocal() as db:
        reg = db.get(m.Registration,result['reg_id'])
        assert (reg.name,reg.student_id,reg.gender,reg.qq)==('学员5','00000005','男','10000')
        assert reg.has_experience and not reg.bank_account
    assert c.post('/api/reg',data=fields).status_code == 409

    student = TestClient(m.app)
    person = dict(phone='13750000088',student_id='88001234',name='示例',qq='09871234',gender='女')
    registration = ok(student.post('/api/reg',data=dict(**person,has_experience='true',recruitment_id=3)))
    phone_only = dict(phone=person['phone'])
    assert ok(student.post(lookup,data=phone_only))['profile'] == {k:v for k,v in person.items() if k!='phone'}
    assert ok(c.post(lookup,data=phone_only))['profile']['qq']=='****34'
    sent = []
    m.send_verify_email = lambda destination,code,*,payment=False: sent.append((destination,code,payment))
    def pay(action, **extra):
        identity = {k:person[k] for k in ('phone','student_id','qq')}
        return student.post(f"/api/payment/{registration['reg_id']}",json={**identity,'action':action,**extra})
    card1 = dict(bank_name='第一测试支行',bank_account='1234567890123456')
    card2 = dict(bank_name='第二测试支行',bank_account='1234567890123488')
    assert ok(pay('save',**card1))['saved']
    current = ok(pay('lookup'))
    assert current == dict(saved=True,confirmed=True,masked='尾号 3456',source_id=registration['reg_id'])
    assert pay('save',**card2).status_code == 409
    assert pay('send_change_code',qq='99999').status_code == 404
    assert not sent
    assert ok(pay('send_change_code'))['sent']
    destination,code,payment = sent.pop()
    assert destination=='09871234@qq.com' and payment
    assert pay('change',code='invalid',**card2).status_code == 400
    assert ok(pay('change',code=code,**card2))['saved']
    assert pay('change',code=code,**card1).status_code == 400
    assert ok(pay('lookup'))['masked']=='尾号 3488'
