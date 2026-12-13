"""Graduate roster management. No access to CET scores or statistics."""
import hashlib
import json
import re
import zlib
from collections import Counter, defaultdict
from io import BytesIO

import pandas as pd
from fastapi import APIRouter, Request, Depends, File, Form, HTTPException, UploadFile
from fastapi.responses import Response
from itsdangerous import BadData
from openpyxl import Workbook
from openpyxl.utils import get_column_letter
from sqlalchemy import func, or_, text
from sqlalchemy.orm import defer

ALIASES = {
    "student_no": ("学号", "学生学号", "Ks_xh", "ks_xh"),
    "name": ("姓名", "学生姓名", "ks_xm"),
    "id_card": ("身份证号码", "身份证号", "证件号码", "身份证", "公民身份号码"),
    "college": ("学院", "院系", "学院名称", "院系名称"),
    "major": ("专业", "专业名称", "所学专业"),
    "education_level": ("培养层次", "层次", "学历层次", "学历"),
}
LABELS = {k: names[0] for k, names in ALIASES.items()}
MODES = {"add": "仅新增", "merge": "非空更新", "overwrite": "整届替换"}
FILTERS = ("education_level", "college", "major")


def require(ok, msg):
    if not ok:
        raise HTTPException(400, msg)


def pack(data):
    return json.dumps(data, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode()


def fingerprint(data):
    return hashlib.sha256(pack(data)).hexdigest()


def row_data(record):
    return {k: getattr(record, k) for k in LABELS}


def masked(row):
    card = row["id_card"]
    return {**row, "id_card": (card[:3] + "******" + card[-4:]) if len(card) > 8 else "******"}


def workbook(rows, filename):
    book = Workbook()
    sheet = book.active
    sheet.title = "毕业生名单"
    sheet.append(list(LABELS.values()))
    sheet.freeze_panes = "A2"
    for i, width in enumerate((20, 18, 26, 30, 30, 16), 1):
        sheet.column_dimensions[get_column_letter(i)].width = width
    for index, row in enumerate(rows, 2):
        for column, field in enumerate(LABELS, 1):
            cell = sheet.cell(index, column, row[field] or "")
            cell.data_type = "s"
    sheet.auto_filter.ref = sheet.dimensions
    output = BytesIO()
    book.save(output)
    return Response(output.getvalue(), media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                    headers={"Content-Disposition": f'attachment; filename="{filename}.xlsx"', "Cache-Control": "no-store"})


def read_file(file, headers_only=False):
    name = file.filename or ""
    require(name.lower().endswith((".xlsx", ".xls")), "请选择 Excel 文件")
    try:
        frame = pd.read_excel(file.file, dtype=object, keep_default_na=False, nrows=0 if headers_only else None)
    except Exception as exc:
        raise HTTPException(400, f"{name} 无法读取，请检查文件格式和首个工作表") from exc
    frame.columns = [str(c).strip() for c in frame.columns]
    require(frame.columns.is_unique, f"{name} 存在重复列名")
    return frame


def describe(file):
    columns = list(read_file(file, True).columns)
    year = re.search(r"(\d{4})\s*(?:年)?\s*届", file.filename)
    return dict(filename=file.filename, grade=year[1]+"届" if year else "", columns=columns,
                mapping={k: next((c for c in names if c in columns), "") for k, names in ALIASES.items()})


def parse_files(files, configs):
    require(len(files) == len(configs) and files, "请重新选择文件并确认字段")
    groups = defaultdict(dict)
    sources = defaultdict(list)
    locations = {}
    for file, cfg in zip(files, configs):
        grade = cfg.get("grade", "").strip()
        require(grade and len(grade) <= 50, "请为每个文件指定届别")
        frame = read_file(file)
        mapping = cfg.get("mapping", {})
        cols = [mapping[k] for k in LABELS if mapping.get(k)]
        require(mapping.get("id_card") and set(cols) <= set(frame.columns) and len(set(cols)) == len(cols),
                f"{file.filename} 请匹配身份证号码，且每列只使用一次")
        sources[grade].append(file.filename)
        require(not frame.empty, f"{file.filename} 没有数据行")
        for i, values in enumerate(frame.to_dict("records"), 2):
            row = {k: str(values.get(mapping.get(k), "")).strip() for k in LABELS}
            card = row["id_card"]
            where = f"{file.filename} 第 {i} 行"
            require(card, f"{where} 缺少身份证号码")
            if not isinstance(values[mapping["id_card"]], str) and len(card) > 15:
                raise HTTPException(400, f"{where} 证件号以数字存储，可能丢失精度，请从原始名单重新按文本导入")
            require(not re.fullmatch(r"[\d.]+[Ee][+-]?\d+", card), f"{where} 证件号为科学计数法，请用原始文本填写")
            key = (grade, card.upper())
            if key in locations:
                raise HTTPException(400, f"{where} 与 {locations[key]} 的证件号重复，请核对")
            locations[key] = where
            groups[grade][card] = row
    return groups, sources


def quality(rows):
    notices = []
    for k in LABELS:
        n = sum(not r[k] for r in rows)
        if n:
            notices.append(f"{LABELS[k]}缺失 {n} 人")
    duplicates = Counter(r["student_no"] for r in rows if r["student_no"])
    repeated = sum(n > 1 for n in duplicates.values())
    if repeated:
        notices.append(f"{repeated} 个学号重复")
    other = sum(r["education_level"] not in ("本科", "专科", "", None) for r in rows)
    if other:
        notices.append(f"{other} 人层次不属于本科或专科")
    unusual = sum(not re.fullmatch(r"(?:\d{15}|\d{17}[0-9Xx])", r["id_card"]) for r in rows)
    if unusual:
        notices.append(f"{unusual} 人证件格式非常规，请确认原始文本")
    return notices


def changes(before, after):
    common = before.keys() & after.keys()
    changed = [k for k in common if before[k] != after[k]]
    return dict(added=len(after.keys() - before.keys()), removed=len(before.keys() - after.keys()),
                updated=len(changed), total=len(after), previous=len(before),
                majors=sum(before[k]["major"] != after[k]["major"] for k in changed),
                levels=sum(before[k]["education_level"] != after[k]["education_level"] for k in changed))


def create_router(Batch, Record, History, get_db, authorize, signer, now):
    router = APIRouter(prefix="/api/tools/graduates", dependencies=[Depends(authorize)])

    @router.get("/template")
    def template():
        return workbook([], "graduate_template")

    @router.post("/columns")
    def columns(files: list[UploadFile] = File(...)):
        return {"files": [describe(f) for f in files], "labels": LABELS}

    @router.get("/overview")
    def overview(db=Depends(get_db)):
        counts = defaultdict(Counter)
        for bid, level, n in db.query(Record.batch_id, Record.education_level, func.count()).group_by(
                Record.batch_id, Record.education_level):
            counts[bid][level] = n
        return {"labels": LABELS, "batches": [
            dict(grade=b.grade_name, total=sum(counts[b.id].values()), bachelor=counts[b.id]["本科"],
                 junior=counts[b.id]["专科"], source=b.source_filename, time=str(b.upload_time)[:16])
            for b in db.query(Batch).order_by(Batch.grade_name.desc())]}

    @router.post("/students")
    def students(filters: dict, db=Depends(get_db)):
        batch = db.query(Batch).filter_by(grade_name=filters.get("grade")).first()
        require(batch, "请选择已有届别")
        base = db.query(Record).filter_by(batch_id=batch.id)
        if filters.get("id"):
            record = base.filter_by(id=filters["id"]).first()
            require(record, "记录不存在，请刷新")
            return {"row": row_data(record), "version": fingerprint(row_data(record))}
        query = base
        for key in FILTERS:
            if filters.get(key):
                query = query.filter(getattr(Record, key) == filters[key])
        term = filters.get("term", "").strip()
        if term:
            query = query.filter(or_(*(col.contains(term, autoescape=True)
                                       for col in (Record.name, Record.student_no, Record.id_card))))
        query = query.order_by(Record.student_no, Record.id)
        if filters.get("export"):
            return workbook((row_data(r) for r in query.yield_per(500)), "graduates")
        breakdown = {}
        for key in FILTERS:
            col = getattr(Record, key)
            breakdown[key] = [(value, n) for value, n in base.with_entities(col, func.count()).group_by(col).order_by(col)]
        total = query.count()
        page = max(1, min(int(filters.get("page", 1)), (total + 29)//30))
        return {"total": total, "page": page, "groups": breakdown,
                "rows": [dict(id=r.id, **masked(row_data(r)), version=fingerprint(row_data(r)))
                         for r in query.offset((page-1)*30).limit(30)]}

    @router.get("/history")
    def history(db=Depends(get_db)):
        return [dict(id=h.id, grade=h.grade, action=h.action, source=h.source, time=str(h.created_at)[:19],
                     counts=json.loads(h.counts), recoverable=can_restore)
                for h, can_restore in db.query(History, History.backup.isnot(None)).options(defer(History.backup)).order_by(History.id.desc()).limit(100)]

    def current(db, grade):
        batch = db.query(Batch).filter_by(grade_name=grade).first()
        records = {} if not batch else {r.id_card: r for r in db.query(Record).filter_by(
            batch_id=batch.id).order_by(Record.id)}
        return batch, records, {key: row_data(r) for key, r in records.items()}

    def apply(db, batch, records, before, after, grade, action, source, delete_batch=False):
        diff = changes(before, after)
        if before == after and not delete_batch:
            return
        # Keep a single reversible version per cohort. Older events retain counts only.
        backup = zlib.compress(pack(dict(exists=batch is not None, source=batch.source_filename if batch else "",
                                         rows=list(before.values()))))
        db.query(History).filter_by(grade=grade).filter(History.backup.isnot(None)).update({History.backup: None})
        db.add(History(grade=grade, source=source, action=action, counts=json.dumps(diff), backup=backup))
        if not batch:
            batch = Batch(grade_name=grade)
            db.add(batch)
            db.flush()
        # CET exports follow database row order. Rebuild the original order on undo
        # if missing students would otherwise be appended at the end.
        if action == "恢复" and (
            [k for k in before if k in after] + [k for k in after if k not in before] != list(after)
        ):
            db.query(Record).filter_by(batch_id=batch.id).delete(synchronize_session="fetch")
            before, records = {}, {}
        for key in before.keys() - after.keys():
            db.delete(records[key])
        if delete_batch:
            db.delete(batch)
            return
        for key, row in after.items():
            if before.get(key) == row:
                continue
            record = records.get(key)
            if record is None:
                record = Record(batch_id=batch.id)
                db.add(record)
            for field, value in row.items():
                setattr(record, field, value)
        if source is not None or action == "恢复":
            batch.source_filename = source
        batch.record_count = len(after)
        batch.upload_time = now()

    @router.post("/precheck")
    @router.post("/import")
    def upload(request: Request, files: list[UploadFile] = File(...), configs: str = Form("[]"),
               import_mode: str = Form("add"), token: str = Form(""), db=Depends(get_db)):
        require(import_mode in MODES, "导入方式无效")
        try:
            settings = json.loads(configs)
            groups, sources = parse_files(files, settings)
        except (ValueError, AttributeError, TypeError) as exc:
            raise HTTPException(400, "请检查文件和字段映射") from exc
        commit = request.url.path.endswith("/import")
        if commit:
            require(token, "请先预检")
            db.execute(text("BEGIN IMMEDIATE"))
        plans, previews, versions = [], [], []
        for grade, incoming in groups.items():
            batch, records, before = current(db, grade)
            after = {} if import_mode == "overwrite" else before.copy()
            existing = {k.upper(): k for k in before}
            for key, row in incoming.items():
                require(existing.get(key.upper(), key) == key, f"{grade} 证件号大小写与库内不一致，请核对")
                if key not in before or import_mode == "overwrite":
                    after[key] = row
                elif import_mode == "merge":
                    after[key] = {k: value or before[key][k] for k, value in row.items()}
            source = "、".join(sources[grade])
            versions.append([grade, fingerprint(before), fingerprint(incoming), source, bool(batch)])
            plans.append((batch, records, before, after, grade, MODES[import_mode], source))
            previews.append(dict(grade=grade, source=source, files=len(sources[grade]), rows=len(incoming),
                                 counts=changes(before, after), warnings=quality(after.values()),
                                 sample=[masked(after[k]) for k in list(incoming)[:3]]))
        signature = fingerprint([import_mode, settings, versions])
        if not commit:
            return dict(previews=previews, token=signer.dumps(signature, salt="graduate-import"))
        try:
            valid = signer.loads(token, salt="graduate-import", max_age=1800) == signature
        except BadData:
            valid = False
        require(valid, "预检已过期，或文件、设置、库内名单发生变化，请重新预检")
        for plan in plans:
            apply(db, *plan)
        db.commit()
        return {"previews": previews}

    @router.post("/change")
    def change(data: dict, db=Depends(get_db)):
        grade, action = data.get("grade"), data.get("action")
        require(grade and action in ("新增", "编辑", "删除学生", "删除届别", "恢复"), "请确认操作和届别")
        db.execute(text("BEGIN IMMEDIATE"))
        batch, records, before = current(db, grade)
        after, source, drop = before.copy(), None, False
        if action == "恢复":
            event = db.query(History).filter_by(id=data.get("event"), grade=grade).first()
            require(event and event.backup, "该版本已更新，请刷新记录")
            snapshot = json.loads(zlib.decompress(event.backup))
            after = {r["id_card"]: r for r in snapshot["rows"]}
            source, drop = snapshot["source"], not snapshot["exists"]
        else:
            require(batch, "届别不存在")
            if action == "删除届别":
                require(data.get("confirm") == grade, "请完整输入届别名称")
                after, drop = {}, True
            if action in ("编辑", "删除学生"):
                old = next((r for r in records.values() if r.id == data.get("id")), None)
                require(old and fingerprint(row_data(old)) == data.get("version"), "记录已变化，请刷新后重试")
                del after[old.id_card]
            if action in ("新增", "编辑"):
                row = {k: str(data.get("row", {}).get(k) or "").strip() for k in LABELS}
                require(row["id_card"] and row["name"], "请填写姓名和身份证号码")
                require(row["id_card"].upper() not in {k.upper() for k in after}, "该届已有相同证件号")
                after[row["id_card"]] = row
        diff = changes(before, after)
        version = fingerprint([grade, before, after, action, drop])
        if not data.get("confirm_version"):
            return dict(counts=diff, confirm_version=version)
        require(version == data["confirm_version"], "名单已变化，请重新确认")
        apply(db, batch, records, before, after, grade, action, source, drop)
        db.commit()
        return {"counts": diff}

    return router
