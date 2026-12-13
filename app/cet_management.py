"""Batch maintenance. Scores enter through DBF imports or server-side recovery only."""
import hashlib
import json
import math
import zlib
from collections import defaultdict
from datetime import datetime
from io import BytesIO

from fastapi import APIRouter, Depends, File, Form, HTTPException, Request, UploadFile
from fastapi.responses import Response
from itsdangerous import BadData
from openpyxl import Workbook
from openpyxl.cell import WriteOnlyCell
from sqlalchemy import func, or_, text
from sqlalchemy.orm import defer

PROFILE = ('student_no', 'name', 'college', 'school_name')
MARKS = ('listening_score', 'reading_score', 'writing_score', 'total_score')
COLUMNS = ('ticket_no', 'id_card', *PROFILE, *MARKS, 'raw_level')
IDENTITY = ('exam_year', 'exam_term', 'exam_level', 'batch_variant')
META = (*IDENTITY, 'batch_name', 'recognition_status', 'source_filenames')
MODES = {'add': '仅新增', 'merge': '合并更新', 'overwrite': '整批替换'}
SCORE_FIELDS = dict(zip(MARKS, ('tl', 'yd', 'xz', 'zf')))


def check(condition, message):
    if not condition:
        raise HTTPException(400, message)


def pack(value):
    return json.dumps(value, sort_keys=True, ensure_ascii=False, separators=(',', ':')).encode()


def digest(value):
    return hashlib.sha256(pack(value)).hexdigest()


def attributes(obj, names):
    return {key: getattr(obj, key) for key in names}


def snapshot(batch, records):
    if not batch:
        return None
    return dict(meta=attributes(batch, META), time=batch.upload_time.isoformat() if batch.upload_time else None,
                rows={r.id_card: dict(**attributes(r, COLUMNS), time=r.upload_time.isoformat() if r.upload_time else None)
                      for r in records})


def summary(rows, threshold):
    valid = [r['total_score'] for r in rows.values() if r['total_score'] is not None]
    passed = sum(n >= threshold for n in valid)
    return dict(count=len(rows), valid=len(valid), passed=passed,
                rate=round(passed / len(rows) * 100, 2) if rows else 0,
                valid_rate=round(passed / len(valid) * 100, 2) if valid else 0)


def diff(old, new, threshold):
    a = old['rows'] if old else {}
    b = new['rows'] if new else {}
    changed = [k for k in a.keys() & b.keys() if a[k] != b[k]]
    return dict(before=summary(a, threshold), after=summary(b, threshold),
                added=len(b.keys()-a.keys()), removed=len(a.keys()-b.keys()), updated=len(changed),
                scores=sum(any(a[k][f] != b[k][f] for f in MARKS) for k in changed))


def export_rows(query, batch, threshold):
    book = Workbook(write_only=True)
    sheet = book.create_sheet('成绩明细')
    sheet.freeze_panes = 'A2'
    sheet.append(['考试批次','准考证号','身份证号','学号','姓名','学院','学校','听力','阅读','写作和翻译','总分','原始级别','通过情况'])
    for row in query.yield_per(500):
        result = '无有效总分' if row.total_score is None else '通过' if row.total_score >= threshold else '未通过'
        cells = []
        for value in [batch.batch_name, *attributes(row, COLUMNS).values(), result]:
            cell = WriteOnlyCell(sheet, value=value)
            if isinstance(value, str):
                cell.data_type = 's'
            cells.append(cell)
        sheet.append(cells)
    stream = BytesIO()
    book.save(stream)
    return Response(stream.getvalue(), media_type='application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
                    headers={'Cache-Control': 'no-store', 'Content-Disposition': 'attachment; filename="cet-filtered.xlsx"'})


