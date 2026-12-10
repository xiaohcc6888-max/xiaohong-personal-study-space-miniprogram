import hashlib
import hmac
import httpx
import json
import os
import secrets
import re
import unicodedata
from datetime import datetime, timedelta

from fastapi import Depends, FastAPI, HTTPException, Request, Response
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse, StreamingResponse
from pydantic import BaseModel, Field, field_validator
from sqlalchemy import delete, insert, select, update
from sqlalchemy.exc import IntegrityError

from cache import cache
from database import Session, db, now, tables, wire
import agent_tools
import document_parser

app = FastAPI(title="个人学习空间 · FastAPI", version="0.1.0", docs_url="/api/docs", openapi_url="/api/openapi.json", redoc_url="/api/redoc")
COOKIE = "better-auth.session_token"
CONFLICT = "内容已在其他窗口更新，请刷新后重试"
user_fields = {"id", "name", "email", "username", "displayUsername", "emailVerified", "image", "bio", "theme", "createdAt", "updatedAt"}
ALLOWED_METHOD_OVERRIDES = {"PATCH", "PUT", "DELETE"}


class MethodOverrideMiddleware:
    """Allow clients whose HTTP stack lacks PATCH (e.g. WeChat wx.request) to send POST + X-HTTP-Method-Override."""

    def __init__(self, asgi_app):
        self.asgi_app = asgi_app

    async def __call__(self, scope, receive, send):
        if scope.get("type") == "http" and scope.get("method") == "POST":
            for raw_key, raw_val in scope.get("headers") or ():
                if raw_key.lower() == b"x-http-method-override":
                    override = raw_val.decode("latin-1", "ignore").strip().upper()
                    if override in ALLOWED_METHOD_OVERRIDES:
                        scope = dict(scope, method=override)
                    break
        await self.asgi_app(scope, receive, send)


app.add_middleware(MethodOverrideMiddleware)


@app.exception_handler(HTTPException)
async def api_error(request, error):
    return JSONResponse({"error": error.detail, "message": error.detail}, status_code=error.status_code)


@app.exception_handler(RequestValidationError)
async def validation_error(request, error):
    return JSONResponse({"error": "输入格式不正确，请检查内容", "message": "输入格式不正确，请检查内容"}, status_code=422)


@app.middleware("http")
async def guard(request, call_next):
    origin = request.headers.get("origin")
    allowed = [x.rstrip("/") for x in os.getenv("ALLOWED_ORIGINS", "http://localhost:3800,http://localhost:3820,http://localhost:3830").split(",")]
    if request.method not in ("GET", "HEAD", "OPTIONS") and origin and origin.rstrip("/") not in allowed:
        return JSONResponse({"error": "请求来源不匹配"}, status_code=403)
    response = await call_next(request)
    response.headers["Cache-Control"] = "no-store"
    response.headers["X-Content-Type-Options"] = "nosniff"
    return response


def record(session, model, **where):
    table = tables[model]
    return session.execute(select(table).where(*[table.c[k] == v for k,v in where.items()])).mappings().first()


def owned(session, model, key, uid):
    row = record(session, model, id=key, userId=uid)
    if not row:
        raise HTTPException(404, "记录不存在")
    return dict(row)


def create(session, model, values):
    table = tables[model]
    key = session.execute(insert(table).values(**values)).inserted_primary_key[0]
    return dict(record(session, model, id=key))


