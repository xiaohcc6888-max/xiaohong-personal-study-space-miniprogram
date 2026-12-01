"""受控学习智能体工具层：严格绑定当前登录用户 ID，仅开放白名单增量/状态修改工具，并写入 AgentDecision 审计日志。"""

import base64
import json
import re

MAX_ACTIONS_PER_TURN = 3
ALLOWED_TOOLS = ("add_todo", "toggle_todo", "add_plan_task", "toggle_plan_task", "add_course")
WEEKDAY_CN = ("一", "二", "三", "四", "五", "六", "日")
PLACEHOLDER_COURSE_RE = re.compile(r"周数|校区|场地|教师|教学班|学班")
PERIOD_ONLY_RE = re.compile(r"第\s*\d*\s*(?:[-—至]\s*\d*\s*)?节?")
TIME_HHMM_RE = re.compile(r"^\d{2}:\d{2}$")

TOOL_DEFINITIONS = [
    {
        "type": "function",
        "function": {
            "name": "add_todo",
            "description": "向当前用户的今日待办列表新增一条待办事项。仅在用户明确要求新增/记下待办或提醒任务时调用。",
            "parameters": {
                "type": "object",
                "properties": {
                    "title": {"type": "string", "description": "待办事项标题，简洁明确（1-200字）"},
                },
                "required": ["title"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "toggle_todo",
            "description": "按关键词匹配当前用户的今日待办事项，并将其标记为已完成或恢复未完成。",
            "parameters": {
                "type": "object",
                "properties": {
                    "keyword": {"type": "string", "description": "用于匹配待办标题的关键词"},
                    "completed": {"type": "boolean", "description": "true 表示标为已完成，false 表示恢复未完成"},
                },
                "required": ["keyword"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "add_plan_task",
            "description": "向当前用户的学习计划（## 任务安排）新增一条学习任务并同步到任务清单。",
            "parameters": {
                "type": "object",
                "properties": {
                    "task_title": {"type": "string", "description": "学习任务内容，建议带周次或时间要求，如：第2周 周六（上午）：全真模考"},
                    "plan_name": {"type": "string", "description": "目标学习计划名称关键词，留空则自动选择当前活跃/最新计划"},
                },
                "required": ["task_title"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "toggle_plan_task",
            "description": "按关键词勾选或取消勾选当前用户学习计划中的某条任务，并双向同步计划 Markdown 文档。",
            "parameters": {
                "type": "object",
                "properties": {
                    "task_keyword": {"type": "string", "description": "任务标题中的关键词"},
                    "done": {"type": "boolean", "description": "true 表示已完成，false 表示恢复待办"},
                    "plan_name": {"type": "string", "description": "可选，限定所属学习计划名称"},
                },
                "required": ["task_keyword"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "add_course",
            "description": "向当前用户的每周课表添加一门课程。",
            "parameters": {
                "type": "object",
                "properties": {
                    "weekday": {"type": "integer", "description": "星期几，1 到 7 的整数（1=周一，7=周日）"},
                    "course_name": {"type": "string", "description": "实际课程名称"},
                    "period": {"type": "string", "description": "节次说明，例如：第10-12节"},
                    "start_time": {"type": "string", "description": "上课时间，24小时制 HH:MM，例如：18:00"},
                    "end_time": {"type": "string", "description": "下课时间，24小时制 HH:MM，例如：20:25"},
                    "classroom": {"type": "string", "description": "可选，上课地点，例如：勤园21号楼103"},
                    "teacher": {"type": "string", "description": "可选，任课教师"},
                },
                "required": ["weekday", "course_name", "start_time", "end_time"],
            },
        },
    },
]


def build_agent_prompt_extension(fallback_mode=False):
    base = (
        "【受控修改工具能力（已启用）】你现在可以通过白名单工具直接替当前用户执行五类安全写库操作："
        "add_todo（新增今日待办）、toggle_todo（勾选/恢复今日待办）、"
        "add_plan_task（向学习计划追加任务）、toggle_plan_task（勾选/恢复计划任务）、"
        "add_course（向每周课表新增课程）。"
        "使用规则："
        "1. 只有当用户明确表达“帮我加待办/记下来/完成勾选/往计划加任务/加一门课”等修改意图时才调用工具；纯咨询建议类提问不要随意写库。"
        "2. 严禁虚构修改成功；必须在工具真实返回成功后再向用户确认具体改动内容，若工具报错或未找到对应条目要如实说明。"
        "3. 安全护栏：你没有删除待办、删除计划或删除课表的权限。如果用户要求删除或清空数据，必须礼貌拒绝说明为防误删需用户在对应页面手动删除。"
    )
    if fallback_mode:
        base += (
            "\n\n【纯文本动作协议（兼容模式）】当前模型接口未开启原生 Tool Calling。"
            "若需要执行工具操作，请先在回复最开头输出一段严格的 JSON 标签（不要放在代码块内）："
            "<AGENT_ACTIONS>[{\"tool\":\"工具名\",\"args\":{...}}]</AGENT_ACTIONS>，"
            "标签后紧跟自然中文答复；不需要修改数据时不要输出该标签。"
        )
    return base


def _clean_line(text, limit=200):
    return re.sub(r"[\r\n]+", " ", str(text or "")).strip()[:limit]


def _append_task_markdown(doc_text, plan_name, task_title):
    base = str(doc_text or "").strip()
    if not base:
        return f"# {plan_name or '学习计划'}\n\n## 目标\n\n## 计划说明\n\n## 学习指导\n\n## 任务安排\n- [ ] {task_title}\n"
    lines = base.splitlines()
    sec_start = -1
    sec_level = 0
    for idx, line in enumerate(lines):
        m = re.match(r"^(#{1,6})\s+(.*?)\s*$", line.strip())
        if m and re.fullmatch(r"任务安排|任务清单", m.group(2)):
            sec_start = idx
            sec_level = len(m.group(1))
            break
    if sec_start == -1:
        return f"{base}\n\n## 任务安排\n- [ ] {task_title}\n"
    insert_at = len(lines)
    for j in range(sec_start + 1, len(lines)):
        m = re.match(r"^(#{1,6})\s+", lines[j].strip())
        if m and len(m.group(1)) <= sec_level:
            insert_at = j
            break
    while insert_at > sec_start + 1 and not lines[insert_at - 1].strip():
        insert_at -= 1
    lines.insert(insert_at, f"- [ ] {task_title}")
    return "\n".join(lines) + "\n"


def _toggle_task_markdown(doc_text, task_title, done):
    active = False
    sec_level = 0
    norm = lambda s: re.sub(r"\s+", " ", str(s or "").strip().lower())
    target_norm = norm(task_title)
    out = []
    for line in str(doc_text or "").splitlines(keepends=True):
        heading = re.match(r"^(#{1,6})\s+(.*?)\s*$", line.strip())
        if heading:
            level = len(heading.group(1))
            title = heading.group(2)
            if re.fullmatch(r"任务安排|任务清单", title):
                active = True
                sec_level = level
            elif active and level <= sec_level:
                active = False
                sec_level = 0
        else:
            m = re.match(r"^(\s*[-*+]\s+\[)[ xX](\]\s+)(.*?)(\r?\n|$)", line)
            if active and m and norm(m[3]) == target_norm:
                line = m[1] + ("x" if done else " ") + m[2] + task_title + m[4]
        out.append(line)
    return "".join(out)


def _match_plan(user_rows, session, user_id, plan_name=""):
    plans = user_rows(session, "Plan", user_id, ["updatedAt"])
    if not plans:
        return None
    kw = _clean_line(plan_name, 120).lower()
    if kw:
        for p in plans:
            if kw in str(p.get("name") or "").lower():
                return p
        return None
    active_plans = [p for p in plans if p.get("status") == "active"]
    return active_plans[0] if active_plans else plans[0]


def _log_decision(create, session, user_id, tool_name, safe_args, result):
    try:
        create(
            session,
            "AgentDecision",
            {
                "userId": user_id,
                "type": f"tool:{tool_name}"[:120],
                "reason": str(result.get("label") or tool_name)[:500],
                "action": {"tool": tool_name, "args": safe_args, "ok": bool(result.get("ok"))},
                "status": "executed" if result.get("ok") else "rejected",
            },
        )
        session.commit()
    except Exception:
        session.rollback()


def _run_add_todo(session, user_id, args, helpers):
    title = _clean_line(args.get("title"), 200)
    if not title:
        return {"ok": False, "tool": "add_todo", "label": "待办内容不能为空", "error": "待办内容不能为空"}
    existing = helpers["user_rows"](session, "Todo", user_id, ["createdAt"])
    for item in existing:
        if not item.get("completed") and item.get("title", "").strip().lower() == title.lower():
            return {"ok": True, "tool": "add_todo", "label": f"待办已存在：{item['title']}", "todoId": item["id"]}
    row = helpers["create"](session, "Todo", {"userId": user_id, "title": title, "completed": False})
    session.commit()
    helpers["cache"].invalidate(user_id)
    return {"ok": True, "tool": "add_todo", "label": f"已添加待办：{row['title']}", "todoId": row["id"]}


def _run_toggle_todo(session, user_id, args, helpers):
    keyword = _clean_line(args.get("keyword"), 120).lower()
    if not keyword:
        return {"ok": False, "tool": "toggle_todo", "label": "缺少待办匹配关键词", "error": "缺少待办匹配关键词"}
    completed = bool(args.get("completed", True))
    todos = helpers["user_rows"](session, "Todo", user_id, ["createdAt"])
    matches = [t for t in todos if keyword in str(t.get("title") or "").lower()]
    if not matches:
        return {"ok": False, "tool": "toggle_todo", "label": f"未找到包含「{keyword}」的待办", "error": "未找到匹配的待办事项"}
    preferred = [t for t in matches if bool(t.get("completed")) != completed]
    target = preferred[0] if preferred else matches[0]
    row = helpers["change"](session, "Todo", target["id"], {"completed": completed})
    session.commit()
    helpers["cache"].invalidate(user_id)
    action_word = "已完成待办" if completed else "已恢复待办"
    return {"ok": True, "tool": "toggle_todo", "label": f"{action_word}：{row['title']}", "todoId": row["id"]}


def _run_add_plan_task(session, user_id, args, helpers):
    task_title = _clean_line(args.get("task_title"), 200)
    task_title = re.sub(r"^[-*+]\s+\[[ xX]\]\s+", "", task_title).strip()
    if not task_title:
        return {"ok": False, "tool": "add_plan_task", "label": "计划任务内容不能为空", "error": "计划任务内容不能为空"}
    plan_name = _clean_line(args.get("plan_name"), 120)
    plan = _match_plan(helpers["user_rows"], session, user_id, plan_name)
    if not plan:
        msg = f"未找到名称包含「{plan_name}」的学习计划" if plan_name else "当前还没有学习计划，请先创建一个学习计划"
        return {"ok": False, "tool": "add_plan_task", "label": msg, "error": msg}
    next_doc = _append_task_markdown(plan.get("document"), plan.get("name"), task_title)
    updated_plan = helpers["change"](session, "Plan", plan["id"], {"document": next_doc})
    helpers["sync_tasks"](session, updated_plan)
    session.commit()
    helpers["cache"].invalidate(user_id)
    return {"ok": True, "tool": "add_plan_task", "label": f"已加入计划「{plan['name']}」：{task_title}", "planId": plan["id"]}


def _run_toggle_plan_task(session, user_id, args, helpers):
    keyword = _clean_line(args.get("task_keyword"), 120).lower()
    if not keyword:
        return {"ok": False, "tool": "toggle_plan_task", "label": "缺少任务关键词", "error": "缺少任务关键词"}
    done = bool(args.get("done", True))
    plan_name = _clean_line(args.get("plan_name"), 120)
    plan_filter_ids = None
    if plan_name:
        matched_plan = _match_plan(helpers["user_rows"], session, user_id, plan_name)
        if not matched_plan:
            msg = f"未找到名称包含「{plan_name}」的学习计划"
            return {"ok": False, "tool": "toggle_plan_task", "label": msg, "error": msg}
        plan_filter_ids = {matched_plan["id"]}

    tasks = helpers["user_rows"](session, "PlanTask", user_id, ["createdAt"])
    candidates = [
        t for t in tasks
        if (plan_filter_ids is None or t.get("planId") in plan_filter_ids)
        and keyword in str(t.get("title") or "").lower()
    ]
    if not candidates:
        return {"ok": False, "tool": "toggle_plan_task", "label": f"未找到包含「{keyword}」的计划任务", "error": "未找到匹配的计划任务"}

    next_status = "done" if done else "pending"
    preferred = [t for t in candidates if t.get("status") != next_status]
    target = preferred[0] if preferred else candidates[0]
    updated_task = helpers["change"](
        session,
        "PlanTask",
        target["id"],
        {"status": next_status, "completedAt": helpers["now"]() if done else None},
    )
    plan = helpers["record"](session, "Plan", id=target["planId"], userId=user_id)
    if plan:
        next_doc = _toggle_task_markdown(plan.get("document"), updated_task["title"], done)
        if next_doc != (plan.get("document") or ""):
            saved_plan = helpers["change"](session, "Plan", plan["id"], {"document": next_doc})
            helpers["change"](session, "Plan", plan["id"], {"tasksSourceHash": helpers["plan_hash"](saved_plan)})
    session.commit()
    helpers["cache"].invalidate(user_id)
    verb = "已勾选计划任务" if done else "已取消计划任务"
    return {"ok": True, "tool": "toggle_plan_task", "label": f"{verb}：{updated_task['title']}", "taskId": updated_task["id"]}


def _run_add_course(session, user_id, args, helpers):
    try:
        weekday = int(args.get("weekday"))
    except (TypeError, ValueError):
        return {"ok": False, "tool": "add_course", "label": "星期必须是 1-7 的数字", "error": "星期格式不正确"}
    if weekday < 1 or weekday > 7:
        return {"ok": False, "tool": "add_course", "label": "星期必须在 1 到 7 之间", "error": "星期超出范围"}

    course_name = _clean_line(args.get("course_name"), 100)
    if not course_name or PERIOD_ONLY_RE.fullmatch(course_name) or PLACEHOLDER_COURSE_RE.search(course_name):
        return {"ok": False, "tool": "add_course", "label": "请提供准确的实际课程名称", "error": "课程名称不合法"}

    start_time = _clean_line(args.get("start_time"), 10)
    end_time = _clean_line(args.get("end_time"), 10)
    if not TIME_HHMM_RE.match(start_time) or not TIME_HHMM_RE.match(end_time) or end_time <= start_time:
        return {"ok": False, "tool": "add_course", "label": "课程起止时间格式应为 HH:MM 且下课晚于上课", "error": "课程时间不正确"}

    period = _clean_line(args.get("period"), 40) or f"{start_time}-{end_time}"
    classroom = _clean_line(args.get("classroom"), 80) or None
    teacher = _clean_line(args.get("teacher"), 40) or None
    course = helpers["create"](
        session,
        "CourseSchedule",
        {
            "userId": user_id,
            "weekday": weekday,
            "courseName": course_name,
            "period": period,
            "startTime": start_time,
            "endTime": end_time,
            "classroom": classroom,
            "teacher": teacher,
        },
    )
    session.commit()
    helpers["cache"].invalidate(user_id)
    return {
        "ok": True,
        "tool": "add_course",
        "label": f"已添加周{WEEKDAY_CN[weekday - 1]}课程：{course['courseName']} ({start_time}-{end_time})",
        "courseId": course["id"],
    }


TOOL_HANDLERS = {
    "add_todo": _run_add_todo,
    "toggle_todo": _run_toggle_todo,
    "add_plan_task": _run_add_plan_task,
    "toggle_plan_task": _run_toggle_plan_task,
    "add_course": _run_add_course,
}


def execute_agent_tool(session, user_id, tool_name, raw_args, helpers):
    name = str(tool_name or "").strip()
    if isinstance(raw_args, str):
        try:
            args = json.loads(raw_args) if raw_args.strip() else {}
        except ValueError:
            args = {}
    elif isinstance(raw_args, dict):
        args = raw_args
    else:
        args = {}
    safe_args = {str(k)[:40]: _clean_line(v, 160) if isinstance(v, str) else v for k, v in list(args.items())[:10]}

    if name not in TOOL_HANDLERS:
        res = {
            "ok": False,
            "tool": name or "unknown",
            "label": "已拦截未授权操作：删除类动作请手动确认",
            "error": f"工具 {name} 不在允许列表内",
        }
        _log_decision(helpers["create"], session, user_id, name or "unknown", safe_args, res)
        return res

    res = TOOL_HANDLERS[name](session, user_id, args, helpers)
    _log_decision(helpers["create"], session, user_id, name, safe_args, res)
    return res


def extract_fallback_actions(text):
    raw = str(text or "")
    pattern = re.compile(r"<AGENT_ACTIONS>\s*(\[[\s\S]*?\])\s*</AGENT_ACTIONS>", re.I)
    m = pattern.search(raw)
    if not m:
        return raw.strip(), []
    clean_text = (raw[: m.start()] + raw[m.end() :]).strip()
    try:
        parsed = json.loads(m.group(1))
    except ValueError:
        return clean_text, []
    if not isinstance(parsed, list):
        return clean_text, []
    calls = []
    for item in parsed[:MAX_ACTIONS_PER_TURN]:
        if isinstance(item, dict) and item.get("tool"):
            calls.append({"tool": str(item["tool"]), "args": item.get("args") or {}})
    return clean_text, calls


def encode_actions_header(actions):
    compact = [
        {"tool": str(a.get("tool") or ""), "ok": bool(a.get("ok")), "label": _clean_line(a.get("label"), 140)}
        for a in (actions or [])
        if a and a.get("label")
    ]
    if not compact:
        return ""
    raw = json.dumps(compact, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    return base64.b64encode(raw).decode("ascii")