def create_router(Batch, Score, History, get_db, authorize, signer, now, threshold, variants, terms, levels,
                  read_dbf, parse_ticket, payload, batch_name):
    router = APIRouter(prefix='/api/tools/cet-scores', dependencies=[Depends(authorize)])

    @router.post('/details')
    def details(data: dict, db=Depends(get_db)):
        batch = db.get(Batch, data.get('batch_id'))
        check(batch, '请选择有效批次')
        base = db.query(Score).filter_by(batch_id=batch.id)
        query = base
        term = str(data.get('term') or '').strip()
        if term:
            query = query.filter(or_(*(col.contains(term, autoescape=True) for col in
                                      (Score.id_card, Score.ticket_no, Score.name, Score.student_no))))
        if data.get('college'):
            query = query.filter(Score.college == data['college'])
        status = data.get('status')
        if status == 'passed':
            query = query.filter(Score.total_score >= threshold)
        elif status == 'failed':
            query = query.filter(Score.total_score < threshold)
        elif status == 'missing':
            query = query.filter(Score.total_score.is_(None))
        for key in ('min', 'max'):
            if data.get(key) not in (None, ''):
                try:
                    n = float(data[key])
                except (TypeError, ValueError):
                    raise HTTPException(400, '分数范围无效')
                check(math.isfinite(n), '分数范围无效')
                query = query.filter(Score.total_score >= n if key == 'min' else Score.total_score <= n)
        order = {'high': Score.total_score.desc().nullslast(), 'low': Score.total_score.asc().nullslast(),
                 'student': Score.student_no}.get(data.get('sort'), Score.ticket_no)
        query = query.order_by(order, Score.id)
        if data.get('export'):
            return export_rows(query, batch, threshold)
        total = query.count()
        page = min(max(1, int(data.get('page', 1))), max(1, (total+29)//30))
        rows = []
        for r in query.offset((page-1)*30).limit(30):
            row = attributes(r, COLUMNS)
            row['id_card'] = r.id_card[:3]+'******'+r.id_card[-4:] if len(r.id_card)>8 else '******'
            rows.append(dict(row, id=r.id, version=digest(attributes(r, COLUMNS))))
        colleges = [v for v, in base.with_entities(Score.college).distinct().order_by(Score.college) if v]
        return dict(rows=rows, total=total, page=page, colleges=colleges, threshold=threshold)

    @router.get('/history')
    def history(db=Depends(get_db)):
        entries = db.query(History, History.backup.isnot(None)).options(defer(History.backup))
        return [dict(id=h.id, batch_id=h.batch_id, name=h.name, time=str(h.created_at)[:19], action=h.action,
                     source=h.source, counts=json.loads(h.counts), recoverable=available)
                for h, available in entries.order_by(History.id.desc()).limit(100)]

    def current(db, batch):
        records = [] if not batch else db.query(Score).filter_by(batch_id=batch.id).order_by(Score.id).all()
        return snapshot(batch, records), {r.id_card:r for r in records}

    def apply(db, bid, batch, records, old, new, action, source):
        if old == new:
            return
        timestamp = now()
        db.query(History).filter_by(batch_id=bid).filter(History.backup.isnot(None)).update({History.backup: None})
        db.add(History(batch_id=bid, name=(new or old)['meta']['batch_name'], action=action, source=source,
                       counts=json.dumps(diff(old, new, threshold)), backup=zlib.compress(pack(old))))
        if not new:
            db.query(Score).filter_by(batch_id=bid).delete(synchronize_session=False)
            db.delete(batch)
            return
        if not batch:
            batch = Batch(id=bid)
            db.add(batch)
        for key, value in new['meta'].items():
            setattr(batch, key, value)
        batch.record_count = len(new['rows'])
        batch.upload_time = datetime.fromisoformat(new['time']) if new.get('time') else timestamp
        for key in records.keys()-new['rows'].keys():
            db.delete(records[key])
        for key, row in new['rows'].items():
            if key in records and old['rows'][key] == row:
                continue
            record = records.get(key)
            if record is None:
                record = Score(batch_id=bid)
                db.add(record)
            for field in COLUMNS:
                setattr(record, field, row[field])
            record.upload_time = datetime.fromisoformat(row['time']) if row.get('time') else timestamp

    def find(db, meta):
        return db.query(Batch).filter_by(**{k:meta[k] for k in IDENTITY}).first()

    @router.post('/change')
    def change(data: dict, db=Depends(get_db)):
        bid, action = data.get('batch_id'), data.get('action')
        check(bid and action in ('更正信息','编辑批次','删除批次','恢复'), '批次或操作无效')
        db.execute(text('BEGIN IMMEDIATE'))
        batch = db.get(Batch, bid)
        old, records = current(db, batch)
        if action == '恢复':
            event = db.query(History).filter_by(id=data.get('event'), batch_id=bid).first()
            check(event and event.backup, '记录已更新，请刷新')
            new = json.loads(zlib.decompress(event.backup))
        else:
            check(batch, '批次不存在，请刷新')
            new = {**old, 'meta':old['meta'].copy(), 'rows':old['rows'].copy()}
            if action == '删除批次':
                check(data.get('confirm') == batch.batch_name, '请完整输入批次名称')
                new = None
            elif action == '编辑批次':
                name = str(data.get('name') or '').strip()
                check(0 < len(name) <= 100 and data.get('variant') in variants, '请输入批次名并选择类型')
                new['meta'].update(batch_name=name, batch_variant=data['variant'])
            else:
                r = next((r for r in records.values() if r.id == data.get('id')), None)
                check(r and digest(attributes(r, COLUMNS)) == data.get('version'), '记录已变更，请重新查询')
                edits = data.get('fields', {})
                check(isinstance(edits, dict) and edits and set(edits) <= set(PROFILE), '仅允许更正基础信息')
                check(all(isinstance(v,str) and len(v)<=100 for v in edits.values()), '字段值无效')
                original = old['rows'][r.id_card]
                fields = {k:v.strip() for k,v in edits.items() if v.strip() != (original[k] or '')}
                new['rows'][r.id_card] = dict(original, **fields)
                check(new['rows'][r.id_card]['name'], '姓名不能为空')
        check(new != old, '没有需要保存的变更')
        if new:
            if action != '恢复':
                new['time'] = None
            other = find(db, new['meta'])
            check(not other or other.id == bid, '同年份、学期、级别和类型的批次已存在，不能覆盖')
        counts = diff(old, new, threshold)
        signature = digest([bid, action, old, new])
        if not data.get('confirm_version'):
            return dict(counts=counts, confirm_version=signature)
        check(signature == data['confirm_version'], '批次已变化，请重新确认')
        apply(db, bid, batch, records, old, new, action, '')
        db.commit()
        return counts

    @router.post('/precheck')
    @router.post('/import')
    def upload(request: Request, files: list[UploadFile] = File(...), import_mode: str = Form('add'),
               batch_variant: str = Form('normal'), manual_year: int | None = Form(None),
               manual_term: str = Form(''), manual_level: str = Form(''), manual_batch_name: str = Form(''),
               token: str = Form(''), db=Depends(get_db)):
        commit = request.url.path.endswith('/import')
        check(not commit or token, '请先完成预检')
        check(import_mode in MODES and batch_variant in variants, '导入方式或批次类型无效')
        check(len(manual_batch_name.strip()) <= 100, '批次名称过长')
        groups = defaultdict(dict)
        sources = defaultdict(set)
        manual = defaultdict(int)
        seen = {}
        tickets = {}
        hashes = []
        for file in files:
            name = file.filename or ''
            check(name.lower().endswith('.dbf'), '请选择 DBF 文件')
            content = file.file.read()
            hashes.append([name, hashlib.sha256(content).hexdigest()])
            try:
                rows = read_dbf(content)
            except Exception as exc:
                raise HTTPException(400, f'{name} 无法读取，请检查 DBF 文件和编码') from exc
            check(rows, f'{name} 没有成绩记录')
            for i, raw in enumerate(rows, 1):
                raw = {str(k).lower(): v for k,v in raw.items()}
                row = payload(raw)
                card = row['id_card']
                loc = f'{name} 第 {i} 条'
                check(card, f'{loc} 缺少身份证号')
                check('zf' in raw, f'{name} 缺少总分列 zf')
                for field, column in SCORE_FIELDS.items():
                    value = row[field]
                    if value is None:
                        check(raw.get(column) is None or str(raw[column]).strip() in ('','--'), f'{loc} {column} 格式异常')
                    else:
                        check(math.isfinite(value) and 0 <= value <= 710, f'{loc} {column} 分数异常')
                parsed = parse_ticket(row['ticket_no'])
                if parsed['status'] == 'auto':
                    key = tuple(parsed[k] for k in IDENTITY[:3]) + (batch_variant,)
                else:
                    check(manual_year and 2000 <= manual_year <= 2099 and manual_term in terms and manual_level in levels,
                          f'{loc} 无法识别，请指定手动年份、学期和级别，再预检')
                    key = (manual_year, manual_term, manual_level, batch_variant)
                    manual[key] += 1
                collision = seen.get((key,card.upper()))
                check(not collision, f'{loc} 与 {collision} 在同批次内证件号重复')
                seen[key,card.upper()] = loc
                if row['ticket_no']:
                    ticket_key = (key,row['ticket_no'])
                    check(ticket_key not in tickets, f'{loc} 与 {tickets.get(ticket_key)} 准考证号重复')
                    tickets[ticket_key] = loc
                groups[key][card] = row
                sources[key].add(name)
        if commit:
            db.execute(text('BEGIN IMMEDIATE'))
        plans, previews, versions = [], [], []
        next_id = max(db.query(func.max(Batch.id)).scalar() or 0, db.query(func.max(History.batch_id)).scalar() or 0)
        for key, incoming in groups.items():
            meta = dict(zip(IDENTITY,key))
            batch = find(db, meta)
            old, records = current(db,batch)
            before = old['rows'] if old else {}
            after = {} if import_mode == 'overwrite' else before.copy()
            conflicts, examples = 0, []
            existing = {k.upper():k for k in before}
            for card, row in incoming.items():
                check(existing.get(card.upper(),card)==card, '证件号大小写与库内不一致，请核对')
                prev = before.get(card)
                if prev:
                    if import_mode == 'merge':
                        row = {k:(prev[k] if v in ('',None) else v) for k,v in row.items()}
                    changed = [f for f in MARKS if row[f]!=prev[f]]
                    if changed:
                        conflicts += 1
                        if len(examples)<10:
                            examples.append(dict(ticket=row['ticket_no'], changes={f:[prev[f],row[f]] for f in changed}))
                    if import_mode == 'add':
                        continue
                    if all(row[k]==prev[k] for k in COLUMNS):
                        row = prev
                after[card] = row
            ids = [r['ticket_no'] for r in after.values() if r['ticket_no']]
            check(len(ids)==len(set(ids)), '合并后存在重复准考证号，请核对批次和证件号')
            source = ';'.join(sorted(sources[key]))
            if batch:
                bid = batch.id
                meta = old['meta'].copy()
            else:
                next_id += 1
                bid = next_id
                custom = manual_batch_name.strip() if len(groups)==1 else ''
                meta.update(batch_name=batch_name(*key, custom), recognition_status='manual' if manual[key] else 'auto')
            combined = sources[key].copy()
            if batch and import_mode != 'overwrite':
                combined.update(filter(None,(batch.source_filenames or '').split(';')))
            meta['source_filenames'] = ';'.join(sorted(combined))
            new = dict(meta=meta,rows=after,time=None) if after != before else old
            plans.append((bid,batch,records,old,new,MODES[import_mode],source))
            versions.append([digest(old), digest(new)])
            previews.append(dict(name=meta['batch_name'], source=source, counts=diff(old,new,threshold),
                                 incoming=len(incoming), manual=manual[key], conflicts=conflicts, examples=examples,
                                 missing=sum(r['total_score'] is None for r in incoming.values())))
        signature = digest([hashes,import_mode,versions,batch_variant,manual_year,manual_term,manual_level,manual_batch_name])
        if not commit:
            return dict(previews=previews, token=signer.dumps(signature,salt='cet-review'))
        try:
            valid = signer.loads(token,salt='cet-review',max_age=1800)==signature
        except BadData:
            valid = False
        check(valid, '预检已过期或文件、选项、成绩发生变化，请重新预检')
        for plan in plans:
            apply(db,*plan)
        db.commit()
        return dict(previews=previews)

    return router
