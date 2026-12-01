import subprocess
import sys
import tempfile
from pathlib import Path

from fastapi import APIRouter, Depends, HTTPException, Request
from starlette.concurrency import run_in_threadpool

from main import cache, current, db, change
from schedule_parser import parse_text

router=APIRouter()


@router.patch("/api/user/avatar")
def avatar(data:dict,auth=Depends(current),session=Depends(db)):
    uid=auth["user"]["id"];value=str(data.get("avatar") or "")
    if value not in {"3","13","14","15","17","ai"}:raise HTTPException(400,"头像无效")
    change(session,"User",uid,{"image":value});session.commit();return {"ok":True}


def extract(raw,extension):
    with tempfile.TemporaryDirectory(prefix="learning-ocr-") as temporary:
        root=Path(temporary);source=root/("input."+extension);target=root/"output.txt";source.write_bytes(raw)
        script=Path(__file__).parent/"scripts"/("extract_pdf.py" if extension=="pdf" else "ocr_schedule.py")
        try:subprocess.run([sys.executable,str(script),str(source),str(target)],check=True,capture_output=True,timeout=90)
        except (subprocess.SubprocessError,OSError):raise ValueError("识别失败，请确认图片清晰、已安装OCR依赖")
        return target.read_text(encoding="utf-8")


@router.post("/api/schedule/import")
async def schedule_import(request:Request,auth=Depends(current)):
    uid=auth["user"]["id"]
    if not cache.rate_allowed("ocr:"+uid,3,60):raise HTTPException(429,"识别请求过多，请稍后重试")
    form=await request.form();files=form.getlist("files")+form.getlist("file")
    if not files or len(files)>12:raise HTTPException(400,"请选择1至12个课表文件")
    courses=[];texts=[];warnings=[];names=[]
    for file in files:
        name=getattr(file,"filename","") or "未命名文件";extension=name.lower().rsplit(".",1)[-1]
        if extension not in ("pdf","jpg","jpeg","png"):warnings.append(name+"：格式不支持");continue
        raw=await file.read(8*1024*1024+1)
        if len(raw)>8*1024*1024:warnings.append(name+"：文件超过8MB");continue
        try:
            text=await run_in_threadpool(extract,raw,extension);items=parse_text(text)
            if not items:warnings.append(name+"：没有识别出课程")
            courses.extend(items);names.append(name);texts.append(f"【{name}】\n{text[:12000]}")
        except ValueError as error:warnings.append(name+"："+str(error))
    if not courses:raise HTTPException(400,"；".join(warnings) or "没有识别出课程")
    return {"fileNames":names,"fileType":"multiple","courses":courses,"extractedText":"\n\n".join(texts),"warnings":warnings}