def next_at(current=None):
    candidate = now()
    if current is not None:
        candidate = max(candidate, current.replace(microsecond=current.microsecond // 1000 * 1000) + timedelta(milliseconds=1))
    return candidate


def change(session, model, key, values):
    table = tables[model]
    if "updatedAt" in table.c:
        current = session.execute(select(table.c.updatedAt).where(table.c.id == key)).scalar()
        values["updatedAt"] = next_at(current)
    session.execute(update(table).where(table.c.id == key).values(**values))
    return dict(record(session, model, id=key))


def guarded_change(session, model, key, uid, values, base, current=None):
    current = current if current is not None else owned(session, model, key, uid)
    if not isinstance(base, str):
        raise HTTPException(400, "baseUpdatedAt 格式不正确")
    if wire(current.get("updatedAt")) != base:
        raise HTTPException(409, CONFLICT)
    table = tables[model]
    values = dict(values)
    values["updatedAt"] = next_at(current["updatedAt"])
    result = session.execute(update(table).where(table.c.id == key, table.c.userId == uid, table.c.updatedAt == current["updatedAt"]).values(**values))
    if result.rowcount != 1:
        raise HTTPException(409, CONFLICT)
    return dict(record(session, model, id=key, userId=uid))


def ai_settings():
    base = (os.getenv("AI_BASE_URL") or "").strip().rstrip("/")
    model = (os.getenv("AI_MODEL") or "").strip()
    key = (os.getenv("AI_API_KEY") or "").strip().strip('"').strip("'")
    if not base or not model or not key:
        raise HTTPException(503, "AI 服务尚未配置；请检查 AI_BASE_URL、AI_MODEL、AI_API_KEY")
    return base, model, key


def ai_complete(messages, temperature=0.5, max_tokens=1600):
    base, model, key = ai_settings()
    payload = {"model": model, "messages": messages, "temperature": temperature, "max_tokens": max_tokens, "stream": False}
    try:
        response = httpx.post(
            base + "/chat/completions",
            headers={"Authorization": "Bearer " + key, "Content-Type": "application/json"},
            json=payload,
            timeout=httpx.Timeout(90.0, connect=15.0),
        )
    except httpx.TimeoutException:
        raise HTTPException(504, "AI 响应超时，请稍后重试")
    except httpx.HTTPError:
        raise HTTPException(502, "AI 服务连接失败，请检查 API 地址")
    if response.status_code == 401:
        raise HTTPException(503, "AI 密钥无效或已失效")
    if response.status_code == 429:
        raise HTTPException(429, "AI 请求过于频繁，请稍后重试")
    if response.status_code >= 400:
        raise HTTPException(502, f"AI 服务返回错误（{response.status_code}）")
    try:
        message = response.json()["choices"][0]["message"]
        content = message.get("content")
        if not content:
            content = message.get("reasoning_content")
        if isinstance(content, list):
            content = "".join(part.get("text", "") if isinstance(part, dict) else str(part) for part in content)
        content = (content or "").strip()
    except (ValueError, KeyError, IndexError, TypeError):
        raise HTTPException(502, "AI 返回格式异常")
    if not content:
        raise HTTPException(502, "AI 没有返回内容")
    return content


def current(request: Request, session=Depends(db)):
    token = request.headers.get("authorization", "")
    token = token[7:] if token.lower().startswith("bearer ") else request.cookies.get(COOKIE, "")
    # Old Better Auth cookies contain token.signature; the token itself is secret.
    token = token.split(".", 1)[0]
    login = record(session, "Session", token=token)
    if not login or login["expiresAt"] <= now():
        raise HTTPException(401, "请先登录")
    user = record(session, "User", id=login["userId"])
    if not user:
        raise HTTPException(401, "请重新登录")
    return {"session": dict(login), "user": {k:v for k,v in user.items() if k in user_fields}}


def password_hash(password, salt=None):
    salt = salt or secrets.token_hex(16)
    key = hashlib.scrypt(unicodedata.normalize("NFKC", password).encode(), salt=salt.encode(), n=16384, r=16, p=1, dklen=64, maxmem=67108864).hex()
    return salt + ":" + key


def valid_password(password, hashed):
    if not hashed or ":" not in hashed:
        return False
    return hmac.compare_digest(password_hash(password, hashed.split(":")[0]), hashed)


def login_response(user, response, session):
    token = secrets.token_urlsafe(32)
    login = create(session, "Session", {"token": token, "userId": user["id"], "expiresAt": now()+timedelta(days=7)})
    session.commit()
    response.set_cookie(COOKIE, token, httponly=True, samesite="lax", secure=os.getenv("COOKIE_SECURE") == "1", max_age=604800, path="/")
    return wire({"token": token, "user": {k:v for k,v in user.items() if k in user_fields}, "redirect": False})


class Credentials(BaseModel):
    username: str = Field(min_length=2, max_length=30, pattern=r"^[\w.-]+$")
    password: str = Field(min_length=8, max_length=128)
    name: str = Field(default="", max_length=80)
    email: str = Field(default="", max_length=200)


@app.get("/api/health")
def health(session=Depends(db)):
    session.execute(select(1))
    return {"status": "ok", "backend": "fastapi", "cache": "redis" if cache.client else "disabled"}


@app.post("/api/auth/sign-up/email")
def register(data: Credentials, request: Request, response: Response, session=Depends(db)):
    if not cache.rate_allowed("register:"+request.client.host, 10, 60):
        raise HTTPException(429, "注册请求过多，请稍后重试")
    if record(session,"User",username=data.username):
        raise HTTPException(409,"用户名已存在")
    try:
        user=create(session,"User",{"username":data.username,"displayUsername":data.username,"name":data.name or data.username,"email":data.email or f"{secrets.token_hex(12)}@local.study"})
        create(session,"Account",{"userId":user["id"],"accountId":user["id"],"providerId":"credential","password":password_hash(data.password)})
        return login_response(user,response,session)
    except IntegrityError:
        session.rollback()
        raise HTTPException(409,"用户名或账号标识已存在")


@app.post("/api/auth/sign-in/username")
def login(data: Credentials, request: Request, response: Response, session=Depends(db)):
    if not cache.rate_allowed("login:"+request.client.host,20,60):
        raise HTTPException(429,"登录尝试过多，请稍后重试")
    user=record(session,"User",username=data.username)
    account=record(session,"Account",userId=user["id"],providerId="credential") if user else None
    if not valid_password(data.password, account["password"] if account else None):
        raise HTTPException(401,"用户名或密码不正确")
    return login_response(dict(user),response,session)


@app.get("/api/auth/get-session")
def get_session(request: Request, session=Depends(db)):
    try:
        return wire(current(request,session))
    except HTTPException:
        return None


@app.post("/api/auth/sign-out")
def logout(response: Response, auth=Depends(current), session=Depends(db)):
    session.execute(delete(tables["Session"]).where(tables["Session"].c.id==auth["session"]["id"]))
    session.commit()
    response.delete_cookie(COOKIE,path="/")
    return {"success":True}


@app.patch("/api/user/profile")
def profile(data: dict, auth=Depends(current), session=Depends(db)):
    values={k:str(v)[:500] if v is not None else None for k,v in data.items() if k in ("name","bio","image")}
    user=change(session,"User",auth["user"]["id"],values)
    session.commit()
    return wire({"user":{k:v for k,v in user.items() if k in user_fields}})


class PasswordChange(BaseModel):
    currentPassword: str
    newPassword: str = Field(min_length=8,max_length=128)


@app.post("/api/auth/change-password")
def change_password(data: PasswordChange, auth=Depends(current), session=Depends(db)):
    uid=auth["user"]["id"]
    account=record(session,"Account",userId=uid,providerId="credential")
    if not account or not valid_password(data.currentPassword,account["password"]):
        raise HTTPException(400,"当前密码不正确")
    change(session,"Account",account["id"],{"password":password_hash(data.newPassword)})
    session.execute(delete(tables["Session"]).where(tables["Session"].c.userId==uid,tables["Session"].c.id!=auth["session"]["id"]))
    session.commit()
    return {"status":True}


@app.get("/api/schedule")
def schedule(auth=Depends(current),session=Depends(db)):
    uid=auth["user"]["id"];table=tables["CourseSchedule"]
    return cache.read(uid,"schedule",lambda:wire({"courses":[dict(r) for r in session.execute(select(table).where(table.c.userId==uid).order_by(table.c.weekday,table.c.startTime,table.c.period)).mappings()]}))


class CourseInput(BaseModel):
    weekday: int = Field(ge=1,le=7)
    courseName: str = Field(min_length=1,max_length=80)
    period: str = Field(min_length=1,max_length=40)
    startTime: str = Field(pattern=r"^(?:[01]\d|2[0-3]):[0-5]\d$")
    endTime: str = Field(pattern=r"^(?:[01]\d|2[0-3]):[0-5]\d$")
    classroom: str | None = Field(default=None,max_length=80)
    teacher: str | None = Field(default=None,max_length=40)

    @field_validator("courseName")
    @classmethod
    def validate_course_name(cls,value):
        name=value.strip()
        if not name or re.fullmatch(r"第\s*\d*\s*(?:[-—至]\s*\d*\s*)?节?",name) or re.search(r"周数|校区|场地|教师|教学班|学班",name):
            raise ValueError("课程名称不完整，请填写实际课程名")
        return name


@app.post("/api/schedule",status_code=201)
def add_course(data: CourseInput,auth=Depends(current),session=Depends(db)):
    if data.endTime<=data.startTime:
        raise HTTPException(400,"结束时间应晚于开始时间")
    uid=auth["user"]["id"]
    course=create(session,"CourseSchedule",{**data.model_dump(),"userId":uid})
    session.commit();cache.invalidate(uid)
    return wire({"course":course})


@app.patch("/api/schedule/{key}")
def update_course(key:str,data: CourseInput,auth=Depends(current),session=Depends(db)):
    if data.endTime<=data.startTime:
        raise HTTPException(400,"结束时间应晚于开始时间")
    uid=auth["user"]["id"];owned(session,"CourseSchedule",key,uid)
    course=change(session,"CourseSchedule",key,data.model_dump())
    session.commit();cache.invalidate(uid)
    return wire({"course":course})


@app.delete("/api/schedule/{key}")
def delete_course(key:str,auth=Depends(current),session=Depends(db)):
    uid=auth["user"]["id"];owned(session,"CourseSchedule",key,uid)
    session.execute(delete(tables["CourseSchedule"]).where(tables["CourseSchedule"].c.id==key));session.commit();cache.invalidate(uid)
    return {"success":True}


def user_rows(session,model,uid,order=None):
    t=tables[model];query=select(t).where(t.c.userId==uid)
    if order:query=query.order_by(*[t.c[x].desc() for x in order])
    return [dict(r) for r in session.execute(query).mappings()]


WEEKDAY_NAMES=("一","二","三","四","五","六","日")


def beijing_now():
    return now()+timedelta(hours=8)


def day_part(hour):
    if hour<5:return "深夜"
    if hour<9:return "早晨"
    if hour<12:return "上午"
    if hour<14:return "中午"
    if hour<18:return "下午"
    if hour<23:return "晚上"
    return "深夜"


def course_label(row):
    room=f"，{row['classroom']}" if row.get("classroom") else ""
    return f"{row['startTime']}-{row['endTime']} {row['courseName']}{room}"


def study_snapshot(session,uid,include_week=False):
    """Compact, server-owned facts used by every AI surface."""
    moment=beijing_now();today_no=moment.isoweekday();tomorrow=moment+timedelta(days=1)
    courses=user_rows(session,"CourseSchedule",uid)
    courses.sort(key=lambda row:(row["weekday"],row["startTime"],row["period"]))
    by_day={day:[row for row in courses if row["weekday"]==day] for day in range(1,8)}
    tasks_table=tables["PlanTask"]
    all_tasks=[dict(row) for row in session.execute(select(tasks_table).where(tasks_table.c.userId==uid).order_by(tasks_table.c.weekNumber,tasks_table.c.dayNumber,tasks_table.c.createdAt)).mappings()]
    plans=user_rows(session,"Plan",uid,["updatedAt"])
    plan_names={plan["id"]:plan["name"] for plan in plans}
    pending=[task for task in all_tasks if task["status"] in ("pending","in_progress")][:12]
    midnight=moment.replace(hour=0,minute=0,second=0,microsecond=0)-timedelta(hours=8)
    next_midnight=midnight+timedelta(days=1);yesterday_midnight=midnight-timedelta(days=1)
    records=user_rows(session,"StudyRecord",uid)

    def finished_between(start,end):
        return sum(1 for task in all_tasks if task["status"]=="done" and task["completedAt"] and start<=task["completedAt"]<end)

    def focus_between(start,end):
        return round(sum((record["totalMinutes"] or 0) for record in records if (record.get("checkinId") or "").startswith("focus-") and start<=record["date"]<end))

    def courses_text(day):
        rows=by_day[day]
        return "；".join(course_label(row) for row in rows) if rows else "无课程记录"

    lines=[
        f"当前时间（北京时间）：{moment.strftime('%Y-%m-%d %H:%M')}，周{WEEKDAY_NAMES[today_no-1]}，{day_part(moment.hour)}。",
        f"今天（{moment.strftime('%Y-%m-%d')} 周{WEEKDAY_NAMES[today_no-1]}）课程：{courses_text(today_no)}",
        f"明天（{tomorrow.strftime('%Y-%m-%d')} 周{WEEKDAY_NAMES[tomorrow.isoweekday()-1]}）课程：{courses_text(tomorrow.isoweekday())}",
        "日期使用规则：需要具体日期时只能使用上面给出的今天/明天；其他任务用“第N周 周X”或“明天/后天”表示，不要自行推算具体日历日期；不要安排今天之前的时间。",
    ]
    if include_week:
        weekly="；".join(f"周{WEEKDAY_NAMES[day-1]} "+"、".join(course_label(row) for row in by_day[day]) for day in range(1,8) if by_day[day])
        lines.append("每周固定课程："+(weekly or "暂无课表记录"))
    if pending:
        items=[]
        for task in pending:
            plan_name=plan_names.get(task["planId"],"计划")
            week=f"（第{task['weekNumber']}周）" if task.get("weekNumber") else ""
            items.append(f"{plan_name}·{task['title']}{week}")
        lines.append(f"未完成任务（{len(pending)} 项，按计划顺序）："+"；".join(items))
    else:
        lines.append("未完成任务：暂无")
    if plans:
        summaries=[]
        for plan in plans[:6]:
            tasks=[task for task in all_tasks if task["planId"]==plan["id"]]
            done=sum(task["status"]=="done" for task in tasks)
            if tasks:
                progress=round(done/len(tasks)*100)
                summaries.append(f"{plan['name']}（{progress}%，{done}/{len(tasks)}）")
            else:
                summaries.append(f"{plan['name']}（尚未拆解任务）")
        lines.append("计划："+"；".join(summaries))
    else:
        lines.append("计划：暂无")
    todos_list=user_rows(session,"Todo",uid,["createdAt"])
    pending_todos=[t["title"] for t in todos_list if not t.get("completed")][:10]
    done_todos=[t["title"] for t in todos_list if t.get("completed")][:5]
    todo_summary="；".join(pending_todos) if pending_todos else "暂无未完成待办"
    if done_todos:
        todo_summary+="（已完成："+"、".join(done_todos)+"）"
    lines.append("今日待办："+todo_summary)
    lines.append(f"今天已完成 {finished_between(midnight,next_midnight)} 项，专注 {focus_between(midnight,next_midnight)} 分钟；昨天完成 {finished_between(yesterday_midnight,midnight)} 项，专注 {focus_between(yesterday_midnight,midnight)} 分钟。")
    if include_week:
        recent_docs=user_rows(session,"Document",uid,["updatedAt"])[:5]
        if recent_docs:
            lines.append("已导入文档："+"、".join(f"《{d['title']}》" for d in recent_docs if d.get("title")))
        dec_tbl=tables["AgentDecision"]
        recent_decs=[dict(r) for r in session.execute(select(dec_tbl).where(dec_tbl.c.userId==uid,dec_tbl.c.status=="executed").order_by(dec_tbl.c.createdAt.desc()).limit(3)).mappings()]
        if recent_decs:
            dec_notes=[f"{(d['createdAt']+timedelta(hours=8)).strftime('%H:%M')} {d['reason']}" for d in recent_decs if d.get("createdAt") and d.get("reason")]
            if dec_notes:
                lines.append("最近智能体已执行操作："+"；".join(dec_notes))
    return "\n".join(lines)


def ai_system_prompt(kind,snapshot,document="",enable_agent=False,fallback_agent=False,attached_doc=None):
    action_rule=(
        agent_tools.build_agent_prompt_extension(fallback_mode=fallback_agent)
        if enable_agent
        else "不要声称已经修改文件、保存计划或写入数据库；你只能给出建议和可复制的 Markdown。"
    )
    common=(
        "你是个人学习空间里的学习助手。用中文回答，内容具体、简洁、可执行。"
        "【时间基准硬约束】当前真实北京时间以系统最新注入的「当前时间（北京时间）」与本轮实时时间校准为准；"
        "历史对话可能发生在更早时段甚至几天前，历史消息中出现过的任何具体时间点、上午/下午/晚上判断或“下一节课”都已过时，"
        "严禁沿用或顺延推算历史消息里的时间。回答“现在几点”或安排接下来的任务时，必须严格使用当前最新北京时间。"
        "先读取下面的当前时间、今天和明天课程、今日待办、未完成任务、计划与专注记录，再回答。"
        "如果现在是 18:00 之后，今天白天和课程已经结束：不要再安排今天的课，优先安排今晚能收尾的小任务，并把重点放到明天。"
        "用户问“明天”“周四”或“接下来”时，必须使用下面给出的明天日期、星期和课程；没有记录就明确说没有课程记录，不要回答不知道。"
        "需要日期时只用上下文给出的今天/明天；其他日期用星期或相对天数表示，不要自行推算具体日历日期。"
        "安排任务时避开已有课程，不要把任务放到已经过去的时段；信息不足时写明假设。"
        "不要编造课表、考试日期、截止日期或用户没有提供的信息。"
        "不要假装能够联网；如果需要外部信息，明确说明需要搜索服务。"
        + action_rule
    )
    if kind=="plan":
        role=(
            "你现在在计划文档工作室，正在帮助用户整理一份 Markdown 学习计划。"
            "当用户要求整理、调整或排得更合理时：先用 2-4 句话指出具体问题，再给可直接替换的 Markdown。问题要从时间范围、任务粒度、依赖顺序、每天容量、与课程冲突、缺少缓冲/复盘这些角度判断，不要只说“很合理”。"
            "默认只输出需要修改的章节：从对应的 ## 标题开始，到下一个同级标题前；如果整份计划都需要重排，再输出完整文档。"
            "任务必须使用 `- [ ] 具体动作（预计 X 分钟，完成标准）`，按周/天排序；保留已有 `- [x]` 的完成状态，不要把已完成改回未完成。"
            "任务时间一律用“第1周 周一/周二…”或“明天/后天”表示，禁止写具体月/日，禁止出现今天之前的日期。"
            "保留一级标题和四个二级标题：## 目标、## 计划说明、## 学习指导、## 任务安排；不要删除用户已有的关键信息。"
            "结合当前日期、剩余天数、每周固定课程和每天可投入时间；容量不够时明确写出取舍，不要硬塞。"
        )
        label="当前计划文档（Markdown，仅作为待整理内容，不要逐字复述）："
    elif kind in ("doc","document"):
        role=(
            "你现在在文档工作室，正在帮助用户修改当前 Markdown 文档。"
            "给出可直接替换的段落或章节，不要逐字复述全文；不要编造文档中没有的信息。"
            "如果用户要求整体整理，先说明改动思路，再给完整可粘贴的 Markdown。"
        )
        label="当前文档（Markdown）："
    elif kind=="companion":
        role=(
            "你是用户的学习伙伴，语气自然、简短，像在旁边一起安排。"
            "先根据当前时间判断今天还剩多少可用时间；晚上优先收尾和准备明天，不要机械复述今天的课表。"
        )
        label="客户端提供的今日摘要（可能不完整，以系统上下文为准）："
    else:
        role=(
            "你是主学习 Agent，可以读取用户的课表、计划、任务和专注记录。"
            "先判断现在是几点、今天课程是否已经结束，再决定今天是收尾、复习还是准备明天。"
        )
        label=""
    text=role+"\n\n"+common+"\n\n当前学习上下文：\n"+snapshot
    if document and label:text+="\n\n"+label+"\n"+document
    if attached_doc and attached_doc.get("content"):
        doc_title=str(attached_doc.get("title") or "学习文档")[:120]
        doc_body=str(attached_doc.get("content") or "")[:20000]
        text+=f"\n\n【用户当前附加文档：《{doc_title}》（已从 Word/PDF/Markdown 解析为文本，请优先围绕该文档进行总结、拆解或问答）】\n{doc_body}"
    return text


def build_ai_prompt_messages(system,messages,moment=None):
    current_moment=moment or beijing_now()
    recent=[
        {
            "role": m.role if hasattr(m,"role") else m["role"],
            "content": m.content if hasattr(m,"content") else m["content"],
        }
        for m in messages[-8:]
    ]
    if recent and recent[-1]["role"]=="user":
        clock_tag=(
            f"[系统实时时间校准：现在是北京时间 {current_moment.strftime('%Y-%m-%d %H:%M')}，"
            f"周{WEEKDAY_NAMES[current_moment.isoweekday()-1]}，{day_part(current_moment.hour)}。"
            "历史消息可能来自更早时段或几天前，其内容里的旧时间已过时，请严格以本实时时间为准回答]\n"
        )
        recent[-1]["content"]=clock_tag+recent[-1]["content"]
    return [{"role":"system","content":system}]+recent


def plan_hash(plan):
    text="\n\n".join(str(plan.get(k)) for k in ("document","goal","description") if plan.get(k))
    return hashlib.sha256(text.encode()).hexdigest()


def task_section_lines(document):
    lines=[];active=False;section_level=0;has_section=False
    for line in (document or "").splitlines():
        heading=re.match(r"^(#{1,6})\s+(.*?)\s*$",line.strip())
        if heading:
            level=len(heading.group(1));title=heading.group(2)
            if re.fullmatch(r"任务安排|任务清单",title):
                active=True;section_level=level;has_section=True
            elif active and level<=section_level:
                active=False;section_level=0
            continue
        if active:lines.append(line)
    return has_section,lines


WEEKDAY_CN_MAP={"一":1,"二":2,"三":3,"四":4,"五":5,"六":6,"日":7,"天":7}


def parse_task_schedule_order(title):
    text=str(title or "")
    week_match=re.search(r"第\s*(\d{1,2})\s*周",text) or re.search(r"\bweek\s*(\d{1,2})\b",text,re.I)
    day_cn_match=re.search(r"(?:周|星期)\s*([一二三四五六日天])",text)
    day_num_match=re.search(r"第\s*(\d{1,2})\s*天",text) or re.search(r"\bday\s*(\d{1,2})\b",text,re.I)
    week_num=max(1,int(week_match.group(1))) if week_match else 1
    if day_cn_match:day_num=WEEKDAY_CN_MAP.get(day_cn_match.group(1),1)
    elif day_num_match:day_num=max(1,int(day_num_match.group(1)))
    else:day_num=1
    return week_num,day_num


def sync_tasks(session,plan):
    uid=plan["userId"];t=tables["PlanTask"]
    existing=[dict(r) for r in session.execute(select(t).where(t.c.planId==plan["id"],t.c.userId==uid).order_by(t.c.createdAt,t.c.id)).mappings()]
    norm=lambda s:re.sub(r"\s+"," ",s.strip().lower())
    wanted={}
    has_section,lines=task_section_lines(plan.get("document"))
    for line in lines:
        match=re.match(r"^\s*[-*+]\s+\[([ xX])\]\s+(.+?)\s*$",line)
        if not match:continue
        title=match[2].strip();wanted[norm(title)]={"title":title,"done":match[1].lower()=="x"}
    groups={}
    for row in existing:groups.setdefault(norm(row["title"]),[]).append(row)
    keep=set();created=updated=deleted=0
    for key,item in wanted.items():
        group=groups.get(key)
        week_num,day_num=parse_task_schedule_order(item["title"])
        if not group:
            create(session,"PlanTask",{"userId":uid,"planId":plan["id"],"title":item["title"],"weekNumber":week_num,"dayNumber":day_num,"status":"done" if item["done"] else "pending","completedAt":now() if item["done"] else None});created+=1
            continue
        old=group[0];keep.add(old["id"]);patch={};status="done" if item["done"] else "pending"
        if old["status"]!=status:patch.update(status=status,completedAt=now() if item["done"] else None)
        if old["title"]!=item["title"]:patch["title"]=item["title"]
        if old.get("weekNumber")!=week_num:patch["weekNumber"]=week_num
        if old.get("dayNumber")!=day_num:patch["dayNumber"]=day_num
        if patch:change(session,"PlanTask",old["id"],patch);updated+=1
    if has_section:
        remove=[row["id"] for row in existing if row["id"] not in keep]
        if remove:
            session.execute(delete(t).where(t.c.id.in_(remove),t.c.planId==plan["id"],t.c.userId==uid));deleted=len(remove)
    change(session,"Plan",plan["id"],{"tasksSourceHash":plan_hash(plan)})
    return {"created":created,"updated":updated,"deleted":deleted}


@app.get("/api/plans")
def plans(auth=Depends(current),session=Depends(db)):
    uid=auth["user"]["id"]
    def load():
        items=user_rows(session,"Plan",uid,["createdAt"]);tasks=user_rows(session,"PlanTask",uid)
        for p in items:
            pt=[x for x in tasks if x["planId"]==p["id"]];done=sum(x["status"]=="done" for x in pt)
            p.update(tasks=pt,totalTasks=len(pt),completedTasks=done,pendingTasks=len(pt)-done,progress=round(done/len(pt)*100) if pt else 0)
        return wire({"plans":items})
    return cache.read(uid,"plans",load)


@app.post("/api/plans",status_code=201)
def add_plan(data:dict,auth=Depends(current),session=Depends(db)):
    uid=auth["user"]["id"];name=str(data.get("name") or "未命名计划").strip()[:120]
    values={"userId":uid,"name":name,"goal":str(data.get("goal") or "")[:500] or None,"description":str(data.get("description") or "")[:2000] or None}
    values["document"]=data.get("document") or f"# {name}\n\n## 目标\n{values['goal'] or '填写学习目标'}\n\n## 计划说明\n\n## 学习指导\n\n## 任务安排\n"
    if data.get("startDate"):
        try:values["startDate"]=datetime.fromisoformat(data["startDate"].replace("Z","+00:00")).replace(tzinfo=None)
        except ValueError:raise HTTPException(400,"开始日期不正确")
    plan=create(session,"Plan",values);sync_tasks(session,plan);plan=dict(record(session,"Plan",id=plan["id"],userId=uid));session.commit();cache.invalidate(uid)
    return wire({"plan":plan})


class PlanGenerateInput(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    goal: str = Field(min_length=1, max_length=2000)
    weeks: int | None = Field(default=None, ge=1, le=52)
    hoursPerDay: float | None = Field(default=None, ge=0.5, le=16)
    courses: str | None = Field(default=None, max_length=1000)
    notes: str | None = Field(default=None, max_length=2000)


@app.post("/api/plans/ai")
def generate_plan(data: PlanGenerateInput,auth=Depends(current),session=Depends(db)):
    uid=auth["user"]["id"]
    moment=beijing_now();weeks=data.weeks or 4;start=(moment+timedelta(days=1)).date() if moment.hour>=18 else moment.date();end=start+timedelta(days=weeks*7-1);hours=data.hoursPerDay or 1.5
    snapshot=study_snapshot(session,uid,include_week=True)
    prompt = (
        "你是一个学习计划设计助手。请根据用户信息、当前时间和学习上下文，生成一份中文 Markdown 学习计划，"
        "不要输出代码围栏，不要输出与计划无关的解释。\n\n"
        "必须包含这些二级标题：## 目标、## 计划说明、## 学习指导、## 任务安排。\n"
        f"当前时间：{moment.strftime('%Y-%m-%d %H:%M')}，周{WEEKDAY_NAMES[moment.isoweekday()-1]}，{day_part(moment.hour)}。\n"
        f"计划开始：{start.strftime('%Y-%m-%d')}；周期：{weeks} 周；预计结束：{end.strftime('%Y-%m-%d')}；每天可投入：{hours} 小时。\n"
        f"计划名称：{data.name.strip()}\n"
        f"学习目标：{data.goal.strip()}\n"
        f"课程/教材：{data.courses or '未提供'}\n"
        f"补充说明：{data.notes or '无'}\n\n"
        "安排要求：\n"
        "- ## 任务安排 使用 Markdown 任务列表，格式为 `- [ ] 具体动作（预计 X 分钟，完成标准）`，至少 5 项；\n"
        "- 任务时间用“第N周 周X”或“第N天”表示，不要自行写具体月/日；如果当前时间在 18:00 之后，计划从明天开始，今天只保留可选的 20 分钟收尾任务；\n"
        "- 按周分阶段，每周留出至少一次缓冲/复盘，不要把每天排满；\n"
        "- 避开学习上下文中的固定课程时间，晚上不要把任务排到白天课程时段；\n"
        "- 如果周期或每天投入不足以完成目标，在 ## 计划说明 中明确写出取舍，不要硬塞；\n"
        "- 未指定周期或每日投入时，按 4 周、每天 1.5 小时做保守假设，并在 ## 计划说明 中写明；\n"
        "- 不要编造用户没有提供的考试日期、成绩或课程要求。\n\n"
        f"当前学习上下文：\n{snapshot}"
    )
    content = ai_complete([
        {"role": "system", "content": "你只负责生成结构清晰、可执行的中文学习计划，并认真考虑用户当前时间、课表和任务负担。"},
        {"role": "user", "content": prompt},
    ], temperature=0.4, max_tokens=3000)
    content = re.sub(r"^```(?:markdown|md)?\s*", "", content.strip(), flags=re.I)
    content = re.sub(r"\s*```$", "", content).strip()
    if not re.match(r"^#\s+", content):
        content = f"# {data.name.strip()}\n\n{content}"
    if not re.search(r"^#{1,6}\s*(任务安排|任务清单)\s*$", content, re.M):
        raise HTTPException(502, "AI 返回的计划缺少任务安排，请重试")
    values = {
        "userId": uid,
        "name": data.name.strip()[:120],
        "goal": data.goal.strip()[:500],
        "description": (data.notes or "").strip()[:2000] or None,
        "document": content[:500000],
    }
    plan = create(session, "Plan", values)
    sync_tasks(session, plan)
    plan = dict(record(session, "Plan", id=plan["id"], userId=uid))
    session.commit()
    cache.invalidate(uid)
    return wire({"plan": plan})


@app.get("/api/plans/{key}")
def get_plan(key:str,auth=Depends(current),session=Depends(db)):
    return wire(owned(session,"Plan",key,auth["user"]["id"]))


@app.patch("/api/plans/{key}")
def update_plan(key:str,data:dict,auth=Depends(current),session=Depends(db)):
    uid=auth["user"]["id"];plan=owned(session,"Plan",key,uid)
    values={k:v for k,v in data.items() if k in ("name","goal","description","document","status","startDate")}
    if values.get("status") and values["status"] not in ("active","paused","completed","archived"):raise HTTPException(400,"计划状态不正确")
    for k in ("name","goal","description","document"):
        if k in values and values[k] is not None and not isinstance(values[k],str):raise HTTPException(400,"计划内容格式不正确")
    if len(values.get("document") or "")>500000:raise HTTPException(413,"文档内容过大")
    if values.get("startDate"):
        try:values["startDate"]=datetime.fromisoformat(values["startDate"].replace("Z","+00:00")).replace(tzinfo=None)
        except ValueError:raise HTTPException(400,"开始日期不正确")
    base=data.get("baseUpdatedAt")
    result=change(session,"Plan",key,values) if base is None else guarded_change(session,"Plan",key,uid,values,base,plan)
    if "document" in values:
        sync_tasks(session,result);result=dict(record(session,"Plan",id=key,userId=uid))
    session.commit();cache.invalidate(uid)
    return wire(result)


@app.delete("/api/plans/{key}")
def remove_plan(key:str,auth=Depends(current),session=Depends(db)):
    uid=auth["user"]["id"];owned(session,"Plan",key,uid)
    session.execute(delete(tables["PlanTask"]).where(tables["PlanTask"].c.planId==key,tables["PlanTask"].c.userId==uid))
    session.execute(update(tables["Checkin"]).where(tables["Checkin"].c.planId==key,tables["Checkin"].c.userId==uid).values(planId=None))
    session.execute(delete(tables["Plan"]).where(tables["Plan"].c.id==key));session.commit();cache.invalidate(uid)
    return {"success":True}


@app.get("/api/plans/{key}/tasks")
def tasks(key:str,auth=Depends(current),session=Depends(db)):
    uid=auth["user"]["id"];plan=owned(session,"Plan",key,uid);t=tables["PlanTask"]
    result=[dict(r) for r in session.execute(select(t).where(t.c.planId==key,t.c.userId==uid).order_by(t.c.weekNumber,t.c.dayNumber,t.c.createdAt,t.c.id)).mappings()]
    return wire({"tasks":result,"stale":bool(plan.get("tasksSourceHash") and plan["tasksSourceHash"]!=plan_hash(plan))})


@app.post("/api/plans/{key}/tasks")
def synchronize_tasks(key:str,auth=Depends(current),session=Depends(db)):
    uid=auth["user"]["id"];plan=owned(session,"Plan",key,uid);result=sync_tasks(session,plan)
    session.commit();cache.invalidate(uid);return result


@app.patch("/api/plans/{key}/tasks")
def update_task(key:str,data:dict,auth=Depends(current),session=Depends(db)):
    uid=auth["user"]["id"];plan=owned(session,"Plan",key,uid);task=owned(session,"PlanTask",str(data.get("taskId","")),uid)
    if task["planId"]!=key:raise HTTPException(404,"任务不存在")
    values={k:v for k,v in data.items() if k in ("status","title","dayNumber")}
    if "status" in values:
        if values["status"] not in ("pending","in_progress","done","skipped"):raise HTTPException(400,"任务状态不正确")
        values["completedAt"]=now() if values["status"]=="done" else None
    if "title" in values and (not isinstance(values["title"],str) or not values["title"].strip() or "\n" in values["title"] or "\r" in values["title"]):raise HTTPException(400,"任务标题格式不正确")
    result=change(session,"PlanTask",task["id"],values)
    # The task drawer and Markdown editor share one checklist. Persist both directions.
    active=False;section_level=0;lines=[];normalize=lambda text:re.sub(r"\s+"," ",text.strip().lower())
    for line in (plan.get("document") or "").splitlines(keepends=True):
        heading=re.match(r"^(#{1,6})\s+(.*?)\s*$",line.strip())
        if heading:
            level=len(heading.group(1));title=heading.group(2)
            if re.fullmatch(r"任务安排|任务清单",title):active=True;section_level=level
            elif active and level<=section_level:active=False;section_level=0
        else:
            match=re.match(r"^(\s*[-*+]\s+\[)[ xX](\]\s+)(.*?)(\r?\n|$)",line)
            if active and match and normalize(match[3])==normalize(task["title"]):
                line=match[1]+("x" if result["status"]=="done" else " ")+match[2]+result["title"]+match[4]
        lines.append(line)
    document="".join(lines)
    if document!=(plan.get("document") or ""):
        plan=change(session,"Plan",key,{"document":document})
        change(session,"Plan",key,{"tasksSourceHash":plan_hash(plan)})
    session.commit();cache.invalidate(uid);return wire(result)


@app.get("/api/todos")
def todos(auth=Depends(current),session=Depends(db)):
    items=user_rows(session,"Todo",auth["user"]["id"],["createdAt"]);items.sort(key=lambda r:r["completed"])
    return wire({"todos":items})


class TodoInput(BaseModel):
    title:str=Field(min_length=1,max_length=500)
    completed:bool=False


@app.post("/api/todos",status_code=201)
def add_todo(data:TodoInput,auth=Depends(current),session=Depends(db)):
    row=create(session,"Todo",{**data.model_dump(),"userId":auth["user"]["id"]});session.commit();return wire({"todo":row})


@app.patch("/api/todos/{key}")
def update_todo(key:str,data:dict,auth=Depends(current),session=Depends(db)):
    owned(session,"Todo",key,auth["user"]["id"]);values={k:v for k,v in data.items() if k in ("title","completed")}
    if "completed" in values and not isinstance(values["completed"],bool):raise HTTPException(400,"完成状态不正确")
    row=change(session,"Todo",key,values);session.commit();return wire({"todo":row})


@app.delete("/api/todos/{key}")
def remove_todo(key:str,auth=Depends(current),session=Depends(db)):
    owned(session,"Todo",key,auth["user"]["id"]);session.execute(delete(tables["Todo"]).where(tables["Todo"].c.id==key));session.commit();return {"success":True}


@app.get("/api/documents")
def documents(auth=Depends(current),session=Depends(db)):
    return wire({"documents":[{k:r[k] for k in ("id","title","createdAt","updatedAt")} for r in user_rows(session,"Document",auth["user"]["id"],["updatedAt"])][:100]})


@app.post("/api/documents",status_code=201)
async def add_document(request:Request,auth=Depends(current),session=Depends(db)):
    uid=auth["user"]["id"]
    meta=None
    if "multipart/form-data" in request.headers.get("content-type",""):
        form=await request.form();file=form.get("file")
        if not file:raise HTTPException(400,"请选择文件")
        raw=await file.read(document_parser.MAX_UPLOAD_BYTES+1)
        if len(raw)>document_parser.MAX_UPLOAD_BYTES:raise HTTPException(413,"文件超过 10MB 限制")
        filename=str(form.get("filename") or file.filename or "")
        try:
            parsed=document_parser.parse_uploaded_document(raw,filename)
        except ValueError as err:
            raise HTTPException(400,str(err))
        title=str(form.get("title") or parsed["title"] or "未命名文档").strip()[:120]
        content=parsed["content"]
        meta={k:parsed[k] for k in ("sourceType","charCount","pageCount","truncated")}
    else:
        body=await request.json();title=str(body.get("title") or "未命名文档");content=str(body.get("content") or "")
    if len(content)>document_parser.MAX_DOCUMENT_CHARS:raise HTTPException(413,"文档过大")
    row=create(session,"Document",{"userId":uid,"title":title[:120],"content":content});session.commit();cache.invalidate(uid)
    payload={"document":row}
    if meta is not None:payload["meta"]=meta
    return wire(payload)


@app.get("/api/documents/{key}")
def get_document(key:str,auth=Depends(current),session=Depends(db)):
    uid=auth["user"]["id"];doc=owned(session,"Document",key,uid)
    t=tables["DocumentChunk"];indexed=session.execute(select(t.c.id).where(t.c.userId==uid,t.c.sourceName.in_([doc["title"]+".md",doc["title"]+".markdown"]))).first()
    return wire({"document":doc,"readOnly":bool(indexed)})


@app.patch("/api/documents/{key}")
def update_document(key:str,data:dict,auth=Depends(current),session=Depends(db)):
    uid=auth["user"]["id"];doc=owned(session,"Document",key,uid)
    values={k:v for k,v in data.items() if k in ("title","content")}
    if any(not isinstance(v,str) for v in values.values()):raise HTTPException(400,"文档格式不正确")
    if len(values.get("content", ""))>500000:raise HTTPException(413,"文档过大")
    if "title" in values:values["title"]=values["title"][:120]
    base=data.get("baseUpdatedAt")
    doc=change(session,"Document",key,values) if base is None else guarded_change(session,"Document",key,uid,values,base,doc)
    session.commit();return wire({"document":doc})


@app.delete("/api/documents/{key}")
def remove_document(key:str,auth=Depends(current),session=Depends(db)):
    owned(session,"Document",key,auth["user"]["id"]);session.execute(delete(tables["Document"]).where(tables["Document"].c.id==key));session.commit();return {"success":True}


@app.post("/api/focus/sessions")
def focus_record(data:dict,auth=Depends(current),session=Depends(db)):
    uid=auth["user"]["id"];duration=data.get("durationMinutes");key=data.get("sessionId","")
    if isinstance(duration,bool) or not isinstance(duration,int) or duration<5 or duration>240 or not isinstance(key,str) or not key.startswith("focus-") or len(key)>100:raise HTTPException(400,"专注时长需为 5-240 分钟的整数")
    # Per-user row lock + DB unique constraint (userId, checkinId) guarantee strict idempotency under concurrency.
    u=tables["User"];session.execute(select(u.c.id).where(u.c.id==uid).with_for_update())
    old=record(session,"StudyRecord",userId=uid,checkinId=key)
    if old:return {"ok":True,"duplicate":True,"recordId":old["id"],"durationMinutes":duration}
    try:
        row=create(session,"StudyRecord",{"userId":uid,"date":now(),"totalMinutes":duration,"checkinId":key})
        session.commit()
    except IntegrityError:
        session.rollback()
        old=record(session,"StudyRecord",userId=uid,checkinId=key)
        if old:return {"ok":True,"duplicate":True,"recordId":old["id"],"durationMinutes":duration}
        raise HTTPException(409,"专注记录并发写入冲突，请重试")
    cache.invalidate(uid)
    return {"ok":True,"recordId":row["id"],"durationMinutes":duration,"sessionId":key}


@app.get("/api/stats")
def stats(auth=Depends(current),session=Depends(db)):
    uid=auth["user"]["id"]
    return {"stats":{"courses":len(user_rows(session,"CourseSchedule",uid)),"plans":len(user_rows(session,"Plan",uid)),"doneTasks":sum(t["status"]=="done" for t in user_rows(session,"PlanTask",uid)),"documents":len(user_rows(session,"Document",uid))}}


@app.get("/api/views/statistics")
def statistics_view(auth=Depends(current),session=Depends(db)):
    uid=auth["user"]["id"]
    return wire({"user":auth["user"],"plans":plans(auth,session)["plans"],"focusRecords":user_rows(session,"StudyRecord",uid,["date"]),"checkins":user_rows(session,"Checkin",uid)})


@app.get("/api/companion/context")
def companion_context(auth=Depends(current),session=Depends(db)):
    uid=auth["user"]["id"]
    local_now=now()+timedelta(hours=8)
    local_midnight=local_now.replace(hour=0,minute=0,second=0,microsecond=0)
    today_start=local_midnight-timedelta(hours=8)
    yesterday_start=today_start-timedelta(days=1)
    tomorrow_start=today_start+timedelta(days=1)
    weekday=local_now.isoweekday()
    courses=[r for r in user_rows(session,"CourseSchedule",uid) if r["weekday"]==weekday]
    courses.sort(key=lambda r:(r["startTime"],r["period"]))
    all_tasks=user_rows(session,"PlanTask",uid)
    pending=[task for task in all_tasks if task["status"]!="done"]
    done_today=[task for task in all_tasks if task["status"]=="done" and task["completedAt"] and today_start<=task["completedAt"]<tomorrow_start]
    done_yesterday=[task for task in all_tasks if task["status"]=="done" and task["completedAt"] and yesterday_start<=task["completedAt"]<today_start]
    focus=user_rows(session,"StudyRecord",uid)
    focus_today=sum(r["totalMinutes"] for r in focus if r["checkinId"] and r["checkinId"].startswith("focus-") and today_start<=r["date"]<tomorrow_start)
    focus_yesterday=sum(r["totalMinutes"] for r in focus if r["checkinId"] and r["checkinId"].startswith("focus-") and yesterday_start<=r["date"]<today_start)
    plan_rows=user_rows(session,"Plan",uid)
    todos_list=user_rows(session,"Todo",uid)
    todo_pending_count=sum(not t.get("completed") for t in todos_list)
    plan_summaries=[]
    for plan in plan_rows:
        tasks=[task for task in all_tasks if task["planId"]==plan["id"]]
        done=sum(task["status"]=="done" for task in tasks)
        plan_summaries.append({"id":plan["id"],"name":plan["name"],"progress":round(done/len(tasks)*100) if tasks else 0,"totalTasks":len(tasks),"completedTasks":done})
    return wire({
        "user": {"name": auth["user"].get("name"), "image": auth["user"].get("image")},
        "date": local_now.strftime("%Y-%m-%d"),
        "weekday": ["一","二","三","四","五","六","日"][weekday-1],
        "today": {
            "courses": courses,
            "pendingTasks": pending[:8],
            "pendingCount": len(pending),
            "todoPendingCount": todo_pending_count,
            "completedCount": len(done_today),
            "focusMinutes": round(focus_today),
        },
        "yesterday": {"completedCount": len(done_yesterday), "focusMinutes": round(focus_yesterday)},
        "plans": plan_summaries,
        "documentCount": len(user_rows(session,"Document",uid)),
        "suggestions": ["今天先做什么", "帮我安排今晚", "新建一个复习计划", "设一个2小时专注计时"],
    })


@app.get("/api/conversations")
def conversations(auth=Depends(current),session=Depends(db)):
    items=user_rows(session,"Conversation",auth["user"]["id"],["updatedAt"]);t=tables["ConversationMessage"]
    for item in items:
        item["messages"]=[dict(r) for r in session.execute(select(t).where(t.c.conversationId==item["id"]).order_by(t.c.createdAt).limit(1)).mappings()]
    return wire({"conversations":items})


@app.post("/api/conversations")
def add_conversation(data:dict,auth=Depends(current),session=Depends(db)):
    item=create(session,"Conversation",{"userId":auth["user"]["id"],"title":str(data.get("title") or "新对话")[:100]});session.commit();return wire({"conversation":item})


@app.delete("/api/conversations")
def remove_conversation(id:str,auth=Depends(current),session=Depends(db)):
    owned(session,"Conversation",id,auth["user"]["id"])
    session.execute(delete(tables["ConversationMessage"]).where(tables["ConversationMessage"].c.conversationId==id))
    session.execute(delete(tables["Conversation"]).where(tables["Conversation"].c.id==id));session.commit();return {"success":True}


@app.get("/api/conversations/{key}")
def conversation_messages(key:str,auth=Depends(current),session=Depends(db)):
    owned(session,"Conversation",key,auth["user"]["id"]);t=tables["ConversationMessage"]
    return wire({"messages":[dict(r) for r in session.execute(select(t).where(t.c.conversationId==key).order_by(t.c.createdAt)).mappings()]})


@app.patch("/api/conversations/{key}/title")
def conversation_title(key:str,data:dict,auth=Depends(current),session=Depends(db)):
    owned(session,"Conversation",key,auth["user"]["id"]);title=str(data.get("title") or "新对话")[:100]
    row=change(session,"Conversation",key,{"title":title});session.commit();return wire({"conversation":row,"title":title})


@app.get("/api/notifications")
def notifications(limit:int=20,offset:int=0,unreadOnly:bool=False,type:str|None=None,auth=Depends(current),session=Depends(db)):
    all_items=user_rows(session,"Notification",auth["user"]["id"],["createdAt"])
    items=[r for r in all_items if (not unreadOnly or not r["read"]) and (not type or r["type"]==type)]
    offset=max(0,offset);limit=max(1,min(limit,100))
    return wire({"notifications":items[offset:offset+limit],"total":len(items),"unreadCount":sum(not r["read"] for r in all_items),"hasMore":offset+limit<len(items)})


@app.post("/api/notifications")
def read_notifications(data:dict,auth=Depends(current),session=Depends(db)):
    if data.get("action")!="markAllRead":raise HTTPException(400,"不支持此操作")
    t=tables["Notification"];result=session.execute(update(t).where(t.c.userId==auth["user"]["id"],t.c.read==False).values(read=True));session.commit();return {"success":True,"markedRead":result.rowcount}


@app.patch("/api/notifications/{key}")
def read_notification(key:str,data:dict,auth=Depends(current),session=Depends(db)):
    owned(session,"Notification",key,auth["user"]["id"]);item=change(session,"Notification",key,{"read":bool(data.get("read",True))});session.commit();return wire({"success":True,"notification":item})


@app.delete("/api/notifications/{key}")
def remove_notification(key:str,auth=Depends(current),session=Depends(db)):
    owned(session,"Notification",key,auth["user"]["id"]);session.execute(delete(tables["Notification"]).where(tables["Notification"].c.id==key));session.commit();return {"success":True}


@app.get("/api/usage")
def usage(auth=Depends(current),session=Depends(db)):
    midnight=(now()+timedelta(hours=8)).replace(hour=0,minute=0,second=0,microsecond=0)-timedelta(hours=8)
    used=sum(r["totalTokens"] for r in user_rows(session,"TokenUsage",auth["user"]["id"]) if r["createdAt"]>=midnight)
    limit=max(0,int(os.getenv("AI_TOKEN_LIMIT","200000")))
    return {"used":used,"limit":limit,"remaining":max(0,limit-used) if limit else 9007199254740991,"unlimited":limit==0}


@app.get("/api/knowledge/documents")
def knowledge_list(auth=Depends(current),session=Depends(db)):
    groups={}
    for r in user_rows(session,"DocumentChunk",auth["user"]["id"],["createdAt"]):
        key=(r["sourceName"],r["sourceType"])
        if key not in groups:groups[key]={"sourceName":r["sourceName"],"sourceType":r["sourceType"],"chunkCount":0,"totalChars":0,"createdAt":r["createdAt"]}
        groups[key]["chunkCount"]+=1;groups[key]["totalChars"]+=len(r["content"])
    return wire({"documents":list(groups.values())})


@app.get("/api/knowledge/documents/{source_name:path}")
def knowledge_document(source_name:str,auth=Depends(current),session=Depends(db)):
    uid=auth["user"]["id"];t=tables["DocumentChunk"]
    chunks=[dict(r) for r in session.execute(select(t).where(t.c.userId==uid,t.c.sourceName==source_name).order_by(t.c.chunkIndex,t.c.createdAt)).mappings()]
    if not chunks:raise HTTPException(404,"文档不存在")
    original=record(session,"KnowledgeDoc",userId=uid,sourceName=source_name)
    return wire({"document":{"sourceName":source_name,"sourceType":chunks[0]["sourceType"],"content":original["content"] if original else "\n\n".join(r["content"] for r in chunks),"chunkCount":len(chunks),"createdAt":chunks[0]["createdAt"]}})


@app.delete("/api/knowledge/documents/{source_name:path}")
def remove_knowledge(source_name:str,auth=Depends(current),session=Depends(db)):
    uid=auth["user"]["id"]
    for model in ("DocumentChunk","KnowledgeDoc"):
        t=tables[model];session.execute(delete(t).where(t.c.userId==uid,t.c.sourceName==source_name))
    session.commit();return {"success":True}


@app.get("/api/agent/runs")
def agent_runs(auth=Depends(current),session=Depends(db)):
    runs=user_rows(session,"AgentRun",auth["user"]["id"],["createdAt"])
    for run in runs:run.update(latestStep=None,pendingApproval=None)
    return wire({"runs":runs})


@app.get("/api/agent/runs/{key}")
def agent_run(key:str,auth=Depends(current),session=Depends(db)):
    run=owned(session,"AgentRun",key,auth["user"]["id"])
    for prop,model in (("steps","AgentStep"),("approvals","AgentApproval"),("toolCalls","AgentToolCall")):
        t=tables[model];run[prop]=[dict(r) for r in session.execute(select(t).where(t.c.runId==key)).mappings()]
    return wire({"run":run})


@app.post("/api/agent/runs/{key}/cancel")
def cancel_run(key:str,auth=Depends(current),session=Depends(db)):
    owned(session,"AgentRun",key,auth["user"]["id"]);run=change(session,"AgentRun",key,{"status":"cancelled","completedAt":now()});session.commit();return wire({"run":run})


@app.get("/api/agent/decisions")
def decisions(limit:int=100,status:str|None=None,type:str|None=None,auth=Depends(current),session=Depends(db)):
    all_items=user_rows(session,"AgentDecision",auth["user"]["id"],["createdAt"])
    items=all_items
    if status:
        items=[x for x in items if x.get("status")==status]
    if type:
        items=[x for x in items if str(x.get("type") or "")==type or str(x.get("type") or "").startswith(type)]
    limit=max(1,min(limit,100))
    return wire({
        "decisions":items[:limit],
        "stats":{
            "total":len(all_items),
            "executed":sum(x.get("status")=="executed" for x in all_items),
            "rejected":sum(x.get("status")=="rejected" for x in all_items),
        },
    })


@app.patch("/api/agent/decisions/{key}")
def decision_feedback(key:str,data:dict,auth=Depends(current),session=Depends(db)):
    owned(session,"AgentDecision",key,auth["user"]["id"]);item=change(session,"AgentDecision",key,{"feedback":str(data.get("feedback") or "")[:2000]});session.commit();return wire({"decision":item})


class AiMessage(BaseModel):
    role: str
    content: str = Field(max_length=200000)


class AiChatInput(BaseModel):
    messages: list[AiMessage] = Field(default_factory=list, max_length=30)
    conversationId: str | None = None
    studioContext: dict | None = None


@app.post("/api/ai")
def ai_chat(data: AiChatInput,auth=Depends(current),session=Depends(db)):
    user_id = auth["user"]["id"]
    messages = [m for m in data.messages if m.role in ("user", "assistant") and m.content.strip()]
    if not messages or messages[-1].role != "user":
        raise HTTPException(400, "消息格式不正确")
    context = data.studioContext or {}
    kind = str(context.get("kind") or "").strip().lower()
    document = str(context.get("document") or "")[:20000]
    enable_agent = bool(context.get("enableAgent"))
    attached_doc = None
    doc_id = str(context.get("documentId") or "").strip()
    if doc_id:
        doc_row = owned(session, "Document", doc_id, user_id)
        attached_doc = {"title": doc_row.get("title"), "content": doc_row.get("content")}
    elif isinstance(context.get("attachedDoc"), dict) and context["attachedDoc"].get("content"):
        attached_doc = {
            "title": str(context["attachedDoc"].get("title") or "学习文档")[:120],
            "content": str(context["attachedDoc"].get("content") or "")[:20000],
        }
    snapshot = study_snapshot(session, user_id, include_week=True)
    system = ai_system_prompt(kind, snapshot, document, enable_agent=enable_agent, attached_doc=attached_doc)
    prompt_messages = build_ai_prompt_messages(system, messages)
    new_conversation = not data.conversationId
    if data.conversationId:
        conversation = owned(session, "Conversation", data.conversationId, user_id)
        conversation_id = conversation["id"]
    else:
        first = messages[0].content.strip().replace("\n", " ")
        conversation = create(session, "Conversation", {"userId": user_id, "title": first[:60] or "新对话"})
        conversation_id = conversation["id"]

    base, model, key = ai_settings()
    if enable_agent:
        agent_helpers = {
            "create": create,
            "change": change,
            "user_rows": user_rows,
            "record": record,
            "sync_tasks": sync_tasks,
            "plan_hash": plan_hash,
            "parse_task_order": parse_task_schedule_order,
            "now": now,
            "cache": cache,
        }
        headers_out = {"Authorization": "Bearer " + key, "Content-Type": "application/json"}
        client = httpx.Client(timeout=httpx.Timeout(120.0, connect=15.0))
        try:
            def raise_upstream_error(resp):
                if resp.status_code == 401:
                    raise HTTPException(503, "AI 密钥无效或已失效")
                if resp.status_code == 429:
                    raise HTTPException(429, "AI 请求过于频繁，请稍后重试")
                if resp.status_code >= 400:
                    raise HTTPException(502, f"AI 服务返回错误（{resp.status_code}）")

            def post_chat(body):
                try:
                    return client.post(base + "/chat/completions", headers=headers_out, json=body)
                except httpx.TimeoutException:
                    raise HTTPException(504, "AI 响应超时，请稍后重试")
                except httpx.HTTPError:
                    raise HTTPException(502, "AI 服务连接失败，请检查 API 地址")

            def _exec_native_tool_calls(tool_calls, msg_assistant, base_messages):
                actions_out = []
                tool_result_msgs = []
                for tc in tool_calls[: agent_tools.MAX_ACTIONS_PER_TURN]:
                    fn = tc.get("function") or {}
                    res_obj = agent_tools.execute_agent_tool(session, user_id, fn.get("name"), fn.get("arguments"), agent_helpers)
                    actions_out.append(res_obj)
                    tool_result_msgs.append({
                        "role": "tool",
                        "tool_call_id": tc.get("id") or f"call_{len(tool_result_msgs)}",
                        "content": json.dumps(res_obj, ensure_ascii=False),
                    })
                followup_messages = (
                    base_messages
                    + [msg_assistant]
                    + tool_result_msgs
                    + [{
                        "role": "system",
                        "content": "请根据工具实际返回结果用简洁中文向用户确认，准确说明写入的计划名称/待办名或失败原因，并提示可点击上方操作回执卡片直达对应页面。",
                    }]
                )
                reply = ""
                try:
                    resp2 = post_chat({"model": model, "messages": followup_messages, "temperature": 0.4, "max_tokens": 1400, "stream": False})
                    if resp2.status_code < 400:
                        reply = (((resp2.json().get("choices") or [{}])[0].get("message") or {}).get("content") or "").strip()
                except HTTPException:
                    reply = ""
                if not reply:
                    reply = "已为你处理完成：\n" + "\n".join(f"- {a['label']}" for a in actions_out)
                return actions_out, reply

            first_payload = {
                "model": model,
                "messages": prompt_messages,
                "temperature": 0.4,
                "max_tokens": 1600,
                "stream": False,
                "tools": agent_tools.TOOL_DEFINITIONS,
                "tool_choice": "auto",
            }
            resp1 = post_chat(first_payload)
            executed_actions = []
            answer = ""

            if resp1.status_code in (400, 422):
                fallback_system = ai_system_prompt(kind, snapshot, document, enable_agent=True, fallback_agent=True, attached_doc=attached_doc)
                fallback_messages = [{"role": "system", "content": fallback_system}] + prompt_messages[1:]
                resp_fb = post_chat({"model": model, "messages": fallback_messages, "temperature": 0.4, "max_tokens": 1600, "stream": False})
                raise_upstream_error(resp_fb)
                raw_content = ((resp_fb.json().get("choices") or [{}])[0].get("message") or {}).get("content") or ""
                clean_text, parsed_calls = agent_tools.extract_fallback_actions(raw_content)
                for call in parsed_calls[: agent_tools.MAX_ACTIONS_PER_TURN]:
                    executed_actions.append(agent_tools.execute_agent_tool(session, user_id, call["tool"], call.get("args"), agent_helpers))
                answer = clean_text
                if not answer and executed_actions:
                    answer = "\n".join(f"- {a['label']}" for a in executed_actions)
            else:
                raise_upstream_error(resp1)
                msg1 = ((resp1.json().get("choices") or [{}])[0].get("message") or {})
                tool_calls = msg1.get("tool_calls") or []
                if tool_calls:
                    executed_actions, answer = _exec_native_tool_calls(tool_calls, msg1, prompt_messages)
                else:
                    raw_content = str(msg1.get("content") or "").strip()
                    clean_text, parsed_calls = agent_tools.extract_fallback_actions(raw_content)
                    for call in parsed_calls[: agent_tools.MAX_ACTIONS_PER_TURN]:
                        executed_actions.append(agent_tools.execute_agent_tool(session, user_id, call["tool"], call.get("args"), agent_helpers))
                    answer = clean_text or ("已为你处理完成：\n" + "\n".join(f"- {a['label']}" for a in executed_actions) if executed_actions else "")

                # 防幻觉纠偏：未执行任何工具却声称写入成功，或用户明确指令被漏调工具时，自动重试一次
                if not executed_actions and agent_tools.detect_unverified_write_claim(messages[-1].content, answer):
                    retry_messages = prompt_messages + [{
                        "role": "system",
                        "content": (
                            "【系统纠偏】你刚才没有调用任何工具函数（tool_calls 为空），因此数据库没有任何改动。"
                            "如果用户要求新建计划/添加或修改任务/记待办/加课/设专注计时，请立即调用对应的 tool（不要只用纯文本回复）；"
                            "如果属于禁止操作（如删除），请直接礼貌拒绝；严禁虚构「已写入/加好了」。"
                        ),
                    }]
                    retry_payload = {
                        "model": model,
                        "messages": retry_messages,
                        "temperature": 0.2,
                        "max_tokens": 1600,
                        "stream": False,
                        "tools": agent_tools.TOOL_DEFINITIONS,
                        "tool_choice": "auto",
                    }
                    try:
                        resp_retry = post_chat(retry_payload)
                        if resp_retry.status_code < 400:
                            msg_retry = ((resp_retry.json().get("choices") or [{}])[0].get("message") or {})
                            retry_calls = msg_retry.get("tool_calls") or []
                            if retry_calls:
                                executed_actions, answer = _exec_native_tool_calls(retry_calls, msg_retry, retry_messages)
                            else:
                                retry_raw = str(msg_retry.get("content") or "").strip()
                                clean_retry, parsed_retry = agent_tools.extract_fallback_actions(retry_raw)
                                for call in parsed_retry[: agent_tools.MAX_ACTIONS_PER_TURN]:
                                    executed_actions.append(agent_tools.execute_agent_tool(session, user_id, call["tool"], call.get("args"), agent_helpers))
                                if executed_actions:
                                    answer = clean_retry or ("已为你处理完成：\n" + "\n".join(f"- {a['label']}" for a in executed_actions))
                                elif clean_retry:
                                    answer = clean_retry
                    except HTTPException:
                        pass

                    if not executed_actions and agent_tools.FAKE_WRITE_CLAIM_RE.search(agent_tools.NEGATED_CLAIM_RE.sub("", answer or "")):
                        answer = "⚠️ 本轮未触发实际数据写入（未执行工具操作），以下仅为建议内容；你可以补充更具体的名称或重试：\n\n" + answer

            answer = answer or "AI 暂时没有返回内容，请再试一次。"
        finally:
            client.close()

        to_save = messages if new_conversation else [messages[-1]]
        for message in to_save:
            create(session, "ConversationMessage", {"conversationId": conversation_id, "role": message.role, "content": message.content})
        create(session, "ConversationMessage", {"conversationId": conversation_id, "role": "assistant", "content": answer})
        change(session, "Conversation", conversation_id, {})
        session.commit()

        resp_headers = {
            "X-Conversation-Id": conversation_id,
            "Access-Control-Expose-Headers": "X-Conversation-Id, X-Agent-Actions",
        }
        encoded_actions = agent_tools.encode_actions_header(executed_actions)
        if encoded_actions:
            resp_headers["X-Agent-Actions"] = encoded_actions
        return Response(content=answer, media_type="text/plain; charset=utf-8", headers=resp_headers)

    payload = {"model": model, "messages": prompt_messages, "temperature": 0.6, "max_tokens": 1600, "stream": True}
    client = httpx.Client(timeout=httpx.Timeout(120.0, connect=15.0))
    try:
        response = client.send(client.build_request(
            "POST",
            base + "/chat/completions",
            headers={"Authorization": "Bearer " + key, "Content-Type": "application/json"},
            json=payload,
        ), stream=True)
    except httpx.TimeoutException:
        client.close()
        raise HTTPException(504, "AI 响应超时，请稍后重试")
    except httpx.HTTPError:
        client.close()
        raise HTTPException(502, "AI 服务连接失败，请检查 API 地址")
    if response.status_code == 401:
        response.close(); client.close()
        raise HTTPException(503, "AI 密钥无效或已失效")
    if response.status_code == 429:
        response.close(); client.close()
        raise HTTPException(429, "AI 请求过于频繁，请稍后重试")
    if response.status_code >= 400:
        status = response.status_code
        response.close(); client.close()
        raise HTTPException(502, f"AI 服务返回错误（{status}）")

    to_save = messages if new_conversation else [messages[-1]]
    for message in to_save:
        create(session, "ConversationMessage", {"conversationId": conversation_id, "role": message.role, "content": message.content})
    session.commit()

    def generate():
        chunks = []
        try:
            for raw_line in response.iter_lines():
                line = raw_line.decode("utf-8", "ignore") if isinstance(raw_line, bytes) else raw_line
                if not line or not line.startswith("data:"):
                    continue
                payload_text = line[5:].strip()
                if payload_text == "[DONE]":
                    break
                try:
                    event = json.loads(payload_text)
                    choice = (event.get("choices") or [{}])[0]
                    text = (choice.get("delta") or {}).get("content")
                except (ValueError, TypeError, AttributeError):
                    continue
                if text:
                    chunks.append(text)
                    yield text
            answer = "".join(chunks)
            if answer:
                with Session() as stream_session:
                    create(stream_session, "ConversationMessage", {"conversationId": conversation_id, "role": "assistant", "content": answer})
                    change(stream_session, "Conversation", conversation_id, {})
                    stream_session.commit()
            else:
                yield "AI 暂时没有返回内容，请再试一次。"
        except (httpx.TimeoutException, httpx.HTTPError):
            partial = "".join(chunks).strip()
            if partial:
                with Session() as stream_session:
                    create(
                        stream_session,
                        "ConversationMessage",
                        {
                            "conversationId": conversation_id,
                            "role": "assistant",
                            "content": partial + "\n\n（连接中断，以上为已接收内容）",
                        },
                    )
                    change(stream_session, "Conversation", conversation_id, {})
                    stream_session.commit()
            yield "\n\n[提示：AI 流式连接意外中断，请稍后重试]"
        finally:
            response.close()
            client.close()

    return StreamingResponse(generate(), media_type="text/plain; charset=utf-8", headers={"X-Conversation-Id": conversation_id})


def ai_unavailable(auth=Depends(current)):
    raise HTTPException(503,"该 AI 功能暂未启用；当前版本只开放对话和计划生成")


for path in ("/api/plans/{key}/split","/api/agent/runs","/api/agent/runs/{key}/approval"):
    app.add_api_route(path,ai_unavailable,methods=["POST"])


@app.get("/api/agent/cron/daily")
def daily_agent(auth=Depends(current)):
    return {"executed":False,"reason":"自动 Agent 执行器尚未启用"}


@app.post("/api/knowledge/documents")
def knowledge_upload_disabled(auth=Depends(current)):
    raise HTTPException(503,"向量模型尚未配置，知识库索引未启用；普通文档可正常导入")


from uploads import router as uploads_router
app.include_router(uploads_router)
